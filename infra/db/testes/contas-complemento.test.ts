import crypto from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executar } from '../../../scripts/migrar-nucleo.ts';
import { abrirLogins, comoPapel, conectarAdmin, conectarMigrador, descartarBancos, novoBanco, violacoes } from './suporte.ts';

/** L2B1b, parte do banco: casos da 0111 (e-mail cifrado, sessão com conta, revisão, textos, limites de e-mail, caso da recuperação). */
interface Corpo { codigo?: string; retry_after?: number; tentar_em?: string; [k: string]: unknown }
interface Resp { status: number; corpo: Corpo }

const sha = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
let seq = 0;
const uniq = (): string => `${++seq}-${crypto.randomUUID()}`;
const ctxDe = (ip: string): Record<string, unknown> => ({ req_id: `req-${crypto.randomBytes(6).toString('hex')}`, ip_hmac: ip });
const ipK = (): string => sha(`ip-${uniq()}`);
const emailK = (): string => sha(`mail-${uniq()}`);

let adm: pg.Client;
let m: pg.Client;
let bff: pg.Client[] = [];
let fecharBff: () => Promise<void> = async () => {};
let banco = '';
const c0 = (): pg.Client => bff[0] as pg.Client;

async function rpc(c: pg.Client, fn: string, sessao: string | null, dados: unknown, ctx: unknown = ctxDe(sha('ip-padrao'))): Promise<Resp> {
  const r = await c.query<{ r: Resp }>(`SELECT ${fn.includes('.') ? fn : `api.${fn}`}($1, $2::jsonb, $3::jsonb) AS r`, [sessao, JSON.stringify(ctx), JSON.stringify(dados)]);
  return (r.rows[0] as { r: Resp }).r;
}
const q = async <T extends pg.QueryResultRow = Record<string, unknown>>(sql: string, p: unknown[] = []): Promise<T[]> => (await adm.query<T>(sql, p)).rows;
const config = (chave: string, valor: number): Promise<unknown> => adm.query(`UPDATE balcao.config SET valor = to_jsonb($2::int) WHERE chave = $1`, [chave, valor]);
const eventos = async (): Promise<number> => Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.email_evento'))[0]?.n);

