import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImageMagick, MagickFormat } from '@imagemagick/magick-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import { caber, iniciarMagick, lerCabecalho, processarFoto, webpLimpo, type FotoProcessada } from '../src/processar.ts';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const esperado = JSON.parse(readFileSync(path.join(FIX, 'esperado.json'), 'utf8')) as Record<string, string>;
const ler = (n: string) => new Uint8Array(readFileSync(path.join(FIX, n)));

beforeAll(async () => {
  // Mesmo build da Edge Function (x86 = wasm32).
  const wasm = fileURLToPath(new URL('./x86/magick.wasm', import.meta.resolve('@imagemagick/magick-wasm')));
  await iniciarMagick(new Uint8Array(readFileSync(wasm)));
});

/** Cinza médio de uma área (frações da imagem) da saída WebP. */
async function cinza(webp: Uint8Array, fx: number, fy: number): Promise<number> {
  return ImageMagick.read(webp, MagickFormat.WebP, (img) => {
    const x = Math.floor(img.width * fx), y = Math.floor(img.height * fy);
    const px = img.getPixels((p) => p.toByteArray(x, y, 3, 3, 'RGB'));
    if (!px) throw new Error('sem pixels');
    return px.reduce((s, v) => s + v, 0) / px.length;
  });
}

/** Bits diferentes entre dois dHash hexadecimais. */
function distancia(a: string, b: string): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) { let x = parseInt(a[i] as string, 16) ^ parseInt(b[i] as string, 16); while (x) { n += x & 1; x >>= 1; } }
  return n;
}

describe('processarFoto: corpus pequeno', () => {
  for (const [nome, esp] of Object.entries(esperado)) {
    it(`${nome} → ${esp}`, async () => {
      const r = await processarFoto(ler(nome));
      if (!esp.startsWith('ok')) {
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.recusa).toBe(esp);
        return;
      }
      expect(r.ok, JSON.stringify(r.ok ? {} : r)).toBe(true);
      const f = r as FotoProcessada;
      const [l, a] = esp.slice(3).split('x').map(Number) as [number, number];
      expect(f.largura).toBe(l);
      expect(Math.abs(f.altura - a)).toBeLessThanOrEqual(1);
      for (const arq of [f.grande, f.pequena]) {
        const c = lerCabecalho(arq);
        expect(typeof c === 'object' && c.formato).toBe('webp');
        expect(webpLimpo(arq)).toBe(true);
        // nenhum resto de metadado em texto (GPS, fabricante, câmera)
        expect(Buffer.from(arq).includes('Fabricante')).toBe(false);
        expect(Buffer.from(arq).includes('Exif')).toBe(false);
      }
      const p = lerCabecalho(f.pequena) as { largura: number; altura: number };
      expect([p.largura, p.altura]).toEqual(caber(f.largura, f.altura, 480));
      expect(f.grande.length).toBeLessThanOrEqual(600 * 1024);
      expect(f.pequena.length).toBeLessThanOrEqual(80 * 1024);
      expect(f.dhash).toMatch(/^[0-9a-f]{64}$/);
      expect(f.shaPixels).toMatch(/^[0-9a-f]{64}$/);
    });
  }
});

describe('orientação EXIF', () => {
  it('as 8 orientações saem em pé (seta no canto superior esquerdo) e iguais entre si', async () => {
    const hashes: string[] = [];
    for (let o = 1; o <= 8; o++) {
      const r = await processarFoto(ler(`orientacao-${o}.jpg`));
      expect(r.ok).toBe(true);
      const f = r as FotoProcessada;
      expect(await cinza(f.grande, 0.065, 0.15)).toBeLessThan(60); // a seta escura
      expect(await cinza(f.grande, 0.935, 0.15)).toBeGreaterThan(120); // o canto oposto é fundo claro
      hashes.push(f.dhash);
    }
    // a recompressão de cada JPEG muda poucos bits; o desenho é o mesmo
    const dist = hashes.map((h) => distancia(h, hashes[0] as string));
    expect(Math.max(...dist), dist.join(',')).toBeLessThanOrEqual(12);
  });
});

describe('recusas antes de decodificar', () => {
  it('8 MiB + 1 byte é recusado pelo tamanho', async () => {
    const b = new Uint8Array(8 * 1024 * 1024 + 1);
    b.set(ler('jpeg-gps.jpg'));
    const r = await processarFoto(b);
    expect(r.ok === false && r.recusa).toBe('tamanho');
  });
  it('WebP é reconhecido no cabeçalho e recusado como formato', () => {
    expect(lerCabecalho(ler('webp.webp'))).toMatchObject({ formato: 'webp' });
  });
  it('a mesma foto dá o mesmo dHash e o mesmo SHA; outra foto dá outro SHA', async () => {
    const a = (await processarFoto(ler('jpeg-gps.jpg'))) as FotoProcessada;
    const b = (await processarFoto(ler('jpeg-gps.jpg'))) as FotoProcessada;
    const c = (await processarFoto(ler('jpeg-pequena.jpg'))) as FotoProcessada;
    expect(a.dhash).toBe(b.dhash);
    expect(a.shaPixels).toBe(b.shaPixels);
    expect(c.shaPixels).not.toBe(a.shaPixels);
  });
});
