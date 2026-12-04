/**
 * Envelope assinado do envio de foto (plano 8, item 3): o BFF assina, a função `processar-foto` confere.
 * HMAC-SHA256 sobre versão, foto_id, tamanho, tipo declarado, horário (±60 s), valor único e os dois tokens de envio
 * do Storage (de uso único, criados pelo BFF para `{foto_id}/1600.webp` e `{foto_id}/480.webp`). Só Web Crypto:
 * roda igual no Worker, no Deno e no Node. A conferência usa `crypto.subtle.verify` (tempo constante).
 * A função é sem estado: o valor único não é lembrado. Repetir um envelope capturado exigiria ler o tráfego TLS
 * entre BFF e Supabase, e os tokens de envio não sobrescrevem arquivo (o 2º envio para o mesmo caminho falha).
 */
export const VERSAO = '1';
export const JANELA_MS = 60_000;
/**
 * Prazo para a função GRAVAR no Storage, contado do horário assinado. Somado aos 15 s de cada envio, fica abaixo dos 60 s
 * que o BFF espera: se o BFF desistir (e apagar a reserva), a função já não grava mais (sem arquivo órfão).
 */
export const PRAZO_GRAVAR_MS = 40_000;
export const dentroDoPrazo = (ts: number, agoraMs: number): boolean => agoraMs - ts <= PRAZO_GRAVAR_MS;

export interface Envelope {
  fotoId: string;
  tamanho: number;
  tipo: string;
  ts: number;
  nonce: string;
  destino1600: string;
  destino480: string;
}

const CAB = {
  v: 'x-foto-v', id: 'x-foto-id', tamanho: 'x-foto-tamanho', tipo: 'x-foto-tipo', ts: 'x-foto-ts', nonce: 'x-foto-nonce',
  d1600: 'x-foto-destino-1600', d480: 'x-foto-destino-480', assinatura: 'x-foto-assinatura'
} as const;
export const CABECALHOS = CAB;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[A-Za-z0-9._-]{1,4096}$/;
const NONCE = /^[0-9a-f]{32}$/;
const TIPO = /^[a-z0-9.+/-]{1,64}$/;
const HEX = /^[0-9a-f]+$/;
const TETO = 8 * 1024 * 1024;

const hex = (u: Uint8Array): string => [...u].map((x) => x.toString(16).padStart(2, '0')).join('');
const desHex = (s: string): Uint8Array<ArrayBuffer> => {
  const o = new Uint8Array(s.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return o;
};

/** Chave em hexadecimal, no mínimo 32 bytes. Chave fora do formato = null (quem chama falha fechado). */
async function chaveHmac(chave: string, uso: 'sign' | 'verify'): Promise<Awaited<ReturnType<typeof crypto.subtle.importKey>> | null> {
  // Recusa também chave trivial (ex.: só zeros): menos de 8 bytes distintos.
  if (chave.length < 64 || chave.length % 2 !== 0 || !HEX.test(chave) || new Set(chave.match(/../g)).size < 8) return null;
  return crypto.subtle.importKey('raw', desHex(chave), { name: 'HMAC', hash: 'SHA-256' }, false, [uso]);
}

function valido(e: Envelope): boolean {
  return UUID.test(e.fotoId) && Number.isInteger(e.tamanho) && e.tamanho >= 1 && e.tamanho <= TETO && TIPO.test(e.tipo)
    && Number.isInteger(e.ts) && e.ts > 0 && NONCE.test(e.nonce) && TOKEN.test(e.destino1600) && TOKEN.test(e.destino480);
}

const mensagem = (e: Envelope): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(['balcao-foto', VERSAO, e.fotoId, e.tamanho, e.tipo, e.ts, e.nonce, e.destino1600, e.destino480].join('\n'));

/** Cabeçalhos assinados para o pedido à função. Lança se a chave ou os dados forem inválidos. */
export async function assinarEnvelope(chave: string, dados: Omit<Envelope, 'ts' | 'nonce'>, agoraMs: number): Promise<Record<string, string>> {
  const e: Envelope = { ...dados, ts: Math.floor(agoraMs), nonce: hex(crypto.getRandomValues(new Uint8Array(16))) };
  if (!valido(e)) throw new Error('envelope inválido');
  const k = await chaveHmac(chave, 'sign');
  if (!k) throw new Error('chave do envelope inválida');
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, mensagem(e)));
  return {
    [CAB.v]: VERSAO, [CAB.id]: e.fotoId, [CAB.tamanho]: String(e.tamanho), [CAB.tipo]: e.tipo, [CAB.ts]: String(e.ts),
    [CAB.nonce]: e.nonce, [CAB.d1600]: e.destino1600, [CAB.d480]: e.destino480, [CAB.assinatura]: hex(sig)
  };
}

/** Confere o envelope: versão, formato de cada campo, horário dentro de ±60 s e assinatura. Qualquer falha = null. */
export async function conferirEnvelope(chave: string, cab: Headers, agoraMs: number): Promise<Envelope | null> {
  const g = (n: string): string => cab.get(n) ?? '';
  if (g(CAB.v) !== VERSAO) return null;
  const tamanho = /^\d{1,8}$/.test(g(CAB.tamanho)) ? Number(g(CAB.tamanho)) : NaN;
  const ts = /^\d{1,15}$/.test(g(CAB.ts)) ? Number(g(CAB.ts)) : NaN;
  const e: Envelope = { fotoId: g(CAB.id), tamanho, tipo: g(CAB.tipo), ts, nonce: g(CAB.nonce), destino1600: g(CAB.d1600), destino480: g(CAB.d480) };
  if (!valido(e) || Math.abs(agoraMs - e.ts) > JANELA_MS) return null;
  const sig = g(CAB.assinatura);
  if (sig.length !== 64 || !HEX.test(sig)) return null;
  const k = await chaveHmac(chave, 'verify');
  if (!k) return null;
  return (await crypto.subtle.verify('HMAC', k, desHex(sig), mensagem(e))) ? e : null;
}
