import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analisarSql, EXCECOES_ANALISADOR } from '../../../scripts/lib/analisar-sql.ts';
import { ErroMigracao, executar, lerMigracoes } from '../../../scripts/migrar-nucleo.ts';
import { DIR_MIGRACOES_REAIS, conectarAdmin, conectarMigrador, descartarBancos, instantaneo, novoBanco } from './suporte.ts';

const tmps: string[] = [];
function pasta(arquivos: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'balcao-tx-'));
  tmps.push(d);
  for (const [n, t] of Object.entries(arquivos)) fs.writeFileSync(path.join(d, n), t);
  return d;
}

/** Instruções proibidas (forma canônica). Cada uma é testada em 3 formas: original, MAIÚSCULAS e com comentários/espaços antes. */
const PROIBIDAS: readonly string[] = [
  'BEGIN', 'BEGIN ISOLATION LEVEL SERIALIZABLE', 'START TRANSACTION', 'COMMIT', 'COMMIT AND CHAIN', 'END', 'ROLLBACK',
  'ROLLBACK TO SAVEPOINT s1', 'ROLLBACK AND CHAIN', 'ABORT', 'SAVEPOINT s1', 'RELEASE SAVEPOINT s1', 'RELEASE s1',
  "PREPARE TRANSACTION 'abc'", "COMMIT PREPARED 'abc'", "ROLLBACK PREPARED 'abc'",
  'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
  'VACUUM', 'VACUUM FULL public.x', 'CREATE DATABASE outro', 'DROP DATABASE outro', "CREATE TABLESPACE ts LOCATION '/tmp/x'",
  'DROP TABLESPACE ts', "ALTER SYSTEM SET work_mem = '8MB'", 'CREATE INDEX CONCURRENTLY i ON public.x (a)',
  'CREATE UNIQUE INDEX CONCURRENTLY i ON public.x (a)', 'DROP INDEX CONCURRENTLY i', 'REINDEX INDEX CONCURRENTLY i',
  'REINDEX (CONCURRENTLY) TABLE public.x', 'REINDEX DATABASE balcao', 'CALL public.proc()',
];
const variantes = (s: string): string[] => [s, s.toUpperCase(), `  \n\t-- nota\n /* a /* b */ c */ \n  ${s.toLowerCase().replace(/ /g, '  ')}`];

/** Texto aceito: a palavra proibida só aparece em lugares sem efeito. */
const ACEITAS: Record<string, string> = {
  'comentário de linha': '-- commit; rollback; vacuum\nSELECT 1;',
  'comentário de bloco aninhado': '/* commit; /* rollback; */ end; */ SELECT 1;',
  'string': "SELECT 'commit; rollback; begin';",
  'string com aspas dobradas': "SELECT 'it''s; commit; ''begin''';",
  'string E com barra invertida': "SELECT E'a\\'; commit; \\\\' AS x;",
  'string U&': "SELECT U&'commit; rollback' AS x;",
  'identificador entre aspas': 'CREATE TEMP TABLE "commit" ("end" int, "rollback;" int, "a""; commit; b" int);',
  'corpo $$ de DO': "DO $$ BEGIN RAISE NOTICE 'commit'; -- commit\n END; $$;",
  'corpo $tag$ de função': "CREATE FUNCTION pg_temp.f() RETURNS int LANGUAGE plpgsql AS $corpo$ BEGIN /* COMMIT */ RETURN 1; END; $corpo$;",
  'cifrão dentro de $tag$ com outro tag': 'SELECT $a$ $b$ commit; $b$ $a$;',
  'coluna commit_em': 'CREATE TEMP TABLE t1 (commit_em timestamptz, rollback_em int, end_at int);',
  'início de nome parecido': 'CREATE TEMP TABLE t2 (i int);\nSELECT i FROM t2 WHERE i = 1;',
  'CASE ... END dentro da instrução': 'SELECT CASE WHEN true THEN 1 ELSE 2 END;',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY': 'REFRESH MATERIALIZED VIEW CONCURRENTLY public.mv_x;',
  'SET comum': "SET LOCAL lock_timeout = '1s'; SET search_path = public;",
  'parâmetro $1': 'SELECT $1;',
  'vazio e só comentário': ';; -- nada\n;',
};

