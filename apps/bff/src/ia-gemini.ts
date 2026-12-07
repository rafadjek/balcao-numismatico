/**
 * IA por foto REAL (M2): Gemini pela API REST (generateContent). Sem módulos do Node (roda no Worker).
 * O pedido leva SÓ a imagem (WebP recodificado pelo processador, sem metadados) e a instrução fixa do domínio, com o esquema
 * de resposta (responseJsonSchema). A chave vai no cabeçalho x-goog-api-key, nunca na URL. Nada aqui registra imagem, resposta ou chave.
 * Modelos em ordem: 404, 429 ou 5xx passam ao seguinte; outro erro para (A51: a rota responde "indisponível").
 */
import { ESQUEMA_GEMINI_ANUNCIO, ESQUEMA_GEMINI_BUSCA, INSTRUCAO_IA_ANUNCIO, INSTRUCAO_IA_BUSCA } from '@balcao/shared/dominio';
import type { IaPort, ResultadoIa } from './portas.ts';

export interface OpcoesGemini {
  chave: string;
  modelos: string[];
  /** Só os testes trocam (simulador local). Produção: a API do Google. */
  base?: string;
  fetch?: typeof fetch;
}

export const BASE_GEMINI = 'https://generativelanguage.googleapis.com';
const TAMANHO_MAX = 512 * 1024;

/** Base64 sem Buffer (o Worker não tem módulos do Node). */
export function base64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

const temTrecho = (b: Uint8Array, txt: string): boolean => {
  const alvo = [...txt].map((ch) => ch.charCodeAt(0));
  outer: for (let i = 0; i + alvo.length <= b.length; i++) {
    for (let j = 0; j < alvo.length; j++) if (b[i + j] !== alvo[j]) continue outer;
    return true;
  }
  return false;
};

/**
 * A53: só sai imagem WebP sem metadados. Confere o cabeçalho RIFF/WEBP, as marcas de EXIF/XMP do VP8X e qualquer bloco "EXIF" ou
 * "XMP " no arquivo. Na dúvida (arquivo estranho, grande demais, marca achada), NÃO envia.
 */
export function webpSemMetadados(b: Uint8Array): boolean {
  if (b.length < 20 || b.length > TAMANHO_MAX) return false;
  const txt = (i: number, n: number): string => String.fromCharCode(...b.subarray(i, i + n));
  if (txt(0, 4) !== 'RIFF' || txt(8, 4) !== 'WEBP') return false;
  if (txt(12, 4) === 'VP8X' && b.length > 20 && ((b[20] as number) & 0x0c) !== 0) return false;
  return !temTrecho(b, 'EXIF') && !temTrecho(b, 'XMP ');
}

/** Texto da primeira resposta do Gemini (partes de texto juntas). */
function textoDe(j: unknown): string | null {
  const c = (j as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> })?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(c)) return null;
  const t = c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
  return t.length > 0 && t.length <= 20_000 ? t : null;
}

export function criarIaGemini(op: OpcoesGemini): IaPort {
  const f = op.fetch ?? fetch;
  const base = (op.base ?? BASE_GEMINI).replace(/\/+$/, '');
  return {
    async identificar(imagem, pedido, sinal): Promise<ResultadoIa> {
      if (!webpSemMetadados(imagem)) return { tipo: 'nao_enviado' };   // A53: sem garantia de imagem limpa, nada sai
      // maxOutputTokens corta resposta que desanda (vira inválida e é tentada de novo dentro dos 10 s); raciocínio mínimo só nos
      // modelos "lite" (o flash comum recusa 'minimal' com 400).
      const corpoDe = (modelo: string) => JSON.stringify({
        contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'image/webp', data: base64(imagem) } }, { text: pedido === 'busca' ? INSTRUCAO_IA_BUSCA : INSTRUCAO_IA_ANUNCIO }] }],
        generationConfig: {
          responseMimeType: 'application/json', responseJsonSchema: pedido === 'busca' ? ESQUEMA_GEMINI_BUSCA : ESQUEMA_GEMINI_ANUNCIO, temperature: 0, maxOutputTokens: 800,
          ...(modelo.includes('lite') ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {})
        }
      });
      // Google ocupado (429/5xx) costuma passar em segundos (07/12/2026: 2 falhas seguidas e depois normal): uma 2ª volta pela lista,
      // depois de uma pausa curta, ainda dentro dos 10 s do sinal.
      const tentativas = [...op.modelos, ...op.modelos];
      for (const [i, modelo] of tentativas.entries()) {
        if (i === op.modelos.length) await new Promise((ok) => setTimeout(ok, 700));
        if (sinal.aborted) break;
        let r: Response;
        try {
          r = await f(`${base}/v1beta/models/${encodeURIComponent(modelo)}:generateContent`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': op.chave }, body: corpoDe(modelo), signal: sinal
          });
        } catch {
          return { tipo: 'indisponivel', tecnica: true };   // rede ou tempo total esgotado
        }
        if (r.status === 404 || r.status === 429 || r.status >= 500) { await r.body?.cancel().catch(() => undefined); continue; }
        if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return { tipo: 'indisponivel', tecnica: true }; }
        let t: string | null;
        try { t = textoDe(await r.json()); } catch { return sinal.aborted ? { tipo: 'indisponivel', tecnica: true } : { tipo: 'invalida' }; }
        if (t === null) return { tipo: 'invalida' };
        try { return { tipo: 'ok', dados: JSON.parse(t) as unknown }; } catch { return { tipo: 'invalida' }; }
      }
      return { tipo: 'indisponivel', tecnica: true };
    }
  };
}
