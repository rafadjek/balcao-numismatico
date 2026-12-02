import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { inject } from 'vitest';
import { RAIZ_PROJETO } from '../../../scripts/lib/caminhos.ts';
import { criarClienteLocal } from '../../../scripts/lib/conexao.ts';
import { BANCO_TESTE } from '../../../scripts/lib/destino.ts';
import { PAPEIS_BALCAO, abrirAdmin, abrirMigrador, prepararBanco, removerBanco } from '../../../scripts/migrar-ambiente.ts';

export interface ContextoTeste {
  banco: string;
  run: string;
}
declare module 'vitest' {
  interface ProvidedContext {
    ctx: ContextoTeste;
  }
}

export const contexto = (): ContextoTeste => inject('ctx');
export const PAPEIS_SUPABASE = ['anon', 'authenticated', 'service_role'] as const;
export const PAPEIS_APP = [...PAPEIS_SUPABASE, ...PAPEIS_BALCAO] as const;
export const TABELAS_LEGADO = [
  'vendedores', 'grupos_parceiros', 'catalogo_referencia', 'anuncios', 'itens_identificados',
  'historico_precos', 'radar_alertas', 'avaliacoes_p2p', 'sessoes_whatsapp',
] as const;
export const DIR_CONGELADAS = path.join(RAIZ_PROJETO, 'infra', 'supabase', 'migrations');
export const DIR_MIGRACOES_REAIS = path.join(RAIZ_PROJETO, 'infra', 'db', 'migrations');

let contador = 0;
const criados: string[] = [];

/** Banco NOVO (balcao_teste_<run><n>) preparado como o Supabase imitado; removido por quem chamou ou pelo teardown global. */
export async function novoBanco(): Promise<string> {
  const nome = `balcao_teste_${contexto().run}${(++contador).toString(36)}`;
  await prepararBanco(nome);
  criados.push(nome);
  return nome;
}
export async function descartarBancos(): Promise<void> {
  for (const b of criados.splice(0)) await removerBanco(b);
}

export async function conectarAdmin(banco: string): Promise<pg.Client> {
  const c = abrirAdmin(banco);
  await c.connect();
  return c;
}
export async function conectarMigrador(banco: string): Promise<pg.Client> {
  const c = abrirMigrador(banco);
  await c.connect();
  return c;
}

/** Roda um script do projeto como processo real, sem variáveis PG e URLs no ambiente (a menos que `extra` as inclua). */
export function rodarScript(script: string, args: string[], extra: Record<string, string> = {}): Promise<{ codigo: number; saida: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(RAIZ_PROJETO, 'scripts', script), ...args], {
      cwd: RAIZ_PROJETO, env: { ...process.env, ...extra }, windowsHide: true,
    });
    let saida = '';
    p.stdout.on('data', (d: Buffer) => (saida += d.toString()));
    p.stderr.on('data', (d: Buffer) => (saida += d.toString()));
    p.on('error', reject);
    p.on('close', (codigo) => resolve({ codigo: codigo ?? -1, saida }));
  });
}

// ---------------------------------------------------------------------------------------------
// Legado: 001/002 CONGELADAS aplicadas sem alteração no disco. O embedded-postgres não tem a
// extensão "vector": só no TEXTO enviado ao banco de teste, a linha CREATE EXTENSION "vector" sai
// e vector(768) vira bytea (legado fictício equivalente). Os arquivos nunca são editados.
// ---------------------------------------------------------------------------------------------
export function sqlLegado(): { s001: string; s002: string; vectorSubstituido: boolean } {
  const original = fs.readFileSync(path.join(DIR_CONGELADAS, '001_initial_schema.sql'), 'utf8');
  const vector = /"vector"/.test(original);
  const s001 = original.replace(/^CREATE EXTENSION IF NOT EXISTS "vector";\r?\n/m, '').replace(/vector\(768\)/g, 'bytea');
  return { s001, s002: fs.readFileSync(path.join(DIR_CONGELADAS, '002_anuncio_payload.sql'), 'utf8'), vectorSubstituido: vector };
}

