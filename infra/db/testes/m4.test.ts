import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * M4 (0400): referência de preços (A94), catálogo do dia (A92/A93) e fila da página do Facebook (A86–A91).
 * Banco real; o relógio "anda" reescrevendo datas.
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
async function mkAdmin(): Promise<Conta> {
  const c = await mkConta();
  await adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin') ON CONFLICT DO NOTHING`, [c.id]);
  return c;
}
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda 960 reis 1868 Imperio', descricao: 'Descricao ficticia com mais de dez letras', preco_centavos: 125000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'Império', denominacao: '960 Réis', ano: 1868, material: 'Prata', conservacao: 'MBC' } };
async function fotoPrivada(c: Conta): Promise<string> {
  return (await q<{ id: string }>(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) VALUES ($1, 'privada', 1000, 800, 600, $2) RETURNING id`, [c.id, sha(`f-${uniq()}`)]))[0]!.id;
}
async function anuncio(c: Conta, extra: Record<string, unknown> = {}): Promise<{ id: string; numero: number }> {
  const r = await rpcS('anuncio_criar', c.hash, { ...DADOS, ...extra });
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const e = await rpcS('anuncio_editar', c.hash, { id: r.corpo.id, versao: r.corpo.versao, declaracao_itens_proibidos: true,
    fotos: [{ id: await fotoPrivada(c), papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: await fotoPrivada(c), papel: 'reverso', ordem: 1, alt: 'reverso' }] });
  expect(e.status, JSON.stringify(e.corpo)).toBe(200);
  const numero = Number((await q<{ numero: string }>(`SELECT numero FROM balcao.anuncio WHERE id = $1`, [r.corpo.id]))[0]!.numero);
  return { id: r.corpo.id as string, numero };
}
const ativar = (id: string): Promise<unknown> => adm.query(`UPDATE balcao.anuncio SET estado = 'ativo', aprovado_em = now() WHERE id = $1`, [id]);
const vender = (id: string): Promise<unknown> => adm.query(`UPDATE balcao.anuncio SET estado = 'vendido', vendido_em = now() WHERE id = $1`, [id]);

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0400');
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

describe('referência de preços (A94)', () => {
  /** Negociação confirmada "por SQL" com os mesmos dados que a 0140 grava ao confirmar. */
  async function amostra(valor: number, item: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<void> {
    const v = await mkConta(); const c = await mkConta();
    await adm.query(`INSERT INTO balcao.negociacao (vendedor_id, comprador_id, valor_declarado, estado, confirmada_em, dados_comparacao)
                     VALUES ($1, $2, $3, 'confirmada', now() - interval '3 days', $4::jsonb)`,
    [v.id, c.id, valor, JSON.stringify({ tipo: 'moeda', categoria: 'peca_avulsa', quantidade: 1, replica: false, item, amostra_valida: true, ...extra })]);
  }
  const ITEM = { pais: 'Brasil', periodo: 'República', denominacao: '2000 Réis', ano: 1935, material: 'Prata', conservacao: 'SOB' };
  const PERG = { tipo: 'moeda', denominacao: '2000 réis', ano: 1935, conservacao: 'SOB' };

  it('abaixo de 5 amostras só conta; com 5 mostra a faixa e o período; nunca outra conservação nem réplica', async () => {
    for (const v of [9000, 12000, 15000, 11000]) await amostra(v, ITEM);
    await amostra(99999, { ...ITEM, conservacao: 'MBC' });          // outra conservação
    await amostra(100, ITEM, { amostra_valida: false });             // réplica/lote/sem valor: não vale
    let r = await rpcS('referencia_preco', null, PERG);
    expect(r.status).toBe(200);
    expect(r.corpo).toEqual({ suficiente: false, n: 4, minimo: 5, estimativa: null });
    await amostra(20000, { ...ITEM, denominacao: '  2000   RÉIS ' });   // mesma denominação escrita diferente
    r = await rpcS('referencia_preco', null, PERG);
    expect(r.corpo).toMatchObject({ suficiente: true, n: 5, menor_centavos: 9000, maior_centavos: 20000 });
    // período só com o mês (início do mês em Brasília), nunca a data e a hora de uma negociação
    expect(r.corpo.de).toMatch(/-01T03:00:00(\.0+)?Z$/);
    expect(r.corpo.ate).toMatch(/-01T03:00:00(\.0+)?Z$/);
    expect(JSON.stringify(r.corpo)).not.toMatch(/justo/i);
  });

  it('entrada inválida é recusada', async () => {
    expect((await rpcS('referencia_preco', null, { ...PERG, conservacao: 'X' })).status).toBe(400);
    expect((await rpcS('referencia_preco', null, { ...PERG, ano: '1935' })).status).toBe(400);
    expect((await rpcS('referencia_preco', null, { ...PERG, extra: 1 })).status).toBe(400);
  });
});

describe('catálogo do dia (A92, A93)', () => {
  it('lista só anúncios ativos aprovados nas últimas 24 h, sem contato; vendido sai sozinho; vazio = 404', async () => {
    await adm.query(`UPDATE balcao.anuncio SET aprovado_em = now() - interval '2 days' WHERE estado = 'ativo'`);
    expect((await rpcS('catalogo_hoje', null, {})).status).toBe(404);
    const c = await mkConta('MG');
    const a = await anuncio(c); await ativar(a.id);
    const velho = await anuncio(c); await ativar(velho.id);
    await adm.query(`UPDATE balcao.anuncio SET aprovado_em = now() - interval '25 hours' WHERE id = $1`, [velho.id]);
    const r = await rpcS('catalogo_hoje', null, {});
    expect(r.status).toBe(200);
    expect(r.corpo.itens.map((i: { codigo: string }) => i.codigo)).toEqual([`#NUM-${a.numero}`]);
    expect(r.corpo.itens[0]).toMatchObject({ uf: 'MG', preco_formatado: expect.stringContaining('1.250') });
    expect(JSON.stringify(r.corpo)).not.toMatch(/email|telefone|whats/i);
    await vender(a.id);
    expect((await rpcS('catalogo_hoje', null, {})).status).toBe(404);
  });

  it('WhatsApp: só depois das 19 h, uma vez por dia, só a quem pediu e não saiu; CATALOGO PARAR cancela', async () => {
    await adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'ok', erro_codigo = NULL WHERE nome = 'whatsapp'`);
    const c = await mkConta();
    const a = await anuncio(c); await ativar(a.id);
    const quer = sha(`n-${uniq()}`); const saiu = sha(`n-${uniq()}`); const nao = sha(`n-${uniq()}`);
    for (const num of [quer, saiu, nao]) {
      await adm.query(`INSERT INTO balcao.wa_contato (numero_hmac, numero_cifra, numero_nonce, chave_versao) VALUES ($1, $2, $3, 'v1')`,
        [num, crypto.randomBytes(20).toString('base64'), crypto.randomBytes(12).toString('base64')]);
    }
    expect((await rpcI('robo_catalogo', { numero_hmac: quer, ligar: true, texto_versao: 'wa-2026-12-06' })).status).toBe(200);
    expect((await rpcI('robo_catalogo', { numero_hmac: saiu, ligar: true, texto_versao: 'wa-2026-12-06' })).status).toBe(200);
    await adm.query(`UPDATE balcao.wa_contato SET sair_em = now() WHERE numero_hmac = $1`, [saiu]);
    const em = async (h: string): Promise<Record<string, unknown>> => (await q(`SELECT interno.catalogo_enfileirar_em($1::timestamp) AS r`, [h]))[0]!.r.corpo;
    expect(await em('2030-01-10 18:59')).toEqual({ situacao: 'cedo' });
    expect(await em('2030-01-10 19:05')).toMatchObject({ situacao: 'gerado', envios: 1 });
    expect(await em('2030-01-10 22:00')).toEqual({ situacao: 'feito' });
    const fila = await q(`SELECT numero_hmac, texto FROM balcao.wa_envio WHERE tipo = 'catalogo' AND estado = 'pendente'`);
    expect(fila.map((x) => x.numero_hmac)).toEqual([quer]);
    expect(fila[0]!.texto).toMatch(/\{site\}\/catalogo/);
    expect(fila[0]!.texto).toMatch(/SAIR/);
    expect((await rpcI('robo_catalogo', { numero_hmac: quer, ligar: false, texto_versao: 'wa-2026-12-06' })).corpo).toEqual({ catalogo: false });
    expect(await q(`SELECT 1 FROM balcao.wa_envio WHERE tipo = 'catalogo' AND estado = 'pendente'`)).toHaveLength(0);
    expect((await rpcI('robo_catalogo', { numero_hmac: saiu, ligar: true, texto_versao: 'wa-2026-12-06' })).status).toBe(404);
    // canal desligado: o dia fica em aberto (ligar às 20 h ainda envia); depois das 22 h, não envia mais naquele dia
    expect((await rpcI('robo_catalogo', { numero_hmac: quer, ligar: true, texto_versao: 'wa-2026-12-06' })).status).toBe(200);
    await adm.query(`UPDATE balcao.canal SET ligado = false, estado = 'desligado' WHERE nome = 'whatsapp'`);
    expect(await em('2030-01-11 19:30')).toEqual({ situacao: 'sem_canal' });
    await adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'ok' WHERE nome = 'whatsapp'`);
    expect(await em('2030-01-11 20:00')).toMatchObject({ situacao: 'gerado', envios: 1 });
    expect(await em('2030-01-12 22:10')).toEqual({ situacao: 'tarde' });
    expect(await q(`SELECT 1 FROM balcao.catalogo_dia WHERE dia = '2030-01-12'`)).toHaveLength(0);
  });
});

