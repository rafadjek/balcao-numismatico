/**
 * Tipo da peça pelo título (07/12/2026): o anúncio não pergunta mais o tipo. Quando a IA não reconhece a peça, ele sai das palavras
 * do título; sem pista, "outro". Serve à busca por tipo, ao catálogo e às regras de foto (moeda, cédula e selo pedem frente e verso).
 */
export type TipoPecaTitulo = 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outro';

const REGRAS: ReadonlyArray<[TipoPecaTitulo, RegExp]> = [
  ['cedula', /\b(CEDULA|CEDULAS|NOTA|NOTAS|BILHETE|BANKNOTE|PAPEL MOEDA)\b/],
  ['selo', /\b(SELO|SELOS|FILATELIA|STAMP|BLOCO FILATELICO)\b/],
  ['medalha', /\b(MEDALHA|MEDALHAS|MEDALHAO|COMENDA|CONDECORACAO|INSIGNIA|FICHA|TOKEN)\b/],
  ['moeda', /\b(MOEDA|MOEDAS|REIS|REAL|REAIS|CENTAVO|CENTAVOS|CRUZEIRO|CRUZEIROS|CRUZADO|CRUZADOS|PATACA|PATACAO|VINTEM|TOSTAO|DOBRA|PESO|PESOS|CENT|CENTS|DOLLAR|EURO|LIBRA)\b/]
];

export function tipoPeloTitulo(titulo: string): TipoPecaTitulo {
  const t = ` ${titulo.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ')} `;
  for (const [tipo, re] of REGRAS) if (re.test(t)) return tipo;
  return 'outro';
}
