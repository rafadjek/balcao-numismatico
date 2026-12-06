/**
 * apiClient único do frontend (plano 15.3). Mesma origem, cookie de sessão, X-CSRF só em memória,
 * entrada e saída validadas pelos contratos congelados, cancelamento por AbortSignal.
 * Este módulo é carregado sob demanda (import dinâmico) pelas telas que falam com a API,
 * para o Zod e os contratos não pesarem na primeira tela.
 */
import './csp-sem-eval'; // precisa vir antes dos esquemas: desliga o JIT do Zod (CSP sem eval)
import {
  EnvelopeErro,
  ROTAS_M1,
  ROTAS_M2_M4,
  type CodigoErro,
  type EnvelopeErroT,
  type Rota,
  type Sessao,
} from '@balcao/shared/contratos';
import type { z } from 'zod';

export type DadosSessao = z.infer<typeof Sessao>;

/** `Retry-After` em segundos (o BFF manda junto do 429/503 com espera): conta no relógio do servidor, não no do aparelho. */
function retryAfter(resp: Response): { retryAfterS?: number } {
  const v = resp.headers.get('retry-after');
  return v && /^\d+$/.test(v.trim()) ? { retryAfterS: Number(v.trim()) } : {};
}

export type ErroApi =
  /** A API respondeu com o envelope de erro da seção 10. O texto a mostrar vem de `erro.mensagem`; a decisão, de `erro.codigo`. */
  | { tipo: 'api'; status: number; codigo: CodigoErro; mensagem: string; campos?: Record<string, string>; tentarEm?: string; retryAfterS?: number; requisicaoId: string }
  /** Falha antes de enviar: o que foi digitado não passa no contrato. Nada saiu do navegador. */
  | { tipo: 'validacao'; mensagem: string; campos: Record<string, string> }
  | { tipo: 'rede'; mensagem: string }
  | { tipo: 'resposta_invalida'; status: number; mensagem: string }
  | { tipo: 'cancelada' };

export type Resposta<T> = { ok: true; status: number; dados: T } | { ok: false; erro: ErroApi };

export interface Opcoes {
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  corpo?: unknown;
  sinal?: AbortSignal;
  /** Para POST que o usuário pode repetir sem duplicar efeito. Use o mesmo valor ao repetir. */
  idempotencyKey?: string;
}

const BASE = '/api';
// M2 (IA por foto) e M3 (alertas e WhatsApp) têm contrato definido; M4 segue esqueleto e fica fora do cliente. Rotas internas (VM) nunca entram.
const rotas = new Map<string, Rota>([...ROTAS_M1, ...ROTAS_M2_M4.filter((r) => (r.marco === 'M2' || r.marco === 'M3') && r.papel !== 'I')].map((r) => [r.id, r]));

/* ---- Estado em memória (nunca em localStorage) ---- */
let csrf: string | null = null;
let sessaoAtual: DadosSessao | null = null;
const ouvintes = new Set<(s: DadosSessao | null) => void>();

export function definirCsrf(valor: string | null) {
  csrf = valor;
}
export function sessaoEmMemoria() {
  return sessaoAtual;
}
export function aoMudarSessao(f: (s: DadosSessao | null) => void) {
  ouvintes.add(f);
  return () => ouvintes.delete(f);
}
function guardarSessao(s: DadosSessao | null) {
  sessaoAtual = s;
  csrf = s && !s.visitante ? s.csrf : null;
  ouvintes.forEach((f) => f(s));
}
/** Uso em testes. */
export function limparEstado() {
  csrf = null;
  sessaoAtual = null;
  ouvintes.clear();
}

function camposDeIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): Record<string, string> {
  const campos: Record<string, string> = {};
  for (const i of issues) {
    const chave = i.path.map(String).join('.') || 'corpo';
    campos[chave] ??= i.message;
  }
  return campos;
}

function montarCaminho(r: Rota, params: Record<string, string>): string {
  return r.caminho.replace(/:([a-zA-Z_]+)/g, (_t, nome: string) => encodeURIComponent(params[nome] ?? ''));
}

async function lerJson(resp: Response): Promise<unknown> {
  try {
    return await resp.json();
  } catch {
    return undefined;
  }
}

interface Interno extends Opcoes {
  jaAtualizouSessao?: boolean;
}

