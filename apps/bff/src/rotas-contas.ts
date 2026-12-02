/**
 * Rotas de sessão e conta (L2B1b, plano 4, 9 e 10.1), exatamente como nos contratos v1 congelados.
 * Banco e Auth entram por portas (portas.ts). Cookie opaco: só o SHA-256 vai ao banco. O token do Auth
 * nunca sai daqui. Papel e estado vêm só do banco; nada do cliente conta.
 */
import type { Hono } from 'hono';
import {
  CODIGOS_ERRO, MENSAGEM_REAUTENTICACAO_INCOMPLETA, NegocioPendenteRevisao, ROTAS_M1, ReautenticacaoOk, Sessao, ContaResumo,
  type CodigoErro
} from '@balcao/shared/contratos';
import type { z } from 'zod';
import type { Env } from './config.ts';
import { bytes, cifrarAes, decifrarAes, hex, hmacHex, sha256Hex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import { ipHmac } from './ip.ts';
import type { AuthPort, Banco, FuncaoRpc, RespostaRpc } from './portas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

export const COOKIE_SESSAO = '__Host-balcao_sessao';
const MAX_NORMAL_S = 30 * 24 * 3600;
const MAX_RESTRITA_S = 15 * 60;

export interface DepsContas {
  banco: Banco;
  auth: AuthPort;
  ipConfiavel: IpConfiavel;
  /** Piso de tempo de cadastro e recuperação (mesma duração para todos os casos). Calibrado em R3. */
  tempoMinimoMs: number;
  /** Eventos sem dado pessoal (nunca corpo, cookie, e-mail ou token). */
  log: (e: Record<string, unknown>) => void;
}

const MSG_CREDENCIAL = 'E-mail ou senha incorretos.';
const MSG_INDISP = 'Serviço indisponível. Tente mais tarde.';
const MSG_EMAIL = 'Não foi possível enviar o e-mail agora. Tente mais tarde.';
const MSG_LIMITE = 'Muitas tentativas. Tente novamente mais tarde.';
const MENSAGENS: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.',
  VALIDACAO: 'Dados inválidos. Confira os campos.',
  LINK_INVALIDO: 'Link inválido ou vencido.',
  CADASTRO_EXPIRADO: 'O cadastro expirou. Comece de novo.',
  CREDENCIAL_INVALIDA: MSG_CREDENCIAL,
  CONFLITO: 'Não foi possível concluir. Tente de novo.',
  NAO_ENCONTRADO: 'Não encontrado.',
  INDISPONIVEL: MSG_INDISP,
  EMAIL_INDISPONIVEL: MSG_EMAIL,
  LIMITE_ATINGIDO: MSG_LIMITE
};

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
const corpoDe = (id: string): z.ZodType => {
  const e = ROTAS_M1.find((r) => r.id === id)?.entrada.corpo;
  if (!e) throw new Error(`contrato sem corpo: ${id}`);
  return e;
};
const texto = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const numero = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const normalizar = (email: string): string => email.trim().toLowerCase();

