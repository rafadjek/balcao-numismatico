import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAVE_TRAVA, ErroMigracao, checksum, executar, lerMigracoes, normalizar } from '../../../scripts/migrar-nucleo.ts';
import {
  DIR_MIGRACOES_REAIS, conectarAdmin, conectarMigrador, descartarBancos, instantaneo, novoBanco, rodarScript,
} from './suporte.ts';

const tmps: string[] = [];
function pasta(arquivos: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-mig-'));
  tmps.push(d);
  for (const [n, t] of Object.entries(arquivos)) fs.writeFileSync(path.join(d, n), t);
  return d;
}
const cod = async (p: Promise<unknown>): Promise<ErroMigracao> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ErroMigracao) return e;
    throw e;
  }
  throw new Error('deveria ter falhado');
};
const existe = async (c: pg.Client, rel: string): Promise<boolean> =>
  (await c.query<{ ok: boolean }>('SELECT to_regclass($1) IS NOT NULL AS ok', [rel])).rows[0]?.ok === true;
const nomes = async (c: pg.Client): Promise<string[]> =>
  (await c.query<{ nome: string }>('SELECT nome FROM interno.historico_migracao ORDER BY nome')).rows.map((r) => r.nome);

afterAll(async () => {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true });
  await descartarBancos();
});

describe('checksum e leitura da pasta', () => {
  it('SHA-256 do conteúdo normalizado: BOM e CRLF não mudam; qualquer outra mudança muda', () => {
    const base = 'SELECT 1;\n-- fim\n';
    expect(checksum(base)).toBe(crypto.createHash('sha256').update(base, 'utf8').digest('hex'));
    expect(checksum('﻿SELECT 1;\r\n-- fim\r\n')).toBe(checksum(base));
    expect(checksum('SELECT 1;\r-- fim\r')).toBe(checksum(base));
    expect(checksum('SELECT 2;\n-- fim\n')).not.toBe(checksum(base));
    expect(checksum(base + ' ')).not.toBe(checksum(base));
    expect(normalizar('﻿a\r\nb')).toBe('a\nb');
  });

  it('lê só NNNN_nome.sql, em ordem; recusa nome fora do padrão, número repetido, subpasta e não-UTF-8', () => {
    const ok = pasta({ '0002_b.sql': 'SELECT 2;', '0001_a.sql': 'SELECT 1;' });
    expect(lerMigracoes(ok).map((a) => a.nome)).toEqual(['0001_a.sql', '0002_b.sql']);
    expect(() => lerMigracoes(pasta({ '0001_a.sql': 'x', 'leiame.txt': 'x' }))).toThrow(/fora do padrão/);
    expect(() => lerMigracoes(pasta({ '0001_A.sql': 'x' }))).toThrow(/fora do padrão/);
    expect(() => lerMigracoes(pasta({ '0001_a.sql': 'x', '0001_b.sql': 'x' }))).toThrow(/repetido/);
    const sub = pasta({ '0001_a.sql': 'x' });
    fs.mkdirSync(path.join(sub, '0002_pasta.sql'));
    expect(() => lerMigracoes(sub)).toThrow(/fora do padrão/);
    const bin = pasta({});
    fs.writeFileSync(path.join(bin, '0001_a.sql'), Buffer.from([0xff, 0xfe, 0x41]));
    expect(() => lerMigracoes(bin)).toThrow(/UTF-8/);
    expect(() => lerMigracoes(path.join(ok, 'nao-existe'))).toThrow(/pasta/);
  });

  it('a pasta real só tem arquivos válidos e a 0100 é a primeira', () => {
    const reais = lerMigracoes(DIR_MIGRACOES_REAIS);
    expect(reais[0]?.nome).toMatch(/^0100_/);
    expect(reais.every((a) => /^[0-9a-f]{64}$/.test(a.checksum))).toBe(true);
  });
});

