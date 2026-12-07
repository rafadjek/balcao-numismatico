/**
 * Ficha técnica pelo Numista (0480): material, peso e diâmetro da moeda, a partir de país, denominação e ano que a IA (ou o vendedor)
 * deixou no anúncio. Mesma API e mesma tradução de material da ferramenta da loja (apoio/ferramentas/numista/numista.mjs).
 * A chave vai no cabeçalho Numista-API-Key, nunca na URL nem no log. Só vão ao Numista dados de catálogo (nada da pessoa).
 * Na dúvida, NÃO grava: a ficha só vale quando valor e ano batem e todas as candidatas dão o mesmo material, peso e diâmetro.
 */
export const BASE_NUMISTA = 'https://api.numista.com/v3';

export interface OpcoesNumista {
  chave: string;
  base?: string;
  fetch?: typeof fetch;
  /** Tempo total da procura de uma moeda (padrão 15 s); cada pedido espera no máximo 8 s. */
  prazoMs?: number;
}

export interface FichaNumista {
  numista_id: number;
  material?: string;
  peso_g?: number;
  diametro_mm?: number;
}

export type ResultadoNumista =
  | { situacao: 'achado'; consultas: number; ficha: FichaNumista }
  | { situacao: 'nao_achado' | 'erro' | 'cota'; consultas: number };

/** Nome do país como a IA/vendedor escreve (sem acento, minúsculas) -> emissor do Numista. Fora da lista: não procura. */
const EMISSOR: Record<string, string> = {
  brasil: 'bresil', brazil: 'bresil', portugal: 'portugal', argentina: 'argentine', uruguai: 'uruguay', uruguay: 'uruguay',
  paraguai: 'paraguay', chile: 'chili', bolivia: 'bolivie', peru: 'perou', colombia: 'colombie', equador: 'equateur',
  mexico: 'mexique', cuba: 'cuba', 'costa rica': 'costa_rica', panama: 'panama', guatemala: 'guatemala',
  'estados unidos': 'etats-unis', 'estados unidos da america': 'etats-unis', eua: 'etats-unis', usa: 'etats-unis', canada: 'canada',
  espanha: 'espagne', franca: 'france', italia: 'italie', 'reino unido': 'royaume-uni', inglaterra: 'royaume-uni', 'gra-bretanha': 'royaume-uni',
  suica: 'suisse', belgica: 'belgique', holanda: 'pays-bas', 'paises baixos': 'pays-bas', austria: 'autriche', grecia: 'grece',
  irlanda: 'irlande', finlandia: 'finlande', suecia: 'suede', noruega: 'norvege', dinamarca: 'danemark', polonia: 'pologne',
  hungria: 'hongrie', romenia: 'roumanie', croacia: 'croatie', eslovaquia: 'slovaquie', eslovenia: 'slovenie', luxemburgo: 'luxembourg',
  monaco: 'monaco', malta: 'malte', chipre: 'chypre', islandia: 'islande', 'san marino': 'saint-marin', turquia: 'turquie', israel: 'israel',
  japao: 'japon', india: 'inde', filipinas: 'philippines', indonesia: 'indonesie', singapura: 'singapour', 'hong kong': 'hong_kong',
  australia: 'australie', 'nova zelandia': 'nouvelle-zelande', 'africa do sul': 'afrique_du_sud', angola: 'angola', mocambique: 'mozambique',
  'cabo verde': 'cap-vert', egito: 'egypte', marrocos: 'maroc', nigeria: 'nigeria', quenia: 'kenya', 'republica dominicana': 'republique_dominicaine'
};
/** Emissores que no Numista começam num ano (antes disso é outro emissor): fora da faixa, não procura. */
const DESDE: Record<string, number> = { japon: 1868 };

const sem = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export function emissorNumista(pais: string): string | null {
  return EMISSOR[sem(pais)] ?? null;
}

/** Mesma tradução da ferramenta da loja (numista.mjs): o primeiro que casar vence. Fora da lista: sem material (nunca em inglês). */
const METAL: [RegExp, string][] = [[/bimetal/i, 'Bimetálica'], [/alumin(i)?um.?bronze|bronze.?alumin/i, 'Bronze-alumínio'], [/alumin(i)?um.?brass/i, 'Latão-alumínio'],
  [/stainless steel/i, 'Aço inoxidável'], [/steel/i, 'Aço'], [/copper-nickel|cupronickel/i, 'Cuproníquel'], [/nickel brass/i, 'Latão niquelado'], [/brass/i, 'Latão'],
  [/bronze/i, 'Bronze'], [/silver/i, 'Prata'], [/gold/i, 'Ouro'], [/aluminium|aluminum/i, 'Alumínio'], [/copper/i, 'Cobre'], [/nickel/i, 'Níquel'], [/zinc/i, 'Zinco']];
