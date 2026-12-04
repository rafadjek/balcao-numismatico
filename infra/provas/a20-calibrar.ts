/**
 * A20, 2ª calibração (plano 8, "pHash"): compara estratégias de hash para achar a mesma foto do mesmo vendedor.
 * Uma única leitura por foto: cinza, lado maior de 192 px (como sai da foto já reduzida). O resto é JS puro.
 * Estratégias:
 *   dInteira  dHash 256 da imagem inteira (o atual; reprovado com recorte);
 *   pInteira  pHash 256 (DCT 32x32, 16x16 de baixa frequência, mediana) da imagem inteira;
 *   dRecortes / pRecortes  a mesma foto guarda também os hashes de recortes (escalas x 9 posições). A distância entre A e B
 *            é a menor entre "inteira de A x recortes de B" e "recortes de A x inteira de B": pega recorte para os dois lados.
 * Pares IGUAIS: cada foto contra ela recodificada (JPEG q55), reduzida (50%), clareada (+12%), recortada 6% e 12% em volta
 * e recortada 8% só de dois lados (assimétrica). Pares DIFERENTES: todas as combinações entre fotos diferentes.
 * Fotos públicas do Wikimedia Commons em D:\Temp (nada vai para o Git).
 * Uso: node infra/provas/a20-calibrar.ts <pasta>   → D:\Temp\balcao-a20\calibracao.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AlphaAction, ColorSpace, ImageMagick, MagickColor, MagickFormat, MagickGeometry, Percentage } from '@imagemagick/magick-wasm';
import { iniciarMagick } from '../../packages/foto/src/processar.ts';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PASTA = process.argv[2] ?? '';
if (!PASTA) throw new Error('uso: node infra/provas/a20-calibrar.ts <pasta>');
await iniciarMagick(new Uint8Array(fs.readFileSync(path.join(RAIZ, 'node_modules', '@imagemagick', 'magick-wasm', 'dist', 'x86', 'magick.wasm'))));

const ESCALAS = (process.argv[3] ?? '0.97,0.94,0.91,0.88,0.85,0.82,0.79,0.76').split(',').map(Number);
const LADO = Number(process.argv[4] ?? 256);
const MIOLO = Number(process.argv[5] ?? 0.4);

interface Cinza { l: number; a: number; px: Float64Array }
/** Média por área de um retângulo (em px fracionários) para uma grade lxa. */
function amostrar(g: Cinza, x0: number, y0: number, w: number, h: number, l: number, a: number): Float64Array {
  const out = new Float64Array(l * a);
  for (let j = 0; j < a; j++) for (let i = 0; i < l; i++) {
    const xa = x0 + (i * w) / l, xb = x0 + ((i + 1) * w) / l, ya = y0 + (j * h) / a, yb = y0 + ((j + 1) * h) / a;
    let s = 0, n = 0;
    for (let y = Math.floor(ya); y < Math.ceil(yb); y++) for (let x = Math.floor(xa); x < Math.ceil(xb); x++) {
      const p = (Math.min(x + 1, xb) - Math.max(x, xa)) * (Math.min(y + 1, yb) - Math.max(y, ya));
      if (p > 0) { s += g.px[y * g.l + x]! * p; n += p; }
    }
    out[j * l + i] = n ? s / n : 0;
  }
  return out;
}
const paraHex = (bits: number[]) => { let s = ''; for (let i = 0; i < bits.length; i += 4) s += ((bits[i]! << 3) | (bits[i + 1]! << 2) | (bits[i + 2]! << 1) | bits[i + 3]!).toString(16); return s; };
function dHash(g: Cinza, r: Ret): string {
  const p = amostrar(g, r[0], r[1], r[2], r[3], 17, 16);
  const bits: number[] = [];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) bits.push(p[y * 17 + x]! > p[y * 17 + x + 1]! ? 1 : 0);
  return paraHex(bits);
}
const K = Number(process.env.A20_K ?? 16);
const COS = Array.from({ length: K }, (_, u) => Array.from({ length: 32 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 64)));
function pHash(g: Cinza, r: Ret): string {
  const p = amostrar(g, r[0], r[1], r[2], r[3], 32, 32);
  const linhas = new Float64Array(K * 32); // DCT nas linhas (16 frequências) e depois nas colunas
  for (let y = 0; y < 32; y++) for (let u = 0; u < K; u++) { let s = 0; for (let x = 0; x < 32; x++) s += p[y * 32 + x]! * COS[u]![x]!; linhas[u * 32 + y] = s; }
  const d: number[] = [];
  for (let v = 0; v < K; v++) for (let u = 0; u < K; u++) { let s = 0; for (let y = 0; y < 32; y++) s += linhas[u * 32 + y]! * COS[v]![y]!; d.push(s); }
  const sem0 = d.slice(1).sort((a, b) => a - b);
  const med = sem0[Math.floor(sem0.length / 2)]!;
  return paraHex(d.map((x) => (x > med ? 1 : 0)));
}
type Ret = [number, number, number, number];
function recortes(g: Cinza): Ret[] {
  const out: Ret[] = [];
  for (const s of ESCALAS) {
    const w = g.l * s, h = g.a * s;
    for (const fy of [0, 0.5, 1]) for (const fx of [0, 0.5, 1]) out.push([(g.l - w) * fx, (g.a - h) * fy, w, h]);
  }
  return out;
}

