/**
 * Dump e restauração conferida (plano 12, itens 1 e 2).
 *   - retratoEDump: numa transação REPEATABLE READ READ ONLY do papel balcao_backup, exporta o retrato (snapshot), conta e calcula o
 *     hash de cada tabela do schema balcao, lista as fotos ativas e roda o pg_dump nesse MESMO retrato (--enable-row-security).
 *   - restaurarVerificado: num banco local NOVO (balcao_teste_*), aplica as migrações deste commit, confere se o esquema do dump é
 *     o mesmo, carrega só os dados (gatilhos desligados pela sessão) e compara contagens, hashes e chaves estrangeiras.
 * Nada daqui imprime dado, conexão ou mensagem bruta do driver: só nomes de tabela e códigos.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

export const BIN_PADRAO = 'D:\\Arquivos de Programas\\PostgreSQL17\\bin';
export const VERSAO_MINIMA_FERRAMENTA = 17;

export interface ConexaoPg {
  host: string;
  porta: number;
  usuario: string;
  senha: string;
  banco: string;
  /** Arquivo com o certificado raiz: liga TLS com verificação completa. Sem ele, só 127.0.0.1 é aceito. */
  raizCa?: string;
}
export interface HashTabela {
  n: number;
  h: string;
}
export type Retrato = Record<string, HashTabela>;

export class ErroBackup extends Error {
  readonly codigo: string;
  constructor(codigo: string, detalhe = '') {
    super(detalhe ? `${codigo}: ${detalhe}` : codigo);
    this.codigo = codigo;
  }
}

export function binarioPg(nome: 'pg_dump' | 'pg_restore', dir: string = process.env.BALCAO_PG_BIN ?? BIN_PADRAO): string {
  const arq = path.join(dir, process.platform === 'win32' ? `${nome}.exe` : nome);
  if (!fs.existsSync(arq)) throw new ErroBackup('FERRAMENTA_AUSENTE', nome);
  return arq;
}

function exigirConexaoSegura(c: ConexaoPg): void {
  if (!c.raizCa && c.host !== '127.0.0.1') throw new ErroBackup('TLS_OBRIGATORIO');
  if (!/^[a-z_][a-z0-9_]{0,62}(\.[a-z0-9]{20})?$/.test(c.usuario) || !/^[a-z_][a-z0-9_]{0,62}$/.test(c.banco)) throw new ErroBackup('CONEXAO_INVALIDA');
}

export function clientePg(c: ConexaoPg): pg.Client {
  exigirConexaoSegura(c);
  const cli = new pg.Client({
    host: c.host, port: c.porta, user: c.usuario, password: c.senha, database: c.banco, application_name: 'balcao_backup',
    connectionTimeoutMillis: 20_000,
    ssl: c.raizCa ? { ca: fs.readFileSync(c.raizCa, 'utf8'), rejectUnauthorized: true, servername: c.host } : false,
  });
  cli.on('error', () => {});
  return cli;
}

/** Ambiente MÍNIMO do processo filho (pg_dump/pg_restore): credencial só aqui, nunca na linha de comando. */
function ambienteFilho(c: ConexaoPg, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {};
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'PATH', 'Path', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) if (process.env[k] !== undefined) base[k] = process.env[k];
  return {
    ...base, PGHOST: c.host, PGPORT: String(c.porta), PGUSER: c.usuario, PGPASSWORD: c.senha, PGDATABASE: c.banco, PGAPPNAME: 'balcao_backup',
    PGSSLMODE: c.raizCa ? 'verify-full' : 'disable', ...(c.raizCa ? { PGSSLROOTCERT: c.raizCa } : {}), PGCONNECT_TIMEOUT: '20', ...extra,
  };
}

function rodar(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ codigo: number; saida: Buffer }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', () => {}); // mensagens do pg_dump podem ter nome de host/banco: não vão para o log
    p.on('error', () => reject(new ErroBackup('FERRAMENTA_FALHOU', path.basename(bin))));
    p.on('close', (codigo) => resolve({ codigo: codigo ?? -1, saida: Buffer.concat(out) }));
  });
}

async function versaoFerramenta(bin: string): Promise<number> {
  const r = await rodar(bin, ['--version'], { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH });
  const m = /(\d+)\.\d+/.exec(r.saida.toString('utf8'));
  return m ? Number(m[1]) : 0;
}

const SQL_TABELAS = `SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                      WHERE n.nspname = 'balcao' AND c.relkind = 'r' ORDER BY c.relname`;

