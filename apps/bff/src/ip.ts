import { hmacHex } from './cripto.ts';

/** Agrupa IPv6 em /64 (plano seção 9); IPv4 fica como está. */
export function normalizarIp(ip: string): string {
  const v = ip.trim().toLowerCase();
  if (!v.includes(':')) return v;
  const sem = v.replace(/%.*$/, '');
  const m = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(sem);
  if (m?.[1]) return m[1];
  const [esq = '', dir = ''] = sem.split('::');
  const a = esq === '' ? [] : esq.split(':');
  const b = sem.includes('::') ? (dir === '' ? [] : dir.split(':')) : [];
  const meio = sem.includes('::') ? Array<string>(Math.max(0, 8 - a.length - b.length)).fill('0') : [];
  const g = [...a, ...meio, ...b].slice(0, 8).map((x) => x.padStart(4, '0'));
  return `${g.slice(0, 4).join(':')}::/64`;
}

/** HMAC do IP com a chave de configuração. O IP puro nunca sai daqui. */
export async function ipHmac(ip: string, chave: string): Promise<string> {
  return hmacHex(chave, `ip-v1:${normalizarIp(ip)}`);
}
