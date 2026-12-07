/**
 * Worker agendador (plano D7): SEM rota pública (workers_dev=false). `scheduled` faz POST {BFF_URL}/api/interno/tick com HMAC;
 * o BFF já executa o tick (L6B2). Depois, se houver GITHUB_DISPATCH_TOKEN, decide se dispara o backup.yml (L7, plano 12).
 * O cron (a cada minuto) só é ligado na publicação (L9): até lá fica comentado no exemplo.
 */
import { z } from 'zod';
import { assinarChamada } from './assinatura.ts';
import { decidirDisparo, dispararBackup } from './backup.ts';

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
  /** Contagens devolvidas pelo BFF (só números). */
  contagens?: Record<string, number>;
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
      redirect: 'manual', // o Workers recusa 'error' (TypeError antes de sair); 3xx não é 200/204, então conta como falha
      // 50 s: o tick que publica no Facebook sobe as fotos e cria o post (10 a 20 s). Cortar a chamada cancela o tick no meio
      // (o post saía, mas o sistema não ficava sabendo e tentava de novo: 8 tentativas e 37 min em 07/12/2026). Tick que se
      // sobrepõe ao seguinte não repete nada: cada job fica reservado no banco (post 2 min, vitrine 3 min), mais que estes 50 s.
      signal: AbortSignal.timeout(opc.timeoutMs ?? 50_000)
    });
    let contagens: Record<string, number> | undefined;
    try {
      const j = (await r.json()) as { contagens?: unknown };
      if (j && typeof j.contagens === 'object' && j.contagens !== null) {
        contagens = Object.fromEntries(Object.entries(j.contagens).filter(([k, v]) => /^[a-z_]{2,40}$/.test(k) && Number.isInteger(v))) as Record<string, number>;
      }
    } catch { /* sem corpo JSON */ }
    return { ok: r.status === 200, status: r.status, ...(contagens ? { contagens } : {}) };
  } catch {
    return { ok: false, status: null };
  }
}

export default {
  async scheduled(evento: { scheduledTime?: number } | undefined, env: Record<string, unknown>): Promise<void> {
    const agora = evento?.scheduledTime ?? Date.now();
    const t = await executarTick(env, { agora });
    // Só o resultado (sem segredo): sem isto, um tick que não chega ao site passa em silêncio (06/12/2026).
    console.log(JSON.stringify({ evento: 'tick', ok: t.ok, status: t.status, config: Env.safeParse(env).success }));
    const modos = decidirDisparo(new Date(agora), t.ok ? (t.contagens?.aguardando_diario ?? 0) : 0);
    if (modos) await dispararBackup(env, modos);
  },
  /** Sem rota pública: qualquer requisição recebe o mesmo 404. */
  fetch(): Response {
    return new Response(null, { status: 404 });
  }
};
