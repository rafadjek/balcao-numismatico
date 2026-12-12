import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * 0460: post do Facebook com todas as fotos, vitrine semanal, comentário-gatilho, termômetro (preço médio), Radar de Garimpo e
 * Meu Álbum. Banco real; horários de Brasília passados direto às funções "_em".
 */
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
async function mkConta(uf = 'SP'): Promise<Conta> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', $3, 'ativa')`, [id, sha(`e-${uniq()}`), uf]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', now())`, [hash, id]);
  return { id, hash };
}
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda 2000 reis 1935 Republica', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 125000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '2000 Réis', ano: 1935, material: 'Prata', conservacao: 'SOB' } };
async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
async function anuncio(c: Conta, extra: Record<string, unknown> = {}, nFotos = 2): Promise<{ id: string; numero: number; fotos: string[] }> {
  const r = await rpcS('anuncio_criar', c.hash, { ...DADOS, ...extra });
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const fotos: string[] = [];
  for (let i = 0; i < nFotos; i++) fotos.push(await fotoPrivada(c));
  const e = await rpcS('anuncio_editar', c.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: fotos.map((id, i) => ({ id, papel: i === 0 ? 'anverso' : i === 1 ? 'reverso' : 'detalhe', ordem: i, alt: `foto ${i + 1}` })) });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  const numero = Number((await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [r.corpo.id]))[0]!.numero);
  return { id: r.corpo.id as string, numero, fotos };
}
const ativar = (id: string): Promise<unknown> => adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [id]);
const vender = (id: string): Promise<unknown> => adm.query(`UPDATE balcao.anuncio SET estado = 'vendido', vendido_em = now() WHERE id = $1`, [id]);
const VFB = 'fb-2026-12-06';
const EXEC = 'bff-teste';
async function ligarFacebook(): Promise<void> {
  await adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'ok', erro_codigo = NULL, falhas = 0, aberto_ate = NULL, alterada_em = now() - interval '1 hour' WHERE nome = 'facebook'`);
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0460');
  const l = await abrirLogins(adm, banco, 'service_role', 2);
  bff = l.clientes;
  fecharBff = l.fechar;
}, 120_000);
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});

describe('Facebook: post com todas as fotos', () => {
  it('a publicação leva os ids das fotos na ordem (até 10) e a categoria', async () => {
    await ligarFacebook();
    const c = await mkConta();
    await rpcS('facebook_consentir', c.hash, { consentir: true, versao: VFB });
    const a = await anuncio(c, { categoria: 'lote_colecao', quantidade: 3 }, 3);
    await ativar(a.id);
    const r = await rpcI('fb_reservar', { executor: EXEC });
    expect(r.status).toBe(200);
    const job = (r.corpo.jobs as Array<Record<string, any>>).find((j) => j.anuncio_id === a.id); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(job).toMatchObject({ acao: 'publicar', anuncio: { codigo: `#NUM-${a.numero}`, categoria: 'lote_colecao', fotos: a.fotos } });
    expect((await rpcI('fb_resultado', { anuncio_id: a.id, executor: EXEC, resultado: 'ok', post_id: '900_1' })).status).toBe(200);
  });
});

