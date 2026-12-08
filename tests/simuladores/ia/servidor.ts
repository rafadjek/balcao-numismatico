/**
 * Simulador do Gemini (M2, A51 a A56 e A63). Imita POST /v1beta/models/{modelo}:generateContent, só em 127.0.0.1, sem rede externa.
 * Conta as requisições e guarda a ÚLTIMA recebida (caminho, cabeçalhos e corpo) para provar o que saiu (A52/A53).
 * Cenários (POST /__cenario {"cenario": ...}): sucesso, json_invalido, timeout, 429, campos_proibidos, 404_primeiro (o 1º modelo some).
 * GET /__detalhe devolve {requisicoes, ultimo}; POST /__zerar zera o contador.
 */
import { executarComoPrograma, lerJson, responder, subir, type Pedido, type Simulador } from '../auth/base.ts';

export type CenarioIa = 'sucesso' | 'json_invalido' | 'timeout' | '429' | 'campos_proibidos' | '404_primeiro';
export const CENARIOS_IA: readonly CenarioIa[] = ['sucesso', 'json_invalido', 'timeout', '429', 'campos_proibidos', '404_primeiro'];
export interface PedidoIa { caminho: string; cabecalhos: Record<string, string>; corpo: unknown }

const SUGESTAO = { tipo: 'moeda', titulo: '1 Real 1994 Brasil', campos: { pais: 'Brasil', periodo: 'República', denominacao: '1 Real', ano: 1994, material: 'aço inoxidável' }, conservacao: 'MBC', pecas: [] };
const PROIBIDA = {
  ...SUGESTAO, titulo: 'Moeda rara de 1 Real, ótima oportunidade', preco: 'R$ 50,00', valor_mercado: 120, raridade: 'R3', autentica: true, oportunidade: 'compre já',
  campos: { ...SUGESTAO.campos, material: 'prata autêntica' }
};
/** Robô do WhatsApp (0500): várias fotos e o texto do anúncio; traz um indício de variante (o banco precisa aceitar a chave). */
export const SUGESTAO_TEXTO = {
  ...SUGESTAO, fotos: ['frente de uma moeda de 1 Real', 'verso da mesma moeda'], texto: 'Moeda 1 Real 1994\nBrasil, Plano Real\nAço inoxidável\nEstado: MBC',
  variante: { texto: 'Possível cunho descentralizado' }
};
const resposta = (texto: string) => ({ candidates: [{ content: { role: 'model', parts: [{ text: texto }] }, finishReason: 'STOP' }] });

export async function iniciarSimulador(porta = 0): Promise<Simulador & { detalhe: () => { requisicoes: number; ultimo: PedidoIa | null }; cenario: (c: CenarioIa) => void; zerar: () => void }> {
  let cenario: CenarioIa = 'sucesso';
  let requisicoes = 0;
  let ultimo: PedidoIa | null = null;
  const pendentes = new Set<ReturnType<typeof setTimeout>>();
  const sim = await subir((p: Pedido) => {
    if (p.caminho === '/__cenario' && p.metodo === 'POST') {
      const c = lerJson(p)?.cenario;
      if (typeof c !== 'string' || !(CENARIOS_IA as readonly string[]).includes(c)) return responder(p.res, 400, { erro: 'cenário desconhecido' });
      cenario = c as CenarioIa;
      return responder(p.res, 204);
    }
    if (p.caminho === '/__zerar' && p.metodo === 'POST') { requisicoes = 0; ultimo = null; return responder(p.res, 204); }
    if (p.caminho === '/__detalhe' && p.metodo === 'GET') return responder(p.res, 200, { requisicoes, ultimo });
    const m = /^\/v1beta\/models\/([a-z0-9.-]+):generateContent$/.exec(p.caminho);
    if (p.metodo !== 'POST' || !m) return responder(p.res, 404, { error: { code: 404, status: 'NOT_FOUND' } });
    requisicoes++;
    const corpo = lerJson(p);
    ultimo = { caminho: p.caminho, cabecalhos: Object.fromEntries(Object.entries(p.req.headers).map(([k, v]) => [k, String(v)])), corpo };
    if (p.req.headers['x-goog-api-key'] === undefined) return responder(p.res, 403, { error: { code: 403, status: 'PERMISSION_DENIED' } });
    if (cenario === '429') return responder(p.res, 429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED' } });
    if (cenario === '404_primeiro' && m[1] === 'gemini-flash-latest') return responder(p.res, 404, { error: { code: 404, status: 'NOT_FOUND' } });
    if (cenario === 'timeout') {
      const t = setTimeout(() => { pendentes.delete(t); if (!p.res.writableEnded) responder(p.res, 200, resposta(JSON.stringify(SUGESTAO))); }, 15_000);
      pendentes.add(t);
      return;
    }
    if (cenario === 'json_invalido') return responder(p.res, 200, resposta('isto não é JSON { "tipo": '));
    const pedido = JSON.stringify(corpo) ?? '';
    const texto = pedido.includes('procurar') ? JSON.stringify({ termos: ['1 Real', 'Brasil', '1994', 'moeda rara', 'preço de mercado'] })
      : pedido.includes('Você escreve anúncios') ? JSON.stringify(SUGESTAO_TEXTO)
      : JSON.stringify(cenario === 'campos_proibidos' ? PROIBIDA : SUGESTAO);
    return responder(p.res, 200, resposta(texto));
  }, porta);
  return {
    ...sim,
    detalhe: () => ({ requisicoes, ultimo }),
    cenario: (c) => { cenario = c; },
    zerar: () => { requisicoes = 0; ultimo = null; },
    encerrar: async () => { for (const t of pendentes) clearTimeout(t); pendentes.clear(); await sim.encerrar(); }
  };
}

await executarComoPrograma('ia', import.meta.url, iniciarSimulador);
