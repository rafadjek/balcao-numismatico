/**
 * Assinatura da foto para o A20 (mesma foto do mesmo vendedor em dois anúncios abertos). Calibração: infra/provas/a20-resultado.md.
 * O dHash da imagem inteira não reconhecia recorte e confundia moedas diferentes fotografadas no mesmo fundo; esta assinatura
 * resolve os dois casos medidos:
 *   - cada "quadro" tem 512 bits: pHash de 256 (DCT 32x32, 16x16 de baixa frequência, mediana) do quadro + pHash do MIOLO
 *     do quadro (centro, 40% do lado), onde fica a peça quando ela é pequena num fundo liso;
 *   - a foto guarda o quadro inteiro (o 1º) e os quadros de recortes em ESCALAS x 9 posições (cantos, meios e centro).
 * Distância entre A e B = menor distância entre "inteiro de A x qualquer quadro de B" e "inteiro de B x qualquer quadro de A":
 * pega a mesma foto recortada para os dois lados. Mesma conta no banco: interno.a20_distancia (0210).
 * Código puro (sem Node, Deno ou magick): recebe os pixels em cinza.
 */

export const ASSINATURA_LADO = 256;
export const ASSINATURA_MIOLO = 0.4;
export const ASSINATURA_ESCALAS = [0.94, 0.88, 0.82, 0.76] as const;
/** Quadros por foto: o inteiro + escalas x 9 posições. */
export const ASSINATURA_QUADROS = 1 + ASSINATURA_ESCALAS.length * 9;
/** Caracteres hexadecimais da assinatura (128 por quadro de 512 bits). */
export const ASSINATURA_HEX = ASSINATURA_QUADROS * 128;
/** Até este número de bits diferentes (de 512) é a mesma foto. Calibrado em 04/12/2026 (a20-resultado.md). */
export const LIMITE_FOTO_REPETIDA = 56;   // o banco usa o mesmo valor (interno.a20_limite, 0210; teste em anuncios.test.ts)

type Ret = readonly [number, number, number, number];

/** Média por área de um retângulo (px fracionários) numa grade l x a. */
function amostrar(px: Uint8Array, larg: number, r: Ret, l: number, a: number): Float64Array {
  const [x0, y0, w, h] = r;
  const out = new Float64Array(l * a);
  for (let j = 0; j < a; j++) {
    const ya = y0 + (j * h) / a, yb = y0 + ((j + 1) * h) / a;
    for (let i = 0; i < l; i++) {
      const xa = x0 + (i * w) / l, xb = x0 + ((i + 1) * w) / l;
      let s = 0, n = 0;
      for (let y = Math.floor(ya); y < Math.ceil(yb); y++) {
        const py = Math.min(y + 1, yb) - Math.max(y, ya);
        for (let x = Math.floor(xa); x < Math.ceil(xb); x++) {
          const p = (Math.min(x + 1, xb) - Math.max(x, xa)) * py;
          if (p > 0) { s += px[y * larg + x]! * p; n += p; }
        }
      }
      out[j * l + i] = n ? s / n : 0;
    }
  }
  return out;
}

const COS = Array.from({ length: 16 }, (_, u) => Float64Array.from({ length: 32 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 64)));

/** pHash de 256 bits como 64 caracteres hexadecimais. */
function phash(px: Uint8Array, larg: number, r: Ret): string {
  const p = amostrar(px, larg, r, 32, 32);
  const linhas = new Float64Array(16 * 32);
  for (let y = 0; y < 32; y++) for (let u = 0; u < 16; u++) {
    let s = 0;
    for (let x = 0; x < 32; x++) s += p[y * 32 + x]! * COS[u]![x]!;
    linhas[u * 32 + y] = s;
  }
  const d = new Float64Array(256);
  for (let v = 0; v < 16; v++) for (let u = 0; u < 16; u++) {
    let s = 0;
    for (let y = 0; y < 32; y++) s += linhas[u * 32 + y]! * COS[v]![y]!;
    d[v * 16 + u] = s;
  }
  const med = Float64Array.from(d.subarray(1)).sort()[127]!; // mediana sem o termo constante
  let hex = '';
  for (let i = 0; i < 256; i += 4) hex += (((d[i]! > med ? 8 : 0) | (d[i + 1]! > med ? 4 : 0) | (d[i + 2]! > med ? 2 : 0) | (d[i + 3]! > med ? 1 : 0))).toString(16);
  return hex;
}

const miolo = (r: Ret): Ret => [r[0] + (r[2] * (1 - ASSINATURA_MIOLO)) / 2, r[1] + (r[3] * (1 - ASSINATURA_MIOLO)) / 2, r[2] * ASSINATURA_MIOLO, r[3] * ASSINATURA_MIOLO];

/** Quadros na ordem fixa: o inteiro e, para cada escala, as 9 posições (linha a linha). */
export function quadros(larg: number, alt: number): Ret[] {
  const out: Ret[] = [[0, 0, larg, alt]];
  for (const s of ASSINATURA_ESCALAS) {
    const w = larg * s, h = alt * s;
    for (const fy of [0, 0.5, 1]) for (const fx of [0, 0.5, 1]) out.push([(larg - w) * fx, (alt - h) * fy, w, h]);
  }
  return out;
}

/**
 * Assinatura a partir dos pixels em cinza (1 byte por pixel, linha a linha). O lado maior deve ter ASSINATURA_LADO px
 * (ou menos, se a foto for menor). Devolve ASSINATURA_HEX caracteres hexadecimais.
 */
export function assinaturaDeCinza(px: Uint8Array, larg: number, alt: number): string {
  if (larg < 1 || alt < 1 || px.length !== larg * alt) throw new Error('pixels inválidos');
  return quadros(larg, alt).map((r) => phash(px, larg, r) + phash(px, larg, miolo(r))).join('');
}

const BITS = Uint8Array.from({ length: 16 }, (_, i) => (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1));
function bitsDiferentes(a: string, ia: number, b: string, ib: number): number {
  let n = 0;
  for (let k = 0; k < 128; k++) n += BITS[parseInt(a[ia + k]!, 16) ^ parseInt(b[ib + k]!, 16)]!;
  return n;
}

/** Distância (bits de 512) entre duas assinaturas: igual à interno.a20_distancia do banco. */
export function distanciaAssinaturas(a: string, b: string): number {
  if (a.length !== ASSINATURA_HEX || b.length !== ASSINATURA_HEX) throw new Error('assinatura inválida');
  let m = 512;
  for (let q = 0; q < ASSINATURA_QUADROS; q++) {
    m = Math.min(m, bitsDiferentes(a, 0, b, q * 128), bitsDiferentes(b, 0, a, q * 128));
  }
  return m;
}
