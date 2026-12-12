import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import {
  DIAS_PARA_DESFAZER_VENDA, ESTADOS, HORAS_MODERADOR_UNICO, LIMITE_ANUNCIOS_PADRAO, TRANSICOES_PERMITIDAS, validarTransicao,
  type Ator, type ContextoTransicao, type Estado, type OrigemPausa, type PapelAtor,
} from '@balcao/shared/dominio';
import { LIMITE_FOTO_REPETIDA } from '../../../packages/foto/src/assinatura.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/** L3B1a: banco dos anúncios (0120). Banco real, conexões reais do BFF (service_role), relógio mexido reescrevendo datas. */
interface Resp { status: number; corpo: Record<string, unknown> & { codigo?: string } }
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: sha('ip-teste') });
const UF = 'SP';
let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;

const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown, ctx: unknown = ctxDe()): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctx), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const R = (fn: string, sessao: string | null, dados: unknown = {}): Promise<Resp> => rpc(bff[0] as pg.Client, fn, sessao, dados);
const cfg = (chave: string, valor: number): Promise<unknown> => adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, valor]);

interface Conta { id: string; hash: string }
async function mkConta(estado = 'ativa'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', $3, $4)`, [id, sha(`e-${uniq()}`), UF, estado]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day')`, [hash, id]);
  return { id, hash };
}
const mkPapel = (c: Conta, papel: 'moderador' | 'admin'): Promise<unknown> => adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, $2)`, [c.id, papel]);
const DADOS_MOEDA = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda ficticia de teste', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC', peso_g: 5.1, diametro_mm: 25, anomalias: ['mula'] } };

