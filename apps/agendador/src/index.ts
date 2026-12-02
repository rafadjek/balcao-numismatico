/**
 * Worker agendador (plano D7): SEM rota pública (workers_dev=false). `scheduled` faz POST {BFF_URL}/api/interno/tick com HMAC;
 * o BFF já executa o tick (L6B2). O cron (a cada minuto) só é ligado na publicação (L9): até lá fica comentado no exemplo.
 */
import { z } from 'zod';
import { assinarChamada } from './assinatura.ts';

export const CAMINHO_TICK = '/api/interno/tick';

const Env = z.object({
  BFF_URL: z.string().max(300).refine((v) => {
    try {
      const u = new URL(v);
      const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      return (u.protocol === 'https:' || (u.protocol === 'http:' && local)) && u.pathname === '/' && !u.search && !u.username;
    } catch {
      return false;
    }
  }, 'BFF_URL inválida'),
  TICK_HMAC: z.string().min(32).max(512)
});

export interface ResultadoTick {
  ok: boolean;
  status: number | null;
}

export async function executarTick(
  env: Record<string, unknown>,
  opc: { agora?: number; fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<ResultadoTick> {
  const e = Env.safeParse(env);
  if (!e.success) return { ok: false, status: null }; // configuração inválida: não chama nada
  const corpo = JSON.stringify({ lote: 5 });
  const cab = await assinarChamada({ chave: e.data.TICK_HMAC, metodo: 'POST', caminho: CAMINHO_TICK, corpo, agora: opc.agora ?? Date.now() });
  try {
    const r = await (opc.fetchImpl ?? fetch)(new URL(CAMINHO_TICK, e.data.BFF_URL), {
      method: 'POST',
      headers: { ...cab, 'content-type': 'application/json', 'content-length': String(new TextEncoder().encode(corpo).byteLength) },
      body: corpo,
      redirect: 'error',
      signal: AbortSignal.timeout(opc.timeoutMs ?? 10_000)
    });
    await r.arrayBuffer().catch(() => undefined);
    return { ok: r.status === 200, status: r.status };
  } catch {
    return { ok: false, status: null };
  }
}

export default {
  async scheduled(_evento: unknown, env: Record<string, unknown>): Promise<void> {
    await executarTick(env);
  },
  /** Sem rota pública: qualquer requisição recebe o mesmo 404. */
  fetch(): Response {
    return new Response(null, { status: 404 });
  }
};
