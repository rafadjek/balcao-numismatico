/**
 * Rotas de sessão e conta (L2B1b, plano 4, 9 e 10.1), exatamente como nos contratos congelados (v2).
 * Banco e Auth entram por portas (portas.ts). Cookie opaco: só o SHA-256 vai ao banco. O token do Auth
 * nunca sai daqui. Papel e estado vêm só do banco; nada do cliente conta.
 */
import type { Hono } from 'hono';
import {
  CODIGOS_ERRO, MENSAGEM_REAUTENTICACAO_INCOMPLETA, NegocioPendenteRevisao, ROTAS_M1, ReautenticacaoOk, Sessao, TrocaEmailConfirmada, ContaResumo,
  ContaPropria, ContatoProprio, Consentimentos, TextoVigente, TipoTexto, Exclusao, Exportacao, FiltrosAlertaBase, LinkExportacao, type CodigoErro
} from '@balcao/shared/contratos';
import type { z } from 'zod';
import type { Env } from './config.ts';
import { bytes, cifrarAes, decifrarAes, hex, hmacHex, sha256Hex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import { ipHmac } from './ip.ts';
import { montarLink } from './midia.ts';
import type { AuthPort, Banco, FuncaoRpc, RespostaRpc } from './portas.ts';
import { TEXTOS } from './textos-legais.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

/** Filtro de alerta na exportação: só as chaves no formato do contrato (o banco aceita, por exemplo, país de 1 letra). Nunca falha. */
function filtrosExportaveis(f: unknown): Record<string, unknown> {
  const forma = FiltrosAlertaBase.shape as Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown } }>;
  const saida: Record<string, unknown> = {};
  if (f && typeof f === 'object') {
    for (const [k, v] of Object.entries(f)) {
      const r = forma[k]?.safeParse(v);
      if (r?.success) saida[k] = r.data;
    }
  }
  return saida;
}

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
  agora?: () => number;
  /** M2: porta da IA injetada (testes). Com ela ou com a chave do Gemini na configuração, a IA pode ser oferecida. */
  iaFixa?: boolean;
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
  LIMITE_ATINGIDO: MSG_LIMITE,
  REAUTENTICACAO_NECESSARIA: 'Confirme sua senha para continuar.',
  CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.',
  CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.',
  EXCLUSAO_EXECUTANDO: 'A exclusão da conta já começou e não pode mais ser cancelada.',
  CSRF_INVALIDO: 'Não foi possível confirmar a requisição.'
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
/** Máscara do telefone: prefixo de dois dígitos, asteriscos e só os 4 últimos dígitos. */
export function mascararTelefone(e164: string): string {
  const dig = e164.replace(/\D/g, '');
  return `+${dig.slice(0, 2)} ${'*'.repeat(Math.max(1, dig.length - 6))} ${dig.slice(-4)}`;
}
/** Máscara do e-mail de contato (C1): duas primeiras letras do nome, asteriscos e o domínio inteiro. */
export function mascararEmail(email: string): string {
  const [nome = '', dominio = ''] = email.split('@');
  return `${nome.slice(0, Math.min(2, Math.max(1, nome.length - 1)))}***@${dominio}`;
}
const mascararContato = (tipo: 'telefone' | 'email', valor: string): string => (tipo === 'email' ? mascararEmail(valor) : mascararTelefone(valor));

function tokenNovo(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}
const cookieSessao = (token: string, maxAge: number): string => `${COOKIE_SESSAO}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const cookieApagado = (): string => `${COOKIE_SESSAO}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;

