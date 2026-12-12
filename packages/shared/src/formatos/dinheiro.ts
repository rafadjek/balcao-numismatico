/** Dinheiro sempre em centavos inteiros (R8). Sem frete, parcelamento, margem ou lucro. */

export const PRECO_MINIMO_CENTAVOS = 100; // R$ 1,00
export const ROTULO_A_COMBINAR = 'A combinar';

function exigirCentavos(c: number): void {
  if (!Number.isSafeInteger(c) || c < 0) throw new RangeError('Centavos devem ser inteiro não negativo.');
}

/** 123456 -> "R$ 1.234,56" (A44). Não depende de Intl nem do idioma da máquina. */
export function formatarReais(centavos: number): string {
  exigirCentavos(centavos);
  const reais = Math.floor(centavos / 100);
  const cent = String(centavos % 100).padStart(2, '0');
  const milhar = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${milhar},${cent}`;
}

/** Faixa de mercado em reais inteiros: "R$ 73 a R$ 94", ou "a partir de R$ 11.302" quando só há o piso (metal). */
export function formatarFaixa(baixo: number, alto: number | null): string {
  const r = (c: number): string => formatarReais(Math.round(c / 100) * 100).slice(0, -3);
  return alto === null ? `a partir de ${r(baixo)}` : `${r(baixo)} a ${r(alto)}`;
}

/** Preço do anúncio para exibição: valor ou "A combinar". */
export function formatarPreco(centavos: number | null | undefined): string {
  return centavos === null || centavos === undefined ? ROTULO_A_COMBINAR : formatarReais(centavos);
}

/** Lê "R$ 1.234,56", "1234,5", "12" ou "1.234". Devolve centavos ou null se ambíguo ou inválido. */
export function lerReais(entrada: unknown): number | null {
  if (typeof entrada !== 'string' || entrada.length > 30) return null;
  const s = entrada.replace(/^\s*R\$\s*/i, '').trim();
  if (!/^\d[\d.]*(,\d{1,2})?$/.test(s)) return null;
  const [inteiro, frac = ''] = s.split(',');
  if (inteiro.includes('.') && !/^\d{1,3}(\.\d{3})+$/.test(inteiro)) return null;
  const reais = Number(inteiro.replace(/\./g, ''));
  const cent = Number(frac.padEnd(2, '0'));
  const total = reais * 100 + cent;
  return Number.isSafeInteger(total) ? total : null;
}

export type PrecoAnuncio = { tipo: 'valor'; centavos: number } | { tipo: 'a_combinar' };
export type ErroPreco = 'PRECO_INVALIDO' | 'PRECO_ABAIXO_DO_MINIMO';

/** Preço mínimo R$ 1,00 ou "a combinar" (spec seção 11). Zero e negativo são recusados. */
export function validarPreco(
  entrada: { aCombinar: true } | { centavos: unknown }
): { ok: true; preco: PrecoAnuncio } | { ok: false; erro: ErroPreco } {
  if ('aCombinar' in entrada) return { ok: true, preco: { tipo: 'a_combinar' } };
  const c = entrada.centavos;
  if (typeof c !== 'number' || !Number.isSafeInteger(c)) return { ok: false, erro: 'PRECO_INVALIDO' };
  if (c < PRECO_MINIMO_CENTAVOS) return { ok: false, erro: 'PRECO_ABAIXO_DO_MINIMO' };
  return { ok: true, preco: { tipo: 'valor', centavos: c } };
}

export interface PrecoPorPeca {
  centavos: number; // arredondado ao centavo (meio para cima)
  exato: boolean;
  rotulo: string; // "R$ 12,50 por peça (preço total ÷ 2)"
}

/** R7: preço por peça = preço total ÷ quantidade. Cálculo simples e rotulado; nada de custo, margem ou revenda. */
export function precoPorPeca(totalCentavos: number | null, quantidade: number): PrecoPorPeca | null {
  if (totalCentavos === null) return null;
  exigirCentavos(totalCentavos);
  if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 100_000) {
    throw new RangeError('Quantidade do lote deve ser inteiro de 1 a 100000.');
  }
  const centavos = Math.floor((2 * totalCentavos + quantidade) / (2 * quantidade));
  return {
    centavos,
    exato: totalCentavos % quantidade === 0,
    rotulo: `${formatarReais(centavos)} por peça (preço total ÷ ${quantidade})`
  };
}