export async function semearLegado(m: pg.Client): Promise<void> {
  const { s001, s002 } = sqlLegado();
  await m.query(s001);
  await m.query(s002);
  await m.query(`INSERT INTO public.vendedores (telefone_e164, nome_exibicao, uf) VALUES ('+5500900000001','Vendedor Ficticio A','XX'),('+5500900000002','Vendedor Ficticio B','YY')`);
  await m.query(`INSERT INTO public.grupos_parceiros (whatsapp_group_jid, nome_grupo) VALUES ('grupo-ficticio-1@g.us','Grupo Ficticio')`);
  await m.query(`INSERT INTO public.anuncios (vendedor_id, canal_origem, titulo, phash_imagem_principal, preco_total_centavos, payload)
    SELECT id, 'web_pwa', 'Moeda ficticia 1', 'ph0001', 1000, '{"k":"v"}'::jsonb FROM public.vendedores WHERE telefone_e164 = '+5500900000001'`);
  await m.query(`INSERT INTO public.radar_alertas (usuario_telefone, tipo_alerta, palavra_chave) VALUES ('+5500900000003','peca_especifica','ficticia')`);
  await m.query(`INSERT INTO public.sessoes_whatsapp (telefone_e164) VALUES ('+5500900000004')`);
  await m.query(`INSERT INTO public.avaliacoes_p2p (anuncio_id, vendedor_id, avaliador_telefone, nota)
    SELECT a.id, a.vendedor_id, '+5500900000005', 5 FROM public.anuncios a LIMIT 1`);
}

/** Contagem e hash do conteúdo (como administrador, que ignora RLS) de cada tabela do legado. */
export async function hashesLegado(adm: pg.Client): Promise<Record<string, { n: number; h: string }>> {
  const out: Record<string, { n: number; h: string }> = {};
  for (const t of TABELAS_LEGADO) {
    const r = await adm.query<{ n: number; h: string }>(
      `SELECT count(*)::int AS n, md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public.${t} x`);
    out[t] = r.rows[0] as { n: number; h: string };
  }
  return out;
}

export const sha256Arquivo = (arq: string): string => crypto.createHash('sha256').update(fs.readFileSync(arq)).digest('hex');
/** Hash do blob no commit atual (HEAD): prova que a 001/002 do disco são as do Git. */
export function blobGit(rel: string): { doHead: string; doDisco: string } {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: RAIZ_PROJETO, encoding: 'utf8', windowsHide: true }).trim();
  return { doHead: git('rev-parse', `HEAD:${rel}`), doDisco: git('hash-object', '--', rel) };
}

// ---------------------------------------------------------------------------------------------
// Catálogo: instantâneo comparável (reaplicar não pode mudar nada) e matriz de violações.
// ---------------------------------------------------------------------------------------------
const NAO_EXT = (classe: string, alias: string) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${classe}'::regclass AND d.objid = ${alias}.oid AND d.deptype = 'e')`;
const ESQ = `('balcao','interno','api','public')`;

