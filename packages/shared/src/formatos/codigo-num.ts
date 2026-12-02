/** Código público do anúncio: `#NUM-` + 4 a 9 dígitos (sequência começa em 1001). Nunca é número com sinal. */
const EXATO = /^#num-(\d{4,9})$/i;
const NO_TEXTO = /(?<![\p{L}\p{N}_#])#num-(\d{4,9})(?![\p{L}\p{N}_])/giu;

export interface CodigoNum {
  codigo: string; // "#NUM-1234"
  numero: number; // 1234, sempre positivo
}

function montar(digitos: string): CodigoNum | null {
  const numero = Number(digitos);
  if (!Number.isSafeInteger(numero) || numero < 1) return null;
  return { codigo: `#NUM-${digitos}`, numero };
}

/** Valida o texto inteiro: só `#NUM-n`, sem espaços nem sinais. */
export function validarCodigoNum(texto: unknown): CodigoNum | null {
  if (typeof texto !== 'string') return null;
  const m = EXATO.exec(texto);
  return m ? montar(m[1]) : null;
}

/** Primeiro código dentro de um texto (mensagem de WhatsApp, por exemplo). */
export function extrairCodigoNum(texto: unknown): CodigoNum | null {
  return extrairTodosCodigosNum(texto)[0] ?? null;
}

export function extrairTodosCodigosNum(texto: unknown): CodigoNum[] {
  if (typeof texto !== 'string') return [];
  const achados: CodigoNum[] = [];
  for (const m of texto.matchAll(NO_TEXTO)) {
    const c = montar(m[1]);
    if (c) achados.push(c);
  }
  return achados;
}

export function contemCodigoNum(texto: unknown): boolean {
  return extrairCodigoNum(texto) !== null;
}

export function formatarCodigoNum(numero: number): string {
  if (!Number.isSafeInteger(numero) || numero < 1000 || numero > 999_999_999) {
    throw new RangeError('Número de anúncio fora da faixa de 4 a 9 dígitos.');
  }
  return `#NUM-${numero}`;
}