export function materialPt(composicao: string | undefined): string | undefined {
  return composicao ? METAL.find(([re]) => re.test(composicao))?.[1] : undefined;
}

/** Ensaios, mulas, provas e cunhagens de fantasia nunca são "a" moeda do anúncio. */
const FORA = /\b(pattern|mule|essai|trial|proof|restrike|fantasy|token|piedfort|prueba)\b/i;
/** "1 Real (Human Rights)" -> "1 real"; '1 Cent "Lincoln Memorial Cent"' -> "1 cent"; ½ vira 1/2. */
const base = (titulo: string): string => sem(titulo.replace(/½/g, '1/2').replace(/\s*[("“].*$/, ''));
/** Versão de metal nobre no meio das candidatas: muitas opções e alguma de prata/ouro = dúvida de verdade. */
const NOBRE = /\b(silver|gold|platinum|palladium)\b/i;

interface TipoBusca { id: number; title: string; min_year?: number; max_year?: number }
interface TipoFicha { id: number; composition?: { text?: string }; weight?: number; size?: number }

function numeroOk(v: unknown, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? Math.round(v * 100) / 100 : undefined;
}

export async function procurarFicha(o: OpcoesNumista, alvo: { pais: string; denominacao: string; ano: number }): Promise<ResultadoNumista> {
  const emissor = emissorNumista(alvo.pais);
  if (!emissor || alvo.ano < (DESDE[emissor] ?? 0)) return { situacao: 'nao_achado', consultas: 0 };
  const f = o.fetch ?? fetch;
  let consultas = 0;
  const fim = Date.now() + (o.prazoMs ?? 15000);
  const pedir = async (caminho: string, qs: Record<string, string>): Promise<unknown> => {
    const resta = fim - Date.now();
    if (resta < 500) throw new Error('prazo');
    consultas++;
    const r = await f(`${o.base ?? BASE_NUMISTA}${caminho}?${new URLSearchParams({ lang: 'en', ...qs })}`, {
      headers: { 'Numista-API-Key': o.chave, Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(Math.min(8000, resta))
    });
    if (r.status === 429) throw new Error('cota');
    if (!r.ok) throw new Error('http');
    return r.json();
  };
  try {
    const busca = await pedir('/types', { q: alvo.denominacao, issuer: emissor, year: String(alvo.ano), category: 'coin', count: '50' }) as { types?: TipoBusca[] };
    const den = base(alvo.denominacao.replace(/½/g, '1/2'));
    const candidatas = (Array.isArray(busca.types) ? busca.types : []).filter((t) =>
      Number.isInteger(t.id) && typeof t.title === 'string' && !FORA.test(t.title) && base(t.title) === den
      && (t.min_year === undefined || t.min_year <= alvo.ano) && (t.max_year === undefined || t.max_year >= alvo.ano));
    let escolha = candidatas;
    // Muitas candidatas (ex.: 1 real 2014 e as comemorativas da Olimpíada): fica com a comum, se houver uma só e nenhuma for de metal nobre.
    if (escolha.length > 3) {
      const comuns = escolha.filter((t) => !/[("“]/.test(t.title));
      escolha = comuns.length === 1 && !candidatas.some((t) => NOBRE.test(t.title)) ? comuns : [];
    }
    if (escolha.length === 0) return { situacao: 'nao_achado', consultas };
    // A comum (sem parênteses) primeiro: é a que fica com o número do Numista.
    escolha.sort((a, b) => Number(/[("“]/.test(a.title)) - Number(/[("“]/.test(b.title)));
    const fichas: FichaNumista[] = [];
    for (const c of escolha) {
      const t = await pedir(`/types/${c.id}`, {}) as TipoFicha;
      const ficha: FichaNumista = { numista_id: c.id };
      const m = materialPt(t.composition?.text);
      const p = numeroOk(t.weight, 99999);
      const d = numeroOk(t.size, 9999);
      if (m) ficha.material = m;
      if (p) ficha.peso_g = p;
      if (d) ficha.diametro_mm = d;
      fichas.push(ficha);
    }
    const [primeira] = fichas;
    if (!primeira || (!primeira.material && !primeira.peso_g && !primeira.diametro_mm)) return { situacao: 'nao_achado', consultas };
    const igual = fichas.every((x) => x.material === primeira.material && x.peso_g === primeira.peso_g && x.diametro_mm === primeira.diametro_mm);
    return igual ? { situacao: 'achado', consultas, ficha: primeira } : { situacao: 'nao_achado', consultas };
  } catch (e) {
    return { situacao: e instanceof Error && e.message === 'cota' ? 'cota' : 'erro', consultas };
  }
}