async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
/** Assinatura do A20 (37 quadros de 512 bits, em hexadecimal) com bits aleatórios: longe de qualquer outra. */
const assinaturaAleatoria = (): string => crypto.randomBytes(37 * 64).toString('hex');
/** A mesma assinatura com `n` bits trocados em TODOS os quadros (simula recompressão). */
function mexer(sig: string, n: number): string {
  const b = Buffer.from(sig, 'hex');
  for (let q = 0; q < 37; q++) for (let i = 0; i < n; i++) b[q * 64 + i]! ^= 1;
  return b.toString('hex');
}
/** Foto privada com assinatura (e SHA) escolhidos. */
async function fotoCom(c: Conta, sig: string, shaPx = sha(`f-${uniq()}`)): Promise<string> {
  const arr = Array.from({ length: 37 }, (_, i) => `x${sig.slice(i * 128, i * 128 + 128)}`);
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256, assinatura, phash)
    VALUES ($1, 'privada', 1000, 800, 600, $2, $3::text[]::bit(512)[], substring(($3::text[])[1]::bit(512) FROM 1 FOR 256)::bit(256)) RETURNING id`, [c.id, shaPx, arr]))[0]!.id;
}
/** Rascunho completo e válido para enviar (2 fotos, declaração). */
async function rascunho(c: Conta, extra: Record<string, unknown> = {}): Promise<{ id: string; versao: number }> {
  const r = await R('anuncio_criar', c.hash, { ...DADOS_MOEDA, ...extra });
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const id = r.corpo.id as string;
  const f1 = await fotoPrivada(c); const f2 = await fotoPrivada(c);
  const e = await R('anuncio_editar', c.hash, { id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  return { id, versao: e.corpo.versao as number };
}
const T = async (id: string, para: string, papel: string, ator: string | null, versao: number | null, op: Record<string, unknown> = {}): Promise<Resp> =>
  (await q<{ r: Resp }>(`SELECT interno.transicionar($1, $2, $3, $4, $5, $6::jsonb, 'req-teste-1') AS r`, [id, para, papel, ator, versao, JSON.stringify(op)]))[0]!.r;
const estadoDe = async (id: string): Promise<{ estado: string; versao: number }> => (await q<{ estado: string; versao: number }>(`SELECT estado, versao FROM balcao.anuncio WHERE id = $1`, [id]))[0]!;
/** Coloca o anúncio num estado por SQL de administrador (preparo do cenário; só a função interna muda estado em produção). */
async function forcar(id: string, estado: string, extra: { vendidoHa?: number; removidoPor?: string } = {}): Promise<void> {
  await adm.query(`UPDATE balcao.anuncio SET estado = $2, vendido_em = CASE WHEN $2 = 'vendido' THEN now() - ($3::int * interval '1 day') END,
    removido_em = CASE WHEN $2 = 'removido' THEN now() END, removido_por_tipo = CASE WHEN $2 = 'removido' THEN $4 END,
    confirmado_venda_em = NULL, aprovado_em = CASE WHEN $2 IN ('ativo','vendido','pausado') THEN COALESCE(aprovado_em, now()) ELSE aprovado_em END WHERE id = $1`, [id, estado, extra.vendidoHa ?? 0, extra.removidoPor ?? null]);
  await adm.query(`UPDATE balcao.pausa SET encerrada_em = now() WHERE anuncio_id = $1 AND encerrada_em IS NULL`, [id]);
}
const pausar = (id: string, origem: string): Promise<unknown> => adm.query(`INSERT INTO balcao.pausa (anuncio_id, origem, motivo) VALUES ($1, $2, 'teste')`, [id, origem]);
const publico = async (id: string): Promise<Resp> => {
  const num = (await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [id]))[0]!.numero;
  return R('anuncio_publico', null, { numero: Number(num) });
};

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  // 0420: estes testes cobrem a fila de aprovação manual (publicacao_automatica = 0, o freio de emergência).
  await adm.query(`UPDATE balcao.config SET valor = '0' WHERE chave = 'publicacao_automatica'`);
  const l = await abrirLogins(adm, banco, 'service_role', 40);
  bff = l.clientes;
  fecharBff = l.fechar;
});
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('0120: estrutura e acesso', () => {
  it('sem violações; 9 tabelas com RLS ligada e forçada; leitura pública só vê colunas e linhas públicas; nenhuma coluna de contato ou interna', async () => {
    expect(await violacoes(adm)).toEqual([]);
    const t = await q<{ relname: string; dono: string; rls: boolean; forcada: boolean; acl: string }>(
      `SELECT c.relname, pg_get_userbyid(c.relowner) AS dono, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada, c.relacl::text AS acl FROM pg_class c
        WHERE c.oid = ANY (ARRAY['balcao.anuncio','balcao.item','balcao.foto','balcao.anuncio_versao','balcao.preco_historico','balcao.pausa','balcao.decisao','balcao.anuncio_evento','balcao.evento_seguranca']::regclass[])`);
    expect(t).toHaveLength(9);
    for (const x of t) {
      expect([x.dono, x.rls, x.forcada]).toEqual(['balcao_app', true, true]);
      expect(x.acl).not.toMatch(/service_role|anon|authenticated|balcao_contato|balcao_auditor|(^|[{,])=/);
    }
    const cols = await q<{ tabela: string; col: string }>(`SELECT c.relname AS tabela, a.attname AS col FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relnamespace = 'balcao'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('balcao_leitura', c.oid, a.attnum, 'SELECT') ORDER BY 1, 2`);
    const porTabela = (t2: string): string[] => cols.filter((x) => x.tabela === t2).map((x) => x.col);
    expect(cols.map((x) => x.tabela).filter((v, i, a) => a.indexOf(v) === i).sort()).toEqual(['anuncio', 'foto', 'item']);
    for (const proibida of ['versao', 'enviado_em', 'confirmado_venda_em', 'conteudo_apagado_em', 'removido_por_tipo', 'declaracoes_em', 'origem', 'edicao_sensivel_desde_aprovacao', 'criado_em', 'atualizado_em', 'removido_em', 'disponivel_confirmado_em']) {
      expect(porTabela('anuncio')).not.toContain(proibida);
    }
    expect(porTabela('foto')).not.toEqual(expect.arrayContaining(['sha256']));
    expect(porTabela('foto')).not.toContain('phash');
    expect(porTabela('foto')).not.toContain('dono_id');
    for (const tab of ['pausa', 'decisao', 'anuncio_versao', 'preco_historico', 'anuncio_evento', 'evento_seguranca', 'conta', 'contato', 'sessao']) {
      expect(await comoPapel(adm, 'balcao_leitura', `SELECT * FROM balcao.${tab}`), tab).toEqual({ ok: false, code: '42501' });
    }
    expect(await comoPapel(adm, 'balcao_leitura', 'SELECT versao FROM balcao.anuncio')).toEqual({ ok: false, code: '42501' });
    expect(await comoPapel(adm, 'balcao_leitura', 'DELETE FROM balcao.anuncio')).toEqual({ ok: false, code: '42501' });
    for (const papel of ['balcao_app', 'balcao_contato', 'balcao_auditor']) {
      expect(await comoPapel(adm, papel === 'balcao_app' ? 'balcao_contato' : papel, 'SELECT * FROM balcao.anuncio')).toEqual({ ok: false, code: '42501' });
    }
    expect((await comoPapel(adm, 'balcao_app', 'TRUNCATE balcao.anuncio')).ok).toBe(false);
    // service_role (conexão real) não toca tabela nem função interna
    await expect((bff[0] as pg.Client).query('SELECT * FROM balcao.anuncio')).rejects.toMatchObject({ code: '42501' });
    await expect((bff[0] as pg.Client).query(`SELECT interno.transicionar(gen_random_uuid(), 'ativo', 'sistema', NULL, NULL, '{}'::jsonb, NULL)`)).rejects.toMatchObject({ code: '42501' });
  });

  it('configuração: chaves novas com faixas validadas e valores iniciais da spec (10 criações/24 h, 30 ativos+pendentes, 7 dias, 24 h) iguais às constantes de estados.ts', async () => {
    const v = Object.fromEntries((await q<{ chave: string; valor: number }>(`SELECT chave, valor FROM balcao.config WHERE chave LIKE 'anuncio\\_%' OR chave LIKE 'foto\\_%'`)).map((x) => [x.chave, x.valor]));
    expect(v.anuncio_limite_ativos).toBe(LIMITE_ANUNCIOS_PADRAO);
    expect(v.anuncio_desfazer_dias).toBe(DIAS_PARA_DESFAZER_VENDA);
    expect(v.anuncio_moderador_unico_h).toBe(HORAS_MODERADOR_UNICO);
    expect([v.anuncio_criacoes_max, v.anuncio_criacoes_janela_h]).toEqual([10, 24]);
    for (const [k, val] of [['anuncio_limite_ativos', '0'], ['anuncio_limite_ativos', '10001'], ['anuncio_criacoes_max', '"10"'], ['foto_reserva_s', '9'], ['anuncio_fotos_max', '21']] as const) {
      await expect(adm.query(`UPDATE balcao.config SET valor = $2::jsonb WHERE chave = $1`, [k, val])).rejects.toMatchObject({ code: '23514' });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 49 pares x atores: a regra em SQL (interno.decidir_transicao) comparada com validarTransicao de estados.ts
// ---------------------------------------------------------------------------------------------------------------
const ATORES: Array<{ nome: string; papel: PapelAtor; id?: string }> = [
  { nome: 'dono', papel: 'dono', id: 'D' }, { nome: 'dono alheio', papel: 'dono', id: 'X' }, { nome: 'dono sem id', papel: 'dono' },
  { nome: 'moderador', papel: 'moderador', id: 'M' }, { nome: 'moderador decisor', papel: 'moderador', id: 'P' }, { nome: 'moderador é o dono', papel: 'moderador', id: 'D' },
  { nome: 'admin', papel: 'admin', id: 'A' }, { nome: 'moderador sem id', papel: 'moderador' }, { nome: 'sistema', papel: 'sistema' },
];
const ORIGENS: OrigemPausa[] = ['dono', 'inatividade', 'denuncia', 'moderador', 'suspensao', 'exclusao'];
function prng(seed: number): () => number { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
const AGORA = 1_900_000_000_000;
function sorteio(r: () => number): ContextoTransicao {
  const b = (): boolean | undefined => { const x = r(); return x < 0.2 ? undefined : x < 0.6; };
  const c: ContextoTransicao = {};
  const set = <K extends keyof ContextoTransicao>(k: K, v: ContextoTransicao[K] | undefined): void => { if (v !== undefined) c[k] = v; };
  set('donoId', r() < 0.1 ? undefined : 'D'); set('contaDonoAtiva', b());
  set('pausasAbertas', r() < 0.15 ? undefined : ORIGENS.filter(() => r() < 0.28));
  set('origemPausa', r() < 0.25 ? undefined : ORIGENS[Math.floor(r() * 6)]);
  set('motivo', ['', '   ', 'x', undefined, 'motivo valido'][Math.floor(r() * 5)]);
  for (const k of ['validacaoCompleta', 'checklistOk', 'edicaoSensivel', 'edicaoSensivelDesdeAprovacao', 'confirmacaoExplicita', 'contestacaoProcedente', 'existeOutroModeradorApto', 'justificativaNova', 'temHistorico', 'compradorConfirmou'] as const) set(k, b());
  set('decisorAnteriorId', ['P', 'M', 'D', undefined][Math.floor(r() * 4)]);
  set('decididoEm', r() < 0.2 ? undefined : AGORA - Math.floor(r() * 72) * 3_600_000 - Math.floor(r() * 3) * 1000);
  set('removidoPor', ['dono', 'moderador', 'exclusao', undefined][Math.floor(r() * 4)] as ContextoTransicao['removidoPor']);
  set('origemRemocao', ['exclusao', 'dono', 'moderador', undefined][Math.floor(r() * 4)] as ContextoTransicao['origemRemocao']);
  set('vendidoEm', r() < 0.1 ? undefined : AGORA - Math.floor(r() * 12 * 86_400_000));
  set('agora', r() < 0.05 ? undefined : AGORA);
  set('ativosMaisPendentes', Math.floor(r() * 33)); set('limiteAnuncios', 30);
  return c;
}
const paraSql = (c: ContextoTransicao): Record<string, unknown> => ({ ...c, diasDesfazer: DIAS_PARA_DESFAZER_VENDA, horasModeradorUnico: HORAS_MODERADOR_UNICO, limiteAnuncios: c.limiteAnuncios ?? LIMITE_ANUNCIOS_PADRAO });
const norm = (x: ReturnType<typeof validarTransicao>): unknown => x.ok
  ? { ok: true, de: x.de, para: x.para, apagarLinha: x.apagarLinha, revisaoUnica: x.revisaoUnica, aumentaContagem: x.aumentaContagem }
  : { ok: false, codigo: x.codigo, http: x.http };

describe('as 49 combinações: SQL x estados.ts', () => {
  it('a tabela tem 21 pares permitidos e 28 recusados; o SQL dá os mesmos 49 resultados (com contexto favorável) e os mesmos códigos', async () => {
    const casos: Array<{ de: Estado; para: Estado; ator: Ator; ctx: ContextoTransicao }> = [];
    const favoravel: ContextoTransicao = { donoId: 'D', contaDonoAtiva: true, pausasAbertas: [], origemPausa: 'dono', motivo: 'm', validacaoCompleta: true, checklistOk: true, edicaoSensivel: true,
      confirmacaoExplicita: true, contestacaoProcedente: true, removidoPor: 'moderador', origemRemocao: 'exclusao', vendidoEm: AGORA - 86_400_000, agora: AGORA, compradorConfirmou: false,
      existeOutroModeradorApto: true, ativosMaisPendentes: 1, limiteAnuncios: 30 };
    for (const de of ESTADOS) for (const para of ESTADOS) for (const a of ATORES) {
      casos.push({ de, para, ator: { papel: a.papel, ...(a.id ? { id: a.id } : {}) }, ctx: { ...favoravel, origemPausa: a.papel === 'dono' ? 'dono' : a.papel === 'sistema' ? 'inatividade' : 'moderador' } });
    }
    const permitidos = ESTADOS.flatMap((de) => ESTADOS.filter((p) => TRANSICOES_PERMITIDAS[de].includes(p)));
    expect(permitidos).toHaveLength(21);
    expect(ESTADOS.length ** 2 - permitidos.length).toBe(28);
    const sql = await q<{ i: number; r: unknown }>(
      `SELECT (e.ord - 1)::int AS i, interno.decidir_transicao(e.v ->> 'de', e.v ->> 'para', e.v -> 'ator' ->> 'papel', e.v -> 'ator' ->> 'id', e.v -> 'ctx') AS r
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY e(v, ord)`,
      [JSON.stringify(casos.map((c) => ({ ...c, ctx: paraSql(c.ctx) })))]);
    expect(sql).toHaveLength(49 * ATORES.length);
    let permitidosOk = 0;
    for (const { i, r } of sql) {
      const c = casos[i]!;
      const ts = validarTransicao(c.de, c.para, c.ator, c.ctx);
      const s = r as { ok: boolean; codigo?: string; http?: number; para?: string; apagarLinha?: boolean; revisaoUnica?: boolean; aumentaContagem?: boolean; de?: string };
      const visto = s.ok ? { ok: true, de: s.de, para: s.para, apagarLinha: s.apagarLinha, revisaoUnica: s.revisaoUnica, aumentaContagem: s.aumentaContagem } : { ok: false, codigo: s.codigo, http: s.http };
      expect(visto, `${c.de}>${c.para} ${c.ator.papel}/${c.ator.id ?? '-'}`).toEqual(norm(ts));
      if (ts.ok) permitidosOk++;
    }
    expect(permitidosOk).toBeGreaterThanOrEqual(21);
    // os 28 fora da tabela: TRANSICAO_INVALIDA 409 para todos os atores
    const fora = sql.filter(({ i }) => !TRANSICOES_PERMITIDAS[casos[i]!.de].includes(casos[i]!.para));
    expect(fora).toHaveLength(28 * ATORES.length);
    expect(fora.every(({ r }) => (r as { codigo: string; http: number }).codigo === 'TRANSICAO_INVALIDA' && (r as { http: number }).http === 409)).toBe(true);
  });

  it('com 40 mil contextos sorteados (todos os campos, todos os atores, os 49 pares) o SQL e o TypeScript nunca divergem', async () => {
    const r = prng(20261202);
    const casos: Array<{ de: Estado; para: Estado; ator: Ator; ctx: ContextoTransicao }> = [];
    for (let rodada = 0; rodada < 100; rodada++) for (const de of ESTADOS) for (const para of ESTADOS) {
      const a = ATORES[Math.floor(r() * ATORES.length)]!;
      casos.push({ de, para, ator: { papel: a.papel, ...(a.id ? { id: a.id } : {}) }, ctx: sorteio(r) });
    }
    for (let ini = 0; ini < casos.length; ini += 1000) {
      const lote = casos.slice(ini, ini + 1000);
      const sql = await q<{ i: number; r: Record<string, unknown> }>(
        `SELECT (e.ord - 1)::int AS i, interno.decidir_transicao(e.v ->> 'de', e.v ->> 'para', e.v -> 'ator' ->> 'papel', e.v -> 'ator' ->> 'id', e.v -> 'ctx') AS r
           FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY e(v, ord)`, [JSON.stringify(lote.map((c) => ({ ...c, ctx: paraSql(c.ctx) })))]);
      for (const { i, r: s } of sql) {
        const c = lote[i]!;
        const visto = s.ok ? { ok: true, de: s.de, para: s.para, apagarLinha: s.apagarLinha, revisaoUnica: s.revisaoUnica, aumentaContagem: s.aumentaContagem } : { ok: false, codigo: s.codigo, http: s.http };
        expect(visto, JSON.stringify(c)).toEqual(norm(validarTransicao(c.de, c.para, c.ator, c.ctx)));
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// interno.transicionar de ponta a ponta (contexto montado a partir das linhas travadas)
// ---------------------------------------------------------------------------------------------------------------
describe('interno.transicionar: os 49 pares x atores no banco', () => {
  it('estado, código e HTTP iguais aos de estados.ts, e nada muda quando recusa', async () => {
    const dono = await mkConta(); const outro = await mkConta(); const mod = await mkConta(); const adm1 = await mkConta(); const mod2 = await mkConta();
    await mkPapel(mod, 'moderador'); await mkPapel(adm1, 'admin'); await mkPapel(mod2, 'moderador');
    let id0 = (await rascunho(dono)).id;
    let comparados = 0; let sucessos = 0;
    const atores = [
      { papel: 'dono', id: dono.id, ts: { papel: 'dono', id: dono.id } }, { papel: 'dono', id: outro.id, ts: { papel: 'dono', id: outro.id } },
      { papel: 'moderador', id: mod.id, ts: { papel: 'moderador', id: mod.id } }, { papel: 'admin', id: adm1.id, ts: { papel: 'admin', id: adm1.id } },
      { papel: 'moderador', id: dono.id, ts: { papel: 'moderador', id: dono.id } }, { papel: 'sistema', id: null, ts: { papel: 'sistema' } },
    ] as const;
    for (const de of ESTADOS) for (const para of ESTADOS) for (const a of atores) {
      await adm.query(`DELETE FROM balcao.decisao WHERE alvo_id = $1`, [id0]);   // cada cenário parte sem histórico de decisão
      await forcar(id0, de, { vendidoHa: 1, removidoPor: 'moderador' });
      if (de === 'pausado') await pausar(id0, 'dono');
      await adm.query(`UPDATE balcao.anuncio SET edicao_sensivel_desde_aprovacao = false WHERE id = $1`, [id0]);
      const antes = await estadoDe(id0);
      const origemPausa = a.papel === 'dono' ? 'dono' : a.papel === 'sistema' ? 'inatividade' : 'moderador';
      const op = { motivo: 'motivo de teste', origem_pausa: origemPausa, checklist_ok: true, edicao_sensivel: true, confirmacao_explicita: true, contestacao_procedente: true, origem_remocao: 'exclusao' };
      const ctx: ContextoTransicao = { donoId: dono.id, contaDonoAtiva: true, pausasAbertas: de === 'pausado' ? ['dono'] : [], origemPausa, motivo: 'motivo de teste', validacaoCompleta: de === 'rascunho',
        checklistOk: true, edicaoSensivel: true, edicaoSensivelDesdeAprovacao: false, confirmacaoExplicita: true, contestacaoProcedente: true, removidoPor: de === 'removido' ? 'moderador' : undefined,
        origemRemocao: 'exclusao', temHistorico: false, vendidoEm: Date.now() - 86_400_000, agora: Date.now(), compradorConfirmou: false, existeOutroModeradorApto: true,
        ativosMaisPendentes: de === 'ativo' || de === 'pendente' ? 1 : 0, limiteAnuncios: 30 };
      const esperado = validarTransicao(de, para, a.ts as Ator, ctx);
      const r = await T(id0, para, a.papel, a.id, antes.versao, op);
      comparados++;
      const depois = await q<{ estado: string; versao: number }>(`SELECT estado, versao FROM balcao.anuncio WHERE id = $1`, [id0]);
      if (!esperado.ok) {
        expect([r.status, r.corpo.codigo], `${de}>${para} ${a.papel}`).toEqual([esperado.codigo === 'VALIDACAO_INCOMPLETA' ? 422 : esperado.http, esperado.codigo]);
        expect(depois[0], `${de}>${para} ${a.papel} sem efeito`).toEqual(antes);
      } else if (esperado.apagarLinha) {
        expect(r.status).toBe(200); expect(depois).toHaveLength(0); sucessos++;
        id0 = (await rascunho(dono)).id;   // a linha sumiu de verdade: segue com outro rascunho
      } else {
        expect(r.status, `${de}>${para} ${a.papel} ${JSON.stringify(r.corpo)}`).toBe(200);
        // moderador reativando pausado com pausa só do dono: continua pausado (pausas acumulam)
        const final = de === 'pausado' && para === 'ativo' && a.papel !== 'dono' ? 'pausado' : esperado.para;
        expect(depois[0]?.estado, `${de}>${para} ${a.papel}`).toBe(final);
        sucessos++;
      }
    }
    expect(comparados).toBeGreaterThan(290);
    expect(sucessos).toBeGreaterThan(10);
  });
});

describe('venda, pausas e visibilidade', () => {
  it('venda a partir de pausado com cada um dos 63 conjuntos de pausas: só passa sem denúncia, moderador, suspensão ou exclusão', async () => {
    const dono = await mkConta();
    const a = await rascunho(dono);
    let passou = 0;
    for (let mascara = 1; mascara < 64; mascara++) {
      const conjunto = ORIGENS.filter((_, i) => mascara & (1 << i));
      await forcar(a.id, 'pausado');
      for (const o of conjunto) await pausar(a.id, o);
      const v = (await estadoDe(a.id)).versao;
      const r = await T(a.id, 'vendido', 'dono', dono.id, v, {});
      const bloqueia = conjunto.some((o) => ['denuncia', 'moderador', 'suspensao', 'exclusao'].includes(o));
      if (bloqueia) { expect([r.status, r.corpo.codigo], conjunto.join()).toEqual([409, 'PAUSA_BLOQUEIA_VENDA']); expect((await estadoDe(a.id)).estado).toBe('pausado'); }
      else { expect(r.status, conjunto.join()).toBe(200); expect((await estadoDe(a.id)).estado).toBe('vendido'); passou++; }
    }
    expect(passou).toBe(3);
  });

  it('pausa depois da venda leva a 404 público e sai quando a pausa sai; pausa do dono não esconde o vendido', async () => {
    const dono = await mkConta(); const mod = await mkConta(); await mkPapel(mod, 'moderador');
    for (const origem of ['denuncia', 'moderador', 'suspensao', 'exclusao'] as const) {
      const a = await rascunho(dono); await forcar(a.id, 'ativo');
      const v = await T(a.id, 'vendido', 'dono', dono.id, (await estadoDe(a.id)).versao);
      expect(v.status).toBe(200);
      expect((await publico(a.id)).status).toBe(200);
      const papel = origem === 'moderador' ? 'moderador' : 'sistema';
      const p = (await q<{ r: Resp }>(`SELECT interno.pausa_registrar($1, $2, $3, $4, 'motivo', NULL, 'req-teste-2') AS r`, [a.id, origem, papel, papel === 'moderador' ? mod.id : null]))[0]!.r;
      expect(p.status, JSON.stringify(p.corpo)).toBe(200);
      expect((await estadoDe(a.id)).estado).toBe('vendido');
      expect([(await publico(a.id)).status, (await publico(a.id)).corpo.codigo]).toEqual([404, 'NAO_ENCONTRADO']);
      const enc = (await q<{ r: Resp }>(`SELECT interno.pausa_encerrar($1, $2::text[], $3, $4, true, 'req-teste-3') AS r`, [a.id, [origem], origem === 'exclusao' ? 'sistema' : 'moderador', origem === 'exclusao' ? null : mod.id]))[0]!.r;
      expect(enc.status, JSON.stringify(enc.corpo)).toBe(200);
      const volta = await publico(a.id);
      expect([volta.status, volta.corpo.faixa]).toEqual([200, 'vendida']);
    }
    const a = await rascunho(dono); await forcar(a.id, 'vendido'); await pausar(a.id, 'dono');
    expect((await publico(a.id)).status).toBe(200);
  });

  it('visibilidade: balcao_leitura não vê rascunho, pendente, recusado, pausado nem removido; vendido só pelo detalhe; nenhum dado de contato ou interno', async () => {
    const dono = await mkConta(); const suspensa = await mkConta();
    const ids: Record<string, string> = {};
    for (const e of ['rascunho', 'pendente', 'ativo', 'recusado', 'pausado', 'vendido', 'removido']) {
      const a = await rascunho(dono); await forcar(a.id, e, { removidoPor: 'dono' }); if (e === 'pausado') await pausar(a.id, 'dono'); ids[e] = a.id;
    }
    const comPausa = await rascunho(dono); await forcar(comPausa.id, 'ativo'); await pausar(comPausa.id, 'denuncia');
    const deSuspensa = await rascunho(suspensa); await forcar(deSuspensa.id, 'ativo'); await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [suspensa.id]);
    const lerPapel = async (): Promise<string[]> => {
      await adm.query('BEGIN'); await adm.query('SET LOCAL ROLE balcao_leitura');
      try { return (await adm.query<{ id: string }>(`SELECT id FROM balcao.anuncio`)).rows.map((r) => r.id); } finally { await adm.query('ROLLBACK'); }
    };
    const vistos = await lerPapel();
    expect(vistos).toContain(ids.ativo); expect(vistos).toContain(ids.vendido);
    for (const e of ['rascunho', 'pendente', 'recusado', 'pausado', 'removido']) expect(vistos, e).not.toContain(ids[e]);
    expect(vistos).not.toContain(comPausa.id); expect(vistos).not.toContain(deSuspensa.id);
    const lista = await R('anuncios_publicos', null, { limite: 24 });
    expect(lista.status).toBe(200);
    const itens = lista.corpo.itens as Array<{ codigo: string; estado: string }>;
    expect(itens.every((x) => x.estado === 'ativo')).toBe(true);
    const codigos = new Set(itens.map((x) => x.codigo));
    const cod = async (id: string): Promise<string> => `#NUM-${(await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [id]))[0]!.numero}`;
    expect(codigos.has(await cod(ids.ativo!))).toBe(true);
    expect(codigos.has(await cod(ids.vendido!))).toBe(false);
    for (const e of ['rascunho', 'pendente', 'recusado', 'pausado', 'removido']) expect((await publico(ids[e]!)).status, e).toBe(404);
    expect((await publico(ids.vendido!)).status).toBe(200);
    const proibidas = ['telefone', 'email', 'cifra', 'versao', 'sha256', 'phash', 'dono_id', 'contato', 'nonce', 'hmac', 'req_id'];
    const json = JSON.stringify([lista.corpo, (await publico(ids.ativo!)).corpo]).toLowerCase();
    for (const p of proibidas) expect(json, p).not.toContain(`"${p}"`);
  });
});

