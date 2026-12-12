/**
 * Montagem do Worker do Pages (usada por worker.ts e pelas provas). Banco (Data API) e Storage reais do Supabase com a chave
 * secreta. Sem SUPABASE_URL/SUPABASE_SECRET_KEY válidas, a configuração vale como inválida e TODAS as rotas respondem 503
 * (falha fechada, inclusive /api/saude). Auth real (L2B2) com a mesma chave; links dos e-mails voltam para SITE_ORIGIN.
 * Processador de fotos (L3B2): Edge Function `processar-foto`, só com PROCESSADOR_HMAC válida (hexadecimal, 32 bytes ou mais);
 * sem ela, o envio de foto responde 503 PROCESSADOR_INDISPONIVEL. PROCESSADOR_URL é opcional (padrão: a função do mesmo projeto).
 * IA por foto (M2): o Gemini real é montado pelas rotas a partir de GOOGLE_GEMINI_API_KEY e GEMINI_MODELOS (config.ts); sem a chave,
 * POST /api/ia/* responde 200 {disponivel:false}. A imagem enviada é o `{foto_id}/480.webp` do mesmo Storage (já sem metadados).
 */
import { LIMITE_IP_PADRAO } from './limite-ip.ts';
import { criarApp, type OpcoesApp } from './app.ts';
import { criarArmazenamentoSupabase } from './armazenamento-supabase.ts';
import { criarAuthSupabase } from './auth-supabase.ts';
import { criarBancoRest } from './banco-rest.ts';
import { criarProcessadorSupabase } from './processador-supabase.ts';
import type { Env } from './config.ts';
import type { Banco } from './portas.ts';
import type { LimitadorFluxo } from './protecoes.ts';

type Ativos = { fetch: (r: Request) => Promise<Response> };
const texto = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const URL_SUPABASE = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/;

/** Só existe no runtime dos Workers: fluxo nativo de tamanho fixo (dá Content-Length ao fetch e erra se o tamanho diferir). */
declare const FixedLengthStream: (new (tamanho: number) => TransformStream<Uint8Array, Uint8Array>) | undefined;

/**
 * Limitador nativo da foto (prova R4): o corpo do pedido e o FixedLengthStream são fluxos internos do runtime, então o
 * pipeThrough corre fora do JS (o limitador em JS custou 178–220 ms de CPU com 8 MiB; o repasse nativo, 1 ms). O runtime
 * já não entrega mais bytes que o Content-Length; se vierem menos, o fluxo erra, o repasse falha e a rota devolve 503
 * liberando a reserva. Por isso `falha` é sempre null aqui: o processador confere o tamanho real de qualquer forma.
 */
export const limitarFluxoNativo: LimitadorFluxo | undefined =
  typeof FixedLengthStream === 'function'
    ? (origem, tamanho) => ({ fluxo: origem.pipeThrough(new FixedLengthStream(tamanho)) as ReadableStream<Uint8Array<ArrayBuffer>>, tamanho, falha: () => null })
    : undefined;

const bancoFechado: Banco = { chamar: () => Promise.reject(new Error('banco não configurado')) };

/** index.html do build (binding ASSETS do Pages), lido uma vez por instância. */
function modeloDe(env: Env): () => Promise<string | null> {
  let cache: Promise<string | null> | null = null;
  return () => {
    const ativos = env.ASSETS as Ativos | undefined;
    if (!ativos) return Promise.resolve(null);
    // Só o resultado bom fica guardado: uma falha passageira não pode deixar a instância servindo o modelo mínimo para sempre.
    cache ??= ativos.fetch(new Request('https://ativos.invalid/')).then((r) => (r.ok ? r.text() : null)).catch(() => null)
      .then((t) => { if (t === null) cache = null; return t; });
    return cache;
  };
}

export function opcoesReais(env: Env): Omit<OpcoesApp, 'ipConfiavel'> {
  const url = texto(env.SUPABASE_URL);
  const chave = texto(env.SUPABASE_SECRET_KEY);
  const ok = url !== null && chave !== null && URL_SUPABASE.test(url);
  const hmac = texto(env.PROCESSADOR_HMAC);
  const procUrl = texto(env.PROCESSADOR_URL);
  const proc = ok && hmac !== null && /^[0-9a-f]{64,}$/.test(hmac) && hmac.length % 2 === 0 && new Set(hmac.match(/../g)).size >= 8 && (procUrl === null || procUrl.startsWith('https://'));
  return {
    // Sem Supabase válido nada funciona: a configuração inteira vale como inválida (503 em tudo, inclusive /api/saude).
    ...(ok ? {} : { lerEnv: () => undefined }),
    banco: ok ? criarBancoRest({ url, chaveSecreta: chave }) : bancoFechado,
    ...(ok ? { armazenamento: criarArmazenamentoSupabase({ url, chaveSecreta: chave }) } : {}),
    ...(proc ? { processador: criarProcessadorSupabase({ url, chaveSecreta: chave, chaveHmac: hmac, ...(procUrl ? { funcaoUrl: procUrl } : {}) }) } : {}),
    ...(ok ? { auth: criarAuthSupabase({ url, chaveSecreta: chave, ...(texto(env.SITE_ORIGIN) ? { site: texto(env.SITE_ORIGIN) as string } : {}) }) } : {}),
    modeloHtml: modeloDe(env),
    ...(limitarFluxoNativo ? { limitarFluxo: limitarFluxoNativo } : {})
  };
}

/** Monta o handler; `extra` existe só para as provas (R4) trocarem portas e medirem. */
export function montarWorker(extra?: (env: Env, base: Omit<OpcoesApp, 'ipConfiavel'>) => Partial<OpcoesApp>) {
  let app: ReturnType<typeof criarApp> | null = null;
  let envDoApp: Env | null = null;
  return {
    fetch(request: Request, env: Env): Response | Promise<Response> {
      if (!app || envDoApp !== env) {
        const base = opcoesReais(env);
        app = criarApp({ metal: {}, ipConfiavel: (c) => c.req.raw.headers.get('cf-connecting-ip'), limiteIp: LIMITE_IP_PADRAO, ...base, ...(extra?.(env, base) ?? {}) });
        envDoApp = env;
      }
      return app.fetch(request, env);
    }
  };
}

