/**
 * 0510: cotação da prata e do ouro em reais, para o piso do valor de moedas de metal nobre. Metal em dólar por onça (gold-api.com) e
 * dólar do Banco Central Europeu (frankfurter.dev): grátis e sem chave. A AwesomeAPI (já em reais) foi testada e limita por endereço:
 * o da Cloudflare é compartilhado e vive em 429. Nada do site sai na consulta. Resposta estranha não vira cotação (o banco confere
 * limites e salto de novo).
 */
const URLS = {
  prata: 'https://api.gold-api.com/price/XAG',
  ouro: 'https://api.gold-api.com/price/XAU',
  dolar: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=BRL'
};
/** Gramas numa onça troy. */
const ONCA_G = 31.1034768;
const PRAZO_MS = 5000;

export interface OpcoesMetal { fetch?: typeof fetch }
export interface CotacaoMetal { prata: number; ouro: number }

async function ler(buscar: typeof fetch, url: string): Promise<Record<string, unknown> | null> {
  const r = await buscar(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PRAZO_MS) });
  if (!r.ok) return null;
  const t = await r.text();
  if (t.length > 5000) return null;
  try { const j: unknown = JSON.parse(t); return j && typeof j === 'object' ? (j as Record<string, unknown>) : null; } catch { return null; }
}
const numero = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && v >= min && v <= max ? v : null);
const metal = (j: Record<string, unknown> | null, simbolo: string, max: number): number | null =>
  j?.symbol === simbolo && j.currency === 'USD' ? numero(j.price, 1, max) : null;

export async function buscarMetal(o: OpcoesMetal = {}): Promise<CotacaoMetal | null> {
  const buscar: typeof fetch = o.fetch ?? ((u, i) => fetch(u, i));
  const [p, a, d] = await Promise.all([ler(buscar, URLS.prata), ler(buscar, URLS.ouro), ler(buscar, URLS.dolar)]);
  const prata = metal(p, 'XAG', 2000);
  const ouro = metal(a, 'XAU', 100_000);
  const dolar = d?.base === 'USD' ? numero((d.rates as { BRL?: unknown } | undefined)?.BRL, 1, 50) : null;
  if (prata === null || ouro === null || dolar === null) return null;
  const centavosPorGrama = (onca: number): number => Math.round(((onca * dolar) / ONCA_G) * 10_000) / 100;
  return { prata: centavosPorGrama(prata), ouro: centavosPorGrama(ouro) };
}