describe('Facebook: vitrine semanal', () => {
  const em = async (h: string): Promise<Record<string, any>> => (await q(`SELECT interno.fb_vitrine_reservar_em($1::jsonb, $2::timestamp) AS r`, [JSON.stringify({ executor: EXEC }), h]))[0]!.r; // eslint-disable-line @typescript-eslint/no-explicit-any
  const res = (semana: string, resultado: string, extra: Record<string, unknown> = {}): Promise<Resp> => rpcI('fb_vitrine_resultado', { semana, executor: EXEC, resultado, ...extra });

  it('só domingo das 10 h às 21 h, com pelo menos 3 anúncios de quem autorizou; lotes primeiro; uma por semana', async () => {
    await ligarFacebook();
    await adm.query(`UPDATE balcao.anuncio SET estado = 'pausado' WHERE estado = 'ativo'`);
    const sim = await mkConta(); const nao = await mkConta();
    await rpcS('facebook_consentir', sim.hash, { consentir: true, versao: VFB });
    expect((await em('2030-01-12 15:00')).corpo).toMatchObject({ job: null, situacao: 'fora_do_horario' });   // sábado
    expect((await em('2030-01-13 09:59')).corpo).toMatchObject({ job: null, situacao: 'fora_do_horario' });
    const a1 = await anuncio(sim); await ativar(a1.id);
    const a2 = await anuncio(sim); await ativar(a2.id);
    const outro = await anuncio(nao); await ativar(outro.id);   // sem autorização: nunca entra
    expect((await em('2030-01-13 10:05')).corpo).toMatchObject({ job: null, situacao: 'poucos' });
    const lote = await anuncio(sim, { categoria: 'lote', quantidade: 5 }); await ativar(lote.id);
    const r = (await em('2030-01-13 10:06')).corpo;
    expect(r.situacao).toBe('publicar');
    expect(r.job.semana).toBe('2030-01-07');
    expect(r.job.itens.map((i: { codigo: string }) => i.codigo)[0]).toBe(`#NUM-${lote.numero}`);
    expect(r.job.itens.map((i: { codigo: string }) => i.codigo)).not.toContain(`#NUM-${outro.numero}`);
    expect(r.job.itens[0]).toMatchObject({ foto_id: lote.fotos[0], categoria: 'lote', quantidade: 5 });
    expect(r.job.anteriores).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/email|telefone/i);
    expect((await em('2030-01-13 10:07')).corpo).toMatchObject({ job: null });   // reservada
    expect((await res('2030-01-07', 'ok', { post_id: '777_1' })).corpo).toEqual({ estado: 'publicado' });
    expect((await em('2030-01-13 11:00')).corpo).toMatchObject({ job: null, situacao: 'publicado' });
    // semana seguinte: devolve a anterior para retirar; ao confirmar, ela vira "retirado"
    const r2 = (await em('2030-01-20 12:00')).corpo;
    expect(r2.job.anteriores).toEqual(['777_1']);
    expect((await res('2030-01-14', 'ok', { post_id: '777_2', retirados: ['777_1'] })).status).toBe(200);
    expect(await q(`SELECT semana::text, estado FROM balcao.fb_vitrine WHERE semana IN ('2030-01-07','2030-01-14') ORDER BY semana`))
      .toEqual([{ semana: '2030-01-07', estado: 'retirado' }, { semana: '2030-01-14', estado: 'publicado' }]);
    expect((await q(`SELECT cardinality(anuncios) AS n FROM balcao.fb_vitrine WHERE semana = '2030-01-14'`))[0]!.n).toBe(3);
    // A89: uma peça da vitrine foi vendida -> a vitrine sai a qualquer hora (sábado de manhã), sem esperar a próxima
    await vender(a1.id);
    const ret = (await em('2030-01-19 08:00')).corpo;
    expect(ret).toMatchObject({ situacao: 'retirar', job: { semana: '2030-01-14', retirar: '777_2' } });
    expect((await em('2030-01-19 08:01')).corpo).toMatchObject({ job: null });   // reservada
    expect((await res('2030-01-14', 'falha', { codigo: 'REDE' })).corpo).toEqual({ estado: 'publicado' });   // tenta de novo
    expect((await em('2030-01-19 08:02')).corpo.job).toMatchObject({ retirar: '777_2' });
    expect((await res('2030-01-14', 'ok')).corpo).toEqual({ estado: 'retirado' });
    // vitrine com mais de 7 dias também sai
    await adm.query(`INSERT INTO balcao.fb_vitrine (semana, estado, post_id, itens, publicado_em) VALUES ('2029-12-31', 'publicado', '777_0', 3, now() - interval '8 days')`);
    expect((await em('2030-01-19 09:00')).corpo.job).toMatchObject({ semana: '2029-12-31', retirar: '777_0' });
    expect((await res('2029-12-31', 'ok')).corpo).toEqual({ estado: 'retirado' });
    const a3 = await anuncio(sim); await ativar(a3.id);   // repõe a vendida para os próximos testes
  });

  it('falha tenta de novo depois (até 3); incerto ou reserva vencida não repete; outro executor é recusado; canal fora não publica', async () => {
    await ligarFacebook();
    let r = (await em('2030-02-03 10:00')).corpo;
    expect(r.situacao).toBe('publicar');
    expect((await rpcI('fb_vitrine_resultado', { semana: '2030-01-28', executor: 'outro', resultado: 'ok', post_id: '1_1' })).status).toBe(409);
    expect((await res('2030-01-28', 'falha', { codigo: 'META_RECUSOU' })).corpo).toEqual({ estado: 'publicar' });
    expect((await em('2030-02-03 10:01')).corpo).toMatchObject({ job: null });   // espera 15 min
    await adm.query(`UPDATE balcao.fb_vitrine SET disponivel_em = now() - interval '1 minute' WHERE semana = '2030-01-28'`);
    r = (await em('2030-02-03 10:20')).corpo;
    expect(r.situacao).toBe('publicar');
    expect((await res('2030-01-28', 'incerto')).corpo).toEqual({ estado: 'falhou' });
    // reserva que venceu sem resposta
    expect((await em('2030-02-10 10:00')).corpo.situacao).toBe('publicar');
    await adm.query(`UPDATE balcao.fb_vitrine SET reservado_ate = now() - interval '1 second' WHERE semana = '2030-02-04'`);
    expect((await em('2030-02-10 10:30')).corpo).toMatchObject({ job: null, situacao: 'falhou' });
    expect((await q(`SELECT erro_codigo FROM balcao.fb_vitrine WHERE semana = '2030-02-04'`))[0]!.erro_codigo).toBe('INCERTO');
    await adm.query(`UPDATE balcao.canal SET aberto_ate = now() + interval '10 minutes', estado = 'degradado' WHERE nome = 'facebook'`);
    expect((await em('2030-02-17 10:00')).corpo).toMatchObject({ job: null, situacao: 'canal' });
    // falha com degradar pausa o canal
    await ligarFacebook();
    expect((await em('2030-02-24 10:00')).corpo.situacao).toBe('publicar');
    await res('2030-02-18', 'falha', { codigo: 'TOKEN_EXPIRADO', degradar: true });
    expect((await q(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'facebook'`))[0]).toEqual({ estado: 'degradado', erro_codigo: 'TOKEN_EXPIRADO' });
    expect((await res('2030-02-18', 'ok', { post_id: 'x' })).status).toBe(400);
  });
});

describe('Facebook: comentário-gatilho', () => {
  it('a cada 5 min, com os posts olhados; cada comentário uma vez só; teto por hora; pausa sem mexer no canal', async () => {
    await adm.query(`UPDATE balcao.canal SET ligado = false, estado = 'desligado' WHERE nome = 'facebook'`);
    expect((await rpcI('fb_comentarios_reservar', { executor: EXEC })).corpo).toEqual({ checar: false });
    await ligarFacebook();
    await adm.query(`UPDATE balcao.fb_rotina SET proxima_em = now() - interval '1 second'`);
    const c = await mkConta();
    const a = await anuncio(c); await ativar(a.id);
    await adm.query(`INSERT INTO balcao.fb_post (anuncio_id, numero, estado, post_id, publicado_em) VALUES ($1, $2, 'publicado', '555_1', now())`, [a.id, a.numero]);
    await adm.query(`INSERT INTO balcao.fb_vitrine (semana, estado, post_id, itens, publicado_em) VALUES ('2030-03-04', 'publicado', '777_9', 3, now())`);
    const r = await rpcI('fb_comentarios_reservar', { executor: EXEC });
    expect(r.corpo.checar).toBe(true);
    expect(r.corpo.posts['555_1']).toBe(`#NUM-${a.numero}`);
    expect(r.corpo.posts['777_9']).toBe('vitrine');
    expect(r.corpo.cota).toBe(30);
    expect((await rpcI('fb_comentarios_reservar', { executor: EXEC })).corpo).toEqual({ checar: false });   // 5 min
    const A1 = 'a'.repeat(64); const A2 = 'b'.repeat(64);
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_9', post_id: '555_1' })).status).toBe(400);   // sem o código do autor
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_9', post_id: '555_1', autor_hash: 'Joao' })).status).toBe(400);
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_9', post_id: '555_1', autor_hash: A1 })).corpo).toEqual({ novo: true });
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_9', post_id: '555_1', autor_hash: A1 })).corpo).toEqual({ novo: false });
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '999_9', post_id: '999_1', autor_hash: A1 })).corpo).toEqual({ novo: false });   // post que não é nosso
    // a mesma pessoa comentando de novo no mesmo post (24 h): não recebe outra resposta; outra pessoa recebe
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_11', post_id: '555_1', autor_hash: A1 })).corpo).toEqual({ novo: false });
    expect((await q(`SELECT estado FROM balcao.fb_comentario WHERE comentario_id = '555_11'`))[0]!.estado).toBe('ignorado');
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_12', post_id: '555_1', autor_hash: A2 })).corpo).toEqual({ novo: true });
    await adm.query(`DELETE FROM balcao.fb_comentario WHERE comentario_id = '555_12'`);
    expect((await rpcI('fb_comentario_resultado', { comentario_id: '555_9', resultado: 'comentario' })).status).toBe(200);
    expect((await rpcI('fb_comentario_resultado', { comentario_id: '555_9', resultado: 'privada' })).status).toBe(409);
    expect((await q(`SELECT estado FROM balcao.fb_comentario WHERE comentario_id = '555_9'`))[0]!.estado).toBe('comentario');
    // teto de 30 por hora
    await adm.query(`INSERT INTO balcao.fb_comentario (comentario_id, post_id, autor_hash) SELECT '1_' || g, '555_1', lpad(to_hex(g), 64, '0') FROM generate_series(1, 29) g`);
    expect((await rpcI('fb_comentario_marcar', { comentario_id: '555_10', post_id: '555_1', autor_hash: 'c'.repeat(64) })).corpo).toEqual({ novo: false });
    // sem permissão: pausa a rotina, o canal segue ok
    expect((await rpcI('fb_rotina_fim', { nome: 'comentarios', ok: false, codigo: 'SEM_PERMISSAO', pausa_min: 360 })).status).toBe(200);
    expect((await q(`SELECT erro_codigo, proxima_em > now() + interval '5 hours' AS longe FROM balcao.fb_rotina`))[0]).toEqual({ erro_codigo: 'SEM_PERMISSAO', longe: true });
    expect((await q(`SELECT estado FROM balcao.canal WHERE nome = 'facebook'`))[0]!.estado).toBe('ok');
    expect((await rpcI('fb_rotina_fim', { nome: 'comentarios', ok: true })).status).toBe(200);
    expect((await rpcI('fb_rotina_fim', { nome: 'outra', ok: true })).status).toBe(400);
    const painel = (await q(`SELECT interno.fb_admin_json() AS j`))[0]!.j;
    expect(painel.comentarios).toMatchObject({ erro_codigo: null, respondidos_7d: 1 });
    expect(painel.vitrine).toMatchObject({ estado: expect.any(String) });
  });
});