const CHAVE = crypto.randomBytes(32);
function cifrar(email: string, conta: string, versao = 1): { email_cifrado: string; nonce: string; chave_versao: number } {
  const nonce = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', CHAVE, nonce);
  c.setAAD(Buffer.from(`${conta}|email|${versao}`));
  const ct = Buffer.concat([c.update(email, 'utf8'), c.final(), c.getAuthTag()]);
  return { email_cifrado: ct.toString('base64'), nonce: nonce.toString('base64'), chave_versao: versao };
}
function decifrar(e: { cifrado: string; nonce: string; versao: number }, conta: string): string {
  const ct = Buffer.from(e.cifrado, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', CHAVE, Buffer.from(e.nonce, 'base64'));
  d.setAAD(Buffer.from(`${conta}|email|${e.versao}`));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8');
}

/** Cadastro inteiro pelas RPCs (como o BFF fará): devolve a conta, a sessão normal e o e-mail em claro. */
async function contaCompleta(estado = 'ativa'): Promise<{ id: string; hash: string; email: string; emailHmac: string }> {
  const email = `pessoa-${uniq()}@exemplo.invalid`;
  const emailHmac = sha(email);
  const r = await rpc(c0(), 'iniciar_cadastro', null, { email_hmac: emailHmac, nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
  expect(r.status).toBe(200);
  const id = crypto.randomUUID();
  expect((await rpc(c0(), 'vincular_auth_cadastro', null, { cadastro_id: r.corpo.cadastro_id, auth_user_id: id })).status).toBe(200);
  const hc = sha(`tokc-${uniq()}`);
  expect((await rpc(c0(), 'abrir_sessao_restrita', null, { token_hash: hc, auth_user_id: id })).status).toBe(201);
  const ic = await rpc(c0(), 'iniciar_conclusao', hc, { nome: 'Pessoa Ficticia', uf: 'SP', aceite: true, maioridade: true });
  expect(ic.status).toBe(200);
  expect((await rpc(c0(), 'gravar_email_cifrado', hc, cifrar(email, id))).status).toBe(200);
  expect((await rpc(c0(), 'concluir_cadastro', hc, { operacao_id: ic.corpo.operacao_id })).status).toBe(201);
  if (estado !== 'ativa') await adm.query(`UPDATE balcao.conta SET estado = $2 WHERE id = $1`, [id, estado]);
  const hash = sha(`tok-${uniq()}`);
  expect((await rpc(c0(), 'abrir_sessao', null, { token_hash: hash, auth_user_id: id })).status).toBe(201);
  return { id, hash, email, emailHmac };
}

beforeAll(async () => {
  banco = await novoBanco();
  adm = await conectarAdmin(banco);
  m = await conectarMigrador(banco);
  const r = await executar(m);
  expect(r.aplicadas.map((n) => n.slice(0, 4))).toEqual(['0100', '0110', '0111', '0112', '0120', '0121', '0130', '0131', '0140', '0141', '0150', '0160', '0161', '0170', '0180', '0190', '0200', '0210', '0220', '0230', '0240', '0241', '0242', '0250', '0300', '0400', '0410', '0420', '0430', '0440', '0450', '0451', '0460', '0470', '0480', '0490', '0500', '0510']);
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
  for (const [k, v] of Object.entries({ email_dest_limite: 3, email_dest_janela_s: 86400, email_rec_ip_limite: 5, email_rec_ip_janela_s: 3600, email_teto_dia: 1000, email_teto_janela_s: 86400, email_cadastro_pct: 70, email_canal_degradado: 0 })) await config(k, v);
});

/** Variante errada de uma função real (só no teste, em outro schema). */
async function variante(fn: string, args: string, nome: string, trocas: Array<[string | RegExp, string]>): Promise<string> {
  const def = (await q<{ d: string }>(`SELECT pg_get_functiondef('api.${fn}(${args})'::regprocedure) AS d`))[0]?.d ?? '';
  let novo = def.replace(`FUNCTION api.${fn}(`, `FUNCTION teste_neg.${nome}(`);
  for (const [de, para] of trocas) {
    const antes = novo;
    novo = novo.replace(de, para);
    expect(novo, `a troca ${String(de)} não encontrou o alvo`).not.toBe(antes);
  }
  await adm.query('CREATE SCHEMA IF NOT EXISTS teste_neg');
  await adm.query(novo);
  await adm.query('GRANT USAGE ON SCHEMA teste_neg TO service_role');
  await adm.query(`GRANT EXECUTE ON FUNCTION teste_neg.${nome}(${args}) TO service_role`);
  return `teste_neg.${nome}`;
}
const rpcV = (fn: string, sessao: string | null, dados: unknown, ctx: unknown = ctxDe(sha('ip-padrao'))): Promise<Resp> => rpc(c0(), fn, sessao, dados, ctx);
const ARGS = 'text, jsonb, jsonb';
const reservar = (classe: string, dest: string, ip: string, extra: Record<string, unknown> = {}, fn = 'reservar_email'): Promise<Resp> =>
  rpc(c0(), fn, null, { classe, email_hmac: dest, ...extra }, ctxDe(ip));

describe('0111: estrutura e acesso', () => {
  it('aplicada em ordem, sem violações; e-mail cifrado com dono balcao_contato; nenhum papel da API lê a coluna', async () => {
    expect(await violacoes(adm)).toEqual([]);
    const t = (await q<{ dono: string; rls: boolean; forcada: boolean; acl: string }>(
      `SELECT pg_get_userbyid(c.relowner) AS dono, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada, c.relacl::text AS acl
         FROM pg_class c WHERE c.oid = 'balcao.conta_email'::regclass`))[0];
    expect([t?.dono, t?.rls, t?.forcada]).toEqual(['balcao_contato', true, true]);
    expect(t?.acl).not.toMatch(/service_role|anon|authenticated|balcao_app|balcao_leitura|balcao_auditor|(^|[{,])=/);
    for (const papel of ['balcao_app', 'balcao_leitura', 'balcao_auditor', 'anon', 'authenticated']) {
      expect(await comoPapel(adm, papel, 'SELECT email_cifrado FROM balcao.conta_email'), papel).toEqual({ ok: false, code: '42501' });
      expect(await comoPapel(adm, papel, 'SELECT nonce FROM balcao.conta_email'), papel).toEqual({ ok: false, code: '42501' });
    }
    expect((await comoPapel(adm, 'balcao_contato', 'SELECT * FROM balcao.conta_email')).ok).toBe(true);
    expect((await comoPapel(adm, 'balcao_backup', 'SELECT * FROM balcao.conta_email')).ok).toBe(true);
    expect(await comoPapel(adm, 'balcao_backup', 'DELETE FROM balcao.conta_email')).toEqual({ ok: false, code: '42501' });
    await expect(c0().query('SELECT * FROM balcao.conta_email')).rejects.toMatchObject({ code: '42501' }); // service_role (conexão real)
    for (const f of ['email_ler(gen_random_uuid())', 'email_apagar(gen_random_uuid())']) {
      await expect(c0().query(`SELECT interno.${f}`)).rejects.toMatchObject({ code: '42501' });
    }
    const fs = await q<{ nome: string; dono: string; app: boolean; sr: boolean; definer: boolean; cfg: boolean }>(
      `SELECT p.proname AS nome, pg_get_userbyid(p.proowner) AS dono, has_function_privilege('balcao_app', p.oid, 'EXECUTE') AS app,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr, p.prosecdef AS definer, p.proconfig @> ARRAY['search_path=""'] AS cfg
         FROM pg_proc p WHERE p.pronamespace = 'interno'::regnamespace AND p.proname LIKE 'email\\_%' ORDER BY 1`);
    expect(fs.map((x) => x.nome)).toEqual(['email_apagar', 'email_gravar', 'email_ler', 'email_trocar']);
    for (const x of fs) expect([x.dono, x.app, x.sr, x.definer, x.cfg]).toEqual(['balcao_contato', true, false, true, true]);
  });

  it('config nova: faixas validadas; teto de e-mail nasce em 0 (envio fechado até confirmar a cota)', async () => {
    const ruins: Array<[string, string]> = [['email_dest_limite', '0'], ['email_dest_limite', '101'], ['email_rec_ip_limite', '0'], ['email_teto_dia', '-1'],
      ['email_cadastro_pct', '101'], ['email_canal_degradado', '2'], ['email_dest_janela_s', '60'], ['email_teto_janela_s', '"x"']];
    for (const [k, v] of ruins) expect(await comoPapel(adm, 'balcao_app', `UPDATE balcao.config SET valor = '${v}'::jsonb WHERE chave = '${k}'`), `${k}=${v}`).toEqual({ ok: false, code: '23514' });
    const novo = await adm.query(`SELECT count(*) AS n FROM balcao.config WHERE chave LIKE 'email\\_%'`);
    expect(Number(novo.rows[0].n)).toBe(8);
  });
});

describe('texto_legal e versoes_vigentes', () => {
  it('rascunho-1 (0111) e 2026-12-05 (0220) de cada tipo, marcados a validar; vale a 2026-12-05; versão futura não vale; a mais recente em vigor ganha', async () => {
    const r = await rpcV('versoes_vigentes', null, {});
    expect(r).toEqual({ status: 200, corpo: { termos: '2026-12-06', privacidade: '2026-12-05' } });
    const linhas = await q<{ tipo: string; versao: string; a_validar_juridicamente: boolean; conteudo_sha256: string }>('SELECT * FROM balcao.texto_legal ORDER BY tipo, vigente_desde');
    expect(linhas.map((x) => [x.tipo, x.versao, x.a_validar_juridicamente])).toEqual([
      ['privacidade', 'rascunho-1', true], ['privacidade', '2026-12-05', true], ['termos', 'rascunho-1', true], ['termos', '2026-12-05', true], ['termos', '2026-12-06', true]
    ]);
    expect(linhas.every((x) => /^[0-9a-f]{64}$/.test(x.conteudo_sha256))).toBe(true);
    await adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('termos', 'v-futura', now() + interval '1 day', $1)`, [sha('f')]);
    expect((await rpcV('versoes_vigentes', null, {})).corpo.termos).toBe('2026-12-06');
    await adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('termos', 'v-ontem', now() - interval '1 second', $1)`, [sha('o')]);
    expect((await rpcV('versoes_vigentes', null, {})).corpo.termos).toBe('v-ontem');
    expect(await comoPapel(adm, 'balcao_app', `UPDATE balcao.texto_legal SET versao = 'x'`)).toEqual({ ok: false, code: '42501' }); // versões não se editam
    expect(await comoPapel(adm, 'balcao_app', `INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('outro','a',now(),'${sha('z')}')`)).toEqual({ ok: false, code: '23514' });
    await adm.query(`DELETE FROM balcao.texto_legal WHERE versao IN ('v-futura','v-ontem')`);
    expect((await rpcV('versoes_vigentes', null, '[]')).status).toBe(400);
  });

  it('negativo: sem a conferência de vigência, a versão futura aparece e o teste a pega', async () => {
    await adm.query(`INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256) VALUES ('privacidade', 'v-futura2', now() + interval '2 days', $1)`, [sha('g')]);
    const fn = await variante('versoes_vigentes', ARGS, 'sem_vigencia', [[/AND vigente_desde <= v_agora ORDER BY/g, 'ORDER BY']]);
    const r2 = (await c0().query<{ r: Resp }>(`SELECT ${fn}(NULL, $1::jsonb, '{}'::jsonb) AS r`, [JSON.stringify(ctxDe(ipK()))])).rows[0]?.r;
    expect(r2?.corpo.privacidade).toBe('v-futura2'); // a função errada devolve a futura; a real não (teste acima)
    await adm.query(`DELETE FROM balcao.texto_legal WHERE versao = 'v-futura2'`);
  });
});

describe('reservar_email: limites do plano 9, tudo ou nada, atômico', () => {
  it('teto global 0 (padrão) e canal degradado: o MESMO 503 para qualquer e-mail, sem reservar nada', async () => {
    await config('email_teto_dia', 0);
    const a = await reservar('cadastro', emailK(), ipK());
    const b = await reservar('recuperacao', emailK(), ipK());
    expect(a).toEqual(b);
    expect(a).toEqual({ status: 503, corpo: { codigo: 'EMAIL_INDISPONIVEL' } });
    await config('email_teto_dia', 1000);
    await config('email_canal_degradado', 1);
    const c = await reservar('cadastro', emailK(), ipK());
    const d = await reservar('recuperacao', emailK(), ipK());
    expect(c).toEqual(a);
    expect(d).toEqual(a);
    expect(await eventos()).toBe(0);
    await config('email_canal_degradado', 0);
    expect((await reservar('cadastro', emailK(), ipK())).status).toBe(200);
  });

  it('3 por destinatário na janela, divididos entre cadastro, recuperação e reenvio; o 429 traz Retry-After e não reserva', async () => {
    const dest = emailK();
    expect((await reservar('cadastro', dest, ipK())).status).toBe(200);
    expect((await reservar('recuperacao', dest, ipK())).status).toBe(200);
    expect((await reservar('reenvio', dest, ipK())).status).toBe(200);
    const antes = await eventos();
    const r = await reservar('recuperacao', dest, ipK());
    expect(r.status).toBe(429);
    expect(r.corpo.codigo).toBe('LIMITE_ATINGIDO');
    expect(r.corpo.retry_after).toBeGreaterThan(86390);
    expect(r.corpo.retry_after).toBeLessThanOrEqual(86400);
    expect(Object.keys(r.corpo).sort()).toEqual(['codigo', 'retry_after', 'tentar_em']);
    expect(await eventos()).toBe(antes);
    expect((await reservar('cadastro', emailK(), ipK())).status).toBe(200); // outro destinatário segue
    await adm.query(`UPDATE balcao.email_evento SET em = em - interval '25 hours'`); // relógio avançado só aqui
    expect((await reservar('recuperacao', dest, ipK())).status).toBe(200);
  });

  it('5 por hora por IP só na recuperação (cadastro não tem esse limite aqui); 2 vagas são tudo ou nada', async () => {
    const ip = ipK();
    for (let i = 0; i < 5; i++) expect((await reservar('recuperacao', emailK(), ip)).status).toBe(200);
    const r = await reservar('recuperacao', emailK(), ip);
    expect(r.status).toBe(429);
    expect(r.corpo.retry_after).toBeGreaterThan(3590);
    for (let i = 0; i < 6; i++) expect((await reservar('cadastro', emailK(), ip)).status).toBe(200);
    const dest = emailK();
    expect((await reservar('reenvio', dest, ipK())).status).toBe(200);
    expect((await reservar('reenvio', dest, ipK())).status).toBe(200);
    const antes = await eventos();
    expect((await reservar('reenvio', dest, ipK(), { vagas: 2 })).status).toBe(429); // 2 + 2 > 3
    expect(await eventos()).toBe(antes);
    expect((await reservar('reenvio', emailK(), ipK(), { vagas: 2 })).status).toBe(200);
    expect(await eventos()).toBe(antes + 2);
    expect((await reservar('reenvio', emailK(), ipK(), { vagas: 3 })).status).toBe(400);
    expect((await reservar('x', emailK(), ipK())).status).toBe(400);
    expect((await reservar('cadastro', 'curto', ipK())).status).toBe(400);
    expect((await rpc(c0(), 'reservar_email', null, { classe: 'cadastro', email_hmac: emailK() }, { req_id: 'req-12345678' })).status).toBe(400); // sem ip
  });

  it('teto global: cadastro usa até 70%; os 30% finais são da recuperação', async () => {
    await config('email_teto_dia', 10);
    await config('email_dest_limite', 100);
    await config('email_rec_ip_limite', 100);
    for (let i = 0; i < 7; i++) expect((await reservar('cadastro', emailK(), ipK())).status, `cadastro ${i}`).toBe(200);
    expect((await reservar('cadastro', emailK(), ipK())).status).toBe(503);
    expect((await reservar('reenvio', emailK(), ipK())).status).toBe(503);
    for (let i = 0; i < 3; i++) expect((await reservar('recuperacao', emailK(), ipK())).status, `rec ${i}`).toBe(200);
    expect((await reservar('recuperacao', emailK(), ipK())).status).toBe(503);
    expect(await eventos()).toBe(10);
    await config('email_dest_limite', 3);
    await config('email_rec_ip_limite', 5);
  });

  it('simultâneo: 12 pedidos para o mesmo destinatário passam exatamente 3 (a trava segura a corrida)', async () => {
    const dest = emailK();
    const rs = await Promise.all(bff.slice(0, 12).map((c, i) => rpc(c, 'reservar_email', null, { classe: i % 2 ? 'cadastro' : 'recuperacao', email_hmac: dest }, ctxDe(ipK()))));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(3);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(9);
    expect(await eventos()).toBe(3);
  });

  describe('negativos: cada limite desligado faz o teste dele falhar', () => {
    it('sem o limite por destinatário: o 4º passa', async () => {
      const fn = await variante('reservar_email', ARGS, 'sem_dest', [[`interno.cfg('email_dest_limite')`, '1000000']]);
      const dest = emailK();
      const rs: Resp[] = [];
      for (let i = 0; i < 4; i++) rs.push(await reservar('cadastro', dest, ipK(), {}, fn));
      expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    });
    it('sem o limite por IP da recuperação: o 6º passa', async () => {
      const fn = await variante('reservar_email', ARGS, 'sem_ip', [[`interno.cfg('email_rec_ip_limite')`, '1000000']]);
      const ip = ipK();
      const rs: Resp[] = [];
      for (let i = 0; i < 6; i++) rs.push(await reservar('recuperacao', emailK(), ip, {}, fn));
      expect(rs.every((r) => r.status === 200)).toBe(true);
    });
    it('sem o teto global: passa mesmo com teto 0; sem a checagem do canal: passa degradado', async () => {
      const fnT = await variante('reservar_email', ARGS, 'sem_teto', [[`v_teto := interno.cfg('email_teto_dia');`, 'v_teto := 1000000;']]);
      await config('email_teto_dia', 0);
      expect((await reservar('recuperacao', emailK(), ipK(), {}, fnT)).status).toBe(200);
      await config('email_teto_dia', 1000);
      const fnC = await variante('reservar_email', ARGS, 'sem_canal', [[`interno.cfg('email_canal_degradado') = 1`, '1 = 2']]);
      await config('email_canal_degradado', 1);
      expect((await reservar('recuperacao', emailK(), ipK(), {}, fnC)).status).toBe(200);
    });
    it('sem a reserva de 30%: o cadastro passa dos 70%', async () => {
      const fn = await variante('reservar_email', ARGS, 'sem_pct', [[`v_lim_cad := (v_teto::bigint * interno.cfg('email_cadastro_pct') / 100)::integer;`, 'v_lim_cad := v_teto;']]);
      await config('email_teto_dia', 10);
      const rs: Resp[] = [];
      for (let i = 0; i < 9; i++) rs.push(await reservar('cadastro', emailK(), ipK(), {}, fn));
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThan(7);
    });
    it('sem as travas (e com atraso entre conferir e gravar): a corrida passa de 3', async () => {
      const fn = await variante('reservar_email', ARGS, 'sem_trava', [[/PERFORM pg_catalog\.pg_advisory_xact_lock\([^;]*\);/g, 'PERFORM pg_catalog.pg_sleep(0);'], ['-- PONTO_EMAIL', 'PERFORM pg_catalog.pg_sleep(0.4);']]);
      const dest = emailK();
      const rs = await Promise.all(bff.slice(0, 12).map((c) => rpc(c, fn, null, { classe: 'cadastro', email_hmac: dest }, ctxDe(ipK()))));
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThan(3);
    });
  });
});

describe('caso_recuperacao: classifica sem criar linha', () => {
  it('inexistente, pendente e concluída; nada é criado; expirado e conta em exclusão contam como inexistente', async () => {
    const antes = Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.cadastro_pendente'))[0]?.n);
    const desconhecido = await rpcV('caso_recuperacao', null, { email_hmac: emailK() });
    expect(desconhecido).toEqual({ status: 200, corpo: { caso: 'inexistente' } });
    const c = await contaCompleta();
    expect(await rpcV('caso_recuperacao', null, { email_hmac: c.emailHmac })).toEqual({ status: 200, corpo: { caso: 'concluida', auth_user_id: c.id } });
    const hp = emailK();
    const p = await rpc(c0(), 'iniciar_cadastro', null, { email_hmac: hp, nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
    const pend = await rpcV('caso_recuperacao', null, { email_hmac: hp });
    expect(pend.corpo).toMatchObject({ caso: 'pendente', cadastro_id: p.corpo.cadastro_id });
    const n1 = Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.cadastro_pendente'))[0]?.n);
    expect(n1).toBe(antes + 2); // as duas linhas vieram do cadastro, não da consulta
    await adm.query(`UPDATE balcao.cadastro_pendente SET expira_em = now() - interval '1 second' WHERE email_hmac = $1`, [hp]);
    expect((await rpcV('caso_recuperacao', null, { email_hmac: hp })).corpo.caso).toBe('inexistente');
    await adm.query(`UPDATE balcao.conta SET estado = 'excluindo' WHERE id = $1`, [c.id]);
    expect((await rpcV('caso_recuperacao', null, { email_hmac: c.emailHmac })).corpo.caso).toBe('inexistente');
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.cadastro_pendente'))[0]?.n)).toBe(n1);
    expect((await rpcV('caso_recuperacao', null, { email_hmac: 'x' })).status).toBe(400);
  });

  it('negativo: uma variante que cria linha para o desconhecido é detectada pela contagem', async () => {
    const fn = await variante('caso_recuperacao', ARGS, 'cria_linha', [[`RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'inexistente'));`,
      `INSERT INTO balcao.cadastro_pendente (email_hmac, nome, uf, versao_termos, versao_privacidade, estado, expira_em) VALUES (v_email, 'Xx', 'SP', '1', '1', 'convidando', now() + interval '1 day'); RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'inexistente'));`]]);
    const antes = Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.cadastro_pendente'))[0]?.n);
    await c0().query(`SELECT ${fn}(NULL, $1::jsonb, $2::jsonb)`, [JSON.stringify(ctxDe(ipK())), JSON.stringify({ email_hmac: emailK() })]);
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.cadastro_pendente'))[0]?.n)).toBe(antes + 1);
  });
});

describe('e-mail cifrado, sessao_conta, revisão e exclusão', () => {
  it('o banco guarda só bytes cifrados; sessao_conta devolve conta + cifrado e o BFF decifra com o AAD certo', async () => {
    const c = await contaCompleta();
    const r = await rpcV('sessao_conta', c.hash, {});
    expect(r.status).toBe(200);
    const conta = r.corpo.conta as { id: string; nome: string; uf: string; estado: string; email_confirmado: boolean; email: { cifrado: string; nonce: string; versao: number } };
    expect([conta.id, conta.nome, conta.uf, conta.estado, conta.email_confirmado]).toEqual([c.id, 'Pessoa Ficticia', 'SP', 'ativa', true]);
    expect(decifrar(conta.email, c.id)).toBe(c.email);
    expect(() => decifrar(conta.email, crypto.randomUUID())).toThrow(); // AAD de outra conta não abre
    expect(JSON.stringify(r)).not.toContain(c.email);
    const linha = (await q<{ achou: boolean; hex: string }>(`SELECT position(convert_to($1, 'UTF8') IN email_cifrado) > 0 AS achou, encode(email_cifrado, 'hex') AS hex FROM balcao.conta_email WHERE conta_id = $2`, [c.email, c.id]))[0];
    expect(linha?.achou).toBe(false);
    const local = c.email.split('@')[0] ?? '';
    for (const t of ['conta', 'cadastro_pendente', 'sessao', 'limite_evento']) {
      const x = await q<{ n: string }>(`SELECT count(*) AS n FROM balcao.${t} x WHERE x::text LIKE $1`, [`%${local}%`]);
      expect(Number(x[0]?.n), t).toBe(0); // o e-mail em claro não está em nenhuma tabela
    }
    expect(r.corpo).not.toHaveProperty('email'); // nada de e-mail solto na raiz
  });

  it('sessao_conta: escopo errado, sessão revogada e inexistente = 401; restrita de cadastro vem sem conta; suspensa mostra o estado', async () => {
    const c = await contaCompleta();
    expect((await rpcV('sessao_conta', c.hash, { escopo: 'cadastro' })).status).toBe(401);
    expect((await rpcV('sessao_conta', c.hash, { escopo: 'x' })).status).toBe(400);
    expect((await rpcV('sessao_conta', sha('nao-existe'), {})).status).toBe(401);
    const hr = sha(`rec-${uniq()}`);
    expect((await rpcV('abrir_sessao_restrita', null, { token_hash: hr, auth_user_id: c.id })).corpo.escopo).toBe('recuperacao');
    expect((await rpcV('sessao_conta', hr, {})).status).toBe(401); // restrita não vale como sessão normal
    const rr = await rpcV('sessao_conta', hr, { escopo: 'recuperacao' });
    expect(rr.status).toBe(200);
    expect((rr.corpo.conta as { id: string }).id).toBe(c.id);
    const s = await contaCompleta('suspensa');
    expect(((await rpcV('sessao_conta', s.hash, {})).corpo.conta as { estado: string }).estado).toBe('suspensa');
    await rpcV('encerrar_sessao', c.hash, {});
    expect((await rpcV('sessao_conta', c.hash, {})).status).toBe(401);
  });

  it('gravar_email_cifrado: só com cadastro em conclusão, nunca sobrescreve, valida base64, nonce e versão', async () => {
    const email = `x-${uniq()}@exemplo.invalid`;
    const r = await rpcV('iniciar_cadastro', null, { email_hmac: sha(email), nome: 'Pessoa Ficticia', uf: 'SP', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
    const id = crypto.randomUUID();
    await rpcV('vincular_auth_cadastro', null, { cadastro_id: r.corpo.cadastro_id, auth_user_id: id });
    const hc = sha(`tokc-${uniq()}`);
    await rpcV('abrir_sessao_restrita', null, { token_hash: hc, auth_user_id: id });
    const cif = cifrar(email, id);
    expect((await rpcV('gravar_email_cifrado', hc, cif)).status).toBe(409); // ainda "pendente": só depois de iniciar_conclusao
    const ic = await rpcV('iniciar_conclusao', hc, { nome: 'Pessoa Ficticia', uf: 'SP', aceite: true, maioridade: true });
    expect((await rpcV('gravar_email_cifrado', hc, { ...cif, nonce: 'AAAA' })).status).toBe(400);
    expect((await rpcV('gravar_email_cifrado', hc, { ...cif, email_cifrado: '%%%' })).status).toBe(400);
    expect((await rpcV('gravar_email_cifrado', hc, { ...cif, chave_versao: 0 })).status).toBe(400);
    expect((await rpcV('gravar_email_cifrado', hc, { ...cif, chave_versao: '1' })).status).toBe(400);
    expect((await rpcV('gravar_email_cifrado', hc, { ...cif, extra: 1 })).status).toBe(200); // campo a mais é ignorado pela RPC; o BFF valida o contrato
    const outro = cifrar('outro@exemplo.invalid', id);
    expect((await rpcV('gravar_email_cifrado', hc, outro)).corpo).toEqual({ gravado: false });
    await rpcV('concluir_cadastro', hc, { operacao_id: ic.corpo.operacao_id });
    const hn = sha(`tok-${uniq()}`);
    await rpcV('abrir_sessao', null, { token_hash: hn, auth_user_id: id });
    const e = ((await rpcV('sessao_conta', hn, {})).corpo.conta as { email: { cifrado: string; nonce: string; versao: number } }).email;
    expect(decifrar(e, id)).toBe(email); // o primeiro ficou
    expect((await rpcV('gravar_email_cifrado', hn, cif)).status).toBe(401); // sessão normal não grava
    expect((await rpcV('gravar_email_cifrado', null, cif)).status).toBe(401);
  });

  it('revisao_cadastro: nome e uf do cadastro; recuperação sem dados; sessão normal ou inexistente = 401', async () => {
    const email = `r-${uniq()}@exemplo.invalid`;
    const r = await rpcV('iniciar_cadastro', null, { email_hmac: sha(email), nome: 'Maria Silva', uf: 'MG', versao_termos: '2026-12-06', versao_privacidade: '2026-12-05', aceite: true, maioridade: true }, ctxDe(ipK()));
    const id = crypto.randomUUID();
    await rpcV('vincular_auth_cadastro', null, { cadastro_id: r.corpo.cadastro_id, auth_user_id: id });
    const hc = sha(`tokc-${uniq()}`);
    await rpcV('abrir_sessao_restrita', null, { token_hash: hc, auth_user_id: id });
    const rev = await rpcV('revisao_cadastro', hc, {});
    expect(rev.status).toBe(200);
    expect(rev.corpo).toMatchObject({ escopo: 'cadastro', nome: 'Maria Silva', uf: 'MG' });
    expect(rev.corpo.expira_em).toMatch(/^\d{4}-\d\d-\d\dT/);
    const c = await contaCompleta();
    expect((await rpcV('revisao_cadastro', c.hash, {})).status).toBe(401);
    const hr = sha(`rec-${uniq()}`);
    await rpcV('abrir_sessao_restrita', null, { token_hash: hr, auth_user_id: c.id });
    expect((await rpcV('revisao_cadastro', hr, {})).corpo).toMatchObject({ escopo: 'recuperacao', nome: null, uf: null });
    expect((await rpcV('revisao_cadastro', sha('nada'), {})).status).toBe(401);
    await adm.query(`UPDATE balcao.cadastro_pendente SET estado = 'expirando' WHERE id = $1`, [r.corpo.cadastro_id]);
    expect((await rpcV('revisao_cadastro', hc, {})).status).toBe(409);
  });

  it('exclusão: o e-mail cifrado e o HMAC somem; conta ativa recusa (409); repetir é seguro', async () => {
    const c = await contaCompleta();
    expect((await rpcV('apagar_email_conta', null, { conta_id: c.id })).status).toBe(409);
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.conta_email WHERE conta_id = $1', [c.id]))[0]?.n)).toBe(1);
    await adm.query(`UPDATE balcao.conta SET estado = 'excluindo' WHERE id = $1`, [c.id]);
    expect((await rpcV('apagar_email_conta', null, { conta_id: c.id })).corpo).toEqual({ apagado: true });
    expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.conta_email WHERE conta_id = $1', [c.id]))[0]?.n)).toBe(0);
    expect((await q<{ email_hmac: string | null }>('SELECT email_hmac FROM balcao.conta WHERE id = $1', [c.id]))[0]?.email_hmac).toBeNull();
    expect((await rpcV('apagar_email_conta', null, { conta_id: c.id })).corpo).toEqual({ apagado: false });
    expect((await rpcV('apagar_email_conta', null, { conta_id: crypto.randomUUID() })).status).toBe(404);
    expect((await rpcV('apagar_email_conta', null, { conta_id: 'x' })).status).toBe(400);
  });

  describe('negativos: variantes erradas são detectadas pelos mesmos testes', () => {
    it('sessao_conta sem conferir o escopo: a restrita passaria como normal', async () => {
      const fn = await variante('sessao_conta', ARGS, 'sem_escopo', [[`ARRAY[v_escopo]`, `ARRAY['normal','cadastro','recuperacao']`]]);
      const c = await contaCompleta();
      const hr = sha(`rec-${uniq()}`);
      await rpcV('abrir_sessao_restrita', null, { token_hash: hr, auth_user_id: c.id });
      const r = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, '{}'::jsonb) AS r`, [hr, JSON.stringify(ctxDe(ipK()))])).rows[0]?.r;
      expect(r?.status).toBe(200); // o teste real exige 401 aqui
    });
    it('gravar_email_cifrado aceitando sessão normal ou cadastro ainda pendente', async () => {
      const fn = await variante('gravar_email_cifrado', ARGS, 'sem_escopo', [[`ARRAY['cadastro']`, `ARRAY['normal','cadastro']`]]);
      const c = await contaCompleta();
      const r = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, $3::jsonb) AS r`, [c.hash, JSON.stringify(ctxDe(ipK())), JSON.stringify(cifrar('a@exemplo.invalid', c.id))])).rows[0]?.r;
      expect(r?.status).not.toBe(401); // o teste real exige 401 para sessão normal
    });
    it('apagar_email_conta sem conferir o estado apaga o e-mail de conta ativa', async () => {
      const fn = await variante('apagar_email_conta', ARGS, 'sem_estado', [[`IF c.estado NOT IN ('excluindo','excluida') THEN RETURN interno.erro(409, 'CONFLITO'); END IF;`, ''], [`UPDATE balcao.conta SET email_hmac = NULL WHERE id = v_id;`, '']]);
      const c = await contaCompleta();
      const r = (await c0().query<{ r: Resp }>(`SELECT ${fn}(NULL, $1::jsonb, $2::jsonb) AS r`, [JSON.stringify(ctxDe(ipK())), JSON.stringify({ conta_id: c.id })])).rows[0]?.r;
      expect(r?.status).toBe(200);
      expect(Number((await q<{ n: string }>('SELECT count(*) AS n FROM balcao.conta_email WHERE conta_id = $1', [c.id]))[0]?.n)).toBe(0);
    });
    it('revisao_cadastro aceitando sessão normal', async () => {
      const fn = await variante('revisao_cadastro', ARGS, 'sem_escopo', [[`ARRAY['cadastro','recuperacao']`, `ARRAY['cadastro','recuperacao','normal']`]]);
      const c = await contaCompleta();
      const r = (await c0().query<{ r: Resp }>(`SELECT ${fn}($1, $2::jsonb, '{}'::jsonb) AS r`, [c.hash, JSON.stringify(ctxDe(ipK()))])).rows[0]?.r;
      expect(r?.status).toBe(200); // o teste real exige 401
    });
  });
});
