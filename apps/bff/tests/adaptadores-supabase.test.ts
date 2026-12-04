import { describe, expect, it, vi } from 'vitest';
import { criarBancoRest } from '../src/banco-rest.ts';
import { criarArmazenamentoSupabase } from '../src/armazenamento-supabase.ts';
import worker from '../src/worker.ts';
import { montarWorker, opcoesReais } from '../src/worker-montar.ts';
import { envValido } from './suporte.ts';

const URL_SB = 'https://abcdefghijklmnopqrst.supabase.co';
const CHAVE = 'sb_secret_de_teste_nao_real';
type Chamada = { url: string; init: RequestInit };
function falso(resp: (c: Chamada) => Response | Promise<Response>): { f: typeof fetch; chamadas: Chamada[] } {
  const chamadas: Chamada[] = [];
  const f = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const c = { url: String(url), init };
    chamadas.push(c);
    return resp(c);
  }) as typeof fetch;
  return { f, chamadas };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

describe('banco real pela Data API (PostgREST)', () => {
  it('chama api.<fn> com a chave secreta, o schema api e os três argumentos; devolve o envelope', async () => {
    const { f, chamadas } = falso(() => json({ status: 201, corpo: { id: 'x' } }));
    const b = criarBancoRest({ url: `${URL_SB}/`, chaveSecreta: CHAVE, fetch: f });
    expect(await b.chamar('anuncio_criar', 'h'.repeat(64), { req_id: 'r' }, { titulo: 't' })).toEqual({ status: 201, corpo: { id: 'x' } });
    const c = chamadas[0] as Chamada;
    expect(c.url).toBe(`${URL_SB}/rest/v1/rpc/anuncio_criar`);
    const h = new Headers(c.init.headers);
    expect(h.get('apikey')).toBe(CHAVE);
    expect(h.get('content-profile')).toBe('api');
    expect(h.get('authorization')).toBeNull(); // chave secreta nova não é JWT
    expect(JSON.parse(String(c.init.body))).toEqual({ p_sessao_hash: 'h'.repeat(64), p_ctx: { req_id: 'r' }, p_dados: { titulo: 't' } });
  });

  it('RPC interna vai com dois argumentos (sem sessão)', async () => {
    const { f, chamadas } = falso(() => json({ status: 200, corpo: {} }));
    await criarBancoRest({ url: URL_SB, chaveSecreta: CHAVE, fetch: f }).chamar('tick_interno', 'ignorado', { req_id: 'r' }, { lote: 1 });
    expect(JSON.parse(String((chamadas[0] as Chamada).init.body))).toEqual({ p_ctx: { req_id: 'r' }, p_dados: { lote: 1 } });
  });

  it('HTTP diferente de 200, envelope malformado ou rede fora: lança (a rota vira 503) e mede sem dados', async () => {
    const medidas: unknown[] = [];
    const medir = (fn: string, ms: number, http: number | null) => medidas.push([fn, typeof ms, http]);
    for (const r of [json({ message: 'x' }, 401), json({ status: 200 }), json({ status: '200', corpo: {} }), json(null)]) {
      const { f } = falso(() => r);
      await expect(criarBancoRest({ url: URL_SB, chaveSecreta: CHAVE, fetch: f, medir }).chamar('conta_ler', null, {}, {})).rejects.toThrow();
    }
    const rede = (() => Promise.reject(new TypeError('rede'))) as unknown as typeof fetch;
    await expect(criarBancoRest({ url: URL_SB, chaveSecreta: CHAVE, fetch: rede, medir }).chamar('conta_ler', null, {}, {})).rejects.toThrow();
    expect(medidas).toEqual([['conta_ler', 'number', 401], ['conta_ler', 'number', 200], ['conta_ler', 'number', 200], ['conta_ler', 'number', 200], ['conta_ler', 'number', null]]);
  });
});

describe('Storage real do Supabase (bucket privado fotos)', () => {
  const ID = '0b6f6b9e-3a51-4d8e-9a43-6a3f7d8e1c22';
  it('gravar: POST sem sobrescrever, chave nos dois cabeçalhos; só 200 vale', async () => {
    const { f, chamadas } = falso(() => json({ Key: 'fotos/x' }));
    const s = criarArmazenamentoSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: f });
    expect(await s.gravar(`${ID}/1600.webp`, new Uint8Array([1, 2]))).toBe(true);
    const c = chamadas[0] as Chamada;
    expect(c.url).toBe(`${URL_SB}/storage/v1/object/fotos/${ID}/1600.webp`);
    expect(c.init.method).toBe('POST');
    const h = new Headers(c.init.headers);
    expect([h.get('x-upsert'), h.get('apikey'), h.get('authorization')]).toEqual(['false', CHAVE, `Bearer ${CHAVE}`]);
    const { f: f409 } = falso(() => json({ error: 'Duplicate' }, 409));
    expect(await criarArmazenamentoSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: f409 }).gravar(`${ID}/1600.webp`, new Uint8Array([1]))).toBe(false);
  });

  it('ler: bytes; ausente (404 ou 400 not_found) = null; outro erro ou rede = erro', async () => {
    const ler = async (r: () => Response | Promise<Response>) => criarArmazenamentoSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: falso(r).f }).ler(`${ID}/480.webp`);
    expect(await ler(() => new Response(new Uint8Array([7, 8]), { status: 200 }))).toEqual(new Uint8Array([7, 8]));
    expect(await ler(() => json({ statusCode: '404', error: 'not_found' }, 400))).toBeNull();
    expect(await ler(() => new Response(null, { status: 404 }))).toBeNull();
    expect(await ler(() => json({ statusCode: '400', error: 'InvalidJWT' }, 400))).toBe('erro');
    expect(await ler(() => json({}, 500))).toBe('erro');
    expect(await ler(() => Promise.reject(new TypeError('rede')))).toBe('erro');
  });

  it('chave fora do formato {uuid}/{480|1600}.webp nunca sai para a rede', async () => {
    const { f, chamadas } = falso(() => json({}));
    const s = criarArmazenamentoSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: f });
    expect(await s.gravar('../outro-bucket/x.webp', new Uint8Array([1]))).toBe(false);
    expect(await s.ler(`${ID}/1600.webp?download`)).toBeNull();
    expect(await s.apagar('r4-entrada/x.bin')).toBe(false);
    expect(chamadas).toHaveLength(0);
  });

  it('apagar: DELETE em lote; 200 (apagado ou já ausente) = não existe mais', async () => {
    const { f, chamadas } = falso(() => json([]));
    expect(await criarArmazenamentoSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: f }).apagar(`${ID}/480.webp`)).toBe(true);
    expect((chamadas[0] as Chamada).url).toBe(`${URL_SB}/storage/v1/object/fotos`);
    expect(JSON.parse(String((chamadas[0] as Chamada).init.body))).toEqual({ prefixes: [`${ID}/480.webp`] });
    const { f: f500 } = falso(() => json({}, 500));
    expect(await criarArmazenamentoSupabase({ url: URL_SB, chaveSecreta: CHAVE, fetch: f500 }).apagar(`${ID}/480.webp`)).toBe(false);
  });
});

