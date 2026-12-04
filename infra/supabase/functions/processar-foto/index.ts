/**
 * Edge Function `processar-foto` (Deno; plano 8, itens 3 a 6; L3B2). verify_jwt=false: só vale com o envelope HMAC.
 * 1. Confere o envelope assinado pelo BFF (`@balcao/foto/envelope`): ±60 s, foto_id, tamanho, tipo e os 2 tokens de envio.
 * 2. Lê o corpo com o tamanho EXATO assinado (nunca mais que 8 MiB) e processa (`@balcao/foto/processar`; só JPEG e PNG).
 * 3. Grava `{foto_id}/1600.webp` e `{foto_id}/480.webp` no bucket privado `fotos` com os tokens de envio que o BFF criou
 *    (uso único, sem sobrescrever). A função NÃO usa chave do Storage nem do banco (recomendação da prova R4: o BFF não
 *    recebe nem regrava os WebP, e a CPU do Worker fica só no repasse).
 * Respostas: 200 {v:2,largura,altura,assinatura,sha_pixels,bytes_1600,bytes_480} (assinatura do A20, `foto/assinatura`); 422 {recusa}; 400 corpo com tamanho errado;
 * 401 envelope inválido; 503 indisponível (wasm, Storage). 503 com `gravados` diz o que ficou no Storage (o BFF apaga).
 * O magick.wasm (15 MB) não cabe no envio da função: é baixado do CDN fixo na versão e conferido pelo SHA-256.
 */
import { lerCorpoExato } from 'foto/corpo';
import { conferirEnvelope, dentroDoPrazo } from 'foto/envelope';
import { iniciarMagick, processarFoto } from 'foto/processar';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@imagemagick/magick-wasm@0.0.46/dist/x86/magick.wasm';
const WASM_SHA256 = '9d4d47d8cce4317c8dd2c05a57d896d71d99af454ac5d2ab51b43058cee417ae';
const CHAVE = Deno.env.get('PROCESSADOR_HMAC') ?? '';
// Local (testes): Storage simulado e wasm do disco. Na nuvem só existe SUPABASE_URL.
const STORAGE = (Deno.env.get('FOTO_STORAGE_URL') ?? Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
const WASM_ARQUIVO = Deno.env.get('FOTO_WASM_ARQUIVO') ?? '';

const hex = (a: ArrayBuffer) => [...new Uint8Array(a)].map((x) => x.toString(16).padStart(2, '0')).join('');
let pronto: Promise<void> | null = null;
function iniciar(): Promise<void> {
  pronto ??= (async () => {
    let wasm: Uint8Array<ArrayBuffer>;
    if (WASM_ARQUIVO) wasm = new Uint8Array(await Deno.readFile(WASM_ARQUIVO));
    else {
      const r = await fetch(WASM_URL, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`cdn ${r.status}`);
      wasm = new Uint8Array(await r.arrayBuffer());
    }
    if (hex(await crypto.subtle.digest('SHA-256', wasm)) !== WASM_SHA256) throw new Error('magick.wasm com SHA-256 diferente');
    await iniciarMagick(wasm);
  })().catch((e: unknown) => { pronto = null; throw e; });
  return pronto;
}

const json = (status: number, corpo: Record<string, unknown> | null) =>
  new Response(corpo ? JSON.stringify(corpo) : null, { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function enviar(fotoId: string, lado: '1600' | '480', token: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    const r = await fetch(`${STORAGE}/storage/v1/object/upload/sign/fotos/${fotoId}/${lado}.webp?token=${encodeURIComponent(token)}`, {
      method: 'PUT', headers: { 'content-type': 'image/webp', 'x-upsert': 'false', 'cache-control': 'no-store' }, body: bytes,
      signal: AbortSignal.timeout(15_000)
    });
    await r.body?.cancel().catch(() => undefined);
    return r.status === 200;
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(404, null);
  if (!CHAVE || !STORAGE) return json(503, null);
  const env = await conferirEnvelope(CHAVE, req.headers, Date.now());
  if (!env) { await req.body?.cancel().catch(() => undefined); return json(401, null); }
  const cl = req.headers.get('content-length');
  if (cl !== null && cl !== String(env.tamanho)) { await req.body?.cancel().catch(() => undefined); return json(400, { erro: 'tamanho' }); }
  try { await iniciar(); } catch { await req.body?.cancel().catch(() => undefined); return json(503, null); }
  const bytes = await lerCorpoExato(req.body, env.tamanho);
  if (typeof bytes === 'string') return json(400, { erro: bytes });
  const r = await processarFoto(bytes);
  if (!r.ok) return json(422, { recusa: r.recusa });
  // Passou do prazo: o BFF pode já ter desistido e apagado a reserva; gravar agora deixaria arquivo sem linha.
  if (!dentroDoPrazo(env.ts, Date.now())) return json(503, { erro: 'prazo' });
  const [g, p] = await Promise.all([enviar(env.fotoId, '1600', env.destino1600, r.grande), enviar(env.fotoId, '480', env.destino480, r.pequena)]);
  if (!g || !p) return json(503, { gravados: [...(g ? ['1600'] : []), ...(p ? ['480'] : [])] });
  return json(200, {
    v: 2, largura: r.largura, altura: r.altura, assinatura: r.assinatura, sha_pixels: r.shaPixels, bytes_1600: r.grande.length, bytes_480: r.pequena.length
  });
});
