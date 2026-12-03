/**
 * Modo remoto do executor (db:migrar) e do inventário (db:inventario), plano 14. Entra no L7, é usado só no L9, na janela de
 * migração, pelo Rafael na PRÓPRIA janela do PowerShell. Tudo o que não é segredo vem por parâmetro e é conferido ANTES de pedir a
 * senha; a senha só entra digitada, sem eco, num terminal interativo. Recusa: senha em parâmetro, arquivo, variável de ambiente
 * ou pipe; variáveis de banco no ambiente; terminal não interativo; host/ref diferentes do registrado; commit sujo; backup não testado.
 * O log nunca mostra host, usuário, senha, conexão nem mensagem bruta do driver (só código/SQLSTATE).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { RAIZ_PROJETO } from './caminhos.ts';
import { ErroRecusa, exigirAmbienteSeguro, type Ambiente } from './guarda.ts';

export const ARQ_ESPERADO = path.join(RAIZ_PROJETO, 'infra', 'db', 'remoto-esperado.json');
export const DIR_BACKUPS = 'D:\\Backups\\balcao';

export interface ParametrosRemotos {
  host: string;
  porta: number;
  banco: string;
  usuario: string;
  ref: string;
  confirmar: string;
  ca: string;
  /** Identificador do backup do banco remoto, já restaurado e conferido (obrigatório no db:migrar; o inventário é só leitura). */
  backup?: string;
}
export interface Esperado {
  ref: string | null;
  host: string | null;
}
/** Resultado da conferência: só existe depois de TODAS as recusas. É o único jeito de abrir a conexão remota. */
export interface RemotoConferido {
  readonly p: ParametrosRemotos;
  readonly commit: string;
  readonly ca: string;
  readonly marca: symbol;
}
const MARCA = Symbol('remoto-conferido');

const REF = /^[a-z0-9]{20}$/;
const PAPEL = /^[a-z_][a-z0-9_]{0,62}(\.[a-z0-9]{20})?$/;
const ID_BACKUP = /^legado-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
const OPCOES = new Set(['--host', '--porta', '--banco', '--usuario', '--ref', '--confirmar', '--ca', '--backup']);
const PARECE_SENHA = /senha|password|passwd|pwd|secret|segredo|token|chave|key/i;

/** Lê os parâmetros do modo remoto (sem `--remoto`). Opção desconhecida, repetida ou com cara de senha é recusada. */
export function lerParametrosRemotos(args: string[]): ParametrosRemotos {
  const v = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const bruto = args[i] as string;
    const [nome, valorIgual] = bruto.includes('=') ? [bruto.slice(0, bruto.indexOf('=')), bruto.slice(bruto.indexOf('=') + 1)] : [bruto, undefined];
    if (PARECE_SENHA.test(nome)) throw new ErroRecusa('a senha nunca vai por parâmetro: ela é pedida sem eco, no terminal.');
    if (!OPCOES.has(nome)) throw new ErroRecusa(`opção não aceita no modo remoto: ${/^--?[a-z-]{1,20}$/i.test(nome) ? nome : '(fora do padrão)'}.`);
    if (v.has(nome)) throw new ErroRecusa(`opção repetida: ${nome}.`);
    const valor = valorIgual ?? args[++i];
    if (valor === undefined || valor.startsWith('--')) throw new ErroRecusa(`falta o valor de ${nome}.`);
    v.set(nome, valor);
  }
  const ob = (n: string): string => {
    const x = v.get(n);
    if (x === undefined) throw new ErroRecusa(`falta ${n}.`);
    return x;
  };
  const portaTxt = ob('--porta');
  if (!/^\d{2,5}$/.test(portaTxt)) throw new ErroRecusa('porta inválida.');
  const p: ParametrosRemotos = {
    host: ob('--host').toLowerCase(), porta: Number(portaTxt), banco: ob('--banco'), usuario: ob('--usuario'), ref: ob('--ref'), confirmar: ob('--confirmar'), ca: ob('--ca'),
    ...(v.has('--backup') ? { backup: v.get('--backup') as string } : {}),
  };
  if (!REF.test(p.ref)) throw new ErroRecusa('ref do projeto fora do formato.');
  if (p.confirmar !== p.ref) throw new ErroRecusa('--confirmar precisa repetir exatamente a ref do projeto.');
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(p.banco) || !PAPEL.test(p.usuario)) throw new ErroRecusa('banco ou usuário fora do formato.');
  const direto = p.host === `db.${p.ref}.supabase.co` && p.porta === 5432;
  const pooler = /^aws-\d-[a-z]{2}-[a-z]+-\d\.pooler\.supabase\.com$/.test(p.host) && p.usuario.endsWith(`.${p.ref}`) && (p.porta === 5432 || p.porta === 6543);
  if (!direto && !pooler) throw new ErroRecusa('o host não corresponde à ref informada (direto db.<ref>.supabase.co:5432 ou pooler com usuário <papel>.<ref>).');
  if (p.backup !== undefined && !ID_BACKUP.test(p.backup)) throw new ErroRecusa('identificador de backup fora do formato.');
  return p;
}

