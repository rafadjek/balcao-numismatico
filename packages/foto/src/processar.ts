/**
 * Processamento definitivo de UMA foto (plano 8, itens 4 e 5; L3B2), igual no Node (testes) e na Edge Function (Deno).
 * Veio da prova R1 (`infra/provas/r1-processar.ts`). Decisão do Rafael (03/12/2026): só JPEG e PNG; WebP é recusado
 * ('formato'), porque estourava a memória da Edge Function; o navegador converte WebP em JPEG antes de enviar.
 * Assinatura e dimensões são lidas do cabeçalho ANTES de decodificar (teto 40.000.000 px); recusa animação, truncado e
 * formato falso. Depois orienta, converte para sRGB, tira os metadados e gera WebP 1600 e 480 (nunca amplia), relê a saída
 * (WebP, dimensões, sem EXIF/XMP/ICC) e calcula a assinatura do A20 (assinatura.ts) e o SHA-256 dos pixels normalizados.
 * Sem rede, banco ou Storage. Quem chama inicializa o magick-wasm uma vez (`iniciarMagick`).
 */
import { ASSINATURA_LADO, assinaturaDeCinza } from './assinatura.ts';
import {
  AlphaAction, ColorSpace, FilterType, ImageMagick, initializeImageMagick, MagickColor, MagickFormat, MagickGeometry, MagickReadSettings, type IMagickImage
} from '@imagemagick/magick-wasm';

export const TETO_PX = 40_000_000;
export const TETO_BYTES = 8 * 1024 * 1024;
export const TETO_LADO = 20_000;
export const LADO = { grande: 1600, pequena: 480 } as const;
export const TETO_SAIDA = { grande: 600 * 1024, pequena: 80 * 1024 } as const;
export const META_SAIDA = { grande: 200 * 1024, pequena: 35 * 1024 } as const;

export type Formato = 'jpeg' | 'png' | 'webp';
export interface Cabecalho { formato: Formato; largura: number; altura: number }
export type Recusa =
  | 'tamanho' | 'assinatura' | 'formato' | 'dimensoes' | 'pixels' | 'animacao' | 'truncado' | 'decodificacao' | 'saida';
export interface FotoProcessada {
  ok: true; formato: Formato; origem: { largura: number; altura: number }; largura: number; altura: number;
  grande: Uint8Array<ArrayBuffer>; pequena: Uint8Array<ArrayBuffer>; assinatura: string; shaPixels: string; tempos: Record<string, number>;
  acimaDaMeta: { grande: boolean; pequena: boolean };
}
export type Resultado = FotoProcessada | { ok: false; recusa: Recusa; detalhe?: string };

let iniciado: Promise<void> | null = null;
/** Inicializa o magick-wasm uma vez por instância. Falhou: a próxima chamada tenta de novo. */
export function iniciarMagick(wasm: Uint8Array<ArrayBuffer>): Promise<void> {
  iniciado ??= initializeImageMagick(wasm).catch((e: unknown) => { iniciado = null; throw e; });
  return iniciado;
}

const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
const u32le = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** Lê formato e dimensões só do cabeçalho. Nunca decodifica pixels. */
export function lerCabecalho(b: Uint8Array): Cabecalho | Recusa {
  if (b.length < 32) return 'assinatura';
  // PNG: assinatura, IHDR primeiro; acTL antes do IEND = animação; IEND no fim (senão truncado)
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    if (ascii(b, 12, 4) !== 'IHDR') return 'assinatura';
    const largura = u32be(b, 16), altura = u32be(b, 20);
    let i = 8;
    let fim = false;
    while (i + 8 <= b.length) {
      const n = u32be(b, i), tipo = ascii(b, i + 4, 4);
      if (tipo === 'acTL') return 'animacao';
      if (tipo === 'IEND') { fim = true; break; }
      i += 12 + n;
    }
    if (!fim) return 'truncado';
    return { formato: 'png', largura, altura };
  }
  // WebP: RIFF....WEBP; tamanho do RIFF não pode passar do arquivo (truncado); VP8X com animação = animação
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    if (u32le(b, 4) + 8 > b.length) return 'truncado';
    const tipo = ascii(b, 12, 4);
    if (tipo === 'VP8X') {
      if (b[20]! & 0x02) return 'animacao';
      return { formato: 'webp', largura: u24le(b, 24) + 1, altura: u24le(b, 27) + 1 };
    }
    if (tipo === 'VP8 ') {
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return 'assinatura';
      return { formato: 'webp', largura: (b[26]! | (b[27]! << 8)) & 0x3fff, altura: (b[28]! | (b[29]! << 8)) & 0x3fff };
    }
    if (tipo === 'VP8L') {
      if (b[20] !== 0x2f) return 'assinatura';
      const v = u32le(b, 21);
      return { formato: 'webp', largura: (v & 0x3fff) + 1, altura: ((v >>> 14) & 0x3fff) + 1 };
    }
    return 'assinatura';
  }
  // JPEG: SOI, percorre os segmentos até o SOF; EOI tem de existir (senão truncado)
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return 'assinatura';
      const m = b[i + 1]!;
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      const n = (b[i + 2]! << 8) | b[i + 3]!;
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const altura = (b[i + 5]! << 8) | b[i + 6]!, largura = (b[i + 7]! << 8) | b[i + 8]!;
        let eoi = false;
        for (let j = b.length - 2; j >= Math.max(i, b.length - 4096); j--) if (b[j] === 0xff && b[j + 1] === 0xd9) { eoi = true; break; }
        if (!eoi) return 'truncado';
        return { formato: 'jpeg', largura, altura };
      }
      i += 2 + n;
    }
    return 'truncado';
  }
  return 'assinatura';
}