export async function instantaneo(c: pg.Client): Promise<Record<string, unknown>> {
  const q = async (sql: string) => (await c.query(sql)).rows;
  return {
    papeis: await q(`SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolbypassrls, rolconnlimit, rolpassword IS NULL AS sem_senha
      FROM pg_authid WHERE rolname ~ '^(balcao_|anon$|authenticated$|service_role$|authenticator$)' ORDER BY 1`),
    membros: await q(`SELECT r.rolname AS papel, m.rolname AS membro, g.rolname AS concedente, a.admin_option, a.inherit_option, a.set_option
      FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.grantor
      WHERE r.rolname !~ '^pg_' ORDER BY 1, 2, 3`),
    schemas: await q(`SELECT nspname, pg_get_userbyid(nspowner) AS dono, (SELECT array_agg(i::text ORDER BY i::text) FROM unnest(nspacl) i)::text FROM pg_namespace WHERE nspname IN ${ESQ} ORDER BY 1`),
    relacoes: await q(`SELECT n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner) AS dono, (SELECT array_agg(i::text ORDER BY i::text) FROM unnest(c.relacl) i)::text, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ${ESQ} AND c.relkind IN ('r','p','S','v','m') AND ${NAO_EXT('pg_class', 'c')} ORDER BY 1, 2`),
    colunas: await q(`SELECT c.relname, a.attname, (SELECT array_agg(i::text ORDER BY i::text) FROM unnest(a.attacl) i)::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ${ESQ} AND a.attacl IS NOT NULL ORDER BY 1, 2`),
    funcoes: await q(`SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args, pg_get_userbyid(p.proowner) AS dono, (SELECT array_agg(i::text ORDER BY i::text) FROM unnest(p.proacl) i)::text, p.prosecdef, p.proconfig
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ${ESQ} AND ${NAO_EXT('pg_proc', 'p')} ORDER BY 1, 2, 3`),
    padrao: await q(`SELECT pg_get_userbyid(defaclrole) AS dono, defaclnamespace::regnamespace::text AS esq, defaclobjtype, (SELECT array_agg(i::text ORDER BY i::text) FROM unnest(defaclacl) i)::text FROM pg_default_acl ORDER BY 1, 2, 3`),
    banco: await q(`SELECT pg_get_userbyid(datdba) AS dono, datacl::text FROM pg_database WHERE datname = current_database()`),
    politicas: await q(`SELECT schemaname, tablename, policyname, roles::text FROM pg_policies WHERE schemaname IN ${ESQ} ORDER BY 1, 2, 3`),
    historico: await q(`SELECT nome, checksum, aplicada_em, aplicada_por FROM interno.historico_migracao ORDER BY 1`),
  };
}

const ACESSOS_TABELA = 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';