describe('página do Facebook (A86–A91)', () => {
  const EXEC = 'bff-teste';
  const VFB = 'fb-2026-12-06';
  const reservar = async (): Promise<Array<Record<string, any>>> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await rpcI('fb_reservar', { executor: EXEC });
    expect(r.status, JSON.stringify(r.corpo)).toBe(200);
    return r.corpo.jobs;
  };
  const resultado = (anuncio_id: string, resultado: string, extra: Record<string, unknown> = {}): Promise<Resp> => rpcI('fb_resultado', { anuncio_id, executor: EXEC, resultado, ...extra });
  async function ligarCanal(): Promise<void> {
    await adm.query(`UPDATE balcao.canal SET ligado = true, estado = 'ok', erro_codigo = NULL, falhas = 0, aberto_ate = NULL, alterada_em = now() - interval '1 hour' WHERE nome = 'facebook'`);
    await adm.query(`UPDATE balcao.fb_post SET estado = 'cancelado', reservado_ate = NULL, executor = NULL WHERE estado IN ('publicar','incerto','retirar')`);
    await adm.query(`UPDATE balcao.fb_post SET publicado_em = now() - interval '2 hours' WHERE publicado_em IS NOT NULL`);
    await adm.query(`UPDATE balcao.anuncio SET aprovado_em = now() - interval '3 days' WHERE estado = 'ativo'`);   // só os anúncios do próprio teste
  }

  it('nasce desligado, aguardando credencial, e nada é publicado (A86)', async () => {
    const k = (await q(`SELECT ligado, erro_codigo FROM balcao.canal WHERE nome = 'facebook'`))[0]!;
    expect(k).toEqual({ ligado: false, erro_codigo: 'AGUARDANDO_CREDENCIAL' });
    const c = await mkConta();
    await rpcS('facebook_consentir', c.hash, { consentir: true, versao: VFB });
    const a = await anuncio(c); await ativar(a.id);
    expect(await reservar()).toEqual([]);
  });

  it('só anúncio ativo de quem consentiu; publica, retira ao vender e trata post inexistente (A87, A89)', async () => {
    await ligarCanal();
    const sim = await mkConta(); const nao = await mkConta();
    const s = await rpcS('facebook_consentir', sim.hash, { consentir: true, versao: VFB });
    expect(s.corpo).toMatchObject({ consentido: true, canal_ligado: true });
    const a = await anuncio(sim); await ativar(a.id);
    const b = await anuncio(nao); await ativar(b.id);
    await anuncio(sim); // rascunho: nunca
    let jobs = await reservar();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ anuncio_id: a.id, acao: 'publicar', anuncio: { codigo: `#NUM-${a.numero}`, uf: 'SP' } });
    expect(JSON.stringify(jobs)).not.toMatch(/email|telefone/i);
    expect(await reservar()).toEqual([]); // reservado: não sai de novo
    expect((await resultado(a.id, 'ok', { post_id: '111_222' })).corpo).toEqual({ estado: 'publicado' });
    await vender(a.id);
    jobs = await reservar();
    expect(jobs).toEqual([expect.objectContaining({ anuncio_id: a.id, acao: 'retirar', post_id: '111_222', anuncio: null })]);
    expect((await resultado(a.id, 'nao_existe')).corpo).toEqual({ estado: 'retirado' });
    expect(await reservar()).toEqual([]);
  });

  it('tirar o consentimento retira o que estava publicado; falha ao retirar repete (A89)', async () => {
    await ligarCanal();
    const c = await mkConta();
    await rpcS('facebook_consentir', c.hash, { consentir: true, versao: VFB });
    const a = await anuncio(c); await ativar(a.id);
    expect((await reservar())[0]).toMatchObject({ acao: 'publicar' });
    await resultado(a.id, 'ok', { post_id: '333_444' });
    const r = await rpcS('facebook_consentir', c.hash, { consentir: false });
    expect(r.corpo).toMatchObject({ consentido: false });
    expect((await reservar())[0]).toMatchObject({ anuncio_id: a.id, acao: 'retirar' });
    await resultado(a.id, 'falha', { codigo: 'REDE' });
    expect(await reservar()).toEqual([]);                    // espera 1 min
    await adm.query(`UPDATE balcao.fb_post SET disponivel_em = now() WHERE anuncio_id = $1`, [a.id]);
    expect((await reservar())[0]).toMatchObject({ acao: 'retirar' });
    expect((await resultado(a.id, 'ok')).corpo).toEqual({ estado: 'retirado' });
    expect(await q(`SELECT 1 FROM balcao.supressao WHERE referencia = $1 AND efeito = 'revogou:facebook'`, [c.id])).toHaveLength(1);
    // registro de consentimento com a versão (restauração e exportação usam este registro)
    expect(await q(`SELECT versao, acao FROM balcao.consentimento WHERE conta_id = $1 AND tipo = 'facebook' ORDER BY id`, [c.id]))
      .toEqual([{ versao: VFB, acao: 'aceitou' }, { versao: VFB, acao: 'revogou' }]);
    expect((await q(`SELECT facebook_consentido_em FROM balcao.conta WHERE id = $1`, [c.id]))[0]!.facebook_consentido_em).toBeNull();
    const exp = (await q(`SELECT interno.exportacao_montar($1) AS e`, [c.id]))[0]!.e;
    expect(exp.consentimentos.filter((k: { tipo: string }) => k.tipo === 'facebook')).toHaveLength(2);
    expect(exp.facebook.posts).toEqual([expect.objectContaining({ anuncio_codigo: `#NUM-${a.numero}`, estado: 'retirado' })]);
    expect(exp).toMatchObject({ alertas: [], whatsapp: null });
    // autorizar sem a versão do texto é recusado
    expect((await rpcS('facebook_consentir', c.hash, { consentir: true })).status).toBe(400);
    expect((await rpcS('facebook_consentir', c.hash, { consentir: true, versao: 'x' })).status).toBe(400);
    // conta banida não autoriza (retirar continua valendo)
    await adm.query(`UPDATE balcao.conta SET estado = 'banida' WHERE id = $1`, [c.id]);
    const ban = await rpcS('facebook_consentir', c.hash, { consentir: true, versao: VFB });
    expect([401, 403]).toContain(ban.status);
    expect(await q(`SELECT 1 FROM balcao.consentimento WHERE conta_id = $1 AND tipo = 'facebook'`, [c.id])).toHaveLength(2);
  });

  it('canal recém-ligado pede a checagem da página; checagem boa deixa o canal ok (sem "SEM_CHECAGEM" no painel)', async () => {
    await ligarCanal();
    await adm.query(`UPDATE balcao.canal SET estado = 'degradado', erro_codigo = 'SEM_CHECAGEM', aberto_ate = now() WHERE nome = 'facebook'`);
    let r = await rpcI('fb_reservar', { executor: EXEC });
    expect(r.corpo.checar).toBe(true);
    expect((await rpcI('canal_checagem', { nome: 'facebook', ok: true })).corpo).toMatchObject({ estado: 'ok' });
    r = await rpcI('fb_reservar', { executor: EXEC });
    expect(r.corpo.checar).toBe(false);
    expect((await q(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'facebook'`))[0]).toEqual({ estado: 'ok', erro_codigo: null });
    // checagem ruim: pausa de 15 min e nada de nova checagem enquanto pausado
    await rpcI('canal_checagem', { nome: 'facebook', ok: false, codigo: 'PAGINA_ERRADA' });
    r = await rpcI('fb_reservar', { executor: EXEC });
    expect(r.corpo.checar).toBe(false);
    await adm.query(`UPDATE balcao.canal SET aberto_ate = now() - interval '1 second' WHERE nome = 'facebook'`);
    expect((await rpcI('fb_reservar', { executor: EXEC })).corpo.checar).toBe(true);
  });

  it('token vencido degrada o canal 15 min sem parar as retiradas; incerto confere antes de repetir; 48 h descarta (A91)', async () => {
    await ligarCanal();
    const c = await mkConta();
    await rpcS('facebook_consentir', c.hash, { consentir: true, versao: VFB });
    const a = await anuncio(c); await ativar(a.id);
    const b = await anuncio(c); await ativar(b.id);
    const [j1] = await reservar();
    await resultado(j1!.anuncio_id, 'falha', { codigo: 'TOKEN_EXPIRADO', degradar: true });
    expect((await q(`SELECT estado, erro_codigo FROM balcao.canal WHERE nome = 'facebook'`))[0]).toEqual({ estado: 'degradado', erro_codigo: 'TOKEN_EXPIRADO' });
    await adm.query(`UPDATE balcao.fb_post SET disponivel_em = now() WHERE estado = 'publicar'`);
    expect(await reservar()).toEqual([]);                    // pausado: nada publica
    // uma retirada pendente sai mesmo com o canal pausado
    await adm.query(`INSERT INTO balcao.fb_post (anuncio_id, numero, estado, post_id) VALUES ($1, 1, 'retirar', '9_9')`, [crypto.randomUUID()]);
    expect((await reservar()).map((j) => j.acao)).toEqual(['retirar']);
    // passou a pausa: volta a publicar; resultado incerto vira "conferir" (procura antes de repetir)
    await adm.query(`UPDATE balcao.canal SET aberto_ate = now() - interval '1 second' WHERE nome = 'facebook'`);
    const [j2] = await reservar();
    expect(j2).toMatchObject({ acao: 'publicar' });
    await resultado(j2!.anuncio_id, 'incerto');
    await adm.query(`UPDATE balcao.fb_post SET disponivel_em = now() WHERE anuncio_id = $1`, [j2!.anuncio_id]);
    const [j3] = await reservar();
    expect(j3).toMatchObject({ anuncio_id: j2!.anuncio_id, acao: 'conferir' });
    // 1ª busca sem resultado: o feed pode atrasar; procura de novo em 5 min antes de publicar outra vez
    expect((await resultado(j3!.anuncio_id, 'nao_achado')).corpo).toEqual({ estado: 'incerto' });
    expect(await reservar()).toEqual([]);
    await adm.query(`UPDATE balcao.fb_post SET disponivel_em = now() WHERE anuncio_id = $1`, [j2!.anuncio_id]);
    const [j4] = await reservar();
    expect(j4).toMatchObject({ anuncio_id: j2!.anuncio_id, acao: 'conferir' });
    expect((await resultado(j4!.anuncio_id, 'achado', { post_id: '5_6' })).corpo).toEqual({ estado: 'publicado' });
    // o outro ficou na fila mais de 48 h: descartado com aviso
    const outro = j2!.anuncio_id === a.id ? b.id : a.id;
    await adm.query(`UPDATE balcao.fb_post SET criado_em = now() - interval '49 hours', disponivel_em = now(), reservado_ate = NULL, executor = NULL WHERE anuncio_id = $1`, [outro]);
    await reservar();
    expect((await q(`SELECT estado, erro_codigo FROM balcao.fb_post WHERE anuncio_id = $1`, [outro]))[0]).toMatchObject({ estado: 'descartado' });
  });

  it('ligar o canal não despeja o acervo; painel e verificação (A90) só para admin', async () => {
    await ligarCanal();
    const c = await mkConta();
    await rpcS('facebook_consentir', c.hash, { consentir: true, versao: VFB });
    const a = await anuncio(c); await ativar(a.id);
    await adm.query(`UPDATE balcao.canal SET alterada_em = now() + interval '1 minute' WHERE nome = 'facebook'`);
    expect(await reservar()).toEqual([]);
    expect((await rpcS('facebook_admin', c.hash, {})).status).toBe(403);
    const ad = await mkAdmin();
    const p = await rpcS('facebook_admin', ad.hash, {});
    expect(p.status, JSON.stringify(p.corpo)).toBe(200);
    expect(p.corpo).toMatchObject({ ligado: true, fila: expect.objectContaining({ publicados: expect.any(Number) }) });
    const v = await rpcS('facebook_verificado', ad.hash, { ok: false, codigo: 'PAGINA_ERRADA' });
    expect(v.corpo.verificacao).toEqual({ ok: false, codigo: 'PAGINA_ERRADA' });
    expect(v.corpo.estado).toBe('degradado');
    expect((await rpcS('facebook_verificado', ad.hash, { ok: true })).corpo).toMatchObject({ estado: 'ok', erro_codigo: null });
    expect(await q(`SELECT 1 FROM balcao.auditoria WHERE acao = 'facebook.verificado'`)).toHaveLength(2);
  });
});