async function executar<T>(rota: Rota, opc: Interno): Promise<Resposta<T>> {
  /* 1. Valida o que sai. */
  const params = rota.entrada.params.safeParse(opc.params ?? {});
  if (!params.success) return { ok: false, erro: { tipo: 'validacao', mensagem: 'Há dados inválidos no endereço.', campos: camposDeIssues(params.error.issues) } };
  const query = rota.entrada.query.safeParse(opc.query ?? {});
  if (!query.success) return { ok: false, erro: { tipo: 'validacao', mensagem: 'Há filtros inválidos.', campos: camposDeIssues(query.error.issues) } };
  let corpo: string | undefined;
  if (rota.entrada.corpo) {
    const c = rota.entrada.corpo.safeParse(opc.corpo ?? {});
    if (!c.success) return { ok: false, erro: { tipo: 'validacao', mensagem: 'Confira os campos destacados.', campos: camposDeIssues(c.error.issues) } };
    corpo = JSON.stringify(c.data);
  }

  /* 2. Monta e envia. */
  const consulta = new URLSearchParams();
  for (const [k, v] of Object.entries((query.data ?? {}) as Record<string, unknown>)) {
    if (v !== undefined && v !== null) consulta.set(k, String(v));
  }
  const url = `${BASE}${montarCaminho(rota, (params.data ?? {}) as Record<string, string>)}${consulta.size ? `?${consulta}` : ''}`;
  const cabecalhos: Record<string, string> = { Accept: 'application/json' };
  if (corpo !== undefined) cabecalhos['Content-Type'] = 'application/json';
  if (rota.csrf === 'token' && csrf) cabecalhos['X-CSRF'] = csrf;
  if (opc.idempotencyKey) cabecalhos['Idempotency-Key'] = opc.idempotencyKey;

  let resp: Response;
  try {
    resp = await fetch(url, { method: rota.metodo, headers: cabecalhos, body: corpo, credentials: 'same-origin', cache: 'no-store', signal: opc.sinal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return { ok: false, erro: { tipo: 'cancelada' } };
    return { ok: false, erro: { tipo: 'rede', mensagem: 'Não deu para falar com o servidor. Confira a conexão e tente de novo.' } };
  }
  return tratar<T>(rota, opc, resp);
}

async function tratar<T>(rota: Rota, opc: Interno, resp: Response): Promise<Resposta<T>> {
  /* 3. Sucesso: valida a saída pelo contrato do status recebido. */
  if (resp.ok) {
    if (resp.status === 204) return { ok: true, status: 204, dados: null as T };
    const esquema = rota.saidas[resp.status];
    const json = await lerJson(resp);
    const lido = esquema?.safeParse(json);
    if (!lido?.success) return { ok: false, erro: { tipo: 'resposta_invalida', status: resp.status, mensagem: 'O servidor respondeu algo que não esperávamos. Tente de novo.' } };
    if (rota.id === 'GET /sessao' || rota.id === 'POST /auth/login') guardarSessao(lido.data as DadosSessao);
    return { ok: true, status: resp.status, dados: lido.data as T };
  }

  /* 4. Erro: envelope da seção 10. */
  const env = EnvelopeErro.safeParse(await lerJson(resp));
  if (!env.success) return { ok: false, erro: { tipo: 'resposta_invalida', status: resp.status, mensagem: 'O servidor não conseguiu responder agora. Tente de novo em instantes.' } };
  const e: EnvelopeErroT = env.data;
  const erro: ErroApi = { tipo: 'api', status: resp.status, codigo: e.erro.codigo, mensagem: e.erro.mensagem, campos: e.erro.campos, tentarEm: e.erro.tentar_em, ...retryAfter(resp), requisicaoId: e.requisicao_id };

  /* 401: atualiza a sessão uma vez. Só GET é repetido; POST/PUT/PATCH/DELETE nunca (podem ter tido efeito). */
  if (resp.status === 401 && !opc.jaAtualizouSessao && rota.id !== 'GET /sessao') {
    const nova = await sessao(opc.sinal);
    if (rota.metodo === 'GET' && nova.ok && !nova.dados.visitante) return executar<T>(rota, { ...opc, jaAtualizouSessao: true });
  }
  /* 409 VERSAO_ALTERADA: a tela decide, buscando a versão atual; este cliente nunca descarta o que foi digitado. */
  return { ok: false, erro };
}

/** Chamada genérica pelo id do contrato, por exemplo `chamar<ListaAnuncios>('GET /anuncios', { query })`. */
export function chamar<T = unknown>(id: string, opc: Opcoes = {}): Promise<Resposta<T>> {
  const rota = rotas.get(id);
  if (!rota) throw new Error(`Rota fora do contrato: ${id}`);
  return executar<T>(rota, opc);
}

/** Sessão atual (visitante ou conta). Guarda o X-CSRF em memória. */
export function sessao(sinal?: AbortSignal): Promise<Resposta<DadosSessao>> {
  return chamar<DadosSessao>('GET /sessao', { sinal });
}

/** Envio de foto: corpo binário; o tamanho e o tipo são conferidos antes de enviar. */
export async function enviarFoto(arquivo: Blob, sinal?: AbortSignal): Promise<Resposta<unknown>> {
  const rota = rotas.get('POST /fotos');
  if (!rota) throw new Error('Rota fora do contrato: POST /fotos');
  const cab: Record<string, string> = { Accept: 'application/json', 'Content-Type': arquivo.type };
  if (csrf) cab['X-CSRF'] = csrf;
  let resp: Response;
  try {
    resp = await fetch(`${BASE}/fotos`, { method: 'POST', headers: cab, body: arquivo, credentials: 'same-origin', cache: 'no-store', signal: sinal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return { ok: false, erro: { tipo: 'cancelada' } };
    return { ok: false, erro: { tipo: 'rede', mensagem: 'Não deu para enviar a foto. Os campos continuam preenchidos; tente de novo.' } };
  }
  return tratar(rota, {}, resp);
}