/** Lista de violações da política da seção 5 neste lote (sem tabelas de negócio). Vazia = tudo certo. */
export async function violacoes(c: pg.Client): Promise<string[]> {
  const v: string[] = [];
  const q = async <T extends pg.QueryResultRow>(sql: string, p: unknown[] = []) => (await c.query<T>(sql, p)).rows;
  const fechados = [...PAPEIS_SUPABASE];
  const todos = [...PAPEIS_APP];

  // schemas do projeto: donos, USAGE esperado e nenhum CREATE para ninguém além do dono
  const usage: Record<string, string[]> = {
    balcao: ['balcao_app', 'balcao_leitura', 'balcao_contato', 'balcao_auditor', 'balcao_backup'],
    interno: ['balcao_app', 'balcao_leitura'],
    api: ['service_role'],
  };
  for (const [s, esperado] of Object.entries(usage)) {
    const dono = (await q<{ d: string }>('SELECT pg_get_userbyid(nspowner) AS d FROM pg_namespace WHERE nspname = $1', [s]))[0]?.d;
    if (dono !== 'balcao_migrador') v.push(`schema ${s}: dono ${String(dono)}`);
    for (const r of todos) {
      const x = (await q<{ u: boolean; cr: boolean }>('SELECT has_schema_privilege($1, $2, \'USAGE\') AS u, has_schema_privilege($1, $2, \'CREATE\') AS cr', [r, s]))[0];
      if (x?.u !== esperado.includes(r)) v.push(`schema ${s}: ${r} USAGE=${String(x?.u)}`);
      if (x?.cr) v.push(`schema ${s}: ${r} tem CREATE`);
    }
    const pub = await q('SELECT 1 FROM pg_namespace n, aclexplode(n.nspacl) a WHERE n.nspname = $1 AND a.grantee = 0', [s]);
    if (pub.length) v.push(`schema ${s}: PUBLIC tem ACL`);
  }
  // relações: nenhum papel da aplicação tem acesso, salvo o previsto para as tabelas de M1 (schema balcao):
  // balcao_app = dono (acesso total pelo dono; o mínimo é conferido em contas.test.ts); balcao_backup = só SELECT (tabelas e, desde a 0170, sequências).
  const rels = await q<{ rel: string; esq: string; oid: number; dono: string; kind: string }>(
    `SELECT n.nspname || '.' || c.relname AS rel, n.nspname AS esq, c.oid::int AS oid, pg_get_userbyid(c.relowner) AS dono, c.relkind AS kind
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ${ESQ} AND c.relkind IN ('r','p','v','m','S') AND ${NAO_EXT('pg_class', 'c')}`);
  for (const r of rels) {
    for (const p of todos) {
      const doBalcao = r.esq === 'balcao';
      if (doBalcao && p === r.dono && (p === 'balcao_app' || p === 'balcao_contato' || p === 'balcao_auditor')) continue; // dono (balcao_contato só da conta_email)
      if (p === 'balcao_leitura' && ['balcao.anuncio', 'balcao.item', 'balcao.foto'].includes(r.rel)) continue; // leitura pública: colunas e linhas conferidas em anuncios.test.ts
      const soLeitura = doBalcao && p === 'balcao_backup' && r.kind !== 'S';
      const acessos = soLeitura ? 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER' : ACESSOS_TABELA;
      const x = (await q<{ t: boolean; k: boolean }>(
        `SELECT CASE WHEN c.relkind = 'S' THEN has_sequence_privilege($1, c.oid, '${doBalcao && p === 'balcao_backup' ? 'USAGE,UPDATE' : 'USAGE,SELECT,UPDATE'}') ELSE has_table_privilege($1, c.oid, '${acessos}') END AS t,
                EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind <> 'S'
                         AND has_column_privilege($1, c.oid, a.attnum, '${soLeitura ? 'INSERT,UPDATE,REFERENCES' : 'SELECT,INSERT,UPDATE,REFERENCES'}')) AS k
           FROM pg_class c WHERE c.oid = $2`, [p, r.oid]))[0];
      if (x?.t || x?.k) v.push(`${r.rel}: ${p} tem acesso`);
    }
  }
  const pubRel = await q<{ rel: string }>(
    `SELECT n.nspname || '.' || c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
      WHERE n.nspname IN ${ESQ} AND a.grantee = 0 AND ${NAO_EXT('pg_class', 'c')}
     UNION ALL SELECT n.nspname || '.' || c.relname || '.' || t.attname FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(t.attacl) a WHERE n.nspname IN ${ESQ} AND a.grantee = 0 AND ${NAO_EXT('pg_class', 'c')}`);
  for (const r of pubRel) v.push(`PUBLIC tem ACL em ${r.rel}`);
  // funções do projeto: sem EXECUTE para PUBLIC, anon e authenticated; service_role só em api (a lista exata é conferida em contas.test.ts)
  const funs = await q<{ f: string }>(
    `SELECT n.nspname || '.' || p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ${ESQ} AND ${NAO_EXT('pg_proc', 'p')} AND (
        EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)
        OR has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
        OR (has_function_privilege('service_role', p.oid, 'EXECUTE') AND n.nspname <> 'api'))`);
  for (const f of funs) v.push(`função ${f.f}: EXECUTE aberto`);
  // ACL padrão: objetos futuros de quem migra e dos papéis dono não podem ir a PUBLIC nem às três chaves
  const padrao = await q<{ dono: string; tipo: string; esq: string; quem: string }>(
    `SELECT pg_get_userbyid(d.defaclrole) AS dono, d.defaclobjtype AS tipo, d.defaclnamespace::regnamespace::text AS esq,
            CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS quem
       FROM pg_default_acl d, aclexplode(d.defaclacl) a WHERE a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY($1)`, [fechados]);
  for (const d of padrao) v.push(`ACL padrão de ${d.dono} (${d.tipo}, ${d.esq}) concede a ${d.quem}`);
  // atributos dos papéis
  const papeis = await q<{ rolname: string; ok: boolean; login: boolean; semSenha: boolean }>(
    `SELECT rolname, NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit) AS ok,
            rolcanlogin AS login, rolpassword IS NULL AS "semSenha" FROM pg_authid WHERE rolname = ANY($1)`, [PAPEIS_BALCAO]);
  if (papeis.length !== 5) v.push(`esperava 5 papéis balcao_*, achei ${papeis.length}`);
  for (const p of papeis) {
    if (!p.ok) v.push(`papel ${p.rolname}: atributos fortes demais`);
    if (p.login !== (p.rolname === 'balcao_backup')) v.push(`papel ${p.rolname}: LOGIN=${String(p.login)}`);
    if (!p.semSenha) v.push(`papel ${p.rolname}: tem senha definida`);
  }
  // nenhuma permissão SET/INHERIT sobre os papéis balcao_*; nenhum papel da aplicação assume outro
  const sobra = await q<{ papel: string; membro: string }>(
    `SELECT r.rolname AS papel, m.rolname AS membro FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member
      WHERE r.rolname LIKE 'balcao\\_%' AND (a.set_option OR a.inherit_option)`);
  for (const s of sobra) v.push(`SET/INHERIT sobrando: ${s.membro} em ${s.papel}`);
  const quem = [...todos, 'authenticator', 'balcao_migrador'];
  for (const a of quem) {
    for (const b of PAPEIS_BALCAO) {
      if (a === b) continue;
      const x = (await q<{ s: boolean; u: boolean }>('SELECT pg_has_role($1, $2, \'SET\') AS s, pg_has_role($1, $2, \'USAGE\') AS u', [a, b]))[0];
      if (x?.s || x?.u) v.push(`${a} alcança ${b} (SET=${String(x.s)}, USAGE=${String(x.u)})`);
    }
  }
  for (const a of todos) {
    for (const b of [...PAPEIS_SUPABASE, 'balcao_migrador']) {
      if (a === b) continue;
      const x = (await q<{ s: boolean }>('SELECT pg_has_role($1, $2, \'SET\') AS s', [a, b]))[0];
      if (x?.s) v.push(`${a} alcança ${b}`);
    }
  }
  // RLS ligada no histórico e em tudo do balcao/interno
  const semRls = await q<{ rel: string }>(
    `SELECT n.nspname || '.' || c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('balcao','interno') AND c.relkind IN ('r','p') AND NOT c.relrowsecurity`);
  for (const r of semRls) v.push(`${r.rel}: RLS desligada`);
  return v;
}

