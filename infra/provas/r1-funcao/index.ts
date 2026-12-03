/**
 * Prova R1: Edge Function TEMPORÁRIA `r1-foto` no projeto descartável `balcao-provas` (Deno). Apagar ao fim da prova.
 * Só responde com o cabeçalho `x-r1` igual ao segredo R1_SEGREDO (gerado pelo script, fora do Git): robôs recebem 404.
 * Corpo = bytes da foto. Resposta = medidas e, com ?saida=1, os dois WebP em base64 (para conferir metadados fora).
 */
import { initializeImageMagick } from '@imagemagick/magick-wasm';
import { processar } from './r1-processar.ts';

const CDN = 'https://cdn.jsdelivr.net/npm/@imagemagick/magick-wasm@0.0.46/dist/x86/magick.wasm';
const SEGREDO = Deno.env.get('R1_SEGREDO') ?? '';
let pronto: Promise<{ fonte: string; ms: number }> | null = null;
let atendidas = 0;

function iniciar() {
  pronto ??= (async () => {
    const t0 = performance.now();
    let wasm: Uint8Array;
    let fonte = 'arquivo';
    try {
      wasm = await Deno.readFile(new URL('./magick.wasm', import.meta.url));
    } catch {
      fonte = 'cdn';
      const r = await fetch(CDN);
      if (!r.ok) throw new Error(`cdn ${r.status}`);
      wasm = new Uint8Array(await r.arrayBuffer());
    }
    await initializeImageMagick(wasm);
    return { fonte, ms: Math.round(performance.now() - t0) };
  })();
  return pronto;
}

const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const memoria = () => {
  try {
    const m = Deno.memoryUsage();
    return { rssMb: Math.round(m.rss / 1048576), heapMb: Math.round(m.heapUsed / 1048576), externoMb: Math.round(m.external / 1048576) };
  } catch {
    return null;
  }
};

Deno.serve(async (req) => {
  if (!SEGREDO || req.headers.get('x-r1') !== SEGREDO) return new Response(null, { status: 404 });
  const frio = pronto === null;
  const ini = await iniciar();
  const t0 = performance.now();
  const bytes = new Uint8Array(await req.arrayBuffer());
  const msLeitura = Math.round(performance.now() - t0);
  const r = await processar(bytes);
  atendidas++;
  const corpo: Record<string, unknown> = { frio, inicio: ini, atendidas, msLeitura, memoria: memoria() };
  if (r.ok) {
    Object.assign(corpo, {
      ok: true, formato: r.formato, origem: r.origem, largura: r.largura, altura: r.altura, bytes1600: r.grande.length, bytes480: r.pequena.length,
      acimaDaMeta: r.acimaDaMeta, dhash: r.dhash, shaPixels: r.shaPixels, tempos: r.tempos
    });
    if (new URL(req.url).searchParams.get('saida') === '1') Object.assign(corpo, { w1600: b64(r.grande), w480: b64(r.pequena) });
  } else Object.assign(corpo, { ok: false, recusa: r.recusa, detalhe: r.detalhe ?? null });
  return new Response(JSON.stringify(corpo), { status: r.ok ? 200 : 422, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
});
