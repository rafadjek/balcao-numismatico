import type pg from 'pg';
import { caminhos } from './lib/caminhos.ts';
import { BANCO_TESTE } from './lib/destino.ts';
import { HOST_LOCAL, lerEstado } from './lib/estado.ts';
import { ErroRecusa } from './lib/guarda.ts';
import { exigirDestinoRemoto, type RemotoConferido } from './lib/remoto.ts';

const ESQUEMAS = ['balcao', 'interno', 'api', 'public'];
const PAPEIS = ['anon', 'authenticated', 'service_role', 'balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor', 'balcao_backup'];

export interface Inventario {
  versao: string;
  banco: string;
  schemas: { nome: string; dono: string }[];
  tabelas: { schema: string; nome: string; linhas: number; rls: boolean; forcada: boolean; dono: string }[];
  tipos: { schema: string; nome: string }[];
  funcoes: { schema: string; assinatura: string; dono: string; definer: boolean; searchPathFechado: boolean }[];
  historico: { nome: string; checksum: string; aplicadaEm: string; aplicadaPor: string }[] | null;
  privilegios: { papel: string; schemas: string[]; tabelasComAcesso: number; funcoesExecutaveis: number; publicoNasTabelas: number }[];
  adminOption: { papel: string; membro: string; admin: boolean; set: boolean; inherit: boolean }[];
}

/** Só o servidor local registrado, só banco balcao_teste_*, e como o admin local: nada de URL, host ou senha vindos de fora. */
export async function exigirBancoLocal(c: pg.Client): Promise<void> {
  const r = await c.query<{ banco: string; addr: string | null; porta: number | null }>(
    'SELECT current_database() AS banco, host(inet_server_addr()) AS addr, inet_server_port() AS porta',
  );
  const x = r.rows[0];
  const estado = lerEstado(caminhos());
  if (!x || !estado || !BANCO_TESTE.test(x.banco) || x.addr !== HOST_LOCAL || x.porta !== estado.porta) {
    throw new ErroRecusa('o inventário só roda no banco local de teste.');
  }
}

/** Coleta em transação READ ONLY. Nunca lê o conteúdo das linhas: só contagens. */
export async function emSomenteLeitura<T>(c: pg.Client, fn: () => Promise<T>): Promise<T> {
  await c.query('BEGIN READ ONLY');
  try {
    return await fn();
  } finally {
    await c.query('ROLLBACK').catch(() => {});
  }
}

export async function coletar(c: pg.Client, remoto?: RemotoConferido): Promise<Inventario> {
  if (remoto) await exigirDestinoRemoto(c, remoto);
  else await exigirBancoLocal(c);
  return emSomenteLeitura(c, () => coletarDentro(c));
}

