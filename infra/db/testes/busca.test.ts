import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/** L3B1b: busca FTS, filtros, cursor, #NUM, vendedor, mídia, limpeza, DELETE de foto e idempotência (0121). Banco real, conexões reais como service_role. */
interface Resp { status: number; corpo: Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
const ctxDe = (): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: sha('ip-teste') });
let adm: pg.Client; let m: pg.Client; let bff: pg.Client[] = []; let fecharBff: () => Promise<void> = async () => {}; let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const q = async <T extends pg.QueryResultRow = Record<string, any>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = async (fn: string, sessao: string | null, dados: unknown = {}, c: pg.Client = bff[0] as pg.Client): Promise<Resp> =>
  ((await c.query<{ r: Resp }>(`SELECT api.${fn}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctxDe()), JSON.stringify(dados)])).rows[0] as { r: Resp }).r;
interface Conta { id: string; hash: string }
async function mkConta(estado = 'ativa', uf = 'SP', nome = 'Pessoa Ficticia'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, $3, $4, $5)`, [id, sha(`e-${uniq()}`), nome, uf, estado]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day')`, [hash, id]);
  return { id, hash };
}
interface Semente { titulo: string; tipo?: string; preco?: number | null; pais?: string; periodo?: string; material?: string; cons?: string; estado?: string; min?: number; dono: Conta }
/** Anúncio publicado por SQL de administrador (preparo; as regras de estado são provadas em anuncios.test.ts). */
async function semear(s: Semente): Promise<{ id: string; numero: number }> {
  const r = (await q<{ id: string; numero: string }>(
    `INSERT INTO balcao.anuncio (dono_id, estado, tipo, categoria, titulo, descricao, preco_centavos, aprovado_em, vendido_em, removido_em)
     VALUES ($1, $2, $3, 'peca_avulsa', $4, 'Descricao ficticia longa o bastante', $5, now() - ($6::int * interval '1 minute'), CASE WHEN $2 = 'vendido' THEN now() END, CASE WHEN $2 = 'removido' THEN now() END) RETURNING id, numero`,
    [s.dono.id, s.estado ?? 'ativo', s.tipo ?? 'moeda', s.titulo, s.preco === undefined ? 10000 : s.preco, s.min ?? 0]))[0] as { id: string; numero: string };
  await adm.query(`INSERT INTO balcao.item (anuncio_id, ordem, pais, periodo, denominacao, material, conservacao) VALUES ($1, 1, $2, $3, '1 Real', $4, $5)`,
    [r.id, s.pais ?? 'Brasil', s.periodo ?? 'República', s.material ?? 'Prata', s.cons ?? 'MBC']);
  return { id: r.id, numero: Number(r.numero) };
}
const lista = async (d: Record<string, unknown> = {}): Promise<Resp> => R('anuncios_publicos', null, d);
const codigos = (r: Resp): string[] => (r.corpo.itens as Array<{ codigo: string }>).map((x) => x.codigo);
const titulos = (r: Resp): string[] => (r.corpo.itens as Array<{ titulo: string }>).map((x) => x.titulo);
const FOTOS = async (c: Conta): Promise<string[]> => Promise.all([0, 1].map(async () =>
  (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id));
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda ficticia de teste', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC' } };

let A: Conta; let B: Conta; let S: Conta;
beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco); m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  const l = await abrirLogins(adm, banco, 'service_role', 12); bff = l.clientes; fecharBff = l.fechar;
  A = await mkConta('ativa', 'SP', 'Vendedora A'); B = await mkConta('ativa', 'RJ', 'Vendedor B'); S = await mkConta('suspensa', 'MG', 'Conta Suspensa');
});
afterAll(async () => { await fecharBff(); await m?.end().catch(() => {}); await adm?.end().catch(() => {}); await descartarBancos(); });

