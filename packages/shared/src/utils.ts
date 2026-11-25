import crypto from 'crypto';

const CODIGO_NUM_REGEX = /#NUM-\d{4,}/i;

export function contemCodigoNum(texto?: string | null): boolean {
  if (!texto) return false;
  return CODIGO_NUM_REGEX.test(texto);
}

export function extrairCodigoNum(texto?: string | null): string | null {
  if (!texto) return null;
  const match = texto.match(/#NUM-(\d{4,})/i);
  return match ? `#NUM-${match[1]}`.toUpperCase() : null;
}

export function calcularCustoMedioUnitario(
  precoTotalCentavos: number | null,
  qtdItens: number
): number | null {
  if (precoTotalCentavos === null || qtdItens <= 0) return null;
  return Math.round(precoTotalCentavos / qtdItens);
}

export function formatarBRL(centavos: number | null | undefined): string {
  if (centavos === null || centavos === undefined) return 'A combinar';
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(centavos / 100);
}

export function gerarLinkWhatsApp(
  telefoneE164: string,
  codigoNum: string,
  tituloAnuncio: string
): string {
  const digits = telefoneE164.replace(/\D/g, '');
  const msg = encodeURIComponent(
    `Olá! Vi seu anúncio ${codigoNum} (${tituloAnuncio}) no Balcão Numismático e tenho interesse.`
  );
  return `https://wa.me/${digits}?text=${msg}`;
}

export function calcularDistanciaHammingHex(hashA: string, hashB: string): number {
  if (!hashA || !hashB || hashA.length !== hashB.length) return Number.MAX_SAFE_INTEGER;
  let dist = 0;
  for (let i = 0; i < hashA.length; i++) {
    const xor = parseInt(hashA[i], 16) ^ parseInt(hashB[i], 16);
    dist += xor.toString(2).replace(/0/g, '').length;
  }
  return dist;
}

export function gerarPHashDeterministico(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}
