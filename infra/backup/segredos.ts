/** Segredos do executor do backup: lidos uma vez e retirados do ambiente do processo (cli.ts). */
import { variaveisProibidas } from '../../scripts/lib/guarda.ts';
import { ErroBackup, type ConexaoPg } from './dump.ts';

export const SEGREDOS = ['BACKUP_DATABASE_URL', 'SUPABASE_CA_CERT', 'BACKUP_HMAC', 'BFF_URL', 'RCLONE_CONFIG', 'AGE_DESTINATARIO_PUBLICO'] as const;
export type Segredos = Partial<Record<(typeof SEGREDOS)[number], string>>;

/** Lê os segredos e limpa o ambiente (os nossos e qualquer variável que a guarda dos scripts locais recusaria). */
export function tirarSegredos(env: NodeJS.ProcessEnv = process.env): Segredos {
  const s: Segredos = {};
  for (const k of SEGREDOS) {
    if (env[k] !== undefined) s[k] = env[k];
    delete env[k];
  }
  for (const k of variaveisProibidas(env)) for (const real of Object.keys(env)) if (real.toUpperCase() === k) delete env[real];
  return s;
}

/** postgresql://usuario:senha@host:porta/banco (sem parâmetros: o TLS é sempre verify-full com a raiz informada). */
export function conexaoDaUrl(url: string, raizCa: string): ConexaoPg {
  const m = /^postgres(?:ql)?:\/\/([a-z_][a-z0-9_.]{0,90}):([^@\s]{12,512})@([a-z0-9.-]{3,253}):(\d{2,5})\/([a-z_][a-z0-9_]{0,62})$/.exec(url);
  if (!m) throw new ErroBackup('BACKUP_DATABASE_URL_INVALIDA');
  if ((m[3] as string) === '127.0.0.1' || (m[3] as string) === 'localhost') throw new ErroBackup('BACKUP_DATABASE_URL_LOCAL');
  return { usuario: m[1] as string, senha: decodeURIComponent(m[2] as string), host: m[3] as string, porta: Number(m[4]), banco: m[5] as string, raizCa };
}

