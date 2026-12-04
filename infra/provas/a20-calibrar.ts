/**
 * A20, calibração final (plano 8, "pHash"): a assinatura de packages/foto/src/assinatura.ts pelo processamento REAL
 * (processarFoto, o mesmo da Edge Function). Os experimentos que levaram a ela (dHash, peça recortada, pHash, miolo,
 * grade de recortes) estão descritos em infra/provas/a20-resultado.md.
 * Pares IGUAIS: cada foto contra ela recodificada (JPEG q55), reduzida (50%), clareada (+12%), "WhatsApp" (50% + q55 + 5%),
 * recortada 6% e 12% em volta, recortada 8% de dois lados e 3 recortes livres (cada lado de 0 a 8%, sorteado).
 * Pares DIFERENTES: todas as combinações entre as fotos da pasta (fotos públicas do Wikimedia Commons em D:\Temp; nada vai
 * para o Git). Uso: node infra/provas/a20-calibrar.ts <pasta>   → D:\Temp\balcao-a20\calibracao-final.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AlphaAction, ImageMagick, MagickColor, MagickFormat, MagickGeometry, Percentage } from '@imagemagick/magick-wasm';
import { distanciaAssinaturas, LIMITE_FOTO_REPETIDA } from '../../packages/foto/src/assinatura.ts';
import { iniciarMagick, processarFoto } from '../../packages/foto/src/processar.ts';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PASTA = process.argv[2] ?? '';
if (!PASTA) throw new Error('uso: node infra/provas/a20-calibrar.ts <pasta>');
await iniciarMagick(new Uint8Array(fs.readFileSync(path.join(RAIZ, 'node_modules', '@imagemagick', 'magick-wasm', 'dist', 'x86', 'magick.wasm'))));

const VARIANTES = ['recodificada', 'reduzida', 'clareada', 'whatsapp', 'recortada6', 'recortada12', 'assimetrica8', 'livre1', 'livre2', 'livre3'] as const;
type Variante = (typeof VARIANTES)[number];
let semente = 20261204;
const sortear = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente / 2147483648; };
function variar(bytes: Uint8Array, v: Variante): Uint8Array<ArrayBuffer> {
  return ImageMagick.read(bytes, (img) => {
    img.autoOrient();
    if (img.hasAlpha) { img.backgroundColor = new MagickColor('white'); img.alpha(AlphaAction.Remove); }
    const corte = (e: number, t: number, d: number, b: number) => {
      const x0 = Math.round(img.width * e), y0 = Math.round(img.height * t);
      img.crop(new MagickGeometry(x0, y0, Math.round(img.width * (1 - d)) - x0, Math.round(img.height * (1 - b)) - y0)); img.resetPage();
    };
    if (v === 'recortada6') corte(0.06, 0.06, 0.06, 0.06);
    if (v === 'recortada12') corte(0.12, 0.12, 0.12, 0.12);
    if (v === 'assimetrica8') corte(0.08, 0.08, 0, 0);
    if (v.startsWith('livre')) corte(sortear() * 0.08, sortear() * 0.08, sortear() * 0.08, sortear() * 0.08);
    if (v === 'reduzida' || v === 'whatsapp') img.resize(Math.round(img.width / 2), Math.round(img.height / 2));
    if (v === 'clareada' || v === 'whatsapp') img.brightnessContrast(new Percentage(v === 'clareada' ? 12 : 5), new Percentage(0));
    img.quality = v === 'recodificada' || v === 'whatsapp' ? 55 : 85;
    return img.write(MagickFormat.Jpeg, (d) => new Uint8Array(d));
  });
}

const arquivos = fs.readdirSync(PASTA).filter((n) => /\.(jpe?g|png)$/i.test(n)).sort();
const fotos: { nome: string; sig: string; bytes: Uint8Array }[] = [];
const ms: number[] = [];
for (const n of arquivos) {
  const b = new Uint8Array(fs.readFileSync(path.join(PASTA, n)));
  const r = await processarFoto(b);
  if (r.ok) { fotos.push({ nome: n, sig: r.assinatura, bytes: b }); ms.push(r.tempos.codificar ?? 0); }
}
const iguais: { nome: string; variante: Variante; d: number }[] = [];
for (const f of fotos) for (const v of VARIANTES) {
  const r = await processarFoto(variar(f.bytes, v));
  if (r.ok) iguais.push({ nome: f.nome, variante: v, d: distanciaAssinaturas(f.sig, r.assinatura) });
}
const diferentes: { a: string; b: string; d: number }[] = [];
for (let i = 0; i < fotos.length; i++) for (let j = i + 1; j < fotos.length; j++) diferentes.push({ a: fotos[i]!.nome, b: fotos[j]!.nome, d: distanciaAssinaturas(fotos[i]!.sig, fotos[j]!.sig) });
diferentes.sort((x, y) => x.d - y.d);
const porVariante = Object.fromEntries(VARIANTES.map((v) => {
  const ds = iguais.filter((x) => x.variante === v).map((x) => x.d).sort((a, b) => a - b);
  return [v, { max: ds.at(-1), p95: ds[Math.floor(ds.length * 0.95)], media: Math.round(ds.reduce((s, x) => s + x, 0) / ds.length), detectadas: ds.filter((d) => d <= LIMITE_FOTO_REPETIDA).length, de: ds.length }];
}));
const resumo = {
  fotos: fotos.length, paresIguais: iguais.length, paresDiferentes: diferentes.length, limite: LIMITE_FOTO_REPETIDA, porVariante,
  bloqueiosFalsos: diferentes.filter((x) => x.d <= LIMITE_FOTO_REPETIDA).length, menoresDiferentes: diferentes.slice(0, 8).map((x) => `${x.a}~${x.b}:${x.d}`),
  msCodificarMediana: [...ms].sort((a, b) => a - b)[Math.floor(ms.length / 2)]
};
fs.mkdirSync('D:\\Temp\\balcao-a20', { recursive: true });
fs.writeFileSync('D:\\Temp\\balcao-a20\\calibracao-final.json', JSON.stringify({ resumo, iguais, diferentes: diferentes.slice(0, 200) }, null, 1));
console.log(JSON.stringify(resumo, null, 1));