export function lerEsperado(arq: string = ARQ_ESPERADO): Esperado {
  try {
    const j = JSON.parse(fs.readFileSync(arq, 'utf8')) as Esperado;
    return { ref: typeof j.ref === 'string' && REF.test(j.ref) ? j.ref : null, host: typeof j.host === 'string' ? j.host.toLowerCase() : null };
  } catch {
    return { ref: null, host: null };
  }
}

export function gitAtual(raiz: string = RAIZ_PROJETO): { limpo: boolean; head: string } {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: raiz, encoding: 'utf8', windowsHide: true }).trim();
  return { limpo: git('status', '--porcelain', '--untracked-files=normal') === '', head: git('rev-parse', 'HEAD') };
}

/** Backup testado: `<id>.age` e `<id>.restauracao.json` com ok=true e o SHA-256 do arquivo cifrado. */
export function exigirBackupTestado(id: string, dir: string = DIR_BACKUPS): void {
  const age = path.join(dir, `${id}.age`);
  const marca = path.join(dir, `${id}.restauracao.json`);
  if (!fs.existsSync(age) || !fs.existsSync(marca)) throw new ErroRecusa('o backup informado não existe ou ainda não teve a restauração testada.');
  let m: { id?: unknown; sha256?: unknown; ok?: unknown };
  try {
    m = JSON.parse(fs.readFileSync(marca, 'utf8')) as typeof m;
  } catch {
    throw new ErroRecusa('o registro da restauração do backup está ilegível.');
  }
  const sha = crypto.createHash('sha256').update(fs.readFileSync(age)).digest('hex');
  if (m.ok !== true || m.id !== id || m.sha256 !== sha) throw new ErroRecusa('o registro da restauração não confere com o arquivo do backup.');
}

export interface OpcoesConferencia {
  env?: Ambiente;
  esperado?: Esperado;
  git?: () => { limpo: boolean; head: string };
  dirBackups?: string;
  /** stdin e stdout são terminal interativo? */
  tty?: { entrada: boolean; saida: boolean };
  exigirBackup: boolean;
}

/** Todas as recusas, na ordem, sem abrir conexão nem resolver DNS. */
export function conferirRemoto(p: ParametrosRemotos, o: OpcoesConferencia): RemotoConferido {
  exigirAmbienteSeguro(o.env ?? process.env);
  const tty = o.tty ?? { entrada: process.stdin.isTTY === true, saida: process.stdout.isTTY === true };
  if (!tty.entrada || !tty.saida) throw new ErroRecusa('o modo remoto só roda num terminal interativo (sem pipe, sem redirecionamento).');
  const esp = o.esperado ?? lerEsperado();
  if (!esp.ref || !esp.host) throw new ErroRecusa('nenhum projeto remoto registrado em infra/db/remoto-esperado.json (o registro é feito no L9, pelo CTO).');
  if (esp.ref !== p.ref || esp.host !== p.host) throw new ErroRecusa('host ou ref diferentes do projeto registrado.');
  const g = (o.git ?? gitAtual)();
  if (!g.limpo) throw new ErroRecusa('há alterações não salvas no Git: o modo remoto só roda com o commit limpo.');
  if (!/^[0-9a-f]{40}$/.test(g.head)) throw new ErroRecusa('não foi possível ler o commit atual.');
  if (o.exigirBackup) {
    if (!p.backup) throw new ErroRecusa('falta --backup <id> do backup restaurado e conferido.');
    exigirBackupTestado(p.backup, o.dirBackups);
  }
  let ca: string;
  try {
    ca = fs.readFileSync(p.ca, 'utf8');
  } catch {
    throw new ErroRecusa('certificado raiz (--ca) ilegível.');
  }
  if (!/-----BEGIN CERTIFICATE-----/.test(ca)) throw new ErroRecusa('o arquivo --ca não é um certificado.');
  return { p, commit: g.head, ca, marca: MARCA };
}

