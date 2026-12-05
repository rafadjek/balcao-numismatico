import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { analisarSql } from './lib/analisar-sql.ts';
import { RAIZ_PROJETO, caminhos, type Caminhos } from './lib/caminhos.ts';
import { BANCO_TESTE } from './lib/destino.ts';
import { exigirDestinoRemoto, type RemotoConferido } from './lib/remoto.ts';
import { HOST_LOCAL, lerEstado } from './lib/estado.ts';

/** Papel de migração local: LOGIN e CREATEROLE, nunca superusuário. */
export const PAPEL_MIGRACAO = 'balcao_migrador';
/** Única pasta lida pelo executor (001/002 em infra/supabase ficam congeladas e fora). */
export const DIR_MIGRACOES = path.join(RAIZ_PROJETO, 'infra', 'db', 'migrations');
/** Trava exclusiva (advisory, por banco). */
export const CHAVE_TRAVA: readonly [number, number] = [1850027, 100];

export const CODIGO_SAIDA_TRAVA = 4;
export const CODIGO_SAIDA_CHECKSUM = 5;

const NOME_ARQUIVO = /^(\d{4})_[a-z0-9_]{1,80}\.sql$/;
const TAMANHO_MAXIMO = 1_000_000;

export type CodigoErro = 'ARQUIVO' | 'DESTINO' | 'TRAVA' | 'CHECKSUM' | 'AUSENTE' | 'ORDEM' | 'FALHA' | 'TRANSACAO' | 'CONFERENCIA';

/** Erro sem a mensagem bruta do driver: só tipo, arquivo e SQLSTATE (plano, seção 14). */
export class ErroMigracao extends Error {
  codigo: CodigoErro;
  arquivo: string | undefined;
  sqlstate: string | undefined;
  constructor(codigo: CodigoErro, mensagem: string, arquivo?: string, sqlstate?: string) {
    super(mensagem);
    this.name = 'ErroMigracao';
    this.codigo = codigo;
    this.arquivo = arquivo;
    this.sqlstate = sqlstate;
  }
}

export interface ArquivoMigracao {
  nome: string;
  sql: string;
  checksum: string;
}

/** Conteúdo normalizado: sem BOM e com quebras de linha LF. É o que o checksum cobre. */
export function normalizar(texto: string): string {
  return texto.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function checksum(texto: string): string {
  return crypto.createHash('sha256').update(normalizar(texto), 'utf8').digest('hex');
}

/** Lê só a pasta indicada, em ordem. Recusa nome fora do padrão, subpasta, atalho e arquivo grande. */
export function lerMigracoes(dir: string = DIR_MIGRACOES): ArquivoMigracao[] {
  let entradas: fs.Dirent[];
  try {
    entradas = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new ErroMigracao('ARQUIVO', 'a pasta de migrações não pôde ser lida.');
  }
  const numeros = new Set<string>();
  const arquivos: ArquivoMigracao[] = [];
  for (const e of entradas) {
    const m = NOME_ARQUIVO.exec(e.name);
    if (!e.isFile() || !m) throw new ErroMigracao('ARQUIVO', 'item fora do padrão NNNN_nome.sql na pasta de migrações.', e.name.slice(0, 60));
    if (numeros.has(m[1] as string)) throw new ErroMigracao('ARQUIVO', 'número de migração repetido.', e.name);
    numeros.add(m[1] as string);
    const caminho = path.join(dir, e.name);
    if (fs.statSync(caminho).size > TAMANHO_MAXIMO) throw new ErroMigracao('ARQUIVO', 'arquivo de migração grande demais.', e.name);
    let sql: string;
    try {
      sql = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(caminho));
    } catch {
      throw new ErroMigracao('ARQUIVO', 'arquivo de migração não é UTF-8 válido.', e.name);
    }
    arquivos.push({ nome: e.name, sql, checksum: checksum(sql) });
  }
  return arquivos.sort((a, b) => (a.nome < b.nome ? -1 : a.nome > b.nome ? 1 : 0));
}

export interface OpcoesExecucao {
  dir?: string;
  /** Quanto esperar pela trava antes de desistir. */
  esperaTravaMs?: number;
  lockTimeoutMs?: number;
  statementTimeoutMs?: number;
  log?: (mensagem: string) => void;
  /** Modo remoto (L7, usado só no L9): conferido por scripts/lib/remoto.ts. Sem ele, só o banco local de teste. */
  remoto?: RemotoConferido;
  /** Servidor local registrado em outra base (ex.: o banco temporário de conferência do backup). Padrão: a base do PC. */
  caminhos?: Caminhos;
}

