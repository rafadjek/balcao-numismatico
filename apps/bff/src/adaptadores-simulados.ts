/** Adaptadores SIMULADOS do processador e do Storage (tests/simuladores). Os reais são do L3B2 (função Deno) e da L2B2 (Supabase Storage). */
import type { ArmazenamentoPort, ProcessadorPort } from './portas.ts';

const desb64 = (s: unknown): Uint8Array<ArrayBuffer> | null => {
  if (typeof s !== 'string') return null;
  const bin = atob(s);
  const o = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i);
  return o;
};

/**
 * Processador simulado: o simulador devolve os WebP em base64 e este adaptador os grava no `armazenamento` (como a função
 * real grava no Storage). Falha ao gravar = indisponível, como na função real (a rota apaga e libera a vaga).
 */
export function criarProcessadorSimulado(base: string, op: { timeoutMs?: number; armazenamento?: ArmazenamentoPort } = {}): ProcessadorPort {
  return {
    async processar(corpo, tamanho, fotoId) {
      try {
        const r = await fetch(`${base}/processar-foto`, {
          method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-tamanho': String(tamanho) }, body: corpo,
          duplex: 'half', signal: AbortSignal.timeout(op.timeoutMs ?? 8000)
        } as RequestInit);
        if (r.status === 422) return { tipo: 'invalida' };
        if (r.status !== 200) return { tipo: 'indisponivel' };
        const j = (await r.json()) as Record<string, unknown>;
        const w1600 = desb64(j.webp_1600_b64); const w480 = desb64(j.webp_480_b64);
        if (!w1600 || !w480 || typeof j.largura !== 'number' || typeof j.altura !== 'number' || typeof j.assinatura !== 'string' || typeof j.sha_pixels !== 'string') return { tipo: 'indisponivel' };
        if (!op.armazenamento) return { tipo: 'indisponivel' };
        const [a, b] = await Promise.all([op.armazenamento.gravar(`${fotoId}/1600.webp`, w1600), op.armazenamento.gravar(`${fotoId}/480.webp`, w480)]);
        if (!a || !b) return { tipo: 'indisponivel' };
        return { tipo: 'ok', largura: j.largura, altura: j.altura, assinatura: j.assinatura, shaPixels: j.sha_pixels, bytes: w1600.length + w480.length };
      } catch {
        return { tipo: 'indisponivel' };
      }
    }
  };
}

export function criarArmazenamentoSimulado(base: string, op: { timeoutMs?: number } = {}): ArmazenamentoPort {
  const t = op.timeoutMs ?? 5000;
  const url = (chave: string) => `${base}/objeto/fotos/${chave}`;
  return {
    async gravar(chave, bytes) {
      try { return (await fetch(url(chave), { method: 'PUT', body: bytes, signal: AbortSignal.timeout(t) })).status === 201; } catch { return false; }
    },
    async ler(chave) {
      try {
        const r = await fetch(url(chave), { signal: AbortSignal.timeout(t) });
        if (r.status === 404) return null;
        return r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : 'erro';
      } catch { return 'erro'; }
    },
    async apagar(chave) {
      try { const s = (await fetch(url(chave), { method: 'DELETE', signal: AbortSignal.timeout(t) })).status; return s === 204 || s === 404; } catch { return false; }
    }
  };
}