export interface EntradaOculta {
  isTTY?: boolean;
  setRawMode?: (b: boolean) => unknown;
  on(ev: 'data', f: (d: Buffer | string) => void): unknown;
  removeListener(ev: 'data', f: (d: Buffer | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

/** Lê a senha sem eco. Ctrl+C cancela; Backspace apaga. Recusa se a entrada não for terminal. */
export function lerSenhaOculta(entrada: EntradaOculta, saida: { write(s: string): unknown }, pergunta = 'Senha do papel de migração (não aparece na tela): '): Promise<string> {
  if (entrada.isTTY !== true || typeof entrada.setRawMode !== 'function') return Promise.reject(new ErroRecusa('a senha só é aceita digitada num terminal.'));
  return new Promise((resolve, reject) => {
    let s = '';
    saida.write(pergunta);
    entrada.setRawMode?.(true);
    entrada.resume();
    const fim = (erro?: Error) => {
      entrada.removeListener('data', ao);
      entrada.setRawMode?.(false);
      entrada.pause();
      saida.write('\n');
      if (erro) reject(erro);
      else resolve(s);
    };
    const ao = (d: Buffer | string) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\u0003') return fim(new ErroRecusa('cancelado.'));
        if (ch === '\r' || ch === '\n') return s.length >= 12 ? fim() : fim(new ErroRecusa('senha curta demais.'));
        if (ch === '\u007f' || ch === '\b') s = s.slice(0, -1);
        else if (ch >= ' ') s += ch;
        if (s.length > 256) return fim(new ErroRecusa('senha longa demais.'));
      }
    };
    entrada.on('data', ao);
  });
}

/** Conexão em memória (sem URL), TLS com verificação do certificado e do nome. */
export function clienteRemoto(r: RemotoConferido, senha: string, applicationName: string): pg.Client {
  if (r.marca !== MARCA) throw new ErroRecusa('conexão remota sem conferência.');
  const c = new pg.Client({
    host: r.p.host, port: r.p.porta, database: r.p.banco, user: r.p.usuario, password: senha, application_name: applicationName,
    ssl: { ca: r.ca, rejectUnauthorized: true, servername: r.p.host }, connectionTimeoutMillis: 20_000,
  });
  c.on('error', () => {});
  return c;
}

/**
 * TLS conferido no socket DESTE processo: cifrado e com o certificado validado pela CA (--ca).
 * Não usa pg_stat_ssl: pelo pooler do Supabase (o único caminho por IPv4) ele mostra só o trecho interno pooler→banco (R2, 03/12/2026).
 */
function tlsVerificado(c: pg.Client): boolean {
  const s = (c as unknown as { connection?: { stream?: { encrypted?: unknown; authorized?: unknown } } }).connection?.stream;
  return s?.encrypted === true && s.authorized === true;
}

/** Depois de conectar: mesmo banco, mesmo usuário, sem superusuário e com TLS verificado nesta conexão. */
export async function exigirDestinoRemoto(c: pg.Client, r: RemotoConferido): Promise<void> {
  const x = (await c.query<{ banco: string; usuario: string; su: boolean | null }>(
    `SELECT current_database() AS banco, session_user AS usuario, (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = session_user) AS su`)).rows[0];
  const usuario = r.p.usuario.split('.')[0];
  if (!x || x.banco !== r.p.banco || x.usuario !== usuario || x.su !== false || !tlsVerificado(c)) {
    throw new ErroRecusa('o banco conectado não é o esperado (banco, papel, superusuário ou TLS).');
  }
}

/** Mensagem segura de falha de conexão/consulta: só o SQLSTATE ou o código de rede, nunca o texto do driver. */
export function codigoSeguro(e: unknown): string {
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z_]{4,20}$/.test(code) ? code : 'FALHA';
}
