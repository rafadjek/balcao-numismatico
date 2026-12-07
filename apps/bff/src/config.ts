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
  BACKUP_NOMES_HMAC: chave.optional(),
  MIDIA_HMAC_CHAVE: chave.optional(),
  // Contas (L2B1b). Formato "versão:valor", separados por vírgula; a primeira é a atual.
  EMAIL_HMAC_CHAVES: z.string().max(2000).optional(),
  EMAIL_CIFRA_CHAVES: z.string().max(2000).optional(),
  // Contato (L2B1c): chaves PRÓPRIAS, separadas das do e-mail. Cifra AES-256-GCM (base64 de 32 bytes) e HMAC do telefone.
  CONTATO_CHAVES: z.string().max(2000).optional(),
  TELEFONE_HMAC_CHAVES: z.string().max(2000).optional(),
  // IA por foto (M2). Opcionais: ausentes ou fora do formato = IA indisponível (A51), sem derrubar o resto do site.
  // Robô do WhatsApp (M3): chave PRÓPRIA da VM (diferente do tick e do backup) e o número público do chip, só dígitos.
  ROBO_HMAC: chave.optional(),
  WHATSAPP_ROBO_NUMERO: z.string().regex(/^\d{10,15}$/).optional(),
  // M4: página do Facebook (F11). Token de PÁGINA (nunca de perfil pessoal); só o BFF o vê, nunca o banco nem o log.
  FACEBOOK_PAGINA_ID: z.string().regex(/^\d{5,25}$/).optional(),
  FACEBOOK_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{40,600}$/).optional(),
  // 0480: chave da API do Numista (plano grátis). Ausente = sem ficha técnica automática.
  NUMISTA_API_KEY: z.string().regex(/^[A-Za-z0-9]{20,100}$/).optional(),
  GOOGLE_GEMINI_API_KEY: z.unknown().optional(),
  GEMINI_MODELOS: z.unknown().optional()
});

export interface Config {
  ambiente: (typeof AMBIENTES)[number];
  siteOrigin: string;
  limiteHmacChave: string;
  tickHmac: string;
  versao: string;
  /** Chave dos links de mídia (plano 8); ausente = links e mídia respondem 503. */
  midiaHmac?: string;
  /** Backup (L7): assinatura das chamadas do executor e chave dos nomes das fotos no destino. Ausentes = rotas de backup 503. */
  backup?: { hmac: string; nomesHmac: string };
  /** Chaves das contas; ausentes = rotas de conta respondem 503. */
  contas?: { emailHmacChave: string; cifraAtual: number; cifra: Record<number, string> };
  /** Chaves do telefone; ausentes = rotas de contato respondem 503. */
  contato?: { cifraAtual: number; cifra: Record<number, string>; hmacAtual: number; hmac: Record<number, string> };
  /** IA por foto (M2): chave do Gemini e modelos em ordem de tentativa. Ausente = rotas da IA respondem "indisponível". */
  ia?: { chave: string; modelos: string[] };
  /** Robô do WhatsApp (M3). Sem ROBO_HMAC as rotas internas do robô respondem 503; sem o número, o site não mostra o link do WhatsApp. */
  robo?: { hmac: string | null; numero: string | null };
  /** Página do Facebook (M4). Sem os dois, o canal fica "aguardando credencial" e nada tenta publicar (A86). */
  facebook?: { paginaId: string; token: string };
  /** Numista (0480): ficha técnica das moedas pelo tick. */
  numista?: { chave: string };
}

/** Modelos padrão (prova de cota gratuita do M2-K): o seguinte é tentado em 404, 429 ou 5xx. */
// lite primeiro: na conta gratuita (12/2026) o flash comum respondeu 429 sem cota, e o lite respondeu em ~1,5 s
export const GEMINI_MODELOS_PADRAO = ['gemini-flash-lite-latest', 'gemini-flash-latest'];

