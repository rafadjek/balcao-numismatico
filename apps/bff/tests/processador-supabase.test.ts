import { ASSINATURA_HEX } from '@balcao/foto/assinatura';
import { CABECALHOS, conferirEnvelope } from '@balcao/foto/envelope';
import { describe, expect, it } from 'vitest';
import { criarProcessadorSupabase } from '../src/processador-supabase.ts';
import { opcoesReais } from '../src/worker-montar.ts';

const URL_SB = 'https://abcdefghijklmnopqrst.supabase.co';
const CHAVE = 'sb_secret_de_teste_nao_real';
const HMAC = '0123456789abcdef'.repeat(4);
const ID = '0b6f7e2c-8a1d-4f5e-9c3b-2d1e0f9a8b7c';
const T = 1_780_000_000_000;
type Chamada = { url: string; init: RequestInit };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const corpo = () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])).body as ReadableStream<Uint8Array<ArrayBuffer>>;
const OK = { v: 2, largura: 1600, altura: 1067, assinatura: 'a'.repeat(ASSINATURA_HEX), sha_pixels: 'b'.repeat(64), bytes_1600: 150_000, bytes_480: 30_000 };

function montar(resposta: (c: Chamada) => Response | Promise<Response>) {
  const chamadas: Chamada[] = [];
  const f = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const c = { url: String(url), init };
    chamadas.push(c);
    return resposta(c);
  }) as typeof fetch;
  const p = criarProcessadorSupabase({ url: `${URL_SB}/`, chaveSecreta: CHAVE, chaveHmac: HMAC, fetch: f, agora: () => T });
  return { p, chamadas };
}
const tokens = (c: Chamada) => (c.url.includes('/upload/sign/') ? json({ url: `/object/upload/sign/fotos/x?token=tok-${c.url.includes('1600') ? 'g' : 'p'}` }) : null);

describe('processador real (Edge Function processar-foto)', () => {
  it('cria os 2 tokens, assina o envelope e repassa o corpo em fluxo; 200 vira ok com a soma dos bytes', async () => {
    const { p, chamadas } = montar((c) => tokens(c) ?? json(OK));
    expect(await p.processar(corpo(), 6, ID, 'image/jpeg')).toEqual({ tipo: 'ok', largura: 1600, altura: 1067, assinatura: OK.assinatura, shaPixels: OK.sha_pixels, bytes: 180_000 });
    const sign = chamadas.filter((c) => c.url.includes('/upload/sign/')).map((c) => c.url).sort();
    expect(sign).toEqual([`${URL_SB}/storage/v1/object/upload/sign/fotos/${ID}/1600.webp`, `${URL_SB}/storage/v1/object/upload/sign/fotos/${ID}/480.webp`]);
    expect(new Headers(chamadas[0]?.init.headers).get('apikey')).toBe(CHAVE);
    const fn = chamadas.find((c) => c.url === `${URL_SB}/functions/v1/processar-foto`) as Chamada;
    expect(fn.init.body).toBeInstanceOf(ReadableStream); // nunca lido no BFF
    const env = await conferirEnvelope(HMAC, new Headers(fn.init.headers), T);
    expect(env).toMatchObject({ fotoId: ID, tamanho: 6, tipo: 'image/jpeg', destino1600: 'tok-g', destino480: 'tok-p' });
    // a chave do Storage nunca vai para a função
    expect(JSON.stringify(fn.init.headers)).not.toContain(CHAVE);
  });

  it('422 = inválida; 401, 503, resposta fora do formato ou rede caída = indisponível', async () => {
    expect(await montar((c) => tokens(c) ?? json({ recusa: 'pixels' }, 422)).p.processar(corpo(), 6, ID)).toEqual({ tipo: 'invalida' });
    for (const r of [() => json(null, 401), () => json({ gravados: ['1600'] }, 503), () => json({ ...OK, assinatura: 'xyz' }), () => json({ ...OK, assinatura: 'a'.repeat(64) }), () => json({ ...OK, assinatura: 'A'.repeat(ASSINATURA_HEX) }), () => json({ ...OK, largura: 4000 }),
      () => json({ ...OK, v: 1 }), () => { throw new Error('rede'); }]) {
      expect(await montar((c) => tokens(c) ?? r()).p.processar(corpo(), 6, ID)).toEqual({ tipo: 'indisponivel' });
    }
  });

  it('sem token do Storage, a função nem é chamada', async () => {
    const { p, chamadas } = montar((c) => (c.url.includes('480') ? json({ erro: 'x' }, 500) : tokens(c) ?? json(OK)));
    expect(await p.processar(corpo(), 6, ID)).toEqual({ tipo: 'indisponivel' });
    expect(chamadas.some((c) => c.url.includes('/functions/'))).toBe(false);
  });

  it('chave do envelope inválida ou foto_id fora do formato: indisponível sem chamar a função', async () => {
    const chamadas: string[] = [];
    const f = (async (u: string | URL | Request) => { chamadas.push(String(u)); return tokens({ url: String(u), init: {} }) ?? json(OK); }) as typeof fetch;
    expect(await criarProcessadorSupabase({ url: URL_SB, chaveSecreta: CHAVE, chaveHmac: 'curta', fetch: f }).processar(corpo(), 6, ID)).toEqual({ tipo: 'indisponivel' });
    expect(await criarProcessadorSupabase({ url: URL_SB, chaveSecreta: CHAVE, chaveHmac: HMAC, fetch: f }).processar(corpo(), 6, 'x')).toEqual({ tipo: 'indisponivel' });
    expect(chamadas.some((u) => u.includes('/functions/'))).toBe(false);
  });

  it('o Worker só liga o processador com PROCESSADOR_HMAC hexadecimal de 32 bytes ou mais', () => {
    const base = { SUPABASE_URL: URL_SB, SUPABASE_SECRET_KEY: CHAVE };
    expect(opcoesReais({ ...base, PROCESSADOR_HMAC: HMAC }).processador).toBeDefined();
    expect(opcoesReais(base).processador).toBeUndefined();
    expect(opcoesReais({ ...base, PROCESSADOR_HMAC: 'g'.repeat(64) }).processador).toBeUndefined();
    expect(opcoesReais({ ...base, PROCESSADOR_HMAC: 'ab'.repeat(32) }).processador).toBeUndefined(); // trivial
    expect(opcoesReais({ ...base, PROCESSADOR_HMAC: HMAC, PROCESSADOR_URL: 'http://inseguro.test' }).processador).toBeUndefined();
    expect(opcoesReais({ PROCESSADOR_HMAC: HMAC }).processador).toBeUndefined();
    expect(CABECALHOS.assinatura).toBe('x-foto-assinatura');
  });
});
