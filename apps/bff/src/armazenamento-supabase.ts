/**
 * Storage REAL do Supabase: bucket privado `fotos`, só com a chave secreta (no BFF). Sem módulos do Node.
 * gravar não sobrescreve (x-upsert: false): objeto já existente = falha. ler: bytes, null (não existe) ou 'erro'.
 */
import type { ArmazenamentoPort } from './portas.ts';

export interface OpcoesArmazenamento {
  url: string;
  chaveSecreta: string;
  bucket?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Medição (prova R4): operação, duração e HTTP. Nunca recebe bytes nem a chave. */
  medir?: (op: 'gravar' | 'ler' | 'apagar', ms: number, http: number | null) => void;
}

const CHAVE_OK = /^[0-9a-f-]{36}\/(480|1600)\.webp$/;

export function criarArmazenamentoSupabase(op: OpcoesArmazenamento): ArmazenamentoPort {
  const f = op.fetch ?? fetch;
  const t = op.timeoutMs ?? 8000;
  const base = `${op.url.replace(/\/+$/, '')}/storage/v1/object/${op.bucket ?? 'fotos'}/`;
  const cab = { apikey: op.chaveSecreta, authorization: `Bearer ${op.chaveSecreta}` };
  const medido = async <T>(nome: 'gravar' | 'ler' | 'apagar', fn: (anotar: (s: number) => void) => Promise<T>): Promise<T> => {
    const inicio = Date.now();
    let http: number | null = null;
    try { return await fn((s) => { http = s; }); } finally { op.medir?.(nome, Date.now() - inicio, http); }
  };
  return {
    gravar: (chave, bytes) => medido('gravar', async (anotar) => {
      if (!CHAVE_OK.test(chave)) return false;
      try {
        const r = await f(base + chave, { method: 'POST', headers: { ...cab, 'content-type': 'image/webp', 'x-upsert': 'false', 'cache-control': 'no-store' }, body: bytes, signal: AbortSignal.timeout(t) });
        anotar(r.status);
        await r.body?.cancel().catch(() => undefined);
        return r.status === 200;
      } catch { return false; }
    }),
    ler: (chave) => medido('ler', async (anotar) => {
      if (!CHAVE_OK.test(chave)) return null;
      try {
        const r = await f(base + chave, { headers: cab, signal: AbortSignal.timeout(t) });
        anotar(r.status);
        if (r.status === 200) return new Uint8Array(await r.arrayBuffer());
        // O Storage responde 400 "not_found" (e às vezes 404) para objeto ausente.
        const texto = await r.text().catch(() => '');
        if (r.status === 404) return null;
        if (r.status === 400) {
          let j: { error?: unknown; statusCode?: unknown } = {};
          try { j = JSON.parse(texto) as typeof j; } catch { /* corpo não JSON */ }
          if (j.error === 'not_found' || String(j.statusCode) === '404') return null;
        }
        return 'erro';
      } catch { return 'erro'; }
    }),
    apagar: (chave) => medido('apagar', async (anotar) => {
      if (!CHAVE_OK.test(chave)) return false;
      try {
        const r = await f(`${op.url.replace(/\/+$/, '')}/storage/v1/object/${op.bucket ?? 'fotos'}`, {
          method: 'DELETE', headers: { ...cab, 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: [chave] }), signal: AbortSignal.timeout(t)
        });
        anotar(r.status);
        await r.body?.cancel().catch(() => undefined);
        // Apagar em lote responde 200 com a lista do que saiu (vazia se não existia): os dois casos = não existe mais.
        return r.status === 200;
      } catch { return false; }
    })
  };
}