export interface ResultadoExecucao {
  aplicadas: string[];
  puladas: string[];
  esperouMs: number;
}

const inteiroPositivo = (n: number, nome: string): number => {
  if (!Number.isInteger(n) || n <= 0 || n > 3_600_000) throw new ErroMigracao('ARQUIVO', `limite inválido: ${nome}.`);
  return n;
};

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function sqlstate(e: unknown): string | undefined {
  const c = (e as { code?: unknown }).code;
  return typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c) ? c : undefined;
}

/**
 * Defesa em profundidade: mesmo recebendo um cliente pronto, só roda no banco local de teste
 * (IP literal e porta do servidor registrado), como o papel de migração e sem superusuário.
 */
export async function exigirDestinoLocal(c: pg.Client, cam: Caminhos = caminhos()): Promise<void> {
  const r = await c.query<{ banco: string; usuario: string; addr: string | null; porta: number | null; su: boolean | null }>(
    `SELECT current_database() AS banco, current_user AS usuario, host(inet_server_addr()) AS addr, inet_server_port() AS porta,
            (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) AS su`,
  );
  const x = r.rows[0];
  const estado = lerEstado(cam);
  if (
    !x || !estado ||
    !BANCO_TESTE.test(x.banco) ||
    x.addr !== HOST_LOCAL || x.porta !== estado.porta ||
    x.usuario !== PAPEL_MIGRACAO || x.su !== false
  ) {
    throw new ErroMigracao('DESTINO', 'destino recusado: só o banco local de teste, com o papel de migração sem superusuário.');
  }
}

async function obterTrava(c: pg.Client, esperaMs: number): Promise<number> {
  const ini = Date.now();
  for (;;) {
    const r = await c.query<{ ok: boolean }>('SELECT pg_catalog.pg_try_advisory_lock($1::int, $2::int) AS ok', [...CHAVE_TRAVA]);
    if (r.rows[0]?.ok) return Date.now() - ini;
    if (Date.now() - ini >= esperaMs) throw new ErroMigracao('TRAVA', 'outro executor está migrando este banco; desisti de esperar.');
    await esperar(200);
  }
}

/** Schema interno e histórico: criados pelo executor, já fechados, na mesma transação. */
const SQL_HISTORICO = `
CREATE SCHEMA IF NOT EXISTS interno;
CREATE TABLE IF NOT EXISTS interno.historico_migracao (
  nome text PRIMARY KEY CHECK (nome ~ '^[0-9]{4}_[a-z0-9_]+[.]sql$'),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  aplicada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  aplicada_por text NOT NULL DEFAULT CURRENT_USER
);
REVOKE ALL ON SCHEMA interno FROM PUBLIC;
REVOKE ALL ON TABLE interno.historico_migracao FROM PUBLIC;
DO $f$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON SCHEMA interno FROM %I', r);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE interno.historico_migracao FROM %I', r);
  END LOOP;
END $f$;
ALTER TABLE interno.historico_migracao ENABLE ROW LEVEL SECURITY;
`;

async function garantirHistorico(c: pg.Client, lockMs: number, stmtMs: number): Promise<void> {
  await c.query('BEGIN');
  try {
    await c.query(`SET LOCAL lock_timeout = '${lockMs}ms'`);
    await c.query(`SET LOCAL statement_timeout = '${stmtMs}ms'`);
    await c.query(SQL_HISTORICO);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw new ErroMigracao('FALHA', 'não foi possível preparar o histórico de migração.', undefined, sqlstate(e));
  }
}

async function lerHistorico(c: pg.Client): Promise<Map<string, string>> {
  const r = await c.query<{ nome: string; checksum: string }>('SELECT nome, checksum FROM interno.historico_migracao ORDER BY nome');
  return new Map(r.rows.map((x) => [x.nome, x.checksum]));
}

/** Recusa, sem tocar no banco, arquivo com controle de transação ou instrução que não roda em transação. */
export function exigirSemControleDeTransacao(a: ArquivoMigracao): void {
  const v = analisarSql(a.sql)[0];
  if (v) {
    throw new ErroMigracao('TRANSACAO', `arquivo recusado antes de executar (${v.motivo}: ${v.instrucao}); migrações não podem fazer isso.`, a.nome);
  }
}

