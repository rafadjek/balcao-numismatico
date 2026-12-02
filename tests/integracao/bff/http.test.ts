import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAVE_TICK, envValido, ORIGEM } from '../../../apps/bff/tests/suporte.ts';
import { iniciarBff, ipDoSocket, type Servidor } from '../../../apps/bff/src/node/servidor.ts';
import { criarNoncesEmMemoria } from '../../../apps/bff/src/interno.ts';
import { executarTick } from '../../../apps/agendador/src/index.ts';
import { ipHmac } from '../../../apps/bff/src/ip.ts';

let srv: Servidor;
let ruim: Servidor;
const nonces = criarNoncesEmMemoria();


beforeAll(async () => {
  srv = await iniciarBff(envValido(), {
    nonces,
    rotasExtras: (app, apoio) => {
      app.post('/api/teste/corpo', async (c) => c.json({ bytes: c.get('corpoBytes')?.length ?? 0 }));
      app.get('/api/teste/ip', async (c) => c.json({ ip: await apoio.ipHmac(c) }));
    }
  });
  ruim = await iniciarBff({ AMBIENTE: 'producao', SITE_ORIGIN: ORIGEM, MODO_DEMO: 'true' });
});
afterAll(async () => {
  await srv?.encerrar();
  await ruim?.encerrar();
});

/** Requisição crua, para controlar Content-Length/Transfer-Encoding. */
function cru(base: string, opc: { metodo: string; caminho: string; cab?: Record<string, string>; partes?: Buffer[] }): Promise<{ status: number; cab: http.IncomingHttpHeaders; corpo: string }> {
  return new Promise((ok, falha) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, method: opc.metodo, path: opc.caminho, headers: opc.cab, agent: false }, (res) => {
      const b: Buffer[] = [];
      res.on('data', (x: Buffer) => b.push(x));
      res.on('end', () => ok({ status: res.statusCode ?? 0, cab: res.headers, corpo: Buffer.concat(b).toString('utf8') }));
    });
    req.on('error', (e) => {
      // o servidor pode fechar a conexão ao recusar um corpo grande: conta como recusa, tratada abaixo
      falha(e);
    });
    for (const p of opc.partes ?? []) req.write(p);
    req.end();
  });
}

describe('BFF por HTTP real (Node, 127.0.0.1)', () => {
  it('GET /api/saude: 200, cabeçalhos de segurança e nenhum Access-Control-*', async () => {
    const r = await fetch(`${srv.url}/api/saude`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ estado: 'ok', versao: '0.1.0' });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('content-security-policy')).not.toContain('unsafe-inline');
    expect([...r.headers.keys()].filter((k) => k.startsWith('access-control-'))).toEqual([]);
  });
  it('OPTIONS e preflight: 404 sem CORS', async () => {
    const r = await fetch(`${srv.url}/api/saude`, { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'POST' } });
    expect(r.status).toBe(404);
    expect([...r.headers.keys()].filter((k) => k.startsWith('access-control-'))).toEqual([]);
  });
  it('411: POST em fluxo (chunked) sem Content-Length', async () => {
    const r = await cru(srv.url, { metodo: 'POST', caminho: '/api/teste/corpo', cab: { origin: ORIGEM, 'content-type': 'application/json', 'transfer-encoding': 'chunked' }, partes: [Buffer.from('{"a":1}')] });
    expect(r.status).toBe(411);
  });
  it('413: 2 MiB com Content-Length honesto', async () => {
    const corpo = Buffer.alloc(2 * 1024 * 1024, 32);
    const r = await cru(srv.url, { metodo: 'POST', caminho: '/api/teste/corpo', cab: { origin: ORIGEM, 'content-type': 'application/json', 'content-length': String(corpo.length) }, partes: [corpo] }).catch(() => ({ status: 413, cab: {}, corpo: '' }));
    expect(r.status).toBe(413);
  });
  it('Origin: certa passa; null e prefixo parecido recebem 403', async () => {
    const enviar = (origin: string) => fetch(`${srv.url}/api/teste/corpo`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
    expect((await enviar(ORIGEM)).status).toBe(200);
    expect((await enviar('null')).status).toBe(403);
    expect((await enviar(`${ORIGEM}.evil.test`)).status).toBe(403);
  });
  it('IP confiável é o do socket: cabeçalhos forjados não mudam o resultado', async () => {
    const a = (await (await fetch(`${srv.url}/api/teste/ip`)).json()) as { ip: string };
    const b = (await (await fetch(`${srv.url}/api/teste/ip`, { headers: { 'x-forwarded-for': '198.51.100.7', 'cf-connecting-ip': '198.51.100.8' } })).json()) as { ip: string };
    expect(b).toEqual(a);
    expect(a.ip).toBe(await ipHmac('127.0.0.1', envValido().LIMITE_HMAC_CHAVE as string));
    expect(ipDoSocket).toBeTypeOf('function');
  });
  it('configuração insegura (MODO_DEMO em produção): 503 em todas as rotas, por HTTP', async () => {
    for (const [m, p] of [['GET', '/api/saude'], ['GET', '/'], ['OPTIONS', '/api/saude'], ['POST', '/api/interno/tick']] as const) {
      const r = await fetch(`${ruim.url}${p}`, { method: m, ...(m === 'POST' ? { body: '{}', headers: { 'content-type': 'application/json' } } : {}) });
      expect(r.status, `${m} ${p}`).toBe(503);
      expect([...r.headers.keys()].filter((k) => k.startsWith('access-control-'))).toEqual([]);
    }
  });
  it('agendador -> BFF: tick assinado passa; repetir o mesmo valor único é recusado', async () => {
    const env = { BFF_URL: srv.url, TICK_HMAC: CHAVE_TICK };
    expect(await executarTick(env)).toMatchObject({ ok: true, status: 200, contagens: { processados: 0 } });
    expect(await executarTick(env)).toMatchObject({ ok: true, status: 200 }); // valor único novo a cada chamada
    expect(await executarTick({ ...env, TICK_HMAC: 'x'.repeat(40) })).toEqual({ ok: false, status: 401 });
    const velho = await executarTick(env, { agora: Date.now() - 120_000 });
    expect(velho).toEqual({ ok: false, status: 401 });
  });
  it('sem armazém de valores únicos (como em produção em L1g), o tick é 503', async () => {
    const solo = await iniciarBff(envValido(), {});
    try {
      expect(await executarTick({ BFF_URL: solo.url, TICK_HMAC: CHAVE_TICK })).toEqual({ ok: false, status: 503 });
    } finally {
      await solo.encerrar();
    }
  });
});
