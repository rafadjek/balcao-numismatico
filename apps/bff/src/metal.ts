/**
 * 0510: cotação da prata e do ouro em reais (AwesomeAPI, grátis e sem chave), para o piso do valor de moedas de metal nobre.
 * Nada do site sai na consulta. Resposta estranha não vira cotação (o banco confere limites e salto de novo).
 */
const URL_METAL = 'https://economia.awesomeapi.com.br/json/last/XAU-BRL,XAG-BRL';
/** Gramas numa onça troy (as duas cotações vêm por onça). */
const ONCA_G = 31.1034768;
const PRAZO_MS = 5000;

export interface OpcoesMetal { base?: string; fetch?: typeof fetch }
export interface CotacaoMetal { prata: number; ouro: number }

const centavosPorGrama = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^\d{1,7}(\.\d{1,10})?$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round((n / ONCA_G) * 10_000) / 100 : null;
};

export async function buscarMetal(o: OpcoesMetal = {}): Promise<CotacaoMetal | null> {
  const r = await (o.fetch ?? fetch)(o.base ?? URL_METAL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PRAZO_MS) });
  if (!r.ok) return null;
  const t = await r.text();
  if (t.length > 5000) return null;
  let j: Record<string, { bid?: unknown } | undefined>;
  try { j = JSON.parse(t) as typeof j; } catch { return null; }
  const prata = centavosPorGrama(j?.XAGBRL?.bid);
  const ouro = centavosPorGrama(j?.XAUBRL?.bid);
  return prata !== null && ouro !== null ? { prata, ouro } : null;
}
