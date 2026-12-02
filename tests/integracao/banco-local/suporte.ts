import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { caminhos } from '../../../scripts/lib/caminhos.ts';
import type { Caminhos } from '../../../scripts/lib/caminhos.ts';
import { gravarEstado } from '../../../scripts/lib/estado.ts';

export const SENHA_FALSA = 'SEGREDO_FALSO_para_teste_123456';

export interface Contadores {
  rede: number;
  dns: number;
  restaurar: () => void;
}

/** Conta chamadas a net.Socket#connect e dns.lookup feitas por qualquer biblioteca (inclusive o pg). */
export function contarRede(): Contadores {
  const conectar = net.Socket.prototype.connect;
  const lookup = dns.lookup;
  const c: Contadores = {
    rede: 0,
    dns: 0,
    restaurar: () => {
      net.Socket.prototype.connect = conectar;
      dns.lookup = lookup;
    },
  };
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    c.rede++;
    return (conectar as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof conectar;
  dns.lookup = function (...args: unknown[]) {
    c.dns++;
    return (lookup as (...a: unknown[]) => void).apply(dns, args);
  } as typeof lookup;
  return c;
}

export interface Espiao {
  porta: number;
  conexoes: () => number;
  fechar: () => Promise<void>;
}

/** Servidor TCP em 127.0.0.1 que só conta conexões recebidas (prova de que nada chegou até ele). */
export async function iniciarEspiao(): Promise<Espiao> {
  let n = 0;
  const sockets = new Set<net.Socket>();
  const s = net.createServer((sock) => {
    n++;
    sockets.add(sock);
    sock.on('error', () => {});
    sock.destroy();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  if (!addr || typeof addr === 'string') throw new Error('sem porta');
  return {
    porta: addr.port,
    conexoes: () => n,
    fechar: () => new Promise<void>((r) => { for (const k of sockets) k.destroy(); s.close(() => r()); }),
  };
}

/** Base temporária com um estado.json que registra o espião como "servidor local". */
export function baseFalsa(porta: number): Caminhos {
  const c = caminhos(path.join('D:/Temp', `balcao-pg-teste-${crypto.randomBytes(4).toString('hex')}`));
  fs.mkdirSync(c.base, { recursive: true });
  gravarEstado(c, {
    versao: 1, pid: process.pid, porta, host: '127.0.0.1',
    exe: 'D:/Temp/nao-existe/postgres.exe', dados: c.dados,
    criadoEm: new Date().toISOString(), iniciadoEm: new Date().toISOString(), usuario: 'balcao_admin',
  });
  fs.writeFileSync(c.senha, 'senha-falsa-somente-para-teste-0123456789');
  return c;
}

export function limparBase(c: Caminhos): void {
  fs.rmSync(c.base, { recursive: true, force: true });
}
