import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import agendador, { CAMINHO_TICK, executarTick } from '../src/index.ts';
import { assinarChamada } from '../src/assinatura.ts';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHAVE = 'chave-de-teste-tick-0123456789abcdef0123456789';
const T0 = Date.parse('2026-12-01T12:00:00.000Z');

describe('assinatura', () => {
  it('formato do contrato e determinismo com valor único fixo', async () => {
    const a = await assinarChamada({ chave: CHAVE, metodo: 'post', caminho: CAMINHO_TICK, corpo: '{"lote":5}', agora: T0, nonce: 'A'.repeat(22) });
    const b = await assinarChamada({ chave: CHAVE, metodo: 'POST', caminho: CAMINHO_TICK, corpo: '{"lote":5}', agora: T0, nonce: 'A'.repeat(22) });
    expect(a).toEqual(b);
    expect(a['x-balcao-versao']).toBe('1');
    expect(a['x-balcao-horario']).toBe('2026-12-01T12:00:00.000Z');
    expect(a['x-balcao-assinatura']).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it('valor único aleatório é diferente a cada chamada e muda a assinatura', async () => {
    const base = { chave: CHAVE, metodo: 'POST', caminho: CAMINHO_TICK, corpo: '{}', agora: T0 };
    const a = await assinarChamada(base);
    const b = await assinarChamada(base);
    expect(a['x-balcao-nonce']).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a['x-balcao-nonce']).not.toBe(b['x-balcao-nonce']);
    expect(a['x-balcao-assinatura']).not.toBe(b['x-balcao-assinatura']);
  });
  it('corpo ou caminho diferentes mudam a assinatura', async () => {
    const base = { chave: CHAVE, metodo: 'POST', caminho: CAMINHO_TICK, corpo: '{}', agora: T0, nonce: 'B'.repeat(22) };
    const r = await assinarChamada(base);
    expect((await assinarChamada({ ...base, corpo: '{"a":1}' }))['x-balcao-assinatura']).not.toBe(r['x-balcao-assinatura']);
    expect((await assinarChamada({ ...base, caminho: '/api/interno/x' }))['x-balcao-assinatura']).not.toBe(r['x-balcao-assinatura']);
  });
});

describe('executarTick', () => {
  it('chama POST /api/interno/tick assinado, sem Origin, sem cookie e sem redirecionar', async () => {
    let visto: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: URL, init: RequestInit) => {
      visto = { url: String(url), init };
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const r = await executarTick({ BFF_URL: 'https://bff.exemplo.test', TICK_HMAC: CHAVE }, { agora: T0, fetchImpl });
    expect(r).toEqual({ ok: true, status: 200 });
    expect(visto).not.toBeNull();
    const v = visto as unknown as { url: string; init: RequestInit };
    expect(v.url).toBe('https://bff.exemplo.test/api/interno/tick');
    const h = new Headers(v.init.headers);
    expect(h.get('origin')).toBeNull();
    expect(h.get('cookie')).toBeNull();
    expect(h.get('x-balcao-assinatura')).toBeTruthy();
    expect(v.init.redirect).toBe('manual');
    expect(JSON.stringify(v.init)).not.toContain(CHAVE);
  });
  it('configuração inválida não chama nada', async () => {
    let chamadas = 0;
    const fetchImpl = (async () => {
      chamadas++;
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    for (const env of [{}, { BFF_URL: 'http://bff.exemplo.test', TICK_HMAC: CHAVE }, { BFF_URL: 'https://x.test/caminho', TICK_HMAC: CHAVE }, { BFF_URL: 'https://x.test', TICK_HMAC: 'curta' }]) {
      expect((await executarTick(env, { fetchImpl })).ok).toBe(false);
    }
    expect(chamadas).toBe(0);
  });
  it('erro de rede e resposta 503 viram falha sem exceção', async () => {
    const cai = (async () => {
      throw new Error('rede');
    }) as unknown as typeof fetch;
    const r503 = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    const env = { BFF_URL: 'http://127.0.0.1:9', TICK_HMAC: CHAVE };
    expect(await executarTick(env, { fetchImpl: cai })).toEqual({ ok: false, status: null });
    expect(await executarTick(env, { fetchImpl: r503 })).toEqual({ ok: false, status: 503 });
    const r302 = (async () => new Response(null, { status: 302, headers: { location: 'https://outro.test/' } })) as unknown as typeof fetch;
    expect(await executarTick(env, { fetchImpl: r302 })).toEqual({ ok: false, status: 302 });
  });
});

describe('sem rota pública nem cron ativo', () => {
  it('fetch responde 404 para tudo', () => {
    expect(agendador.fetch().status).toBe(404);
  });
  it('wrangler.toml.exemplo: workers_dev=false, sem triggers/crons/rotas ativos', () => {
    const toml = readFileSync(path.join(RAIZ, 'wrangler.toml.exemplo'), 'utf8');
    const ativas = toml.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    expect(ativas).toContain('workers_dev = false');
    expect(ativas.join('\n')).not.toMatch(/crons|\[triggers\]|routes?\s*=|\[\[routes\]\]|pattern/);
    expect(toml).not.toMatch(/TICK_HMAC\s*=\s*"/);
  });
  it('não existe wrangler.toml real (o exemplo não é publicável por engano)', () => {
    expect(() => readFileSync(path.join(RAIZ, 'wrangler.toml'))).toThrow();
  });
  it('o script de build confere e gera o bundle sem node:', () => {
    const r = spawnSync(process.execPath, [path.join(RAIZ, 'scripts', 'verificar.ts')], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status, r.stdout + r.stderr).toBe(0);
  });
});