describe('Worker do Pages: falha fechada sem Supabase configurado', () => {
  it('sem SUPABASE_URL/SUPABASE_SECRET_KEY (ou URL fora do formato) o banco recusa tudo e não há Storage', async () => {
    for (const extra of [{}, { SUPABASE_URL: 'https://exemplo.com', SUPABASE_SECRET_KEY: CHAVE }, { SUPABASE_URL: URL_SB }]) {
      const o = opcoesReais(envValido(extra));
      await expect(o.banco?.chamar('anuncios_publicos', null, {}, {})).rejects.toThrow();
      expect(o.armazenamento).toBeUndefined();
    }
    expect(opcoesReais(envValido({ SUPABASE_URL: URL_SB, SUPABASE_SECRET_KEY: CHAVE })).armazenamento).toBeDefined();
  });

  it('rotas públicas, o HTML do anúncio e a saúde respondem 503, sem detalhes, mesmo em produção', async () => {
    const env = envValido({ AMBIENTE: 'producao', SITE_ORIGIN: 'https://balcao.exemplo.test' });
    for (const caminho of ['/api/saude', '/api/anuncios', '/api/anuncios/NUM-1234', '/anuncio/NUM-1234', '/midia/x/1600']) {
      const r = await worker.fetch(new Request(`https://balcao.exemplo.test${caminho}`), env);
      expect(r.status, caminho).toBe(503);
      expect(await r.text()).not.toMatch(/supabase|banco não configurado/i);
    }
  });
});

describe('Worker do Pages: modelo do HTML (index.html pelo ASSETS)', () => {
  it('falha passageira do ASSETS não fica guardada; o resultado bom fica', async () => {
    let n = 0;
    const ASSETS = { fetch: async () => (++n === 1 ? new Response(null, { status: 503 }) : new Response('<!doctype html><html><head><script src="/assets/a.js"></script></head><body></body></html>')) };
    const banco = { chamar: async () => ({ status: 404, corpo: { codigo: 'NAO_ENCONTRADO' } }) };
    const w = montarWorker(() => ({ banco }));
    const env = envValido({ SUPABASE_URL: URL_SB, SUPABASE_SECRET_KEY: CHAVE, ASSETS });
    const pedir = async () => (await w.fetch(new Request('https://balcao.exemplo.test/anuncio/NUM-1234'), env)).text();
    expect(await pedir()).not.toContain('/assets/a.js');
    expect(await pedir()).toContain('/assets/a.js');
    expect(await pedir()).toContain('/assets/a.js');
    expect(n).toBe(2);
  });
});

describe('limitador nativo da foto no Worker (prova R4)', () => {
  it('fora do runtime dos Workers não existe: o app usa o limitador em JS', () => {
    expect(opcoesReais(envValido({ SUPABASE_URL: URL_SB, SUPABASE_SECRET_KEY: CHAVE })).limitarFluxo).toBeUndefined();
  });
  it('com FixedLengthStream no runtime, o corpo passa por ele (pipeThrough nativo) com o tamanho declarado', async () => {
    const tamanhos: number[] = [];
    class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
      constructor(n: number) { super(); tamanhos.push(n); }
    }
    const g = globalThis as Record<string, unknown>;
    g.FixedLengthStream = FixedLengthStream;
    try {
      vi.resetModules();
      const m = await import('../src/worker-montar.ts');
      const lim = m.opcoesReais(envValido({ SUPABASE_URL: URL_SB, SUPABASE_SECRET_KEY: CHAVE })).limitarFluxo;
      expect(lim).toBe(m.limitarFluxoNativo);
      const origem = new Response(new Uint8Array(1000)).body as ReadableStream<Uint8Array<ArrayBuffer>>;
      const f = (lim as NonNullable<typeof lim>)(origem, 1000);
      expect(tamanhos).toEqual([1000]);
      expect((await new Response(f.fluxo).arrayBuffer()).byteLength).toBe(1000);
      expect(f.tamanho).toBe(1000);
      expect(f.falha()).toBeNull();
    } finally {
      delete g.FixedLengthStream;
      vi.resetModules();
    }
  });
});