function tokenNovo(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
const cookieSessao = (token: string, maxAge: number): string => `${COOKIE_SESSAO}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const cookieApagado = (): string => `${COOKIE_SESSAO}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;

function lerCookie(c: Contexto): string | null {
  for (const parte of (c.req.header('cookie') ?? '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === COOKIE_SESSAO) {
      const v = parte.slice(i + 1).trim();
      return /^[0-9a-f]{64}$/.test(v) ? v : null;
    }
  }
  return null;
}

/** Erro do envelope do banco → erro da API (sem vazar detalhe). */
function erroDe(r: RespostaRpc): ErroApi {
  const cod = texto(r.corpo.codigo);
  const retryAfter = numero(r.corpo.retry_after);
  const espera = { ...(texto(r.corpo.tentar_em) ? { tentarEm: texto(r.corpo.tentar_em) as string } : {}), ...(retryAfter ? { retryAfter } : {}) };
  if (r.status === 429) return new ErroApi('LIMITE_ATINGIDO', MSG_LIMITE, undefined, espera);
  if (cod && Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) {
    const codigo = cod as CodigoErro;
    return new ErroApi(codigo, MENSAGENS[codigo] ?? MSG_INDISP, undefined, codigo === 'INDISPONIVEL' || codigo === 'EMAIL_INDISPONIVEL' ? espera : undefined);
  }
  return new ErroApi('INDISPONIVEL', MSG_INDISP);
}

export function registrarRotasContas(app: App, d: DepsContas): void {
  const rpc = async (fn: FuncaoRpc, hash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown> = {}): Promise<RespostaRpc> => {
    try {
      return await d.banco.chamar(fn, hash, ctx, dados);
    } catch {
      d.log({ evento: 'banco_indisponivel', fn });
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
  };
  const ctxDe = async (c: Contexto): Promise<Record<string, unknown>> => ({
    req_id: c.get('reqId'),
    ip_hmac: await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave)
  });
  const contas = (c: Contexto) => {
    const k = c.get('config').contas;
    if (!k) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    return k;
  };
  const exigirOk = (r: RespostaRpc, ...ok: number[]): RespostaRpc => {
    if (!ok.includes(r.status)) throw erroDe(r);
    return r;
  };
  const dormirAte = async (inicio: number): Promise<void> => {
    const falta = d.tempoMinimoMs - (Date.now() - inicio);
    if (falta > 0) await new Promise((ok) => setTimeout(ok, falta));
  };

  /** Sessão do cookie (escopo normal por padrão). 401 sem cookie ou sessão inválida; CSRF só se pedido. */
  async function sessao(c: Contexto, o: { csrf: boolean; escopo?: 'normal' | 'recuperacao' | 'cadastro' }) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MENSAGENS.NAO_AUTENTICADO as string);
    const hash = await sha256Hex(bytes(token));
    const ctx = await ctxDe(c);
    const r = await rpc('sessao_conta', hash, ctx, { escopo: o.escopo ?? 'normal' });
    if (r.status === 401) throw new ErroApi('NAO_AUTENTICADO', MENSAGENS.NAO_AUTENTICADO as string);
    exigirOk(r, 200);
    if (o.csrf && !igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', 'Não foi possível confirmar a requisição.');
    return { token, hash, ctx, v: r.corpo };
  }

  async function contaResumo(c: Contexto, conta: Record<string, unknown>): Promise<z.infer<typeof ContaResumo>> {
    const k = contas(c);
    const e = conta.email as { cifrado: string; nonce: string; versao: number } | null;
    const chave = e ? k.cifra[e.versao] : undefined;
    const id = texto(conta.id) as string;
    const email = e && chave ? await decifrarAes(chave, e.cifrado, e.nonce, `${id}|email|${e.versao}`) : null;
    if (!email) {
      d.log({ evento: 'email_ilegivel' });
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    return ContaResumo.parse({ id, nome: conta.nome, uf: conta.uf, email, email_confirmado: conta.email_confirmado === true, estado: conta.estado });
  }

  async function sessaoCompleta(c: Contexto, v: Record<string, unknown>, token: string) {
    const conta = await contaResumo(c, v.conta as Record<string, unknown>);
    const papeis = Array.isArray(v.papeis) ? (v.papeis as string[]) : [];
    return Sessao.parse({
      visitante: false, conta, suspensao: null, papeis: ['usuario', ...papeis], escopo: 'completo',
      csrf: await csrfDe(token), reautenticado_ate: (v.reautenticado_ate as string | null) ?? null
    });
  }

  /** E-mail em claro da conta da sessão (decifrado). */
  const emailDaConta = async (c: Contexto, v: Record<string, unknown>): Promise<string> => (await contaResumo(c, v.conta as Record<string, unknown>)).email;

  // ---------------------------------------------------------------- GET /sessao
  app.get('/api/sessao', async (c) => {
    const token = lerCookie(c);
    if (!token) return c.json(Sessao.parse({ visitante: true }));
    const hash = await sha256Hex(bytes(token));
    const r = await rpc('sessao_conta', hash, await ctxDe(c), {});
    if (r.status === 401) return c.json(Sessao.parse({ visitante: true })); // inclusive sessão restrita (cadastro ou recuperação)
    exigirOk(r, 200);
    return c.json(await sessaoCompleta(c, r.corpo, token));
  });

  // ---------------------------------------------------------------- cadastro e recuperação
  async function versoesVigentes(c: Contexto): Promise<{ termos: string; privacidade: string }> {
    const r = exigirOk(await rpc('versoes_vigentes', null, await ctxDe(c)), 200);
    return { termos: texto(r.corpo.termos) as string, privacidade: texto(r.corpo.privacidade) as string };
  }
  async function convidar(c: Contexto, email: string, cadastroId: string, authUserId: string | null): Promise<boolean> {
    const r = await d.auth.convidar(email);
    if (!r) return false;
    if (authUserId === null) return (await rpc('vincular_auth_cadastro', null, await ctxDe(c), { cadastro_id: cadastroId, auth_user_id: r.userId })).status === 200;
    return true;
  }

  app.post('/api/auth/cadastro', async (c) => {
    const inicio = Date.now();
    const k = contas(c);
    const b = corpoValidado(c, corpoDe('POST /auth/cadastro')) as {
      email: string; nome: string; uf: string; aceites: { termos: string; privacidade: string }; site?: string;
    };
    if (b.site) { // isca para robôs: parece aceito e não faz nada
      await dormirAte(inicio);
      return c.json({ aceito: true }, 202);
    }
    const vig = await versoesVigentes(c);
    if (b.aceites.termos !== vig.termos || b.aceites.privacidade !== vig.privacidade) {
      throw new ErroApi('VALIDACAO', MENSAGENS.VALIDACAO as string, { aceites: 'Versão dos textos desatualizada.' });
    }
    const email = normalizar(b.email);
    const emailHmac = await hmacHex(k.emailHmacChave, `email-v1:${email}`);
    const ctx = await ctxDe(c);
    // limites e canal ANTES de saber se a conta existe
    exigirOk(await rpc('reservar_email', null, ctx, { classe: 'cadastro', email_hmac: emailHmac }), 200);
    const cad = await rpc('iniciar_cadastro', null, ctx, {
      email_hmac: emailHmac, nome: b.nome, uf: b.uf, versao_termos: b.aceites.termos, versao_privacidade: b.aceites.privacidade, aceite: true, maioridade: true
    });
    if (cad.status === 503) throw new ErroApi('EMAIL_INDISPONIVEL', MSG_EMAIL);
    exigirOk(cad, 200);
    const caso = texto(cad.corpo.caso);
    let enviado: boolean;
    if (caso === 'concluida') enviado = await d.auth.recuperar(email);
    else enviado = await convidar(c, email, texto(cad.corpo.cadastro_id) as string, texto(cad.corpo.auth_user_id) ?? null);
    await dormirAte(inicio);
    if (!enviado) throw new ErroApi('EMAIL_INDISPONIVEL', MSG_EMAIL); // o mesmo 503 para qualquer caso
    return c.json({ aceito: true }, 202);
  });

  app.post('/api/auth/recuperar', async (c) => {
    const inicio = Date.now();
    const k = contas(c);
    const b = corpoValidado(c, corpoDe('POST /auth/recuperar')) as { email: string };
    const email = normalizar(b.email);
    const emailHmac = await hmacHex(k.emailHmacChave, `email-v1:${email}`);
    const ctx = await ctxDe(c);
    exigirOk(await rpc('reservar_email', null, ctx, { classe: 'recuperacao', email_hmac: emailHmac }), 200);
    const caso = exigirOk(await rpc('caso_recuperacao', null, ctx, { email_hmac: emailHmac }), 200).corpo;
    try {
      // Falha de envio NUNCA muda o 202 (e-mail desconhecido não envia nada).
      if (caso.caso === 'concluida') await d.auth.recuperar(email);
      else if (caso.caso === 'pendente') await convidar(c, email, texto(caso.cadastro_id) as string, texto(caso.auth_user_id) ?? null);
    } catch {
      d.log({ evento: 'canal_degradado' });
    }
    await dormirAte(inicio);
    return c.json({ aceito: true }, 202);
  });

  // ---------------------------------------------------------------- confirmar, concluir, nova senha
  app.post('/api/auth/confirmar', async (c) => {
    const b = corpoValidado(c, corpoDe('POST /auth/confirmar')) as { token_hash: string; tipo: string };
    const link = await d.auth.verificarLink(b.token_hash, b.tipo);
    if (link.tipo === 'invalido') throw new ErroApi('LINK_INVALIDO', MENSAGENS.LINK_INVALIDO as string);
    if (link.tipo === 'indisponivel') throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    const ctx = await ctxDe(c);
    const token = tokenNovo();
    const hash = await sha256Hex(bytes(token));
    // o BANCO escolhe o escopo (cadastro ou recuperação); o tipo do link não decide
    exigirOk(await rpc('abrir_sessao_restrita', null, ctx, { token_hash: hash, auth_user_id: link.userId }), 201);
    const rev = exigirOk(await rpc('revisao_cadastro', hash, ctx), 200).corpo;
    const vig = await versoesVigentes(c);
    const corpo = NegocioPendenteRevisao.parse({
      escopo: rev.escopo, expira_em: rev.expira_em, revisao: { nome: rev.nome ?? null, uf: rev.uf ?? null }, versoes_vigentes: vig
    });
    c.header('Set-Cookie', cookieSessao(token, MAX_RESTRITA_S));
    return c.json(corpo, 200);
  });

  app.post('/api/auth/concluir', async (c) => {
    const k = contas(c);
    const b = corpoValidado(c, corpoDe('POST /auth/concluir')) as { nome: string; uf: string; senha: string; aceites: { termos: string; privacidade: string } };
    const s = await sessao(c, { csrf: false, escopo: 'cadastro' });
    const vig = await versoesVigentes(c);
    if (b.aceites.termos !== vig.termos || b.aceites.privacidade !== vig.privacidade) {
      throw new ErroApi('VALIDACAO', MENSAGENS.VALIDACAO as string, { aceites: 'Versão dos textos desatualizada.' });
    }
    const authId = texto(s.v.auth_user_id) as string;
    const ini = exigirOk(await rpc('iniciar_conclusao', s.hash, s.ctx, { nome: b.nome, uf: b.uf, aceite: true, maioridade: true }), 200).corpo;
    const operacao = ini.ja_concluido === true ? crypto.randomUUID() : (texto(ini.operacao_id) as string);
    if (ini.ja_concluido !== true) {
      // e-mail cifrado ANTES de a conta nascer; o banco só guarda bytes
      const u = await d.auth.usuario(authId);
      if (!u) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
      const chave = k.cifra[k.cifraAtual] as string;
      const cif = await cifrarAes(chave, normalizar(u.email), `${authId}|email|${k.cifraAtual}`);
      exigirOk(await rpc('gravar_email_cifrado', s.hash, s.ctx, { email_cifrado: cif.cifrado, nonce: cif.nonce, chave_versao: k.cifraAtual }), 200);
      if (!(await d.auth.definirSenha(authId, b.senha))) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    const fim = exigirOk(await rpc('concluir_cadastro', s.hash, s.ctx, { operacao_id: operacao }), 200, 201).corpo;
    const conta = fim.conta as Record<string, unknown>;
    const u = await d.auth.usuario(authId);
    const email = u ? normalizar(u.email) : null;
    if (!email) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    return c.json({ conta: ContaResumo.parse({ id: conta.id, nome: conta.nome, uf: conta.uf, email, email_confirmado: true, estado: conta.estado }) }, 201);
  });

  app.post('/api/auth/nova-senha', async (c) => {
    const k = contas(c);
    const b = corpoValidado(c, corpoDe('POST /auth/nova-senha')) as { senha: string };
    const s = await sessao(c, { csrf: false, escopo: 'recuperacao' });
    const email = await emailDaConta(c, s.v);
    if (!(await d.auth.definirSenha(texto(s.v.auth_user_id) as string, b.senha))) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    const contaChave = await hmacHex(k.emailHmacChave, `login-conta-v1:${normalizar(email)}`);
    exigirOk(await rpc('concluir_recuperacao', s.hash, s.ctx, { conta_chave: contaChave }), 200);
    c.header('Set-Cookie', cookieApagado());
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------- login
  app.post('/api/auth/login', async (c) => {
    const k = contas(c);
    const b = corpoValidado(c, corpoDe('POST /auth/login')) as { email: string; senha: string };
    const email = normalizar(b.email);
    const ctx = await ctxDe(c);
    const contaChave = await hmacHex(k.emailHmacChave, `login-conta-v1:${email}`);
    const res = exigirOk(await rpc('reservar_tentativa', null, ctx, { tipo: 'login', conta_chave: contaChave }), 200); // 429 e 503 saem aqui, sem chamar o Auth
    const tentativa = texto(res.corpo.tentativa) as string;
    const concluir = (resultado: string, http?: number) =>
      rpc('concluir_tentativa', null, ctx, { tentativa, resultado, ...(http === undefined ? {} : { http_status: http }) }).catch(() => undefined);

    const a = await d.auth.entrar(email, b.senha);
    if (a.tipo === 'recusada') {
      await concluir('falha', a.http);
      throw new ErroApi('CREDENCIAL_INVALIDA', MSG_CREDENCIAL);
    }
    if (a.tipo === 'indefinido') {
      await concluir('indefinido', a.http);
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    // senha certa: encerra a sessão do Auth ANTES de abrir a nossa; se falhar, 503 sem cookie nem sessão
    if (!(await d.auth.sair(a.acesso))) {
      await concluir('erro_logout');
      d.log({ evento: 'auth_logout_falhou' });
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    const token = tokenNovo();
    const hash = await sha256Hex(bytes(token));
    const anterior = lerCookie(c);
    const aberta = await rpc('abrir_sessao', anterior ? await sha256Hex(bytes(anterior)) : null, ctx, { token_hash: hash, auth_user_id: a.userId, tentativa });
    if (aberta.status === 401) throw new ErroApi('CREDENCIAL_INVALIDA', MSG_CREDENCIAL); // sem conta concluída: igual à senha errada
    if (aberta.status !== 201) {
      await concluir('indefinido');
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    const v = await rpc('sessao_conta', hash, ctx, {});
    if (v.status !== 200) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    const corpo = await sessaoCompleta(c, v.corpo, token);
    c.header('Set-Cookie', cookieSessao(token, MAX_NORMAL_S));
    return c.json(corpo, 200);
  });

  // ---------------------------------------------------------------- logout
  app.post('/api/auth/logout', async (c) => {
    const s = await sessao(c, { csrf: true });
    exigirOk(await rpc('encerrar_sessao', s.hash, s.ctx, { motivo: 'logout' }), 200);
    c.header('Set-Cookie', cookieApagado());
    return c.body(null, 204);
  });
  app.post('/api/auth/logout-todas', async (c) => {
    const s = await sessao(c, { csrf: true });
    exigirOk(await rpc('revogar_sessoes_da_conta', s.hash, s.ctx, {}), 200);
    c.header('Set-Cookie', cookieApagado());
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------- reautenticação (seção 4, item 6)
  app.post('/api/auth/reautenticar', async (c) => {
    const b = corpoValidado(c, corpoDe('POST /auth/reautenticar')) as { senha: string };
    const s = await sessao(c, { csrf: true });
    const email = await emailDaConta(c, s.v);
    const res = exigirOk(await rpc('reservar_tentativa', s.hash, s.ctx, { tipo: 'reautenticacao' }), 200);
    const tentativa = texto(res.corpo.tentativa) as string;
    const concluir = (resultado: string, http?: number) =>
      rpc('concluir_tentativa', null, s.ctx, { tentativa, resultado, ...(http === undefined ? {} : { http_status: http }) }).catch(() => undefined);

    const a = await d.auth.entrar(email, b.senha);
    if (a.tipo === 'recusada') {
      await concluir('falha', a.http);
      throw new ErroApi('CREDENCIAL_INVALIDA', MSG_CREDENCIAL);
    }
    if (a.tipo === 'indefinido') {
      await concluir('indefinido', a.http);
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    const novo = tokenNovo();
    const novoHash = await sha256Hex(bytes(novo));
    if (a.userId !== texto(s.v.auth_user_id)) {
      // outra pessoa: falha com a mesma mensagem, encerra a sessão aberta no Auth e a atual NÃO ganha reautenticação
      await d.auth.sair(a.acesso);
      await rpc('reautenticar_sessao', s.hash, s.ctx, { tentativa, auth_user_id: a.userId, novo_hash: novoHash }).catch(() => undefined);
      throw new ErroApi('CREDENCIAL_INVALIDA', MSG_CREDENCIAL);
    }
    if (!(await d.auth.sair(a.acesso))) {
      // sem confirmar o estado do Auth: revoga a sessão atual; só então a mensagem especial (e nenhum cookie)
      const rev = await rpc('encerrar_sessao', s.hash, s.ctx, { motivo: 'reautenticacao_incompleta' }).catch(() => null);
      await concluir('erro_logout');
      d.log({ evento: 'reautenticacao_incompleta' });
      if (rev?.status === 200) throw new ErroApi('REAUTENTICACAO_INCOMPLETA', MENSAGEM_REAUTENTICACAO_INCOMPLETA);
      throw new ErroApi('INDISPONIVEL', MSG_INDISP); // revogação não confirmada: não diz que a sessão saiu
    }
    const r = await rpc('reautenticar_sessao', s.hash, s.ctx, { tentativa, auth_user_id: a.userId, novo_hash: novoHash });
    if (r.status !== 200) {
      await concluir('indefinido');
      throw erroDe(r);
    }
    c.header('Set-Cookie', cookieSessao(novo, MAX_NORMAL_S));
    return c.json(ReautenticacaoOk.parse({ reautenticado_ate: r.corpo.reautenticado_ate, csrf: await csrfDe(novo) }), 200);
  });
}
