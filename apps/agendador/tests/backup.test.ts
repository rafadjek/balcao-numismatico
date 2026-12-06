/** Disparo do backup pelo agendador (L7, plano 12): regra só pelo relógio (o Worker não guarda estado). */
import { describe, expect, it } from 'vitest';
import agendador from '../src/index.ts';
import { decidirDisparo, dispararBackup } from '../src/backup.ts';

const br = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00-03:00`);

describe('decidirDisparo', () => {
  it('03:00 de Brasília: os três modos; nenhum outro minuto dispara o completo', () => {
    expect(decidirDisparo(br('03:00'), 0)).toBe('diario,completo,limpeza');
    expect(decidirDisparo(br('03:01'), 0)).toBeNull();
    expect(decidirDisparo(br('06:00'), 0)).toBeNull();
  });
  it('exclusão esperando o diário: só o diário, 6 vezes por dia (01, 05, 09, 13, 17 e 21 h, minuto 7)', () => {
    const disparos: string[] = [];
    for (let m = 0; m < 24 * 60; m++) {
      const t = new Date(br('00:00').getTime() + m * 60_000);
      const d = decidirDisparo(t, 2);
      if (d === 'diario') disparos.push(t.toISOString());
    }
    expect(disparos).toHaveLength(6);
    expect(decidirDisparo(br('05:07'), 0)).toBeNull();
  });
});

describe('dispararBackup', () => {
  it('sem token ou repositório: não chama nada', async () => {
    let chamou = false;
    const r = await dispararBackup({}, 'diario', { fetchImpl: async () => { chamou = true; return new Response(null, { status: 204 }); } });
    expect(r).toEqual({ ok: false, status: null });
    expect(chamou).toBe(false);
  });
  it('redirecionamento (3xx) conta como falha e não é seguido', async () => {
    const env = { GITHUB_DISPATCH_TOKEN: 'github_pat_ficticio_0123456789', GITHUB_REPO: 'dono/repo' };
    const r = await dispararBackup(env, 'diario', { fetchImpl: async () => new Response(null, { status: 301, headers: { location: 'https://outro.test/' } }) });
    expect(r).toEqual({ ok: false, status: 301 });
  });

  it('workflow_dispatch do backup.yml no ramo producao, com os modos como entrada', async () => {
    let req: { url: string; init: RequestInit } | undefined;
    const r = await dispararBackup({ GITHUB_DISPATCH_TOKEN: 'github_pat_ficticio_0123456789', GITHUB_REPO: 'dono/repositorio' }, 'diario', {
      fetchImpl: async (url, init) => { req = { url: String(url), init: init as RequestInit }; return new Response(null, { status: 204 }); }
    });
    expect(r.ok).toBe(true);
    expect(req?.url).toBe('https://api.github.com/repos/dono/repositorio/actions/workflows/backup.yml/dispatches');
    expect(JSON.parse(String(req?.init.body))).toEqual({ ref: 'producao', inputs: { modos: 'diario' } });
    expect(new Headers(req?.init.headers).get('authorization')).toBe('Bearer github_pat_ficticio_0123456789');
  });
  it('scheduled: tick primeiro; às 03:00 dispara o backup (sem token, nada sai)', async () => {
    const chamadas: string[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => { chamadas.push(String(url)); return new Response(JSON.stringify({ contagens: { aguardando_diario: 0 } }), { status: 200 }); }) as typeof fetch;
    try {
      const env = { BFF_URL: 'https://balcao.exemplo.test', TICK_HMAC: 'chave-de-teste-tick-0123456789abcdef0123456789', GITHUB_DISPATCH_TOKEN: 'github_pat_ficticio_0123456789', GITHUB_REPO: 'dono/repo' };
      await agendador.scheduled({ scheduledTime: br('03:00').getTime() }, env);
      expect(chamadas).toEqual(['https://balcao.exemplo.test/api/interno/tick', 'https://api.github.com/repos/dono/repo/actions/workflows/backup.yml/dispatches']);
      chamadas.length = 0;
      await agendador.scheduled({ scheduledTime: br('03:00').getTime() }, { BFF_URL: env.BFF_URL, TICK_HMAC: env.TICK_HMAC });
      expect(chamadas).toEqual(['https://balcao.exemplo.test/api/interno/tick']);
    } finally {
      globalThis.fetch = orig;
    }
  });
});
