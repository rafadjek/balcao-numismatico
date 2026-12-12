import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/** L2B1c, parte do banco (0112): consentimentos, telefone cifrado, conta, troca de e-mail, limite do confirmar, canal degradado, textos. */
interface Corpo { codigo?: string; retry_after?: number; tentar_em?: string; [k: string]: unknown }
interface Resp { status: number; corpo: Corpo }
interface Conta { id: string; hash: string; email: string; emailHmac: string }

const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const ctxDe = (ip: string): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: ip });
const ipK = (): string => sha(`ip-${uniq()}`);
const CHAVE = crypto.randomBytes(32);

let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
const c0 = (): pg.Client => bff[0] as pg.Client;

async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown, ctx: unknown = ctxDe(sha('ip-padrao'))): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT ${fn.includes('.') ? fn : `api.${fn}`}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctx), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const R = (fn: string, sessao: string | null, dados: unknown = {}, ctx: unknown = ctxDe(sha('ip-padrao'))): Promise<Resp> => rpc(c0(), fn, sessao, dados, ctx);
const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;
const n = async (sql: string, p: unknown[] = []): Promise<number> => Number((await q<{ n: string }>(sql, p))[0]?.n);
const config = (chave: string, valor: number): Promise<unknown> => adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, valor]);

