/**
 * Assinatura das chamadas internas (plano 10): HMAC-SHA256 sobre
 * versão, método, caminho, horário, valor único e SHA-256 do corpo. Só Web Crypto.
 * O BFF confere o mesmo formato em apps/bff/src/interno.ts.
 */
const enc = new TextEncoder();

function base64url(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function hex(b: ArrayBuffer): string {
  let s = '';
  for (const x of new Uint8Array(b)) s += x.toString(16).padStart(2, '0');
  return s;
}

export interface EntradaAssinatura {
  chave: string;
  metodo: string;
  caminho: string;
  corpo: string;
  /** Instante em ms (relógio injetável nos testes). */
  agora: number;
  /** Valor único (base64url, 22 a 64 caracteres). Se omitido, 16 bytes aleatórios. */
  nonce?: string;
}

export async function assinarChamada(e: EntradaAssinatura): Promise<Record<string, string>> {
  const nonce = e.nonce ?? base64url(crypto.getRandomValues(new Uint8Array(16)));
  const horario = new Date(e.agora).toISOString();
  const sha = hex(await crypto.subtle.digest('SHA-256', enc.encode(e.corpo)));
  const msg = ['1', e.metodo.toUpperCase(), e.caminho, horario, nonce, sha].join('\n');
  const k = await crypto.subtle.importKey('raw', enc.encode(e.chave), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const assinatura = base64url(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
  return { 'x-balcao-versao': '1', 'x-balcao-horario': horario, 'x-balcao-nonce': nonce, 'x-balcao-assinatura': assinatura };
}