export function lerCookie(c: Contexto): string | null {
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
  const temChaveIa = (c: Contexto): boolean => Boolean(d.iaFixa || c.get('config').ia);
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

  /** A28: motivo e prazo da sanção, que o banco só devolve na sessão da própria pessoa (sessao_resolver, 0130). */
  function suspensaoDe(v: Record<string, unknown>): { motivo: string; fim: string | null } | null {
    const sancao = v.sancao as { motivo?: string; fim?: string | null } | undefined;
    return sancao && typeof sancao.motivo === 'string' ? { motivo: sancao.motivo, fim: sancao.fim ?? null } : null;
  }

  async function sessaoCompleta(c: Contexto, v: Record<string, unknown>, token: string) {
    const conta = await contaResumo(c, v.conta as Record<string, unknown>);
    const papeis = Array.isArray(v.papeis) ? (v.papeis as string[]) : [];
    // A28: motivo e prazo da sanção só para a própria pessoa (o banco só os devolve para a sessão dela)
    const suspensao = suspensaoDe(v);
    return Sessao.parse({
      visitante: false, conta, suspensao, papeis: ['usuario', ...papeis], escopo: 'completo',
      csrf: await csrfDe(token), reautenticado_ate: (v.reautenticado_ate as string | null) ?? null,
      // M2: só oferece a IA com a chave no servidor e o canal ligado no banco
      ia_disponivel: temChaveIa(c) && v.ia_ligada === true
    });
  }

  /** E-mail em claro da conta da sessão (decifrado). */
  const emailDaConta = async (c: Contexto, v: Record<string, unknown>): Promise<string> => (await contaResumo(c, v.conta as Record<string, unknown>)).email;

  /** Resultado do envio de e-mail: falha abre o canal (estado visível ao painel); sem dado pessoal; nunca derruba a rota. */
  async function canalEmail(c: Contexto, ok: boolean): Promise<void> {
    try {
      await d.banco.chamar('canal_email_resultado', null, { req_id: c.get('reqId') }, ok ? { ok: true } : { ok: false, erro_codigo: 'FALHA_ENVIO' });
    } catch {
      d.log({ evento: 'canal_email_nao_gravado' });
    }
  }

  /** Cifra o e-mail com a chave atual e troca no banco. O endereço novo vem do Auth, já confirmado pelo link. */
  async function confirmarTrocaEmail(c: Contexto, ctx: Record<string, unknown>, userId: string) {
    const k = contas(c);
    const u = await d.auth.usuario(userId);
    if (!u) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    const novo = normalizar(u.email);
    const novoHmac = await hmacHex(k.emailHmacChave, `email-v1:${novo}`);
    const cif = await cifrarAes(k.cifra[k.cifraAtual] as string, novo, `${userId}|email|${k.cifraAtual}`);
    const r = await rpc('email_troca_confirmar', null, ctx, { auth_user_id: userId, novo_hmac: novoHmac, email_cifrado: cif.cifrado, nonce: cif.nonce, chave_versao: k.cifraAtual });
    if (r.status === 400 || r.status === 409) {
      d.log({ evento: 'troca_email_recusada', status: r.status }); // conflito de HMAC: alerta ao admin (varredura da L6B)
      throw new ErroApi('LINK_INVALIDO', MENSAGENS.LINK_INVALIDO as string);
    }
    exigirOk(r, 200);
    // Contrato v2: saída própria e neutra da troca de e-mail (sem cookie, sem e-mail, sem sessão).
    return TrocaEmailConfirmada.parse({ escopo: 'troca_email', confirmado: true });
  }

  // ---------------------------------------------------------------- GET /sessao
  app.get('/api/sessao', async (c) => {
    const token = lerCookie(c);
    // M2: para o visitante, só a chave decide (sem ir ao banco); depois de entrar vale também o canal
    const visitante = Sessao.parse({ visitante: true, ia_disponivel: temChaveIa(c) });
    if (!token) return c.json(visitante);
    const hash = await sha256Hex(bytes(token));
    const r = await rpc('sessao_conta', hash, await ctxDe(c), {});
    if (r.status === 401) return c.json(visitante); // inclusive sessão restrita (cadastro ou recuperação)
    exigirOk(r, 200);
    return c.json(await sessaoCompleta(c, r.corpo, token));
  });

  // ---------------------------------------------------------------- cadastro e recuperação
  async function versoesVigentes(c: Contexto): Promise<{ termos: string; privacidade: string }> {
    const r = exigirOk(await rpc('versoes_vigentes', null, await ctxDe(c)), 200);
    return { termos: texto(r.corpo.termos) as string, privacidade: texto(r.corpo.privacidade) as string };
  }
  async function convidar(c: Contexto, email: string, cadastroId: string, authUserId: string | null): Promise<boolean> {
    const r = await d.auth.convidar(email, d.ipConfiavel(c));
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
    if (caso === 'concluida') enviado = await d.auth.recuperar(email, d.ipConfiavel(c));
    else enviado = await convidar(c, email, texto(cad.corpo.cadastro_id) as string, texto(cad.corpo.auth_user_id) ?? null);
    await canalEmail(c, enviado);
    await dormirAte(inicio);
    if (!enviado) throw new ErroApi('EMAIL_INDISPONIVEL', MSG_EMAIL); // o mesmo 503 para qualquer caso
    return c.json({ aceito: true }, 202);
  });

  /**
   * REGRA do canal de e-mail (recuperação e cadastro): a checagem do canal degradado é feita ANTES de classificar a conta,
   * dentro de `reservar_email`, e vale igual para qualquer e-mail (503 neutro). Depois da classificação, a falha do envio
   * NUNCA muda o 202 da recuperação: ela só abre o canal para os pedidos SEGUINTES. Assim a resposta de um pedido depende
   * apenas do estado do canal quando ele chegou (ordem de chegada), nunca do tipo da conta (desconhecida, pendente ou concluída).
   */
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
      // Falha de envio NUNCA muda o 202 (e-mail desconhecido não envia nada e, por isso, não diz nada sobre o canal).
      let enviado: boolean | null = null;
      if (caso.caso === 'concluida') enviado = await d.auth.recuperar(email, d.ipConfiavel(c));
      else if (caso.caso === 'pendente') enviado = await convidar(c, email, texto(caso.cadastro_id) as string, texto(caso.auth_user_id) ?? null);
      if (enviado !== null) await canalEmail(c, enviado);
    } catch {
      d.log({ evento: 'canal_degradado' });
      await canalEmail(c, false);
    }
    await dormirAte(inicio);
    return c.json({ aceito: true }, 202);
  });

  // ---------------------------------------------------------------- confirmar, concluir, nova senha
  app.post('/api/auth/confirmar', async (c) => {
    const b = corpoValidado(c, corpoDe('POST /auth/confirmar')) as { token_hash: string; tipo: string };
    const ctx = await ctxDe(c);
    exigirOk(await rpc('reservar_confirmacao', null, ctx), 200); // 10 por 15 min por IP, antes de chamar o Auth
    const link = await d.auth.verificarLink(b.token_hash, b.tipo, d.ipConfiavel(c));
    if (link.tipo === 'invalido') throw new ErroApi('LINK_INVALIDO', MENSAGENS.LINK_INVALIDO as string);
    if (link.tipo === 'indisponivel') throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    if (b.tipo === 'troca_email') return c.json(await confirmarTrocaEmail(c, ctx, link.userId), 200);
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

    const a = await d.auth.entrar(email, b.senha, d.ipConfiavel(c));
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

    const a = await d.auth.entrar(email, b.senha, d.ipConfiavel(c));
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

  // ---------------------------------------------------------------- L2B1c: conta, contato, consentimentos, textos, troca de e-mail
  const semConsulta = (c: Contexto): void => {
    if ([...new URL(c.req.url).searchParams.keys()].length > 0) throw new ErroApi('VALIDACAO', MENSAGENS.VALIDACAO as string);
  };
  const contato = (c: Contexto) => {
    const k = c.get('config').contato;
    if (!k) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    return k;
  };

  async function contaPropria(c: Contexto, j: Record<string, unknown>, v: Record<string, unknown>): Promise<z.infer<typeof ContaPropria>> {
    const resumo = await contaResumo(c, j);
    const ct = j.contato as { tipo?: string; cifrado: string; nonce: string; versao: number } | null;
    let proprio: { tipo: 'telefone' | 'email'; mascarado: string } | null = null;
    if (ct) {
      const k = contato(c);
      const tipo = ct.tipo === 'email' ? 'email' : ct.tipo === 'telefone' ? 'telefone' : null;
      const chave = k.cifra[ct.versao];
      const valor = chave && tipo ? await decifrarAes(chave, ct.cifrado, ct.nonce, `${resumo.id}|${tipo}|${ct.versao}`) : null;
      if (!valor || !tipo) {
        d.log({ evento: 'contato_ilegivel' });
        throw new ErroApi('INDISPONIVEL', MSG_INDISP);
      }
      proprio = { tipo, mascarado: mascararContato(tipo, valor) };
    }
    return ContaPropria.parse({ ...resumo, cidade: (j.cidade as string | null) ?? null, criada_em: j.criada_em, contato: proprio, suspensao: suspensaoDe(v) });
  }

  app.get('/api/conta', async (c) => {
    semConsulta(c);
    const s = await sessao(c, { csrf: false });
    const r = exigirOk(await rpc('conta_ler', s.hash, s.ctx), 200);
    return c.json(await contaPropria(c, r.corpo, s.v));
  });

  app.patch('/api/conta', async (c) => {
    const b = corpoValidado(c, corpoDe('PATCH /conta')) as Record<string, unknown>; // nome e cidade passam por validarTextoPublico (A14/A37)
    const s = await sessao(c, { csrf: true });
    const r = exigirOk(await rpc('conta_atualizar', s.hash, s.ctx, b), 200);
    return c.json(await contaPropria(c, r.corpo, s.v));
  });

  app.put('/api/conta/contato', async (c) => {
    const b = corpoValidado(c, corpoDe('PUT /conta/contato')) as
      | { tipo: 'telefone'; telefone: string; consentimento_versao: string }
      | { tipo: 'email'; email: string; consentimento_versao: string };
    const k = contato(c);
    const s = await sessao(c, { csrf: true });
    const id = texto(s.v.conta_id) as string;
    const valor = b.tipo === 'email' ? normalizar(b.email) : b.telefone;
    const cif = await cifrarAes(k.cifra[k.cifraAtual] as string, valor, `${id}|${b.tipo}|${k.cifraAtual}`);
    const hmac = await hmacHex(k.hmac[k.hmacAtual] as string, `${b.tipo}-v1:${valor}`);
    exigirOk(await rpc('contato_definir', s.hash, s.ctx, {
      tipo: b.tipo, cifra: cif.cifrado, nonce: cif.nonce, chave_versao: k.cifraAtual, hmac, hmac_versao: k.hmacAtual, consentimento_versao: b.consentimento_versao
    }), 200); // a reautenticação é exigida pelo banco
    return c.json(ContatoProprio.parse({ tipo: b.tipo, mascarado: mascararContato(b.tipo, valor) }), 200);
  });

  app.delete('/api/conta/contato', async (c) => {
    const s = await sessao(c, { csrf: true });
    exigirOk(await rpc('contato_remover', s.hash, s.ctx), 200);
    return c.body(null, 204);
  });

  app.get('/api/conta/consentimentos', async (c) => {
    semConsulta(c);
    const s = await sessao(c, { csrf: false });
    return c.json(Consentimentos.parse(exigirOk(await rpc('consentimentos_listar', s.hash, s.ctx), 200).corpo));
  });

  app.post('/api/conta/consentimentos', async (c) => {
    const b = corpoValidado(c, corpoDe('POST /conta/consentimentos')) as Record<string, unknown>;
    const s = await sessao(c, { csrf: true });
    return c.json(Consentimentos.parse(exigirOk(await rpc('consentimento_registrar', s.hash, s.ctx, b), 201).corpo), 201);
  });

  app.get('/api/textos/:tipo', async (c) => {
    const tipo = TipoTexto.safeParse(c.req.param('tipo'));
    if (!tipo.success) throw new ErroApi('NAO_ENCONTRADO', MENSAGENS.NAO_ENCONTRADO as string);
    const r = await rpc('texto_vigente', null, await ctxDe(c), { tipo: tipo.data });
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', MENSAGENS.NAO_ENCONTRADO as string);
    exigirOk(r, 200);
    const versao = texto(r.corpo.versao) as string;
    const t = TEXTOS[tipo.data]?.[versao];
    if (!t) throw new ErroApi('INDISPONIVEL', MSG_INDISP); // sem o conteúdo desta versão: falha fechada
    return c.json(TextoVigente.parse({ tipo: tipo.data, versao, vigente_desde: r.corpo.vigente_desde, titulo: t.titulo, conteudo: t.conteudo }));
  });

  // ---------------------------------------------------------------- L6B2: exportação (A35) e exclusão (A36)
  /** Próxima meia-noite de Brasília (UTC-3, sem horário de verão): quando vale o próximo pedido de exportação. */
  const proximoDiaBr = (agoraMs: number): string => {
    const br = new Date(agoraMs - 3 * 3600_000);
    return new Date(Date.UTC(br.getUTCFullYear(), br.getUTCMonth(), br.getUTCDate() + 1, 3)).toISOString().replace(/\.\d{3}Z$/, 'Z');
  };

  app.post('/api/conta/exportacoes', async (c) => {
    semConsulta(c);
    const s = await sessao(c, { csrf: true });
    const r = await rpc('exportacao_criar', s.hash, s.ctx);
    if (r.status === 429) throw new ErroApi('LIMITE_ATINGIDO', MSG_LIMITE, undefined, { tentarEm: proximoDiaBr((d.agora ?? Date.now)()) });
    exigirOk(r, 201);
    return c.json(LinkExportacao.parse({ link: `/api/conta/exportacoes/${texto(r.corpo.token) as string}`, expira_em: r.corpo.expira_em }), 201);
  });

  /**
   * O arquivo guardado no banco não tem e-mail nem telefone (nem cifrados). O perfil sai da conta ATUAL (mesma sessão do dono),
   * com o e-mail e o telefone mascarado decifrados aqui. Fotos: links do dono, que valem 2 min (o arquivo é de dados, não de imagens).
   */
  app.get('/api/conta/exportacoes/:token', async (c) => {
    semConsulta(c);
    const token = c.req.param('token') ?? '';
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new ErroApi('NAO_ENCONTRADO', MENSAGENS.NAO_ENCONTRADO as string);
    const s = await sessao(c, { csrf: false });
    const r = await rpc('exportacao_ler', s.hash, s.ctx, { token });
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', MENSAGENS.NAO_ENCONTRADO as string);
    exigirOk(r, 200);
    const chave = c.get('config').midiaHmac;
    if (!chave) throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    const dados = r.corpo.dados as Record<string, unknown>;
    const perfil = await contaPropria(c, exigirOk(await rpc('conta_ler', s.hash, s.ctx), 200).corpo, s.v);
    const agora = (d.agora ?? Date.now)();
    const anuncios = await Promise.all((dados.anuncios as Array<Record<string, unknown>>).map(async (a) => ({
      ...a,
      fotos: await Promise.all((a.fotos as Array<Record<string, unknown>>).map(async (f) => ({ ...f, url_privada: (await montarLink(chave, f.id as string, '1600', 'd', agora, s.hash)).url })))
    })));
    const arquivo = Exportacao.safeParse({
      gerada_em: r.corpo.gerada_em, perfil, anuncios, interesses: dados.interesses, avaliacoes: dados.avaliacoes, consentimentos: dados.consentimentos,
      // exportação gerada antes da 0242 (vale 24 h) não tem o bloco: nada da IA guardado nela
      ia: dados.ia ?? { usos: [], sugestoes: [] },
      // v12 (0410): exportação gerada antes não tem os blocos
      alertas: ((dados.alertas ?? []) as Array<Record<string, unknown>>).map((a) => ({ ...a, filtros: filtrosExportaveis(a.filtros) })),
      whatsapp: dados.whatsapp ?? null,
      facebook: dados.facebook ?? { posts: [] }
    });
    if (!arquivo.success) {
      d.log({ evento: 'exportacao_fora_do_contrato' });
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    c.header('Content-Disposition', `attachment; filename="balcao-meus-dados-${(r.corpo.gerada_em as string).slice(0, 10)}.json"`);
    return c.json(arquivo.data);
  });

  app.post('/api/conta/exclusao', async (c) => {
    semConsulta(c);
    const s = await sessao(c, { csrf: true });
    const r = await rpc('exclusao_pedir', s.hash, s.ctx);
    // O banco responde REAUTENTICACAO_INCOMPLETA (403) quando falta a senha recente. No contrato esse código é o 503 de
    // "sessão encerrada"; aqui nada foi encerrado: a resposta certa é pedir a senha (REAUTENTICACAO_NECESSARIA).
    if (r.status === 403 && r.corpo.codigo === 'REAUTENTICACAO_INCOMPLETA') throw new ErroApi('REAUTENTICACAO_NECESSARIA', MENSAGENS.REAUTENTICACAO_NECESSARIA as string);
    exigirOk(r, 200);
    return c.json(Exclusao.parse({ executar_em: r.corpo.executar_em }));
  });

  app.delete('/api/conta/exclusao', async (c) => {
    semConsulta(c);
    const s = await sessao(c, { csrf: true });
    // Sem pedido em carência (nunca pedido ou já cancelado): nada a cancelar, mesmo 204 (o contrato não prevê 404 aqui; repetir é seguro).
    exigirOk(await rpc('exclusao_cancelar', s.hash, s.ctx), 204, 404);
    return c.body(null, 204);
  });

  app.post('/api/conta/email', async (c) => {
    const inicio = Date.now();
    const k = contas(c);
    const b = corpoValidado(c, corpoDe('POST /conta/email')) as { novo_email: string; senha: string };
    const s = await sessao(c, { csrf: true });
    exigirOk(await rpc('verificar_acao', s.hash, s.ctx, { acao: 'ler', reautenticacao: true }), 200); // antes de gastar vagas
    // A senha é conferida SEMPRE e ANTES de tudo (também quando o endereço já está em uso: senão a resposta diria isso),
    // dentro do limite de tentativas da reautenticação. Senha errada nunca mexe no canal de e-mail do site.
    const res = exigirOk(await rpc('reservar_tentativa', s.hash, s.ctx, { tipo: 'reautenticacao' }), 200);
    const tentativa = texto(res.corpo.tentativa) as string;
    const concluir = (resultado: string, http?: number) =>
      rpc('concluir_tentativa', null, s.ctx, { tentativa, resultado, ...(http === undefined ? {} : { http_status: http }) }).catch(() => undefined);
    const a = await d.auth.entrar(await emailDaConta(c, s.v), b.senha, d.ipConfiavel(c));
    if (a.tipo === 'recusada') {
      await concluir('falha', a.http);
      throw new ErroApi('CREDENCIAL_INVALIDA', MSG_CREDENCIAL);
    }
    if (a.tipo === 'indefinido') {
      await concluir('indefinido', a.http);
      throw new ErroApi('INDISPONIVEL', MSG_INDISP);
    }
    try {
      if (a.userId !== texto(s.v.auth_user_id)) {
        await concluir('falha');
        throw new ErroApi('CREDENCIAL_INVALIDA', MSG_CREDENCIAL);
      }
      await concluir('sucesso');
      const novo = normalizar(b.novo_email);
      const novoHmac = await hmacHex(k.emailHmacChave, `email-v1:${novo}`);
      exigirOk(await rpc('reservar_email', null, s.ctx, { classe: 'reenvio', email_hmac: novoHmac, vagas: 2 }), 200);
      const p = exigirOk(await rpc('email_troca_pedir', s.hash, s.ctx, { novo_hmac: novoHmac }), 200);
      if (p.corpo.enviar === true) {
        const ok = await d.auth.trocarEmail(a.userId, novo, a.acesso, d.ipConfiavel(c));
        await canalEmail(c, ok);
        if (!ok) {
          await dormirAte(inicio);
          throw new ErroApi('EMAIL_INDISPONIVEL', MSG_EMAIL);
        }
      }
    } finally {
      // A sessão do Auth aberta pela senha termina aqui, em qualquer caminho. Sem confirmação, só registra: a nossa
      // sessão não muda e o token já foi descartado.
      if (!(await d.auth.sair(a.acesso))) d.log({ evento: 'troca_email_sessao_auth_aberta' });
    }
    await dormirAte(inicio); // mesma resposta e tempo com endereço livre, igual ao atual ou já usado
    return c.json({ aceito: true }, 202);
  });
}