function cifrar(claro: string, conta: string, tipo: 'email' | 'telefone', versao = 1): { cifrado: string; nonce: string } {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', CHAVE, nonce);
  c.setAAD(Buffer.from(`${conta}|${tipo}|${versao}`));
  const ct = Buffer.concat([c.update(claro, 'utf8'), c.final(), c.getAuthTag()]);
  return { cifrado: ct.toString('base64'), nonce: nonce.toString('base64') };
}
function decifrar(e: { cifrado: string; nonce: string; versao: number }, conta: string, tipo: 'email' | 'telefone'): string {
  const ct = Buffer.from(e.cifrado, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', CHAVE, Buffer.from(e.nonce, 'base64'));
  d.setAAD(Buffer.from(`${conta}|${tipo}|${e.versao}`));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8');
}
const fone = (): string => `+55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
function dadosContato(conta: string, telefone = fone(), cons = '2026-12-05'): Record<string, unknown> {
  const c = cifrar(telefone, conta, 'telefone');
  return { tipo: 'telefone', cifra: c.cifrado, nonce: c.nonce, chave_versao: 1, hmac: sha(`tel-${telefone}`), hmac_versao: 1, consentimento_versao: cons };
}
function dadosEmail(conta: string, email: string, cons = '2026-12-05'): Record<string, unknown> {
  const c = cifrar(email, conta, 'email');
  return { tipo: 'email', cifra: c.cifrado, nonce: c.nonce, chave_versao: 1, hmac: sha(`email-${email}`), hmac_versao: 1, consentimento_versao: cons };
}

async function contaCompleta(estado = 'ativa', versoes?: { termos: string; privacidade: string }): Promise<Conta> {
  const email = `pessoa-${uniq()}@exemplo.invalid`;
  const emailHmac = sha(email);
  const r = await R('iniciar_cadastro', null, { email_hmac: emailHmac, nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
  expect(r.status).toBe(200);
  const id = crypto.randomUUID();
  expect((await R('vincular_auth_cadastro', null, { cadastro_id: r.corpo.cadastro_id, auth_user_id: id })).status).toBe(200);
  const hc = sha(`tokc-${uniq()}`);
  expect((await R('abrir_sessao_restrita', null, { token_hash: hc, auth_user_id: id })).status).toBe(201);
  const ic = await R('iniciar_conclusao', hc, { nome: 'Pessoa Ficticia', uf: 'SP', aceite: true, maioridade: true, ...(versoes ? { versao_termos: versoes.termos, versao_privacidade: versoes.privacidade } : {}) });
  expect(ic.status).toBe(200);
  const e = cifrar(email, id, 'email');
  expect((await R('gravar_email_cifrado', hc, { email_cifrado: e.cifrado, nonce: e.nonce, chave_versao: 1 })).status).toBe(200);
  expect((await R('concluir_cadastro', hc, { operacao_id: ic.corpo.operacao_id })).status).toBe(201);
  if (estado !== 'ativa') await adm.query(`UPDATE balcao.conta SET estado = $2 WHERE id = $1`, [id, estado]);
  const hash = sha(`tok-${uniq()}`);
  expect((await R('abrir_sessao', null, { token_hash: hash, auth_user_id: id })).status).toBe(201);
  return { id, hash, email, emailHmac };
}
const reautenticar = (c: Conta): Promise<unknown> => adm.query(`UPDATE balcao.sessao SET reautenticada_em = clock_timestamp() WHERE token_hash = $1`, [c.hash]);

async function variante(fn: string, nome: string, trocas: Array<[string | RegExp, string]>): Promise<string> {
  const def = (await q<{ d: string }>(`SELECT pg_get_functiondef('api.${fn}(text, jsonb, jsonb)'::regprocedure) AS d`))[0]?.d ?? '';
  let novo = def.replace(`FUNCTION api.${fn}(`, `FUNCTION teste_neg.${nome}(`);
  for (const [de, para] of trocas) {
    const antes = novo;
    novo = novo.replace(de, para);
    expect(novo, `a troca ${String(de)} não encontrou o alvo`).not.toBe(antes);
  }
  await adm.query('CREATE SCHEMA IF NOT EXISTS teste_neg');
  await adm.query(novo);
  await adm.query('GRANT USAGE ON SCHEMA teste_neg TO service_role');
  await adm.query(`GRANT EXECUTE ON FUNCTION teste_neg.${nome}(text, jsonb, jsonb) TO service_role`);
  return `teste_neg.${nome}`;
}

beforeAll(async () => {
  const banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  expect((await executar(m)).aplicadas.map((x) => x.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
  const l = await abrirLogins(adm, banco, 'service_role', 24);
  bff = l.clientes;
  fecharBff = l.fechar;
});
afterAll(async () => {
  await fecharBff();
  await m?.end().catch(() => {});
  await adm?.end().catch(() => {});
  await descartarBancos();
});
beforeEach(async () => {
  await adm.query('DELETE FROM balcao.email_evento');
  await adm.query(`DELETE FROM balcao.limite_evento WHERE acao = 'confirmar_ip'`);
  await adm.query(`DELETE FROM balcao.canal`);
  for (const [k, v] of Object.entries({ email_teto_dia: 1000, email_canal_degradado: 0, confirmar_janela_s: 900, confirmar_limite_ip: 10, canal_email_aberto_s: 300 })) await config(k, v);
});

describe('0112: estrutura e acesso', () => {
  it('sem violações; contato com dono balcao_contato; nenhum papel da API lê telefone, consentimento só acrescenta', async () => {
    expect(await violacoes(adm)).toEqual([]);
    const t = (await q<{ dono: string; rls: boolean; forcada: boolean; acl: string }>(
      `SELECT pg_get_userbyid(c.relowner) AS dono, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada, c.relacl::text AS acl FROM pg_class c WHERE c.oid = 'balcao.contato'::regclass`))[0];
    expect([t?.dono, t?.rls, t?.forcada]).toEqual(['balcao_contato', true, true]);
    expect(t?.acl).not.toMatch(/service_role|anon|authenticated|balcao_app|balcao_leitura|balcao_auditor|(^|[{,])=/);
    for (const papel of ['balcao_app', 'balcao_leitura', 'balcao_auditor', 'anon', 'authenticated']) {
      for (const col of ['cifra', 'nonce', 'telefone_hmac', 'conta_id']) {
        expect(await comoPapel(adm, papel, `SELECT ${col} FROM balcao.contato`), `${papel} ${col}`).toEqual({ ok: false, code: '42501' });
      }
    }
    await expect(c0().query('SELECT * FROM balcao.contato')).rejects.toMatchObject({ code: '42501' }); // service_role, conexão real
    for (const f of ['contato_ler(gen_random_uuid())', 'contato_apagar(gen_random_uuid())', 'contato_habilitar(gen_random_uuid(), true)']) {
      await expect(c0().query(`SELECT interno.${f}`)).rejects.toMatchObject({ code: '42501' });
    }
    expect((await comoPapel(adm, 'balcao_contato', 'SELECT * FROM balcao.contato')).ok).toBe(true);
    expect(await comoPapel(adm, 'balcao_backup', 'DELETE FROM balcao.contato')).toEqual({ ok: false, code: '42501' });
    const fs = await q<{ nome: string; dono: string; app: boolean; sr: boolean }>(
      `SELECT p.proname AS nome, pg_get_userbyid(p.proowner) AS dono, has_function_privilege('balcao_app', p.oid, 'EXECUTE') AS app, has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr
         FROM pg_proc p WHERE p.pronamespace = 'interno'::regnamespace AND p.proname LIKE 'contato\\_%' ORDER BY 1`);
    expect(fs.map((x) => x.nome)).toEqual(['contato_apagar', 'contato_gravar', 'contato_habilitar', 'contato_ler']);
    for (const x of fs) expect([x.dono, x.app, x.sr]).toEqual(['balcao_contato', true, false]);
    // só acréscimo: a aplicação não altera consentimento nem supressão (apagar: só exclusão de conta e retenção)
    for (const tab of ['consentimento', 'supressao']) {
      expect(await comoPapel(adm, 'balcao_app', `UPDATE balcao.${tab} SET tipo = tipo`), tab).toEqual({ ok: false, code: '42501' });
      // DELETE só existe para a exclusão de conta (0150) e a retenção (0160), via RPC interna; sem DELETE na API (privacidade.test.ts e operacao.test.ts)
      expect(await comoPapel(adm, 'balcao_app', `TRUNCATE balcao.${tab}`), tab).toEqual({ ok: false, code: '42501' });
    }
    // A38: nenhuma função da API toca a coluna de HMAC do telefone (só as do dono balcao_contato)
    const api = await q<{ nome: string }>(`SELECT p.proname AS nome FROM pg_proc p WHERE p.pronamespace = 'api'::regnamespace AND p.prosrc ~* '(telefone_hmac|balcao\\.contato)'`);
    expect(api).toEqual([]);
    const nomes = await q<{ nome: string }>(`SELECT p.proname AS nome FROM pg_proc p WHERE p.pronamespace = 'api'::regnamespace AND (p.proname ~* 'telefone|numero' OR pg_get_function_arguments(p.oid) ~* 'telefone')`);
    expect(nomes).toEqual([]);
  });

  it('config nova com faixas; o limite do confirmar aceita só a ação nova na tabela de eventos', async () => {
    const ruins: Array<[string, string]> = [['confirmar_janela_s', '59'], ['confirmar_limite_ip', '0'], ['confirmar_limite_ip', '1001'], ['troca_email_horas', '0'], ['troca_email_horas', '169'], ['canal_email_aberto_s', '29'], ['canal_email_aberto_s', '"x"']];
    for (const [k, v] of ruins) expect(await comoPapel(adm, 'balcao_app', `UPDATE balcao.config SET valor = '${v}'::jsonb WHERE chave = '${k}'`), `${k}=${v}`).toEqual({ ok: false, code: '23514' });
    expect(await n(`SELECT count(*) AS n FROM balcao.config WHERE chave IN ('confirmar_janela_s','confirmar_limite_ip','troca_email_horas','canal_email_aberto_s')`)).toBe(4);
    expect(await comoPapel(adm, 'balcao_app', `INSERT INTO balcao.limite_evento (grupo, acao, chave_hmac, estado) VALUES (gen_random_uuid(), 'confirmar_ip', '${sha('a')}', 'registrada')`)).toEqual({ ok: true });
    expect(await comoPapel(adm, 'balcao_app', `INSERT INTO balcao.limite_evento (grupo, acao, chave_hmac, estado) VALUES (gen_random_uuid(), 'outra', '${sha('a')}', 'registrada')`)).toEqual({ ok: false, code: '23514' });
  });
});

describe('textos legais', () => {
  it('texto_vigente: termos e privacidade em vigor; versão futura não vale; tipo desconhecido 404; entrada inválida 400', async () => {
    const t = await R('texto_vigente', null, { tipo: 'termos' });
    expect(t).toEqual({ status: 200, corpo: { tipo: 'termos', versao: '2026-12-06', vigente_desde: '2026-12-06', a_validar: true } });
    expect((await R('texto_vigente', null, { tipo: 'privacidade' })).corpo.versao).toBe('2026-12-05');
    await adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('termos', 'v-futura-t', now() + interval '1 day', $1)`, [sha('f')]);
    expect((await R('texto_vigente', null, { tipo: 'termos' })).corpo.versao).toBe('2026-12-06');
    await adm.query(`DELETE FROM balcao.texto_legal WHERE versao = 'v-futura-t'`);
    expect((await R('texto_vigente', null, { tipo: 'regras' })).status).toBe(404);
    expect((await R('texto_vigente', null, { tipo: 5 })).status).toBe(400);
    expect((await R('texto_vigente', null, {})).status).toBe(400);
    expect((await R('texto_vigente', null, '[]')).status).toBe(400);
  });
  it('negativo: sem conferir a vigência a versão futura apareceria', async () => {
    await adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('privacidade', 'v-futura-p', now() + interval '2 days', $1)`, [sha('g')]);
    const fn = await variante('texto_vigente', 'sem_vigencia', [[/AND vigente_desde <= pg_catalog\.clock_timestamp\(\) ORDER BY/g, 'ORDER BY']]);
    const r = (await c0().query<{ r: Resp }>(`SELECT ${fn}(NULL, $1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe(ipK())), JSON.stringify({ tipo: 'privacidade' })])).rows[0]?.r;
    expect(r?.corpo.versao).toBe('v-futura-p');
    await adm.query(`DELETE FROM balcao.texto_legal WHERE versao = 'v-futura-p'`);
  });
});