/** Chave e lista de modelos da IA; null se faltar ou estiver fora do formato (nunca lança nem devolve o motivo com o valor). */
export function configIa(chave: unknown, modelos: unknown): { chave: string; modelos: string[] } | null {
  // formatos do Google: "AIza..." (antigo) e "AQ.Ab..." (AI Studio, 12/2026, tem ponto)
  if (typeof chave !== 'string' || !/^[A-Za-z0-9_.-]{20,200}$/.test(chave)) return null;
  let lista = GEMINI_MODELOS_PADRAO;
  if (modelos !== undefined && modelos !== '') {
    if (typeof modelos !== 'string' || modelos.length > 500) return null;
    lista = modelos.split(',').map((m) => m.trim()).filter(Boolean);
    if (lista.length === 0 || lista.length > 5 || !lista.every((m) => /^[a-z0-9][a-z0-9.-]{1,80}$/.test(m))) return null;
  }
  return { chave, modelos: lista };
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
  const config: Config = { ambiente, siteOrigin: d.SITE_ORIGIN, limiteHmacChave: d.LIMITE_HMAC_CHAVE, tickHmac: d.TICK_HMAC, versao: d.VERSAO ?? '0.1.0' };
  if (d.EMAIL_HMAC_CHAVES !== undefined || d.EMAIL_CIFRA_CHAVES !== undefined) {
    const h = listaDeChaves(d.EMAIL_HMAC_CHAVES, (v) => v.length >= 32 && v.length <= 256);
    const k = listaDeChaves(d.EMAIL_CIFRA_CHAVES, (v) => /^[A-Za-z0-9+/]{43}=$/.test(v)); // 32 bytes em base64
    if (!h || !k) return { ok: false, motivo: 'chaves de conta inválidas' };
    config.contas = { emailHmacChave: h.valores[h.atual] as string, cifraAtual: k.atual, cifra: k.valores };
  }
  if (d.CONTATO_CHAVES !== undefined || d.TELEFONE_HMAC_CHAVES !== undefined) {
    const cf = listaDeChaves(d.CONTATO_CHAVES, (v) => /^[A-Za-z0-9+/]{43}=$/.test(v));
    const hm = listaDeChaves(d.TELEFONE_HMAC_CHAVES, (v) => v.length >= 32 && v.length <= 256);
    if (!cf || !hm) return { ok: false, motivo: 'chaves de contato inválidas' };
    // chave própria: nenhum valor pode ser igual ao de outra finalidade
    const outras = new Set([...Object.values(config.contas ? config.contas.cifra : {}), ...(config.contas ? [config.contas.emailHmacChave] : []), d.LIMITE_HMAC_CHAVE, d.TICK_HMAC]);
    if ([...Object.values(cf.valores), ...Object.values(hm.valores)].some((v) => outras.has(v))) return { ok: false, motivo: 'chaves de contato repetidas' };
    config.contato = { cifraAtual: cf.atual, cifra: cf.valores, hmacAtual: hm.atual, hmac: hm.valores };
  }
  if (d.MIDIA_HMAC_CHAVE !== undefined) {
    if (d.MIDIA_HMAC_CHAVE === d.LIMITE_HMAC_CHAVE || d.MIDIA_HMAC_CHAVE === d.TICK_HMAC) return { ok: false, motivo: 'chave de mídia repetida' };
    config.midiaHmac = d.MIDIA_HMAC_CHAVE;
  }
  if (d.BACKUP_HMAC !== undefined || d.BACKUP_NOMES_HMAC !== undefined) {
    if (!d.BACKUP_HMAC || !d.BACKUP_NOMES_HMAC) return { ok: false, motivo: 'chaves de backup incompletas' };
    const outras = new Set([d.LIMITE_HMAC_CHAVE, d.TICK_HMAC, d.MIDIA_HMAC_CHAVE, d.BACKUP_HMAC]);
    if (d.BACKUP_HMAC === d.LIMITE_HMAC_CHAVE || d.BACKUP_HMAC === d.TICK_HMAC || d.BACKUP_HMAC === d.MIDIA_HMAC_CHAVE || outras.has(d.BACKUP_NOMES_HMAC)) {
      return { ok: false, motivo: 'chave de backup repetida' };
    }
    config.backup = { hmac: d.BACKUP_HMAC, nomesHmac: d.BACKUP_NOMES_HMAC };
  }
  if (d.ROBO_HMAC !== undefined || d.WHATSAPP_ROBO_NUMERO !== undefined) {
    const outras = [d.LIMITE_HMAC_CHAVE, d.TICK_HMAC, d.MIDIA_HMAC_CHAVE, d.BACKUP_HMAC, d.BACKUP_NOMES_HMAC, d.PROCESSADOR_HMAC];
    if (d.ROBO_HMAC !== undefined && outras.includes(d.ROBO_HMAC)) return { ok: false, motivo: 'chave do robô repetida' };
    config.robo = { hmac: d.ROBO_HMAC ?? null, numero: d.WHATSAPP_ROBO_NUMERO ?? null };
  }
  if (d.FACEBOOK_PAGINA_ID !== undefined || d.FACEBOOK_TOKEN !== undefined) {
    if (!d.FACEBOOK_PAGINA_ID || !d.FACEBOOK_TOKEN) return { ok: false, motivo: 'facebook incompleto (página e token)' };
    config.facebook = { paginaId: d.FACEBOOK_PAGINA_ID, token: d.FACEBOOK_TOKEN };
  }
  if (d.NUMISTA_API_KEY) config.numista = { chave: d.NUMISTA_API_KEY };
  const ia = configIa(d.GOOGLE_GEMINI_API_KEY, d.GEMINI_MODELOS);
  if (ia) config.ia = ia;
  return { ok: true, config };
}

/** "1:valor,2:valor": a primeira é a atual. Devolve null se qualquer item for inválido. */
function listaDeChaves(texto: string | undefined, valida: (v: string) => boolean): { atual: number; valores: Record<number, string> } | null {
  if (!texto) return null;
  const valores: Record<number, string> = {};
  let atual = 0;
  for (const item of texto.split(',')) {
    const m = /^(\d{1,4}):(.+)$/.exec(item.trim());
    if (!m || !valida(m[2] as string)) return null;
    const v = Number(m[1]);
    if (v < 1 || v in valores) return null;
    valores[v] = m[2] as string;
    if (atual === 0) atual = v;
  }
  return atual === 0 ? null : { atual, valores };
}
