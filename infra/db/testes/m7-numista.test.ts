import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/** 0480: ficha técnica pelo Numista (material, peso, diâmetro) nas moedas avulsas, com cota diária e cache por moeda. */
interface Resp { status: number; corpo: Record<string, any> & { codigo?: string } } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, any>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
async function rpcS(fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
async function rpcI(fn: string, dados: unknown = {}): Promise<Resp> {
  const r = await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe()), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
interface Conta { id: string; hash: string }
async function mkConta(): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [id, sha(`e-${uniq()}`)]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', now())`, [hash, id]);
  return { id, hash };
}
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 1 real 1998', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 1500, quantidade: 1, replica: false };
async function anuncio(c: Conta, extra: Record<string, unknown>, ativo = true): Promise<{ id: string; numero: number }> {
  const r = await rpcS('anuncio_criar', c.hash, { ...DADOS, ...extra });
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  if (ativo) await adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [r.corpo.id]);
  const numero = Number((await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [r.corpo.id]))[0]!.numero);
  return { id: r.corpo.id as string, numero };
}
const usadasHoje = async (): Promise<number> =>
  (await q<{ c: number }>(`SELECT COALESCE((SELECT consultas FROM balcao.numista_uso WHERE dia = (now() AT TIME ZONE 'America/Sao_Paulo')::date), 0) AS c`))[0]!.c;

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0480');
  const l = await abrirLogins(adm, banco, 'service_role', 1);
  bff = l.clientes;
  fecharBff = l.fechar;
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0480: ficha técnica pelo Numista', () => {
  it('só moeda avulsa no ar, não réplica, com país, denominação e ano; uma vez por moeda; reserva 4 consultas por item', async () => {
    const c = await mkConta();
    const a = await anuncio(c, { campos_dominio: { pais: 'Brasil', denominacao: '1  Real', ano: 1998, material: 'Bimetálica (do vendedor)' } });
    await anuncio(c, { campos_dominio: { pais: 'brasil', denominacao: '1 real', ano: 1998 } });                  // mesma moeda: uma chave só
    await anuncio(c, { replica: true, campos_dominio: { pais: 'Brasil', denominacao: '50 centavos', ano: 2012 } }); // réplica: não
    await anuncio(c, { campos_dominio: { pais: 'Brasil', denominacao: '25 centavos' } });                          // sem ano: não
    await anuncio(c, { campos_dominio: { pais: 'Brasil', denominacao: '5 centavos', ano: 2001 } }, false);          // rascunho: não
    await anuncio(c, { tipo: 'cedula', campos_dominio: { pais: 'Brasil', denominacao: '2 reais', ano: 2001 } });   // cédula: não

    expect((await rpcI('numista_pendentes', { limite: 9 })).status).toBe(400);
    expect((await rpcI('numista_pendentes', { limite: 2, outro: 1 })).status).toBe(400);
    const p = await rpcI('numista_pendentes', { limite: 5 });
    expect(p.status).toBe(200);
    expect(p.corpo.itens).toHaveLength(1);
    expect(p.corpo.itens[0]).toMatchObject({ chave: 'brasil|1 real|1998', ano: 1998 });
    expect(await usadasHoje()).toBe(4);

    // Achado com 2 consultas: devolve as 2 que sobraram da reserva.
    const g = await rpcI('numista_gravar', { chave: 'brasil|1 real|1998', situacao: 'achado', consultas: 2, numista_id: 3817, material: 'Bimetálica', peso_g: 7.84, diametro_mm: 27 });
    expect(g.status, JSON.stringify(g.corpo)).toBe(200);
    expect(await usadasHoje()).toBe(2);
    expect((await rpcI('numista_pendentes', { limite: 5 })).corpo.itens).toEqual([]);

    // Página pública: completa só o que o vendedor deixou em branco (o material dele fica).
    const pub = await rpcS('anuncio_publico', null, { numero: a.numero });
    expect(pub.status).toBe(200);
    expect(pub.corpo.campos_dominio).toMatchObject({ material: 'Bimetálica (do vendedor)', peso_g: 7.84, diametro_mm: 27 });
    expect(pub.corpo.ficha_numista).toEqual(['diametro_mm', 'peso_g']);
  });

  it('réplica e anúncio sem ficha não recebem nada (ficha_numista nula)', async () => {
    const c = await mkConta();
    const r = await anuncio(c, { replica: true, campos_dominio: { pais: 'Brasil', denominacao: '1 real', ano: 1998 } });
    const pub = await rpcS('anuncio_publico', null, { numero: r.numero });
    expect(pub.corpo.ficha_numista).toBeNull();
    expect(pub.corpo.campos_dominio).not.toHaveProperty('peso_g');
    const s = await anuncio(c, { campos_dominio: { pais: 'Brasil', denominacao: '1 cruzeiro', ano: 1945 } });
    expect((await rpcS('anuncio_publico', null, { numero: s.numero })).corpo.ficha_numista).toBeNull();
  });

  it('validação do resultado; erro devolve a reserva e espera 1 dia; não achado espera 30 dias; cota fecha o dia', async () => {
    const base = { chave: 'brasil|1 cruzeiro|1945', consultas: 1 };
    expect((await rpcI('numista_gravar', { ...base, situacao: 'achado' })).status).toBe(400);                                 // sem id
    expect((await rpcI('numista_gravar', { ...base, situacao: 'achado', numista_id: 957 })).status).toBe(400);               // sem dado
    expect((await rpcI('numista_gravar', { ...base, situacao: 'nao_achado', material: 'Bronze' })).status).toBe(400);
    expect((await rpcI('numista_gravar', { ...base, situacao: 'talvez' })).status).toBe(400);
    expect((await rpcI('numista_gravar', { ...base, consultas: 5, situacao: 'erro' })).status).toBe(400);
    expect((await rpcI('numista_gravar', { ...base, situacao: 'achado', numista_id: 957, peso_g: -1 })).status).toBe(400);

    const p = await rpcI('numista_pendentes', { limite: 5 });
    expect(p.corpo.itens.map((i: { chave: string }) => i.chave)).toEqual(['brasil|1 cruzeiro|1945']);
    const antes = await usadasHoje();
    expect((await rpcI('numista_gravar', { ...base, consultas: 0, situacao: 'erro' })).status).toBe(200);
    expect(await usadasHoje()).toBe(antes - 4);
    expect((await rpcI('numista_pendentes', { limite: 5 })).corpo.itens).toEqual([]);                                    // espera 1 dia
    await adm.query(`UPDATE balcao.numista_ref SET buscado_em = now() - interval '25 hours' WHERE chave = $1`, [base.chave]);
    expect((await rpcI('numista_pendentes', { limite: 5 })).corpo.itens).toHaveLength(1);                                  // voltou
    expect((await rpcI('numista_gravar', { ...base, situacao: 'nao_achado' })).status).toBe(200);
    expect((await rpcI('numista_pendentes', { limite: 5 })).corpo.itens).toEqual([]);
    await adm.query(`UPDATE balcao.numista_ref SET buscado_em = now() - interval '31 days' WHERE chave = $1`, [base.chave]);
    expect((await rpcI('numista_pendentes', { limite: 5 })).corpo.itens).toHaveLength(1);                                  // 30 dias depois
    expect((await rpcI('numista_gravar', { ...base, situacao: 'cota' })).status).toBe(200);
    expect(await usadasHoje()).toBeGreaterThanOrEqual(50);
    expect((await rpcI('numista_pendentes', { limite: 5 })).corpo.itens).toEqual([]);                                      // dia fechado
  });

  it('as tabelas novas não são lidas pelo papel da API nem pela leitura pública', async () => {
    const t = await q<{ acl: string }>(`SELECT c.relacl::text AS acl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'balcao' AND c.relname IN ('numista_ref', 'numista_uso')`);
    expect(t).toHaveLength(2);
    for (const x of t) expect(x.acl).not.toMatch(/service_role|anon|authenticated|balcao_leitura/);
  });
});
