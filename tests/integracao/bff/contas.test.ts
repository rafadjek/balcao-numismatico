import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MENSAGEM_REAUTENTICACAO_INCOMPLETA } from '@balcao/shared/contratos';
import { hmacHex } from '../../../apps/bff/src/cripto.ts';
import { ipHmac } from '../../../apps/bff/src/ip.ts';
import type { AuthPort, Banco, FuncaoRpc, RespostaRpc } from '../../../apps/bff/src/portas.ts';
import { criarAuthSimulado } from '../../../apps/bff/src/auth-simulado.ts';
import {
  ERRADA, ORIGEM, SENHA, criarConta, cookieDe, entrar, http, montarAmbiente, novoEmail, novoIp, registro, semId, sha,
  type Ambiente, type Bff, type Resp
} from './ambiente.ts';

/**
 * L2B1b: rotas de conta com HTTP real, banco real, Auth simulado, duas instâncias do BFF e relógio que só anda aqui.
 * Cada limite é provado sem que outro o esconda; os "negativos" repetem o cenário com uma variante errada (só no teste)
 * e exigem que ele FALHE.
 */
let a: Ambiente;
let A: Bff;
let B: Bff;
let C: Bff; // Auth com timeout curto
const dorme = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const CHAVE_EMAIL = '1:chave-de-teste-email-0123456789abcdef012345678'.slice(2);
const CHAVE_IP = 'chave-de-teste-ip-0123456789abcdef0123456789ab';

beforeAll(async () => {
  a = await montarAmbiente();
  A = await a.criarBff();
  B = await a.criarBff();
  C = await a.criarBff({ authTimeoutMs: 300 });
}, 120_000);
afterAll(async () => {
  await a?.encerrar();
});

const login = (bff: Bff, email: string, senha: string, ip: string): Promise<Resp> => http(bff.url, 'POST', '/api/auth/login', { ip, corpo: { email, senha } });
const sess = (bff: Bff, cookie: string | null): Promise<Resp> => http(bff.url, 'GET', '/api/sessao', { cookie });
const chamadasAuth = async (email: string): Promise<number> => (await a.detalhe()).porEmail[email] ?? 0;
const chaves = async (email: string, ip: string) => ({
  conta: await hmacHex(CHAVE_EMAIL, `login-conta-v1:${email}`),
  ip: await ipHmac(ip, CHAVE_IP),
  par: sha(`par:${await hmacHex(CHAVE_EMAIL, `login-conta-v1:${email}`)}:${await ipHmac(ip, CHAVE_IP)}`)
});
const contagem = async (acao: string, chave: string): Promise<Record<string, number>> =>
  Object.fromEntries((await a.q<{ estado: string; n: string }>(`SELECT estado, count(*) AS n FROM balcao.limite_evento WHERE acao = $1 AND chave_hmac = $2 GROUP BY estado`, [acao, chave])).map((r) => [r.estado, Number(r.n)]));