function lerCinza(bytes: Uint8Array): Cinza {
  return ImageMagick.read(bytes, (img) => {
    img.autoOrient();
    if (img.colorSpace !== ColorSpace.sRGB) img.colorSpace = ColorSpace.sRGB;
    if (img.hasAlpha) { img.backgroundColor = new MagickColor('white'); img.alpha(AlphaAction.Remove); }
    const f = Math.min(1, LADO / Math.max(img.width, img.height));
    img.resize(Math.max(1, Math.round(img.width * f)), Math.max(1, Math.round(img.height * f)));
    img.grayscale();
    const l = img.width, a = img.height;
    const b = img.getPixels((p) => p.toByteArray(0, 0, l, a, 'R'))!;
    return { l, a, px: Float64Array.from(b) };
  });
}

interface Hashes { d: string; p: string; c: string; dR: string[]; pR: string[]; cR: string[] }
/** Miolo: o centro do retângulo (MIOLO do lado), onde fica a peça quando ela é pequena no fundo liso. */
const miolo = (r: Ret): Ret => [r[0] + (r[2] * (1 - MIOLO)) / 2, r[1] + (r[3] * (1 - MIOLO)) / 2, r[2] * MIOLO, r[3] * MIOLO];
function hashes(bytes: Uint8Array): Hashes {
  const g = lerCinza(bytes);
  const toda: Ret = [0, 0, g.l, g.a];
  const rs = recortes(g);
  return {
    d: dHash(g, toda), p: pHash(g, toda), c: pHash(g, miolo(toda)),
    dR: rs.map((r) => dHash(g, r)), pR: rs.map((r) => pHash(g, r)), cR: rs.map((r) => pHash(g, miolo(r)))
  };
}
const bitsDif = (a: string, b: string): number => {
  let n = 0;
  for (let i = 0; i < a.length; i++) { let x = parseInt(a[i] as string, 16) ^ parseInt(b[i] as string, 16); while (x) { n += x & 1; x >>= 1; } }
  return n;
};
const menor = (x: string, ys: string[]) => Math.min(...ys.map((y) => bitsDif(x, y)));
/** Duplo: no MESMO enquadramento, soma a distância da foto e a do miolo; fica a menor entre todos os enquadramentos. */
function duplo(a: Hashes, b: Hashes): number {
  let m = bitsDif(a.p, b.p) + bitsDif(a.c, b.c);
  for (let i = 0; i < b.pR.length; i++) m = Math.min(m, bitsDif(a.p, b.pR[i]!) + bitsDif(a.c, b.cR[i]!));
  for (let i = 0; i < a.pR.length; i++) m = Math.min(m, bitsDif(b.p, a.pR[i]!) + bitsDif(b.c, a.cR[i]!));
  return m;
}
const distancias = (a: Hashes, b: Hashes) => {
  const dI = bitsDif(a.d, b.d), pI = bitsDif(a.p, b.p);
  return { dInteira: dI, pInteira: pI, dRecortes: Math.min(dI, menor(a.d, b.dR), menor(b.d, a.dR)), pRecortes: Math.min(pI, menor(a.p, b.pR), menor(b.p, a.pR)), duplo: duplo(a, b) };
};

