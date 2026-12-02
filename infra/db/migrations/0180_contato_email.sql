-- 0180: contato por telefone OU e-mail (decisão C1 do Rafael, 02/12/2026; contrato v5). A 0100 a 0170 NÃO são alteradas:
-- tudo aqui é ALTER idempotente ou CREATE OR REPLACE. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- O que muda:
--   1. balcao.contato aceita tipo 'telefone' ou 'email'. A cifra cabe um e-mail de até 254 caracteres (17 a 300 bytes).
--      A coluna telefone_hmac mantém o nome e passa a guardar o HMAC do contato de qualquer tipo (feito no BFF).
--   2. interno.contato_gravar ganha p_tipo (a assinatura antiga sai); interno.contato_ler devolve também o tipo.
--   3. api.contato_definir exige "tipo" no corpo; api.contato_revelar devolve o tipo gravado (antes era sempre 'telefone').
-- O contato em claro continua nunca chegando ao banco: cifra AES-GCM com AAD = conta_id|tipo|versão e HMAC no BFF.
-- Mesmas proteções da revelação (A06): consentimento "contato", limite de 20/dia, bloqueio, registro e no-store.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 6)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_contato TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;
GRANT CREATE ON SCHEMA balcao TO balcao_contato;
GRANT USAGE, CREATE ON SCHEMA interno TO balcao_contato;

