/** Utilidades de criptografia só com Web Crypto (roda no Node e no Worker, sem módulos do Node). */
const enc = new TextEncoder();

export const bytes = (s: string): Uint8Array<ArrayBuffer> => enc.encode(s);

export function hex(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (const x of u) s += x.toString(16).padStart(2, '0');
  return s;
}

export function base64url(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function dobase64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  try {
    const bin = atob(p);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function sha256Hex(dados: Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', dados));
}

const chaveHmac = (chave: string, usos: Array<'sign' | 'verify'>) =>
  crypto.subtle.importKey('raw', bytes(chave), { name: 'HMAC', hash: 'SHA-256' }, false, usos);

export async function hmacHex(chave: string, msg: string): Promise<string> {
  return hex(await crypto.subtle.sign('HMAC', await chaveHmac(chave, ['sign']), bytes(msg)));
}

export async function hmacBase64url(chave: string, msg: string): Promise<string> {
  return base64url(await crypto.subtle.sign('HMAC', await chaveHmac(chave, ['sign']), bytes(msg)));
}

/** Verificação em tempo constante (crypto.subtle.verify). */
export async function verificarHmac(chave: string, msg: string, assinatura: Uint8Array<ArrayBuffer>): Promise<boolean> {
  return crypto.subtle.verify('HMAC', await chaveHmac(chave, ['verify']), assinatura, bytes(msg));
}

/* ---------- AES-256-GCM para o e-mail da conta (plano 9): AAD = conta_id|email|versão ---------- */
export function paraBase64(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}
export function deBase64(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) return null;
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
const chaveAes = (chaveB64: string, uso: Array<'encrypt' | 'decrypt'>) => {
  const raw = deBase64(chaveB64);
  if (!raw || raw.length !== 32) throw new Error('chave de cifra inválida');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, uso);
};
export async function cifrarAes(chaveB64: string, claro: string, aad: string): Promise<{ cifrado: string; nonce: string }> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: bytes(aad), tagLength: 128 }, await chaveAes(chaveB64, ['encrypt']), bytes(claro));
  return { cifrado: paraBase64(new Uint8Array(ct)), nonce: paraBase64(nonce) };
}
export async function decifrarAes(chaveB64: string, cifrado: string, nonce: string, aad: string): Promise<string | null> {
  const ct = deBase64(cifrado);
  const iv = deBase64(nonce);
  if (!ct || !iv || iv.length !== 12) return null;
  try {
    const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: bytes(aad), tagLength: 128 }, await chaveAes(chaveB64, ['decrypt']), ct);
    return new TextDecoder().decode(claro);
  } catch {
    return null;
  }
}
