import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, conectarAdmin, conectarMigrador, descartarBancos, novoBanco } from './suporte.ts';

/**
 * 0430: anunciar pelo WhatsApp. Sessão curta do robô (só para número vinculado a conta ativa), aceita SÓ pelas funções de foto e
 * anúncio (e IA do anúncio); qualquer outra função a trata como sessão inválida (401). Banco real.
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
async function mkConta(estado = 'ativa'): Promise<{ id: string; hash: string }> {
  const id = crypto.randomUUID();
  await adm.query(`INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado) VALUES ($1, $2, 'Pessoa Ficticia', 'SP', $3)`, [id, sha(`e-${uniq()}`), estado]);
  const hash = sha(`tok-${uniq()}`);
  await adm.query(`INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, expira_em, reautenticada_em) VALUES ($1, $2, $2, 'normal', now() + interval '1 day', now())`, [hash, id]);
  return { id, hash };
}
/** Número que já escreveu ao robô; com conta = vinculado (como depois do VINCULAR). */
async function numero(conta?: string): Promise<string> {
  const num = sha(`n-${uniq()}`);
  await adm.query(`INSERT INTO balcao.wa_contato (numero_hmac, numero_cifra, numero_nonce, chave_versao, conta_id, vinculado_em) VALUES ($1, $2, $3, 'v1', $4, $5)`,
    [num, crypto.randomBytes(20).toString('base64'), crypto.randomBytes(12).toString('base64'), conta ?? null, conta ? new Date() : null]);
  return num;
}
async function abrir(num: string): Promise<{ r: Resp; hash: string }> {
  const hash = sha(`robo-${uniq()}`);
  return { r: await rpcI('robo_sessao_abrir', { numero_hmac: num, token_hash: hash }), hash };
}
async function foto(hash: string): Promise<string> {
  const r = await rpcS('foto_reservar', hash);
  expect(r.status, JSON.stringify(r.corpo)).toBe(201);
  const c = await rpcS('foto_concluir', hash, { foto_id: r.corpo.foto_id, bytes: 235000, largura: 1600, altura: 1200, sha256: sha(uniq()), assinatura: crypto.randomBytes(37 * 64).toString('hex') });
  expect(c.status, JSON.stringify(c.corpo)).toBe(201);
  return r.corpo.foto_id as string;
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toContain('0430');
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

describe('0430: estrutura', () => {
  it('tabela com RLS forçada, sem acesso da API; RPCs só para service_role; prazo de 15 min no próprio CHECK', async () => {
    const x = (await q(`SELECT c.relrowsecurity AS r, c.relforcerowsecurity AS f, has_table_privilege('service_role', c.oid, 'SELECT') AS sr FROM pg_class c WHERE c.oid = 'balcao.wa_robo_sessao'::regclass`))[0];
    expect(x).toEqual({ r: true, f: true, sr: false });
    for (const fn of ['robo_sessao_abrir(jsonb,jsonb)', 'robo_sessao_fechar(jsonb,jsonb)', 'robo_conversa(jsonb,jsonb)']) {
      const p = (await q(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS s, has_function_privilege('anon', $1, 'EXECUTE') AS a, has_function_privilege('authenticated', $1, 'EXECUTE') AS u`, [`api.${fn}`]))[0];
      expect(p, fn).toEqual({ s: true, a: false, u: false });
    }
    expect((await q(`SELECT has_function_privilege('service_role', 'interno.robo_sessao_resolver(text,text,jsonb)', 'EXECUTE') AS s`))[0]!.s).toBe(false);
    const c = await mkConta(); const num = await numero(c.id);
    await expect(adm.query(`INSERT INTO balcao.wa_robo_sessao (token_hash, numero_hmac, conta_id, criada_em, expira_em) VALUES ($1, $2, $3, now(), now() + interval '1 hour')`, [sha(uniq()), num, c.id])).rejects.toThrow();
  });
});

describe('0430: abrir e fechar', () => {
  it('só número vinculado a conta ativa; entrada validada; token repetido = 409; no máximo 5 abertas por número', async () => {
    expect((await rpcI('robo_sessao_abrir', { numero_hmac: 'x', token_hash: sha('a') })).status).toBe(400);
    expect((await rpcI('robo_sessao_abrir', { numero_hmac: sha('a'), token_hash: sha('b'), extra: 1 })).status).toBe(400);
    expect((await abrir(sha(`nunca-${uniq()}`))).r).toMatchObject({ status: 403, corpo: { codigo: 'NAO_VINCULADO' } });
    expect((await abrir(await numero())).r).toMatchObject({ status: 403, corpo: { codigo: 'NAO_VINCULADO' } });
    const susp = await mkConta('suspensa');
    expect((await abrir(await numero(susp.id))).r).toMatchObject({ status: 403, corpo: { codigo: 'CONTA_INATIVA' } });
    const c = await mkConta(); const num = await numero(c.id);
    const s = await abrir(num);
    expect(s.r.status, JSON.stringify(s.r.corpo)).toBe(201);
    expect((await rpcI('robo_sessao_abrir', { numero_hmac: num, token_hash: s.hash })).status).toBe(409);
    for (let i = 0; i < 4; i++) expect((await abrir(num)).r.status).toBe(201);
    expect((await abrir(num)).r.status).toBe(429);
    // SAIR do número: a sessão nova é recusada
    await adm.query(`UPDATE balcao.wa_contato SET sair_em = now() WHERE numero_hmac = $1`, [num]);
    expect((await abrir(num)).r.status).toBe(403);
    expect((await rpcI('robo_sessao_fechar', { token_hash: s.hash })).corpo.fechada).toBe(true);
    expect((await rpcI('robo_sessao_fechar', { token_hash: s.hash })).corpo.fechada).toBe(false);
    expect((await rpcI('robo_sessao_fechar', { token_hash: s.hash, anuncio_id: 'x' })).status).toBe(400);
  });

  it('robo_conversa devolve só o estado da conversa (inicio sem sessão ou vencida)', async () => {
    const num = await numero();
    expect((await rpcI('robo_conversa', { numero_hmac: num })).corpo).toEqual({ estado: 'inicio' });
    await adm.query(`INSERT INTO balcao.wa_sessao (numero_hmac, estado, contexto, expira_em) VALUES ($1, 'anunciar_fotos', '{"f":[]}', now() + interval '1 hour')`, [num]);
    expect((await rpcI('robo_conversa', { numero_hmac: num })).corpo).toEqual({ estado: 'anunciar_fotos' });
    await adm.query(`UPDATE balcao.wa_sessao SET expira_em = now() - interval '1 second' WHERE numero_hmac = $1`, [num]);
    expect((await rpcI('robo_conversa', { numero_hmac: num })).corpo).toEqual({ estado: 'inicio' });
    expect((await rpcI('robo_conversa', { numero_hmac: num, contexto: true })).status).toBe(400);
  });
});

describe('0450: publicação pelo WhatsApp que falha não deixa rascunho', () => {
  it('a sessão do robô descarta o próprio rascunho, uma vez só, e nunca o de outra conta', async () => {
    const c = await mkConta(); const num = await numero(c.id);
    const s = await abrir(num);
    const cr = await rpcS('anuncio_criar', s.hash, { tipo: 'moeda', categoria: 'peca_avulsa' });
    expect(cr.status, JSON.stringify(cr.corpo)).toBe(201);
    const ds = await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'descartar', versao: cr.corpo.versao });
    expect(ds.status, JSON.stringify(ds.corpo)).toBe(200);
    // rascunho nunca enviado some (ou fica removido): não aparece em lugar nenhum
    expect((await q(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id]))[0]?.estado ?? 'apagado').toMatch(/^(apagado|removido)$/);
    expect((await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'descartar', versao: ds.corpo.versao })).status).not.toBe(200);
    // anúncio de outra conta: a sessão do robô não descarta
    const outra = await mkConta();
    const alheio = await rpcS('anuncio_criar', outra.hash, { tipo: 'moeda', categoria: 'peca_avulsa' });
    const da = await rpcS('anuncio_acao', s.hash, { id: alheio.corpo.id, acao: 'descartar', versao: alheio.corpo.versao });
    expect([403, 404]).toContain(da.status);
    expect((await q(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [alheio.corpo.id]))[0]!.estado).toBe('rascunho');
  });

  it('anúncio enviado (ativo) não pode ser descartado pela sessão do robô', async () => {
    const c = await mkConta(); const num = await numero(c.id);
    const s = await abrir(num);
    const f1 = await foto(s.hash); const f2 = await foto(s.hash);
    const cr = await rpcS('anuncio_criar', s.hash, { tipo: 'moeda', categoria: 'peca_avulsa' });
    const ed = await rpcS('anuncio_editar', s.hash, {
      id: cr.corpo.id, versao: cr.corpo.versao, titulo: '960 Reis 1868 Imperio', descricao: 'Anúncio feito pelo WhatsApp. O estado é o das fotos.', preco_centavos: 3590,
      quantidade: 1, replica: false, campos_dominio: {}, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'Foto 1' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'Foto 2' }]
    });
    expect(ed.status, JSON.stringify(ed.corpo)).toBe(200);
    const en = await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'enviar', versao: ed.corpo.versao });
    expect([en.status, en.corpo.estado], JSON.stringify(en.corpo)).toEqual([200, 'ativo']);
    expect((await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'descartar', versao: en.corpo.versao })).status).toBe(409);
    expect((await q(`SELECT estado FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id]))[0]!.estado).toBe('ativo');
  });
});