describe('executor contra o banco local', () => {
  let banco: string;
  let adm: pg.Client;
  let m: pg.Client;

  beforeAll(async () => {
    banco = await novoBanco();
    adm = await conectarAdmin(banco);
    m = await conectarMigrador(banco);
  });
  afterAll(async () => {
    await m.end().catch(() => {});
    await adm.end().catch(() => {});
  });

  it('recusa destino que não é o banco de teste, o papel de migração ou que é superusuário', async () => {
    const outro = await conectarAdmin('postgres');
    try {
      expect((await cod(executar(outro, { dir: pasta({}) }))).codigo).toBe('DESTINO');
    } finally {
      await outro.end();
    }
    expect((await cod(executar(adm, { dir: pasta({}) }))).codigo).toBe('DESTINO'); // superusuário, mesmo no banco de teste
  });

  it('aplica em ordem, registra nome/checksum/quando/quem e pula o já aplicado sem mudar nada', async () => {
    const dir = pasta({
      '0001_a.sql': 'CREATE TABLE public.ex_a (i int);\nINSERT INTO public.ex_a VALUES (1);',
      '0002_b.sql': 'CREATE TABLE public.ex_b (i int);',
    });
    const r1 = await executar(m, { dir });
    expect(r1.aplicadas).toEqual(['0001_a.sql', '0002_b.sql']);
    const h = (await m.query<{ nome: string; checksum: string; aplicada_por: string; aplicada_em: Date }>('SELECT * FROM interno.historico_migracao ORDER BY nome')).rows;
    expect(h.map((x) => x.nome)).toEqual(['0001_a.sql', '0002_b.sql']);
    expect(h[0]?.checksum).toBe(checksum(fs.readFileSync(path.join(dir, '0001_a.sql'), 'utf8')));
    expect(h.every((x) => x.aplicada_por === 'balcao_migrador' && x.aplicada_em instanceof Date)).toBe(true);
    const antes = await instantaneo(adm);
    const r2 = await executar(m, { dir });
    expect(r2.aplicadas).toEqual([]);
    expect(r2.puladas).toEqual(['0001_a.sql', '0002_b.sql']);
    expect(await instantaneo(adm)).toEqual(antes);
    // mesmo conteúdo com BOM/CRLF continua o mesmo arquivo
    fs.writeFileSync(path.join(dir, '0002_b.sql'), '﻿CREATE TABLE public.ex_b (i int);');
    expect((await executar(m, { dir })).aplicadas).toEqual([]);
  });

  it('checksum alterado: recusa SEM nenhum efeito (nem os arquivos novos são aplicados)', async () => {
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    const m2 = await conectarMigrador(b);
    try {
      const dir = pasta({ '0001_a.sql': 'CREATE TABLE public.ck_a (i int);', '0002_b.sql': 'CREATE TABLE public.ck_b (i int);' });
      await executar(m2, { dir });
      const antes = await instantaneo(a2);
      const adulterada = pasta({
        '0001_a.sql': 'CREATE TABLE public.ck_a (i int); -- alterado',
        '0002_b.sql': 'CREATE TABLE public.ck_b (i int);',
        '0003_c.sql': 'CREATE TABLE public.ck_c (i int);',
      });
      const e = await cod(executar(m2, { dir: adulterada }));
      expect(e.codigo).toBe('CHECKSUM');
      expect(e.arquivo).toBe('0001_a.sql');
      expect(await existe(m2, 'public.ck_c')).toBe(false);
      expect(await nomes(m2)).toEqual(['0001_a.sql', '0002_b.sql']);
      expect(await instantaneo(a2)).toEqual(antes);
      // arquivo aplicado que sumiu, e arquivo novo com número abaixo do último aplicado
      expect((await cod(executar(m2, { dir: pasta({ '0001_a.sql': 'CREATE TABLE public.ck_a (i int);' }) }))).codigo).toBe('AUSENTE');
    } finally {
      await m2.end();
      await a2.end();
    }
  });

  it('arquivo novo com número abaixo do último aplicado é recusado (ORDEM) sem efeito', async () => {
    const b = await novoBanco();
    const m2 = await conectarMigrador(b);
    try {
      await executar(m2, { dir: pasta({ '0001_a.sql': 'SELECT 1;', '0003_c.sql': 'SELECT 3;' }) });
      const e = await cod(executar(m2, { dir: pasta({ '0001_a.sql': 'SELECT 1;', '0002_b.sql': 'CREATE TABLE public.ord_b (i int);', '0003_c.sql': 'SELECT 3;' }) }));
      expect([e.codigo, e.arquivo]).toEqual(['ORDEM', '0002_b.sql']);
      expect(await existe(m2, 'public.ord_b')).toBe(false);
    } finally {
      await m2.end();
    }
  });

  it('o CLI real também recusa checksum alterado com código de saída 5 e não muda nada', async () => {
    // a pasta do CLI é fixa (infra/db/migrations): adultera só o registro no histórico, nunca o arquivo.
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    try {
      expect((await rodarScript('migrar.ts', ['--banco', b])).codigo).toBe(0);
      await a2.query(`UPDATE interno.historico_migracao SET checksum = repeat('0', 64)`);
      const antes = await instantaneo(a2);
      const r = await rodarScript('migrar.ts', ['--banco', b]);
      expect(r.codigo).toBe(5);
      expect(r.saida).toMatch(/CHECKSUM/);
      expect(await instantaneo(a2)).toEqual(antes);
    } finally {
      await a2.end();
    }
  });

  it('arquivo que falha é desfeito por inteiro; os seguintes não rodam; mensagem do driver não vaza', async () => {
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    const m2 = await conectarMigrador(b);
    try {
      const dir = pasta({
        '0001_ok.sql': 'CREATE TABLE public.f_ok (i int);',
        '0002_falha.sql': "CREATE TABLE public.f_meio (i int);\nINSERT INTO public.f_meio VALUES (1);\nCREATE SCHEMA f_esq;\nSELECT 1/0;",
        '0003_depois.sql': 'CREATE TABLE public.f_depois (i int);',
      });
      const e = await cod(executar(m2, { dir }));
      expect(e.codigo).toBe('FALHA');
      expect(e.sqlstate).toBe('22012');
      expect(e.arquivo).toBe('0002_falha.sql');
      expect(e.message).not.toMatch(/division/i);
      expect(await existe(m2, 'public.f_ok')).toBe(true);
      expect(await existe(m2, 'public.f_meio')).toBe(false);
      expect(await existe(m2, 'public.f_depois')).toBe(false);
      expect((await m2.query("SELECT 1 FROM pg_namespace WHERE nspname = 'f_esq'")).rowCount).toBe(0);
      expect(await nomes(m2)).toEqual(['0001_ok.sql']);
      // corrigido o arquivo (nunca aplicado), o executor segue de onde parou
      fs.writeFileSync(path.join(dir, '0002_falha.sql'), 'CREATE TABLE public.f_meio (i int);');
      expect((await executar(m2, { dir })).aplicadas).toEqual(['0002_falha.sql', '0003_depois.sql']);
    } finally {
      await m2.end();
      await a2.end();
    }
  });

  it('limites: statement_timeout e lock_timeout desfazem o arquivo; arquivo que controla a transação é detectado', async () => {
    const b = await novoBanco();
    const m2 = await conectarMigrador(b);
    const seg = await conectarMigrador(b);
    try {
      const lento = pasta({ '0001_lento.sql': 'CREATE TABLE public.t_lento (i int);\nSELECT pg_sleep(5);' });
      const e1 = await cod(executar(m2, { dir: lento, statementTimeoutMs: 700 }));
      expect([e1.codigo, e1.sqlstate]).toEqual(['FALHA', '57014']);
      expect(await existe(m2, 'public.t_lento')).toBe(false);

      await m2.query('CREATE TABLE public.t_trava (i int)');
      await seg.query('BEGIN');
      await seg.query('LOCK TABLE public.t_trava IN ACCESS EXCLUSIVE MODE');
      const preso = pasta({ '0001_preso.sql': 'ALTER TABLE public.t_trava ADD COLUMN j int;' });
      const e2 = await cod(executar(m2, { dir: preso, lockTimeoutMs: 600 }));
      expect([e2.codigo, e2.sqlstate]).toEqual(['FALHA', '55P03']);
      await seg.query('ROLLBACK');

      const ctrl = pasta({ '0001_controla.sql': 'CREATE TABLE public.t_ctrl (i int);\nCOMMIT;' });
      expect((await cod(executar(m2, { dir: ctrl }))).codigo).toBe('TRANSACAO');
      expect((await m2.query("SELECT 1 FROM interno.historico_migracao WHERE nome = '0001_controla.sql'")).rowCount).toBe(0);
    } finally {
      await seg.end();
      await m2.end();
    }
  });

  it('duas execuções simultâneas no mesmo banco: uma aplica, a outra espera e pula (nunca duas vezes)', async () => {
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    const c1 = await conectarMigrador(b);
    const c2 = await conectarMigrador(b);
    try {
      // sem IF NOT EXISTS: aplicar duas vezes daria erro 42P07
      const dir = pasta({ '0001_corrida.sql': 'CREATE TABLE public.corrida (i int);\nSELECT pg_sleep(1.5);\nINSERT INTO public.corrida VALUES (1);' });
      const [r1, r2] = await Promise.all([executar(c1, { dir }), executar(c2, { dir })]);
      const aplicou = [r1, r2].filter((r) => r.aplicadas.length === 1);
      const pulou = [r1, r2].filter((r) => r.puladas.length === 1 && r.aplicadas.length === 0);
      expect(aplicou).toHaveLength(1);
      expect(pulou).toHaveLength(1);
      expect(pulou[0]?.esperouMs ?? 0).toBeGreaterThan(500); // esperou de verdade pela trava
      expect((await a2.query<{ n: number }>('SELECT count(*)::int AS n FROM public.corrida')).rows[0]?.n).toBe(1);
      expect(await nomes(a2)).toEqual(['0001_corrida.sql']);
    } finally {
      await c1.end();
      await c2.end();
      await a2.end();
    }
  });

  it('trava ocupada por outro: desiste depois do prazo, sem aplicar nada', async () => {
    const b = await novoBanco();
    const dono = await conectarMigrador(b);
    const c = await conectarMigrador(b);
    try {
      await dono.query('SELECT pg_catalog.pg_advisory_lock($1::int, $2::int)', [...CHAVE_TRAVA]);
      const dir = pasta({ '0001_x.sql': 'CREATE TABLE public.nunca (i int);' });
      const ini = Date.now();
      const e = await cod(executar(c, { dir, esperaTravaMs: 800 }));
      expect(e.codigo).toBe('TRAVA');
      expect(Date.now() - ini).toBeGreaterThanOrEqual(700);
      expect(await existe(c, 'public.nunca')).toBe(false);
      await dono.query('SELECT pg_catalog.pg_advisory_unlock($1::int, $2::int)', [...CHAVE_TRAVA]);
      expect((await executar(c, { dir })).aplicadas).toEqual(['0001_x.sql']);
    } finally {
      await dono.end();
      await c.end();
    }
  });

  it('dois processos reais do db:migrar ao mesmo tempo: a 0100 é aplicada uma única vez', async () => {
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    try {
      const [x, y] = await Promise.all([rodarScript('migrar.ts', ['--banco', b]), rodarScript('migrar.ts', ['--banco', b])]);
      expect([x.codigo, y.codigo]).toEqual([0, 0]);
      const aplicou = [x, y].reduce((n, r) => n + (r.saida.match(/^aplicada 0100_/gm)?.length ?? 0), 0);
      expect(aplicou).toBe(1);
      expect(await nomes(a2)).toHaveLength(lerMigracoes(DIR_MIGRACOES_REAIS).length);
    } finally {
      await a2.end();
    }
  });
});
