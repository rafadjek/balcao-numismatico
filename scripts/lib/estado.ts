import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Caminhos } from './caminhos.ts';

export const HOST_LOCAL = '127.0.0.1';
export const USUARIO_ADMIN = 'balcao_admin';

export interface EstadoServidor {
  versao: 1;
  pid: number;
  porta: number;
  host: string;
  /** Caminho do postgres.exe que o PID registrado deve estar executando. */
  exe: string;
  dados: string;
  /** Momento de criação do processo (ISO), para não confundir com um PID reaproveitado. */
  criadoEm: string;
  iniciadoEm: string;
  usuario: string;
}

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validar(v: unknown): EstadoServidor {
  if (!ehObjeto(v)) throw new Error('estado.json inválido.');
  const { versao, pid, porta, host, exe, dados, criadoEm, iniciadoEm, usuario } = v;
  if (
    versao !== 1 ||
    !Number.isInteger(pid) || (pid as number) <= 0 ||
    !Number.isInteger(porta) || (porta as number) < 1024 || (porta as number) > 65535 ||
    host !== HOST_LOCAL ||
    typeof exe !== 'string' || typeof dados !== 'string' ||
    typeof criadoEm !== 'string' || typeof iniciadoEm !== 'string' ||
    typeof usuario !== 'string'
  ) {
    throw new Error('estado.json inválido (campos fora do esperado).');
  }
  return { versao: 1, pid: pid as number, porta: porta as number, host, exe, dados, criadoEm, iniciadoEm, usuario };
}

export function lerEstado(c: Caminhos): EstadoServidor | null {
  let texto: string;
  try {
    texto = fs.readFileSync(c.estado, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return validar(JSON.parse(texto));
}

export function gravarEstado(c: Caminhos, e: EstadoServidor): void {
  const tmp = `${c.estado}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, '', 'utf8');
  restringirAoUsuario(tmp);
  fs.writeFileSync(tmp, JSON.stringify(e, null, 2), 'utf8');
  fs.renameSync(tmp, c.estado);
}

export function removerEstado(c: Caminhos): void {
  fs.rmSync(c.estado, { force: true });
}

export function lerSenha(c: Caminhos): string {
  let s: string;
  try {
    s = fs.readFileSync(c.senha, 'utf8').trim();
  } catch {
    throw new Error('senha do banco local ausente; rode pg:iniciar.');
  }
  if (s.length < 16) throw new Error('senha do banco local inválida.');
  return s;
}

/** Restringe o arquivo ao usuário atual (remove permissões herdadas). */
export function restringirAoUsuario(arquivo: string): void {
  const usuario = os.userInfo().username;
  execFileSync('icacls.exe', [arquivo, '/inheritance:r', '/grant:r', `${usuario}:F`], { stdio: 'ignore', windowsHide: true });
}

/** Cria a senha aleatória da instalação, se ainda não existir. Nunca a imprime. */
export function garantirSenha(c: Caminhos): string {
  fs.mkdirSync(path.dirname(c.senha), { recursive: true });
  if (fs.existsSync(c.senha)) return lerSenha(c);
  const senha = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(c.senha, '', { flag: 'wx' });
  restringirAoUsuario(c.senha);
  fs.writeFileSync(c.senha, senha, 'utf8');
  return senha;
}
