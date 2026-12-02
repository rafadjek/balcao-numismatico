import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Única pasta onde o banco local pode gravar (dados, estado, senha e log). */
export const BASE_PADRAO = 'D:\\Temp\\balcao-pg';

export const RAIZ_PROJETO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface Caminhos {
  base: string;
  dados: string;
  estado: string;
  senha: string;
  log: string;
  trava: string;
}

export function caminhos(base: string = BASE_PADRAO): Caminhos {
  const b = path.resolve(base);
  return {
    base: b,
    dados: path.join(b, 'dados'),
    estado: path.join(b, 'estado.json'),
    senha: path.join(b, 'senha.txt'),
    log: path.join(b, 'postgres.log'),
    trava: path.join(b, 'iniciar.trava'),
  };
}

export interface Binarios {
  postgres: string;
  initdb: string;
  pgCtl: string;
}

/** Binários do pacote @embedded-postgres/windows-x64 instalado na raiz do projeto. */
export function binarios(raiz: string = RAIZ_PROJETO): Binarios {
  const bin = path.join(raiz, 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin');
  return {
    postgres: path.join(bin, 'postgres.exe'),
    initdb: path.join(bin, 'initdb.exe'),
    pgCtl: path.join(bin, 'pg_ctl.exe'),
  };
}

export function mesmoCaminho(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}