describe('consentimentos', () => {
  it('a conclusão do cadastro grava os dois aceites com versão e data, em tabela própria, e o histórico os lista', async () => {
    const c = await contaCompleta();
    const linhas = await q<{ tipo: string; versao: string; acao: string; criado_em: Date }>(`SELECT * FROM balcao.consentimento WHERE conta_id = $1 ORDER BY tipo`, [c.id]);
    expect(linhas.map((x) => [x.tipo, x.versao, x.acao])).toEqual([['privacidade', '2026-12-05', 'aceitou'], ['termos', '2026-12-06', 'aceitou']]);
    expect(Math.abs(Date.now() - (linhas[0]?.criado_em.getTime() ?? 0))).toBeLessThan(120_000);
    const l = await R('consentimentos_listar', c.hash);
    expect(l.status).toBe(200);
    const itens = l.corpo.itens as Array<{ tipo: string; versao: string; acao: string; em: string }>;
    expect(itens.map((x) => [x.tipo, x.versao, x.acao]).sort()).toEqual([['privacidade', '2026-12-05', 'aceitou'], ['termos', '2026-12-06', 'aceitou']]);
    expect(itens[0]?.em).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    // repetir a conclusão (já concluído) não duplica
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1`, [c.id])).toBe(2);
    expect((await R('consentimentos_listar', null)).status).toBe(401);
    expect((await R('consentimentos_listar', sha('nao-existe'))).status).toBe(401);
  });

  it('as versões aceitas na conclusão (iniciar_conclusao) são as gravadas; versão desconhecida é recusada', async () => {
    await adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('termos', 'v-conclusao', now() - interval '1 hour', $1), ('privacidade', 'v-conclusao', now() - interval '1 hour', $1) ON CONFLICT DO NOTHING`, [sha('c')]);
    const c = await contaCompleta('ativa', { termos: 'v-conclusao', privacidade: 'v-conclusao' });
    const l = await q<{ tipo: string; versao: string }>(`SELECT tipo, versao FROM balcao.consentimento WHERE conta_id = $1 ORDER BY tipo`, [c.id]);
    expect(l).toEqual([{ tipo: 'privacidade', versao: 'v-conclusao' }, { tipo: 'termos', versao: 'v-conclusao' }]);
    // versão que não existe: 400
    const email = `x-${uniq()}@exemplo.invalid`;
    const r = await R('iniciar_cadastro', null, { email_hmac: sha(email), nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
    const id = crypto.randomUUID();
    await R('vincular_auth_cadastro', null, { cadastro_id: r.corpo.cadastro_id, auth_user_id: id });
    const hc = sha(`tokc-${uniq()}`);
    await R('abrir_sessao_restrita', null, { token_hash: hc, auth_user_id: id });
    const base = { nome: 'Pessoa Ficticia', uf: 'SP', aceite: true, maioridade: true };
    expect((await R('iniciar_conclusao', hc, { ...base, versao_termos: 'nao-existe', versao_privacidade: '2026-12-05' })).status).toBe(400);
    expect((await R('iniciar_conclusao', hc, { ...base, versao_termos: '2026-12-06' })).status).toBe(400); // só uma das duas
    expect((await R('iniciar_conclusao', hc, base)).status).toBe(200); // sem versões: usa as do cadastro (comportamento antigo)
    await adm.query(`DELETE FROM balcao.texto_legal WHERE versao = 'v-conclusao'`); // volta a vigorar 2026-12-05
  });

  it('negativo: um concluir_cadastro que não grava os aceites deixa a tabela vazia (o teste acima pega)', async () => {
    const fn = await variante('concluir_cadastro', 'sem_aceites', [[/PERFORM interno\.consent_gravar\(c\.id, 'termos'[^;]*;\s*PERFORM interno\.consent_gravar\(c\.id, 'privacidade'[^;]*;/, '']]);
    const email = `n-${uniq()}@exemplo.invalid`;
    const r = await R('iniciar_cadastro', null, { email_hmac: sha(email), nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
    const id = crypto.randomUUID();
    await R('vincular_auth_cadastro', null, { cadastro_id: r.corpo.cadastro_id, auth_user_id: id });
    const hc = sha(`tokc-${uniq()}`);
    await R('abrir_sessao_restrita', null, { token_hash: hc, auth_user_id: id });
    const ic = await R('iniciar_conclusao', hc, { nome: 'Pessoa Ficticia', uf: 'SP', aceite: true, maioridade: true });
    const out = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [hc, JSON.stringify(ctxDe(ipK())), JSON.stringify({ operacao_id: ic.corpo.operacao_id })])).rows[0]?.r;
    expect(out?.status).toBe(201);
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1`, [id])).toBe(0);
  });

  it('aceitar e revogar: histórico com versão, ação e data; repetir não duplica; contas isoladas; revogar entra no diário de supressões', async () => {
    const c = await contaCompleta();
    const outra = await contaCompleta();
    const rev = await R('consentimento_registrar', c.hash, { tipo: 'privacidade', versao: '2026-12-05', acao: 'revogou' });
    expect(rev.status).toBe(201);
    expect((rev.corpo.itens as Array<{ tipo: string; acao: string }>)[0]).toMatchObject({ tipo: 'privacidade', acao: 'revogou' });
    expect((rev.corpo.itens as unknown[]).length).toBe(3);
    expect((await R('consentimento_registrar', c.hash, { tipo: 'privacidade', versao: '2026-12-05', acao: 'revogou' })).status).toBe(201);
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1`, [c.id])).toBe(3); // repetir não duplica
    const ac = await R('consentimento_registrar', c.hash, { tipo: 'privacidade', versao: '2026-12-05', acao: 'aceitou' });
    expect((ac.corpo.itens as Array<{ acao: string }>)[0]?.acao).toBe('aceitou');
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1`, [c.id])).toBe(4);
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND tipo = 'consentimento' AND efeito = 'revogou:privacidade'`, [c.id])).toBe(1);
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1`, [outra.id])).toBe(2); // a outra conta não mudou
    // efeito de revogar termos/privacidade: só o registro (a conta continua ativa)
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [c.id]))[0]?.estado).toBe('ativa');
    expect((await R('consentimento_registrar', c.hash, { tipo: 'termos', versao: '2026-12-06', acao: 'revogou' })).status).toBe(201);
    expect((await q<{ estado: string }>(`SELECT estado FROM balcao.conta WHERE id = $1`, [c.id]))[0]?.estado).toBe('ativa');
  });

  it('entradas inválidas: versão não vigente ao aceitar, versão desconhecida ao revogar, tipo, ação, campo extra, sem sessão, banida só revoga', async () => {
    const c = await contaCompleta();
    const base = { tipo: 'termos', versao: '2026-12-06', acao: 'aceitou' };
    for (const ruim of [{ ...base, versao: 'v-que-nao-e-a-vigente' }, { ...base, tipo: 'outro' }, { ...base, acao: 'talvez' }, { ...base, extra: 1 }, { ...base, versao: '' }, { tipo: 'termos', acao: 'aceitou' }, { ...base, versao: 'x'.repeat(41) }, { ...base, tipo: 5 }]) {
      expect((await R('consentimento_registrar', c.hash, ruim)).status, JSON.stringify(ruim)).toBe(400);
    }
    expect((await R('consentimento_registrar', c.hash, { ...base, acao: 'revogou', versao: 'desconhecida' })).status).toBe(400);
    expect((await R('consentimento_registrar', null, base)).status).toBe(401);
    expect((await R('consentimento_registrar', c.hash, '[]')).status).toBe(400);
    const b = await contaCompleta('banida');
    expect((await R('consentimento_registrar', b.hash, base)).status).toBe(403);
    expect((await R('consentimento_registrar', b.hash, { ...base, acao: 'revogou' })).status).toBe(201); // revogar nunca é barrado
  });

  it('negativo: sem conferir a vigência, aceitar uma versão antiga passaria', async () => {
    const fn = await variante('consentimento_registrar', 'sem_vigencia', [[`IF v_vig IS DISTINCT FROM v_versao THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;`, '']]);
    const c = await contaCompleta();
    const out = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [c.hash, JSON.stringify(ctxDe(ipK())), JSON.stringify({ tipo: 'termos', versao: 'versao-velha', acao: 'aceitou' })])).rows[0]?.r;
    expect(out?.status).toBe(201); // a função real devolve 400
  });
});

describe('telefone cifrado (contato)', () => {
  it('exige reautenticação; grava só bytes; o BFF decifra com o AAD certo; nenhum telefone em claro em nenhuma tabela', async () => {
    const c = await contaCompleta();
    const tel = '+5511987654321';
    const d = dadosContato(c.id, tel);
    expect(await R('contato_definir', c.hash, d)).toEqual({ status: 403, corpo: { codigo: 'REAUTENTICACAO_NECESSARIA' } });
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1 AND tipo = 'contato'`, [c.id])).toBe(0);
    await reautenticar(c);
    expect(await R('contato_definir', c.hash, d)).toEqual({ status: 200, corpo: { gravado: true } });
    const v = await R('conta_ler', c.hash);
    const ct = v.corpo.contato as { cifrado: string; nonce: string; versao: number; habilitado: boolean };
    expect(ct.habilitado).toBe(true);
    expect(decifrar(ct, c.id, 'telefone')).toBe(tel);
    expect(() => decifrar(ct, crypto.randomUUID(), 'telefone')).toThrow(); // AAD de outra conta
    expect(() => decifrar(ct, c.id, 'email')).toThrow(); // AAD de outro tipo
    expect(JSON.stringify(v)).not.toContain('987654321');
    for (const t of (await q<{ t: string }>(`SELECT c.relname AS t FROM pg_class c WHERE c.relnamespace = 'balcao'::regnamespace AND c.relkind = 'r'`)).map((x) => x.t)) {
      expect(await n(`SELECT count(*) AS n FROM balcao.${t} x WHERE x::text LIKE '%987654321%'`), t).toBe(0);
    }
    const lin = (await q<{ hmac: string; ver: number }>(`SELECT telefone_hmac AS hmac, hmac_versao AS ver FROM balcao.contato WHERE conta_id = $1`, [c.id]))[0];
    expect(lin).toEqual({ hmac: sha(`tel-${tel}`), ver: 1 });
    expect(await n(`SELECT count(*) AS n FROM balcao.consentimento WHERE conta_id = $1 AND tipo = 'contato' AND acao = 'aceitou'`, [c.id])).toBe(1);
    // trocar o telefone sobrescreve a linha (uma por conta)
    const tel2 = '+5521912345678';
    expect((await R('contato_definir', c.hash, dadosContato(c.id, tel2))).status).toBe(200);
    expect(await n(`SELECT count(*) AS n FROM balcao.contato WHERE conta_id = $1`, [c.id])).toBe(1);
    expect(decifrar(((await R('conta_ler', c.hash)).corpo.contato as { cifrado: string; nonce: string; versao: number }), c.id, 'telefone')).toBe(tel2);
    // nonce repetido em outra conta: recusa (nonce único)
    const o = await contaCompleta();
    await reautenticar(o);
    const dup = { ...dadosContato(o.id), nonce: d.nonce };
    expect((await R('contato_definir', o.hash, dup)).status).toBe(200); // nonce de c foi trocado ao regravar; este ainda é livre
    expect((await R('contato_definir', c.hash, { ...dadosContato(c.id), nonce: dup.nonce })).status).toBe(409);
  });

  it('entrada inválida é recusada; banida e sem sessão também; suspensa pode', async () => {
    const c = await contaCompleta();
    await reautenticar(c);
    const ok = dadosContato(c.id);
    for (const ruim of [{ ...ok, cifra: 'curta' }, { ...ok, cifra: '%%%%' }, { ...ok, nonce: 'AAAA' }, { ...ok, hmac: 'x' }, { ...ok, hmac: 'A'.repeat(64) }, { ...ok, chave_versao: 0 }, { ...ok, chave_versao: '1' },
      { ...ok, hmac_versao: 70000 }, { ...ok, consentimento_versao: '' }, { ...ok, consentimento_versao: 5 }, { cifra: ok.cifra },
      { ...ok, tipo: undefined }, { ...ok, tipo: 'whatsapp' }, { ...ok, tipo: 1 }, { ...ok, cifra: 'A'.repeat(404) }]) {
      expect((await R('contato_definir', c.hash, ruim)).status, JSON.stringify(ruim).slice(0, 80)).toBe(400);
    }
    expect(await n(`SELECT count(*) AS n FROM balcao.contato WHERE conta_id = $1`, [c.id])).toBe(0);
    expect((await R('contato_definir', null, ok)).status).toBe(401);
    expect((await R('contato_definir', c.hash, '[]')).status).toBe(400);
    const b = await contaCompleta('banida');
    await reautenticar(b);
    expect((await R('contato_definir', b.hash, dadosContato(b.id))).status).toBe(403);
    const s = await contaCompleta('suspensa');
    await reautenticar(s);
    expect((await R('contato_definir', s.hash, dadosContato(s.id))).status).toBe(200);
  });

  it('C1: contato por e-mail grava cifrado com AAD do tipo, troca de tipo sobrescreve a linha, e-mail longo cabe', async () => {
    const c = await contaCompleta();
    await reautenticar(c);
    const email = `vendas.${uniq()}@exemplo.invalid`;
    expect(await R('contato_definir', c.hash, dadosEmail(c.id, email))).toEqual({ status: 200, corpo: { gravado: true } });
    const ct = (await R('conta_ler', c.hash)).corpo.contato as { tipo: string; cifrado: string; nonce: string; versao: number; habilitado: boolean };
    expect(ct.tipo).toBe('email');
    expect(ct.habilitado).toBe(true);
    expect(decifrar(ct, c.id, 'email')).toBe(email);
    expect(() => decifrar(ct, c.id, 'telefone')).toThrow(); // AAD de outro tipo
    expect(await n(`SELECT count(*) AS n FROM balcao.contato x WHERE x::text LIKE $1`, [`%${email.split('@')[0]}%`])).toBe(0);
    // e-mail no limite de 254 caracteres
    const longo = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.br`;
    expect(longo.length).toBe(254);
    expect((await R('contato_definir', c.hash, dadosEmail(c.id, longo))).status).toBe(200);
    expect(decifrar((await R('conta_ler', c.hash)).corpo.contato as { cifrado: string; nonce: string; versao: number }, c.id, 'email')).toBe(longo);
    // volta para telefone: uma linha só, tipo trocado
    const tel = '+5531998765432';
    expect((await R('contato_definir', c.hash, dadosContato(c.id, tel))).status).toBe(200);
    expect(await q(`SELECT tipo FROM balcao.contato WHERE conta_id = $1`, [c.id])).toEqual([{ tipo: 'telefone' }]);
    // o CHECK da tabela recusa outro tipo mesmo por fora da RPC
    await expect(adm.query(`UPDATE balcao.contato SET tipo = 'whatsapp' WHERE conta_id = $1`, [c.id])).rejects.toThrow();
  });

  it('remover: reautenticação, apaga o telefone, revoga o consentimento de contato e registra a supressão; repetir é seguro', async () => {
    const c = await contaCompleta();
    await reautenticar(c);
    await R('contato_definir', c.hash, dadosContato(c.id));
    const o = await contaCompleta(); // sem reautenticar
    expect(await R('contato_remover', o.hash)).toEqual({ status: 403, corpo: { codigo: 'REAUTENTICACAO_NECESSARIA' } });
    expect(await R('contato_remover', c.hash)).toEqual({ status: 200, corpo: { removido: true } });
    expect(await n(`SELECT count(*) AS n FROM balcao.contato WHERE conta_id = $1`, [c.id])).toBe(0);
    expect(((await R('conta_ler', c.hash)).corpo.contato)).toBeNull();
    expect((await q<{ acao: string }>(`SELECT acao FROM balcao.consentimento WHERE conta_id = $1 AND tipo = 'contato' ORDER BY id DESC LIMIT 1`, [c.id]))[0]?.acao).toBe('revogou');
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'revogou:contato'`, [c.id])).toBe(1);
    expect(await R('contato_remover', c.hash)).toEqual({ status: 200, corpo: { removido: false } });
    expect(await n(`SELECT count(*) AS n FROM balcao.supressao WHERE referencia = $1 AND efeito = 'revogou:contato'`, [c.id])).toBe(1);
    expect((await R('contato_remover', null)).status).toBe(401);
  });

  it('revogar o consentimento de contato desabilita a revelação (habilitado=false) na hora; aceitar volta a habilitar', async () => {
    const c = await contaCompleta();
    await reautenticar(c);
    await R('contato_definir', c.hash, dadosContato(c.id));
    expect(((await R('conta_ler', c.hash)).corpo.contato as { habilitado: boolean }).habilitado).toBe(true);
    expect((await R('consentimento_registrar', c.hash, { tipo: 'contato', versao: '2026-12-05', acao: 'revogou' })).status).toBe(201);
    expect(((await R('conta_ler', c.hash)).corpo.contato as { habilitado: boolean }).habilitado).toBe(false);
    expect((await R('consentimento_registrar', c.hash, { tipo: 'contato', versao: '2026-12-05', acao: 'aceitou' })).status).toBe(201);
    expect(((await R('conta_ler', c.hash)).corpo.contato as { habilitado: boolean }).habilitado).toBe(true);
  });

  it('negativo: um contato_definir sem a checagem de reautenticação grava sem reautenticar', async () => {
    const fn = await variante('contato_definir', 'sem_reaut', [[`IF (v -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;`, '']]);
    const c = await contaCompleta();
    const out = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [c.hash, JSON.stringify(ctxDe(ipK())), JSON.stringify(dadosContato(c.id))])).rows[0]?.r;
    expect(out?.status).toBe(200); // a real devolve 403
    expect(await n(`SELECT count(*) AS n FROM balcao.contato WHERE conta_id = $1`, [c.id])).toBe(1);
  });
});

