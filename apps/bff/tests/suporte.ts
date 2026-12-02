import { z } from 'zod';
import { EnvelopeErro } from '@balcao/shared/contratos';
import { criarApp, type OpcoesApp } from '../src/app.ts';
import { exigirCsrf } from '../src/sessao.ts';
import { corpoValidado } from '../src/validar.ts';

export const ORIGEM = 'https://balcao.exemplo.test';
export const CHAVE_TICK = 'chave-de-teste-tick-0123456789abcdef0123456789';
export const CHAVE_IP = 'chave-de-teste-ip-0123456789abcdef0123456789ab';
export const TOKEN_SESSAO = 'a'.repeat(64);

export const envValido = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  AMBIENTE: 'teste',
  SITE_ORIGIN: ORIGEM,
  LIMITE_HMAC_CHAVE: CHAVE_IP,
  TICK_HMAC: CHAVE_TICK,
  ...extra
});

export const TESTE_CORPO = z.strictObject({ nome: z.string().min(1).max(20), n: z.number().int().optional() });

/** App com rotas que só existem no teste: corpo, Origin, CSRF, CORS tentado, erro interno e IP. */
export function appDeTeste(extra: Partial<OpcoesApp> = {}) {
  return criarApp({
    ipConfiavel: () => '203.0.113.9',
    rotasExtras: (app, apoio) => {
      app.post('/api/teste/corpo', (c) => c.json({ nome: corpoValidado(c, TESTE_CORPO).nome }));
      app.put('/api/teste/corpo', (c) => c.json({ nome: corpoValidado(c, TESTE_CORPO).nome }));
      app.patch('/api/teste/corpo', (c) => c.json({ nome: corpoValidado(c, TESTE_CORPO).nome }));
      app.delete('/api/teste/corpo', (c) => c.json({ apagado: true }));
      app.get('/api/teste/leitura', (c) => c.json({ ok: true }));
      app.post(
        '/api/teste/csrf',
        exigirCsrf((c) => {
          const t = c.req.header('x-sessao-teste');
          return t ? { token: t } : null;
        }),
        (c) => c.json({ ok: true })
      );
      app.get('/api/teste/cors', (c) => {
        c.header('Access-Control-Allow-Origin', '*');
        c.header('access-control-allow-credentials', 'true');
        return c.json({ ok: true });
      });
      app.options('/api/teste/cors', (c) => {
        c.header('Access-Control-Allow-Origin', '*');
        c.header('Access-Control-Allow-Methods', 'POST');
        return c.body(null, 204);
      });
      app.get('/api/teste/erro', () => {
        throw new Error('segredo-interno-nao-vaza');
      });
      app.get('/api/teste/ip', async (c) => c.json({ ip: await apoio.ipHmac(c) }));
    },
    ...extra
  });
}

export interface Pedido {
  metodo?: string;
  origem?: string | null;
  tipo?: string | null;
  corpo?: string | Uint8Array | ReadableStream<Uint8Array>;
  /** undefined = calcula; null = não envia Content-Length; string = valor literal */
  cl?: string | null;
  cab?: Record<string, string>;
}

export function pedido(caminho: string, p: Pedido = {}): [string, RequestInit & { duplex?: 'half' }] {
  const metodo = p.metodo ?? 'POST';
  const h = new Headers(p.cab);
  if (p.origem !== null) h.set('origin', p.origem ?? ORIGEM);
  if (p.tipo !== null && p.corpo !== undefined) h.set('content-type', p.tipo ?? 'application/json');
  let tam: number | null = null;
  if (typeof p.corpo === 'string') tam = new TextEncoder().encode(p.corpo).byteLength;
  else if (p.corpo instanceof Uint8Array) tam = p.corpo.byteLength;
  if (p.cl === undefined) {
    if (tam !== null) h.set('content-length', String(tam));
    else if (p.corpo === undefined && ['POST', 'PUT', 'PATCH'].includes(metodo)) h.set('content-length', '0');
  } else if (p.cl !== null) h.set('content-length', p.cl);
  const init: RequestInit & { duplex?: 'half' } = { method: metodo, headers: h };
  if (p.corpo !== undefined) {
    init.body = p.corpo as RequestInit['body'];
    if (p.corpo instanceof ReadableStream) init.duplex = 'half';
  }
  return [caminho, init];
}

export function fluxo(total: number, bloco = 64 * 1024): ReadableStream<Uint8Array> {
  let falta = total;
  return new ReadableStream<Uint8Array>({
    pull(ctl) {
      if (falta <= 0) return ctl.close();
      const n = Math.min(bloco, falta);
      falta -= n;
      ctl.enqueue(new Uint8Array(n).fill(120));
    }
  });
}

/** Confere o envelope pelo próprio contrato. */
export async function envelope(r: Response) {
  const j: unknown = await r.json();
  return EnvelopeErro.parse(j);
}

export function semCors(r: Response): void {
  for (const k of r.headers.keys()) if (k.toLowerCase().startsWith('access-control-')) throw new Error(`cabeçalho CORS presente: ${k}`);
}
