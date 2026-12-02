/**
 * Base comum dos simuladores de L1g (auth, storage, processador, relógio). Escuta SÓ em 127.0.0.1,
 * só com dados fictícios, sem rede externa, banco nem variável de segredo. Cada simulador sobe,
 * responde e para sem sobrar processo (`encerrar` fecha as conexões abertas).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';

export const HOST = '127.0.0.1';
export const LIMITE_CORPO = 1024 * 1024;

export interface Simulador {
  server: Server;
  porta: number;
  url: string;
  encerrar: () => Promise<void>;
}

export interface Pedido {
  req: IncomingMessage;
  res: ServerResponse;
  metodo: string;
  caminho: string;
  consulta: URLSearchParams;
  corpo: Buffer;
}

export function responder(res: ServerResponse, status: number, corpo?: unknown, extra: Record<string, string> = {}): void {
  const cab = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra };
  if (corpo === undefined || status === 204) {
    res.writeHead(status, cab).end();
    return;
  }
  const texto = JSON.stringify(corpo);
  res.writeHead(status, { ...cab, 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(texto)) }).end(texto);
}

export function lerJson(p: Pedido): Record<string, unknown> | null {
  try {
    const j: unknown = JSON.parse(p.corpo.toString('utf8'));
    return j !== null && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function subir(tratar: (p: Pedido) => void | Promise<void>, porta = 0): Promise<Simulador> {
  const server = createServer((req, res) => {
    const partes: Buffer[] = [];
    let total = 0;
    let estourou = false;
    req.on('data', (b: Buffer) => {
      total += b.length;
      if (total > LIMITE_CORPO) estourou = true;
      else partes.push(b);
    });
    req.on('error', () => res.destroy());
    req.on('end', () => {
      if (estourou) return responder(res, 413, { erro: 'corpo grande' });
      const u = new URL(req.url ?? '/', `http://${HOST}`);
      Promise.resolve(tratar({ req, res, metodo: (req.method ?? 'GET').toUpperCase(), caminho: u.pathname, consulta: u.searchParams, corpo: Buffer.concat(partes) })).catch(() => {
        if (!res.headersSent) responder(res, 500, { erro: 'erro no simulador' });
      });
    });
  });
  await new Promise<void>((ok, falha) => {
    server.once('error', falha);
    server.listen(porta, HOST, () => ok());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('sem endereço');
  return {
    server,
    porta: addr.port,
    url: `http://${HOST}:${addr.port}`,
    encerrar: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      })
  };
}

function arg(nome: string): string | undefined {
  const i = process.argv.indexOf(nome);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Roda como programa: `node servidor.ts [--porta N] [--encerrar-ao-fechar-stdin] [--vida-max-s N]`. */
export async function executarComoPrograma(nome: string, moduloUrl: string, iniciar: (porta: number) => Promise<Simulador>): Promise<void> {
  if (!process.argv[1] || moduloUrl !== pathToFileURL(process.argv[1]).href) return;
  const porta = Number(arg('--porta') ?? '0');
  if (!Number.isInteger(porta) || porta < 0 || porta > 65535) {
    console.error('Porta inválida.');
    process.exit(2);
  }
  const sim = await iniciar(porta);
  console.log(JSON.stringify({ simulador: nome, escutando: sim.url, pid: process.pid }));
  let saindo = false;
  const sair = async () => {
    if (saindo) return;
    saindo = true;
    await sim.encerrar();
    process.exit(0);
  };
  process.on('SIGINT', sair);
  process.on('SIGTERM', sair);
  if (process.argv.includes('--encerrar-ao-fechar-stdin')) {
    process.stdin.on('end', sair);
    process.stdin.on('close', sair);
    process.stdin.resume();
  }
  const vida = Number(arg('--vida-max-s') ?? '600');
  if (vida > 0) setTimeout(sair, vida * 1000).unref();
}
