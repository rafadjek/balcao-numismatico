import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ImageMagick, MagickFormat, MagickGeometry, Percentage } from '@imagemagick/magick-wasm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ASSINATURA_HEX, ASSINATURA_QUADROS, assinaturaDeCinza, distanciaAssinaturas, LIMITE_FOTO_REPETIDA, quadros
} from '../src/assinatura.ts';
import { iniciarMagick, processarFoto, type FotoProcessada } from '../src/processar.ts';

/**
 * A20: a assinatura acha a mesma foto (recomprimida, reduzida, clareada, recortada em volta) e separa moedas diferentes
 * fotografadas no MESMO fundo (o caso que o dHash da imagem inteira confundia). Fotos sintéticas, sem arquivo.
 */
beforeAll(async () => {
  const wasm = fileURLToPath(new URL('./x86/magick.wasm', import.meta.resolve('@imagemagick/magick-wasm')));
  await iniciarMagick(new Uint8Array(readFileSync(wasm)));
});

/** Gerador determinístico. */
function sorteio(semente: number): () => number {
  let s = semente >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

/**
 * Foto (PPM) de uma moeda pequena num fundo cinza liso, como o vendedor que fotografa tudo na mesma mesa.
 * `semente` muda o desenho da moeda (relevo de ondas e "letras" em volta); o fundo é sempre o mesmo.
 */
function moeda(semente: number, l = 900, a = 700, raio = 0.22): Uint8Array {
  const r = sorteio(semente);
  const ondas = Array.from({ length: 6 }, () => ({ fx: 0.02 + r() * 0.12, fy: 0.02 + r() * 0.12, f: r() * 6.28, amp: 15 + r() * 25 }));
  const letras = Array.from({ length: 14 }, () => ({ ang: r() * 6.28, tam: 0.04 + r() * 0.05 }));
  const cx = l / 2, cy = a / 2, rr = Math.min(l, a) * raio;
  const cab = new TextEncoder().encode(`P6\n${l} ${a}\n255\n`);
  const px = new Uint8Array(cab.length + l * a * 3);
  px.set(cab);
  let i = cab.length;
  for (let y = 0; y < a; y++) for (let x = 0; x < l; x++) {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
    let v = 205 - 12 * (y / a); // fundo: cinza claro com leve degradê
    if (d < rr) {
      v = 120;
      for (const o of ondas) v += o.amp * Math.sin(x * o.fx + y * o.fy + o.f);
      const ang = Math.atan2(dy, dx);
      if (d > rr * 0.78) for (const t of letras) if (Math.abs(((ang - t.ang + 9.42) % 6.28) - 3.14) < t.tam) v -= 45;
      if (d > rr * 0.95) v = 90;
    }
    const c = Math.max(0, Math.min(255, v));
    px[i++] = c; px[i++] = c * 0.92; px[i++] = c * 0.7;
  }
  return px;
}

type Variante = 'jpeg' | 'recodificada' | 'reduzida' | 'clareada' | 'recortada6' | 'recortada12' | 'whatsapp';
function variar(ppm: Uint8Array, v: Variante): Uint8Array<ArrayBuffer> {
  return ImageMagick.read(ppm, MagickFormat.Ppm, (img) => {
    const corte = (f: number) => {
      const dx = Math.round(img.width * f), dy = Math.round(img.height * f);
      img.crop(new MagickGeometry(dx, dy, img.width - 2 * dx, img.height - 2 * dy)); img.resetPage();
    };
    if (v === 'recortada6') corte(0.06);
    if (v === 'recortada12') corte(0.12);
    if (v === 'reduzida' || v === 'whatsapp') img.resize(Math.round(img.width / 2), Math.round(img.height / 2));
    if (v === 'clareada' || v === 'whatsapp') img.brightnessContrast(new Percentage(v === 'clareada' ? 12 : 5), new Percentage(0));
    img.quality = v === 'recodificada' || v === 'whatsapp' ? 55 : 90;
    return img.write(MagickFormat.Jpeg, (d) => new Uint8Array(d));
  });
}
const assinatura = async (b: Uint8Array<ArrayBuffer>): Promise<string> => {
  const r = await processarFoto(b);
  expect(r.ok).toBe(true);
  return (r as FotoProcessada).assinatura;
};

describe('assinatura: formato e distância', () => {
  it('37 quadros na ordem fixa; distância simétrica; 0 com ela mesma; tamanho errado lança', () => {
    expect(ASSINATURA_QUADROS).toBe(37);
    expect(quadros(200, 100)[0]).toEqual([0, 0, 200, 100]);
    const px = Uint8Array.from({ length: 64 * 48 }, (_, i) => (i * 37) % 251);
    const a = assinaturaDeCinza(px, 64, 48);
    expect(a).toHaveLength(ASSINATURA_HEX);
    expect(distanciaAssinaturas(a, a)).toBe(0);
    const b = assinaturaDeCinza(Uint8Array.from(px).reverse(), 64, 48);
    expect(distanciaAssinaturas(a, b)).toBe(distanciaAssinaturas(b, a));
    expect(() => distanciaAssinaturas(a, a.slice(1))).toThrow();
    expect(() => assinaturaDeCinza(px, 65, 48)).toThrow();
  });

  it('o quadro inteiro de uma igual a um quadro recortado da outra dá 0 (recorte para os dois lados)', () => {
    const r = sorteio(3);
    const a = Array.from({ length: ASSINATURA_HEX }, () => Math.floor(r() * 16).toString(16)).join('');
    const b = a.slice(7 * 128, 8 * 128) + Array.from({ length: ASSINATURA_HEX - 128 }, () => Math.floor(r() * 16).toString(16)).join('');
    expect(distanciaAssinaturas(a, b)).toBe(0);
    expect(distanciaAssinaturas(b, a)).toBe(0);
  });
});

describe('assinatura: mesma foto x moedas diferentes no mesmo fundo (processamento real)', () => {
  it(`a mesma foto alterada fica até ${LIMITE_FOTO_REPETIDA} bits; moedas diferentes ficam acima`, async () => {
    const originais = [11, 22, 33, 44].map((s) => moeda(s));
    const base = await Promise.all(originais.map((p) => assinatura(variar(p, 'jpeg'))));
    const iguais: number[] = [];
    for (let k = 0; k < originais.length; k++) {
      for (const v of ['recodificada', 'reduzida', 'clareada', 'recortada6', 'recortada12', 'whatsapp'] as const) {
        iguais.push(distanciaAssinaturas(base[k]!, await assinatura(variar(originais[k]!, v))));
      }
    }
    const diferentes: number[] = [];
    for (let i = 0; i < base.length; i++) for (let j = i + 1; j < base.length; j++) diferentes.push(distanciaAssinaturas(base[i]!, base[j]!));
    expect(Math.max(...iguais), iguais.join(',')).toBeLessThanOrEqual(LIMITE_FOTO_REPETIDA);
    expect(Math.min(...diferentes), diferentes.join(',')).toBeGreaterThan(LIMITE_FOTO_REPETIDA);
  }, 120_000);
});