describe('termômetro e Radar de Garimpo', () => {
  async function amostra(valor: number, item: Record<string, unknown>): Promise<void> {
    const v = await mkConta(); const c = await mkConta();
    await adm.query(`INSERT INTO balcao.negociacao (vendedor_id, comprador_id, valor_declarado, estado, confirmada_em, dados_comparacao)
                     VALUES ($1, $2, $3, 'confirmada', now() - interval '3 days', $4::jsonb)`,
    [v.id, c.id, valor, JSON.stringify({ tipo: 'moeda', categoria: 'peca_avulsa', quantidade: 1, replica: false, item, amostra_valida: true })]);
  }
  const ITEM = { pais: 'Brasil', periodo: 'República', denominacao: '2000 Réis', ano: 1935, material: 'Prata', conservacao: 'SOB' };

  it('a referência dá menor, médio e maior', async () => {
    for (const v of [10000, 20000, 30000, 40000, 50000]) await amostra(v, ITEM);
    const r = await rpcS('referencia_preco', null, { tipo: 'moeda', denominacao: '2000 réis', ano: 1935, conservacao: 'SOB' });
    expect(r.corpo).toMatchObject({ suficiente: true, n: 5, menor_centavos: 10000, maior_centavos: 50000, medio_centavos: 30000 });
  });

  it('preço 20% abaixo da média e indício de variante da IA entram no Radar; o resto não', async () => {
    const c = await mkConta();
    const barato = await anuncio(c, { preco_centavos: 20000 }); await ativar(barato.id);   // 33% abaixo de 30000
    const normal = await anuncio(c, { preco_centavos: 29000 }); await ativar(normal.id);
    const variante = await anuncio(c, { titulo: 'Lote de moedas antigas', campos_dominio: { pais: 'Brasil' }, preco_centavos: 5000 }); await ativar(variante.id);
    const replica = await anuncio(c, { preco_centavos: 9000, replica: true }); await ativar(replica.id);   // réplica barata: nunca entra
    await adm.query(`INSERT INTO balcao.sugestao_ia (conta_id, foto_id, sugestao) VALUES ($1, $2, $3::jsonb)`,
      [c.id, variante.fotos[1], JSON.stringify({ campos: {}, pecas: [], variante: { texto: 'Possível data repintada (5 sobre 4)', caixa: [100, 100, 300, 300] } })]);
    // F7: o indício só vai a público depois que o vendedor escolhe mostrar
    const antes = await rpcS('garimpo_publicos', null, {});
    expect(antes.corpo.itens.map((i: { codigo: string }) => i.codigo)).not.toContain(`#NUM-${variante.numero}`);
    expect((await rpcS('anuncio_garimpo', null, { numero: variante.numero })).corpo.indicio).toBeNull();
    const ler = await rpcS('anuncio_indicio_ler', c.hash, { anuncio_id: variante.id });
    expect(ler.corpo).toMatchObject({ mostrar: false, indicio: { texto: expect.stringContaining('repintada'), ordem: 1 } });
    const intruso = await mkConta();
    expect((await rpcS('anuncio_indicio_ler', intruso.hash, { anuncio_id: variante.id })).status).toBe(404);
    expect((await rpcS('anuncio_indicio_mostrar', intruso.hash, { anuncio_id: variante.id, mostrar: true })).status).toBe(404);
    expect((await rpcS('anuncio_indicio_mostrar', null, { anuncio_id: variante.id, mostrar: true })).status).toBe(401);
    expect((await rpcS('anuncio_indicio_mostrar', c.hash, { anuncio_id: barato.id, mostrar: true })).status).toBe(404);   // sem indício
    expect((await rpcS('anuncio_indicio_mostrar', c.hash, { anuncio_id: variante.id, mostrar: 'sim' })).status).toBe(400);
    expect((await rpcS('anuncio_indicio_mostrar', c.hash, { anuncio_id: variante.id, mostrar: true })).corpo).toMatchObject({ mostrar: true });
    const lista = await rpcS('garimpo_publicos', null, {});
    expect(lista.status).toBe(200);
    const cods = lista.corpo.itens.map((i: { codigo: string }) => i.codigo);
    expect(cods).toContain(`#NUM-${barato.numero}`);
    expect(cods).toContain(`#NUM-${variante.numero}`);
    expect(cods).not.toContain(`#NUM-${normal.numero}`);
    expect(cods).not.toContain(`#NUM-${replica.numero}`);
    expect((await rpcS('anuncio_garimpo', null, { numero: replica.numero })).corpo.abaixo).toBeNull();
    const it1 = lista.corpo.itens.find((i: { codigo: string }) => i.codigo === `#NUM-${barato.numero}`);
    expect(it1.garimpo).toEqual({ variante: null, abaixo_percentual: 33, base: 'vendas' });
    const it2 = lista.corpo.itens.find((i: { codigo: string }) => i.codigo === `#NUM-${variante.numero}`);
    expect(it2.garimpo).toEqual({ variante: 'Possível data repintada (5 sobre 4)', abaixo_percentual: null, base: null });
    expect(JSON.stringify(lista.corpo)).not.toMatch(/email|telefone|raro|autentic/i);
    const d = await rpcS('anuncio_garimpo', null, { numero: variante.numero });
    expect(d.corpo.indicio).toMatchObject({ texto: expect.stringContaining('repintada'), foto_id: variante.fotos[1], ordem: 1, caixa: [100, 100, 300, 300] });
    expect(d.corpo.abaixo).toBeNull();
    expect((await rpcS('anuncio_garimpo', null, { numero: barato.numero })).corpo.abaixo).toMatchObject({ medio_centavos: 30000, n: 5, percentual: 33 });
    await vender(barato.id);
    expect((await rpcS('anuncio_garimpo', null, { numero: barato.numero })).status).toBe(404);
    expect((await rpcS('garimpo_publicos', null, {})).corpo.itens.map((i: { codigo: string }) => i.codigo)).not.toContain(`#NUM-${barato.numero}`);
    expect((await rpcS('garimpo_publicos', null, { limite: 61 })).status).toBe(400);
    expect((await rpcS('garimpo_publicos', null, { outro: 1 })).status).toBe(400);
    // a IA aponta outro indício (outra foto): ele não vai a público sem o vendedor conferir; o aprovado continua
    await adm.query(`INSERT INTO balcao.sugestao_ia (conta_id, foto_id, sugestao) VALUES ($1, $2, $3::jsonb)`,
      [c.id, variante.fotos[0], JSON.stringify({ campos: {}, pecas: [], variante: { texto: 'Possível cunho trincado na borda' } })]);
    expect((await rpcS('anuncio_indicio_ler', c.hash, { anuncio_id: variante.id })).corpo)
      .toMatchObject({ mostrar: false, indicio: { texto: expect.stringContaining('trincado'), ordem: 0 } });
    expect((await rpcS('anuncio_garimpo', null, { numero: variante.numero })).corpo.indicio).toMatchObject({ texto: expect.stringContaining('repintada') });
    expect(JSON.stringify((await rpcS('garimpo_publicos', null, {})).corpo)).not.toContain('trincado');
    expect((await rpcS('anuncio_indicio_mostrar', c.hash, { anuncio_id: variante.id, mostrar: true })).corpo).toMatchObject({ mostrar: true });
    expect((await rpcS('anuncio_garimpo', null, { numero: variante.numero })).corpo.indicio).toMatchObject({ texto: expect.stringContaining('trincado'), ordem: 0 });
    // o vendedor desiste de mostrar: some de novo
    await rpcS('anuncio_indicio_mostrar', c.hash, { anuncio_id: variante.id, mostrar: false });
    expect((await rpcS('anuncio_garimpo', null, { numero: variante.numero })).corpo.indicio).toBeNull();
  });
});

