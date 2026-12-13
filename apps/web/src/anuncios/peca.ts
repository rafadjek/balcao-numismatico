/**
 * Denominação, ano e conservação escritos no título ("Moeda 2000 réis 1935 SOB"), para os dados da peça e a faixa de mercado (0510). Só lê o que está escrito: sem denominação com unidade, sem ano único ou sem conservação, devolve null.
 */
export interface PecaDoTitulo {
  denominacao: string;
  ano: number;
  conservacao: 'FDC' | 'SOB' | 'MBC' | 'BC';
  pais?: 'Brasil';
}
const DENOMINACAO = /(?<![\d.,/])(\d{1,3}(?:\.\d{3})+|\d{1,6})\s*(r[ée]is|rea(?:l|is)|centavos?|cruzeiros? rea(?:l|is)|cruzeiros?|cruzados? novos?|cruzados?)(?![\p{L}\d])/iu;
const CONSERVACAO: [RegExp, PecaDoTitulo['conservacao']][] = [
  [/(?<![\p{L}\d])(?:FDC|FC|FE|[Ff]lor de [Cc]unho|[Ff]lor de [Ee]stampa)(?![\p{L}\d])/u, 'FDC'],
  [/(?<![\p{L}\d])(?:SOB|[Ss]oberba)(?![\p{L}\d])/u, 'SOB'],
  [/(?<![\p{L}\d])(?:MBC|[Mm]uito [Bb]em [Cc]onservada)(?![\p{L}\d])/u, 'MBC'],
  [/(?<!\p{L})BC(?![\p{L}\d])(?!\s*(?:\d|anos))/u, 'BC'],
];
/** Título em que a sigla pode não ser a conservação da peça: negação, "SOB encomenda", Banco Central. Na dúvida, não preenche. */
const INCERTO = /(?<!\p{L})(?:n[ãa]o|nem|quase|sem|sob (?:encomenda|consulta|medida|reserva|press[ãa]o)|banco central|(?:d[eo]|no|pelo|anos) BC)(?!\p{L})/iu;

export function pecaDoTitulo(titulo: string): PecaDoTitulo | null {
  const d = DENOMINACAO.exec(titulo);
  if (!d || INCERTO.test(titulo)) return null;
  const resto = titulo.replace(d[0], ' ');
  if (DENOMINACAO.test(resto)) return null; // duas denominações: lote ou conjunto
  const anos = new Set(resto.match(/(?<![\d.,/])1[5-9]\d\d(?![\d.,/])|(?<![\d.,/])20[0-4]\d(?![\d.,/])/g) ?? []);
  const notas = CONSERVACAO.filter(([re]) => re.test(resto));
  if (anos.size !== 1 || notas.length !== 1) return null;
  const ano = Number([...anos][0]);
  const unidade = d[2]!.toLowerCase();
  // Réis depois de 1911 e real desde 1994 só existem no Brasil; nos outros casos o título precisa dizer (cruzeiro e cruzado o banco já aceita sem país).
  const brasil = /(?<!\p{L})(?:brasil|imp[ée]rio)(?!\p{L})/iu.test(resto) || (/^r[ée]is/.test(unidade) && ano > 1911) || (/^rea/.test(unidade) && ano >= 1994);
  return { ...(brasil ? { pais: 'Brasil' as const } : {}), denominacao: `${d[1]!.replace(/\./g, '')} ${unidade}`, ano, conservacao: notas[0]![1] };
}
