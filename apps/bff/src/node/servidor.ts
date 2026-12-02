/** Adaptador do Node (testes e simulação local). O único lugar do BFF que importa módulos do Node. */
import type { Server } from 'node:http';
import { getConnInfo } from '@hono/node-server/conninfo';
import { serve } from '@hono/node-server';
import { criarApp, type OpcoesApp } from '../app.ts';
import type { Env } from '../config.ts';

export interface Servidor {
  server: Server;
  porta: number;
  url: string;
  encerrar: () => Promise<void>;
}

/** IP confiável no Node = endereço do socket. Cabeçalhos do cliente são ignorados. */
export const ipDoSocket: OpcoesApp['ipConfiavel'] = (c) => {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    return null;
  }
};

export async function iniciarBff(env: Env, extra: Partial<OpcoesApp> = {}, porta = 0): Promise<Servidor> {
  const app = criarApp({ ipConfiavel: ipDoSocket, ...extra, lerEnv: () => env });
  const server = await new Promise<Server>((ok, falha) => {
    const s = serve({ fetch: app.fetch, port: porta, hostname: '127.0.0.1' }, () => ok(s as Server));
    s.on('error', falha);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('sem endereço');
  return {
    server,
    porta: addr.port,
    url: `http://127.0.0.1:${addr.port}`,
    encerrar: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      })
  };
}