describe('0420: publicação automática', () => {
  it('ligada: envio publica na hora (evento do sistema); edição sensível republica; pausa de denúncia segura em pendente; desligada volta à fila', async () => {
    await cfg('publicacao_automatica', 1);
    try {
      expect((await q<{ v: boolean }>(`SELECT interno.config_valida('publicacao_automatica', '2') AS v`))[0]!.v).toBe(false);
      expect((await q<{ v: boolean }>(`SELECT interno.config_valida('publicacao_automatica', '0') AS v`))[0]!.v).toBe(true);
      const dono = await mkConta();
      const a = await rascunho(dono);
      const env = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'enviar', versao: a.versao });
      expect([env.status, env.corpo.estado, env.corpo.publicado_automatico], JSON.stringify(env.corpo)).toEqual([200, 'ativo', true]);
      expect(env.corpo.versao).toBe((await estadoDe(a.id)).versao);
      expect((await publico(a.id)).status).toBe(200);
      expect(await q(`SELECT de, para, ator_tipo, ator_id FROM balcao.anuncio_evento WHERE anuncio_id = $1 AND de IS NOT NULL ORDER BY id`, [a.id]))
        .toEqual([{ de: 'rascunho', para: 'pendente', ator_tipo: 'dono', ator_id: dono.id }, { de: 'pendente', para: 'ativo', ator_tipo: 'sistema', ator_id: null }]);
      // só o preço: continua ativo, sem passar por pendente
      const pr = await R('anuncio_editar', dono.hash, { id: a.id, versao: (await estadoDe(a.id)).versao, preco_centavos: 21000 });
      expect([pr.status, pr.corpo.estado]).toEqual([200, 'ativo']);
      // edição sensível: volta ao ar na mesma chamada
      const ed = await R('anuncio_editar', dono.hash, { id: a.id, versao: (await estadoDe(a.id)).versao, titulo: 'Titulo editado ficticio' });
      expect([ed.status, ed.corpo.estado], JSON.stringify(ed.corpo)).toEqual([200, 'ativo']);
      expect((await publico(a.id)).status).toBe(200);
      // pausa de denúncia aberta: a edição sensível fica pendente para a moderação
      await forcar(a.id, 'pausado'); await pausar(a.id, 'denuncia');
      const ed2 = await R('anuncio_editar', dono.hash, { id: a.id, versao: (await estadoDe(a.id)).versao, titulo: 'Outro titulo editado' });
      expect(ed2.status, JSON.stringify(ed2.corpo)).toBe(200);
      expect(['pausado', 'pendente']).toContain(ed2.corpo.estado);
      expect((await publico(a.id)).status).toBe(404);
      // desligada: o envio fica pendente (freio de emergência)
      await cfg('publicacao_automatica', 0);
      const b = await rascunho(dono);
      const env2 = await R('anuncio_acao', dono.hash, { id: b.id, acao: 'enviar', versao: b.versao });
      expect([env2.status, env2.corpo.estado, env2.corpo.publicado_automatico]).toEqual([200, 'pendente', undefined]);
      expect((await publico(b.id)).status).toBe(404);
    } finally {
      await cfg('publicacao_automatica', 0);
    }
  });
});

