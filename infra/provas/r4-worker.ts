/**
 * Worker da prova R4 (só para o projeto Pages temporário). É o _worker.js real (banco e Storage do Supabase pela Data API),
 * com três trocas que NÃO vão para produção:
 *  - Auth de prova, sem estado: o e-mail r4-<8 hex><2 dígitos>@example.invalid vira o id 8hex-0000-4000-8000-0000000000NN,
 *    o "link" é r4link-<id> e a senha vem de R4_SENHA (gerada pela prova, fora do Git). Serve só para abrir contas fictícias no projeto descartável.
 *  - Processador de prova: envia os bytes recebidos (até 8 MiB) ao Storage, como o real enviará à função, e devolve dois
 *    WebP sintéticos de tamanho realista. A decodificação real da imagem é a R1.
 *  - Medição: cada RPC e cada operação do Storage escreve uma linha JSON no log (só nome, ms e HTTP), lida pelo wrangler tail.
 */
import { montarWorker } from '../../apps/bff/src/worker-montar.ts';
import type { AuthPort, ProcessadorPort } from '../../apps/bff/src/portas.ts';
import { criarBancoRest } from '../../apps/bff/src/banco-rest.ts';
import { criarArmazenamentoSupabase } from '../../apps/bff/src/armazenamento-supabase.ts';

const EMAIL = /^r4-([0-9a-f]{8})(\d{2})@example\.invalid$/;
const ID = /^([0-9a-f]{8})-0000-4000-8000-0000000000(\d{2})$/;
const idDe = (email: string): string | null => { const m = EMAIL.exec(email); return m ? `${m[1]}-0000-4000-8000-0000000000${m[2]}` : null; };
const emailDe = (id: string): string | null => { const m = ID.exec(id); return m ? `r4-${m[1]}${m[2]}@example.invalid` : null; };

const authProva = (senhaProva: string): AuthPort => ({
  entrar: (email, senha) => {
    const id = idDe(email);
    return Promise.resolve(id && senhaProva.length >= 16 && senha === senhaProva ? { tipo: 'ok', userId: id, acesso: 'prova' } : { tipo: 'recusada', http: 400 });
  },
  sair: () => Promise.resolve(true),
  convidar: (email) => { const id = idDe(email); return Promise.resolve(id ? { userId: id } : null); },
  recuperar: () => Promise.resolve(true),
  verificarLink: (tokenHash) => {
    const id = tokenHash.startsWith('r4link-') ? tokenHash.slice(7) : '';
    return Promise.resolve(ID.test(id) ? { tipo: 'ok', userId: id } : { tipo: 'invalido' });
  },
  usuario: (id) => { const e = emailDe(id); return Promise.resolve(e ? { email: e } : null); },
  definirSenha: () => Promise.resolve(true),
  trocarEmail: () => Promise.resolve(false),
  apagarUsuario: () => Promise.resolve(true)
});

const log = (o: Record<string, unknown>): void => console.log(JSON.stringify({ r4: 1, ...o }));
const aleatorio = (n: number): Uint8Array<ArrayBuffer> => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, Math.min(n, i + 65536)));
  return b;
};
const webp = (n: number): Uint8Array<ArrayBuffer> => {
  const b = aleatorio(n);
  b.set([0x52, 0x49, 0x46, 0x46], 0); b.set([0x57, 0x45, 0x42, 0x50], 8);
  return b;
};
const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Só existe no runtime dos Workers: fluxo com tamanho fixo (manda Content-Length e erra se vier diferente). */
declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(tamanho: number);
}

function processadorProva(url: string, chave: string): ProcessadorPort {
  return {
    async processar(corpo, tamanho, fotoId) {
      // Plano B de D1: o corpo segue em fluxo, com tamanho fixo (FixedLengthStream), sem ser lido em JS.
      const inicio = Date.now();
      try {
        const fixo = new FixedLengthStream(tamanho);
        corpo.pipeTo(fixo.writable).catch(() => undefined);
        const r = await fetch(`${url}/storage/v1/object/fotos/r4-entrada/${fotoId}.bin`, {
          method: 'POST', headers: { apikey: chave, authorization: `Bearer ${chave}`, 'content-type': 'application/octet-stream', 'x-upsert': 'true' },
          body: fixo.readable, signal: AbortSignal.timeout(20000)
        });
        await r.body?.cancel().catch(() => undefined);
        log({ proc: 'envio', ms: Date.now() - inicio, http: r.status, bytes: tamanho });
        if (r.status !== 200) return { tipo: 'indisponivel' };
      } catch {
        log({ proc: 'envio', ms: Date.now() - inicio, http: null });
        return { tipo: 'indisponivel' };
      }
      return { tipo: 'ok', largura: 1600, altura: 1200, dhash: hex(aleatorio(32)), shaPixels: hex(aleatorio(32)), w1600: webp(180_000), w480: webp(40_000) };
    }
  };
}

const worker = montarWorker((env) => {
  const url = typeof env.SUPABASE_URL === 'string' ? env.SUPABASE_URL : '';
  const chave = typeof env.SUPABASE_SECRET_KEY === 'string' ? env.SUPABASE_SECRET_KEY : '';
  if (!url || !chave) return {};
  return {
    auth: authProva(typeof env.R4_SENHA === 'string' ? env.R4_SENHA : ''),
    banco: criarBancoRest({ url, chaveSecreta: chave, medir: (fn, ms, http) => log({ rpc: fn, ms, http }) }),
    armazenamento: criarArmazenamentoSupabase({ url, chaveSecreta: chave, medir: (op, ms, http) => log({ storage: op, ms, http }) }),
    processador: processadorProva(url, chave),
    tempoMinimoMs: 0,
    buscaPorMinuto: 1000, // a prova faz dezenas de buscas seguidas do mesmo IP
    log: (e) => log({ req: e })
  };
});

/**
 * Plano B medido na prova: repasse do corpo SEM ler em JS (request.body direto para o destino). Só na prova, com a chave
 * de prova no cabeçalho; destino = Storage (no plano B real seria a função de processamento). Tamanho conferido pelo Content-Length.
 */
async function repasse(req: Request, env: Record<string, unknown>): Promise<Response> {
  if (typeof env.TICK_HMAC !== 'string' || req.headers.get('x-r4-chave') !== env.TICK_HMAC) return new Response(null, { status: 404 });
  const n = Number(req.headers.get('content-length') ?? 'x');
  if (!Number.isInteger(n) || n < 1 || n > 8 * 1024 * 1024 || !req.body) return new Response(null, { status: 413 });
  const inicio = Date.now();
  const r = await fetch(`${String(env.SUPABASE_URL)}/storage/v1/object/fotos/r4-entrada/repasse-${crypto.randomUUID()}.bin`, {
    method: 'POST', body: req.body,
    headers: { apikey: String(env.SUPABASE_SECRET_KEY), authorization: `Bearer ${String(env.SUPABASE_SECRET_KEY)}`, 'content-type': 'application/octet-stream', 'content-length': String(n) }
  });
  await r.body?.cancel().catch(() => undefined);
  log({ proc: 'repasse', ms: Date.now() - inicio, http: r.status });
  return new Response(null, { status: r.status === 200 ? 204 : 502 });
}

export default {
  fetch(req: Request, env: Record<string, unknown>): Response | Promise<Response> {
    if (req.method === 'POST' && new URL(req.url).pathname === '/api/r4/repasse') return repasse(req, env);
    return worker.fetch(req, env);
  }
};