/** Verificação do legado da 001: sem nenhum acesso para PUBLIC, anon, authenticated e service_role, e RLS ligada+forçada. */
export async function violacoesLegado(c: pg.Client): Promise<string[]> {
  const v: string[] = [];
  for (const t of TABELAS_LEGADO) {
    for (const p of PAPEIS_SUPABASE) {
      const x = (await c.query<{ t: boolean; k: boolean }>(
        `SELECT has_table_privilege($1, c.oid, '${ACESSOS_TABELA}') AS t,
                EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                         AND has_column_privilege($1, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')) AS k
           FROM pg_class c WHERE c.oid = to_regclass($2)`, [p, `public.${t}`])).rows[0];
      if (x?.t || x?.k) v.push(`legado ${t}: ${p} tem acesso`);
    }
    const r = (await c.query<{ pub: number; rls: boolean; forcada: boolean }>(
      `SELECT (SELECT count(*)::int FROM aclexplode(c.relacl) a WHERE a.grantee = 0) AS pub, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada
         FROM pg_class c WHERE c.oid = to_regclass($1)`, [`public.${t}`])).rows[0];
    if (!r) v.push(`legado ${t}: ausente`);
    else {
      if (r.pub > 0) v.push(`legado ${t}: PUBLIC tem ACL`);
      if (!r.rls || !r.forcada) v.push(`legado ${t}: RLS ${String(r.rls)}/forçada ${String(r.forcada)}`);
    }
  }
  const seq = (await c.query<{ u: boolean }>(`SELECT has_sequence_privilege('anon', 'public.seq_codigo_anuncio', 'USAGE,SELECT,UPDATE') OR has_sequence_privilege('authenticated', 'public.seq_codigo_anuncio', 'USAGE,SELECT,UPDATE') OR has_sequence_privilege('service_role', 'public.seq_codigo_anuncio', 'USAGE,SELECT,UPDATE') AS u`)).rows[0];
  if (seq?.u) v.push('legado seq_codigo_anuncio: acesso aberto');
  const fn = (await c.query<{ u: boolean }>(`SELECT has_function_privilege('anon', 'public.fn_anuncios_tsv_update()', 'EXECUTE') OR has_function_privilege('authenticated', 'public.fn_anuncios_tsv_update()', 'EXECUTE') OR has_function_privilege('service_role', 'public.fn_anuncios_tsv_update()', 'EXECUTE') AS u`)).rows[0];
  if (fn?.u) v.push('legado fn_anuncios_tsv_update: EXECUTE aberto');
  return v;
}