describe('conta: leitura e edição', () => {
  it('conta_ler devolve a própria conta (e-mail cifrado, sem contato); conta_atualizar muda nome, UF e cidade e conta a versão', async () => {
    const c = await contaCompleta();
    const v = await R('conta_ler', c.hash);
    expect(v.status).toBe(200);
    expect(v.corpo).toMatchObject({ id: c.id, nome: 'Pessoa Ficticia', uf: 'SP', cidade: null, estado: 'ativa', email_confirmado: true, contato: null });
    expect(v.corpo.criada_em).toMatch(/^\d{4}-\d\d-\d\dT/);
    const e = v.corpo.email as { cifrado: string; nonce: string; versao: number };
    expect(decifrar(e, c.id, 'email')).toBe(c.email);
    const a = await R('conta_atualizar', c.hash, { nome: '  Maria da Silva ', uf: 'MG', cidade: 'Belo Horizonte' });
    expect(a.corpo).toMatchObject({ nome: 'Maria da Silva', uf: 'MG', cidade: 'Belo Horizonte' });
    expect((await R('conta_atualizar', c.hash, { cidade: null })).corpo).toMatchObject({ nome: 'Maria da Silva', uf: 'MG', cidade: null });
    expect((await R('conta_atualizar', c.hash, { uf: 'RJ' })).corpo).toMatchObject({ nome: 'Maria da Silva', uf: 'RJ' });
    expect((await q<{ versao: number }>(`SELECT versao FROM balcao.conta WHERE id = $1`, [c.id]))[0]?.versao).toBe(4);
    for (const ruim of [{}, { nome: 'A' }, { nome: 'x'.repeat(61) }, { nome: 5 }, { uf: 'XX' }, { uf: 'sp' }, { cidade: 'A' }, { cidade: 'x'.repeat(81) }, { cidade: 5 }, { email: 'a@b.invalid' }, { nome: 'Ok Nome', id: crypto.randomUUID() }]) {
      expect((await R('conta_atualizar', c.hash, ruim)).status, JSON.stringify(ruim)).toBe(400);
    }
    expect((await R('conta_atualizar', null, { nome: 'Ok Nome' })).status).toBe(401);
    expect((await R('conta_ler', null)).status).toBe(401);
    expect((await R('conta_ler', sha('x'))).status).toBe(401);
  });
  it('outra pessoa não é alterada; banida lê mas não edita; suspensa edita', async () => {
    const a = await contaCompleta();
    const b = await contaCompleta();
    await R('conta_atualizar', a.hash, { nome: 'So da A' });
    expect(((await R('conta_ler', b.hash)).corpo).nome).toBe('Pessoa Ficticia');
    const ban = await contaCompleta('banida');
    expect((await R('conta_ler', ban.hash)).status).toBe(200);
    expect((await R('conta_atualizar', ban.hash, { nome: 'Banida Nova' })).status).toBe(403);
    const sus = await contaCompleta('suspensa');
    expect((await R('conta_atualizar', sus.hash, { nome: 'Suspensa Nova' })).status).toBe(200);
  });
  it('negativo: sem a checagem de banida, a conta banida edita', async () => {
    const fn = await variante('conta_atualizar', 'sem_banida', [[`IF v ->> 'estado' = 'banida' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;`, '']]);
    const ban = await contaCompleta('banida');
    const out = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [ban.hash, JSON.stringify(ctxDe(ipK())), JSON.stringify({ nome: 'Banida Nova' })])).rows[0]?.r;
    expect(out?.status).toBe(200);
  });
});