async function coletarDentro(c: pg.Client): Promise<Inventario> {
  {
    await c.query("SET LOCAL statement_timeout = '30s'");
    const q = async <T extends object>(sql: string, p: unknown[] = []): Promise<T[]> => (await c.query<T & pg.QueryResultRow>(sql, p)).rows;
    const versao = (await q<{ v: string }>('SELECT current_setting(\'server_version\') AS v'))[0]?.v ?? '?';
    const banco = (await q<{ b: string }>('SELECT current_database() AS b'))[0]?.b ?? '?';
    const schemas = await q<{ nome: string; dono: string }>(
      'SELECT nspname AS nome, pg_get_userbyid(nspowner) AS dono FROM pg_namespace WHERE nspname = ANY($1) ORDER BY 1', [ESQUEMAS]);
    const tabs = await q<{ schema: string; nome: string; rls: boolean; forcada: boolean; dono: string }>(
      `SELECT n.nspname AS schema, c.relname AS nome, c.relrowsecurity AS rls, c.relforcerowsecurity AS forcada, pg_get_userbyid(c.relowner) AS dono
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1) AND c.relkind IN ('r','p')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
        ORDER BY 1, 2`, [ESQUEMAS]);
    const tabelas: Inventario['tabelas'] = [];
    for (const t of tabs) {
      const n = (await q<{ n: string }>(`SELECT count(*)::text AS n FROM ${c.escapeIdentifier(t.schema)}.${c.escapeIdentifier(t.nome)}`))[0]?.n ?? '0';
      tabelas.push({ ...t, linhas: Number(n) });
    }
    const tipos = await q<{ schema: string; nome: string }>(
      `SELECT n.nspname AS schema, t.typname AS nome FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = ANY($1) AND t.typtype IN ('e','d')
        ORDER BY 1, 2`, [ESQUEMAS]);
    const funcoes = await q<Inventario['funcoes'][number]>(
      `SELECT n.nspname AS schema, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS assinatura,
              pg_get_userbyid(p.proowner) AS dono, p.prosecdef AS definer,
              COALESCE(p.proconfig @> ARRAY['search_path='''''] OR p.proconfig @> ARRAY['search_path=""'], false) AS "searchPathFechado"
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1) AND p.prokind IN ('f','p')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        ORDER BY 1, 2`, [ESQUEMAS]);
    let historico: Inventario['historico'] = null;
    if ((await q<{ ok: boolean }>("SELECT to_regclass('interno.historico_migracao') IS NOT NULL AS ok"))[0]?.ok) {
      historico = (await q<{ nome: string; checksum: string; aplicada_em: Date; aplicada_por: string }>(
        'SELECT nome, checksum, aplicada_em, aplicada_por FROM interno.historico_migracao ORDER BY nome'))
        .map((h) => ({ nome: h.nome, checksum: h.checksum, aplicadaEm: h.aplicada_em.toISOString(), aplicadaPor: h.aplicada_por }));
    }
    const privilegios: Inventario['privilegios'] = [];
    for (const papel of PAPEIS) {
      const existe = (await q('SELECT 1 FROM pg_roles WHERE rolname = $1', [papel])).length > 0;
      if (!existe) continue;
      const linha = (await q<{ esq: string[]; tabs: number; funs: number }>(
        `SELECT COALESCE((SELECT array_agg(s.nspname || ':' || CASE WHEN has_schema_privilege($1, s.oid, 'CREATE') THEN 'USAGE+CREATE' ELSE 'USAGE' END ORDER BY s.nspname)
                            FROM pg_namespace s WHERE s.nspname = ANY($2) AND has_schema_privilege($1, s.oid, 'USAGE')), '{}') AS esq,
                (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = ANY($2) AND c.relkind IN ('r','p','v','m')
                    AND (has_table_privilege($1, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                         OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                                      AND has_column_privilege($1, c.oid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')))
                    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')) AS tabs,
                (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = ANY($2) AND has_function_privilege($1, p.oid, 'EXECUTE')
                    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')) AS funs`,
        [papel, ESQUEMAS]))[0];
      privilegios.push({ papel, schemas: linha?.esq ?? [], tabelasComAcesso: linha?.tabs ?? 0, funcoesExecutaveis: linha?.funs ?? 0, publicoNasTabelas: 0 });
    }
    const pub = (await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
        WHERE n.nspname = ANY($1) AND c.relkind IN ('r','p','v','m','S') AND a.grantee = 0
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`, [ESQUEMAS]))[0]?.n ?? 0;
    privilegios.push({ papel: 'PUBLIC', schemas: [], tabelasComAcesso: pub, funcoesExecutaveis: 0, publicoNasTabelas: pub });
    const adminOption = await q<Inventario['adminOption'][number]>(
      `SELECT r.rolname AS papel, m.rolname AS membro, a.admin_option AS admin, a.set_option AS "set", a.inherit_option AS inherit
         FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member
        WHERE r.rolname LIKE 'balcao\\_%' ORDER BY 1, 2`);
    return { versao, banco, schemas, tabelas, tipos, funcoes, historico, privilegios, adminOption };
  }
}

export function formatar(inv: Inventario): string[] {
  const l: string[] = [];
  l.push(`Inventário do banco local de teste ${inv.banco} (PostgreSQL ${inv.versao}). Só leitura; nenhum valor de linha é lido.`);
  l.push(`Schemas: ${inv.schemas.map((s) => `${s.nome} (dono ${s.dono})`).join(', ') || '(nenhum)'}`);
  l.push(`Tabelas (${inv.tabelas.length}):`);
  for (const t of inv.tabelas) l.push(`  ${t.schema}.${t.nome}: ${t.linhas} linha(s), RLS ${t.rls ? 'ligada' : 'DESLIGADA'}${t.forcada ? '+forçada' : ''}, dono ${t.dono}`);
  l.push(`Tipos (${inv.tipos.length}): ${inv.tipos.map((t) => `${t.schema}.${t.nome}`).join(', ') || '(nenhum)'}`);
  l.push(`Funções do projeto (${inv.funcoes.length}):`);
  for (const f of inv.funcoes) l.push(`  ${f.schema}.${f.assinatura}: dono ${f.dono}${f.definer ? ', SECURITY DEFINER' : ''}${f.searchPathFechado ? ', search_path vazio' : ''}`);
  if (inv.historico === null) l.push('Histórico de migração: tabela ainda não existe.');
  else {
    l.push(`Histórico de migração (${inv.historico.length}):`);
    for (const h of inv.historico) l.push(`  ${h.nome}: sha256 ${h.checksum.slice(0, 12)}…, em ${h.aplicadaEm}, por ${h.aplicadaPor}`);
  }
  l.push('Privilégios por papel (contagens):');
  for (const p of inv.privilegios) {
    l.push(p.papel === 'PUBLIC'
      ? `  PUBLIC: ${p.publicoNasTabelas} relação(ões) com ACL para PUBLIC`
      : `  ${p.papel}: schemas [${p.schemas.join(', ') || 'nenhum'}], ${p.tabelasComAcesso} tabela(s) acessível(is), ${p.funcoesExecutaveis} função(ões) executável(is)`);
  }
  const admins = inv.adminOption.filter((a) => a.admin);
  if (admins.length === 0) l.push('ADMIN OPTION sobre papéis balcao_*: nenhum encontrado.');
  else {
    l.push(`RISCO CONHECIDO (NÃO RESOLVIDO): ${admins.length} concessão(ões) de ADMIN OPTION sobre papéis balcao_*:`);
    for (const a of admins) l.push(`  ${a.membro} tem ADMIN OPTION em ${a.papel} (SET ${a.set ? 'ATIVO' : 'inativo'}, INHERIT ${a.inherit ? 'ATIVO' : 'inativo'})`);
    l.push('  Com ele, a credencial de migração pode conceder SET a si mesma e assumir balcao_auditor/balcao_contato (plano, seções 5 e 14).');
  }
  return l;
}