/** Contagem e hash do conteúdo de cada tabela do schema balcao, com formato fixo (UTC, ISO, ordem binária). */
export async function retratoTabelas(cli: pg.Client): Promise<Retrato> {
  await cli.query(`SET LOCAL TimeZone = 'UTC'`);
  await cli.query(`SET LOCAL DateStyle = 'ISO, YMD'`);
  await cli.query(`SET LOCAL extra_float_digits = 3`);
  await cli.query(`SET LOCAL bytea_output = 'hex'`);
  const out: Retrato = {};
  for (const { relname } of (await cli.query<{ relname: string }>(SQL_TABELAS)).rows) {
    const t = cli.escapeIdentifier(relname);
    const r = (await cli.query<{ n: string; h: string }>(
      `SELECT pg_catalog.count(*)::text AS n, pg_catalog.md5(COALESCE(pg_catalog.string_agg(x::text, E'\\n' ORDER BY x::text COLLATE "C"), '')) AS h FROM balcao.${t} x`)).rows[0];
    out[relname] = { n: Number(r?.n ?? 0), h: r?.h ?? '' };
  }
  return out;
}

export interface ResultadoDump {
  dump: Uint8Array;
  retrato: Retrato;
  fotosAtivas: string[];
  versaoServidor: number;
}

