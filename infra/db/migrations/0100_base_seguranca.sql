-- 0100: base de segurança do Balcão (L1d). Sem tabelas de negócio e sem valores de limite (isso é de L2+).
--
-- Quem executa: o papel de migração (LOGIN, CREATEROLE, sem superusuário), pelo executor
-- (scripts/migrar.ts), que abre a transação, trava, grava interno.historico_migracao e confere.
-- Este arquivo não controla transação. Pode ser reaplicado sem mudar o catálogo.
-- O schema interno e a tabela interno.historico_migracao nascem no executor; aqui só se fecha o acesso.
--
-- Limite conhecido (plano, seção 5): o papel de migração mantém o ADMIN OPTION sobre os papéis
-- que criou. A remoção das permissões temporárias SET/INHERIT abaixo NÃO remove esse direito.

-- ---------------------------------------------------------------------------
-- 1. O ambiente precisa ter a base do Supabase (anon, authenticated, service_role)
-- ---------------------------------------------------------------------------
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      RAISE EXCEPTION 'papel % ausente: o banco não tem a base do Supabase', r USING ERRCODE = 'undefined_object';
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Os cinco papéis da aplicação. Só balcao_backup tem LOGIN, e nenhum tem senha definida aqui.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', r);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'balcao_backup') THEN
    CREATE ROLE balcao_backup LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  -- Se algum já existia, os atributos precisam estar certos; não se corrige em silêncio.
  FOR r IN
    SELECT rolname FROM pg_catalog.pg_roles
     WHERE rolname IN ('balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor', 'balcao_backup')
       AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit
            OR rolcanlogin <> (rolname = 'balcao_backup'))
  LOOP
    RAISE EXCEPTION 'papel % existe com atributos diferentes dos esperados', r USING ERRCODE = 'invalid_parameter_value';
  END LOOP;
  -- Permissão TEMPORÁRIA (removida no fim): ajustar ACL padrão em nome dos papéis dono.
  FOREACH r IN ARRAY ARRAY['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor', 'balcao_backup'] LOOP
    EXECUTE pg_catalog.format('GRANT %I TO CURRENT_USER WITH INHERIT TRUE, SET TRUE', r);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Permissões padrão (objetos FUTUROS) nascem fechadas: PUBLIC e as três chaves do Supabase
-- ---------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TYPES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SCHEMAS FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor'] LOOP
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role', r);
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role', r);
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role', r);
    EXECUTE pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TYPES FROM PUBLIC, anon, authenticated, service_role', r);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Schemas: balcao (tabelas), interno (auxiliares) e api (RPC; só ele fica exposto)
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS balcao;
CREATE SCHEMA IF NOT EXISTS interno;
CREATE SCHEMA IF NOT EXISTS api;

REVOKE ALL ON SCHEMA balcao, interno, api FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA balcao, interno FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao, interno FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA balcao, interno, api FROM PUBLIC, anon, authenticated, service_role;

-- service_role (BFF): só USAGE em api; EXECUTE por assinatura virá com as funções (L2+).
GRANT USAGE ON SCHEMA api TO service_role;
GRANT USAGE ON SCHEMA balcao TO balcao_app, balcao_leitura, balcao_contato, balcao_auditor, balcao_backup;
GRANT USAGE ON SCHEMA interno TO balcao_app, balcao_leitura;

-- ---------------------------------------------------------------------------
-- 5. Histórico de migração: sem acesso para ninguém além do dono (papel de migração)
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF pg_catalog.to_regclass('interno.historico_migracao') IS NOT NULL THEN
    REVOKE ALL ON TABLE interno.historico_migracao FROM PUBLIC, anon, authenticated, service_role,
      balcao_leitura, balcao_app, balcao_contato, balcao_auditor, balcao_backup;
    ALTER TABLE interno.historico_migracao ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Legado da 001/002 em public: só se existir. Fecha o acesso e liga RLS. Não altera linhas.
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text; cols text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vendedores', 'grupos_parceiros', 'catalogo_referencia', 'anuncios', 'itens_identificados',
                           'historico_precos', 'radar_alertas', 'avaliacoes_p2p', 'sessoes_whatsapp'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relname = t AND c.relkind IN ('r', 'p')) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
      SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ') INTO cols
        FROM pg_catalog.pg_attribute a WHERE a.attrelid = pg_catalog.format('public.%I', t)::regclass AND a.attnum > 0 AND NOT a.attisdropped;
      IF cols IS NOT NULL THEN
        EXECUTE pg_catalog.format('REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', cols, t);
      END IF;
      EXECUTE pg_catalog.format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE pg_catalog.format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
  IF pg_catalog.to_regclass('public.seq_codigo_anuncio') IS NOT NULL THEN
    REVOKE ALL ON SEQUENCE public.seq_codigo_anuncio FROM PUBLIC, anon, authenticated, service_role;
  END IF;
  IF pg_catalog.to_regprocedure('public.fn_anuncios_tsv_update()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.fn_anuncios_tsv_update() FROM PUBLIC, anon, authenticated, service_role;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Remove as permissões TEMPORÁRIAS (SET/INHERIT). O ADMIN OPTION de quem criou os papéis permanece.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['balcao_leitura', 'balcao_app', 'balcao_contato', 'balcao_auditor', 'balcao_backup'] LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', r);
  END LOOP;
END $$;
