import { execFileSync } from 'node:child_process';
import net from 'node:net';
import { mesmoCaminho } from './caminhos.ts';

export interface InfoProcesso {
  pid: number;
  exe: string | null;
  criadoEm: string | null;
}

function powershell(comando: string): string {
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', comando], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  }).trim();
}

function comoLista(texto: string): Record<string, unknown>[] {
  if (texto === '') return [];
  const j: unknown = JSON.parse(texto);
  return (Array.isArray(j) ? j : [j]) as Record<string, unknown>[];
}

const CAMPOS = "Select-Object ProcessId,ExecutablePath,@{n='Criado';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress";

function paraInfo(r: Record<string, unknown>): InfoProcesso {
  return {
    pid: Number(r.ProcessId),
    exe: typeof r.ExecutablePath === 'string' ? r.ExecutablePath : null,
    criadoEm: typeof r.Criado === 'string' ? r.Criado : null,
  };
}

/** Caminho e momento de criação do processo, ou null se não existir. */
export function infoProcesso(pid: number): InfoProcesso | null {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('PID inválido.');
  const r = comoLista(powershell(`Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | ${CAMPOS}`));
  return r[0] ? paraInfo(r[0]) : null;
}

/** PIDs de todos os postgres.exe em execução cujo caminho é exatamente o informado. */
export function processosDoExecutavel(exe: string): number[] {
  const todos = comoLista(powershell(`Get-CimInstance Win32_Process -Filter "Name='postgres.exe'" | ${CAMPOS}`)).map(paraInfo);
  return todos.filter((p) => p.exe !== null && mesmoCaminho(p.exe, exe)).map((p) => p.pid);
}

export function pidVivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Confere que o PID é o processo registrado: mesmo executável e mesmo momento de criação. */
export function ehProcessoRegistrado(info: InfoProcesso | null, exe: string, criadoEm: string): boolean {
  return (
    info !== null &&
    info.exe !== null &&
    mesmoCaminho(info.exe, exe) &&
    info.criadoEm === criadoEm
  );
}

export function portaAberta(host: string, porta: number, limiteMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: porta });
    const fim = (r: boolean) => {
      s.destroy();
      resolve(r);
    };
    s.setTimeout(limiteMs, () => fim(false));
    s.once('connect', () => fim(true));
    s.once('error', () => fim(false));
  });
}

export function portaLivre(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, host, () => {
      const a = s.address();
      s.close(() => (a && typeof a === 'object' ? resolve(a.port) : reject(new Error('sem porta'))));
    });
  });
}

export const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