describe('0430: a sessão do robô só vale para fotos e anúncio', () => {
  it('fotos, rascunho, edição e envio pela sessão do robô: anúncio ativo (0420), da conta certa, com origem robo ao fechar', async () => {
    const c = await mkConta(); const num = await numero(c.id);
    const s = await abrir(num);
    const f1 = await foto(s.hash); const f2 = await foto(s.hash);
    const cr = await rpcS('anuncio_criar', s.hash, { tipo: 'moeda', categoria: 'peca_avulsa' });
    expect(cr.status, JSON.stringify(cr.corpo)).toBe(201);
    const ed = await rpcS('anuncio_editar', s.hash, {
      id: cr.corpo.id, versao: cr.corpo.versao, titulo: '960 Reis 1868 Imperio', descricao: 'Anúncio feito pelo WhatsApp. O estado é o das fotos.', preco_centavos: 3590,
      quantidade: 1, replica: false, campos_dominio: { pais: 'Brasil', denominacao: '960 Réis' }, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'Foto 1' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'Foto 2' }]
    });
    expect(ed.status, JSON.stringify(ed.corpo)).toBe(200);
    expect((await rpcS('anuncio_dono', s.hash, { id: cr.corpo.id })).status).toBe(200);
    // ações fora do envio (e do descarte do rascunho, 0450) não valem com a sessão do robô
    expect((await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'remover', versao: ed.corpo.versao })).status).toBe(401);
    const en = await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'enviar', versao: ed.corpo.versao });
    expect([en.status, en.corpo.estado], JSON.stringify(en.corpo)).toEqual([200, 'ativo']);
    expect((await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'pausar', motivo: 'teste', versao: en.corpo.versao })).status).toBe(401);
    expect((await rpcS('anuncio_acao', s.hash, { id: cr.corpo.id, acao: 'vender', versao: en.corpo.versao })).status).toBe(401);
    const a = (await q(`SELECT dono_id, estado, origem FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id]))[0];
    expect(a).toEqual({ dono_id: c.id, estado: 'ativo', origem: 'web' });
    expect(Number((await q(`SELECT count(*) AS n FROM balcao.foto WHERE anuncio_id = $1 AND estado = 'vinculada'`, [cr.corpo.id]))[0]!.n)).toBe(2);
    // anúncio de outra conta não ganha origem robo
    const outra = await mkConta();
    const alheio = await rpcS('anuncio_criar', outra.hash, { tipo: 'moeda', categoria: 'peca_avulsa' });
    const s2 = await abrir(num);
    expect((await rpcI('robo_sessao_fechar', { token_hash: s2.hash, anuncio_id: alheio.corpo.id })).corpo.fechada).toBe(true);
    expect((await q(`SELECT origem FROM balcao.anuncio WHERE id = $1`, [alheio.corpo.id]))[0]!.origem).toBe('web');
    expect((await rpcI('robo_sessao_fechar', { token_hash: s.hash, anuncio_id: cr.corpo.id })).corpo.fechada).toBe(true);
    expect((await q(`SELECT origem FROM balcao.anuncio WHERE id = $1`, [cr.corpo.id]))[0]!.origem).toBe('robo');
    // fechada: nada mais vale
    expect((await rpcS('foto_reservar', s.hash)).status).toBe(401);
  });

  it('login, conta, alertas, WhatsApp, negociação, privacidade e listas recusam a sessão do robô (401)', async () => {
    const c = await mkConta(); const num = await numero(c.id);
    const { hash } = await abrir(num);
    const casos: Array<[string, unknown]> = [
      ['resolver_sessao', {}], ['conta_ler', {}], ['anuncios_dono', {}], ['whatsapp_codigo', {}], ['whatsapp_situacao', {}], ['alertas_listar', {}],
      ['alerta_criar', { filtros: { q: 'x' }, canais: ['site'] }], ['exportacao_criar', {}], ['favorito_definir', { anuncio_id: crypto.randomUUID(), favorito: true }],
      ['whatsapp_desvincular', {}], ['consentimentos_listar', {}]
    ];
    for (const [fn, dados] of casos) expect([fn, (await rpcS(fn, hash, dados)).status]).toEqual([fn, 401]);
    // ia_reservar: busca recusa (401); anúncio entra na porta e esbarra no consentimento (sem aviso aceito)
    const f = await foto(hash);
    expect((await rpcS('ia_reservar', hash, { tipo: 'busca', foto_id: f, consentimento_versao: 'ia-2026-12-05' })).status).toBe(401);
    expect((await rpcS('ia_reservar', hash, { tipo: 'anuncio', foto_id: f, consentimento_versao: 'ia-2026-12-05' })).corpo.codigo).toBe('CONSENTIMENTO_NECESSARIO');
    // a sessão do robô nunca aparece entre as sessões de login
    expect(Number((await q(`SELECT count(*) AS n FROM balcao.sessao WHERE token_hash = $1`, [hash]))[0]!.n)).toBe(0);
  });

  it('vencida, número desvinculado ou conta suspensa: a mesma sessão deixa de valer na hora', async () => {
    const c = await mkConta(); const num = await numero(c.id);
    const a = await abrir(num);
    expect((await rpcS('foto_reservar', a.hash)).status).toBe(201);
    await adm.query(`UPDATE balcao.wa_robo_sessao SET criada_em = criada_em - interval '20 minutes', expira_em = expira_em - interval '20 minutes' WHERE token_hash = $1`, [a.hash]);
    expect((await rpcS('foto_reservar', a.hash)).status).toBe(401);
    const b = await abrir(num);
    await rpcS('whatsapp_desvincular', c.hash);
    expect((await rpcS('foto_reservar', b.hash)).status).toBe(401);
    const c2 = await mkConta(); const num2 = await numero(c2.id);
    const d = await abrir(num2);
    await adm.query(`UPDATE balcao.conta SET estado = 'suspensa' WHERE id = $1`, [c2.id]);
    expect((await rpcS('foto_reservar', d.hash)).status).toBe(401);
  });

  it('limites da conta valem igual ao site (fotos por dia)', async () => {
    const c = await mkConta(); const num = await numero(c.id);
    const { hash } = await abrir(num);
    const lim = Number((await q(`SELECT valor FROM balcao.config WHERE chave = 'foto_limite_dia'`))[0]!.valor);
    await adm.query(`INSERT INTO balcao.foto (dono_id, estado, bytes, largura, altura, sha256) SELECT $1, 'privada', 10, 10, 10, md5(g::text) || md5(g::text) FROM generate_series(1, $2) g`, [c.id, lim]);
    expect((await rpcS('foto_reservar', hash)).status).toBe(429);
  });
});
