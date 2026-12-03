-- R0 (plano, seção 14 e L0e): inventário SOMENTE LEITURA do projeto Supabase existente.
-- Roda com `supabase db query --read-only --remote=<ref> -f infra/provas/r0-inventario.sql`.
-- Nunca lê dados: só versão, nomes, contagens de linhas, permissões, RLS, políticas, extensões e crons.
-- Devolve uma única linha com um JSON.
WITH
esquemas AS (
  SELECT n.nspname AS nome, pg_get_userbyid(n.nspowner) AS dono
    FROM pg_namespace n
   WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
),
tabelas AS (
  SELECT n.nspname AS schema, c.relname AS nome, c.relkind AS tipo, c.relrowsecurity AS rls, c.relforcerowsecurity AS rls_forcada,
         pg_get_userbyid(c.relowner) AS dono,
         (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint AS linhas,
         has_table_privilege('anon', c.oid, 'SELECT') AS anon_le, has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE') AS anon_escreve,
         has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_le, has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE') AS auth_escreve
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r','p')
     AND n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
     AND n.nspname NOT LIKE 'pg\_temp%'
),
funcoes AS (
  SELECT n.nspname AS schema, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS assinatura,
         p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS dono,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_executa
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public','balcao','interno','api')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
),
politicas AS (
  SELECT schemaname AS schema, tablename AS tabela, policyname AS nome, cmd, roles::text AS papeis, permissive
    FROM pg_policies WHERE schemaname NOT IN ('auth','storage','realtime','supabase_functions','vault','graphql','graphql_public','net','cron','extensions','pgsodium','supabase_migrations')
)
SELECT jsonb_pretty(jsonb_build_object(
  'versao_postgres', current_setting('server_version'),
  'banco', current_database(),
  'usuario', current_user,
  'somente_leitura', current_setting('transaction_read_only'),
  'esquemas', (SELECT jsonb_agg(jsonb_build_object('nome', nome, 'dono', dono) ORDER BY nome) FROM esquemas),
  'tabelas_do_projeto', (SELECT jsonb_agg(to_jsonb(t) ORDER BY schema, nome) FROM tabelas t
                          WHERE schema NOT IN ('auth','storage','realtime','supabase_functions','vault','graphql','graphql_public','net','cron','extensions','pgsodium','supabase_migrations','_realtime','_analytics','pgbouncer')),
  'linhas_auth_users', (SELECT linhas FROM tabelas WHERE schema = 'auth' AND nome = 'users'),
  'linhas_storage_objects', (SELECT linhas FROM tabelas WHERE schema = 'storage' AND nome = 'objects'),
  'buckets', (SELECT CASE WHEN to_regclass('storage.buckets') IS NULL THEN NULL
               ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM storage.buckets', false, true, '')))[1]::text::int END),
  'buckets_publicos', (SELECT CASE WHEN to_regclass('storage.buckets') IS NULL THEN NULL
               ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM storage.buckets WHERE public', false, true, '')))[1]::text::int END),
  'tipos', (SELECT jsonb_agg(n.nspname || '.' || t.typname ORDER BY 1) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
             WHERE n.nspname = 'public' AND t.typtype IN ('e','d','c') AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.reltype = t.oid)),
  'funcoes', (SELECT jsonb_agg(to_jsonb(f) ORDER BY schema, assinatura) FROM funcoes f),
  'politicas', (SELECT jsonb_agg(to_jsonb(p) ORDER BY schema, tabela, nome) FROM politicas p),
  'extensoes', (SELECT jsonb_agg(extname || ' ' || extversion ORDER BY extname) FROM pg_extension),
  'migracoes_supabase', (SELECT CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN NULL
                          ELSE (xpath('/row/v/text()', query_to_xml('SELECT string_agg(version, '','' ORDER BY version) AS v FROM supabase_migrations.schema_migrations', false, true, '')))[1]::text END),
  'crons', (SELECT CASE WHEN to_regclass('cron.job') IS NULL THEN NULL
             ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM cron.job', false, true, '')))[1]::text::int END),
  'papeis_balcao', (SELECT jsonb_agg(rolname ORDER BY rolname) FROM pg_roles WHERE rolname LIKE 'balcao\_%')
)) AS inventario;