describe('desfazer venda, descarte e edição', () => {
  it('descarte: sem histórico apaga a linha; com decisão vira removido; a criação continua contada', async () => {
    const dono = await mkConta(); const mod = await mkConta(); await mkPapel(mod, 'moderador');
    const a = await rascunho(dono);
    const ant = await n(`SELECT count(*) AS n FROM balcao.anuncio_evento WHERE ator_id = $1 AND de IS NULL`, [dono.id]);
    const r = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'descartar', versao: a.versao });
    expect([r.status, r.corpo.apagado]).toEqual([200, true]);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE id = $1`, [a.id])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1 AND estado = 'apagar' AND anuncio_id IS NULL`, [dono.id])).toBe(2);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio_evento WHERE ator_id = $1 AND de IS NULL`, [dono.id])).toBe(ant);
    const b = await rascunho(dono);
    expect((await R('anuncio_acao', dono.hash, { id: b.id, acao: 'enviar', versao: b.versao })).status).toBe(200);
    const rec = await T(b.id, 'recusado', 'moderador', mod.id, b.versao + 1, { motivo: 'fotos_insuficientes' });
    expect(rec.status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1 AND acao = 'recusar'`, [b.id])).toBe(1);
    const v = (await estadoDe(b.id)).versao;
    expect((await R('anuncio_acao', dono.hash, { id: b.id, acao: 'corrigir', versao: v })).status).toBe(200);
    const d = await R('anuncio_acao', dono.hash, { id: b.id, acao: 'descartar', versao: v + 1 });
    expect([d.status, d.corpo.estado, d.corpo.apagado]).toEqual([200, 'removido', undefined]);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE id = $1 AND estado = 'removido'`, [b.id])).toBe(1);
    expect((await publico(b.id)).status).toBe(404);
  });

  it('desfazer venda: até 7 dias; volta a pausado se restar pausa (preservada), senão a ativo; comprador que confirmou e conta suspensa recusam', async () => {
    const dono = await mkConta();
    const a = await rascunho(dono); await forcar(a.id, 'ativo');
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: (await estadoDe(a.id)).versao })).status).toBe(200);
    const d1 = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao });
    expect([d1.status, d1.corpo.estado]).toEqual([200, 'ativo']);
    // com pausa de moderador gravada depois da venda: volta pausado, pausa preservada
    await forcar(a.id, 'ativo'); await T(a.id, 'vendido', 'dono', dono.id, (await estadoDe(a.id)).versao);
    await pausar(a.id, 'moderador');
    const d2 = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao });
    expect([d2.status, d2.corpo.estado]).toEqual([200, 'pausado']);
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE anuncio_id = $1 AND origem = 'moderador' AND encerrada_em IS NULL`, [a.id])).toBe(1);
    // prazo
    await forcar(a.id, 'ativo'); await T(a.id, 'vendido', 'dono', dono.id, (await estadoDe(a.id)).versao);
    await adm.query(`UPDATE balcao.anuncio SET vendido_em = now() - interval '6 days 23 hours' WHERE id = $1`, [a.id]);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao })).status).toBe(200);
    await T(a.id, 'vendido', 'dono', dono.id, (await estadoDe(a.id)).versao);
    await adm.query(`UPDATE balcao.anuncio SET vendido_em = now() - interval '7 days 1 hour' WHERE id = $1`, [a.id]);
    const exp = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao });
    expect([exp.status, exp.corpo.codigo]).toEqual([409, 'PRAZO_DESFAZER_EXPIRADO']);
    // comprador confirmou
    await adm.query(`UPDATE balcao.anuncio SET vendido_em = now() WHERE id = $1`, [a.id]);
    expect((await q<{ r: Resp }>(`SELECT interno.confirmar_venda($1) AS r`, [a.id]))[0]!.r.status).toBe(200);
    const conf = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao });
    expect([conf.status, conf.corpo.codigo]).toEqual([409, 'COMPRADOR_JA_CONFIRMOU']);
    // conta suspensa não desfaz
    await adm.query(`UPDATE balcao.anuncio SET confirmado_venda_em = NULL WHERE id = $1`, [a.id]);
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [dono.id]);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao })).status).toBe(403);
    expect((await T(a.id, 'ativo', 'dono', dono.id, (await estadoDe(a.id)).versao, { destino_automatico: true })).corpo.codigo).toBe('CONTA_INATIVA');
    await adm.query(`UPDATE balcao.conta SET estado = 'ativa' WHERE id = $1`, [dono.id]);
  });

  it('edição sensível volta a pendente e tira do ar; só o preço mantém ativo e grava histórico; versão velha dá 409', async () => {
    const dono = await mkConta(); const outroTitulo = 'Titulo novo ficticio';
    const a = await rascunho(dono); await forcar(a.id, 'ativo');
    const v0 = (await estadoDe(a.id)).versao;
    const p = await R('anuncio_editar', dono.hash, { id: a.id, versao: v0, preco_centavos: 20000 });
    expect([p.status, p.corpo.estado, p.corpo.preco_centavos]).toEqual([200, 'ativo', 20000]);
    const p2 = await R('anuncio_preco', dono.hash, { id: a.id, versao: v0 + 1, preco_centavos: null });
    expect([p2.status, p2.corpo.estado, p2.corpo.preco_formatado]).toEqual([200, 'ativo', 'A combinar']);
    expect(await n(`SELECT count(*) AS n FROM balcao.preco_historico WHERE anuncio_id = $1`, [a.id])).toBe(3);
    expect((await publico(a.id)).status).toBe(200);
    expect((await R('anuncio_preco', dono.hash, { id: a.id, versao: v0, preco_centavos: 30000 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    for (const [campo, valor] of [['titulo', outroTitulo], ['descricao', 'Outra descricao ficticia mais longa'], ['quantidade', 2], ['replica', true], ['categoria', 'lote'], ['tipo', 'selo'], ['campos_dominio', { pais: 'Brasil', denominacao: '100 Réis', periodo: 'República' }]] as const) {
      await forcar(a.id, 'ativo');
      const v = (await estadoDe(a.id)).versao;
      const e = await R('anuncio_editar', dono.hash, { id: a.id, versao: v, [campo]: valor, ...(campo === 'tipo' ? { campos_dominio: { pais: 'Brasil', denominacao: '1 Real' } } : {}) });
      expect([campo, e.status, e.corpo.estado], JSON.stringify(e.corpo)).toEqual([campo, 200, 'pendente']);
      expect((await publico(a.id)).status).toBe(404);
      await q(`UPDATE balcao.anuncio SET tipo = 'moeda', categoria = 'peca_avulsa', titulo = 'Moeda ficticia de teste', descricao = 'Descricao ficticia com mais de dez letras', quantidade = 1, replica = false WHERE id = $1`, [a.id]);
      await adm.query(`SELECT interno.itens_gravar($1, interno.itens_normalizar('moeda', $2::jsonb))`, [a.id, JSON.stringify([DADOS_MOEDA.campos_dominio])]);
    }
    // pausado -> edição sensível -> pendente (a pausa do dono sai; conta no limite)
    await forcar(a.id, 'pausado'); await pausar(a.id, 'dono');
    const e2 = await R('anuncio_editar', dono.hash, { id: a.id, versao: (await estadoDe(a.id)).versao, titulo: 'Outro titulo ficticio' });
    expect([e2.status, e2.corpo.estado]).toEqual([200, 'pendente']);
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE anuncio_id = $1 AND encerrada_em IS NULL`, [a.id])).toBe(0);
    // enviar com validação incompleta
    const b = await R('anuncio_criar', dono.hash, DADOS_MOEDA);
    const inc = await R('anuncio_acao', dono.hash, { id: b.corpo.id, acao: 'enviar', versao: b.corpo.versao });
    expect([inc.status, inc.corpo.codigo]).toEqual([422, 'VALIDACAO_INCOMPLETA']);
  });
});

describe('limites (A19), conta, campos de domínio e fotos', () => {
  it('10 criações em 24 h (configurável): a 11ª dá 429 com tentar_em; passadas 24 h libera; o limite vem da configuração', async () => {
    const c = await mkConta();
    for (let i = 0; i < 10; i++) expect((await R('anuncio_criar', c.hash, DADOS_MOEDA)).status).toBe(201);
    const r = await R('anuncio_criar', c.hash, DADOS_MOEDA);
    expect([r.status, r.corpo.codigo, typeof r.corpo.tentar_em]).toEqual([429, 'LIMITE_ATINGIDO', 'string']);
    await adm.query(`UPDATE balcao.anuncio_evento SET em = em - interval '25 hours' WHERE ator_id = $1`, [c.id]);
    expect((await R('anuncio_criar', c.hash, DADOS_MOEDA)).status).toBe(201);
    await cfg('anuncio_criacoes_max', 11);
    expect((await R('anuncio_criar', c.hash, DADOS_MOEDA)).status).toBe(201);
    await cfg('anuncio_criacoes_max', 10);
  });

  it('30 envios simultâneos com 25 já pendentes: só 5 passam, a contagem nunca passa de 30; contestação procedente pode passar', async () => {
    const dono = await mkConta(); const mod = await mkConta(); await mkPapel(mod, 'moderador');
    const base = await rascunho(dono);
    const clonar = async (): Promise<{ id: string; versao: number }> => {
      const id = (await q<{ id: string }>(`INSERT INTO balcao.anuncio (dono_id, tipo, categoria, titulo, descricao, declaracoes_em) SELECT dono_id, tipo, categoria, titulo, descricao, declaracoes_em FROM balcao.anuncio WHERE id = $1 RETURNING id`, [base.id]))[0]!.id;
      await adm.query(`SELECT interno.itens_gravar($1, interno.itens_normalizar('moeda', $2::jsonb))`, [id, JSON.stringify([DADOS_MOEDA.campos_dominio])]);
      await adm.query(`INSERT INTO balcao.foto (dono_id, anuncio_id, estado, papel, ordem, alt, bytes, largura, altura, sha256) VALUES ($1, $2, 'vinculada', 'anverso', 0, 'a', 1, 1, 1, $3), ($1, $2, 'vinculada', 'reverso', 1, 'r', 1, 1, 1, $4)`, [dono.id, id, sha(uniq()), sha(uniq())]);
      return { id, versao: 1 };
    };
    for (let i = 0; i < 25; i++) { const x = await clonar(); await adm.query(`UPDATE balcao.anuncio SET estado = 'pendente', enviado_em = now() WHERE id = $1`, [x.id]); }
    const drafts: Array<{ id: string; versao: number }> = []; for (let i = 0; i < 30; i++) drafts.push(await clonar());
    const rs = await Promise.all(drafts.map((d, i) => rpc(bff[i % 40] as pg.Client, 'anuncio_acao', dono.hash, { id: d.id, acao: 'enviar', versao: d.versao })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(5);
    expect(rs.filter((r) => r.status === 409 && r.corpo.codigo === 'LIMITE_ANUNCIOS')).toHaveLength(25);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1 AND estado IN ('ativo','pendente')`, [dono.id])).toBe(30);
    // contestação procedente (L4B vai exercitar): restaura acima de 30, mas novo envio continua bloqueado
    const rec = drafts.find((_, i) => rs[i]!.status === 409)!;
    await forcar(rec.id, 'recusado'); await adm.query(`INSERT INTO balcao.decisao (alvo_id, afetado_id, moderador_id, acao, alvo_versao) VALUES ($1, $2, $3, 'recusar', 1)`, [rec.id, dono.id, mod.id]);
    const mod2 = await mkConta(); await mkPapel(mod2, 'moderador');
    const restaura = await T(rec.id, 'ativo', 'moderador', mod2.id, (await estadoDe(rec.id)).versao, { contestacao_procedente: true, checklist_ok: true });
    expect(restaura.status, JSON.stringify(restaura.corpo)).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1 AND estado IN ('ativo','pendente')`, [dono.id])).toBe(31);
    const outro = drafts.find((_, i) => rs[i]!.status === 409 && drafts[i]!.id !== rec.id)!;
    expect((await R('anuncio_acao', dono.hash, { id: outro.id, acao: 'enviar', versao: 1 })).corpo.codigo).toBe('LIMITE_ANUNCIOS');
  });

  it('moderador único: outro apto -> 403; sem outro, 24 h e justificativa; caso próprio sempre negado', async () => {
    const dono = await mkConta();
    await adm.query(`DELETE FROM balcao.papel`);
    const m1 = await mkConta(); await mkPapel(m1, 'moderador');
    const a = await rascunho(dono); await forcar(a.id, 'recusado');
    await adm.query(`INSERT INTO balcao.decisao (alvo_id, afetado_id, moderador_id, acao, alvo_versao, em) VALUES ($1, $2, $3, 'recusar', 1, now() - interval '1 hour')`, [a.id, dono.id, m1.id]);
    const op = { contestacao_procedente: true, checklist_ok: true };
    const ver = async (): Promise<number> => (await estadoDe(a.id)).versao;
    expect((await T(a.id, 'ativo', 'moderador', m1.id, await ver(), op)).corpo.codigo).toBe('ESPERA_24H');
    await adm.query('BEGIN'); await adm.query(`ALTER TABLE balcao.decisao DISABLE TRIGGER decisao_imutavel`);   // a decisão é imutável (0130); só o preparo do cenário mexe na data
    await adm.query(`UPDATE balcao.decisao SET em = now() - interval '25 hours' WHERE alvo_id = $1`, [a.id]);
    await adm.query(`ALTER TABLE balcao.decisao ENABLE TRIGGER decisao_imutavel`); await adm.query('COMMIT');
    expect((await T(a.id, 'ativo', 'moderador', m1.id, await ver(), op)).corpo.codigo).toBe('JUSTIFICATIVA_OBRIGATORIA');
    const m2 = await mkConta(); await mkPapel(m2, 'moderador');
    expect((await T(a.id, 'ativo', 'moderador', m1.id, await ver(), { ...op, justificativa_nova: true })).corpo.codigo).toBe('MODERADOR_DIFERENTE_OBRIGATORIO');
    await adm.query(`DELETE FROM balcao.papel WHERE conta_id = $1`, [m2.id]);
    const ok = await T(a.id, 'ativo', 'moderador', m1.id, await ver(), { ...op, justificativa_nova: true });
    expect([ok.status, ok.corpo.revisao_unica]).toEqual([200, true]);
    expect(await n(`SELECT count(*) AS n FROM balcao.decisao WHERE alvo_id = $1 AND revisao_unica`, [a.id])).toBe(1);
    expect((await T(a.id, 'removido', 'moderador', dono.id, await ver(), { motivo: 'x' })).corpo.codigo).toBe('CASO_PROPRIO');
    const velho = await T(a.id, 'removido', 'moderador', m1.id, 1, { motivo: 'x', estado_visto: 'pendente' });
    expect([velho.status, velho.corpo.codigo]).toEqual([409, 'JA_DECIDIDO']);
  });

  it('campos de R1 por tipo e fotos: campo de outro tipo, período fora da lista, medidas inválidas e fotos de outra conta são recusados; lote com vários itens', async () => {
    const c = await mkConta(); const outra = await mkConta();
    const ruins: Array<Record<string, unknown>> = [
      { ...DADOS_MOEDA, campos_dominio: { goma: 'MNH' } }, { ...DADOS_MOEDA, campos_dominio: { periodo: 'Idade Media' } }, { ...DADOS_MOEDA, campos_dominio: { peso_g: -1 } },
      { ...DADOS_MOEDA, campos_dominio: { peso_g: 100000 } }, { ...DADOS_MOEDA, campos_dominio: { ano: 2101 } }, { ...DADOS_MOEDA, campos_dominio: { anomalias: ['inventada'] } },
      { ...DADOS_MOEDA, campos_dominio: { conservacao: 'OTIMA' } }, { ...DADOS_MOEDA, campos_dominio: { substrato: 'papel' } }, { ...DADOS_MOEDA, campos_dominio: { 'x; DROP': 1 } },
      { ...DADOS_MOEDA, tipo: 'robo' }, { ...DADOS_MOEDA, categoria: 'x' }, { ...DADOS_MOEDA, preco_centavos: 99 }, { ...DADOS_MOEDA, preco_centavos: '150' }, { ...DADOS_MOEDA, quantidade: 0 },
      { ...DADOS_MOEDA, quantidade: 10001 }, { ...DADOS_MOEDA, titulo: 'x'.repeat(121) }, { ...DADOS_MOEDA, replica: 'sim' }, { ...DADOS_MOEDA, estado: 'ativo' }, { ...DADOS_MOEDA, dono_id: c.id },
      { ...DADOS_MOEDA, itens: [] }, { ...DADOS_MOEDA, itens: 'x' },
    ];
    for (const d of ruins) expect((await R('anuncio_criar', c.hash, d)).status, JSON.stringify(d)).toBe(400);
    expect((await R('anuncio_criar', c.hash, { tipo: 'cedula', categoria: 'peca_avulsa', campos_dominio: { serie: 'A', numero_serie: '1', substrato: 'polimero', pais: 'Brasil', denominacao: '2 Reais' } })).status).toBe(201);
    expect((await R('anuncio_criar', c.hash, { tipo: 'selo', categoria: 'peca_avulsa', campos_dominio: { goma: 'MNH', defeitos: ['manchas'] } })).status).toBe(201);
    const lote = await R('anuncio_criar', c.hash, { tipo: 'moeda', categoria: 'lote', quantidade: 3, itens: [{ pais: 'Brasil', denominacao: '1' }, { pais: 'Brasil', denominacao: '2' }, { pais: 'Chile', denominacao: '5' }] });
    expect(lote.status).toBe(201);
    expect(await n(`SELECT count(*) AS n FROM balcao.item WHERE anuncio_id = $1`, [lote.corpo.id]), 'itens do lote').toBe(3);
    const a = await R('anuncio_criar', c.hash, DADOS_MOEDA);
    const alheia = await fotoPrivada(outra);
    const f = await R('anuncio_editar', c.hash, { id: a.corpo.id, versao: 1, fotos: [{ id: alheia, papel: 'anverso', ordem: 0, alt: 'x' }] });
    expect([f.status, f.corpo.codigo]).toEqual([404, 'NAO_ENCONTRADO']);
    expect(await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE ator_id = $1`, [c.id])).toBeGreaterThan(0);
    const mesma = await rascunho(c); const idFoto = (await q<{ id: string }>(`SELECT id FROM balcao.foto WHERE anuncio_id = $1 LIMIT 1`, [mesma.id]))[0]!.id;
    const uso = await R('anuncio_editar', c.hash, { id: a.corpo.id, versao: 1, fotos: [{ id: idFoto, papel: 'anverso', ordem: 0, alt: 'x' }] });
    expect([uso.status, uso.corpo.codigo]).toEqual([409, 'FOTO_EM_USO']);
  });

  it('fotos simuladas: reserva com limites por conta, total e por dia; concluir grava a assinatura (37 quadros) e o pHash; reserva vencida e foto alheia recusadas', async () => {
    const c1 = await mkConta(); const c2 = await mkConta(); const c3 = await mkConta(); const c4 = await mkConta();
    await adm.query(`UPDATE balcao.foto SET estado = 'apagar' WHERE estado = 'reservada'`);
    const r1 = await R('foto_reservar', c1.hash, {});
    expect(r1.status).toBe(201);
    const r1b = await R('foto_reservar', c1.hash, {});
    expect([r1b.status, r1b.corpo.codigo]).toEqual([429, 'LIMITE_ATINGIDO']);   // 1 processamento por conta
    expect((await R('foto_reservar', c2.hash, {})).status).toBe(201);
    expect((await R('foto_reservar', c3.hash, {})).status).toBe(201);
    expect((await R('foto_reservar', c4.hash, {})).status).toBe(429);          // 3 no total
    const hex = (): string => crypto.randomBytes(32).toString('hex');
    const bom = { foto_id: r1.corpo.foto_id, bytes: 150000, largura: 1600, altura: 1200, sha256: hex(), assinatura: assinaturaAleatoria() };
    expect((await R('foto_concluir', c2.hash, bom)).status).toBe(404);          // foto alheia
    for (const ruim of [{ ...bom, assinatura: 'xyz' }, { ...bom, assinatura: bom.assinatura.slice(1) }, { ...bom, assinatura: bom.assinatura.toUpperCase() }, { ...bom, phash: hex() }, { ...bom, sha256: 'AB' }, { ...bom, bytes: 0 }, { ...bom, largura: 'a' }, { ...bom, extra: 1 }]) expect((await R('foto_concluir', c1.hash, ruim)).status).toBe(400);
    expect((await R('foto_concluir', c1.hash, bom)).status).toBe(201);
    const gravada = (await q<{ b: string; n: number; q1: string }>(`SELECT phash::text AS b, cardinality(assinatura) AS n, assinatura[1]::text AS q1 FROM balcao.foto WHERE id = $1`, [r1.corpo.foto_id]))[0]!;
    expect([gravada.b.length, gravada.n]).toEqual([256, 37]);
    expect(gravada.q1.slice(0, 256)).toBe(gravada.b);                          // phash = pHash do quadro inteiro
    expect((await R('foto_concluir', c1.hash, bom)).status).toBe(409);          // já concluída
    await adm.query(`UPDATE balcao.foto SET reservado_ate = now() - interval '1 second' WHERE dono_id = $1 AND estado = 'reservada'`, [c2.id]);
    const f2 = (await q<{ id: string }>(`SELECT id FROM balcao.foto WHERE dono_id = $1 AND estado = 'reservada'`, [c2.id]))[0]!.id;
    expect((await R('foto_concluir', c2.hash, { ...bom, foto_id: f2 })).status).toBe(409);   // reserva vencida
    await adm.query(`UPDATE balcao.foto SET estado = 'apagar', reservado_ate = NULL, sha256 = $2, bytes = 1, largura = 1, altura = 1 WHERE dono_id = $1`, [c3.id, sha('x')]);
    await cfg('foto_limite_dia', 1);
    expect((await R('foto_reservar', c3.hash, {})).status).toBe(429);          // limite por dia
    await adm.query(`UPDATE balcao.foto SET criada_em = now() - interval '25 hours' WHERE dono_id = $1`, [c3.id]);
    expect((await R('foto_reservar', c3.hash, {})).status).toBe(201);
    await cfg('foto_limite_dia', 60);
  });

  it('foto recusada (0200): libera na hora a vaga da conta e a global, segue no limite diário; alheia 404 com registro; concluída 409', async () => {
    const cs = await Promise.all([mkConta(), mkConta(), mkConta(), mkConta()]);
    await adm.query(`UPDATE balcao.foto SET reservado_ate = now() - interval '1 second' WHERE estado = 'reservada'`);
    const ids: string[] = [];
    for (const c of cs.slice(0, 3)) { const r = await R('foto_reservar', c.hash, {}); expect(r.status).toBe(201); ids.push(r.corpo.foto_id as string); }
    expect((await R('foto_reservar', cs[3]!.hash, {})).status).toBe(429);       // 3 vagas globais ocupadas
    const neg = await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'foto_recusar'`);
    expect((await R('foto_recusar', cs[3]!.hash, { id: ids[0] })).status).toBe(404);                // alheia
    expect(await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'foto_recusar'`)).toBe(neg + 1);
    expect((await R('foto_recusar', null, { id: ids[0] })).status).toBe(401);
    expect((await R('foto_recusar', cs[0]!.hash, { id: ids[0], x: 1 })).status).toBe(400);
    for (let i = 0; i < 3; i++) expect((await R('foto_recusar', cs[i]!.hash, { id: ids[i] })).corpo).toMatchObject({ estado: 'recusada' });
    expect((await R('foto_recusar', cs[0]!.hash, { id: ids[0] })).status).toBe(200);                 // repetir: mesmo resultado
    expect((await R('foto_reservar', cs[3]!.hash, {})).status).toBe(201);       // vaga global de volta
    const r0 = await R('foto_reservar', cs[0]!.hash, {});
    expect(r0.status).toBe(201);                                                 // vaga da conta de volta
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE id = ANY($1::uuid[])`, [ids])).toBe(3);   // linhas ficam (limite diário)
    const hex = (): string => crypto.randomBytes(32).toString('hex');
    expect((await R('foto_concluir', cs[0]!.hash, { foto_id: ids[0], bytes: 1, largura: 1, altura: 1, sha256: hex(), assinatura: assinaturaAleatoria() })).status).toBe(409);
    expect((await R('foto_concluir', cs[0]!.hash, { foto_id: r0.corpo.foto_id, bytes: 1, largura: 1, altura: 1, sha256: hex(), assinatura: assinaturaAleatoria() })).status).toBe(201);
    expect((await R('foto_recusar', cs[0]!.hash, { id: r0.corpo.foto_id })).status).toBe(409);       // já concluída
    await cfg('foto_limite_dia', 2);
    expect((await R('foto_reservar', cs[0]!.hash, {})).status).toBe(429);       // recusada + concluída = 2 no dia
    await cfg('foto_limite_dia', 60);
  });
});

describe('A20: mesma foto do mesmo vendedor em dois anúncios abertos (0210)', () => {
  /** Rascunho com as 2 fotos dadas (anverso e reverso). Devolve a resposta da edição. */
  async function comFotos(c: Conta, f1: string, f2: string): Promise<{ id: string; r: Resp }> {
    const cr = await R('anuncio_criar', c.hash, DADOS_MOEDA);
    expect(cr.status).toBe(201);
    const r = await R('anuncio_editar', c.hash, { id: cr.corpo.id, versao: cr.corpo.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'a' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'r' }] });
    return { id: cr.corpo.id as string, r };
  }
  const codigo = async (id: string): Promise<string> => `#NUM-${(await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [id]))[0]!.numero}`;

  it('o limite do banco é o mesmo do pacote de fotos', async () => {
    expect(Number((await q<{ l: number }>(`SELECT interno.a20_limite() AS l`))[0]!.l)).toBe(LIMITE_FOTO_REPETIDA);
  });

  it('bloqueia ao vincular: assinatura até o limite, SHA igual e foto recortada; passa acima do limite e no próprio anúncio', async () => {
    const dono = await mkConta();
    const sig = assinaturaAleatoria();
    const a = await comFotos(dono, await fotoCom(dono, sig), await fotoPrivada(dono));
    expect(a.r.status, JSON.stringify(a.r.corpo)).toBe(200);
    const cod = await codigo(a.id);
    // mesma foto recomprimida (56 bits trocados em cada quadro = no limite): 409 com o código do outro anúncio, nada gravado
    const b = await comFotos(dono, await fotoCom(dono, mexer(sig, 56)), await fotoPrivada(dono));
    expect([b.r.status, b.r.corpo.codigo, b.r.corpo.anuncio]).toEqual([409, 'FOTO_REPETIDA', cod]);
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE anuncio_id = $1`, [b.id])).toBe(0);
    // 57 bits: outra foto
    expect((await comFotos(dono, await fotoCom(dono, mexer(sig, 57)), await fotoPrivada(dono))).r.status).toBe(200);
    // SHA dos pixels igual (sem assinatura, como as fotos antigas): bloqueia
    const shaA = (await q<{ s: string }>(`SELECT sha256 AS s FROM balcao.foto WHERE anuncio_id = $1 AND papel = 'reverso'`, [a.id]))[0]!.s;
    const semSig = (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1, 1, 1, $2) RETURNING id`, [dono.id, shaA]))[0]!.id;
    expect((await comFotos(dono, await fotoPrivada(dono), semSig)).r.corpo.codigo).toBe('FOTO_REPETIDA');
    // recorte: o quadro inteiro da nova é um dos quadros recortados da antiga (e o contrário)
    const recorte = sig.slice(9 * 128, 10 * 128) + assinaturaAleatoria().slice(128);
    expect((await comFotos(dono, await fotoCom(dono, recorte), await fotoPrivada(dono))).r.corpo.codigo).toBe('FOTO_REPETIDA');
    const ampliada = assinaturaAleatoria().slice(0, 128 * 20) + sig.slice(0, 128) + assinaturaAleatoria().slice(128 * 21);
    expect((await comFotos(dono, await fotoCom(dono, ampliada), await fotoPrivada(dono))).r.corpo.codigo).toBe('FOTO_REPETIDA');
    // o próprio anúncio: salvar de novo com as mesmas fotos (e trocar a ordem) passa
    const fotosA = await q<{ id: string; papel: string }>(`SELECT id, papel FROM balcao.foto WHERE anuncio_id = $1 AND estado = 'vinculada' ORDER BY ordem`, [a.id]);
    const v = (await estadoDe(a.id)).versao;
    const re = await R('anuncio_editar', dono.hash, { id: a.id, versao: v, fotos: [{ id: fotosA[0]!.id, papel: 'anverso', ordem: 1, alt: 'a' }, { id: fotosA[1]!.id, papel: 'reverso', ordem: 0, alt: 'r' }] });
    expect(re.status, JSON.stringify(re.corpo)).toBe(200);
    // a mesma conta com outra foto qualquer: passa
    expect((await comFotos(dono, await fotoPrivada(dono), await fotoPrivada(dono))).r.status).toBe(200);
  });

  it('anúncio encerrado não conta; desfazer a venda e restaurar a remoção recusam se a foto voltou a outro anúncio aberto', async () => {
    const dono = await mkConta(); const mod = await mkConta(); await mkPapel(mod, 'moderador');
    const sig = assinaturaAleatoria();
    const a = await comFotos(dono, await fotoCom(dono, sig), await fotoPrivada(dono));
    await forcar(a.id, 'ativo');
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'vender', versao: (await estadoDe(a.id)).versao })).status).toBe(200);
    // vendido não conta: a mesma foto entra em outro anúncio
    const b = await comFotos(dono, await fotoCom(dono, sig), await fotoPrivada(dono));
    expect(b.r.status, JSON.stringify(b.r.corpo)).toBe(200);
    const des = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'desfazer', versao: (await estadoDe(a.id)).versao });
    expect([des.status, des.corpo.codigo, des.corpo.anuncio]).toEqual([409, 'FOTO_REPETIDA', await codigo(b.id)]);
    expect((await estadoDe(a.id)).estado).toBe('vendido');
    // removido por moderação + restauração (contestação procedente): idem
    const sigC = assinaturaAleatoria();
    const c = await comFotos(dono, await fotoCom(dono, sigC), await fotoPrivada(dono));
    await forcar(c.id, 'removido', { removidoPor: 'moderador' });
    await adm.query(`INSERT INTO balcao.decisao (alvo_id, afetado_id, moderador_id, acao, alvo_versao, em) VALUES ($1, $2, $3, 'remover', 1, now() - interval '1 hour')`, [c.id, dono.id, mod.id]);
    const d = await comFotos(dono, await fotoCom(dono, sigC), await fotoPrivada(dono));
    expect(d.r.status).toBe(200);
    const mod2 = await mkConta(); await mkPapel(mod2, 'moderador');
    const rest = await T(c.id, 'ativo', 'moderador', mod2.id, (await estadoDe(c.id)).versao, { contestacao_procedente: true, checklist_ok: true });
    expect([rest.status, rest.corpo.codigo]).toEqual([409, 'FOTO_REPETIDA']);
    // a foto sai do outro anúncio (descartado): agora restaura
    expect((await R('anuncio_acao', dono.hash, { id: d.id, acao: 'descartar', versao: (await estadoDe(d.id)).versao })).status).toBe(200);
    expect((await T(c.id, 'ativo', 'moderador', mod2.id, (await estadoDe(c.id)).versao, { contestacao_procedente: true, checklist_ok: true })).status).toBe(200);
  });

  it('outra conta com a mesma foto: não bloqueia; o moderador vê o aviso; a exclusão e a retenção apagam a assinatura', async () => {
    const d1 = await mkConta(); const d2 = await mkConta(); const mod = await mkConta(); await mkPapel(mod, 'moderador');
    const sig = assinaturaAleatoria();
    const a = await comFotos(d1, await fotoCom(d1, sig), await fotoPrivada(d1));
    await forcar(a.id, 'ativo');
    const b = await comFotos(d2, await fotoCom(d2, mexer(sig, 30)), await fotoPrivada(d2));
    expect(b.r.status).toBe(200);
    await forcar(b.id, 'pendente');
    const det = await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: b.id });
    expect(det.corpo.fotos_em_outras_contas).toEqual([await codigo(a.id)]);
    // rascunho alheio não aparece; anúncio sem foto parecida tem lista vazia
    await forcar(a.id, 'rascunho');
    expect((await R('moderacao_detalhe', mod.hash, { tipo: 'anuncios', id: b.id })).corpo.fotos_em_outras_contas).toEqual([]);
    // foto marcada para apagar perde a assinatura (gatilho)
    await adm.query(`UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL WHERE anuncio_id = $1`, [a.id]);
    expect(await n(`SELECT count(*) AS n FROM balcao.foto WHERE dono_id = $1 AND assinatura IS NOT NULL`, [d1.id])).toBe(0);
  });

  it('corrida: a mesma foto em dois anúncios ao mesmo tempo, em conexões diferentes: só um vincula', async () => {
    const dono = await mkConta();
    const sig = assinaturaAleatoria();
    const cs = await Promise.all([0, 1].map(async () => (await R('anuncio_criar', dono.hash, DADOS_MOEDA)).corpo));
    const fs = await Promise.all([0, 1].map(async () => [await fotoCom(dono, sig), await fotoPrivada(dono)]));
    const rs = await Promise.all(cs.map((c, i) => rpc(bff[i] as pg.Client, 'anuncio_editar', dono.hash, { id: c.id, versao: c.versao,
      fotos: [{ id: fs[i]![0], papel: 'anverso', ordem: 0, alt: 'a' }, { id: fs[i]![1], papel: 'reverso', ordem: 1, alt: 'r' }] })));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('negativos e acesso alheio (A15)', () => {
  it('id alheio, sessão ausente, conta suspensa ou banida, dados malformados e campos a mais em todas as rotas', async () => {
    const dono = await mkConta(); const intruso = await mkConta(); const susp = await mkConta('suspensa'); const ban = await mkConta('banida');
    const a = await rascunho(dono);
    const antes = await estadoDe(a.id);
    const rotas: Array<[string, Record<string, unknown>]> = [
      ['anuncio_dono', { id: a.id }], ['anuncio_editar', { id: a.id, versao: a.versao, preco_centavos: 500 }], ['anuncio_preco', { id: a.id, versao: a.versao, preco_centavos: 500 }],
      ['anuncio_acao', { id: a.id, acao: 'descartar', versao: a.versao }], ['anuncio_acao', { id: a.id, acao: 'enviar', versao: a.versao }], ['anuncio_acao', { id: a.id, acao: 'confirmar_disponivel', versao: a.versao }],
    ];
    const eventosAntes = await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE ator_id = $1`, [intruso.id]);
    for (const [fn, d] of rotas) {
      const r = await R(fn, intruso.hash, d);
      expect([fn, r.status, r.corpo.codigo]).toEqual([fn, 404, 'NAO_ENCONTRADO']);
      expect((await R(fn, null, d)).status).toBe(401);
      expect((await R(fn, sha('inexistente'), d)).status).toBe(401);
    }
    expect(await n(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE ator_id = $1`, [intruso.id])).toBe(eventosAntes + rotas.length);
    expect(await estadoDe(a.id)).toEqual(antes);
    expect((await R('anuncio_dono', intruso.hash, { id: crypto.randomUUID() })).status).toBe(404);   // inexistente = igual a alheio
    expect((await R('anuncio_criar', susp.hash, DADOS_MOEDA))).toMatchObject({ status: 403, corpo: { codigo: 'CONTA_SUSPENSA' } });
    expect((await R('anuncio_criar', ban.hash, DADOS_MOEDA))).toMatchObject({ status: 403, corpo: { codigo: 'CONTA_BANIDA' } });
    for (const d of [{ id: 'x' }, {}, { id: a.id, extra: 1 }]) expect((await R('anuncio_dono', dono.hash, d)).status).toBe(400);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'explodir', versao: 1 })).status).toBe(400);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'pausar', versao: a.versao })).status).toBe(400);   // sem motivo
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'enviar', versao: a.versao, valor: 1000 })).status).toBe(400);
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'pausar', versao: a.versao, motivo: 'viagem' })).corpo.codigo).toBe('TRANSICAO_INVALIDA');   // rascunho não pausa
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'enviar', versao: 99 })).corpo.codigo).toBe('VERSAO_ALTERADA');
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'descartar', versao: a.versao })).status).toBe(200);   // o dono ainda consegue
    expect((await R('anuncios_publicos', null, { limite: 25 })).status).toBe(400);
    expect((await R('anuncios_publicos', null, { cursor: "x' OR 1=1 --" })).status).toBe(400);
    expect((await R('anuncio_publico', null, { numero: 'abc' })).status).toBe(400);
    expect((await R('anuncio_publico', null, { numero: 999 })).status).toBe(400);
    expect((await R('anuncios_dono', dono.hash, { estado: 'x' })).status).toBe(400);
    expect((await rpc(bff[0] as pg.Client, 'anuncio_criar', dono.hash, DADOS_MOEDA, { req_id: 'curto' })).status).toBe(400);
    // paginação do dono e da lista pública
    for (let i = 0; i < 3; i++) await R('anuncio_criar', dono.hash, DADOS_MOEDA);
    const p1 = await R('anuncios_dono', dono.hash, { limite: 2 });
    expect([p1.status, (p1.corpo.itens as unknown[]).length, typeof p1.corpo.proximo_cursor]).toEqual([200, 2, 'string']);
    const p2 = await R('anuncios_dono', dono.hash, { limite: 2, cursor: p1.corpo.proximo_cursor });
    expect(p2.status).toBe(200);
    const ids1 = new Set((p1.corpo.itens as Array<{ id: string }>).map((x) => x.id));
    expect((p2.corpo.itens as Array<{ id: string }>).every((x) => !ids1.has(x.id))).toBe(true);
  });

  it('confirmar disponível encerra só a pausa de inatividade e reativa quando nenhuma outra resta', async () => {
    const dono = await mkConta(); const a = await rascunho(dono); await forcar(a.id, 'pausado'); await pausar(a.id, 'inatividade');
    const r = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'confirmar_disponivel', versao: (await estadoDe(a.id)).versao });
    expect([r.status, r.corpo.estado]).toEqual([200, 'ativo']);
    await forcar(a.id, 'pausado'); await pausar(a.id, 'inatividade'); await pausar(a.id, 'denuncia');
    const r2 = await R('anuncio_acao', dono.hash, { id: a.id, acao: 'confirmar_disponivel', versao: (await estadoDe(a.id)).versao });
    expect([r2.status, r2.corpo.estado]).toEqual([200, 'pausado']);
    expect(await n(`SELECT count(*) AS n FROM balcao.pausa WHERE anuncio_id = $1 AND encerrada_em IS NULL`, [a.id])).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Corridas (duas conexões reais, ordem forçada pela trava da conta)