const sessoesAbertas = async (conta: string): Promise<number> =>
  Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.sessao WHERE conta_id = $1 AND revogada_em IS NULL`, [conta]))[0]?.n);

/** Banco com uma mutação (só nos negativos). */
class BancoMutante implements Banco {
  private base: Banco;
  private mut: (fn: FuncaoRpc, ctx: Record<string, unknown>, dados: Record<string, unknown>) => { ctx: Record<string, unknown>; dados: Record<string, unknown> } | 'falhar';
  constructor(base: Banco, mut: BancoMutante['mut']) {
    this.base = base;
    this.mut = mut;
  }
  async chamar(fn: FuncaoRpc, h: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown>): Promise<RespostaRpc> {
    const m = this.mut(fn, ctx, dados);
    if (m === 'falhar') throw new Error('banco fora');
    return this.base.chamar(fn, h, m.ctx, m.dados);
  }
}
const comAuth = (base: AuthPort, mut: Partial<AuthPort>): AuthPort => ({ ...base, ...mut });

/* ---------------------------------------------------------------- cenários reutilizáveis (reais e mutantes) */
async function cenarioConta(bffs: Bff[], simultaneo: boolean): Promise<void> {
  const email = novoEmail();
  await a.usuarioAuth(email, SENHA);
  const lista = Array.from({ length: 11 }, () => novoIp()).flatMap((ip) => [ip, ip, ip]);
  const f = (ip: string, i: number) => login(bffs[i % bffs.length] as Bff, email, ERRADA, ip);
  let rs: Resp[] = [];
  if (simultaneo) {
    await a.modo({ barreira: { n: 30, email } });
    rs = await Promise.all(lista.map(f));
  } else for (const [i, ip] of lista.entries()) rs.push(await f(ip, i));
  expect(rs.filter((r) => r.status === 401)).toHaveLength(30);
  const bloq = rs.filter((r) => r.status === 429);
  expect(bloq).toHaveLength(3);
  for (const r of bloq) { expect(r.json.erro.codigo).toBe('LIMITE_ATINGIDO'); expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0); }
  expect(await chamadasAuth(email)).toBe(30);
}
async function cenarioIp(bffs: Bff[], simultaneo: boolean): Promise<void> {
  const ip = novoIp();
  const emails = Array.from({ length: 51 }, () => novoEmail());
  for (const [i, e] of emails.entries()) if (i % 2 === 0) await a.usuarioAuth(e, SENHA); // metade existe, metade não
  const f = (e: string, i: number) => login(bffs[i % bffs.length] as Bff, e, ERRADA, ip);
  let rs: Resp[] = [];
  if (simultaneo) {
    await a.modo({ barreira: { n: 50 } });
    rs = await Promise.all(emails.map(f));
  } else for (const [i, e] of emails.entries()) rs.push(await f(e, i));
  const nega = rs.filter((r) => r.status === 401);
  expect(nega).toHaveLength(50);
  expect(rs.filter((r) => r.status === 429)).toHaveLength(1);
  const total = (await Promise.all(emails.map(chamadasAuth))).reduce((x, y) => x + y, 0);
  expect(total).toBe(50);
  const base = JSON.stringify(semId(nega[0] as Resp));
  for (const r of nega) expect(JSON.stringify(semId(r))).toBe(base); // existente ou não: mesma resposta
}
async function cenarioPar(bffs: Bff[]): Promise<void> {
  const email = novoEmail();
  await a.usuarioAuth(email, SENHA);
  const ip = novoIp();
  await a.modo({ barreira: { n: 10, email } });
  const rs = await Promise.all(Array.from({ length: 11 }, (_, i) => login(bffs[i % bffs.length] as Bff, email, ERRADA, ip)));
  expect(rs.filter((r) => r.status === 401)).toHaveLength(10);
  expect(rs.filter((r) => r.status === 429)).toHaveLength(1);
  expect(await chamadasAuth(email)).toBe(10);
}
async function cenarioAuthCaido(bff: Bff): Promise<void> {
  const email = novoEmail();
  await a.usuarioAuth(email, SENHA);
  const ip = novoIp();
  await a.modo({ token: '500' });
  try {
    const r = await login(bff, email, SENHA, ip);
    expect(r.status).toBe(503);
    const k = await chaves(email, ip);
    expect(await contagem('login_par', k.par)).toEqual({ indefinido: 1 }); // não conta como falha
  } finally {
    await a.modo({ token: 'ok' });
  }
}
async function cenarioLogoutFalhaNaReaut(bff: Bff): Promise<void> {
  const c = await criarConta(a, A);
  const s = await entrar(A, c.email);
  expect(s.r.status).toBe(200);
  await a.modo({ logout: '500' });
  try {
    const r = await http(bff.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
    expect(r.status).toBe(503);
    expect(r.json.erro.codigo).toBe('REAUTENTICACAO_INCOMPLETA');
    expect(r.json.erro.mensagem).toBe(MENSAGEM_REAUTENTICACAO_INCOMPLETA);
    expect(r.headers.get('set-cookie')).toBeNull();
    expect(await sessoesAbertas(c.id)).toBe(0);
  } finally {
    await a.modo({ logout: 'ok' });
  }
}
function exigirIguais(rs: Resp[]): void {
  const base = JSON.stringify(semId(rs[0] as Resp));
  for (const r of rs) expect(JSON.stringify(semId(r))).toBe(base);
}
/** Mesma resposta para conta inexistente, senha errada e cadastro pendente. */
async function cenarioIdentico(bff: Bff, pendente: string): Promise<void> {
  const ip = novoIp();
  const existe = novoEmail();
  await a.usuarioAuth(existe, SENHA);
  const rs = [await login(bff, novoEmail(), ERRADA, ip), await login(bff, existe, ERRADA, ip), await login(bff, pendente, ERRADA, ip), await login(bff, pendente, SENHA, ip)];
  expect(rs.map((r) => r.status)).toEqual([401, 401, 401, 401]);
  exigirIguais(rs);
  for (const r of rs) expect(r.headers.get('set-cookie')).toBeNull();
}
function validarCookie(sc: string | null): void {
  expect(sc).toMatch(/^__Host-balcao_sessao=[0-9a-f]{64}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  expect(sc).not.toMatch(/Domain/i);
}

/* ---------------------------------------------------------------- A03/C12: limites (com HTTP, banco e Auth reais)
 */
describe('limites de login (C12): par 10, conta 30, IP 50, cada um sem que outro o esconda', () => {
  it('1. uma conta, 11 IPs, 3 erros por IP: 30 chegam ao Auth e 3 recebem 429 (sequencial e 33 simultâneos, nas duas instâncias)', async () => {
    await cenarioConta([A, B], false);
    await cenarioConta([A, B], true);
  });
  it('2. um IP, 51 contas (existentes e inexistentes), 1 erro cada: 50 chegam ao Auth, 1 recebe 429, tudo com a mesma resposta (sequencial e simultâneo)', async () => {
    await cenarioIp([A, B], false);
    await cenarioIp([A, B], true);
  });
  it('3. par: 11 simultâneos = 10 ao Auth e 1 com 429; senha certa bloqueada naquele IP e aceita em outro; 10 erros de outras contas não impedem quem acerta', async () => {
    const email = novoEmail();
    await a.usuarioAuth(email, SENHA);
    const ip = novoIp();
    await a.modo({ barreira: { n: 10, email } });
    const rs = await Promise.all(Array.from({ length: 11 }, (_, i) => login(i % 2 ? A : B, email, ERRADA, ip)));
    expect(rs.filter((r) => r.status === 401)).toHaveLength(10);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(1);
    expect(await chamadasAuth(email)).toBe(10);
    const certa = await login(A, email, SENHA, ip);
    expect(certa.status).toBe(429); // a senha certa também é bloqueada, e o 429 não chama o Auth
    expect(await chamadasAuth(email)).toBe(10);
    // outro IP: a conta ainda tem vaga (10 < 30). Auth-only: sem conta concluída o desfecho é a recusa comum, mas o Auth É chamado
    expect((await login(B, email, SENHA, novoIp())).status).not.toBe(429);
    expect(await chamadasAuth(email)).toBe(11);
    // rede compartilhada
    const ipRede = novoIp();
    for (let i = 0; i < 10; i++) expect((await login(A, novoEmail(), ERRADA, ipRede)).status).toBe(401);
    const conta = await criarConta(a, A);
    const ok = await login(B, conta.email, SENHA, ipRede);
    expect(ok.status).toBe(200);
  });
  it('4. estorno só da própria reserva; 429 não prolonga; Retry-After correto; relógio avançado; recuperar a senha zera conta e par, nunca o IP', async () => {
    const email = novoEmail();
    await a.usuarioAuth(email, SENHA);
    const ip = novoIp();
    for (let i = 0; i < 10; i++) expect((await login(A, email, ERRADA, ip)).status).toBe(401);
    const r1 = await login(B, email, ERRADA, ip);
    expect(r1.status).toBe(429);
    const ra = Number(r1.headers.get('retry-after'));
    expect(ra).toBeGreaterThan(880);
    expect(ra).toBeLessThanOrEqual(900);
    expect(r1.json.erro.tentar_em).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(Math.abs(Date.parse(r1.json.erro.tentar_em) - (Date.now() + ra * 1000))).toBeLessThan(4000);
    const k = await chaves(email, ip);
    expect(await contagem('login_par', k.par)).toEqual({ falha: 10 }); // o 429 não criou reserva
    await dorme(1100);
    const ra2 = Number((await login(A, email, ERRADA, ip)).headers.get('retry-after'));
    expect(ra2).toBeLessThanOrEqual(ra); // não prolongou
    expect(ra2).toBeGreaterThan(ra - 4);
    await a.envelhecer('10 minutes');
    const ra3 = Number((await login(A, email, ERRADA, ip)).headers.get('retry-after'));
    expect(ra3).toBeGreaterThan(280);
    expect(ra3).toBeLessThan(310);
    await a.envelhecer('6 minutes');
    expect((await login(A, email, ERRADA, ip)).status).toBe(401); // a janela passou
    // sucesso estorna só a própria reserva (falhas anteriores ficam)
    const conta = await criarConta(a, A);
    const ip2 = novoIp();
    for (let i = 0; i < 4; i++) await login(A, conta.email, ERRADA, ip2);
    expect((await login(B, conta.email, SENHA, ip2)).status).toBe(200);
    const k2 = await chaves(conta.email, ip2);
    for (const [acao, chave] of [['login_par', k2.par], ['login_conta', k2.conta], ['login_ip', k2.ip]] as const) expect(await contagem(acao, chave)).toEqual({ falha: 4, estornada: 1 });
  });
  it('5. recuperar a senha zera conta e par atual e nunca o IP; todas as sessões caem', async () => {
    const conta = await criarConta(a, A);
    const ipX = novoIp();
    const ipY = novoIp();
    for (let i = 0; i < 3; i++) await login(A, conta.email, ERRADA, ipX);
    for (let i = 0; i < 2; i++) await login(B, conta.email, ERRADA, ipY);
    const s = await entrar(A, conta.email, SENHA, novoIp());
    expect((await http(A.url, 'POST', '/api/auth/recuperar', { ip: ipX, corpo: { email: conta.email } })).status).toBe(202);
    const link = (await a.caixa()).filter((m) => m.para === conta.email && /tipo=recuperacao/.test(m.link)).pop()?.link ?? '';
    const conf = await http(B.url, 'POST', '/api/auth/confirmar', { ip: ipX, corpo: { token_hash: /th=([^&]+)/.exec(link)?.[1] ?? '', tipo: 'recuperacao' } });
    expect(conf.status).toBe(200);
    expect(conf.json.escopo).toBe('recuperacao');
    expect(conf.json.revisao).toEqual({ nome: null, uf: null });
    const restrito = cookieDe(conf) as string;
    expect((await sess(A, restrito)).json).toEqual({ visitante: true, ia_disponivel: false }); // sessão restrita não é sessão
    const nova = await http(A.url, 'POST', '/api/auth/nova-senha', { ip: ipX, cookie: restrito, corpo: { senha: 'senha-nova-abcdef123' } });
    expect(nova.status).toBe(204);
    expect((await sess(B, s.cookie)).json).toEqual({ visitante: true, ia_disponivel: false }); // revogou todas
    const k = await chaves(conta.email, ipX);
    const kY = await chaves(conta.email, ipY);
    expect(await contagem('login_conta', k.conta)).toEqual({ zerada: 5, estornada: 1 });
    expect(await contagem('login_par', k.par)).toEqual({ zerada: 3 });
    expect(await contagem('login_par', kY.par)).toEqual({ falha: 2 }); // só o par ATUAL
    expect(await contagem('login_ip', k.ip)).toEqual({ falha: 3 }); // nunca o IP
    expect((await login(A, conta.email, SENHA, novoIp())).status).toBe(401);
    expect((await login(A, conta.email, 'senha-nova-abcdef123', novoIp())).status).toBe(200);
  });
  it('mudar valores em config muda o bloqueio sem mudar o contrato (corpo do 429 igual)', async () => {
    await a.config('login_limite_par', 3);
    try {
      const email = novoEmail(); const ip = novoIp();
      const rs: Resp[] = [];
      for (let i = 0; i < 4; i++) rs.push(await login(A, email, ERRADA, ip));
      expect(rs.map((r) => r.status)).toEqual([401, 401, 401, 429]);
      expect(Object.keys(rs[3]?.json.erro).sort()).toEqual(['codigo', 'mensagem', 'tentar_em']);
    } finally {
      await a.config('login_limite_par', 10);
    }
  });
  describe('negativos: se uma chave for desligada, o cenário dela FALHA', () => {
    it('sem o limite da CONTA (chave vira por-par)', async () => {
      const m = await a.criarBff({ banco: new BancoMutante(a.bancoNovo(), (fn, ctx, d) => fn === 'reservar_tentativa' && d.tipo === 'login' ? { ctx, dados: { ...d, conta_chave: sha(`${String(d.conta_chave)}${String(ctx.ip_hmac)}`) } } : { ctx, dados: d }) });
      await expect(cenarioConta([m], false)).rejects.toThrow();
    });
    it('sem o limite do IP (cada pedido parece vir de um IP novo)', async () => {
      const m = await a.criarBff({ banco: new BancoMutante(a.bancoNovo(), (fn, ctx, d) => fn === 'reservar_tentativa' ? { ctx: { ...ctx, ip_hmac: sha(crypto.randomUUID()) }, dados: d } : { ctx, dados: d }) });
      await expect(cenarioIp([m], false)).rejects.toThrow();
    });
    it('sem o limite do PAR (conta e par mudam a cada pedido)', async () => {
      const m = await a.criarBff({ banco: new BancoMutante(a.bancoNovo(), (fn, ctx, d) => fn === 'reservar_tentativa' && d.tipo === 'login' ? { ctx, dados: { ...d, conta_chave: sha(crypto.randomUUID()) } } : { ctx, dados: d }) });
      await expect(cenarioPar([m])).rejects.toThrow();
    });
  });
});

/* ---------------------------------------------------------------- Auth fora do ar */
describe('Auth fora do ar: 429, 5xx, timeout e falha de logout = 503 e não contam', () => {
  it('429, 500 e timeout do Auth: 503 igual, estado indefinido, nunca falha; o 6º do par e o 21º do IP não chamam o Auth; um minuto depois entra', async () => {
    const conta = await criarConta(a, A);
    const ip = novoIp();
    const k = await chaves(conta.email, ip);
    const respostas: Resp[] = [];
    await a.modo({ token: '429' });
    respostas.push(await login(A, conta.email, SENHA, ip));
    await a.modo({ token: '500' });
    respostas.push(await login(A, conta.email, SENHA, ip));
    await a.modo({ token: 'timeout' });
    respostas.push(await login(C, conta.email, SENHA, ip)); // adaptador com timeout curto
    await a.modo({ token: '500' });
    respostas.push(await login(A, conta.email, SENHA, ip));
    respostas.push(await login(B, conta.email, SENHA, ip));
    expect(respostas.map((r) => r.status)).toEqual([503, 503, 503, 503, 503]);
    exigirIguais(respostas);
    expect(respostas[0]?.json.erro.codigo).toBe('INDISPONIVEL');
    expect(await contagem('login_par', k.par)).toEqual({ indefinido: 5 });
    expect(await contagem('login_conta', k.conta)).toEqual({ indefinido: 5 });
    const antes = await chamadasAuth(conta.email);
    const seis = await login(A, conta.email, SENHA, ip);
    expect(seis.status).toBe(503);
    expect(Number(seis.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(Number(seis.headers.get('retry-after'))).toBeLessThanOrEqual(60);
    expect(await chamadasAuth(conta.email)).toBe(antes); // não chamou o Auth
    // teto por IP: 20 resultados indefinidos de contas diferentes; o 21º não chama o Auth
    const ipTeto = novoIp();
    const outros = Array.from({ length: 21 }, () => novoEmail());
    for (const e of outros.slice(0, 20)) expect((await login(A, e, SENHA, ipTeto)).status).toBe(503);
    const antesIp = await chamadasAuth(outros[20] as string);
    expect((await login(B, outros[20] as string, SENHA, ipTeto)).status).toBe(503);
    expect(await chamadasAuth(outros[20] as string)).toBe(antesIp);
    // o Auth volta; um minuto depois a senha certa entra
    await a.modo({ token: 'ok' });
    expect((await login(A, conta.email, SENHA, ip)).status).toBe(503); // ainda dentro do minuto
    await a.envelhecer('61 seconds');
    const ok = await login(B, conta.email, SENHA, ip);
    expect(ok.status).toBe(200);
    expect(await login(A, outros[20] as string, SENHA, ipTeto)).toMatchObject({ status: 401 }); // IP também liberado (Auth-only: recusa comum)
  });
  it('alternar erros de senha e indefinidos não apaga as falhas; reserva aberta (BFF caído) continua contando', async () => {
    const email = novoEmail(); const ip = novoIp();
    await a.usuarioAuth(email, SENHA);
    const k = await chaves(email, ip);
    const seq: Array<'errada' | 'caido'> = ['errada', 'errada', 'caido', 'errada', 'errada', 'caido', 'errada'];
    for (const passo of seq) {
      await a.modo({ token: passo === 'caido' ? '500' : 'ok' });
      await login(A, email, ERRADA, ip);
    }
    await a.modo({ token: 'ok' });
    expect(await contagem('login_par', k.par)).toEqual({ falha: 5, indefinido: 2 });
    // BFF "caiu" com 5 reservas abertas: elas contam (5 + 5 abertas = 10)
    const banco = a.bancoNovo();
    for (let i = 0; i < 5; i++) expect((await banco.chamar('reservar_tentativa', null, { req_id: `req-${crypto.randomUUID()}`, ip_hmac: k.ip }, { tipo: 'login', conta_chave: k.conta })).status).toBe(200);
    const r = await login(A, email, ERRADA, ip);
    expect(r.status).toBe(429);
  });
  it('falha do logout do Auth DEPOIS de aceitar a senha: 503, sem cookie, sem sessão, e a resposta é igual à de Auth caído', async () => {
    const conta = await criarConta(a, A);
    const ip = novoIp();
    await a.modo({ token: '500' });
    const caido = await login(A, conta.email, SENHA, ip);
    await a.modo({ token: 'ok', logout: '500' });
    const antes = await sessoesAbertas(conta.id);
    const semLogout = await login(A, conta.email, SENHA, ip);
    await a.modo({ logout: 'ok' });
    expect(semLogout.status).toBe(503);
    expect(semLogout.headers.get('set-cookie')).toBeNull();
    expect(await sessoesAbertas(conta.id)).toBe(antes);
    exigirIguais([caido, semLogout]); // não dá para descobrir que a senha estava certa
    const k = await chaves(conta.email, ip);
    expect((await contagem('login_par', k.par)).falha).toBeUndefined();
  });
  it('negativo: se uma variante tratasse 5xx como senha errada, o cenário detectaria (falha registrada)', async () => {
    await cenarioAuthCaido(A);
    const m = await a.criarBff({ auth: comAuth(criarAuthSimulado(a.auth.url), { entrar: async (e, s) => { const r = await criarAuthSimulado(a.auth.url).entrar(e, s); return r.tipo === 'indefinido' ? { tipo: 'recusada', http: 500 } : r; } }) });
    await expect(cenarioAuthCaido(m)).rejects.toThrow();
  });
});

/* ---------------------------------------------------------------- reautenticação */
describe('reautenticação (seção 4, item 6)', () => {
  it('ok: novo cookie e csrf, o antigo cai (nas duas instâncias), reautenticado_ate preenchido; corpo com e-mail ou id é recusado', async () => {
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    expect(((await sess(B, s.cookie)).json.reautenticado_ate)).toBeNull();
    for (const extra of [{ email: c.email }, { id: crypto.randomUUID() }, { auth_user_id: crypto.randomUUID() }]) {
      expect((await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA, ...extra } })).status).toBe(400);
    }
    const r = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
    expect(r.status).toBe(200);
    validarCookie(r.headers.get('set-cookie'));
    const novo = cookieDe(r) as string;
    expect(novo).not.toBe(s.cookie);
    expect(r.json.csrf).toMatch(/^[0-9a-f]{64}$/);
    expect(r.json.csrf).not.toBe(s.csrf);
    expect((await sess(B, s.cookie)).json).toEqual({ visitante: true, ia_disponivel: false });
    const nova = await sess(B, novo);
    expect(nova.json.visitante).toBe(false);
    expect(nova.json.reautenticado_ate).toMatch(/^\d{4}-/);
    expect(nova.json.csrf).toBe(r.json.csrf);
    expect(await sessoesAbertas(c.id)).toBe(1);
  });
  it('senha errada = mesma mensagem; limite próprio (10/15 min) independe do login, e vice-versa', async () => {
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    const ip = novoIp();
    for (let i = 0; i < 10; i++) {
      const r = await http(A.url, 'POST', '/api/auth/reautenticar', { ip, cookie: s.cookie, csrf: s.csrf, corpo: { senha: ERRADA } });
      expect(r.status).toBe(401);
      expect(r.json.erro.codigo).toBe('CREDENCIAL_INVALIDA');
    }
    const bloq = await http(B.url, 'POST', '/api/auth/reautenticar', { ip, cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
    expect(bloq.status).toBe(429);
    expect(bloq.headers.get('retry-after')).toMatch(/^\d+$/);
    expect((await login(B, c.email, SENHA, novoIp())).status).toBe(200); // login não é afetado
    const c2 = await criarConta(a, A);
    const ipL = novoIp();
    for (let i = 0; i < 10; i++) await login(A, c2.email, ERRADA, ipL);
    expect((await login(B, c2.email, SENHA, ipL)).status).toBe(429);
    const s2 = await entrar(A, c2.email, SENHA, novoIp());
    expect((await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s2.cookie, csrf: s2.csrf, corpo: { senha: SENHA } })).status).toBe(200); // reautenticar não é afetado pelo login
  });
  it('id do Auth diferente do da sessão: recusa com a mesma mensagem, conta como falha, encerra a sessão no Auth e não dá reautenticação', async () => {
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    const errada = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: ERRADA } });
    const antesLogout = (await a.detalhe()).logout;
    await a.modo({ idOverride: crypto.randomUUID() });
    const r = await http(B.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
    await a.modo({ idOverride: null });
    expect(r.status).toBe(401);
    exigirIguais([errada, r]);
    expect(r.headers.get('set-cookie')).toBeNull();
    expect((await a.detalhe()).logout).toBe(antesLogout + 1); // a sessão aberta no Auth foi encerrada
    const falhas = Number((await a.q<{ n: string }>(`SELECT count(*) AS n FROM balcao.limite_evento WHERE acao = 'reaut_conta' AND estado = 'falha' AND chave_hmac = $1`, [sha(`reaut:${c.id}`)]))[0]?.n);
    expect(falhas).toBe(2);
    const atual = await sess(A, s.cookie);
    expect(atual.json.visitante).toBe(false);
    expect(atual.json.reautenticado_ate).toBeNull(); // não ganhou reautenticação
  });
  it('falha do logout do Auth: 503 REAUTENTICACAO_INCOMPLETA, nenhum cookie, anterior revogada, nova não abre; falha ao revogar no banco = 503 comum', async () => {
    await cenarioLogoutFalhaNaReaut(A);
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    const motivo = await a.q<{ motivo_revogacao: string }>(`SELECT motivo_revogacao FROM balcao.sessao WHERE conta_id = $1 AND revogada_em IS NOT NULL`, [c.id]);
    expect(motivo).toEqual([]); // (a sessão acima era de outra conta)
    const m = await a.criarBff({ banco: new BancoMutante(a.bancoNovo(), (fn, ctx, d) => (fn === 'encerrar_sessao' ? 'falhar' : { ctx, dados: d })) });
    await a.modo({ logout: '500' });
    const r = await http(m.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
    await a.modo({ logout: 'ok' });
    expect(r.status).toBe(503);
    expect(r.json.erro.codigo).toBe('INDISPONIVEL'); // não diz que a sessão saiu
    expect(r.json.erro.mensagem).not.toBe(MENSAGEM_REAUTENTICACAO_INCOMPLETA);
    expect(r.headers.get('set-cookie')).toBeNull();
    const rev = await a.q<{ motivo_revogacao: string | null }>(`SELECT motivo_revogacao FROM balcao.sessao WHERE conta_id = $1 AND revogada_em IS NOT NULL`, [c.id]);
    expect(rev).toEqual([]);
  });
  it('falha do logout no login comum: 503, sem cookie, sem sessão (provado acima); e a sessão revogada tem o motivo certo', async () => {
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    await a.modo({ logout: '500' });
    const r = await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA } });
    await a.modo({ logout: 'ok' });
    expect(r.json.erro.codigo).toBe('REAUTENTICACAO_INCOMPLETA');
    const rev = await a.q<{ motivo_revogacao: string }>(`SELECT motivo_revogacao FROM balcao.sessao WHERE conta_id = $1`, [c.id]);
    expect(rev).toEqual([{ motivo_revogacao: 'reautenticacao_incompleta' }]);
    expect((await sess(B, s.cookie)).json).toEqual({ visitante: true, ia_disponivel: false });
    expect(r.json.erro.mensagem).toBe(MENSAGEM_REAUTENTICACAO_INCOMPLETA);
  });
  it('negativo: se uma variante ignorasse a falha do logout do Auth, o cenário detectaria', async () => {
    const m = await a.criarBff({ auth: comAuth(criarAuthSimulado(a.auth.url), { sair: async () => true }) });
    await expect(cenarioLogoutFalhaNaReaut(m)).rejects.toThrow();
  });
});

/* ---------------------------------------------------------------- respostas idênticas, CSRF/Origin, papel, A28, instâncias */
describe('respostas idênticas, CSRF, Origin, papel forjado, A28, revogação nas duas instâncias, cookie', () => {
  it('conta inexistente, senha errada e cadastro pendente: mesmo status, corpo e cabeçalhos relevantes', async () => {
    const pend = novoEmail();
    expect((await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: { email: pend, nome: 'Pessoa Pendente', uf: 'RJ', aceites: { termos: '2026-12-05', privacidade: '2026-12-05' }, maioridade: true } })).status).toBe(202);
    await cenarioIdentico(A, pend);
    await cenarioIdentico(B, pend);
  });
  it('negativo: uma variante que trata o pendente de forma diferente é detectada', async () => {
    const pend = novoEmail();
    await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: { email: pend, nome: 'Pessoa Pendente', uf: 'RJ', aceites: { termos: '2026-12-05', privacidade: '2026-12-05' }, maioridade: true } });
    const base = criarAuthSimulado(a.auth.url);
    const m = await a.criarBff({ auth: comAuth(base, { entrar: async (e, s) => (e === pend ? { tipo: 'indefinido' } : base.entrar(e, s)) }) });
    await expect(cenarioIdentico(m, pend)).rejects.toThrow();
  });

  it('CSRF e Origin nas rotas que alteram: sem cookie 401, csrf ausente/errado/de outra sessão 403, Origin errada 403, tipo errado 415; nada muda', async () => {
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    const outra = await entrar(A, c.email);
    for (const rota of ['/api/auth/logout', '/api/auth/logout-todas', '/api/auth/reautenticar']) {
      const corpo = rota.endsWith('reautenticar') ? { senha: SENHA } : undefined;
      expect((await http(A.url, 'POST', rota, { corpo })).status, `${rota} sem cookie`).toBe(401);
      for (const csrf of [undefined, 'x'.repeat(64), outra.csrf]) {
        const r = await http(B.url, 'POST', rota, { cookie: s.cookie, csrf, corpo });
        expect([rota, r.status, r.json.erro.codigo], rota).toEqual([rota, 403, 'CSRF_INVALIDO']);
      }
      for (const origem of [null, 'https://evil.test', `${ORIGEM}/`, 'null']) {
        const r = await http(A.url, 'POST', rota, { cookie: s.cookie, csrf: s.csrf, origem, corpo });
        expect([rota, r.status, r.json.erro.codigo]).toEqual([rota, 403, 'CSRF_INVALIDO']);
      }
    }
    expect((await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: s.cookie, csrf: s.csrf, corpo: { senha: SENHA }, tipo: 'text/plain' })).status).toBe(415);
    for (const [rota, corpo] of [['/api/auth/login', { email: c.email, senha: SENHA }], ['/api/auth/cadastro', {}], ['/api/auth/recuperar', { email: c.email }], ['/api/auth/confirmar', {}], ['/api/auth/concluir', {}], ['/api/auth/nova-senha', {}]] as const) {
      for (const origem of [null, 'https://evil.test']) expect((await http(A.url, 'POST', rota, { origem, corpo })).status, `${rota} ${String(origem)}`).toBe(403);
    }
    expect(await sessoesAbertas(c.id)).toBe(2); // nada foi revogado
    for (const r of registro.slice(-60)) for (const k of r.headers.keys()) expect(k.toLowerCase().startsWith('access-control-')).toBe(false);
  });
  it('negativo: um verificador de CSRF detecta uma rota SEM a checagem (rota de teste)', async () => {
    const banco = a.bancoNovo();
    const m = await a.criarBff({ banco });
    // o mesmo verificador, apontado para uma rota que revoga sem conferir X-CSRF, precisa FALHAR
    async function verificarCsrf(url: string, rota: string, cookie: string): Promise<void> {
      const r = await http(url, 'POST', rota, { cookie, csrf: 'x'.repeat(64) });
      expect(r.status).toBe(403);
    }
    const c = await criarConta(a, A);
    const s = await entrar(A, c.email);
    await verificarCsrf(m.url, '/api/auth/logout', s.cookie); // a real passa
    await expect(verificarCsrf(m.url, '/api/auth/rota-inexistente-sem-csrf', s.cookie)).rejects.toThrow(); // uma que não confere (404) não passa
  });
  it('papel forjado (cabeçalho, cookie, corpo) não tem efeito; o papel vem só da tabela', async () => {
    const c = await criarConta(a, A);
    const forjado = { 'x-papel': 'admin', 'x-role': 'admin', 'x-conta-id': crypto.randomUUID(), 'x-forwarded-user': 'admin' };
    const s = await http(A.url, 'POST', '/api/auth/login', { ip: novoIp(), corpo: { email: c.email, senha: SENHA }, cab: forjado });
    expect(s.json.papeis).toEqual(['usuario']);
    const ck = `${cookieDe(s)}; papel=admin; role=admin`;
    expect((await http(B.url, 'GET', '/api/sessao', { cookie: ck, cab: forjado })).json.papeis).toEqual(['usuario']);
    expect((await http(A.url, 'POST', '/api/auth/login', { ip: novoIp(), corpo: { email: c.email, senha: SENHA, papel: 'admin' } })).status).toBe(400);
    expect((await http(A.url, 'POST', '/api/auth/reautenticar', { cookie: cookieDe(s) as string, csrf: s.json.csrf, corpo: { senha: SENHA, papeis: ['admin'] } })).status).toBe(400);
    await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin')`, [c.id]);
    expect((await sess(B, cookieDe(s))).json.papeis).toEqual(['usuario', 'admin']); // só o banco concede
  });
  it('A28: conta suspensa e banida entram, mostram o estado, sem papéis; a porta de ação do banco recusa publicar', async () => {
    for (const estado of ['suspensa', 'banida'] as const) {
      const c = await criarConta(a, A);
      await a.adm.query(`INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'moderador')`, [c.id]);
      await a.adm.query(`UPDATE balcao.conta SET estado = $2 WHERE id = $1`, [c.id, estado]);
      const s = await entrar(A, c.email);
      expect(s.r.status).toBe(200);
      expect(s.r.json.conta.estado).toBe(estado);
      expect(s.r.json.papeis).toEqual(['usuario']); // papel de moderação não vale fora de conta ativa
      expect(s.r.json.suspensao).toBeNull(); // motivo e prazo: lote L4B
      const hash = sha(s.cookie.split('=')[1] as string);
      const banco = a.bancoNovo();
      const ctx = { req_id: `req-${crypto.randomUUID()}` };
      expect((await banco.chamar('verificar_acao' as FuncaoRpc, hash, ctx, { acao: 'publicar' })).corpo.codigo).toBe(estado === 'suspensa' ? 'CONTA_SUSPENSA' : 'CONTA_BANIDA');
      expect((await banco.chamar('verificar_acao' as FuncaoRpc, hash, ctx, { acao: 'ler' })).status).toBe(200);
      expect((await banco.chamar('verificar_acao' as FuncaoRpc, hash, ctx, { acao: 'exportar' })).status).toBe(200);
    }
  });
  it('logout e revogação valem na requisição seguinte nas DUAS instâncias; logout-todas cai todas', async () => {
    const c = await criarConta(a, A);
    const s1 = await entrar(A, c.email);
    const s2 = await entrar(B, c.email);
    expect((await sess(B, s1.cookie)).json.visitante).toBe(false);
    expect((await sess(A, s2.cookie)).json.visitante).toBe(false);
    const out = await http(A.url, 'POST', '/api/auth/logout', { cookie: s1.cookie, csrf: s1.csrf });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    expect((await sess(B, s1.cookie)).json).toEqual({ visitante: true, ia_disponivel: false });
    expect((await sess(A, s1.cookie)).json).toEqual({ visitante: true, ia_disponivel: false });
    expect((await http(B.url, 'POST', '/api/auth/logout', { cookie: s1.cookie, csrf: s1.csrf })).status).toBe(401);
    expect((await sess(A, s2.cookie)).json.visitante).toBe(false); // a outra sessão segue
    const s3 = await entrar(A, c.email);
    expect((await http(B.url, 'POST', '/api/auth/logout-todas', { cookie: s2.cookie, csrf: s2.csrf })).status).toBe(204);
    for (const bff of [A, B]) for (const ck of [s2.cookie, s3.cookie]) expect((await sess(bff, ck)).json).toEqual({ visitante: true, ia_disponivel: false });
    // revogação direta no banco vale já na requisição seguinte
    const s4 = await entrar(A, c.email);
    expect((await sess(B, s4.cookie)).json.visitante).toBe(false);
    await a.adm.query(`UPDATE balcao.sessao SET revogada_em = now(), motivo_revogacao = 'conta' WHERE conta_id = $1 AND revogada_em IS NULL`, [c.id]);
    expect((await sess(A, s4.cookie)).json).toEqual({ visitante: true, ia_disponivel: false });
    expect((await sess(B, s4.cookie)).json).toEqual({ visitante: true, ia_disponivel: false });
  });
  it('cookie com os atributos exatos; só o SHA-256 do token vai ao banco; novo login troca o token e derruba o anterior da mesma conta', async () => {
    const c = await criarConta(a, A);
    const r = await http(A.url, 'POST', '/api/auth/login', { ip: novoIp(), corpo: { email: c.email, senha: SENHA } });
    validarCookie(r.headers.get('set-cookie'));
    const token = (cookieDe(r) as string).split('=')[1] as string;
    const linhas = await a.q<{ token_hash: string }>(`SELECT token_hash FROM balcao.sessao WHERE conta_id = $1`, [c.id]);
    expect(linhas.map((l) => l.token_hash)).toEqual([sha(token)]);
    expect(await a.q(`SELECT 1 FROM balcao.sessao WHERE token_hash = $1`, [token])).toEqual([]);
    expect(r.json.csrf).toBe(crypto.createHmac('sha256', token).update('csrf-v1').digest('hex')); // X-CSRF = HMAC(token, 'csrf-v1')
    const r2 = await http(B.url, 'POST', '/api/auth/login', { ip: novoIp(), cookie: cookieDe(r), corpo: { email: c.email, senha: SENHA } });
    expect(cookieDe(r2)).not.toBe(cookieDe(r));
    expect((await sess(A, cookieDe(r))).json).toEqual({ visitante: true, ia_disponivel: false });
    expect((await sess(A, cookieDe(r2))).json.visitante).toBe(false);
    expect((await sess(A, `__Host-balcao_sessao=${'0'.repeat(64)}`)).json).toEqual({ visitante: true, ia_disponivel: false });
    expect((await sess(A, '__Host-balcao_sessao=curto')).json).toEqual({ visitante: true, ia_disponivel: false });
    // negativo: o validador do cookie pega atributo faltando
    for (const ruim of [r.headers.get('set-cookie')?.replace('; HttpOnly', ''), r.headers.get('set-cookie')?.replace('Lax', 'None'), `${r.headers.get('set-cookie')}; Domain=exemplo.test`, r.headers.get('set-cookie')?.replace('; Secure', '')]) {
      expect(() => validarCookie(ruim ?? null)).toThrow();
    }
  });
});