describe('troca de e-mail', () => {
  const novoH = (): string => sha(`novo-${uniq()}`);
  async function confirmar(c: Conta, novoHmac: string, claro: string, ctx = ctxDe(ipK())): Promise<Resp> {
    const e = cifrar(claro, c.id, 'email');
    return R('email_troca_confirmar', null, { auth_user_id: c.id, novo_hmac: novoHmac, email_cifrado: e.cifrado, nonce: e.nonce, chave_versao: 1 }, ctx);
  }

  it('pedir exige reautenticação; enviar=false (neutro) para igual ao atual, e-mail de outra conta ou cadastro em andamento; nada fica pendente', async () => {
    const c = await contaCompleta();
    const outra = await contaCompleta();
    expect(await R('email_troca_pedir', c.hash, { novo_hmac: novoH() })).toEqual({ status: 403, corpo: { codigo: 'REAUTENTICACAO_NECESSARIA' } });
    await reautenticar(c);
    expect((await R('email_troca_pedir', c.hash, { novo_hmac: c.emailHmac })).corpo).toEqual({ enviar: false });
    expect((await R('email_troca_pedir', c.hash, { novo_hmac: outra.emailHmac })).corpo).toEqual({ enviar: false });
    expect(await n(`SELECT count(*) AS n FROM balcao.troca_email WHERE conta_id = $1`, [c.id])).toBe(0);
    const h = novoH();
    expect((await R('email_troca_pedir', c.hash, { novo_hmac: h })).corpo).toEqual({ enviar: true, auth_user_id: c.id });
    expect((await R('email_troca_pedir', c.hash, { novo_hmac: novoH() })).corpo.enviar).toBe(true);
    expect(await n(`SELECT count(*) AS n FROM balcao.troca_email WHERE conta_id = $1`, [c.id])).toBe(1); // um pedido por conta
    expect((await R('email_troca_pedir', c.hash, { novo_hmac: 'x' })).status).toBe(400);
    expect((await R('email_troca_pedir', null, { novo_hmac: h })).status).toBe(401);
    const b = await contaCompleta('banida');
    await reautenticar(b);
    expect((await R('email_troca_pedir', b.hash, { novo_hmac: novoH() })).status).toBe(403);
  });

  it('confirmar: troca HMAC e e-mail cifrado juntos; o HMAC antigo some e o novo passa a valer; o link não vale duas vezes', async () => {
    const c = await contaCompleta();
    await reautenticar(c);
    const novo = `novo-${uniq()}@exemplo.invalid`;
    const h = sha(novo);
    await R('email_troca_pedir', c.hash, { novo_hmac: h });
    expect((await confirmar(c, h, novo)).corpo).toEqual({ trocado: true });
    expect((await q<{ email_hmac: string }>(`SELECT email_hmac FROM balcao.conta WHERE id = $1`, [c.id]))[0]?.email_hmac).toBe(h);
    const conta = (await R('sessao_conta', c.hash)).corpo.conta as { email: { cifrado: string; nonce: string; versao: number } };
    expect(decifrar(conta.email, c.id, 'email')).toBe(novo);
    expect((await R('caso_recuperacao', null, { email_hmac: c.emailHmac })).corpo.caso).toBe('inexistente'); // o antigo não entra mais
    expect((await R('caso_recuperacao', null, { email_hmac: h })).corpo.caso).toBe('concluida');
    expect(await n(`SELECT count(*) AS n FROM balcao.troca_email WHERE conta_id = $1`, [c.id])).toBe(0);
    expect((await confirmar(c, h, novo)).status).toBe(400); // pendência consumida
    for (const t of ['conta', 'troca_email', 'conta_email']) expect(await n(`SELECT count(*) AS n FROM balcao.${t} x WHERE x::text LIKE '%novo-%'`), t).toBe(0);
  });

  it('confirmar recusa HMAC diferente do pedido, pedido vencido, conta sem pedido e dados malformados; nada muda', async () => {
    const c = await contaCompleta();
    await reautenticar(c);
    const h = novoH();
    await R('email_troca_pedir', c.hash, { novo_hmac: h });
    expect((await confirmar(c, novoH(), 'outro@exemplo.invalid')).status).toBe(400);
    await adm.query(`UPDATE balcao.troca_email SET expira_em = now() - interval '1 second' WHERE conta_id = $1`, [c.id]);
    expect((await confirmar(c, h, 'novo@exemplo.invalid')).status).toBe(400);
    const sem = await contaCompleta();
    expect((await confirmar(sem, h, 'novo@exemplo.invalid')).status).toBe(400);
    expect((await R('email_troca_confirmar', null, { auth_user_id: 'x', novo_hmac: h })).status).toBe(400);
    expect((await R('email_troca_confirmar', null, { auth_user_id: c.id, novo_hmac: h, email_cifrado: '%%', nonce: 'AAAA', chave_versao: 1 })).status).toBe(400);
    expect((await q<{ email_hmac: string }>(`SELECT email_hmac FROM balcao.conta WHERE id = $1`, [c.id]))[0]?.email_hmac).toBe(c.emailHmac);
  });

  it('dois pedidos para o mesmo endereço novo: o primeiro confirma, o segundo recebe conflito e fica com o e-mail antigo', async () => {
    const a = await contaCompleta();
    const b = await contaCompleta();
    await reautenticar(a);
    await reautenticar(b);
    const h = novoH();
    expect((await R('email_troca_pedir', a.hash, { novo_hmac: h })).corpo.enviar).toBe(true);
    expect((await R('email_troca_pedir', b.hash, { novo_hmac: h })).corpo.enviar).toBe(true);
    expect((await confirmar(a, h, 'dividido@exemplo.invalid')).status).toBe(200);
    expect((await confirmar(b, h, 'dividido@exemplo.invalid')).status).toBe(409);
    expect((await q<{ email_hmac: string }>(`SELECT email_hmac FROM balcao.conta WHERE id = $1`, [b.id]))[0]?.email_hmac).toBe(b.emailHmac);
    const eb = ((await R('sessao_conta', b.hash)).corpo.conta as { email: { cifrado: string; nonce: string; versao: number } }).email;
    expect(decifrar(eb, b.id, 'email')).toBe(b.email); // a transação desfez a troca inteira
  });

  it('negativo: sem conferir o HMAC do pedido, qualquer endereço seria aceito', async () => {
    const fn = await variante('email_troca_confirmar', 'sem_hmac', [[`t.novo_hmac <> v_novo OR `, '']]);
    const c = await contaCompleta();
    await reautenticar(c);
    await R('email_troca_pedir', c.hash, { novo_hmac: novoH() });
    const e = cifrar('intruso@exemplo.invalid', c.id, 'email');
    const out = (await c0().query<{ r: Resp }>(`SELECT ${fn}(NULL, $1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe(ipK())), JSON.stringify({ auth_user_id: c.id, novo_hmac: novoH(), email_cifrado: e.cifrado, nonce: e.nonce, chave_versao: 1 })])).rows[0]?.r;
    expect(out?.status).toBe(200); // a real devolve 400
  });
  it('negativo: sem a reautenticação o pedido seria gravado', async () => {
    const fn = await variante('email_troca_pedir', 'sem_reaut', [[`IF (v -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;`, '']]);
    const c = await contaCompleta();
    const out = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [c.hash, JSON.stringify(ctxDe(ipK())), JSON.stringify({ novo_hmac: novoH() })])).rows[0]?.r;
    expect(out?.status).toBe(200);
  });
});

describe('limite do /auth/confirmar: 10 por 15 min por IP', () => {
  const conf = (ip: string): Promise<Resp> => R('reservar_confirmacao', null, {}, ctxDe(ip));
  it('o 11º recebe 429 com Retry-After e não grava; outro IP segue; a janela vence com o tempo; valores vêm de config', async () => {
    const ip = ipK();
    for (let i = 0; i < 10; i++) expect((await conf(ip)).status, `#${i + 1}`).toBe(200);
    const r = await conf(ip);
    expect(r.status).toBe(429);
    expect(r.corpo.codigo).toBe('LIMITE_ATINGIDO');
    expect(r.corpo.retry_after).toBeGreaterThan(890);
    expect(r.corpo.retry_after).toBeLessThanOrEqual(900);
    expect(Object.keys(r.corpo).sort()).toEqual(['codigo', 'retry_after', 'tentar_em']);
    expect(await n(`SELECT count(*) AS n FROM balcao.limite_evento WHERE acao = 'confirmar_ip' AND chave_hmac = $1`, [ip])).toBe(10); // o 429 não prolonga
    expect((await conf(ipK())).status).toBe(200);
    await adm.query(`UPDATE balcao.limite_evento SET em = em - interval '16 minutes', concluida_em = concluida_em - interval '16 minutes' WHERE acao = 'confirmar_ip'`);
    expect((await conf(ip)).status).toBe(200);
    await config('confirmar_limite_ip', 2);
    const ip2 = ipK();
    expect([(await conf(ip2)).status, (await conf(ip2)).status, (await conf(ip2)).status]).toEqual([200, 200, 429]);
    expect((await rpc(c0(), 'reservar_confirmacao', null, {}, { req_id: 'req-12345678' })).status).toBe(400); // sem IP
  });
  it('simultâneo: 12 pedidos do mesmo IP passam exatamente 10 (a trava segura a corrida)', async () => {
    const ip = ipK();
    const rs = await Promise.all(bff.slice(0, 12).map((c) => rpc(c, 'reservar_confirmacao', null, {}, ctxDe(ip))));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(10);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(2);
  });
  it('negativo: sem o limite o 11º passa; sem a trava a corrida passa de 10', async () => {
    const fn = await variante('reservar_confirmacao', 'sem_limite', [[`interno.cfg('confirmar_limite_ip')`, '1000000']]);
    const ip = ipK();
    const rs: Resp[] = [];
    for (let i = 0; i < 11; i++) rs.push(await rpc(c0(), fn, null, {}, ctxDe(ip)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    const fn2 = await variante('reservar_confirmacao', 'sem_trava', [[/PERFORM pg_catalog\.pg_advisory_xact_lock\([^;]*\);/, 'PERFORM pg_catalog.pg_sleep(0);'], ['-- PONTO_CONFIRMAR', 'PERFORM pg_catalog.pg_sleep(0.4);']]);
    const ip2 = ipK();
    const rs2 = await Promise.all(bff.slice(0, 12).map((c) => rpc(c, fn2, null, {}, ctxDe(ip2))));
    expect(rs2.filter((r) => r.status === 200).length).toBeGreaterThan(10);
  });
});

describe('canal de e-mail degradado', () => {
  const falhou = (cod?: string): Promise<Resp> => R('canal_email_resultado', null, { ok: false, ...(cod ? { erro_codigo: cod } : {}) }, ctxDe(ipK()));
  const reservar = (): Promise<Resp> => R('reservar_email', null, { classe: 'cadastro', email_hmac: sha(`d-${uniq()}`) }, ctxDe(ipK()));
  it('a falha abre o canal por tempo limitado: o mesmo 503 para qualquer e-mail, sem reservar; passado o prazo testa de novo; sucesso fecha', async () => {
    expect((await reservar()).status).toBe(200);
    const f = await falhou('SMTP_RECUSOU');
    expect(f.status).toBe(200);
    expect(f.corpo.estado).toBe('degradado');
    expect(f.corpo.aberto_ate).toMatch(/^\d{4}-\d\d-\d\dT/);
    const antes = await n('SELECT count(*) AS n FROM balcao.email_evento');
    const a = await reservar();
    const b = await R('reservar_email', null, { classe: 'recuperacao', email_hmac: sha(`d-${uniq()}`) }, ctxDe(ipK()));
    expect(a).toEqual({ status: 503, corpo: { codigo: 'EMAIL_INDISPONIVEL' } });
    expect(b).toEqual(a);
    expect(await n('SELECT count(*) AS n FROM balcao.email_evento')).toBe(antes);
    const lin = (await q<{ estado: string; falhas: number; erro_codigo: string; ligado: boolean }>(`SELECT * FROM balcao.canal WHERE nome = 'email'`))[0];
    expect(lin).toMatchObject({ estado: 'degradado', falhas: 1, erro_codigo: 'SMTP_RECUSOU', ligado: true });
    await falhou();
    expect((await q<{ falhas: number }>(`SELECT falhas FROM balcao.canal WHERE nome = 'email'`))[0]?.falhas).toBe(2);
    await adm.query(`UPDATE balcao.canal SET aberto_ate = now() - interval '1 second'`); // o prazo passou
    expect((await reservar()).status).toBe(200);
    expect((await R('canal_email_resultado', null, { ok: true }, ctxDe(ipK()))).corpo).toEqual({ estado: 'ok', aberto_ate: null });
    expect((await q<{ falhas: number; erro_codigo: string | null }>(`SELECT falhas, erro_codigo FROM balcao.canal WHERE nome = 'email'`))[0]).toEqual({ falhas: 0, erro_codigo: null });
    expect((await reservar()).status).toBe(200);
  });
  it('o prazo vem de config; entrada inválida é recusada; só o dono (aplicação) escreve o estado', async () => {
    await config('canal_email_aberto_s', 3600);
    const f = await falhou();
    const ate = new Date(String(f.corpo.aberto_ate)).getTime();
    expect(ate - Date.now()).toBeGreaterThan(3500_000);
    expect((await R('canal_email_resultado', null, { ok: 'sim' }, ctxDe(ipK()))).status).toBe(400);
    expect((await R('canal_email_resultado', null, {}, ctxDe(ipK()))).status).toBe(400);
    expect((await falhou('minusculo')).status).toBe(400);
    expect((await falhou('A'.repeat(41))).status).toBe(400);
    await expect(c0().query(`UPDATE balcao.canal SET estado = 'ok'`)).rejects.toMatchObject({ code: '42501' });
    expect(await comoPapel(adm, 'balcao_contato', 'SELECT * FROM balcao.canal')).toEqual({ ok: false, code: '42501' });
  });
  it('negativo: um reservar_email que ignora o canal aberto deixa passar (o teste acima pega)', async () => {
    const fn = await variante('reservar_email', 'sem_canal_aberto', [[` OR interno.canal_email_aberto()`, '']]);
    await falhou();
    const r = await rpc(c0(), fn, null, { classe: 'cadastro', email_hmac: sha(`d-${uniq()}`) }, ctxDe(ipK()));
    expect(r.status).toBe(200);
  });
});