/** Executa `sql` como `papel` (via SET ROLE do administrador) numa transação sempre desfeita. */
export async function comoPapel(adm: pg.Client, papel: string, sql: string, p: unknown[] = []): Promise<{ ok: boolean; code?: string }> {
  await adm.query('BEGIN');
  try {
    await adm.query(`SET LOCAL ROLE ${adm.escapeIdentifier(papel)}`);
    await adm.query(sql, p);
    return { ok: true };
  } catch (e) {
    return { ok: false, code: (e as { code?: string }).code };
  } finally {
    await adm.query('ROLLBACK');
  }
}

/**
 * Conecta de verdade como `papel`: LOGIN e senha aleatória só durante a chamada; ao fim volta a NOLOGIN
 * (balcao_backup e authenticator voltam a LOGIN) sem senha, como estavam.
 */
export async function comoLogin<T>(adm: pg.Client, banco: string, papel: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const senha = crypto.randomBytes(18).toString('base64url');
  const ident = adm.escapeIdentifier(papel);
  await adm.query(`ALTER ROLE ${ident} LOGIN PASSWORD ${adm.escapeLiteral(senha)}`);
  const c = criarClienteLocal({ banco, usuario: papel, senha, regras: { banco: BANCO_TESTE }, applicationName: 'balcao_teste_papel' });
  try {
    await c.connect();
    return await fn(c);
  } finally {
    await c.end().catch(() => {});
    await adm.query(`ALTER ROLE ${ident} ${papel === 'balcao_backup' || papel === 'authenticator' ? 'LOGIN' : 'NOLOGIN'} PASSWORD NULL`);
  }
}

/**
 * Abre `n` conexões REAIS como `papel` (LOGIN e senha aleatória só enquanto estiverem abertas).
 * `fechar()` encerra todas e devolve o papel a NOLOGIN sem senha.
 */
export async function abrirLogins(adm: pg.Client, banco: string, papel: string, n: number): Promise<{ clientes: pg.Client[]; fechar: () => Promise<void> }> {
  const senha = crypto.randomBytes(18).toString('base64url');
  const ident = adm.escapeIdentifier(papel);
  await adm.query(`ALTER ROLE ${ident} LOGIN PASSWORD ${adm.escapeLiteral(senha)}`);
  const clientes: pg.Client[] = [];
  try {
    for (let i = 0; i < n; i++) {
      const c = criarClienteLocal({ banco, usuario: papel, senha, regras: { banco: BANCO_TESTE }, applicationName: 'balcao_teste_papel' });
      await c.connect();
      clientes.push(c);
    }
  } catch (e) {
    await Promise.all(clientes.map((c) => c.end().catch(() => {})));
    await adm.query(`ALTER ROLE ${ident} NOLOGIN PASSWORD NULL`);
    throw e;
  }
  return {
    clientes,
    fechar: async () => {
      await Promise.all(clientes.map((c) => c.end().catch(() => {})));
      await adm.query(`ALTER ROLE ${ident} NOLOGIN PASSWORD NULL`);
    },
  };
}