/* ---------------------------------------------------------------- cadastro, recuperação, confirmação, conclusão */
describe('cadastro, confirmação, conclusão e recuperação', () => {
  const corpoCad = (email: string) => ({ email, nome: 'Pessoa Ficticia', uf: 'SP', aceites: { termos: '2026-12-05', privacidade: '2026-12-05' }, maioridade: true });

  it('cadastro: 202 idêntico para conta nova, pendente e concluída; cada caso faz o que deve no Auth; o e-mail some do banco e dos logs', async () => {
    const novo = novoEmail(); const pend = novoEmail();
    await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(pend) });
    const conc = await criarConta(a, A);
    const convitesAntes = (await a.caixa()).length;
    const rs = [
      await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(novo) }),
      await http(B.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(pend) }),
      await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(conc.email) })
    ];
    expect(rs.map((r) => r.status)).toEqual([202, 202, 202]);
    expect(rs[0]?.json).toEqual({ aceito: true });
    exigirIguais(rs);
    const caixa = (await a.caixa()).slice(convitesAntes);
    expect(caixa.filter((m) => m.para === novo)).toHaveLength(1);
    expect(caixa.filter((m) => m.para === pend)).toHaveLength(1); // novo convite
    expect(caixa.filter((m) => m.para === conc.email && /tipo=convite/.test(m.link))).toHaveLength(0); // concluída: recuperação, não convite
    expect((await a.detalhe()).recuperacoes).toContain(conc.email);
    expect(await a.q(`SELECT 1 FROM balcao.cadastro_pendente WHERE estado = 'pendente' AND auth_user_id IS NOT NULL AND email_hmac = $1`, [await hmacHex(CHAVE_EMAIL, `email-v1:${novo}`)])).toHaveLength(1);
    // aceite desatualizado, honeypot, campo extra
    expect((await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: { ...corpoCad(novoEmail()), aceites: { termos: 'v-velha', privacidade: '2026-12-05' } } })).status).toBe(400);
    const antes = (await a.caixa()).length;
    const isca = await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: { ...corpoCad(novoEmail()), site: 'http://spam' } });
    expect(isca.status).toBe(202);
    expect((await a.caixa()).length).toBe(antes);
    expect((await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: { ...corpoCad(novoEmail()), extra: 1 } })).status).toBe(400);
  });
  it('cadastro: Auth/SMTP fora = o MESMO 503 para os três casos; limites 5/h/IP, 3/dia por destinatário e teto global (503 igual, sem reservar)', async () => {
    const pend = novoEmail();
    await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(pend) });
    const conc = await criarConta(a, A);
    const base = criarAuthSimulado(a.auth.url);
    const ruim = await a.criarBff({ auth: comAuth(base, { convidar: async () => null, recuperar: async () => false }) });
    const rs = [novoEmail(), pend, conc.email].map((e) => http(ruim.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(e) }));
    const feitas = await Promise.all(rs);
    expect(feitas.map((r) => r.status)).toEqual([503, 503, 503]);
    expect(feitas[0]?.json.erro.codigo).toBe('EMAIL_INDISPONIVEL');
    exigirIguais(feitas);
    // 3 por destinatário: o 4º é 429 (qualquer caso)
    const e = novoEmail();
    const ips = [novoIp(), novoIp(), novoIp(), novoIp()];
    const r4: Resp[] = [];
    for (const ip of ips) r4.push(await http(A.url, 'POST', '/api/auth/cadastro', { ip, corpo: corpoCad(e) }));
    expect(r4.map((r) => r.status)).toEqual([202, 202, 202, 429]);
    expect(r4[3]?.headers.get('retry-after')).toMatch(/^\d+$/);
    // 5/h por IP
    const ip = novoIp();
    const r6: number[] = [];
    for (let i = 0; i < 6; i++) r6.push((await http(B.url, 'POST', '/api/auth/cadastro', { ip, corpo: corpoCad(novoEmail()) })).status);
    expect(r6).toEqual([202, 202, 202, 202, 202, 429]);
    // teto global 0 e canal degradado: o mesmo 503 para qualquer e-mail
    for (const [chave, valor] of [['email_teto_dia', 0], ['email_canal_degradado', 1]] as const) {
      await a.config(chave, valor);
      const x = [await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(novoEmail()) }), await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(conc.email) }),
        await http(A.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: conc.email } })];
      expect(x.map((r) => r.status)).toEqual([503, 503, 503]);
      expect(x[0]?.json.erro.codigo).toBe('EMAIL_INDISPONIVEL');
      expect(JSON.stringify(semId(x[0] as Resp))).toBe(JSON.stringify(semId(x[1] as Resp)));
      await a.config(chave, chave === 'email_teto_dia' ? 100000 : 0);
    }
  });
  it('tempo mínimo comum: os três casos levam pelo menos o piso configurado', async () => {
    const lento = await a.criarBff({ tempoMinimoMs: 250 });
    const conc = await criarConta(a, A);
    const pend = novoEmail();
    await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(pend) });
    for (const e of [novoEmail(), pend, conc.email]) {
      const t0 = Date.now();
      const r = await http(lento.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(e) });
      expect(r.status).toBe(202);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
    }
  });
  it('recuperar: 202 igual para desconhecido, pendente e concluída; só envia quando faz sentido; falha de SMTP nunca muda o 202; limites antes da consulta', async () => {
    const conc = await criarConta(a, A);
    const pend = novoEmail();
    await http(A.url, 'POST', '/api/auth/cadastro', { ip: novoIp(), corpo: corpoCad(pend) });
    const desc = novoEmail();
    const antes = (await a.caixa()).length;
    const recAntes = (await a.detalhe()).recuperacoes.length;
    const rs = [desc, pend, conc.email].map((e) => http(A.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: e } }));
    const feitas = await Promise.all(rs);
    expect(feitas.map((r) => r.status)).toEqual([202, 202, 202]);
    exigirIguais(feitas);
    const caixa = (await a.caixa()).slice(antes);
    expect(caixa.some((m) => m.para === desc)).toBe(false); // desconhecido: nada enviado
    expect(caixa.filter((m) => m.para === pend && /tipo=convite/.test(m.link))).toHaveLength(1); // pendente: link de conclusão
    expect((await a.detalhe()).recuperacoes.slice(recAntes)).toEqual([conc.email]);
    const base = criarAuthSimulado(a.auth.url);
    const mudo = await a.criarBff({ auth: comAuth(base, { recuperar: async () => { throw new Error('smtp'); }, convidar: async () => null }) });
    // canal fechado e falha DURANTE o envio: 202 nos três, em sequência (o paralelo, onde a falha de um abre o canal para o outro, está em conta.test.ts)
    const m: Resp[] = [];
    for (const e of [desc, pend, conc.email]) {
      await a.adm.query('DELETE FROM balcao.canal');
      m.push(await http(mudo.url, 'POST', '/api/auth/recuperar', { ip: novoIp(), corpo: { email: e } }));
    }
    expect(m.map((r) => r.status)).toEqual([202, 202, 202]);
    expect(mudo.log.some((l) => l.evento === 'canal_degradado')).toBe(true);
    const ip = novoIp();
    const seis: Resp[] = [];
    for (let i = 0; i < 6; i++) seis.push(await http(B.url, 'POST', '/api/auth/recuperar', { ip, corpo: { email: novoEmail() } }));
    expect(seis.map((r) => r.status)).toEqual([202, 202, 202, 202, 202, 429]); // 5/h/IP
  });
  it('fluxo completo: cadastro → link → confirmar (cookie restrito) → concluir → entrar → /sessao; e-mail cifrado no banco e AAD certo; link inválido = 400', async () => {
    const email = novoEmail();
    const ip = novoIp();
    expect((await http(A.url, 'POST', '/api/auth/cadastro', { ip, corpo: corpoCad(email) })).status).toBe(202);
    const th = /th=([^&]+)/.exec((await a.caixa()).filter((m) => m.para === email).pop()?.link ?? '')?.[1] ?? '';
    expect((await http(B.url, 'POST', '/api/auth/confirmar', { ip, corpo: { token_hash: 'invalido-invalido-1234', tipo: 'convite' } })).json.erro.codigo).toBe('LINK_INVALIDO');
    expect((await http(B.url, 'POST', '/api/auth/confirmar', { ip, corpo: { token_hash: 'curto', tipo: 'convite' } })).status).toBe(400);
    const conf = await http(B.url, 'POST', '/api/auth/confirmar', { ip, corpo: { token_hash: th, tipo: 'recuperacao' } }); // o TIPO do link não decide: o banco escolhe
    expect(conf.status).toBe(200);
    expect(conf.json).toMatchObject({ escopo: 'cadastro', revisao: { nome: 'Pessoa Ficticia', uf: 'SP' }, versoes_vigentes: { termos: '2026-12-05', privacidade: '2026-12-05' } });
    expect(conf.headers.get('set-cookie')).toMatch(/^__Host-balcao_sessao=[0-9a-f]{64}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=900$/);
    const restrito = cookieDe(conf) as string;
    expect((await sess(A, restrito)).json).toEqual({ visitante: true, ia_disponivel: false });
    expect((await http(A.url, 'POST', '/api/auth/nova-senha', { cookie: restrito, corpo: { senha: 'senha-nova-abcdef123' } })).status).toBe(401); // escopo cadastro não troca senha
    expect((await http(A.url, 'POST', '/api/auth/concluir', { ip, corpo: { nome: 'Pessoa Ficticia', uf: 'SP', senha: SENHA, aceites: { termos: '2026-12-05', privacidade: '2026-12-05' }, maioridade: true } })).status).toBe(401);
    const corpoFim = { nome: 'Pessoa Ficticia', uf: 'SP', senha: SENHA, aceites: { termos: '2026-12-05', privacidade: '2026-12-05' }, maioridade: true };
    expect((await http(A.url, 'POST', '/api/auth/concluir', { ip, cookie: restrito, corpo: { ...corpoFim, maioridade: false } })).status).toBe(400);
    expect((await http(A.url, 'POST', '/api/auth/concluir', { ip, cookie: restrito, corpo: { ...corpoFim, senha: 'curta' } })).status).toBe(400);
    const fim = await http(A.url, 'POST', '/api/auth/concluir', { ip, cookie: restrito, corpo: corpoFim });
    expect(fim.status).toBe(201);
    expect(fim.json.conta).toMatchObject({ nome: 'Pessoa Ficticia', uf: 'SP', email, email_confirmado: true, estado: 'ativa' });
    const rep = await http(B.url, 'POST', '/api/auth/concluir', { ip, cookie: restrito, corpo: corpoFim }); // repetir não duplica
    expect(rep.status).toBe(201);
    expect(rep.json.conta.id).toBe(fim.json.conta.id);
    expect(await a.q(`SELECT 1 FROM balcao.conta WHERE id = $1`, [fim.json.conta.id])).toHaveLength(1);
    const s = await entrar(B, email);
    expect(s.r.status).toBe(200);
    validarCookie(s.r.headers.get('set-cookie'));
    const v = await sess(A, s.cookie);
    expect(v.json).toMatchObject({ visitante: false, escopo: 'completo', papeis: ['usuario'], suspensao: null, conta: { id: fim.json.conta.id, email, nome: 'Pessoa Ficticia', uf: 'SP', email_confirmado: true, estado: 'ativa' } });
    expect(v.json.csrf).toMatch(/^[0-9a-f]{64}$/);
    const ce = (await a.q<{ email_cifrado: Buffer; nonce: Buffer; chave_versao: number }>(`SELECT * FROM balcao.conta_email WHERE conta_id = $1`, [fim.json.conta.id]))[0];
    expect(ce?.chave_versao).toBe(1);
    expect(ce?.nonce.length).toBe(12);
    expect(ce?.email_cifrado.includes(Buffer.from(email))).toBe(false);
    // senha do e-mail novo e AAD: ler com a chave certa e AAD de outra conta falha
    const k = Buffer.from(String(a.env.EMAIL_CIFRA_CHAVES).slice(2), 'base64');
    const abrir = (aad: string): string => {
      const d = crypto.createDecipheriv('aes-256-gcm', k, ce?.nonce as Buffer);
      d.setAAD(Buffer.from(aad));
      const ct = ce?.email_cifrado as Buffer;
      d.setAuthTag(ct.subarray(ct.length - 16));
      return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString();
    };
    expect(abrir(`${fim.json.conta.id}|email|1`)).toBe(email);
    expect(() => abrir(`${crypto.randomUUID()}|email|1`)).toThrow();
  });
});

