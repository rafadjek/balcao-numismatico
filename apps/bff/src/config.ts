/**
 * Configuração do BFF (plano 15.1): validada por Zod a partir das variáveis do ambiente.
 * Falha fechada: inválida ou ausente, ou MODO_DEMO em produção, faz todas as rotas responderem 503.
 * Nomes e locais dos segredos: ver .env.example (só nomes).
 */
import { z } from 'zod';

export type Env = Record<string, unknown>;

const AMBIENTES = ['producao', 'preview', 'local', 'teste'] as const;
const chave = z.string().min(32).max(512);
const url = z.string().max(300).refine((v) => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}, 'URL inválida');

const Esquema = z.object({
  AMBIENTE: z.enum(AMBIENTES),
  SITE_ORIGIN: z.string().max(200),
  LIMITE_HMAC_CHAVE: chave,
  TICK_HMAC: chave,
  VERSAO: z.string().min(1).max(40).optional(),
  MODO_DEMO: z.string().max(20).optional(),
  // Presentes no plano; nenhuma é usada neste lote. Se vierem, precisam ter formato válido.
  SUPABASE_URL: url.optional(),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1).max(512).optional(),
  SUPABASE_SECRET_KEY: z.string().min(1).max(512).optional(),
  PROCESSADOR_URL: url.optional(),
  PROCESSADOR_HMAC: chave.optional(),
  BACKUP_HMAC: chave.optional(),
  MIDIA_HMAC_CHAVE: chave.optional()
});

export interface Config {
  ambiente: (typeof AMBIENTES)[number];
  siteOrigin: string;
  limiteHmacChave: string;
  tickHmac: string;
  versao: string;
}

export type ResultadoConfig = { ok: true; config: Config } | { ok: false; motivo: string };

/** Origem exata: esquema + host (+ porta), sem caminho, consulta, credenciais nem barra final. */
function origemValida(valor: string, ambiente: Config['ambiente']): boolean {
  let u: URL;
  try {
    u = new URL(valor);
  } catch {
    return false;
  }
  if (u.origin !== valor || u.origin === 'null') return false;
  if (u.protocol === 'https:') return true;
  // http só fora de produção e só em loopback
  return ambiente !== 'producao' && ambiente !== 'preview' && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
}

export function lerConfig(env: Env | undefined): ResultadoConfig {
  const bruto: Record<string, unknown> = {};
  for (const k of Object.keys(Esquema.shape)) {
    const v = env?.[k];
    if (v !== undefined) bruto[k] = v;
  }
  const r = Esquema.safeParse(bruto);
  if (!r.success) return { ok: false, motivo: `campos inválidos: ${r.error.issues.map((i) => i.path.join('.')).join(',')}` };
  const d = r.data;
  const ambiente = d.AMBIENTE;
  // MODO_DEMO: existir já basta em produção/preview; fora delas só aceita 'true' ou 'false'.
  if (d.MODO_DEMO !== undefined) {
    if (ambiente === 'producao' || ambiente === 'preview') return { ok: false, motivo: 'MODO_DEMO presente' };
    if (d.MODO_DEMO !== 'true' && d.MODO_DEMO !== 'false') return { ok: false, motivo: 'MODO_DEMO inválido' };
  }
  if (!origemValida(d.SITE_ORIGIN, ambiente)) return { ok: false, motivo: 'SITE_ORIGIN inválida' };
  return {
    ok: true,
    config: { ambiente, siteOrigin: d.SITE_ORIGIN, limiteHmacChave: d.LIMITE_HMAC_CHAVE, tickHmac: d.TICK_HMAC, versao: d.VERSAO ?? '0.1.0' }
  };
}
