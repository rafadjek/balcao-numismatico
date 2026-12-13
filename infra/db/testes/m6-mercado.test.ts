import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { carregarMercado, type LinhaMercado } from '../../../scripts/mercado.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/** 0510: faixa de mercado, piso do metal, termômetro e garimpo. Números INVENTADOS (nenhum dado de catálogo). */
interface Resp { status: number; corpo: Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
let adm: pg.Client; let m: pg.Client; let bff: pg.Client[] = []; let fecharBff: () => Promise<void> = async () => {};
const ctx = (): string => JSON.stringify({ req_id: `req-${crypto.randomBytes(6).toString('hex')}` });
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const rpcS = async (fn: string, d: unknown): Promise<Resp> => (await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}(NULL, $1::jsonb, $2::jsonb) AS r`, [ctx(), JSON.stringify(d)])).rows[0]!.r;
const rpcI = async (fn: string, d: unknown): Promise<Resp> => (await (bff[0] as pg.Client).query<{ r: Resp }>(`SELECT api.${fn}($1::jsonb, $2::jsonb) AS r`, [ctx(), JSON.stringify(d)])).rows[0]!.r;
const L = (x: Partial<LinhaMercado>): LinhaMercado => ({ tipo: 'moeda', den: '1000 reis', ano: 1907, cons: 'MBC', tema: '', baixo: 5000, alto: 9000, prata_g: 0, ouro_g: 0, ...x });
const LINHAS = [
  L({ prata_g: 9 }), L({ den: '20000 réis', baixo: null, alto: null, ouro_g: 16 }), L({ den: '1 real', ano: 1998, baixo: 600, alto: 2300 }),
  L({ den: '1 real', ano: 1998, tema: 'direitos humanos', baixo: 18000, alto: 26000 }), L({ den: '2 reais', ano: 2001, tipo: 'cedula', baixo: 3000, alto: 6000 }),
  L({ den: '5 cruzeiros', ano: 1970, baixo: 4000, alto: 8000 })
];
const P = { tipo: 'moeda', denominacao: '1000 Réis', ano: 1907, conservacao: 'MBC', pais: 'Brasil' };
const est = async (d: Record<string, unknown>) => (await rpcS('referencia_preco', { ...P, ...d })).corpo.estimativa;

async function anuncio(preco: number | null, item: Record<string, unknown> = {}, an: Record<string, unknown> = {}): Promise<{ id: string; numero: number }> {
  const conta = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [conta, sha(conta)]);
  const a = { titulo: 'Moeda 1000 reis 1907', tipo: 'moeda', categoria: 'peca_avulsa', quantidade: 1, replica: false, ...an };
  const r = await adm.query<{ id: string; numero: string }>(
    `INSERT INTO balcao.anuncio (dono_id, titulo, descricao, tipo, categoria, quantidade, replica, preco_centavos, estado, aprovado_em)
     VALUES ($1, $2, 'Descricao ficticia longa', $3, $4, $5, $6, $7, 'ativo', now()) RETURNING id, numero`,
    [conta, a.titulo, a.tipo, a.categoria, a.quantidade, a.replica, preco]);
  const i = { pais: 'Brasil', denominacao: '1.000 réis', ano: 1907, conservacao: 'MBC', certificadora: null, ...item };
  await adm.query(`INSERT INTO balcao.item (anuncio_id, ordem, pais, denominacao, ano, conservacao, certificadora) VALUES ($1, 1, $2, $3, $4, $5, $6)`,
    [r.rows[0]!.id, i.pais, i.denominacao, i.ano, i.conservacao, i.certificadora]);
  return { id: r.rows[0]!.id, numero: Number(r.rows[0]!.numero) };
}
const sinal = async (n: number) => (await rpcS('anuncio_garimpo', { numero: n })).corpo;

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco); m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0510');
  const l = await abrirLogins(adm, banco, 'service_role', 1); bff = l.clientes; fecharBff = l.fechar;
  await adm.query('BEGIN'); expect(await carregarMercado(adm, LINHAS)).toBe(LINHAS.length); await adm.query('COMMIT');
}, 120_000);
beforeEach(async () => { await adm.query('DELETE FROM balcao.metal_cotacao'); expect((await rpcI('metal_gravar', { prata: 800, ouro: 69000 })).status).toBe(200); });
afterAll(async () => { await fecharBff(); await m?.end().catch(() => {}); await adm?.end().catch(() => {}); await descartarBancos(); });

describe('faixa de mercado (0510)', () => {
  it('prata nunca fica abaixo do metal; ouro traz só o piso', async () => {
    expect(await est({})).toEqual({ baixo_centavos: 7200, alto_centavos: 9000, metal_centavos: 7200, metal: 'prata' });
    expect(await est({ denominacao: '20 mil réis' })).toEqual({ baixo_centavos: 1104000, alto_centavos: null, metal_centavos: 1104000, metal: 'ouro' });
  });
  it('cotação velha não conta: prata volta à faixa e ouro fica sem estimativa', async () => {
    await adm.query(`UPDATE balcao.metal_cotacao SET cotado_em = now() - interval '8 days'`);
    expect(await est({})).toEqual({ baixo_centavos: 5000, alto_centavos: 9000, metal_centavos: null, metal: null });
    expect(await est({ denominacao: '20000 réis' })).toBeNull();
  });
  it('a denominação casa escrita de vários jeitos', async () => {
    for (const d of ['1.000 RÉIS', '1000 reis', ' 1 mil  réis ', '1000 Réis (estrelas soltas)']) expect((await est({ denominacao: d }))?.alto_centavos, d).toBe(9000);
    for (const d of ['1 Real', 'R$ 1', '1 reais']) expect((await est({ denominacao: d, ano: 1998 }))?.baixo_centavos, d).toBe(600);
    expect((await est({ tipo: 'cedula', denominacao: '2 Reais', ano: 2001 }))?.alto_centavos).toBe(6000);
  });
  it('comemorativa com mercado próprio só pelo título', async () => {
    expect((await est({ denominacao: '1 real', ano: 1998, titulo: 'Moeda Direitos Humanos 1998' }))?.baixo_centavos).toBe(18000);
    expect((await est({ denominacao: '1 real', ano: 1998, titulo: 'Moeda 1 real 1998' }))?.baixo_centavos).toBe(600);
  });
  it('sem estimativa: outro país, graduada, variante, erro, réplica, lote e ano sem referência', async () => {
    expect(await est({ pais: 'Portugal' })).toBeNull();
    expect((await rpcS('referencia_preco', { tipo: 'moeda', denominacao: '1000 réis', ano: 1907, conservacao: 'MBC' })).corpo.estimativa).toBeNull();
    for (const t of ['1000 réis NGC MS64', '1000 réis reverso invertido', 'Erro de cunhagem', 'BONÉ 1000 réis', 'Lote 1000 réis', 'Réplica de 1000 réis', 'Moeda falsa', 'Cunho trincado']) expect(await est({ titulo: t }), t).toBeNull();
    expect((await est({ titulo: 'Moeda de ferro e terror, fórmula aprovada' }))?.alto_centavos).toBe(9000); // não confunde pedaço de palavra
    expect(await est({ ano: 1906 })).toBeNull();
    expect(await est({ conservacao: 'R' })).toBeNull();
    const cr = await rpcS('referencia_preco', { tipo: 'moeda', denominacao: '5 cruzeiros', ano: 1970, conservacao: 'MBC' });
    expect(cr.corpo.estimativa.baixo_centavos).toBe(4000); // cruzeiro só existe no Brasil
  });
  it('entrada estranha é recusada ou não acha nada, nunca quebra', async () => {
    for (const d of [{ pais: 1 }, { titulo: 'x'.repeat(161) }, { pais: 'x'.repeat(61) }, { outro: 1 }]) expect((await rpcS('referencia_preco', { ...P, ...d })).status).toBe(400);
    for (const t of ["'; DROP TABLE x; --", '(((', '\\', '%_%', '🪙🪙']) expect((await rpcS('referencia_preco', { ...P, denominacao: t, titulo: t })).status).toBe(200);
  });
});

describe('cotação do metal (0510)', () => {
  it('pendente só depois de 12 h; recusa valor absurdo e salto grande', async () => {
    expect((await rpcI('metal_pendente', {})).corpo.pendente).toBe(false);
    await adm.query(`UPDATE balcao.metal_cotacao SET cotado_em = now() - interval '13 hours'`);
    expect((await rpcI('metal_pendente', {})).corpo.pendente).toBe(true);
    for (const d of [{ prata: 0, ouro: 69000 }, { prata: 800 }, { prata: '800', ouro: 69000 }, { prata: 8000, ouro: 69000 }, { prata: 800, ouro: 69000, x: 1 }]) expect((await rpcI('metal_gravar', d)).status, JSON.stringify(d)).toBe(400);
    expect((await rpcI('metal_gravar', { prata: 810.55, ouro: 70000 })).status).toBe(200);
  });
});

describe('garimpo com estimativa (0510)', () => {
  it('abaixo do metal, abaixo da faixa, dentro dela e fora das regras', async () => {
    const metal = await anuncio(6000); const dentro = await anuncio(7000); const faixa = await anuncio(3000, { denominacao: '5 cruzeiros', ano: 1970 });
    const baratinha = await anuncio(100, { denominacao: '1 real', ano: 1998 }); const rep = await anuncio(6000, {}, { replica: true });
    const ngc = await anuncio(6000, { certificadora: 'NGC' }); const lote = await anuncio(6000, {}, { categoria: 'lote_colecao', quantidade: 3 }); const comb = await anuncio(null);
    expect((await sinal(metal.numero)).abaixo).toEqual({ base: 'metal', medio_centavos: 7200, n: 0, percentual: 17 });
    expect((await sinal(dentro.numero)).abaixo).toBeNull();
    expect((await sinal(faixa.numero)).abaixo).toEqual({ base: 'estimativa', medio_centavos: 4000, n: 0, percentual: 25 });
    for (const a of [baratinha, rep, ngc, lote, comb]) expect((await sinal(a.numero)).abaixo).toBeNull();
    expect((await sinal(ngc.numero)).mercado).toBeNull();
    const l = (await rpcS('garimpo_publicos', {})).corpo.itens as { codigo: string; garimpo: unknown }[];
    expect(l.map((x) => x.codigo).sort()).toEqual([`#NUM-${metal.numero}`, `#NUM-${faixa.numero}`].sort());
    expect(l.find((x) => x.codigo === `#NUM-${metal.numero}`)?.garimpo).toEqual({ variante: null, abaixo_percentual: 17, base: 'metal' });
  });
  it('com 5 vendas daqui, valem as vendas e não a estimativa', async () => {
    for (let i = 0; i < 5; i++) {
      const v = crypto.randomUUID(); const c = crypto.randomUUID();
      for (const id of [v, c]) await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [id, sha(id)]);
      await adm.query(`INSERT INTO balcao.negociacao (vendedor_id, comprador_id, valor_declarado, estado, confirmada_em, dados_comparacao) VALUES ($1, $2, 6000, 'confirmada', now(), $3::jsonb)`,
        [v, c, JSON.stringify({ tipo: 'moeda', categoria: 'peca_avulsa', quantidade: 1, replica: false, amostra_valida: true, item: { denominacao: '1.000 réis', ano: 1907, conservacao: 'MBC' } })]);
    }
    const a = await anuncio(5900);
    expect((await sinal(a.numero)).abaixo).toBeNull();
    const lista = (await rpcS('garimpo_publicos', { limite: 60 })).corpo.itens as { codigo: string }[]; // a lista diz o mesmo que o anúncio
    expect(lista.map((x) => x.codigo)).not.toContain(`#NUM-${a.numero}`);
    expect((await sinal((await anuncio(3000)).numero)).abaixo).toMatchObject({ base: 'vendas', n: 5, medio_centavos: 6000, percentual: 50 });
  });
  it('STRESS: 600 anúncios ativos e 4.000 faixas, lista em menos de 1,5 s', async () => {
    await adm.query(`INSERT INTO balcao.mercado_ref (tipo, den, ano, conservacao, baixo_centavos, alto_centavos) SELECT 'moeda', 'x ' || g, 1900, 'MBC', 5000, 9000 FROM generate_series(1, 4000) g`);
    const dono = crypto.randomUUID();
    await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', 'ativa')`, [dono, sha(dono)]);
    await adm.query(`WITH a AS (INSERT INTO balcao.anuncio (dono_id, titulo, descricao, tipo, categoria, quantidade, replica, preco_centavos, estado, aprovado_em)
      SELECT $1, 'Moeda 5 cruzeiros 1970', 'Descricao ficticia longa', 'moeda', 'peca_avulsa', 1, false, 2000 + g, 'ativo', now() FROM generate_series(1, 600) g RETURNING id)
      INSERT INTO balcao.item (anuncio_id, ordem, pais, denominacao, ano, conservacao) SELECT id, 1, 'Brasil', '5 cruzeiros', 1970, 'MBC' FROM a`, [dono]);
    await adm.query('ANALYZE balcao.anuncio; ANALYZE balcao.item; ANALYZE balcao.mercado_ref');
    const t = performance.now(); const r = await rpcS('garimpo_publicos', { limite: 60 }); const ms = performance.now() - t;
    expect(r.corpo.itens).toHaveLength(60);
    console.log(`garimpo com 600 anúncios: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(1500);
  }, 60_000);
});