/** Chunks RIFF da saída: nenhum EXIF, XMP nem ICCP. */
export function webpLimpo(b: Uint8Array): boolean {
  for (let i = 12; i + 8 <= b.length;) {
    const t = ascii(b, i, 4);
    if (t === 'EXIF' || t === 'XMP ' || t === 'ICCP') return false;
    i += 8 + u32le(b, i + 4) + (u32le(b, i + 4) & 1);
  }
  return true;
}

const hex = (a: ArrayBuffer | Uint8Array) => [...new Uint8Array(a)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Dimensões que cabem no lado pedido, sem nunca ampliar. */
export function caber(l: number, a: number, lado: number): [number, number] {
  const f = Math.min(1, lado / Math.max(l, a));
  return [Math.max(1, Math.round(l * f)), Math.max(1, Math.round(a * f))];
}

/**
 * Leva NO LUGAR ao lado maior pedido, exato. Redução grande: primeiro amostra barata até o dobro do alvo
 * (vizinho mais próximo) e depois filtro triangular, que custa bem menos que o Lanczos padrão em 40 MP.
 */
function reduzir(img: IMagickImage, lado: number): void {
  // `lado` já vem limitado pelo original (nunca amplia a foto enviada). A imagem decodificada pode estar MENOR que ele:
  // o JPEG reduzido pelo DCT (jpeg:size) sai em 7/8 com 1601 a ~1830 px (ex.: 1766x1788 → 1546). Então o alvo é o lado
  // exato, ampliando esse pouco (até 1/7) em vez de recusar a foto como 'saida' (calibração do A20, 04/12/2026).
  const f = lado / Math.max(img.width, img.height);
  const l = Math.max(1, Math.round(img.width * f)), a = Math.max(1, Math.round(img.height * f));
  if (l === img.width && a === img.height) return;
  if (img.width > l * 2) img.sample(l * 2, a * 2);
  // Tamanho exato: `resize(l, a)` mantém a proporção arredondando para baixo e saía 1599 px (ex.: JPEG 1690x845),
  // o que a conferência da saída recusava como 'saida' (achado na calibração do A20, 04/12/2026).
  const g = new MagickGeometry(l, a);
  g.ignoreAspectRatio = true;
  img.resize(g, FilterType.Triangle);
}

/** Codifica em WebP reduzindo a qualidade até caber no teto (a meta é só medida). */
function webpNoTeto(img: IMagickImage, teto: number): Uint8Array<ArrayBuffer> | null {
  for (const q of [80, 70, 60, 50]) {
    img.quality = q;
    const s = img.write(MagickFormat.WebP, (d) => new Uint8Array(d));
    if (s.length <= teto) return s;
  }
  return null;
}

/** Assinatura do A20 a partir da foto já pequena: cinza com lado maior de ASSINATURA_LADO px (nunca amplia). */
function assinaturaFoto(img: IMagickImage): string {
  return img.clone((c) => {
    const [l, a] = caber(c.width, c.height, ASSINATURA_LADO);
    if (l !== c.width || a !== c.height) c.resize(l, a);
    c.grayscale();
    const px = c.getPixels((p) => p.toByteArray(0, 0, c.width, c.height, 'R'));
    if (!px) throw new Error('sem pixels');
    return assinaturaDeCinza(px, c.width, c.height);
  });
}

/** Processa uma foto. Exige `iniciarMagick` antes. Nunca lança: erro de decodificação vira recusa. */
export async function processarFoto(bytes: Uint8Array<ArrayBuffer>): Promise<Resultado> {
  const t0 = performance.now();
  const tempos: Record<string, number> = {};
  const marcar = (n: string, desde: number) => { tempos[n] = Math.round(performance.now() - desde); };
  if (bytes.length > TETO_BYTES) return { ok: false, recusa: 'tamanho' };
  const cab = lerCabecalho(bytes);
  if (typeof cab === 'string') return { ok: false, recusa: cab };
  if (cab.formato === 'webp') return { ok: false, recusa: 'formato' };
  if (cab.largura < 1 || cab.altura < 1 || cab.largura > TETO_LADO || cab.altura > TETO_LADO) return { ok: false, recusa: 'dimensoes' };
  if (cab.largura * cab.altura > TETO_PX) return { ok: false, recusa: 'pixels' };

  const leitura = new MagickReadSettings({ format: cab.formato === 'jpeg' ? MagickFormat.Jpeg : MagickFormat.Png });
  // JPEG: decodifica já reduzido pela escala do DCT (1/2, 1/4, 1/8), o bastante para 1600 px. Economiza CPU e memória.
  // Só para foto maior que o alvo: com foto menor, o libjpeg AMPLIARIA (escala M/8 até 16/8).
  if (cab.formato === 'jpeg' && Math.max(cab.largura, cab.altura) > LADO.grande) leitura.setDefine(MagickFormat.Jpeg, 'size', '1600x1600');

  let saida: { grande: Uint8Array<ArrayBuffer>; pequena: Uint8Array<ArrayBuffer>; assinatura: string; shaPixels: string; largura: number; altura: number } | null;
  try {
    const t1 = performance.now();
    saida = await ImageMagick.read(bytes, leitura, async (img) => {
      marcar('decodificar', t1);
      const t2 = performance.now();
      img.autoOrient();
      if (img.colorSpace !== ColorSpace.sRGB) img.colorSpace = ColorSpace.sRGB; // CMYK e cinza viram sRGB
      img.strip();
      // Transparência vira fundo branco, como o navegador faz ao converter (reduzir.ts): a assinatura da mesma foto fica igual
      // venha ela em PNG transparente ou em JPEG (calibração do A20, 04/12/2026).
      if (img.hasAlpha) { img.backgroundColor = new MagickColor('white'); img.alpha(AlphaAction.Remove); }
      marcar('preparar', t2);
      const t3 = performance.now();
      reduzir(img, Math.min(LADO.grande, Math.max(cab.largura, cab.altura)));
      marcar('reduzir', t3);
      const t4 = performance.now();
      const grande = webpNoTeto(img, TETO_SAIDA.grande);
      const largura = img.width, altura = img.height;
      // A pequena, a assinatura e o SHA saem da grande (já pequena): custo desprezível perto da decodificação.
      const extra = await img.clone(async (c) => {
        reduzir(c, Math.min(LADO.pequena, Math.max(c.width, c.height)));
        const pequena = webpNoTeto(c, TETO_SAIDA.pequena);
        const sig = assinaturaFoto(c);
        const pxNorm = c.clone((n) => {
          const g = new MagickGeometry(256, 256);
          g.ignoreAspectRatio = true;
          n.resize(g, FilterType.Triangle);
          return n.getPixels((p) => p.toByteArray(0, 0, 256, 256, 'RGBA'));
        });
        return { pequena, sig, pxNorm };
      });
      marcar('codificar', t4);
      if (!grande || !extra.pequena || !extra.pxNorm) return null;
      const shaPixels = hex(await crypto.subtle.digest('SHA-256', new Uint8Array(extra.pxNorm)));
      return { grande, pequena: extra.pequena, assinatura: extra.sig, shaPixels, largura, altura };
    });
  } catch (e) {
    return { ok: false, recusa: 'decodificacao', detalhe: String(e).slice(0, 120) };
  }
  if (!saida) return { ok: false, recusa: 'saida', detalhe: 'teto de tamanho' };

  // Releitura da saída: WebP, dimensões esperadas, sem metadados.
  const t5 = performance.now();
  // Grande: lado maior = min(1600, lado maior da origem) e mesma proporção (a orientação pode trocar largura e altura).
  const maiorOrigem = Math.max(cab.largura, cab.altura), menorOrigem = Math.min(cab.largura, cab.altura);
  const [gl, ga] = [saida.largura, saida.altura];
  const maiorG = Math.min(LADO.grande, maiorOrigem);
  const menorG = Math.round((menorOrigem * maiorG) / maiorOrigem);
  if (Math.max(gl, ga) !== maiorG || Math.abs(Math.min(gl, ga) - menorG) > 2) return { ok: false, recusa: 'saida', detalhe: `grande ${gl}x${ga}` };
  for (const [nome, arq, [l, a]] of [['grande', saida.grande, [gl, ga]], ['pequena', saida.pequena, caber(gl, ga, LADO.pequena)]] as const) {
    const c = lerCabecalho(arq);
    if (typeof c === 'string' || c.formato !== 'webp' || !webpLimpo(arq)) return { ok: false, recusa: 'saida', detalhe: `${nome}: não é WebP limpo` };
    if (Math.abs(c.largura - l) > 1 || Math.abs(c.altura - a) > 1) return { ok: false, recusa: 'saida', detalhe: `${nome}: ${c.largura}x${c.altura} esperado ${l}x${a}` };
  }
  marcar('conferir', t5);
  marcar('total', t0);
  const g = lerCabecalho(saida.grande) as Cabecalho;
  return {
    ok: true, formato: cab.formato, origem: { largura: cab.largura, altura: cab.altura }, largura: g.largura, altura: g.altura,
    grande: saida.grande, pequena: saida.pequena, assinatura: saida.assinatura, shaPixels: saida.shaPixels, tempos,
    acimaDaMeta: { grande: saida.grande.length > META_SAIDA.grande, pequena: saida.pequena.length > META_SAIDA.pequena }
  };
}