describe('busca em português (A07)', () => {
  it('sem_acento: NFC, maiúsculas e acentos; busca por "reis" acha "Réis" em qualquer caixa e com acento na consulta', async () => {
    expect((await q<{ s: string }>(`SELECT interno.sem_acento('ÉPOCA Império Ação ÇÃO ñ') AS s`))[0]?.s).toBe('epoca imperio acao cao n');
    expect((await q<{ s: string }>(`SELECT interno.sem_acento(U&'Re\\0301is') AS s`))[0]?.s).toBe('reis'); // e + acento combinante (NFD)
    const a = await semear({ titulo: 'Moeda de 200 Réis de prata', dono: A });
    await semear({ titulo: 'Cédula de cruzeiros', tipo: 'cedula', dono: A });
    for (const termo of ['reis', 'REIS', 'Réis', 'réis', 'rEiS']) expect(titulos(await lista({ q: termo })), termo).toEqual(['Moeda de 200 Réis de prata']);
    expect(codigos(await lista({ q: 'reis' }))).toEqual([`#NUM-${a.numero}`]);
    expect(titulos(await lista({ q: 'reis cruzeiros' }))).toEqual([]);   // todos os termos
    expect(titulos(await lista({ q: 'cruzeiro' }))).toEqual(['Cédula de cruzeiros']); // radical português
    expect(titulos(await lista({ q: 'de' }))).toEqual([]);                // só palavra vazia: sem resultado, sem erro
    // negativo: sem sem_acento o próprio PostgreSQL NÃO acha (o teste enxerga a diferença)
    expect((await q<{ x: boolean }>(`SELECT to_tsvector('portuguese', 'Réis') @@ plainto_tsquery('portuguese', 'reis') AS x`))[0]?.x).toBe(false);
  });

  it('os itens entram na busca (gatilho dos itens) e o gatilho acompanha edição de item, de título e o conteúdo apagado', async () => {
    const a = await semear({ titulo: 'Peça sem palavra chave', pais: 'Portugal', dono: A });
    expect(titulos(await lista({ q: 'portugal' }))).toEqual(['Peça sem palavra chave']);
    await adm.query(`UPDATE balcao.item SET pais = 'Argentina' WHERE anuncio_id = $1`, [a.id]);
    expect(titulos(await lista({ q: 'portugal' }))).toEqual([]);
    expect(titulos(await lista({ q: 'argentina' }))).toEqual(['Peça sem palavra chave']);
    await adm.query(`UPDATE balcao.anuncio SET titulo = 'Titulo trocado sem acento' WHERE id = $1`, [a.id]);
    expect(titulos(await lista({ q: 'trocado' }))).toEqual(['Titulo trocado sem acento']);
    const antes = (await q<{ t: Date }>(`SELECT atualizado_em AS t FROM balcao.anuncio WHERE id = $1`, [a.id]))[0]!.t;
    await adm.query(`UPDATE balcao.item SET material = 'Ouro' WHERE anuncio_id = $1`, [a.id]);
    expect((await q<{ t: Date }>(`SELECT atualizado_em AS t FROM balcao.anuncio WHERE id = $1`, [a.id]))[0]!.t).toEqual(antes); // só a busca mudou
    await adm.query(`DELETE FROM balcao.item WHERE anuncio_id = $1`, [a.id]);
    expect(titulos(await lista({ q: 'argentina' }))).toEqual([]);
  });

  it('filtros: tipo, país, período e material sem acento/caixa, conservação, UF, preço e vendedor; entradas inválidas dão 400 e texto malicioso não vira SQL', async () => {
    const f1 = await semear({ titulo: 'Filtro um', tipo: 'moeda', pais: 'Brasil', periodo: 'Império', material: 'Prata', cons: 'FDC', preco: 5000, dono: A });
    const f2 = await semear({ titulo: 'Filtro dois', tipo: 'medalha', pais: 'Brasil', periodo: 'República', material: 'Bronze', cons: 'BC', preco: 20000, dono: B });
    const f3 = await semear({ titulo: 'Filtro tres', tipo: 'cedula', pais: 'Itália', periodo: 'República', material: 'Papel', cons: 'FDC', preco: null, dono: B });
    const so = async (d: Record<string, unknown>): Promise<string[]> => (titulos(await lista({ ...d, q: 'filtro' }))).sort();
    expect(await so({ tipo: 'medalha' })).toEqual(['Filtro dois']);
    expect(await so({ pais: 'italia' })).toEqual(['Filtro tres']);
    expect(await so({ pais: 'ITÁLIA' })).toEqual(['Filtro tres']);
    expect(await so({ periodo: 'imperio' })).toEqual(['Filtro um']);
    expect(await so({ material: 'BRONZE' })).toEqual(['Filtro dois']);
    expect(await so({ conservacao: 'FDC' })).toEqual(['Filtro tres', 'Filtro um']);
    expect(await so({ uf: 'RJ' })).toEqual(['Filtro dois', 'Filtro tres']);
    expect(await so({ preco_min: 6000 })).toEqual(['Filtro dois']);        // "A combinar" fica fora de qualquer faixa
    expect(await so({ preco_max: 6000 })).toEqual(['Filtro um']);
    expect(await so({ preco_min: 5000, preco_max: 20000 })).toEqual(['Filtro dois', 'Filtro um']);
    expect(await so({ vendedor: B.id })).toEqual(['Filtro dois', 'Filtro tres']);
    expect(await so({ vendedor: B.id, conservacao: 'FDC', uf: 'RJ' })).toEqual(['Filtro tres']);
    expect(await so({ vendedor: crypto.randomUUID() })).toEqual([]);
    for (const ruim of [{ uf: 'XX' }, { tipo: 'carro' }, { conservacao: 'NAO_INFORMADA' }, { preco_min: 10, preco_max: 5 }, { preco_min: -1 }, { vendedor: 'x' }, { limite: 25 }, { limite: 0 }, { q: '' }, { q: 'x'.repeat(101) }, { extra: 1 }, { cursor: 'lixo' }, { pais: 7 }]) {
      expect((await lista(ruim)).status, JSON.stringify(ruim)).toBe(400);
    }
    const inj = await lista({ q: `'; DROP TABLE balcao.anuncio; --`, pais: `x' OR '1'='1` });
    expect(inj.status).toBe(200);
    expect(await q(`SELECT 1 FROM balcao.anuncio LIMIT 1`)).toHaveLength(1);
    void f1; void f2; void f3;
  });

  it('#NUM pelo número exato (com ou sem #, caixa, espaços), só se visível; número vizinho não vem', async () => {
    const a = await semear({ titulo: 'Alvo do numero', dono: A });
    const b = await semear({ titulo: 'Vizinho do numero', dono: A });
    for (const t of [`#NUM-${a.numero}`, `NUM-${a.numero}`, `#num ${a.numero}`, ` #Num-${a.numero} `]) expect(codigos(await lista({ q: t })), t).toEqual([`#NUM-${a.numero}`]);
    expect(codigos(await lista({ q: `#NUM-${b.numero}` }))).toEqual([`#NUM-${b.numero}`]);
    expect(codigos(await lista({ q: `#NUM-${a.numero}`, tipo: 'cedula' }))).toEqual([]);
    const oculto = await semear({ titulo: 'Oculto', estado: 'pausado', dono: A });
    expect(codigos(await lista({ q: `#NUM-${oculto.numero}` }))).toEqual([]);
    expect(codigos(await lista({ q: `#NUM-${a.numero}9` }))).toEqual([]);
  });

  it('cursor (aprovado_em, id): páginas sem repetição nem buraco, inclusive com datas iguais e anúncio novo no meio', async () => {
    const dono = await mkConta('ativa', 'PR', 'Dono Cursor');
    const ids: string[] = [];
    for (let i = 0; i < 31; i++) ids.push((await semear({ titulo: `Cursor ${i}`, dono, min: i < 20 ? 100 + Math.floor(i / 10) : 90 })).id);
    await adm.query(`UPDATE balcao.anuncio SET aprovado_em = date_trunc('second', now()) - interval '1 day' WHERE id = ANY($1) AND titulo IN ('Cursor 0','Cursor 1','Cursor 2','Cursor 3')`, [ids]); // empates exatos
    const todos: string[] = []; let cur: string | undefined; let paginas = 0;
    do {
      const r = await lista({ vendedor: dono.id, limite: 7, ...(cur ? { cursor: cur } : {}) });
      expect(r.status).toBe(200);
      todos.push(...codigos(r)); cur = r.corpo.proximo_cursor ?? undefined; paginas++;
      if (paginas === 2) await semear({ titulo: 'Chegou no meio', dono, min: -5 }); // mais novo que o cursor: não entra nem desloca
    } while (cur && paginas < 20);
    expect(paginas).toBe(5);
    expect(todos).toHaveLength(31);
    expect(new Set(todos).size).toBe(31);
    const esperado = (await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE dono_id = $1 AND titulo LIKE 'Cursor %' ORDER BY aprovado_em DESC, id DESC`, [dono.id])).map((x) => `#NUM-${x.numero}`);
    expect(todos).toEqual(esperado);
    const ultima = await lista({ vendedor: dono.id, limite: 24 });
    expect(ultima.corpo.itens).toHaveLength(24);
    expect(ultima.corpo.proximo_cursor).toMatch(/^\d{4}-.*\|[0-9a-f-]{36}$/);
  });

  it('visibilidade na lista: pausa aberta, vendido, rascunho/pendente/recusado/removido e conta suspensa ficam de fora; nenhum contato na resposta', async () => {
    const dono = await mkConta('ativa', 'BA', 'Dono Visivel');
    const ok = await semear({ titulo: 'Visivel matriz', dono });
    const ocultos: string[] = [];
    for (const e of ['rascunho', 'pendente', 'recusado', 'pausado', 'vendido', 'removido']) ocultos.push((await semear({ titulo: `Oculto matriz ${e}`, estado: e === 'rascunho' ? 'pendente' : e, dono })).id);
    await adm.query(`UPDATE balcao.anuncio SET estado = 'rascunho' WHERE titulo = 'Oculto matriz rascunho'`);
    const comPausa = await semear({ titulo: 'Oculto matriz pausa aberta', dono });
    await adm.query(`INSERT INTO balcao.pausa (anuncio_id, origem, motivo) VALUES ($1, 'denuncia', 'x')`, [comPausa.id]);
    const deSuspensa = await semear({ titulo: 'Oculto matriz conta suspensa', dono: S });
    const r = await lista({ q: 'matriz' });
    expect(titulos(r)).toEqual(['Visivel matriz']);
    expect(codigos(r)).toEqual([`#NUM-${ok.numero}`]);
    void deSuspensa;
    expect(JSON.stringify(r.corpo)).not.toMatch(/telefone|wa\.me|whatsapp|email|\+55|cifra/i);
    expect(Object.keys((r.corpo.itens as Array<Record<string, unknown>>)[0] as object).sort()).toEqual(['categoria', 'codigo', 'estado', 'foto', 'preco_centavos', 'preco_formatado', 'replica', 'tipo', 'titulo', 'vendedor']);
  });
});

describe('mídia, DELETE de foto, limpeza e idempotência', () => {
  it('midia_conferir: pública só de anúncio visível; dono vê a própria privada; alheia deixa registro (A15); retirar revoga na hora', async () => {
    const dono = await mkConta('ativa', 'SP', 'Dono Midia'); const outro = await mkConta('ativa', 'SP', 'Outro Midia');
    const a = await semear({ titulo: 'Anuncio com foto', dono });
    const [f1] = await FOTOS(dono) as [string];
    await adm.query(`UPDATE balcao.foto SET estado = 'vinculada', anuncio_id = $2, papel = 'anverso', ordem = 0, alt = 'x' WHERE id = $1`, [f1, a.id]);
    const [priv] = await FOTOS(dono) as [string];
    const c = async (sess: string | null, ids: string[]): Promise<Array<{ id: string; publica: boolean; dono: boolean }>> => (await R('midia_conferir', sess, { ids })).corpo.itens;
    expect(await c(null, [f1, priv])).toEqual([expect.objectContaining({ id: f1, publica: true, dono: false })]);
    expect(await c(dono.hash, [f1, priv])).toHaveLength(2);
    expect((await c(dono.hash, [priv]))[0]).toMatchObject({ publica: false, dono: true });
    const antes = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'midia_conferir'`))[0]?.n);
    expect(await c(outro.hash, [priv])).toEqual([]);
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'midia_conferir'`))[0]?.n)).toBe(antes + 1);
    expect(await c(null, [priv])).toEqual([]);
    await adm.query(`UPDATE balcao.anuncio SET estado = 'removido', removido_em = now() WHERE id = $1`, [a.id]);
    expect(await c(null, [f1])).toEqual([]);
    expect((await R('midia_conferir', null, { ids: [] })).status).toBe(400);
    expect((await R('midia_conferir', null, { ids: ['x'] })).status).toBe(400);
    expect((await R('midia_conferir', null, { ids: Array(25).fill(crypto.randomUUID()) })).status).toBe(400);
  });

  it('DELETE de foto: reserva some, privada vira "apagar" e só sai depois da confirmação do Storage; vinculada 409; alheia 404 com registro; fila de vencidas', async () => {
    const dono = await mkConta('ativa', 'SP', 'Dono Foto'); const outro = await mkConta('ativa', 'SP', 'Outro Foto');
    const res = (await R('foto_reservar', dono.hash)).corpo.foto_id as string;
    expect((await R('foto_apagar', dono.hash, { id: res })).corpo).toMatchObject({ estado: 'removida' });
    expect(await q(`SELECT 1 FROM balcao.foto WHERE id = $1`, [res])).toHaveLength(0);
    const [p, v] = await FOTOS(dono) as [string, string];
    const a = await semear({ titulo: 'Para vincular', dono });
    await adm.query(`UPDATE balcao.foto SET estado = 'vinculada', anuncio_id = $2, papel = 'anverso', ordem = 0 WHERE id = $1`, [v, a.id]);
    expect((await R('foto_apagar', dono.hash, { id: v })).corpo.codigo).toBe('FOTO_EM_USO');
    const neg = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'foto_apagar'`))[0]?.n);
    const alheia = await R('foto_apagar', outro.hash, { id: p });
    expect([alheia.status, alheia.corpo.codigo]).toEqual([404, 'NAO_ENCONTRADO']);
    expect((await R('foto_apagar', dono.hash, { id: crypto.randomUUID() })).status).toBe(404);
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.evento_seguranca WHERE acao = 'foto_apagar'`))[0]?.n)).toBe(neg + 2);
    expect((await R('foto_apagar', null, { id: p })).status).toBe(401);
    expect((await R('foto_apagar', dono.hash, { id: p })).corpo.estado).toBe('apagar');
    expect((await R('foto_apagar', dono.hash, { id: p })).status).toBe(200); // repetir: mesmo resultado
    expect(await q(`SELECT 1 FROM balcao.supressao WHERE tipo = 'foto' AND referencia = $1`, [p])).toHaveLength(1);
    expect(await q(`SELECT 1 FROM balcao.foto WHERE id = $1`, [p])).toHaveLength(1);                 // a linha espera o Storage
    expect((await R('fotos_apagar_listar', null, {})).corpo.ids).toContain(p);
    expect((await R('fotos_apagar_concluir', null, { id: v })).corpo.removida).toBe(false);           // em uso: nunca
    expect((await R('fotos_apagar_concluir', null, { id: p })).corpo.removida).toBe(true);
    expect(await q(`SELECT 1 FROM balcao.foto WHERE id = $1`, [p])).toHaveLength(0);
    // vencidas: órfã de 25 h, substituída de 8 dias, reserva vencida há 2 h e criada há 25 h (antes de 24 h ela conta no limite diário: 0200)
    const [o, s] = await FOTOS(dono) as [string, string];
    await adm.query(`UPDATE balcao.foto SET criada_em = now() - interval '25 hours' WHERE id = $1`, [o]);
    await adm.query(`UPDATE balcao.foto SET estado = 'substituida', anuncio_id = $2 WHERE id = $1`, [s, a.id]);
    expect((await R('fotos_apagar_listar', null, {})).corpo.ids).toEqual([o]);
    await adm.query(`UPDATE balcao.foto SET substituida_em = now() - interval '8 days' WHERE id = $1`, [s]);
    expect(((await R('fotos_apagar_listar', null, {})).corpo.ids as string[]).sort()).toEqual([o, s].sort());
    expect(await q(`SELECT anuncio_id FROM balcao.foto WHERE id = $1`, [s])).toEqual([{ anuncio_id: null }]);
    const r2 = (await R('foto_reservar', outro.hash)).corpo.foto_id as string;
    await adm.query(`UPDATE balcao.foto SET reservado_ate = now() - interval '2 hours' WHERE id = $1`, [r2]);
    expect((await R('fotos_apagar_listar', null, {})).corpo.ids).not.toContain(r2);
    expect((await R('fotos_apagar_concluir', null, { id: r2 })).corpo.removida).toBe(false);
    await adm.query(`UPDATE balcao.foto SET criada_em = now() - interval '25 hours' WHERE id = $1`, [r2]);
    expect((await R('fotos_apagar_listar', null, {})).corpo.ids).toContain(r2);
    expect((await R('fotos_apagar_listar', null, { limite: 0 })).status).toBe(400);
  });

  it('descartar rascunho: sem histórico apaga a linha; com histórico apaga o conteúdo na hora, solta as fotos e repetir não muda nada; limpar_anuncio exige removido', async () => {
    const dono = await mkConta('ativa', 'SP', 'Dono Limpeza');
    const novo = async (): Promise<{ id: string; versao: number }> => {
      const r = await R('anuncio_criar', dono.hash, { ...DADOS, titulo: 'Rascunho com conteudo secreto' });
      expect(r.status).toBe(201);
      const [f1, f2] = await FOTOS(dono) as [string, string];
      const e = await R('anuncio_editar', dono.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true, fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'a' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'b' }] });
      expect(e.status).toBe(200);
      return { id: r.corpo.id, versao: e.corpo.versao };
    };
    const sem = await novo();
    expect((await R('anuncio_acao', dono.hash, { id: sem.id, acao: 'descartar', versao: sem.versao })).corpo.apagado).toBe(true);
    expect(await q(`SELECT 1 FROM balcao.anuncio WHERE id = $1`, [sem.id])).toHaveLength(0);
    const com = await novo();
    await adm.query(`INSERT INTO balcao.decisao (alvo_id, afetado_id, moderador_id, acao, alvo_versao) VALUES ($1, $2, $3, 'recusar', 1)`, [com.id, dono.id, crypto.randomUUID()]);
    const fotosAntes = await q<{ id: string }>(`SELECT id FROM balcao.foto WHERE anuncio_id = $1`, [com.id]);
    expect(fotosAntes).toHaveLength(2);
    expect((await R('anuncio_acao', dono.hash, { id: com.id, acao: 'descartar', versao: com.versao })).status).toBe(200);
    const linha = (await q<Record<string, any>>(`SELECT * FROM balcao.anuncio WHERE id = $1`, [com.id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect([linha.estado, linha.titulo, linha.descricao, linha.preco_centavos, linha.busca]).toEqual(['removido', null, null, null, null]);
    expect(linha.conteudo_apagado_em).not.toBeNull();
    expect(Number((await q<{ n: string }>(`SELECT (SELECT count(*) FROM balcao.item WHERE anuncio_id = $1) + (SELECT count(*) FROM balcao.anuncio_versao WHERE anuncio_id = $1 AND instantaneo ->> 'titulo' IS NOT NULL) + (SELECT count(*) FROM balcao.preco_historico WHERE anuncio_id = $1) AS n`, [com.id]))[0]?.n)).toBe(0);
    expect(await q(`SELECT estado, anuncio_id FROM balcao.foto WHERE id = ANY($1)`, [fotosAntes.map((f) => f.id)])).toEqual([{ estado: 'apagar', anuncio_id: null }, { estado: 'apagar', anuncio_id: null }]);
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 OR referencia = ANY($2)`, [com.id, fotosAntes.map((f) => f.id)]))[0]?.n)).toBe(3);
    expect(JSON.stringify(await q(`SELECT * FROM balcao.anuncio_versao`))).not.toContain('conteudo secreto');
    // repetir não muda
    const snap = JSON.stringify(await q(`SELECT * FROM balcao.anuncio WHERE id = $1`, [com.id]));
    const rep = (await q<{ r: Resp }>(`SELECT interno.limpar_anuncio($1, 'conteudo', false) AS r`, [com.id]))[0]!.r;
    expect([rep.status, rep.corpo.ja]).toEqual([200, true]);
    expect(JSON.stringify(await q(`SELECT * FROM balcao.anuncio WHERE id = $1`, [com.id]))).toBe(snap);
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1`, [com.id]))[0]?.n)).toBe(1);
    // linha: histórico só com força; anúncio não removido: 409; inexistente: ja
    const lim = async (id: string, modo: string, forcar = false): Promise<Resp> => (await q<{ r: Resp }>(`SELECT interno.limpar_anuncio($1, $2, $3) AS r`, [id, modo, forcar]))[0]!.r;
    expect((await lim(com.id, 'linha')).status).toBe(409);
    expect((await lim(com.id, 'linha', true)).corpo.linha_apagada).toBe(true);
    expect(await q(`SELECT 1 FROM balcao.anuncio WHERE id = $1`, [com.id])).toHaveLength(0);
    expect((await lim(com.id, 'linha', true)).corpo.ja).toBe(true);
    const ativo = await semear({ titulo: 'Ativo nao limpa', dono });
    expect((await lim(ativo.id, 'conteudo')).status).toBe(409);
    expect((await lim(ativo.id, 'xx')).status).toBe(400);
    expect((await q<{ t: string }>(`SELECT titulo AS t FROM balcao.anuncio WHERE id = $1`, [ativo.id]))[0]?.t).toBe('Ativo nao limpa');
    await expect((bff[0] as pg.Client).query(`SELECT interno.limpar_anuncio(gen_random_uuid())`)).rejects.toMatchObject({ code: '42501' }); // service_role não chama
  });

  it('idempotência da criação: mesma chave e corpo = o mesmo anúncio (também em corrida entre conexões); outro corpo 409; sem chave cria outro; expira em 24 h', async () => {
    const dono = await mkConta('ativa', 'SP', 'Dono Idem');
    const chave = crypto.randomUUID(); const h = sha('corpo1');
    const cria = (c: pg.Client, extra: Record<string, unknown>): Promise<Resp> => R('anuncio_criar', dono.hash, { ...DADOS, ...extra }, c);
    const corrida = await Promise.all([0, 1, 2, 3].map((i) => cria(bff[i] as pg.Client, { idem_chave: chave, idem_hash: h })));
    expect(new Set(corrida.map((r) => r.corpo.id)).size).toBe(1);
    expect(corrida.every((r) => r.status === 201)).toBe(true);
    expect(Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1`, [dono.id]))[0]?.n)).toBe(1);
    expect((await cria(bff[0] as pg.Client, { idem_chave: chave, idem_hash: sha('corpo2') })).corpo.codigo).toBe('IDEMPOTENCIA_CONFLITO');
    expect((await cria(bff[0] as pg.Client, { idem_chave: crypto.randomUUID(), idem_hash: h })).corpo.id).not.toBe(corrida[0]?.corpo.id);
    expect((await cria(bff[0] as pg.Client, {})).status).toBe(201);
    expect((await cria(bff[0] as pg.Client, { idem_chave: 'x', idem_hash: h })).status).toBe(400);
    expect((await cria(bff[0] as pg.Client, { idem_chave: crypto.randomUUID() })).status).toBe(400);
    const cont = async (): Promise<number> => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.anuncio WHERE dono_id = $1`, [dono.id]))[0]?.n);
    expect(await cont()).toBe(3);
    await adm.query(`UPDATE balcao.idempotencia SET expira_em = now() - interval '1 minute'`);
    expect((await cria(bff[0] as pg.Client, { idem_chave: chave, idem_hash: sha('corpo2') })).status).toBe(201); // venceu: chave livre
    // erro não é guardado: o limite de criações (A19) continua valendo
    await adm.query(`UPDATE balcao.config SET valor = '4' WHERE chave = 'anuncio_criacoes_max'`);
    const k2 = crypto.randomUUID();
    expect((await cria(bff[0] as pg.Client, { idem_chave: k2, idem_hash: h })).status).toBe(429);
    expect(await q(`SELECT 1 FROM balcao.idempotencia WHERE chave = $1`, [k2])).toHaveLength(0);
    await adm.query(`UPDATE balcao.config SET valor = '10' WHERE chave = 'anuncio_criacoes_max'`);
  });
});