async function aplicarArquivo(c: pg.Client, a: ArquivoMigracao, lockMs: number, stmtMs: number): Promise<void> {
  exigirSemControleDeTransacao(a);
  await c.query('BEGIN');
  try {
    await c.query(`SET LOCAL lock_timeout = '${lockMs}ms'`);
    await c.query(`SET LOCAL statement_timeout = '${stmtMs}ms'`);
    const antes = (await c.query<{ x: string }>('SELECT pg_catalog.pg_current_xact_id()::text AS x')).rows[0]?.x;
    const ja = await c.query('SELECT 1 FROM interno.historico_migracao WHERE nome = $1', [a.nome]);
    if (ja.rowCount) throw new ErroMigracao('CONFERENCIA', 'o arquivo já constava no histórico dentro da transação.', a.nome);
    await c.query(a.sql);
    const depois = (await c.query<{ x: string }>('SELECT pg_catalog.pg_current_xact_id()::text AS x')).rows[0]?.x;
    if (antes === undefined || antes !== depois) {
      throw new ErroMigracao('TRANSACAO', 'o arquivo controlou a transação (COMMIT/ROLLBACK); migrações não podem fazer isso.', a.nome);
    }
    await c.query('INSERT INTO interno.historico_migracao (nome, checksum) VALUES ($1, $2)', [a.nome, a.checksum]);
    const conf = await c.query<{ checksum: string }>('SELECT checksum FROM interno.historico_migracao WHERE nome = $1', [a.nome]);
    if (conf.rows[0]?.checksum !== a.checksum) throw new ErroMigracao('CONFERENCIA', 'o histórico não confere com o arquivo.', a.nome);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if (e instanceof ErroMigracao) throw e;
    throw new ErroMigracao('FALHA', 'o arquivo falhou e foi desfeito por inteiro.', a.nome, sqlstate(e));
  }
}

/**
 * Aplica, em ordem, os arquivos ainda não aplicados. Uma transação por arquivo, com trava exclusiva
 * e limites de espera. Antes de aplicar QUALQUER coisa confere o histórico: arquivo já aplicado e
 * alterado (ou sumido) é recusado sem nenhum efeito.
 */
export async function executar(c: pg.Client, o: OpcoesExecucao = {}): Promise<ResultadoExecucao> {
  const log = o.log ?? (() => {});
  const lockMs = inteiroPositivo(o.lockTimeoutMs ?? 10_000, 'lock_timeout');
  const stmtMs = inteiroPositivo(o.statementTimeoutMs ?? 120_000, 'statement_timeout');
  const espera = inteiroPositivo(o.esperaTravaMs ?? 60_000, 'espera');
  if (o.remoto) await exigirDestinoRemoto(c, o.remoto);
  else await exigirDestinoLocal(c, o.caminhos);
  const arquivos = lerMigracoes(o.dir ?? DIR_MIGRACOES);
  for (const a of arquivos) exigirSemControleDeTransacao(a);
  const esperouMs = await obterTrava(c, espera);
  const resultado: ResultadoExecucao = { aplicadas: [], puladas: [], esperouMs };
  try {
    await garantirHistorico(c, lockMs, stmtMs);
    const aplicados = await lerHistorico(c);

    for (const [nome, ck] of aplicados) {
      const a = arquivos.find((x) => x.nome === nome);
      if (!a) throw new ErroMigracao('AUSENTE', 'migração aplicada não existe mais na pasta.', nome);
      if (a.checksum !== ck) throw new ErroMigracao('CHECKSUM', 'arquivo já aplicado foi alterado; nada foi feito.', nome);
    }
    const ultimo = [...aplicados.keys()].sort().pop();
    for (const a of arquivos) {
      if (aplicados.has(a.nome)) {
        resultado.puladas.push(a.nome);
        log(`já aplicada ${a.nome}`);
        continue;
      }
      if (ultimo !== undefined && a.nome < ultimo) {
        throw new ErroMigracao('ORDEM', 'arquivo novo com número menor que uma migração já aplicada.', a.nome);
      }
      const ini = Date.now();
      await aplicarArquivo(c, a, lockMs, stmtMs);
      resultado.aplicadas.push(a.nome);
      log(`aplicada ${a.nome} (${Date.now() - ini} ms)`);
    }

    const final = await lerHistorico(c);
    for (const a of arquivos) {
      if (final.get(a.nome) !== a.checksum) throw new ErroMigracao('CONFERENCIA', 'conferência final do histórico falhou.', a.nome);
    }
    return resultado;
  } finally {
    await c.query('SELECT pg_catalog.pg_advisory_unlock($1::int, $2::int)', [...CHAVE_TRAVA]).catch(() => {});
  }
}