type Variante = 'recodificada' | 'reduzida' | 'clareada' | 'recortada6' | 'recortada12' | 'assimetrica8' | 'aleatoria1' | 'aleatoria2' | 'aleatoria3';
const VARIANTES: Variante[] = ['recodificada', 'reduzida', 'clareada', 'recortada6', 'recortada12', 'assimetrica8', 'aleatoria1', 'aleatoria2', 'aleatoria3'];
let semente = 20261204;
const sortear = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente / 2147483648; };
function variar(bytes: Uint8Array, v: Variante): Uint8Array {
  return ImageMagick.read(bytes, (img) => {
    img.autoOrient();
    if (img.hasAlpha) { img.backgroundColor = new MagickColor('white'); img.alpha(AlphaAction.Remove); }
    const corte = (fx0: number, fy0: number, fx1: number, fy1: number) => {
      const x0 = Math.round(img.width * fx0), y0 = Math.round(img.height * fy0);
      img.crop(new MagickGeometry(x0, y0, Math.round(img.width * (1 - fx1)) - x0, Math.round(img.height * (1 - fy1)) - y0)); img.resetPage();
    };
    if (v === 'recortada6') corte(0.06, 0.06, 0.06, 0.06);
    if (v === 'recortada12') corte(0.12, 0.12, 0.12, 0.12);
    if (v === 'assimetrica8') corte(0.08, 0.08, 0, 0);
    if (v.startsWith('aleatoria')) corte(sortear() * 0.08, sortear() * 0.08, sortear() * 0.08, sortear() * 0.08);
    if (v === 'reduzida') img.resize(Math.round(img.width / 2), Math.round(img.height / 2));
    if (v === 'clareada') img.brightnessContrast(new Percentage(12), new Percentage(0));
    img.quality = v === 'recodificada' ? 55 : 85;
    return img.write(MagickFormat.Jpeg, (d) => new Uint8Array(d));
  });
}

const arquivos = fs.readdirSync(PASTA).filter((n) => /\.(jpe?g|png)$/i.test(n)).sort();
const fotos: { nome: string; h: Hashes; bytes: Uint8Array }[] = [];
const t0 = performance.now();
for (const n of arquivos) {
  const b = new Uint8Array(fs.readFileSync(path.join(PASTA, n)));
  try { fotos.push({ nome: n, h: hashes(b), bytes: b }); } catch { /* arquivo ruim: fora */ }
}
const msPorFoto = Math.round((performance.now() - t0) / fotos.length);
// A MESMA foto publicada duas vezes no Commons (pHash inteiro quase igual, conferido a olho) não conta como "diferente".
const ESTR = ['dInteira', 'pInteira', 'dRecortes', 'pRecortes', 'duplo'] as const;
const iguais: { nome: string; variante: Variante; d: Record<string, number> }[] = [];
for (const f of fotos) for (const v of VARIANTES) iguais.push({ nome: f.nome, variante: v, d: distancias(f.h, hashes(variar(f.bytes, v))) });
const diferentes: { a: string; b: string; d: Record<string, number> }[] = [];
for (let i = 0; i < fotos.length; i++) for (let j = i + 1; j < fotos.length; j++) {
  diferentes.push({ a: fotos[i]!.nome, b: fotos[j]!.nome, d: distancias(fotos[i]!.h, fotos[j]!.h) });
}

const resumo: Record<string, unknown> = { fotos: fotos.length, paresIguais: iguais.length, paresDiferentes: diferentes.length, escalas: ESCALAS, lado: LADO, miolo: MIOLO, msPorFoto };
for (const e of ESTR) {
  const porVariante = Object.fromEntries(VARIANTES.map((v) => {
    const ds = iguais.filter((x) => x.variante === v).map((x) => x.d[e]!).sort((a, b) => a - b);
    return [v, `máx ${ds.at(-1)} p95 ${ds[Math.floor(ds.length * 0.95)]} média ${Math.round(ds.reduce((s, x) => s + x, 0) / ds.length)}`];
  }));
  const difs = diferentes.map((x) => x.d[e]!).sort((a, b) => a - b);
  resumo[e] = {
    porVariante, menoresDiferentes: [...diferentes].sort((x, y) => x.d[e]! - y.d[e]!).slice(0, 8).map((x) => `${x.a}~${x.b}:${x.d[e]}`),
    p001Diferente: difs[Math.floor(difs.length * 0.001)]
  };
}
fs.mkdirSync('D:\\Temp\\balcao-a20', { recursive: true });
fs.writeFileSync(process.env.A20_SAIDA ?? 'D:\\Temp\\balcao-a20\\calibracao.json', JSON.stringify({ resumo, iguais, diferentes: [...diferentes].sort((x, y) => x.d.duplo! - y.d.duplo!).slice(0, 300) }, null, 1));
console.log(JSON.stringify(resumo, null, 1));
