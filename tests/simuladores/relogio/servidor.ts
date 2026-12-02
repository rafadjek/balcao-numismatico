/**
 * Simulador de relógio (L1g, pronto para L2B1/L3B1): tempo controlado pelo teste, que nunca avança sozinho.
 * GET /agora; POST /fixar {iso}; POST /avancar {ms}; POST /reiniciar.
 * `RelogioSimulado` também serve dentro do processo (injetar como `agora()`).
 */
import { executarComoPrograma, lerJson, responder, subir, type Pedido, type Simulador } from '../auth/base.ts';

export const INICIO_PADRAO = '2026-12-01T12:00:00.000Z';

export class RelogioSimulado {
  private ms: number;
  constructor(inicio: string = INICIO_PADRAO) {
    this.ms = Date.parse(inicio);
  }
  agora = (): number => this.ms;
  fixar(iso: string): void {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) throw new Error('data inválida');
    this.ms = t;
  }
  avancar(ms: number): void {
    if (!Number.isFinite(ms)) throw new Error('valor inválido');
    this.ms += ms;
  }
}

export async function iniciarSimulador(porta = 0): Promise<Simulador & { relogio: RelogioSimulado }> {
  const relogio = new RelogioSimulado();
  const resposta = () => ({ agora_ms: relogio.agora(), iso: new Date(relogio.agora()).toISOString() });
  const sim = await subir((p: Pedido) => {
    if (p.metodo === 'GET' && p.caminho === '/agora') return responder(p.res, 200, resposta());
    if (p.metodo === 'POST' && p.caminho === '/reiniciar') {
      relogio.fixar(INICIO_PADRAO);
      return responder(p.res, 200, resposta());
    }
    if (p.metodo === 'POST' && (p.caminho === '/fixar' || p.caminho === '/avancar')) {
      const j = lerJson(p);
      try {
        if (p.caminho === '/fixar') {
          if (typeof j?.iso !== 'string') throw new Error('iso');
          relogio.fixar(j.iso);
        } else {
          if (typeof j?.ms !== 'number') throw new Error('ms');
          relogio.avancar(j.ms);
        }
      } catch {
        return responder(p.res, 400, { erro: 'entrada inválida' });
      }
      return responder(p.res, 200, resposta());
    }
    return responder(p.res, 404, { erro: 'não encontrado' });
  }, porta);
  return { ...sim, relogio };
}

await executarComoPrograma('relogio', import.meta.url, iniciarSimulador);
