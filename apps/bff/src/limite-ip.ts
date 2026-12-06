/**
 * Limite de uso por IP (06/12/2026, depois da divulgação nos grupos): segura rajadas de um mesmo endereço antes de
 * gastar banco, Auth, fotos ou IA. Conta numa janela fixa de 1 minuto, na memória de cada instância do Worker.
 * Não substitui os limites do banco (cadastro por dia, anúncios, fotos, IA): é a primeira barreira, barata.
 * Valores folgados porque operadora de celular põe muita gente atrás do mesmo IP (CGNAT); fotos da vitrine contam como leitura.
 * Leitura (GET/HEAD) e escrita têm cotas separadas; o resto das rotas internas (tick, backup) não passa por aqui.
 */
export interface OpcoesLimiteIp {
  /** Pedidos de leitura por minuto por IP. */
  leituras: number;
  /** Pedidos de escrita (POST, PUT, PATCH, DELETE) por minuto por IP. */
  escritas: number;
  janelaMs?: number;
  /** Teto de IPs guardados por instância; passou, a contagem recomeça (nunca cresce sem fim). */
  maxIps?: number;
}

export const LIMITE_IP_PADRAO: OpcoesLimiteIp = { leituras: 600, escritas: 60 };

export type ResultadoLimite = { ok: true } | { ok: false; retryAfterS: number };

export function criarLimiteIp(op: OpcoesLimiteIp, agora: () => number = Date.now) {
  const janela = op.janelaMs ?? 60_000;
  const maxIps = op.maxIps ?? 20_000;
  let inicio = agora();
  let contagem = new Map<string, number>();
  return function conferir(ip: string, escrita: boolean): ResultadoLimite {
    const t = agora();
    if (t - inicio >= janela || contagem.size >= maxIps) {
      inicio = t;
      contagem = new Map();
    }
    const chave = `${escrita ? 'e' : 'l'}:${ip}`;
    const n = (contagem.get(chave) ?? 0) + 1;
    contagem.set(chave, n);
    if (n > (escrita ? op.escritas : op.leituras)) return { ok: false, retryAfterS: Math.max(1, Math.ceil((inicio + janela - t) / 1000)) };
    return { ok: true };
  };
}

/** Rotas fora do limite: as internas são assinadas (tick, backup) e a saúde é usada pelo monitoramento. */
export const foraDoLimite = (caminho: string) => caminho.startsWith('/api/interno/') || caminho === '/api/saude';
