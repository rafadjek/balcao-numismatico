-- 0111: complemento da camada de contas (L2B1b). A 0110 já foi aplicada e NÃO é alterada.
-- Traz: e-mail CIFRADO da conta (o banco nunca vê o e-mail em claro), dados da conta para montar a
-- sessão, revisão do cadastro, versões vigentes dos textos legais, limites de envio de e-mail e a
-- classificação sem efeito colateral da recuperação.
--
-- Quem executa: o papel de migração, pelo executor (que abre a transação). Sem controle de transação aqui.
-- Pode ser reaplicada sem mudar o catálogo nem os dados. Nenhuma função devolve erro por RAISE: o
-- envelope é {status, corpo}, como na 0110.
-- Dono do e-mail cifrado: balcao_contato (como o contato). Só funções desse papel leem ou gravam a tabela.
-- Plano: seções 4, 9 e 10.1.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 9)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_contato TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;
GRANT CREATE ON SCHEMA balcao TO balcao_contato;
GRANT USAGE, CREATE ON SCHEMA interno TO balcao_contato;

-- ---------------------------------------------------------------------------
-- 2. Dono balcao_contato: e-mail cifrado e as três funções que o tocam
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_contato;

-- AES-256-GCM feito no BFF (AAD = conta_id|email|versão). Aqui só bytes. Sem FK: a linha pode nascer
-- antes da conta (durante a conclusão do cadastro).
CREATE TABLE IF NOT EXISTS balcao.conta_email (
  conta_id uuid PRIMARY KEY,
  email_cifrado bytea NOT NULL CHECK (pg_catalog.octet_length(email_cifrado) BETWEEN 17 AND 1024),
  nonce bytea NOT NULL CHECK (pg_catalog.octet_length(nonce) = 12),
  chave_versao smallint NOT NULL CHECK (chave_versao >= 1),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE balcao.conta_email ENABLE ROW LEVEL SECURITY;
ALTER TABLE balcao.conta_email FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE balcao.conta_email FROM PUBLIC, anon, authenticated, service_role, balcao_app, balcao_leitura, balcao_auditor;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE balcao.conta_email TO balcao_contato;
GRANT SELECT ON TABLE balcao.conta_email TO balcao_backup;
DROP POLICY IF EXISTS contato_all ON balcao.conta_email;
CREATE POLICY contato_all ON balcao.conta_email FOR ALL TO balcao_contato USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS backup_sel ON balcao.conta_email;
CREATE POLICY backup_sel ON balcao.conta_email FOR SELECT TO balcao_backup USING (true);

-- Nunca sobrescreve: devolve false se já havia linha (troca de e-mail é outro caminho, da L2B1c).
CREATE OR REPLACE FUNCTION interno.email_gravar(p_conta uuid, p_cifrado bytea, p_nonce bytea, p_versao smallint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  INSERT INTO balcao.conta_email (conta_id, email_cifrado, nonce, chave_versao) VALUES (p_conta, p_cifrado, p_nonce, p_versao)
  ON CONFLICT (conta_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $f$;

CREATE OR REPLACE FUNCTION interno.email_ler(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
           'cifrado', pg_catalog.replace(pg_catalog.encode(e.email_cifrado, 'base64'), pg_catalog.chr(10), ''),
           'nonce', pg_catalog.replace(pg_catalog.encode(e.nonce, 'base64'), pg_catalog.chr(10), ''),
           'versao', e.chave_versao)
    FROM balcao.conta_email e WHERE e.conta_id = p_conta
$f$;

CREATE OR REPLACE FUNCTION interno.email_apagar(p_conta uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  DELETE FROM balcao.conta_email WHERE conta_id = p_conta;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $f$;

REVOKE ALL ON FUNCTION interno.email_gravar(uuid, bytea, bytea, smallint), interno.email_ler(uuid), interno.email_apagar(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION interno.email_gravar(uuid, bytea, bytea, smallint), interno.email_ler(uuid), interno.email_apagar(uuid) TO balcao_app;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 3. Dono balcao_app: config nova, tabelas e funções
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_app;

-- Mesma função da 0110 com as chaves novas (a CHECK da tabela config chama esta função pelo nome).
CREATE OR REPLACE FUNCTION interno.config_valida(p_chave text, p_valor jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE
    WHEN p_valor IS NULL OR pg_catalog.jsonb_typeof(p_valor) IS DISTINCT FROM 'number' OR (p_valor #>> '{}') !~ '^[0-9]{1,9}$' THEN false
    ELSE CASE p_chave
      WHEN 'login_janela_s'        THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'login_limite_par'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'login_limite_conta'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'login_limite_ip'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100000
      WHEN 'login_teto_min_par'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'login_teto_min_ip'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'reaut_janela_s'        THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'reaut_limite'          THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'reaut_teto_min'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'indef_janela_s'        THEN (p_valor #>> '{}')::bigint BETWEEN 10 AND 600
      WHEN 'indef_retry_max_s'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 600
      WHEN 'cadastro_janela_s'     THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'cadastro_limite_ip'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'cadastro_validade_dias' THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 90
      WHEN 'cadastro_trava_s'      THEN (p_valor #>> '{}')::bigint BETWEEN 30 AND 3600
      WHEN 'sessao_ociosa_dias'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 90
      WHEN 'sessao_total_dias'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 365
      WHEN 'sessao_uso_min'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1440
      WHEN 'sessao_restrita_min'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 120
      WHEN 'reaut_validade_min'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 120
      WHEN 'email_dest_limite'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      WHEN 'email_dest_janela_s'   THEN (p_valor #>> '{}')::bigint BETWEEN 3600 AND 604800
      WHEN 'email_rec_ip_limite'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'email_rec_ip_janela_s' THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'email_teto_dia'        THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 1000000
      WHEN 'email_teto_janela_s'   THEN (p_valor #>> '{}')::bigint BETWEEN 3600 AND 604800
      WHEN 'email_cadastro_pct'    THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 100
      WHEN 'email_canal_degradado' THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 1
      ELSE false
    END
  END
$f$;

CREATE TABLE IF NOT EXISTS balcao.texto_legal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tipo text NOT NULL CHECK (tipo IN ('termos','privacidade')),
  versao text NOT NULL CHECK (pg_catalog.char_length(versao) BETWEEN 1 AND 40),
  vigente_desde timestamptz NOT NULL,
  conteudo_sha256 text NOT NULL CHECK (conteudo_sha256 ~ '^[0-9a-f]{64}$'),
  a_validar_juridicamente boolean NOT NULL DEFAULT true,
  UNIQUE (tipo, versao)
);

-- Eventos de envio de e-mail (uma linha por vaga). Reserva não volta, mesmo se o resultado for incerto.
CREATE TABLE IF NOT EXISTS balcao.email_evento (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grupo uuid NOT NULL,
  classe text NOT NULL CHECK (classe IN ('cadastro','recuperacao','reenvio')),
  ip_hmac text NOT NULL CHECK (ip_hmac ~ '^[0-9a-f]{64}$'),
  dest_hmac text NOT NULL CHECK (dest_hmac ~ '^[0-9a-f]{64}$'),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS email_evento_dest ON balcao.email_evento (dest_hmac, em);
CREATE INDEX IF NOT EXISTS email_evento_ip ON balcao.email_evento (ip_hmac, classe, em);
CREATE INDEX IF NOT EXISTS email_evento_em ON balcao.email_evento (em);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['texto_legal','email_evento'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM balcao_app', t);
    EXECUTE pg_catalog.format('GRANT SELECT, INSERT ON TABLE balcao.%I TO balcao_app', t);
  END LOOP;
  -- sequências das colunas identity: ACL explícita (fechada), igual à que a 0110 produz ao ser reaplicada
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;
END $$;

-- Valores iniciais. email_teto_dia = 0: até a cota de SMTP ser confirmada o envio fica fechado (plano 9).
INSERT INTO balcao.config (chave, valor) VALUES
  ('email_dest_limite', '3'), ('email_dest_janela_s', '86400'),
  ('email_rec_ip_limite', '5'), ('email_rec_ip_janela_s', '3600'),
  ('email_teto_dia', '0'), ('email_teto_janela_s', '86400'), ('email_cadastro_pct', '70'),
  ('email_canal_degradado', '0')
ON CONFLICT (chave) DO NOTHING;

-- Versão inicial dos textos: RASCUNHO, a validar juridicamente. O conteúdo vem na L2B1c; aqui só o hash do rascunho.
INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256, a_validar_juridicamente) VALUES
  ('termos', 'rascunho-1', TIMESTAMPTZ '2026-01-01 00:00:00+00', interno.hash64('balcao:termos:rascunho-1'), true),
  ('privacidade', 'rascunho-1', TIMESTAMPTZ '2026-01-01 00:00:00+00', interno.hash64('balcao:privacidade:rascunho-1'), true)
ON CONFLICT (tipo, versao) DO NOTHING;

CREATE OR REPLACE FUNCTION interno.b64_valido(p_texto text, p_min integer, p_max integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT COALESCE(p_texto ~ '^[A-Za-z0-9+/]+={0,2}$' AND pg_catalog.char_length(p_texto) % 4 = 0
                  AND pg_catalog.char_length(p_texto) BETWEEN p_min AND p_max, false)
$f$;

-- Sessão normal (ou restrita, com dados.escopo) + dados da conta + e-mail CIFRADO. O BFF decifra.
CREATE OR REPLACE FUNCTION api.sessao_conta(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; c record; v_escopo text := 'normal';
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'escopo' THEN
    v_escopo := p_dados ->> 'escopo';
    IF pg_catalog.jsonb_typeof(p_dados -> 'escopo') IS DISTINCT FROM 'string' OR v_escopo NOT IN ('normal','cadastro','recuperacao') THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY[v_escopo]);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v -> 'conta_id' = 'null'::jsonb THEN RETURN interno.resp(200, v || pg_catalog.jsonb_build_object('conta', NULL)); END IF;
  SELECT * INTO c FROM balcao.conta WHERE id = (v ->> 'conta_id')::uuid;
  IF NOT FOUND THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  RETURN interno.resp(200, v || pg_catalog.jsonb_build_object('conta', pg_catalog.jsonb_build_object(
    'id', c.id, 'nome', c.nome, 'uf', c.uf, 'estado', c.estado,
    'email_confirmado', c.email_confirmado_em IS NOT NULL, 'email', interno.email_ler(c.id))));
END $f$;

-- Dados para a pessoa revisar depois do link: nome e UF do cadastro pendente (escopo cadastro) ou nulos (recuperação).
CREATE OR REPLACE FUNCTION api.revisao_cadastro(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; k record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, false, ARRAY['cadastro','recuperacao']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'escopo' = 'cadastro' THEN
    SELECT * INTO k FROM balcao.cadastro_pendente WHERE auth_user_id = (v ->> 'auth_user_id')::uuid;
    IF NOT FOUND OR k.estado NOT IN ('pendente','concluindo') THEN RETURN interno.erro(409, 'CADASTRO_EXPIRADO'); END IF;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('escopo', 'cadastro', 'expira_em', v -> 'expira_em', 'nome', k.nome, 'uf', k.uf));
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('escopo', 'recuperacao', 'expira_em', v -> 'expira_em', 'nome', NULL, 'uf', NULL));
END $f$;

-- Versões vigentes (a mais recente já em vigor de cada tipo).
CREATE OR REPLACE FUNCTION api.versoes_vigentes(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_t text; v_p text; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT versao INTO v_t FROM balcao.texto_legal WHERE tipo = 'termos' AND vigente_desde <= v_agora ORDER BY vigente_desde DESC, id DESC LIMIT 1;
  SELECT versao INTO v_p FROM balcao.texto_legal WHERE tipo = 'privacidade' AND vigente_desde <= v_agora ORDER BY vigente_desde DESC, id DESC LIMIT 1;
  IF v_t IS NULL OR v_p IS NULL THEN RETURN interno.erro(503, 'INDISPONIVEL'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('termos', v_t, 'privacidade', v_p));
END $f$;

-- Limites de envio (plano 9). Tudo ou nada, ANTES do Auth e sem consultar se a conta existe.
-- Ordem das travas: teto global, IP, destinatário. Canal degradado e teto global: 503 igual para qualquer e-mail,
-- sem reservar. Limite por IP (só recuperação) ou por destinatário (todas as classes): 429.
CREATE OR REPLACE FUNCTION api.reservar_email(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_classe text; v_dest text; v_ip text; v_vagas integer := 1; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_g uuid := pg_catalog.gen_random_uuid(); v_teto integer; v_lim_cad integer; v_jt interval; v_jd interval; v_ji interval;
  v_lim integer; n integer; v_ref timestamptz; i integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, true) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_classe := p_dados ->> 'classe'; v_dest := p_dados ->> 'email_hmac'; v_ip := p_ctx ->> 'ip_hmac';
  IF pg_catalog.jsonb_typeof(p_dados -> 'classe') IS DISTINCT FROM 'string' OR v_classe NOT IN ('cadastro','recuperacao','reenvio')
     OR pg_catalog.jsonb_typeof(p_dados -> 'email_hmac') IS DISTINCT FROM 'string' OR v_dest !~ '^[0-9a-f]{64}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_dados ? 'vagas' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'vagas') IS DISTINCT FROM 'number' OR (p_dados ->> 'vagas') !~ '^[12]$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_vagas := (p_dados ->> 'vagas')::integer;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email_global', 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email_ip:' || v_ip, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('email_dest:' || v_dest, 0));

  IF interno.cfg('email_canal_degradado') = 1 THEN RETURN interno.erro(503, 'EMAIL_INDISPONIVEL'); END IF;

  v_teto := interno.cfg('email_teto_dia'); v_jt := interno.cfg('email_teto_janela_s') * interval '1 second';
  v_lim_cad := (v_teto::bigint * interno.cfg('email_cadastro_pct') / 100)::integer;
  SELECT pg_catalog.count(*) INTO n FROM balcao.email_evento WHERE em > v_agora - v_jt;
  IF n + v_vagas > v_teto THEN RETURN interno.erro(503, 'EMAIL_INDISPONIVEL'); END IF;
  IF v_classe IN ('cadastro','reenvio') THEN
    SELECT pg_catalog.count(*) INTO n FROM balcao.email_evento WHERE classe IN ('cadastro','reenvio') AND em > v_agora - v_jt;
    IF n + v_vagas > v_lim_cad THEN RETURN interno.erro(503, 'EMAIL_INDISPONIVEL'); END IF;
  END IF;

  IF v_classe = 'recuperacao' THEN
    v_ji := interno.cfg('email_rec_ip_janela_s') * interval '1 second'; v_lim := interno.cfg('email_rec_ip_limite');
    SELECT pg_catalog.count(*) INTO n FROM balcao.email_evento WHERE classe = 'recuperacao' AND ip_hmac = v_ip AND em > v_agora - v_ji;
    IF n + v_vagas > v_lim THEN
      SELECT em INTO v_ref FROM balcao.email_evento WHERE classe = 'recuperacao' AND ip_hmac = v_ip AND em > v_agora - v_ji
       ORDER BY em OFFSET (n + v_vagas - v_lim - 1) LIMIT 1;
      RETURN interno.erro_429(v_ref + v_ji);
    END IF;
  END IF;

  v_jd := interno.cfg('email_dest_janela_s') * interval '1 second'; v_lim := interno.cfg('email_dest_limite');
  SELECT pg_catalog.count(*) INTO n FROM balcao.email_evento WHERE dest_hmac = v_dest AND em > v_agora - v_jd;
  IF n + v_vagas > v_lim THEN
    SELECT em INTO v_ref FROM balcao.email_evento WHERE dest_hmac = v_dest AND em > v_agora - v_jd
     ORDER BY em OFFSET (n + v_vagas - v_lim - 1) LIMIT 1;
    RETURN interno.erro_429(v_ref + v_jd);
  END IF;

  -- PONTO_EMAIL
  FOR i IN 1 .. v_vagas LOOP
    INSERT INTO balcao.email_evento (grupo, classe, ip_hmac, dest_hmac, em) VALUES (v_g, v_classe, v_ip, v_dest, v_agora);
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('reserva', v_g));
END $f$;

-- Classifica sem criar linha nem gastar limite. Pendente: devolve ids para o BFF reenviar o convite.
CREATE OR REPLACE FUNCTION api.caso_recuperacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_email text; c record; k record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_email := p_dados ->> 'email_hmac';
  IF pg_catalog.jsonb_typeof(p_dados -> 'email_hmac') IS DISTINCT FROM 'string' OR v_email !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT id, estado INTO c FROM balcao.conta WHERE email_hmac = v_email;
  IF FOUND AND c.estado IN ('ativa','suspensa','banida') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'concluida', 'auth_user_id', c.id));
  END IF;
  SELECT id, auth_user_id INTO k FROM balcao.cadastro_pendente
   WHERE email_hmac = v_email AND estado IN ('convidando','pendente','concluindo') AND expira_em > pg_catalog.clock_timestamp();
  IF FOUND THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'pendente', 'cadastro_id', k.id, 'auth_user_id', k.auth_user_id));
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'inexistente'));
END $f$;

-- Grava o e-mail cifrado do cadastro em conclusão (sessão de escopo cadastro). Nunca sobrescreve.
CREATE OR REPLACE FUNCTION api.gravar_email_cifrado(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; k record; v_c text; v_n text; v_v integer; v_gravou boolean;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_c := p_dados ->> 'email_cifrado'; v_n := p_dados ->> 'nonce';
  IF pg_catalog.jsonb_typeof(p_dados -> 'email_cifrado') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_c, 24, 1400)
     OR pg_catalog.jsonb_typeof(p_dados -> 'nonce') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_n, 16, 16)
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave_versao') IS DISTINCT FROM 'number' OR (p_dados ->> 'chave_versao') !~ '^[0-9]{1,4}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_v := (p_dados ->> 'chave_versao')::integer;
  IF v_v NOT BETWEEN 1 AND 32000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, false, ARRAY['cadastro']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  SELECT * INTO k FROM balcao.cadastro_pendente WHERE auth_user_id = (v ->> 'auth_user_id')::uuid;
  IF NOT FOUND OR k.estado NOT IN ('concluindo','concluido') THEN RETURN interno.erro(409, 'CADASTRO_EXPIRADO'); END IF;
  v_gravou := interno.email_gravar(k.auth_user_id, pg_catalog.decode(v_c, 'base64'), pg_catalog.decode(v_n, 'base64'), v_v::smallint);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('gravado', v_gravou));
END $f$;

-- Exclusão: o e-mail cifrado e o HMAC somem. Só conta já em exclusão (o fluxo completo é da L6B).
CREATE OR REPLACE FUNCTION api.apagar_email_conta(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid; c record; v_apagou boolean;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  BEGIN v_id := (p_dados ->> 'conta_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO c FROM balcao.conta WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF c.estado NOT IN ('excluindo','excluida') THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  v_apagou := interno.email_apagar(v_id);
  UPDATE balcao.conta SET email_hmac = NULL WHERE id = v_id;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('apagado', v_apagou));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE por assinatura (funções de api do dono balcao_app) e fechamento do resto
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

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 5. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou os papéis permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
REVOKE CREATE ON SCHEMA balcao FROM balcao_contato;
REVOKE USAGE, CREATE ON SCHEMA interno FROM balcao_contato;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_contato');
END $$;