// ---------------------------------------------------------------------------------------------------------------
async function bloqueados(minimo: number): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if ((await n(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)) >= minimo) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('as conexões não ficaram à espera da trava');
}
async function corrida<A, B>(dono: Conta, primeira: (c: pg.Client) => Promise<A>, segunda: (c: pg.Client) => Promise<B>): Promise<[A, B]> {
  const banco = (await q<{ d: string }>(`SELECT current_database() AS d`))[0]!.d;
  const trava = await conectarAdmin(banco); const c1 = await conectarAdmin(banco); const c2 = await conectarAdmin(banco);
  try {
    await trava.query('BEGIN'); await trava.query(`SELECT 1 FROM balcao.conta WHERE id = $1 FOR UPDATE`, [dono.id]);
    const a = primeira(c1); await bloqueados(1);
    const b = segunda(c2); await bloqueados(2);
    await trava.query('COMMIT');
    return [await a, await b];
  } finally { await trava.end().catch(() => {}); await c1.end().catch(() => {}); await c2.end().catch(() => {}); }
}
describe('corridas', () => {
  it('venda x pausa do moderador: quem trava primeiro decide e o anúncio nunca fica público com a pausa', async () => {
    const dono = await mkConta(); const mod = await mkConta(); await mkPapel(mod, 'moderador');
    const pausaMod = (c: pg.Client, id: string): Promise<Resp> => c.query<{ r: Resp }>(`SELECT interno.pausa_registrar($1, 'moderador', 'moderador', $2, 'motivo', NULL, 'req-teste-4') AS r`, [id, mod.id]).then((x) => x.rows[0]!.r);
    const vender = (c: pg.Client, id: string, v: number): Promise<Resp> => rpc(c, 'anuncio_acao', dono.hash, { id, acao: 'vender', versao: v });
    // venda primeiro: continua vendido, ganha a pausa e vira 404
    const a = await rascunho(dono); await forcar(a.id, 'ativo'); const v1 = (await estadoDe(a.id)).versao;
    const [rv, rp] = await corrida(dono, (c) => vender(c, a.id, v1), (c) => pausaMod(c, a.id));
    expect([rv.status, rp.status]).toEqual([200, 200]);
    expect((await estadoDe(a.id)).estado).toBe('vendido');
    expect((await publico(a.id)).status).toBe(404);
    // pausa primeiro: a venda recebe 409 e o anúncio fica pausado
    const b = await rascunho(dono); await forcar(b.id, 'ativo'); const v2 = (await estadoDe(b.id)).versao;
    const [rp2, rv2] = await corrida(dono, (c) => pausaMod(c, b.id), (c) => vender(c, b.id, v2));
    expect(rp2.status).toBe(200);
    expect([rv2.status, rv2.corpo.codigo]).toContain(409);
    expect((await estadoDe(b.id)).estado).toBe('pausado');
    expect((await publico(b.id)).status).toBe(404);
  });

  it('desfazer x confirmar: só um vence nas duas ordens', async () => {
    const dono = await mkConta();
    const preparar = async (): Promise<string> => { const a = await rascunho(dono); await forcar(a.id, 'ativo'); expect((await T(a.id, 'vendido', 'dono', dono.id, (await estadoDe(a.id)).versao)).status).toBe(200); return a.id; };
    const desfazer = (c: pg.Client, id: string, v: number): Promise<Resp> => rpc(c, 'anuncio_acao', dono.hash, { id, acao: 'desfazer', versao: v });
    const confirmar = (c: pg.Client, id: string): Promise<Resp> => c.query<{ r: Resp }>(`SELECT interno.confirmar_venda($1) AS r`, [id]).then((x) => x.rows[0]!.r);
    // desfazer primeiro: confirmar dá 409 (já não está vendido)
    const a = await preparar(); const va = (await estadoDe(a)).versao;
    const [d1, c1] = await corrida(dono, (c) => desfazer(c, a, va), (c) => confirmar(c, a));
    expect([d1.status, c1.status]).toEqual([200, 409]);
    expect((await estadoDe(a)).estado).toBe('ativo');
    // confirmar primeiro: desfazer dá COMPRADOR_JA_CONFIRMOU e continua vendido
    const b = await preparar(); const vb = (await estadoDe(b)).versao;
    const [c2, d2] = await corrida(dono, (c) => confirmar(c, b), (c) => desfazer(c, b, vb));
    expect([c2.status, d2.status, d2.corpo.codigo]).toEqual([200, 409, 'COMPRADOR_JA_CONFIRMOU']);
    expect((await estadoDe(b)).estado).toBe('vendido');
  });

  it('versões e histórico: cada transição sobe a versão, grava o instantâneo sem contato e o histórico', async () => {
    const dono = await mkConta(); const a = await rascunho(dono);
    const v0 = a.versao;
    expect((await R('anuncio_acao', dono.hash, { id: a.id, acao: 'enviar', versao: v0 })).corpo.versao).toBe(v0 + 1);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio_versao WHERE anuncio_id = $1`, [a.id])).toBeGreaterThanOrEqual(3);
    const inst = JSON.stringify((await q(`SELECT instantaneo FROM balcao.anuncio_versao WHERE anuncio_id = $1`, [a.id])));
    for (const p of ['telefone', 'email', 'cifra', 'contato']) expect(inst).not.toContain(p);
    expect(await n(`SELECT count(*) AS n FROM balcao.anuncio_evento WHERE anuncio_id = $1 AND para = 'pendente' AND de = 'rascunho'`, [a.id])).toBe(1);
  });
});
