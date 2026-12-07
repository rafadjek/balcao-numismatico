/**
 * Meu Álbum (0460): quando um anúncio é uma peça que falta na coleção. Regra pura, igual na tela e nos testes.
 * Cada palavra do item do álbum ("1 cruzeiro 1945") precisa aparecer no título do anúncio, sem ligar para acento,
 * maiúscula, plural simples ou palavras de ligação ("de", "do"). Números valem inteiros: "1945" não casa com "19450".
 */
const LIGACAO = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'em', 'com']);

function palavras(texto: string): string[] {
  return texto
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((p) => p && !LIGACAO.has(p))
    .map((p) => (/^[a-z]{4,}s$/.test(p) ? p.slice(0, -1) : p)); // "cruzeiros" = "cruzeiro", "réis" fica (3 letras + s)
}

/** true quando todas as palavras do item aparecem no título. Item vazio (só ligação) nunca casa. */
export function faltaNaColecao(itemAlbum: string, titulo: string): boolean {
  const quer = palavras(itemAlbum);
  if (!quer.length) return false;
  const tem = new Set(palavras(titulo));
  return quer.every((p) => tem.has(p));
}

/** O primeiro item do álbum que casa com o título (para o selo dizer qual), ou null. */
export function itemDoAlbum(itens: readonly string[], titulo: string): string | null {
  for (const i of itens) if (faltaNaColecao(i, titulo)) return i;
  return null;
}
