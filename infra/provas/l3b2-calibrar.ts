/**
 * L3B2, calibração do A20 (plano 8, "pHash"): distância de Hamming entre dHash de 256 bits.
 * Pares IGUAIS: cada foto contra ela mesma recodificada (JPEG q55), recortada (6% em volta), reduzida (50%) e clareada (+12%).
 * Pares DIFERENTES: todas as combinações entre fotos diferentes da pasta (moedas e cédulas públicas do Wikimedia Commons,
 * baixadas para D:\Temp; nada vai para o Git). Passa se existir um limite com zero bloqueio falso e todas as iguais detectadas.
 * Uso: node infra/provas/l3b2-calibrar.ts <pasta-das-fotos>   → D:\Temp\balcao-provas\l3b2\calibracao.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImageMagick, MagickFormat, MagickGeometry, Percentage } from '@imagemagick/magick-wasm';
import { iniciarMagick, processarFoto } from '../../packages/foto/src/processar.ts';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PASTA = process.argv[2] ?? '';
if (!PASTA) throw new Error('uso: node infra/provas/l3b2-calibrar.ts <pasta>');
await iniciarMagick(new Uint8Array(fs.readFileSync(path.join(RAIZ, 'node_modules', '@imagemagick', 'magick-wasm', 'dist', 'x86', 'magick.wasm'))));

const dist = (a: string, b: string): number => {
  let n = 0;
  for (let i = 0; i < a.length; i++) { let x = parseInt(a[i] as string, 16) ^ parseInt(b[i] as string, 16); while (x) { n += x & 1; x >>= 1; } }
  return n;
};
type Variante = 'recodificada' | 'recortada' | 'reduzida' | 'clareada';
function variar(bytes: Uint8Array, v: Variante): Uint8Array<ArrayBuffer> {
  return ImageMagick.read(bytes, (img) => {
    img.autoOrient();
    if (v === 'recortada') {
      const dx = Math.round(img.width * 0.06), dy = Math.round(img.height * 0.06);
      img.crop(new MagickGeometry(dx, dy, img.width - 2 * dx, img.height - 2 * dy));
      img.resetPage();
    }
    if (v === 'reduzida') img.resize(Math.round(img.width / 2), Math.round(img.height / 2));
    if (v === 'clareada') img.brightnessContrast(new Percentage(12), new Percentage(0));
    img.quality = v === 'recodificada' ? 55 : 85;
    return img.write(MagickFormat.Jpeg, (d) => new Uint8Array(d));
  });
}

const arquivos = fs.readdirSync(PASTA).filter((n) => /\.(jpe?g|png)$/i.test(n)).sort();
const fotos: { nome: string; dhash: string; sha: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
for (const n of arquivos) {
  const b = new Uint8Array(fs.readFileSync(path.join(PASTA, n)));
  const r = await processarFoto(b);
  if (r.ok) fotos.push({ nome: n, dhash: r.dhash, sha: r.shaPixels, bytes: b });
}
// arquivos repetidos entre categorias do Commons (mesmos pixels) não contam como "diferentes"
const unicas = fotos.filter((f, i) => fotos.findIndex((g) => g.sha === f.sha) === i);

const iguais: { nome: string; variante: Variante; d: number; shaIgual: boolean }[] = [];
for (const f of unicas.slice(0, 30)) {
  for (const v of ['recodificada', 'recortada', 'reduzida', 'clareada'] as const) {
    const r = await processarFoto(variar(f.bytes, v));
    if (r.ok) iguais.push({ nome: f.nome, variante: v, d: dist(f.dhash, r.dhash), shaIgual: r.shaPixels === f.sha });
  }
}
const diferentes: { a: string; b: string; d: number }[] = [];
for (let i = 0; i < unicas.length; i++) for (let j = i + 1; j < unicas.length; j++) {
  diferentes.push({ a: unicas[i]!.nome, b: unicas[j]!.nome, d: dist(unicas[i]!.dhash, unicas[j]!.dhash) });
}
diferentes.sort((x, y) => x.d - y.d);
const porVariante = Object.fromEntries((['recodificada', 'recortada', 'reduzida', 'clareada'] as const).map((v) => {
  const ds = iguais.filter((x) => x.variante === v).map((x) => x.d);
  return [v, { n: ds.length, max: Math.max(...ds), media: Math.round(ds.reduce((s, x) => s + x, 0) / ds.length) }];
}));
const maxIgual = Math.max(...iguais.map((x) => x.d));
const minDif = diferentes[0]?.d ?? 256;
const histograma: Record<string, number> = {};
for (const x of diferentes) { const k = String(Math.floor(x.d / 10) * 10); histograma[k] = (histograma[k] ?? 0) + 1; }
const resumo = {
  fotos: arquivos.length, processadas: fotos.length, unicas: unicas.length, paresIguais: iguais.length, paresDiferentes: diferentes.length,
  porVariante, maxIgual, minDiferente: minDif, separa: maxIgual < minDif, maisProximosDiferentes: diferentes.slice(0, 8), histogramaDiferentes: histograma
};
fs.mkdirSync('D:\\Temp\\balcao-provas\\l3b2', { recursive: true });
fs.writeFileSync('D:\\Temp\\balcao-provas\\l3b2\\calibracao.json', JSON.stringify({ resumo, iguais, diferentes: diferentes.slice(0, 200) }, null, 1));
console.log(JSON.stringify(resumo, null, 1));