describe('analisador de SQL (sem banco)', () => {
  it('a lista de exceções é explícita e vazia', () => {
    expect(EXCECOES_ANALISADOR).toEqual([]);
  });

  it.each(PROIBIDAS.flatMap((s) => variantes(s).map((v, i) => [s, i, v] as const)))('recusa %s (forma %i)', (_s, _i, v) => {
    expect(analisarSql(`SELECT 1;\n${v};\nSELECT 2;`).length).toBeGreaterThan(0);
    expect(analisarSql(v).length).toBeGreaterThan(0);
  });

  it('recusa o caso destaque: CREATE TABLE x; COMMIT; CREATE TABLE y;', () => {
    expect(analisarSql('CREATE TABLE x (i int); COMMIT; CREATE TABLE y (i int);').map((x) => x.instrucao)).toEqual(['commit']);
  });

  it('recusa o proibido logo depois de um falso positivo (comentário, string, $$) na mesma linha', () => {
    expect(analisarSql("SELECT 'a'; COMMIT;")).toHaveLength(1);
    expect(analisarSql('SELECT $$x$$; COMMIT;')).toHaveLength(1);
    expect(analisarSql('/* x */ COMMIT')).toHaveLength(1);
    expect(analisarSql('SELECT "a"; ROLLBACK')).toHaveLength(1);
    expect(analisarSql("SELECT E'\\\\'; COMMIT")).toHaveLength(1);
  });

  it.each(Object.entries(ACEITAS))('aceita: %s', (_nome, sql) => {
    expect(analisarSql(sql)).toEqual([]);
  });

  it('na dúvida recusa: comentário, string, identificador ou $$ não fechados, e BEGIN ATOMIC', () => {
    for (const s of ['SELECT 1; /* aberto', "SELECT 'aberta", 'SELECT "aberto', 'SELECT $$ aberto', 'SELECT $t$ x $u$', "SELECT E'a\\'"]) {
      expect(analisarSql(s).length, s).toBeGreaterThan(0);
    }
    expect(analisarSql('CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END;').length).toBeGreaterThan(0);
  });

  it('a 0100 real passa pelo analisador', () => {
    for (const a of lerMigracoes(DIR_MIGRACOES_REAIS)) expect(analisarSql(a.sql), a.nome).toEqual([]);
  });
});

describe('executor: recusa antes de executar, banco idêntico', () => {
  let banco: string;
  let adm: pg.Client;
  let m: pg.Client;
  const base = { '0001_base.sql': 'CREATE TABLE public.tx_base (i int);' };

  beforeAll(async () => {
    banco = await novoBanco();
    adm = await conectarAdmin(banco);
    m = await conectarMigrador(banco);
    await executar(m, { dir: pasta(base) });
  });
  afterAll(async () => {
    await m.end().catch(() => {});
    await adm.end().catch(() => {});
    for (const d of tmps) fs.rmSync(d, { recursive: true, force: true });
    await descartarBancos();
  });

  const recusa = async (sql: string): Promise<void> => {
    const antes = await instantaneo(adm);
    const dir = pasta({ ...base, '0002_x.sql': sql });
    let erro: unknown;
    try {
      await executar(m, { dir });
    } catch (e) {
      erro = e;
    }
    expect(erro).toBeInstanceOf(ErroMigracao);
    expect((erro as ErroMigracao).codigo).toBe('TRANSACAO');
    expect((erro as ErroMigracao).arquivo).toBe('0002_x.sql');
    expect(await instantaneo(adm)).toEqual(antes);
    const t = await adm.query<{ x: string | null; y: string | null }>("SELECT to_regclass('public.tx_x')::text AS x, to_regclass('public.tx_y')::text AS y");
    expect(t.rows[0]).toEqual({ x: null, y: null });
  };

  it('CREATE TABLE x; COMMIT; CREATE TABLE y; é recusado sem criar nada (nem x)', async () => {
    await recusa('CREATE TABLE public.tx_x (i int);\nCOMMIT;\nCREATE TABLE public.tx_y (i int);');
    await recusa('create table public.tx_x (i int);\n  -- fim\n  commit ;\ncreate table public.tx_y (i int);');
  });

  it.each(PROIBIDAS.flatMap((s) => variantes(s).map((v, i) => [s, i, v] as const)))('banco idêntico ao recusar %s (forma %i)', async (_s, _i, v) => {
    await recusa(`CREATE TABLE public.tx_x (i int);\n${v};\nCREATE TABLE public.tx_y (i int);`);
  });

  it('falsos positivos são aplicados de verdade, uma vez, e reaplicar não muda nada', async () => {
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    const m2 = await conectarMigrador(b);
    try {
      const dir = pasta({
        '0001_fp.sql': [
          '-- commit; rollback;',
          '/* begin; /* end; */ vacuum; */',
          'CREATE TABLE public.fp ("commit" int, "end;" int, commit_em timestamptz, rollback_em int);',
          "COMMENT ON TABLE public.fp IS 'commit; rollback; begin; vacuum';",
          "CREATE FUNCTION public.fp_f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN -- COMMIT\n RETURN 1; END; $$;",
          "DO $x$ BEGIN PERFORM 'rollback'; END $x$;",
        ].join('\n'),
      });
      expect((await executar(m2, { dir })).aplicadas).toEqual(['0001_fp.sql']);
      const antes = await instantaneo(a2);
      expect((await executar(m2, { dir })).puladas).toEqual(['0001_fp.sql']);
      expect(await instantaneo(a2)).toEqual(antes);
    } finally {
      await m2.end();
      await a2.end();
    }
  });

  it('a 0100 real continua aplicando e reaplicando sem mudança', async () => {
    const b = await novoBanco();
    const a2 = await conectarAdmin(b);
    const m2 = await conectarMigrador(b);
    try {
      const r1 = await executar(m2, { dir: DIR_MIGRACOES_REAIS });
      expect(r1.aplicadas.length).toBeGreaterThan(0);
      const antes = await instantaneo(a2);
      const r2 = await executar(m2, { dir: DIR_MIGRACOES_REAIS });
      expect(r2.aplicadas).toEqual([]);
      expect(r2.puladas).toEqual(r1.aplicadas);
      expect(await instantaneo(a2)).toEqual(antes);
    } finally {
      await m2.end();
      await a2.end();
    }
  });
});
