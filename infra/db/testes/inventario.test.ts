import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { caminhos } from '../../../scripts/lib/caminhos.ts';
import { coletar, emSomenteLeitura, formatar } from '../../../scripts/inventario-nucleo.ts';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { conectarAdmin, conectarMigrador, contexto, descartarBancos, hashesLegado, instantaneo, rodarScript, semearLegado } from './suporte.ts';

let adm: pg.Client;
let senhasLocais: string[] = [];

beforeAll(async () => {
  adm = await conectarAdmin(contexto().banco);
  const m = await conectarMigrador(contexto().banco);
  try {
    const ja = (await m.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_class WHERE relname = 'vendedores' AND relnamespace = 'public'::regnamespace")).rows[0]?.n;
    if (!ja) await semearLegado(m); // se este arquivo rodar sozinho, cria o legado fictício aqui
    await executar(m);
  } finally {
    await m.end();
  }
  const c = caminhos();
  senhasLocais = ['senha.txt', 'migrador.txt'].map((f) => fs.readFileSync(path.join(c.base, f), 'utf8').trim()).filter((s) => s.length >= 16);
});
afterAll(async () => {
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('db:inventario', () => {
  it('mostra versão, schemas, tabelas, contagens, histórico, RLS, privilégios por papel e o ADMIN OPTION como RISCO CONHECIDO', async () => {
    const inv = await coletar(adm);
    const texto = formatar(inv).join('\n');
    expect(inv.versao).toMatch(/^17\./);
    expect(inv.schemas.map((s) => s.nome)).toEqual(expect.arrayContaining(['api', 'balcao', 'interno', 'public']));
    const leg = inv.tabelas.filter((t) => t.schema === 'public');
    expect(leg).toHaveLength(9);
    expect(leg.every((t) => t.rls && t.forcada)).toBe(true);
    expect(inv.tabelas.find((t) => t.nome === 'vendedores')?.linhas).toBe(2);
    expect(inv.tabelas.some((t) => t.schema === 'interno' && t.nome === 'historico_migracao' && t.rls)).toBe(true);
    expect(inv.tipos.some((t) => t.nome === 'canal_origem')).toBe(true);
    expect(inv.funcoes.some((f) => f.assinatura.startsWith('fn_anuncios_tsv_update'))).toBe(true);
    expect(inv.historico?.[0]?.nome).toMatch(/^0100_/);
    for (const p of ['anon', 'authenticated', 'service_role']) {
      const x = inv.privilegios.find((q) => q.papel === p);
      expect(x?.tabelasComAcesso).toBe(0);
      expect(x?.funcoesExecutaveis).toBe(p === 'service_role' ? 161 : 0); // service_role: só as RPCs do schema api (107 até a 0250, 18 da 0300, 10 da 0400, 3 da 0430, 13 da 0460, 2 da 0470, 2 da 0480, 4 da 0490, 2 da 0510)
    }
    expect(inv.privilegios.find((q) => q.papel === 'service_role')?.schemas).toEqual(['api:USAGE', 'public:USAGE']) // public: USAGE vem do PUBLIC padrão do PostgreSQL, não do projeto;
    expect(inv.privilegios.find((q) => q.papel === 'PUBLIC')?.publicoNasTabelas).toBe(0);
    expect(inv.adminOption.filter((a) => a.admin && a.membro === 'balcao_migrador')).toHaveLength(5);
    expect(texto).toMatch(/RISCO CONHECIDO \(NÃO RESOLVIDO\): 5 concessão/);
    expect(texto).not.toMatch(/risco (resolvido|eliminado|mitigado)/i);
    expect(texto).toMatch(/Tabelas \(\d+\)/);
    expect(texto).toMatch(/vendedores: 2 linha\(s\), RLS ligada\+forçada/);
  });

  it('nunca mostra valores, senhas ou URL (saída do processo real)', async () => {
    const r = await rodarScript('inventario.ts', ['--banco', contexto().banco]);
    expect(r.codigo).toBe(0);
    for (const proibido of ['Vendedor Ficticio', '+5500', 'ficticia', 'Grupo Ficticio', 'grupo-ficticio', 'postgres://', 'postgresql://', 'password', ...senhasLocais]) {
      expect(r.saida.toLowerCase()).not.toContain(proibido.toLowerCase());
    }
    expect(r.saida).toMatch(/RISCO CONHECIDO/);
    expect(r.saida).toMatch(/PostgreSQL 17\./);
  });

  it('não consegue escrever: transação READ ONLY recusa DDL, INSERT, UPDATE, DELETE e criação de função; nada muda', async () => {
    const antes = await instantaneo(adm);
    const dados = await hashesLegado(adm);
    for (const sql of [
      'CREATE TABLE public.nao_pode (i int)',
      "INSERT INTO public.vendedores (telefone_e164) VALUES ('+5500999')",
      "UPDATE public.vendedores SET nome_exibicao = 'x'",
      'DELETE FROM public.radar_alertas',
      'TRUNCATE public.sessoes_whatsapp',
      "SELECT pg_catalog.set_config('x.y','1',false), nextval('public.seq_codigo_anuncio')",
      'GRANT SELECT ON public.vendedores TO anon',
      'CREATE ROLE nao_pode_papel',
    ]) {
      await expect(emSomenteLeitura(adm, () => adm.query(sql))).rejects.toMatchObject({ code: '25006' });
    }
    await coletar(adm);
    expect(await instantaneo(adm)).toEqual(antes);
    expect(await hashesLegado(adm)).toEqual(dados);
    // a coleta abre a transação READ ONLY antes de qualquer consulta
    const sqls: string[] = [];
    const original = adm.query.bind(adm) as (...a: unknown[]) => unknown;
    (adm as unknown as { query: unknown }).query = (...a: unknown[]) => {
      sqls.push(typeof a[0] === 'string' ? a[0] : '');
      return original(...a);
    };
    try {
      await coletar(adm);
    } finally {
      (adm as unknown as { query: unknown }).query = original;
    }
    const iniLeitura = sqls.findIndex((s) => s === 'BEGIN READ ONLY');
    expect(iniLeitura).toBeGreaterThanOrEqual(0);
    expect(sqls.slice(iniLeitura + 1).every((s) => !/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i.test(s))).toBe(true);
  });

  it('só roda no banco local de teste: recusa banco fora do padrão', async () => {
    const r = await rodarScript('inventario.ts', ['--banco', 'postgres']);
    expect(r.codigo).toBe(3);
    const r2 = await rodarScript('inventario.ts', ['--host', 'exemplo.invalid']);
    expect(r2.codigo).toBe(3);
  });
});