/** Dump do schema balcao como balcao_backup, no mesmo retrato das contagens e da lista de fotos. */
export async function retratoEDump(c: ConexaoPg, binDir?: string): Promise<ResultadoDump> {
  const bin = binarioPg('pg_dump', binDir);
  const cli = clientePg(c);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-dump-'));
  try {
    await cli.connect();
    const versaoServidor = Math.floor(Number((await cli.query<{ v: string }>('SHOW server_version_num')).rows[0]?.v ?? 0) / 10000);
    if ((await versaoFerramenta(bin)) < Math.max(versaoServidor, VERSAO_MINIMA_FERRAMENTA)) throw new ErroBackup('PG_DUMP_ANTIGO');
    await cli.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snap = (await cli.query<{ s: string }>('SELECT pg_catalog.pg_export_snapshot() AS s')).rows[0]?.s ?? '';
    if (!/^[0-9A-F-]{5,64}$/i.test(snap)) throw new ErroBackup('RETRATO_INVALIDO');
    const retrato = await retratoTabelas(cli);
    const fotosAtivas = (await cli.query<{ id: string }>(`SELECT id::text FROM balcao.foto WHERE estado IN ('privada','vinculada') ORDER BY id`)).rows.map((r) => r.id);
    const arq = path.join(tmp, 'balcao.dump');
    const r = await rodar(bin, ['--format=custom', '--schema=balcao', '--enable-row-security', `--snapshot=${snap}`, '--no-password', `--file=${arq}`], ambienteFilho(c));
    if (r.codigo !== 0) throw new ErroBackup('PG_DUMP_FALHOU');
    await cli.query('COMMIT');
    return { dump: new Uint8Array(fs.readFileSync(arq)), retrato, fotosAtivas, versaoServidor };
  } finally {
    await cli.end().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Linhas do esquema (DDL) sem comentários, SETs e marcas de sessão: o que precisa ser idêntico entre origem e destino.
 * O dono do schema `balcao` é quem roda as migrações (`postgres` no Supabase, `balcao_migrador` no banco local de conferência):
 * só essa linha vira neutra. Todo o resto (donos balcao_*, permissões, tabelas, funções) continua comparado linha a linha.
 */
export function normalizarEsquema(sql: string): string[] {
  return sql.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '' && !l.startsWith('--') && !/^SET /.test(l)
    && !l.startsWith('SELECT pg_catalog.set_config(') && !/^\\(un)?restrict\b/.test(l))
    .map((l) => (/^ALTER SCHEMA balcao OWNER TO (postgres|balcao_migrador);$/.test(l) ? 'ALTER SCHEMA balcao OWNER TO <migracao>;' : l));
}

export interface DestinoRestauracao {
  /** Conexão de ADMINISTRADOR ao banco novo e vazio (já com as migrações aplicadas por quem chama). */
  admin: ConexaoPg;
  binDir?: string;
}

/** Linhas de chave estrangeira sem a linha mãe, por restrição (só nomes). */
export async function orfaos(cli: pg.Client): Promise<string[]> {
  const fks = (await cli.query<{ nome: string; filha: string; mae: string; cf: string[]; cm: string[] }>(`
    SELECT c.conname AS nome, cf.relname AS filha, cm.relname AS mae,
           ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(n, i) JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i)::text[] AS cf,
           ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY k(n, i) JOIN pg_catalog.pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.i)::text[] AS cm
      FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class cf ON cf.oid = c.conrelid JOIN pg_catalog.pg_class cm ON cm.oid = c.confrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
     WHERE c.contype = 'f' AND n.nspname = 'balcao' ORDER BY 1`)).rows;
  const ruins: string[] = [];
  for (const f of fks) {
    const id = (s: string) => cli.escapeIdentifier(s);
    const naoNulo = f.cf.map((x) => `f.${id(x)} IS NOT NULL`).join(' AND ');
    const igual = f.cf.map((x, i) => `m.${id(f.cm[i] as string)} = f.${id(x)}`).join(' AND ');
    const n = (await cli.query<{ n: string }>(`SELECT count(*)::text AS n FROM balcao.${id(f.filha)} f WHERE ${naoNulo} AND NOT EXISTS (SELECT 1 FROM balcao.${id(f.mae)} m WHERE ${igual})`)).rows[0]?.n;
    if (Number(n) > 0) ruins.push(f.nome);
  }
  return ruins;
}

/**
 * Carrega o dump num banco NOVO que já recebeu as migrações deste commit e confere tudo. Lança ErroBackup com o código e os
 * NOMES das tabelas que divergirem; sem dado. Devolve o retrato do banco restaurado.
 */
export async function restaurarVerificado(dump: Uint8Array, esperado: Retrato | null, d: DestinoRestauracao): Promise<Retrato> {
  const restore = binarioPg('pg_restore', d.binDir);
  const dumpBin = binarioPg('pg_dump', d.binDir);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-restaura-'));
  const arq = path.join(tmp, `${crypto.randomBytes(6).toString('hex')}.dump`);
  fs.writeFileSync(arq, dump);
  const cli = clientePg(d.admin);
  try {
    // 1. Esquema do dump == esquema das migrações deste commit (senão os dados não cabem: parar, sem restaurar pela metade)
    const deDump = await rodar(restore, ['--schema-only', '--file=-', arq], ambienteFilho(d.admin));
    const doBanco = await rodar(dumpBin, ['--schema-only', '--schema=balcao', '--no-password'], ambienteFilho(d.admin));
    if (deDump.codigo !== 0 || doBanco.codigo !== 0) throw new ErroBackup('ESQUEMA_ILEGIVEL');
    const a = normalizarEsquema(deDump.saida.toString('utf8'));
    const b = normalizarEsquema(doBanco.saida.toString('utf8'));
    if (a.length !== b.length || a.some((l, i) => l !== b[i])) throw new ErroBackup('ESQUEMA_DIFERENTE');
    // 2. Tira as linhas semeadas pelas migrações e carrega só os dados, com gatilhos (inclusive os da auditoria e as FKs) desligados pela sessão
    await cli.connect();
    // Só as tabelas com linhas: a auditoria tem gatilho ALWAYS contra TRUNCATE (nasce vazia num banco novo; se não, para aqui).
    const todas = (await cli.query<{ relname: string }>(SQL_TABELAS)).rows.map((r) => `balcao.${cli.escapeIdentifier(r.relname)}`);
    const tabelas: string[] = [];
    for (const t of todas) if ((await cli.query(`SELECT 1 FROM ${t} LIMIT 1`)).rowCount) tabelas.push(t);
    if (tabelas.includes('balcao.auditoria')) throw new ErroBackup('AUDITORIA_NAO_VAZIA');
    await cli.query('BEGIN');
    await cli.query(`SET LOCAL session_replication_role = 'replica'`);
    if (tabelas.length) await cli.query(`TRUNCATE ${tabelas.join(', ')}`);
    await cli.query('COMMIT');
    const r = await rodar(restore, ['--data-only', '--schema=balcao', '--single-transaction', '--exit-on-error', '--no-password', `--dbname=${d.admin.banco}`, arq],
      ambienteFilho(d.admin, { PGOPTIONS: '-c session_replication_role=replica' }));
    if (r.codigo !== 0) throw new ErroBackup('RESTAURACAO_FALHOU');
    // 3. Conferência: contagens e hashes por tabela, e nenhuma FK órfã
    await cli.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const obtido = await retratoTabelas(cli);
    const ruins = await orfaos(cli);
    await cli.query('COMMIT');
    if (ruins.length) throw new ErroBackup('FK_ORFA', ruins.join(','));
    if (esperado) {
      const nomes = new Set([...Object.keys(esperado), ...Object.keys(obtido)]);
      const dif = [...nomes].filter((t) => esperado[t]?.n !== obtido[t]?.n || esperado[t]?.h !== obtido[t]?.h).sort();
      if (dif.length) throw new ErroBackup('CONTAGEM_DIFERENTE', dif.join(','));
    }
    return obtido;
  } finally {
    await cli.end().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
