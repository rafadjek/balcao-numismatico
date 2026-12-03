/**
 * Banco REAL pela Data API do Supabase (PostgREST), só pelas RPCs do schema `api`, com a chave secreta (papel service_role).
 * Usado pelo Worker (Pages). Sem módulos do Node. As RPCs devolvem o envelope {status, corpo}; erro de rede, timeout,
 * HTTP diferente de 200 ou envelope malformado LANÇA (as rotas transformam em 503, sem contar nos limites).
 */
import { ehInterna, type Banco, type FuncaoRpc, type RespostaRpc } from './portas.ts';

export interface OpcoesBancoRest {
  /** https://<ref>.supabase.co (sem barra final). */
  url: string;
  chaveSecreta: string;
  timeoutMs?: number;
  /** Para testes: substitui o fetch global. */
  fetch?: typeof fetch;
  /** Medição (prova R4): chamado com o nome da RPC e a duração. Nunca recebe dados. */
  medir?: (fn: FuncaoRpc, ms: number, http: number | null) => void;
}

export function criarBancoRest(op: OpcoesBancoRest): Banco {
  const base = `${op.url.replace(/\/+$/, '')}/rest/v1/rpc/`;
  const f = op.fetch ?? fetch;
  const timeoutMs = op.timeoutMs ?? 8000;
  return {
    async chamar(fn: FuncaoRpc, sessaoHash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown>): Promise<RespostaRpc> {
      const corpo = ehInterna(fn) ? { p_ctx: ctx, p_dados: dados } : { p_sessao_hash: sessaoHash, p_ctx: ctx, p_dados: dados };
      const inicio = Date.now();
      let http: number | null = null;
      try {
        const r = await f(`${base}${fn}`, {
          method: 'POST',
          headers: { apikey: op.chaveSecreta, 'content-type': 'application/json', 'content-profile': 'api', 'accept-profile': 'api', accept: 'application/json' },
          body: JSON.stringify(corpo),
          signal: AbortSignal.timeout(timeoutMs)
        });
        http = r.status;
        if (r.status !== 200) {
          await r.body?.cancel().catch(() => undefined);
          throw new Error(`rpc ${fn}: HTTP ${r.status}`);
        }
        const j = (await r.json()) as unknown;
        if (!j || typeof j !== 'object' || typeof (j as RespostaRpc).status !== 'number' || typeof (j as RespostaRpc).corpo !== 'object' || (j as RespostaRpc).corpo === null) {
          throw new Error(`rpc ${fn}: envelope inválido`);
        }
        return j as RespostaRpc;
      } finally {
        op.medir?.(fn, Date.now() - inicio, http);
      }
    }
  };
}