describe('Meu Álbum', () => {
  it('lista, adiciona sem repetir, apaga só o próprio; sai na exportação e some com a conta', async () => {
    const a = await mkConta(); const b = await mkConta();
    expect((await rpcS('album_listar', null, {})).status).toBe(401);
    let r = await rpcS('album_adicionar', a.hash, { texto: '  1 Cruzeiro   1945 ' });
    expect(r.status).toBe(201);
    expect(r.corpo.itens).toHaveLength(1);
    expect(r.corpo.itens[0].texto).toBe('1 Cruzeiro 1945');
    r = await rpcS('album_adicionar', a.hash, { texto: '1 cruzeiro 1945' });
    expect(r.corpo.itens).toHaveLength(1);
    expect((await rpcS('album_adicionar', a.hash, { texto: 'x' })).status).toBe(400);
    expect((await rpcS('album_adicionar', a.hash, { texto: '<script>' })).status).toBe(400);
    const id = r.corpo.itens[0].id as string;
    expect((await rpcS('album_remover', b.hash, { id })).status).toBe(404);
    expect((await rpcS('album_listar', b.hash, {})).corpo.itens).toEqual([]);
    await rpcS('album_adicionar', a.hash, { texto: '960 Réis 1810' });
    const exp = (await q(`SELECT interno.exportacao_montar($1) AS e`, [a.id]))[0]!.e;
    expect(exp.album.map((x: { texto: string }) => x.texto).sort()).toEqual(['1 Cruzeiro 1945', '960 Réis 1810']);
    expect((await rpcS('album_remover', a.hash, { id })).corpo.itens).toHaveLength(1);
    await adm.query(`INSERT INTO balcao.album_item (conta_id, texto) SELECT $1, 'Peça ' || g FROM generate_series(1, 199) g`, [a.id]);
    expect((await rpcS('album_adicionar', a.hash, { texto: 'Mais uma' })).status).toBe(429);
    await adm.query(`UPDATE balcao.conta SET estado = 'excluindo', nome = NULL, uf = NULL, cidade = NULL WHERE id = $1`, [a.id]);
    expect(await q(`SELECT 1 FROM balcao.album_item WHERE conta_id = $1`, [a.id])).toHaveLength(0);
  });
});