-- ---------------------------------------------------------------------------
-- 2. Dono balcao_contato: tabela e funções do contato cifrado
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_contato;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'balcao.contato'::regclass AND conname = 'contato_tipo_c1') THEN
    ALTER TABLE balcao.contato DROP CONSTRAINT IF EXISTS contato_tipo_check;
    ALTER TABLE balcao.contato ADD CONSTRAINT contato_tipo_c1 CHECK (tipo IN ('telefone','email'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'balcao.contato'::regclass AND conname = 'contato_cifra_c1') THEN
    ALTER TABLE balcao.contato DROP CONSTRAINT IF EXISTS contato_cifra_check;
    ALTER TABLE balcao.contato ADD CONSTRAINT contato_cifra_c1 CHECK (pg_catalog.octet_length(cifra) BETWEEN 17 AND 300);
  END IF;
END $$;
COMMENT ON COLUMN balcao.contato.telefone_hmac IS 'HMAC do contato (telefone ou e-mail normalizado), feito no BFF com chave própria. Nome mantido da 0112.';

DROP FUNCTION IF EXISTS interno.contato_gravar(uuid, bytea, bytea, smallint, text, smallint, boolean);

-- Grava (ou troca) o contato cifrado. p_habilitar = a pessoa consentiu em mostrar o contato.
CREATE OR REPLACE FUNCTION interno.contato_gravar(p_conta uuid, p_tipo text, p_cifra bytea, p_nonce bytea, p_versao smallint, p_hmac text, p_hmac_versao smallint, p_habilitar boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
BEGIN
  INSERT INTO balcao.contato (conta_id, tipo, cifra, nonce, chave_versao, telefone_hmac, hmac_versao, habilitado_em)
  VALUES (p_conta, p_tipo, p_cifra, p_nonce, p_versao, p_hmac, p_hmac_versao, CASE WHEN p_habilitar THEN pg_catalog.clock_timestamp() ELSE NULL END)
  ON CONFLICT (conta_id) DO UPDATE SET tipo = EXCLUDED.tipo, cifra = EXCLUDED.cifra, nonce = EXCLUDED.nonce, chave_versao = EXCLUDED.chave_versao,
    telefone_hmac = EXCLUDED.telefone_hmac, hmac_versao = EXCLUDED.hmac_versao, habilitado_em = EXCLUDED.habilitado_em;
END $f$;

CREATE OR REPLACE FUNCTION interno.contato_ler(p_conta uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
           'tipo', c.tipo,
           'cifrado', pg_catalog.replace(pg_catalog.encode(c.cifra, 'base64'), pg_catalog.chr(10), ''),
           'nonce', pg_catalog.replace(pg_catalog.encode(c.nonce, 'base64'), pg_catalog.chr(10), ''),
           'versao', c.chave_versao, 'habilitado', c.habilitado_em IS NOT NULL)
    FROM balcao.contato c WHERE c.conta_id = p_conta
$f$;

REVOKE ALL ON FUNCTION interno.contato_gravar(uuid, text, bytea, bytea, smallint, text, smallint, boolean), interno.contato_ler(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION interno.contato_gravar(uuid, text, bytea, bytea, smallint, text, smallint, boolean), interno.contato_ler(uuid) TO balcao_app;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 3. api.contato_definir: igual à 0112, mais o campo "tipo" e a cifra maior (e-mail)
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_app;

CREATE OR REPLACE FUNCTION api.contato_definir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_id uuid; v_tipo text; v_c text; v_n text; v_vc integer; v_h text; v_vh integer; v_cons text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_tipo := p_dados ->> 'tipo'; v_c := p_dados ->> 'cifra'; v_n := p_dados ->> 'nonce'; v_h := p_dados ->> 'hmac'; v_cons := p_dados ->> 'consentimento_versao';
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo NOT IN ('telefone','email')
     OR pg_catalog.jsonb_typeof(p_dados -> 'cifra') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_c, 24, 400)
     OR pg_catalog.jsonb_typeof(p_dados -> 'nonce') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_n, 16, 16)
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave_versao') IS DISTINCT FROM 'number' OR (p_dados ->> 'chave_versao') !~ '^[0-9]{1,4}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'hmac') IS DISTINCT FROM 'string' OR v_h !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'hmac_versao') IS DISTINCT FROM 'number' OR (p_dados ->> 'hmac_versao') !~ '^[0-9]{1,4}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'consentimento_versao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_cons) NOT BETWEEN 1 AND 40 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_vc := (p_dados ->> 'chave_versao')::integer; v_vh := (p_dados ->> 'hmac_versao')::integer;
  IF v_vc NOT BETWEEN 1 AND 32000 OR v_vh NOT BETWEEN 1 AND 32000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF pg_catalog.octet_length(pg_catalog.decode(v_c, 'base64')) NOT BETWEEN 17 AND 300 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'estado' = 'banida' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  IF (v -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  PERFORM 1 FROM balcao.conta WHERE id = v_id FOR UPDATE;
  BEGIN
    PERFORM interno.contato_gravar(v_id, v_tipo, pg_catalog.decode(v_c, 'base64'), pg_catalog.decode(v_n, 'base64'), v_vc::smallint, v_h, v_vh::smallint, true);
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  PERFORM interno.consent_gravar(v_id, 'contato', v_cons, 'aceitou');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('gravado', true));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. api.contato_revelar: igual à 0140; a única mudança é devolver o tipo gravado
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.contato_revelar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v jsonb; v_e jsonb; v_conta uuid; v_id uuid; v_dono uuid; v_ct jsonb; v_n integer; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_ini timestamptz; v_fim timestamptz;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'revelar_contato', false);
  v_conta := (v ->> 'conta_id')::uuid;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF v_e IS NOT NULL AND v_e -> 'corpo' ->> 'codigo' NOT IN ('CONTA_SUSPENSA','CONTA_BANIDA') THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- anúncio que não existe não vira registro (evita encher a tabela)
  IF v_e IS NOT NULL THEN   -- conta suspensa ou banida: negada, mas registrada
    PERFORM interno.revelacao_registrar(v_conta, v_id, 'negada_conta');
    RETURN v_e;
  END IF;

  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_conta, v_dono]) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM balcao.anuncio WHERE id = v_id FOR SHARE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;

  IF v_dono = v_conta THEN
    PERFORM interno.revelacao_registrar(v_conta, v_id, 'negada_proprio');
    RETURN interno.erro(403, 'CASO_PROPRIO');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.anuncio WHERE id = v_id AND estado = 'ativo') OR NOT interno.anuncio_publico(v_id) THEN   -- anuncio_publico exige a conta do vendedor ativa
    PERFORM interno.revelacao_registrar(v_conta, v_id, 'negada_anuncio');
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF interno.bloqueado_entre(v_conta, v_dono) THEN
    PERFORM interno.revelacao_registrar(v_conta, v_id, 'negada_bloqueio');
    RETURN interno.erro(403, 'BLOQUEADO');
  END IF;
  v_ct := interno.contato_ler(v_dono);
  IF v_ct IS NULL OR NOT COALESCE((v_ct ->> 'habilitado')::boolean, false) THEN
    PERFORM interno.revelacao_registrar(v_conta, v_id, 'negada_sem_contato');
    RETURN interno.erro(409, 'SEM_CONTATO');
  END IF;
  v_ini := pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  v_fim := (pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo';
  SELECT pg_catalog.count(*) INTO v_n FROM balcao.revelacao_contato WHERE conta_id = v_conta AND resultado = 'permitida' AND em >= v_ini;
  IF v_n >= interno.cfg('revelacao_limite_dia') THEN
    PERFORM interno.revelacao_registrar(v_conta, v_id, 'negada_limite');
    RETURN interno.erro_429(v_fim);
  END IF;
  PERFORM interno.revelacao_registrar(v_conta, v_id, 'permitida');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', v_dono, 'tipo', v_ct ->> 'tipo', 'cifrado', v_ct ->> 'cifrado', 'nonce', v_ct ->> 'nonce', 'versao', (v_ct ->> 'versao')::integer));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 5. EXECUTE por assinatura (igual à 0140)
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname AS esq
             FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('api','interno') AND pg_catalog.pg_get_userbyid(p.proowner) = 'balcao_app'
              AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.esq = 'api' THEN EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig); END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou os papéis permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
REVOKE CREATE ON SCHEMA balcao FROM balcao_contato;
REVOKE USAGE, CREATE ON SCHEMA interno FROM balcao_contato;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_contato');
END $$;
