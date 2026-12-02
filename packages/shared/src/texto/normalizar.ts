/**
 * Normalização com mapa de posições. Cada caractere do texto normalizado guarda o
 * intervalo [ini, fim) do texto original (em unidades UTF-16), para que os trechos
 * achados possam ser mostrados e mascarados no texto que o usuário digitou.
 * Passo único e linear. Nenhuma regex aqui tem repetição aninhada.
 */
export interface TextoNormalizado {
  texto: string;
  ini: Int32Array;
  fim: Int32Array;
}

/* eslint-disable no-misleading-character-class, no-control-regex -- classes de caracteres invisiveis e de controle sao o objetivo */
// Invisiveis: soft hyphen, combining grapheme joiner, Mongolian vowel sep, ZW*, marks de direcao,
// separadores de linha/paragrafo, isolates, word joiner e invisiveis matematicos, BOM, tags.
const INVISIVEL =
  /^[\u{AD}\u{34F}\u{61C}\u{115F}\u{1160}\u{17B4}\u{17B5}\u{180B}-\u{180F}\u{200B}-\u{200F}\u{2028}\u{2029}\u{202A}-\u{202E}\u{2060}-\u{206F}\u{3164}\u{FE00}-\u{FE0F}\u{FEFF}\u{FFA0}\u{E0000}-\u{E01EF}]$/u;
const CONTROLE = /^[\u{0}-\u{1F}\u{7F}-\u{9F}]$/u;
/* eslint-enable no-misleading-character-class, no-control-regex */
const ESPACO = /^[\s\u{A0}\u{1680}\u{2000}-\u{200A}\u{202F}\u{205F}\u{3000}]$/u;

// Algarismos de outros sistemas (NFKC já cobre largura total, circulados e matemáticos).
const BLOCOS_DIGITOS = [0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0xed0, 0xf20];

function digitoOutroSistema(cp: number): string | null {
  for (const base of BLOCOS_DIGITOS) {
    if (cp >= base && cp < base + 10) return String(cp - base);
  }
  return null;
}

export function normalizarComMapa(original: string): TextoNormalizado {
  const n = original.length;
  const ini = new Int32Array(n * 4 + 4);
  const fim = new Int32Array(n * 4 + 4);
  let saida = '';
  let tam = 0;
  const empurra = (s: string, a: number, b: number) => {
    for (let k = 0; k < s.length; k++) {
      ini[tam] = a;
      fim[tam] = b;
      tam++;
    }
    saida += s;
  };
  let i = 0;
  while (i < n) {
    const cp = original.codePointAt(i) as number;
    const len = cp > 0xffff ? 2 : 1;
    const ch = original.slice(i, i + len);
    const a = i;
    i += len;
    if (INVISIVEL.test(ch)) continue;
    if (ESPACO.test(ch) || CONTROLE.test(ch)) {
      // \t \n \r e espaços exóticos viram um espaço; controles restantes somem; corridas colapsam.
      if ((cp >= 9 && cp <= 13) || cp === 0x85 || ESPACO.test(ch)) {
        if (saida.length > 0 && saida[saida.length - 1] !== ' ') empurra(' ', a, i);
      }
      continue;
    }
    const outro = digitoOutroSistema(cp);
    if (outro !== null) {
      empurra(outro, a, i);
      continue;
    }
    const p = ch.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    // NFKC pode produzir espaço ou invisível: tratar de novo, caractere a caractere.
    for (const c of p) {
      if (INVISIVEL.test(c)) continue;
      if (ESPACO.test(c)) {
        if (saida.length > 0 && saida[saida.length - 1] !== ' ') empurra(' ', a, i);
        continue;
      }
      empurra(c, a, i);
    }
  }
  return { texto: saida, ini: ini.slice(0, tam), fim: fim.slice(0, tam) };
}

/** Troca trechos achados por `regex` mantendo o mapa (o texto novo herda o intervalo do trecho todo). */
export function substituirComMapa(
  t: TextoNormalizado,
  regex: RegExp,
  troca: string | ((m: RegExpExecArray) => string)
): TextoNormalizado {
  if (!regex.global) throw new Error('regex precisa da flag g');
  regex.lastIndex = 0;
  let saida = '';
  const ini: number[] = [];
  const fim: number[] = [];
  let ultimo = 0;
  const copia = (de: number, ate: number) => {
    saida += t.texto.slice(de, ate);
    for (let k = de; k < ate; k++) {
      ini.push(t.ini[k]);
      fim.push(t.fim[k]);
    }
  };
  let m: RegExpExecArray | null;
  while ((m = regex.exec(t.texto)) !== null) {
    if (m[0].length === 0) {
      regex.lastIndex++;
      continue;
    }
    copia(ultimo, m.index);
    const novo = typeof troca === 'string' ? troca : troca(m);
    const a = t.ini[m.index];
    const b = t.fim[m.index + m[0].length - 1];
    saida += novo;
    for (let k = 0; k < novo.length; k++) {
      ini.push(a);
      fim.push(b);
    }
    ultimo = m.index + m[0].length;
  }
  copia(ultimo, t.texto.length);
  return { texto: saida, ini: Int32Array.from(ini), fim: Int32Array.from(fim) };
}
