/**
 * Prova R2 (plano, seção 18, L0e): papéis, donos e ACL num projeto Supabase VAZIO e DESCARTÁVEL, só com dados fictícios.
 * NUNCA rodar contra produção nem contra o legado: o script exige a ref do projeto de prova e recusa qualquer outra.
 *
 * Usa o executor real (scripts/migrar-nucleo.ts) pelo pooler em modo sessão (IPv4), com TLS conferido pela CA do Supabase.
 * A senha é a do projeto descartável, gerada no PC e guardada fora do Git (D:\Temp\balcao-provas\r2). Não vale para produção:
 * lá a senha é digitada pelo Rafael (seção 14), e o modo remoto do executor continua travado até o L9.
 *
 *   node infra/provas/r2-papeis.ts <ref-do-projeto-de-prova>
 *
 * Grava o resultado (sem segredo) em D:\Temp\balcao-provas\r2\r2-resultado.json e imprime um resumo.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { executar } from '../../scripts/migrar-nucleo.ts';
import type { RemotoConferido } from '../../scripts/lib/remoto.ts';

const DIR = 'D:\\Temp\\balcao-provas\\r2';
const PROJETO_PROVA = 'balcao-provas';
const HOST = 'aws-0-sa-east-1.pooler.supabase.com';
const PAPEIS = ['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor', 'balcao_backup'] as const;
const SUPA = ['anon', 'authenticated', 'service_role'] as const;
const ESQ = `('balcao','interno','api','public')`;

const ref = process.argv[2] ?? '';
if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error('uso: node infra/provas/r2-papeis.ts <ref-do-projeto-de-prova>');
const ligado = JSON.parse(fs.readFileSync(path.join(DIR, 'supabase', '.temp', 'linked-project.json'), 'utf8')) as { ref?: string; name?: string };
if (ligado.ref !== ref || ligado.name !== PROJETO_PROVA) throw new Error(`recusado: a ref não é a do projeto de prova "${PROJETO_PROVA}".`);
const ca = fs.readFileSync(path.join(DIR, 'supabase-ca.crt'), 'utf8');
const senha = fs.readFileSync(path.join(DIR, 'senha-descartavel.txt'), 'utf8').trim();

function cliente(usuario: string, pw: string, app = 'balcao_prova_r2'): pg.Client {
  const c = new pg.Client({
    host: HOST, port: 5432, database: 'postgres', user: `${usuario}.${ref}`, password: pw, application_name: app,
    ssl: { ca, rejectUnauthorized: true, servername: HOST }, connectionTimeoutMillis: 20_000,
  });
  c.on('error', () => {});
  return c;
}
const codigo = (e: unknown) => String((e as { code?: unknown }).code ?? 'FALHA');
async function tenta(c: pg.Client, sql: string, p: unknown[] = []): Promise<{ ok: boolean; code?: string; rows?: unknown[] }> {
  await c.query('BEGIN');
  try {
    const r = (await c.query(sql, p)) as unknown as pg.QueryResult | pg.QueryResult[];
    return { ok: true, rows: (Array.isArray(r) ? r[r.length - 1] : r)?.rows ?? [] };
  } catch (e) {
    return { ok: false, code: codigo(e) };
  } finally {
    await c.query('ROLLBACK').catch(() => {});
  }
}

const res: Record<string, unknown> = { data: new Date().toISOString(), projeto: PROJETO_PROVA, regiao: 'sa-east-1', conexao: 'pooler sessão 5432, TLS com CA do Supabase' };
const falhas: string[] = [];
const conferir = (cond: boolean, msg: string) => { if (!cond) falhas.push(msg); };

const m = cliente('postgres', senha);
await m.connect();
const q = async <T extends pg.QueryResultRow>(sql: string, p: unknown[] = []) => (await m.query<T>(sql, p)).rows;

// 1. Quem é o papel real de migração
res.identidade = (await q(`SELECT current_user, session_user, current_database() AS banco,
  (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS tls_pooler_banco, current_setting('server_version') AS versao,
  (SELECT row_to_json(r) FROM (SELECT rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolinherit, rolcanlogin
     FROM pg_roles WHERE rolname = current_user) r) AS atributos`))[0];
res.membrosDoPostgres = await q(`SELECT r.rolname AS papel, g.rolname AS concedente, a.admin_option, a.inherit_option, a.set_option
  FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles g ON g.oid = a.grantor
  WHERE a.member = 'postgres'::regrole ORDER BY 1`);

// 2. Migração pelo executor real (o mesmo código do db:migrar), duas vezes
const remoto = { p: { banco: 'postgres', usuario: `postgres.${ref}` } } as unknown as RemotoConferido;
const r1 = await executar(m, { remoto, statementTimeoutMs: 600_000 });
const r2 = await executar(m, { remoto, statementTimeoutMs: 600_000 });
res.migracao = { aplicadasNestaRodada: r1.aplicadas, historico: await q(`SELECT nome, aplicada_por FROM interno.historico_migracao ORDER BY 1`), segundaRodada: { aplicadas: r2.aplicadas.length, puladas: r2.puladas.length } };
conferir(r2.aplicadas.length === 0, 'segunda rodada aplicou algo');

// 3. Papéis, donos, membros
res.papeis = await q(`SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls, rolinherit, rolcanlogin
  FROM pg_roles WHERE rolname LIKE 'balcao\\_%' ORDER BY 1`);
for (const p of res.papeis as Record<string, unknown>[]) {
  conferir(!p.rolsuper && !p.rolcreaterole && !p.rolcreatedb && !p.rolreplication && !p.rolbypassrls && !p.rolinherit, `papel ${String(p.rolname)}: atributos fortes`);
  conferir(p.rolcanlogin === (p.rolname === 'balcao_backup'), `papel ${String(p.rolname)}: LOGIN errado`);
}
res.membrosBalcao = await q(`SELECT r.rolname AS papel, m.rolname AS membro, g.rolname AS concedente, a.admin_option, a.inherit_option, a.set_option
  FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member JOIN pg_roles g ON g.oid = a.grantor
  WHERE r.rolname LIKE 'balcao\\_%' OR m.rolname LIKE 'balcao\\_%' ORDER BY 1, 2, 3`);
conferir((res.membrosBalcao as { set_option: boolean; inherit_option: boolean }[]).every((x) => !x.set_option && !x.inherit_option), 'SET/INHERIT temporário sobrou');
res.donosSchemas = await q(`SELECT nspname, pg_get_userbyid(nspowner) AS dono, nspacl::text AS acl FROM pg_namespace WHERE nspname IN ${ESQ} ORDER BY 1`);
res.donosRelacoes = await q(`SELECT pg_get_userbyid(c.relowner) AS dono, n.nspname AS esquema, count(*)::int AS n
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('balcao','interno','api') AND c.relkind IN ('r','p','S','v','m')
  GROUP BY 1, 2 ORDER BY 2, 1`);
res.donosFuncoes = await q(`SELECT pg_get_userbyid(p.proowner) AS dono, n.nspname AS esquema, count(*)::int AS n, count(*) FILTER (WHERE p.prosecdef)::int AS security_definer
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('balcao','interno','api') GROUP BY 1, 2 ORDER BY 2, 1`);
conferir(!(res.donosFuncoes as { dono: string; esquema: string }[]).some((x) => x.esquema === 'api' && x.dono === 'postgres'), 'função de api com dono postgres');

// 4. ACL: nenhuma chave do Supabase alcança tabela; service_role só USAGE em api e EXECUTE só em api; nada para PUBLIC
const acessoTabela = await q<{ papel: string; rel: string }>(`SELECT p.papel, n.nspname || '.' || c.relname AS rel
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, unnest($1::text[]) p(papel)
  WHERE n.nspname IN ('balcao','interno','api') AND c.relkind IN ('r','p','v','m','S')
    AND (CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(p.papel, c.oid, 'USAGE,SELECT,UPDATE')
         ELSE has_table_privilege(p.papel, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') END)`, [SUPA]);
res.acessoTabelaChaves = acessoTabela;
conferir(acessoTabela.length === 0, `chaves do Supabase com acesso a ${acessoTabela.length} relações`);
res.schemasChaves = await q(`SELECT p.papel, n.nspname, has_schema_privilege(p.papel, n.oid, 'USAGE') AS usage, has_schema_privilege(p.papel, n.oid, 'CREATE') AS "create"
  FROM pg_namespace n, unnest($1::text[]) p(papel) WHERE n.nspname IN ('balcao','interno','api') ORDER BY 1, 2`, [SUPA]);
for (const x of res.schemasChaves as { papel: string; nspname: string; usage: boolean; create: boolean }[]) {
  conferir(x.usage === (x.papel === 'service_role' && x.nspname === 'api') && !x.create, `schema ${x.nspname}: ${x.papel} USAGE=${x.usage} CREATE=${x.create}`);
}
const execAberto = await q<{ f: string; quem: string }>(`SELECT n.nspname || '.' || p.proname AS f, q.quem
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace, unnest(ARRAY['anon','authenticated','service_role']) q(quem)
  WHERE n.nspname IN ('balcao','interno','api') AND has_function_privilege(q.quem, p.oid, 'EXECUTE') AND NOT (q.quem = 'service_role' AND n.nspname = 'api')`);
res.executeIndevido = execAberto;
conferir(execAberto.length === 0, `EXECUTE indevido em ${execAberto.length} funções`);
res.rpcsServiceRole = (await q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'api' AND has_function_privilege('service_role', p.oid, 'EXECUTE')`))[0]?.n;
const pub = await q(`SELECT n.nspname || '.' || c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
  WHERE n.nspname IN ('balcao','interno','api') AND a.grantee = 0`);
conferir(pub.length === 0, 'PUBLIC com ACL em relação');
res.semRls = await q(`SELECT n.nspname || '.' || c.relname AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('balcao','interno') AND c.relkind IN ('r','p') AND NOT c.relrowsecurity`);
conferir((res.semRls as unknown[]).length === 0, 'tabela sem RLS');
res.aclPadrao = await q(`SELECT pg_get_userbyid(d.defaclrole) AS dono, d.defaclobjtype AS tipo, coalesce(d.defaclnamespace::regnamespace::text, '*') AS esq,
  CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS quem, a.privilege_type AS priv
  FROM pg_default_acl d, aclexplode(d.defaclacl) a WHERE a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated','service_role') ORDER BY 1, 2, 3, 4`);
res.aclPadraoDeOutrosDonos = (res.aclPadrao as { dono: string }[]).filter((x) => x.dono !== 'postgres' && !x.dono.startsWith('balcao_'));
// Só importa o que vale para objetos NOSSOS: ACL padrão global ('*') ou em balcao/interno/api/public. As do Supabase em storage/graphql/etc. são dele.
const aclPadraoNosso = (res.aclPadrao as { dono: string; esq: string; quem: string }[])
  .filter((x) => (x.dono === 'postgres' || x.dono.startsWith('balcao_')) && ['*', 'balcao', 'interno', 'api', 'public'].includes(x.esq));
res.aclPadraoPostgresEmSchemasDoSupabase = [...new Set((res.aclPadrao as { dono: string; esq: string }[]).filter((x) => x.dono === 'postgres').map((x) => x.esq))];
conferir(aclPadraoNosso.length === 0, `ACL padrão nossa abre para chaves: ${JSON.stringify(aclPadraoNosso)}`);

// 5. Objeto criado depois nasce fechado (em public, onde o Supabase concede por padrão às chaves)
const sonda = await tenta(m, `CREATE TABLE public.sonda_r2 (i int); CREATE FUNCTION public.sonda_r2_f() RETURNS int LANGUAGE sql AS 'SELECT 1';
  SELECT has_table_privilege('anon','public.sonda_r2','SELECT') AS anon_le, has_table_privilege('authenticated','public.sonda_r2','DELETE') AS auth_apaga,
         has_table_privilege('service_role','public.sonda_r2','SELECT') AS srv_le, has_function_privilege('anon','public.sonda_r2_f()','EXECUTE') AS anon_exec`);
res.objetoNovoEmPublic = sonda.ok ? (sonda.rows as unknown[])[0] ?? null : sonda.code;

// 6. Papel real de migração: quem pode conceder cada papel e a autoconcessão do QA
res.autoconcessao = {} as Record<string, unknown>;
for (const alvo of ['balcao_auditor', 'balcao_contato']) {
  (res.autoconcessao as Record<string, unknown>)[alvo] = await tenta(m,
    `GRANT ${alvo} TO postgres WITH SET TRUE GRANTED BY postgres; SET LOCAL ROLE ${alvo}; SELECT current_user AS virou`);
}
res.reduzirPoder = {
  revogarAdminDeSiMesmo: await tenta(m, `REVOKE ADMIN OPTION FOR balcao_auditor FROM postgres`),
  revogarAdminConcedidoPorSupabaseAdmin: await tenta(m, `REVOKE ADMIN OPTION FOR balcao_auditor FROM postgres GRANTED BY supabase_admin`),
  depoisDeRevogarAindaConcede: await tenta(m, `REVOKE ADMIN OPTION FOR balcao_auditor FROM postgres GRANTED BY supabase_admin;
    GRANT balcao_auditor TO postgres WITH SET TRUE GRANTED BY postgres`),
};
res.chavesAlcancamBalcao = await q(`SELECT a.quem, b.papel FROM unnest(ARRAY['anon','authenticated','service_role','authenticator','supabase_admin']) a(quem),
  unnest($1::text[]) b(papel) WHERE (SELECT oid FROM pg_roles WHERE rolname = a.quem) IS NOT NULL
  AND (pg_has_role(a.quem, b.papel, 'SET') OR pg_has_role(a.quem, b.papel, 'USAGE'))`, [PAPEIS]);
conferir((res.chavesAlcancamBalcao as { quem: string }[]).every((x) => x.quem === 'supabase_admin'), 'chave do Supabase alcança papel balcao_*');
res.balcaoAlcancaChaves = await q(`SELECT a.papel, b.quem FROM unnest($1::text[]) a(papel), unnest(ARRAY['anon','authenticated','service_role','authenticator','postgres']) b(quem)
  WHERE pg_has_role(a.papel, b.quem, 'SET') OR pg_has_role(a.papel, b.quem, 'USAGE')`, [PAPEIS]);
conferir((res.balcaoAlcancaChaves as unknown[]).length === 0, 'papel balcao_* alcança outro papel');

// 7. Login real de cada papel (senha temporária só durante o teste; volta ao estado anterior)
async function comoLogin(papel: string, fn: (c: pg.Client) => Promise<unknown>): Promise<unknown> {
  const pw = crypto.randomBytes(18).toString('base64url');
  const ident = m.escapeIdentifier(papel);
  await m.query(`ALTER ROLE ${ident} LOGIN PASSWORD ${m.escapeLiteral(pw)}`);
  // O pooler guarda a senha anterior por alguns segundos (1ª tentativa após a troca dá 28P01): tenta de novo por até 30 s.
  let c = cliente(papel, pw, 'balcao_prova_r2_papel');
  try {
    for (let i = 0; ; i++) {
      try {
        await c.connect();
        break;
      } catch (e) {
        await c.end().catch(() => {});
        if (codigo(e) !== '28P01' || i >= 10) throw e;
        await new Promise((r) => setTimeout(r, 3000));
        c = cliente(papel, pw, 'balcao_prova_r2_papel');
      }
    }
    return await fn(c);
  } catch (e) {
    return { erroConexao: codigo(e) };
  } finally {
    await c.end().catch(() => {});
    await m.query(`ALTER ROLE ${ident} ${papel === 'balcao_backup' ? 'LOGIN' : 'NOLOGIN'} PASSWORD NULL`);
  }
}
const logins: Record<string, unknown> = {};
for (const p of PAPEIS) {
  logins[p] = await comoLogin(p, async (c) => {
    const out: Record<string, unknown> = { usuario: (await c.query('SELECT current_user AS u')).rows[0]?.u };
    for (const alvo of [...PAPEIS, 'postgres', 'service_role', 'authenticator']) {
      if (alvo === p) continue;
      const r = await tenta(c, `SET ROLE ${c.escapeIdentifier(alvo)}`);
      if (r.ok) falhas.push(`${p} assumiu ${alvo}`);
    }
    // Com uma linha fictícia (a transação é sempre desfeita): só o dono (auditor) insere; ninguém altera nem apaga antes do prazo.
    const linha = `INSERT INTO balcao.auditoria (ator_tipo, acao, alvo_tipo) VALUES ('script', 'prova.r_dois', 'prova');`;
    out.auditoriaInserir = await tenta(c, linha);
    out.auditoriaApagar = await tenta(c, `${p === 'balcao_auditor' ? linha : ''} DELETE FROM balcao.auditoria`);
    out.auditoriaAlterar = await tenta(c, `${p === 'balcao_auditor' ? linha : ''} UPDATE balcao.auditoria SET acao = acao`);
    out.auditoriaTruncar = await tenta(c, `${p === 'balcao_auditor' ? linha : ''} TRUNCATE balcao.auditoria`);
    out.contatoLer = await tenta(c, 'SELECT count(*) FROM balcao.contato');
    out.contaEmailLer = await tenta(c, 'SELECT count(*) FROM balcao.conta_email');
    out.contaLer = await tenta(c, 'SELECT count(*) FROM balcao.conta');
    out.authUsersLer = await tenta(c, 'SELECT count(*) FROM auth.users');
    out.authIdentitiesLer = await tenta(c, 'SELECT count(*) FROM auth.identities');
    out.criarEmPublic = await tenta(c, 'CREATE TABLE public.x_r2 (i int)');
    return out;
  });
}
res.logins = logins;
const lg = logins as Record<string, Record<string, { ok: boolean }>>;
for (const p of PAPEIS) {
  conferir(lg[p]?.auditoriaApagar?.ok === false && lg[p]?.auditoriaAlterar?.ok === false && lg[p]?.auditoriaTruncar?.ok === false, `${p} alterou/apagou auditoria`);
  conferir(lg[p]?.auditoriaInserir?.ok === (p === 'balcao_auditor'), `${p}: inserir direto na auditoria = ${String(lg[p]?.auditoriaInserir?.ok)}`);
  conferir(lg[p]?.criarEmPublic?.ok === false, `${p} cria em public`);
}
res.authParaBackup = {
  postgresTemGrantOption: (await q(`SELECT has_table_privilege('postgres', 'auth.users', 'SELECT WITH GRANT OPTION') AS g, has_table_privilege('postgres', 'auth.users', 'SELECT') AS s`))[0],
  concederSelectAuthUsers: await tenta(m, `GRANT SELECT ON auth.users TO balcao_backup; SELECT has_table_privilege('balcao_backup','auth.users','SELECT') AS ok`),
  postgresTemGrantOptionIdentities: (await q(`SELECT has_table_privilege('postgres', 'auth.identities', 'SELECT WITH GRANT OPTION') AS g`))[0],
  concederSelectAuthIdentities: await tenta(m, `GRANT SELECT ON auth.identities TO balcao_backup; SELECT has_table_privilege('balcao_backup','auth.identities','SELECT') AS ok`),
  backupLeIdentitiesHoje: (await q(`SELECT has_table_privilege('balcao_backup', 'auth.identities', 'SELECT') AS ok`))[0],
};

// 8. Troca de senha do papel de migração por SQL (o plano previa pelo painel; aqui se confere se o SQL também pode)
res.trocaDeSenhaPorSql = await tenta(m, `ALTER ROLE postgres PASSWORD ${m.escapeLiteral(crypto.randomBytes(24).toString('base64url'))}`);
res.trocaDeSenhaOutroPapelPrivilegiado = await tenta(m, `ALTER ROLE authenticator PASSWORD ${m.escapeLiteral(crypto.randomBytes(24).toString('base64url'))}`);

await m.end();
res.falhas = falhas;
fs.writeFileSync(path.join(DIR, 'r2-resultado.json'), JSON.stringify(res, null, 2));
console.log(JSON.stringify(res, null, 2));
console.log(falhas.length ? `\nR2 parte 1: ${falhas.length} FALHA(S)` : '\nR2 parte 1: sem falhas');
