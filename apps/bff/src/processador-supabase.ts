/**
 * Processador REAL de fotos (L3B2): Edge Function `processar-foto` no Supabase. Sem módulos do Node.
 * 1. Cria no Storage os 2 tokens de envio de uso único (`{foto_id}/1600.webp` e `480.webp`, sem sobrescrever).
 * 2. Assina o envelope (`@balcao/foto/envelope`, chave PROCESSADOR_HMAC) e repassa o corpo EM FLUXO, sem ler (plano B de D1).
 * 3. A função processa e grava os dois WebP ela mesma; aqui só chegam as medidas (recomendação da prova R4).
 * 200 = ok (arquivos gravados); 422 = imagem inválida; qualquer outra coisa = indisponível (a rota apaga e libera a vaga).
 */
import { ASSINATURA_HEX } from '@balcao/foto/assinatura';
import { assinarEnvelope, PRAZO_GRAVAR_MS } from '@balcao/foto/envelope';
import type { ProcessadorPort, ResultadoProcessador } from './portas.ts';

export interface OpcoesProcessador {
  /** https://<ref>.supabase.co */
  url: string;
  chaveSecreta: string;
  /** Chave do envelope: hexadecimal, 32 bytes ou mais (igual ao segredo PROCESSADOR_HMAC da função). */
  chaveHmac: string;
  /** Endereço da função; padrão `${url}/functions/v1/processar-foto`. */
  funcaoUrl?: string;
  bucket?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  agora?: () => number;
}

const HEX64 = /^[0-9a-f]{64}$/;
const ASSINATURA = new RegExp(`^[0-9a-f]{${ASSINATURA_HEX}}$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const inteiro = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

export function criarProcessadorSupabase(op: OpcoesProcessador): ProcessadorPort {
  const f = op.fetch ?? fetch;
  const base = op.url.replace(/\/+$/, '');
  const funcao = op.funcaoUrl ?? `${base}/functions/v1/processar-foto`;
  const bucket = op.bucket ?? 'fotos';
  const agora = op.agora ?? Date.now;
  const cab = { apikey: op.chaveSecreta, authorization: `Bearer ${op.chaveSecreta}` };

  /** Token de envio de uso único para um caminho (Storage: POST /object/upload/sign/...). null = falhou. */
  async function token(caminho: string): Promise<string | null> {
    try {
      const r = await f(`${base}/storage/v1/object/upload/sign/${bucket}/${caminho}`, {
        method: 'POST', headers: { ...cab, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(8000)
      });
      if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return null; }
      const j = (await r.json()) as { url?: unknown };
      if (typeof j.url !== 'string') return null;
      const t = new URL(j.url, base).searchParams.get('token');
      return t && /^[A-Za-z0-9._-]{1,4096}$/.test(t) ? t : null;
    } catch {
      return null;
    }
  }

  return {
    async processar(corpo, tamanho, fotoId, tipo = 'application/octet-stream'): Promise<ResultadoProcessador> {
      if (!UUID.test(fotoId)) return { tipo: 'indisponivel' };
      const [t1600, t480] = await Promise.all([token(`${fotoId}/1600.webp`), token(`${fotoId}/480.webp`)]);
      if (!t1600 || !t480) { await corpo.cancel().catch(() => undefined); return { tipo: 'indisponivel' }; }
      let assinatura: Record<string, string>;
      try {
        assinatura = await assinarEnvelope(op.chaveHmac, { fotoId, tamanho, tipo: tipo.toLowerCase().slice(0, 64), destino1600: t1600, destino480: t480 }, agora());
      } catch {
        await corpo.cancel().catch(() => undefined);
        return { tipo: 'indisponivel' };
      }
      try {
        const r = await f(funcao, {
          method: 'POST', headers: { ...assinatura, 'content-type': 'application/octet-stream' }, body: corpo,
          duplex: 'half', signal: AbortSignal.timeout(op.timeoutMs ?? PRAZO_GRAVAR_MS + 15_000 + 5_000)
        } as RequestInit);
        if (r.status === 422) { await r.body?.cancel().catch(() => undefined); return { tipo: 'invalida' }; }
        if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return { tipo: 'indisponivel' }; }
        const j = (await r.json()) as Record<string, unknown>;
        if (j.v !== 2 || !inteiro(j.largura, 1, 1600) || !inteiro(j.altura, 1, 1600) || typeof j.assinatura !== 'string' || !ASSINATURA.test(j.assinatura)
          || typeof j.sha_pixels !== 'string' || !HEX64.test(j.sha_pixels) || !inteiro(j.bytes_1600, 1, 600 * 1024) || !inteiro(j.bytes_480, 1, 80 * 1024)) {
          return { tipo: 'indisponivel' };
        }
        return { tipo: 'ok', largura: j.largura, altura: j.altura, assinatura: j.assinatura, shaPixels: j.sha_pixels, bytes: j.bytes_1600 + j.bytes_480 };
      } catch {
        return { tipo: 'indisponivel' };
      }
    }
  };
}