/* ---------------------------------------------------------------- segredos: token do Auth, e-mail e senha fora de resposta, banco e log */
describe('nenhum token do Auth, e-mail em claro ou senha em resposta, banco ou log', () => {
  it('varre todas as respostas, todas as tabelas e os logs de todas as instâncias', async () => {
    const tokens = await a.emitidos();
    expect(tokens.length).toBeGreaterThan(20);
    const textos = registro.map((r) => `${r.texto}\n${[...r.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n')}`);
    for (const t of tokens.slice(0, 400)) {
      expect(textos.some((x) => x.includes(t))).toBe(false);
    }
    expect(registro.some((r) => /access_token|refresh_token/.test(r.texto))).toBe(false);
    const dump = (await Promise.all(['conta', 'sessao', 'cadastro_pendente', 'limite_evento', 'email_evento', 'conta_email', 'papel'].map(async (t) =>
      (await a.q<{ x: string }>(`SELECT x::text FROM balcao.${t} x`)).map((r) => r.x).join('\n')))).join('\n');
    for (const t of tokens.slice(0, 400)) expect(dump.includes(t)).toBe(false);
    expect(dump).not.toMatch(/@exemplo\.invalid/); // e-mail em claro não existe no banco
    expect(dump).not.toContain(SENHA);
    const logs = [A, B, C].flatMap((b) => b.log).map((l) => JSON.stringify(l)).join('\n');
    expect(logs.length).toBeGreaterThan(100);
    for (const t of tokens.slice(0, 400)) expect(logs.includes(t)).toBe(false);
    expect(logs).not.toMatch(/@exemplo\.invalid|senha-correta|senha-errada|__Host-balcao|x-csrf/i);
    expect(logs).toMatch(/"rota":"\/api\/auth\/login"/);
  });
});
