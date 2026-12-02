-- 0112: contato cifrado, consentimentos em tabela própria, textos legais, conta (leitura e edição), troca de e-mail,
-- limite do /auth/confirmar e canal de e-mail degradado (L2B1c). As 0110 e 0111 já foram aplicadas e NÃO são alteradas.
--
-- Quem executa: o papel de migração, pelo executor (que abre a transação). Sem controle de transação aqui.
-- Pode ser reaplicada sem mudar o catálogo nem os dados. Nenhuma função devolve erro por RAISE: o envelope é {status, corpo}.
-- Dono do telefone cifrado: balcao_contato (só funções dele leem a tabela). O telefone em claro nunca chega ao banco:
-- a cifra (AES-256-GCM, AAD = conta_id|telefone|versão) e o HMAC (chave separada) são feitos no BFF.
-- Funções que ESTA migração recria (comportamento mantido, só acréscimos):
--   api.iniciar_conclusao (aceita as versões aceitas na conclusão), api.concluir_cadastro (grava os aceites em
--   balcao.consentimento) e api.reservar_email (também recusa quando o canal de e-mail está aberto/degradado).
-- Plano: seções 5, 6.1, 9, 10.1 e 12.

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
-- 2. Dono balcao_contato: telefone cifrado e as funções que o tocam
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_contato;

-- Sem FK (como conta_email): o banco só vê bytes e o HMAC. Nunca em visão, lista ou log.
CREATE TABLE IF NOT EXISTS balcao.contato (
  conta_id uuid PRIMARY KEY,
  tipo text NOT NULL DEFAULT 'telefone' CHECK (tipo = 'telefone'),
  cifra bytea NOT NULL CHECK (pg_catalog.octet_length(cifra) BETWEEN 17 AND 256),
  nonce bytea NOT NULL UNIQUE CHECK (pg_catalog.octet_length(nonce) = 12),
  chave_versao smallint NOT NULL CHECK (chave_versao >= 1),
  telefone_hmac text NOT NULL CHECK (telefone_hmac ~ '^[0-9a-f]{64}$'),
  hmac_versao smallint NOT NULL CHECK (hmac_versao >= 1),
  habilitado_em timestamptz
);
CREATE INDEX IF NOT EXISTS contato_hmac ON balcao.contato (telefone_hmac);
ALTER TABLE balcao.contato ENABLE ROW LEVEL SECURITY;
ALTER TABLE balcao.contato FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE balcao.contato FROM PUBLIC, anon, authenticated, service_role, balcao_app, balcao_leitura, balcao_auditor;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE balcao.contato TO balcao_contato;
GRANT SELECT ON TABLE balcao.contato TO balcao_backup;
DROP POLICY IF EXISTS contato_all ON balcao.contato;
CREATE POLICY contato_all ON balcao.contato FOR ALL TO balcao_contato USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS backup_sel ON balcao.contato;
CREATE POLICY backup_sel ON balcao.contato FOR SELECT TO balcao_backup USING (true);

-- Grava (ou troca) o telefone cifrado. p_habilitar = a pessoa consentiu em mostrar o contato.
CREATE OR REPLACE FUNCTION interno.contato_gravar(p_conta uuid, p_cifra bytea, p_nonce bytea, p_versao smallint, p_hmac text, p_hmac_versao smallint, p_habilitar boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
BEGIN
  INSERT INTO balcao.contato (conta_id, cifra, nonce, chave_versao, telefone_hmac, hmac_versao, habilitado_em)
  VALUES (p_conta, p_cifra, p_nonce, p_versao, p_hmac, p_hmac_versao, CASE WHEN p_habilitar THEN pg_catalog.clock_timestamp() ELSE NULL END)
  ON CONFLICT (conta_id) DO UPDATE SET cifra = EXCLUDED.cifra, nonce = EXCLUDED.nonce, chave_versao = EXCLUDED.chave_versao,
    telefone_hmac = EXCLUDED.telefone_hmac, hmac_versao = EXCLUDED.hmac_versao, habilitado_em = EXCLUDED.habilitado_em;
END $f$;

CREATE OR REPLACE FUNCTION interno.contato_ler(p_conta uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
           'cifrado', pg_catalog.replace(pg_catalog.encode(c.cifra, 'base64'), pg_catalog.chr(10), ''),
           'nonce', pg_catalog.replace(pg_catalog.encode(c.nonce, 'base64'), pg_catalog.chr(10), ''),
           'versao', c.chave_versao, 'habilitado', c.habilitado_em IS NOT NULL)
    FROM balcao.contato c WHERE c.conta_id = p_conta
$f$;

CREATE OR REPLACE FUNCTION interno.contato_habilitar(p_conta uuid, p_habilitar boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  UPDATE balcao.contato SET habilitado_em = CASE WHEN p_habilitar THEN pg_catalog.clock_timestamp() ELSE NULL END WHERE conta_id = p_conta;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $f$;

CREATE OR REPLACE FUNCTION interno.contato_apagar(p_conta uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  DELETE FROM balcao.contato WHERE conta_id = p_conta;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $f$;

-- Troca do e-mail cifrado (a 0111 só grava a primeira vez).
CREATE OR REPLACE FUNCTION interno.email_trocar(p_conta uuid, p_cifrado bytea, p_nonce bytea, p_versao smallint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  UPDATE balcao.conta_email SET email_cifrado = p_cifrado, nonce = p_nonce, chave_versao = p_versao WHERE conta_id = p_conta;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $f$;

REVOKE ALL ON FUNCTION interno.contato_gravar(uuid, bytea, bytea, smallint, text, smallint, boolean), interno.contato_ler(uuid),
  interno.contato_habilitar(uuid, boolean), interno.contato_apagar(uuid), interno.email_trocar(uuid, bytea, bytea, smallint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION interno.contato_gravar(uuid, bytea, bytea, smallint, text, smallint, boolean), interno.contato_ler(uuid),
  interno.contato_habilitar(uuid, boolean), interno.contato_apagar(uuid), interno.email_trocar(uuid, bytea, bytea, smallint) TO balcao_app;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 3. Dono balcao_app: config, tabelas e funções
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_app;

-- Mesma função da 0111 com as chaves novas (a CHECK da tabela config chama esta função pelo nome).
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
      WHEN 'confirmar_janela_s'    THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'confirmar_limite_ip'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'troca_email_horas'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 168
      WHEN 'canal_email_aberto_s'  THEN (p_valor #>> '{}')::bigint BETWEEN 30 AND 86400
      ELSE false
    END
  END
$f$;

-- O /auth/confirmar passa a ter limite por IP (10 por 15 min): nova ação em limite_evento.
ALTER TABLE balcao.limite_evento DROP CONSTRAINT IF EXISTS limite_evento_acao_check;
ALTER TABLE balcao.limite_evento ADD CONSTRAINT limite_evento_acao_check
  CHECK (acao IN ('login_ip','login_conta','login_par','reaut_conta','cadastro_ip','confirmar_ip'));

-- REFERENCES na conta só durante a criação das FKs (a 0110 o retirou do próprio dono); removido logo depois.
GRANT REFERENCES ON TABLE balcao.conta TO balcao_app;

-- Consentimentos: só acréscimo (a aplicação só tem SELECT e INSERT). Histórico por conta, tipo e data.
CREATE TABLE IF NOT EXISTS balcao.consentimento (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  tipo text NOT NULL CHECK (tipo IN ('termos','privacidade','contato')),
  versao text NOT NULL CHECK (pg_catalog.char_length(versao) BETWEEN 1 AND 40),
  acao text NOT NULL CHECK (acao IN ('aceitou','revogou')),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS consentimento_conta ON balcao.consentimento (conta_id, tipo, criado_em DESC);

-- Troca de e-mail pendente: uma por conta. Só guarda o HMAC do endereço novo (nunca o e-mail em claro).
CREATE TABLE IF NOT EXISTS balcao.troca_email (
  conta_id uuid PRIMARY KEY REFERENCES balcao.conta (id),
  novo_hmac text NOT NULL CHECK (novo_hmac ~ '^[0-9a-f]{64}$'),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expira_em timestamptz NOT NULL
);

-- Estado dos canais (plano 6.1). O de e-mail vira "degradado" por tempo limitado quando o envio falha.
CREATE TABLE IF NOT EXISTS balcao.canal (
  nome text PRIMARY KEY CHECK (nome ~ '^[a-z_]{1,40}$'),
  ligado boolean NOT NULL DEFAULT false,
  estado text NOT NULL DEFAULT 'desligado' CHECK (estado IN ('desligado','ok','degradado')),
  falhas integer NOT NULL DEFAULT 0 CHECK (falhas >= 0),
  aberto_ate timestamptz,
  ultima_checagem timestamptz,
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  chip_confirmado_em timestamptz
);

-- Diário de supressões (plano 12): aqui só as revogações de consentimento. Só UUID, nunca dado pessoal.
CREATE TABLE IF NOT EXISTS balcao.supressao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tipo text NOT NULL CHECK (tipo IN ('exclusao','foto','anuncio','consentimento','sair')),
  referencia text NOT NULL CHECK (referencia ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64})$'),
  efeito text NOT NULL CHECK (pg_catalog.char_length(efeito) BETWEEN 1 AND 80),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  exportado_em timestamptz
);
CREATE INDEX IF NOT EXISTS supressao_exportar ON balcao.supressao (exportado_em, em);

REVOKE REFERENCES ON TABLE balcao.conta FROM balcao_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['consentimento','troca_email','canal','supressao'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM balcao_app', t);
  END LOOP;
  GRANT SELECT, INSERT ON TABLE balcao.consentimento TO balcao_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE balcao.troca_email TO balcao_app;
  GRANT SELECT, INSERT, UPDATE ON TABLE balcao.canal TO balcao_app;
  GRANT SELECT, INSERT ON TABLE balcao.supressao TO balcao_app;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;
END $$;

INSERT INTO balcao.config (chave, valor) VALUES
  ('confirmar_janela_s', '900'), ('confirmar_limite_ip', '10'), ('troca_email_horas', '24'), ('canal_email_aberto_s', '300')
ON CONFLICT (chave) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Funções internas (sem EXECUTE para ninguém além do dono)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.canal_email_aberto()
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS
$f$ SELECT EXISTS (SELECT 1 FROM balcao.canal WHERE nome = 'email' AND estado = 'degradado' AND aberto_ate > pg_catalog.clock_timestamp()) $f$;

CREATE OR REPLACE FUNCTION interno.consent_ultimo(p_conta uuid, p_tipo text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object('acao', c.acao, 'versao', c.versao) FROM balcao.consentimento c
   WHERE c.conta_id = p_conta AND c.tipo = p_tipo ORDER BY c.criado_em DESC, c.id DESC LIMIT 1
$f$;

-- Grava o aceite/revogação se mudar o estado. Repetir o mesmo estado não duplica. Revogar entra no diário de supressões.
CREATE OR REPLACE FUNCTION interno.consent_gravar(p_conta uuid, p_tipo text, p_versao text, p_acao text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE u jsonb := interno.consent_ultimo(p_conta, p_tipo);
BEGIN
  IF p_acao = 'aceitou' AND u ->> 'acao' = 'aceitou' AND u ->> 'versao' = p_versao THEN RETURN false; END IF;
  IF p_acao = 'revogou' AND (u IS NULL OR u ->> 'acao' = 'revogou') THEN RETURN false; END IF;
  INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao) VALUES (p_conta, p_tipo, p_versao, p_acao);
  IF p_acao = 'revogou' THEN
    INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('consentimento', p_conta::text, 'revogou:' || p_tipo);
  END IF;
  RETURN true;
END $f$;

CREATE OR REPLACE FUNCTION interno.consent_lista(p_conta uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tipo', x.tipo, 'versao', x.versao, 'acao', x.acao, 'em', interno.iso(x.criado_em))
                                       ORDER BY x.criado_em DESC, x.id DESC), '[]'::jsonb)
    FROM (SELECT * FROM balcao.consentimento WHERE conta_id = p_conta ORDER BY criado_em DESC, id DESC LIMIT 200) x
$f$;

-- Dados da própria conta para o BFF montar ContaPropria. E-mail e telefone saem CIFRADOS: o BFF decifra.
CREATE OR REPLACE FUNCTION interno.conta_json(p_conta uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf, 'cidade', c.cidade, 'estado', c.estado,
           'email_confirmado', c.email_confirmado_em IS NOT NULL, 'criada_em', interno.iso(c.criada_em),
           'email', interno.email_ler(c.id), 'contato', interno.contato_ler(c.id))
    FROM balcao.conta c WHERE c.id = p_conta
$f$;

-- Mesma função da 0111; a única mudança é a checagem do canal aberto (canal_email_aberto).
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

  IF interno.cfg('email_canal_degradado') = 1 OR interno.canal_email_aberto() THEN RETURN interno.erro(503, 'EMAIL_INDISPONIVEL'); END IF;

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

-- Mesma função da 0110; a única mudança são as versões aceitas (opcionais).
CREATE OR REPLACE FUNCTION api.iniciar_conclusao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_s jsonb; k record; v_nome text; v_uf text; v_agora timestamptz := pg_catalog.clock_timestamp(); v_op uuid; v_trava timestamptz; v_vt text; v_vp text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_nome := pg_catalog.btrim(p_dados ->> 'nome'); v_uf := p_dados ->> 'uf';
  IF pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_nome) NOT BETWEEN 2 AND 60
     OR pg_catalog.jsonb_typeof(p_dados -> 'uf') IS DISTINCT FROM 'string'
     OR v_uf <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'])
     OR p_dados -> 'aceite' IS DISTINCT FROM 'true'::jsonb OR p_dados -> 'maioridade' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  -- versões aceitas AGORA (opcionais; o BFF as confere com as vigentes). Devem existir em texto_legal.
  IF p_dados ? 'versao_termos' OR p_dados ? 'versao_privacidade' THEN
    v_vt := p_dados ->> 'versao_termos'; v_vp := p_dados ->> 'versao_privacidade';
    IF pg_catalog.jsonb_typeof(p_dados -> 'versao_termos') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_vt) NOT BETWEEN 1 AND 40
       OR pg_catalog.jsonb_typeof(p_dados -> 'versao_privacidade') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_vp) NOT BETWEEN 1 AND 40
       OR NOT EXISTS (SELECT 1 FROM balcao.texto_legal WHERE tipo = 'termos' AND versao = v_vt)
       OR NOT EXISTS (SELECT 1 FROM balcao.texto_legal WHERE tipo = 'privacidade' AND versao = v_vp) THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END IF;
  v_s := interno.sessao_resolver(p_sessao_hash, false, ARRAY['cadastro']);
  IF v_s IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  SELECT * INTO k FROM balcao.cadastro_pendente WHERE auth_user_id = (v_s ->> 'auth_user_id')::uuid FOR UPDATE;
  IF NOT FOUND OR k.estado IN ('expirando','limpo','convidando') THEN RETURN interno.erro(409, 'CADASTRO_EXPIRADO'); END IF;
  IF k.estado = 'concluido' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('ja_concluido', true)); END IF;
  IF EXISTS (SELECT 1 FROM balcao.conta WHERE id = k.auth_user_id) THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  IF k.estado = 'concluindo' AND k.trava_ate > v_agora THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('operacao_id', k.operacao_id, 'trava_ate', interno.iso(k.trava_ate)));
  END IF;
  IF k.expira_em <= v_agora THEN RETURN interno.erro(409, 'CADASTRO_EXPIRADO'); END IF;
  v_op := pg_catalog.gen_random_uuid(); v_trava := v_agora + interno.cfg('cadastro_trava_s') * interval '1 second';
  UPDATE balcao.cadastro_pendente SET estado = 'concluindo', operacao_id = v_op, trava_ate = v_trava, nome = v_nome, uf = v_uf,
         versao_termos = COALESCE(v_vt, versao_termos), versao_privacidade = COALESCE(v_vp, versao_privacidade) WHERE id = k.id;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('operacao_id', v_op, 'trava_ate', interno.iso(v_trava)));
END $f$;

-- Mesma função da 0110; a única mudança é gravar os aceites em balcao.consentimento.
CREATE OR REPLACE FUNCTION api.concluir_cadastro(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_s jsonb; k record; c record; v_op uuid; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  BEGIN v_op := (p_dados ->> 'operacao_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_op IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_s := interno.sessao_resolver(p_sessao_hash, false, ARRAY['cadastro']);
  IF v_s IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  SELECT * INTO k FROM balcao.cadastro_pendente WHERE auth_user_id = (v_s ->> 'auth_user_id')::uuid FOR UPDATE;
  IF NOT FOUND OR k.estado IN ('expirando','limpo','convidando','pendente') THEN RETURN interno.erro(409, 'CADASTRO_EXPIRADO'); END IF;
  IF k.estado = 'concluido' THEN
    SELECT * INTO c FROM balcao.conta WHERE id = k.auth_user_id;
    IF NOT FOUND THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta', pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf, 'estado', c.estado), 'ja_concluido', true));
  END IF;
  -- estado concluindo
  IF k.operacao_id IS DISTINCT FROM v_op THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  IF k.trava_ate <= v_agora THEN
    RETURN interno.erro(409, CASE WHEN k.expira_em <= v_agora THEN 'CADASTRO_EXPIRADO' ELSE 'CONFLITO' END);
  END IF;
  BEGIN
    INSERT INTO balcao.conta (id, email_hmac, nome, uf, estado, email_confirmado_em, criada_em)
    VALUES (k.auth_user_id, k.email_hmac, k.nome, k.uf, 'ativa', v_agora, v_agora) RETURNING * INTO c;
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  -- aceites de termos e privacidade (versão e data) na MESMA transação que cria a conta
  PERFORM interno.consent_gravar(c.id, 'termos', k.versao_termos, 'aceitou');
  PERFORM interno.consent_gravar(c.id, 'privacidade', k.versao_privacidade, 'aceitou');
  UPDATE balcao.cadastro_pendente SET estado = 'concluido', email_hmac = NULL, nome = NULL, uf = NULL, versao_termos = NULL,
         versao_privacidade = NULL, operacao_id = NULL, trava_ate = NULL WHERE id = k.id;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('conta', pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf, 'estado', c.estado)));
END $f$;

-- ---------------------------------------------------------------------------
-- 5. RPCs novas
-- ---------------------------------------------------------------------------
-- Texto legal vigente (só tipo e versão; o conteúdo de rascunho vive no BFF e é marcado "a validar juridicamente").
CREATE OR REPLACE FUNCTION api.texto_vigente(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_tipo text; t record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_tipo := p_dados ->> 'tipo';
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT versao, vigente_desde, a_validar_juridicamente INTO t FROM balcao.texto_legal
   WHERE tipo = v_tipo AND vigente_desde <= pg_catalog.clock_timestamp() ORDER BY vigente_desde DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', v_tipo, 'versao', t.versao,
    'vigente_desde', pg_catalog.to_char(t.vigente_desde AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 'a_validar', t.a_validar_juridicamente));
END $f$;

CREATE OR REPLACE FUNCTION api.conta_ler(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  RETURN interno.resp(200, interno.conta_json((v ->> 'conta_id')::uuid));
END $f$;

-- Nome, UF e cidade. O filtro de texto público (A14/A37) roda no BFF; aqui ficam os limites e o estado da conta.
CREATE OR REPLACE FUNCTION api.conta_atualizar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; k text; v_id uuid; c record; v_nome text; v_uf text; v_cidade text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k NOT IN ('nome','uf','cidade') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF p_dados = '{}'::jsonb THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'nome' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_nome := pg_catalog.btrim(p_dados ->> 'nome');
    IF pg_catalog.char_length(v_nome) NOT BETWEEN 2 AND 60 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  IF p_dados ? 'uf' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'uf') IS DISTINCT FROM 'string' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_uf := p_dados ->> 'uf';
    IF v_uf <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']) THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END IF;
  IF p_dados ? 'cidade' AND pg_catalog.jsonb_typeof(p_dados -> 'cidade') <> 'null' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'cidade') IS DISTINCT FROM 'string' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_cidade := pg_catalog.btrim(p_dados ->> 'cidade');
    IF pg_catalog.char_length(v_cidade) NOT BETWEEN 2 AND 80 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'estado' = 'banida' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  SELECT * INTO c FROM balcao.conta WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  UPDATE balcao.conta SET nome = COALESCE(v_nome, nome), uf = COALESCE(v_uf, uf),
         cidade = CASE WHEN p_dados ? 'cidade' THEN v_cidade ELSE cidade END, versao = versao + 1
   WHERE id = v_id;
  RETURN interno.resp(200, interno.conta_json(v_id));
END $f$;

CREATE OR REPLACE FUNCTION api.consentimentos_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', interno.consent_lista((v ->> 'conta_id')::uuid)));
END $f$;

-- Aceitar e revogar com a mesma facilidade (A34). Aceitar termos/privacidade só da versão vigente; revogar de qualquer versão
-- conhecida. Revogar "contato" desabilita a revelação na hora. Revogar termos/privacidade só REGISTRA (o efeito está em aberto).
CREATE OR REPLACE FUNCTION api.consentimento_registrar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; k text; v_tipo text; v_versao text; v_acao text; v_id uuid; v_vig text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k NOT IN ('tipo','versao','acao') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_tipo := p_dados ->> 'tipo'; v_versao := p_dados ->> 'versao'; v_acao := p_dados ->> 'acao';
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo NOT IN ('termos','privacidade','contato')
     OR pg_catalog.jsonb_typeof(p_dados -> 'versao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_versao) NOT BETWEEN 1 AND 40
     OR pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string' OR v_acao NOT IN ('aceitou','revogou') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'estado' = 'banida' AND v_acao = 'aceitou' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  IF v_tipo IN ('termos','privacidade') THEN
    IF v_acao = 'aceitou' THEN
      SELECT versao INTO v_vig FROM balcao.texto_legal WHERE tipo = v_tipo AND vigente_desde <= pg_catalog.clock_timestamp()
       ORDER BY vigente_desde DESC, id DESC LIMIT 1;
      IF v_vig IS DISTINCT FROM v_versao THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM balcao.texto_legal WHERE tipo = v_tipo AND versao = v_versao) THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_id FOR UPDATE;
  PERFORM interno.consent_gravar(v_id, v_tipo, v_versao, v_acao);
  IF v_tipo = 'contato' THEN PERFORM interno.contato_habilitar(v_id, v_acao = 'aceitou'); END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('itens', interno.consent_lista(v_id)));
END $f$;

-- Telefone cifrado. Reautenticação exigida AQUI (o BFF só repassa o erro). Aceitar o contato grava o consentimento "contato".
CREATE OR REPLACE FUNCTION api.contato_definir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_id uuid; v_c text; v_n text; v_vc integer; v_h text; v_vh integer; v_cons text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_c := p_dados ->> 'cifra'; v_n := p_dados ->> 'nonce'; v_h := p_dados ->> 'hmac'; v_cons := p_dados ->> 'consentimento_versao';
  IF pg_catalog.jsonb_typeof(p_dados -> 'cifra') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_c, 24, 200)
     OR pg_catalog.jsonb_typeof(p_dados -> 'nonce') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_n, 16, 16)
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave_versao') IS DISTINCT FROM 'number' OR (p_dados ->> 'chave_versao') !~ '^[0-9]{1,4}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'hmac') IS DISTINCT FROM 'string' OR v_h !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'hmac_versao') IS DISTINCT FROM 'number' OR (p_dados ->> 'hmac_versao') !~ '^[0-9]{1,4}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'consentimento_versao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_cons) NOT BETWEEN 1 AND 40 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_vc := (p_dados ->> 'chave_versao')::integer; v_vh := (p_dados ->> 'hmac_versao')::integer;
  IF v_vc NOT BETWEEN 1 AND 32000 OR v_vh NOT BETWEEN 1 AND 32000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'estado' = 'banida' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  IF (v -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  PERFORM 1 FROM balcao.conta WHERE id = v_id FOR UPDATE;
  BEGIN
    PERFORM interno.contato_gravar(v_id, pg_catalog.decode(v_c, 'base64'), pg_catalog.decode(v_n, 'base64'), v_vc::smallint, v_h, v_vh::smallint, true);
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  PERFORM interno.consent_gravar(v_id, 'contato', v_cons, 'aceitou');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('gravado', true));
END $f$;

CREATE OR REPLACE FUNCTION api.contato_remover(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_id uuid; v_apagou boolean; u jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF (v -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  PERFORM 1 FROM balcao.conta WHERE id = v_id FOR UPDATE;
  v_apagou := interno.contato_apagar(v_id);
  u := interno.consent_ultimo(v_id, 'contato');
  IF u IS NOT NULL THEN PERFORM interno.consent_gravar(v_id, 'contato', u ->> 'versao', 'revogou'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('removido', v_apagou));
END $f$;

-- Pedido de troca de e-mail. Resposta neutra: "enviar" só diz ao BFF se deve pedir o link ao Auth (o cliente nunca vê).
CREATE OR REPLACE FUNCTION api.email_troca_pedir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_novo text; v_id uuid; c record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_novo := p_dados ->> 'novo_hmac';
  IF pg_catalog.jsonb_typeof(p_dados -> 'novo_hmac') IS DISTINCT FROM 'string' OR v_novo !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'estado' = 'banida' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  IF (v -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  SELECT * INTO c FROM balcao.conta WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF c.email_hmac = v_novo OR EXISTS (SELECT 1 FROM balcao.conta WHERE email_hmac = v_novo)
     OR EXISTS (SELECT 1 FROM balcao.cadastro_pendente WHERE email_hmac = v_novo AND estado IN ('convidando','pendente','concluindo')) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('enviar', false));
  END IF;
  INSERT INTO balcao.troca_email (conta_id, novo_hmac, criado_em, expira_em)
  VALUES (v_id, v_novo, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + interno.cfg('troca_email_horas') * interval '1 hour')
  ON CONFLICT (conta_id) DO UPDATE SET novo_hmac = EXCLUDED.novo_hmac, criado_em = EXCLUDED.criado_em, expira_em = EXCLUDED.expira_em;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('enviar', true, 'auth_user_id', c.id));
END $f$;

-- Confirmação no endereço novo (sem sessão: o link do Auth é a prova). Só vale com pedido pendente, não vencido,
-- para o MESMO HMAC. Troca o HMAC e o e-mail cifrado juntos; o antigo deixa de existir.
CREATE OR REPLACE FUNCTION api.email_troca_confirmar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_auth uuid; v_novo text; v_c text; v_n text; v_v integer; t record; c record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_novo := p_dados ->> 'novo_hmac'; v_c := p_dados ->> 'email_cifrado'; v_n := p_dados ->> 'nonce';
  BEGIN v_auth := (p_dados ->> 'auth_user_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_auth IS NULL OR pg_catalog.jsonb_typeof(p_dados -> 'novo_hmac') IS DISTINCT FROM 'string' OR v_novo !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'email_cifrado') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_c, 24, 1400)
     OR pg_catalog.jsonb_typeof(p_dados -> 'nonce') IS DISTINCT FROM 'string' OR NOT interno.b64_valido(v_n, 16, 16)
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave_versao') IS DISTINCT FROM 'number' OR (p_dados ->> 'chave_versao') !~ '^[0-9]{1,4}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_v := (p_dados ->> 'chave_versao')::integer;
  IF v_v NOT BETWEEN 1 AND 32000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO c FROM balcao.conta WHERE id = v_auth FOR UPDATE;
  IF NOT FOUND OR c.estado NOT IN ('ativa','suspensa','banida') THEN RETURN interno.erro(400, 'LINK_INVALIDO'); END IF;
  SELECT * INTO t FROM balcao.troca_email WHERE conta_id = v_auth FOR UPDATE;
  IF NOT FOUND OR t.novo_hmac <> v_novo OR t.expira_em <= pg_catalog.clock_timestamp() THEN RETURN interno.erro(400, 'LINK_INVALIDO'); END IF;
  BEGIN
    UPDATE balcao.conta SET email_hmac = v_novo, versao = versao + 1 WHERE id = v_auth;
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  IF NOT interno.email_trocar(v_auth, pg_catalog.decode(v_c, 'base64'), pg_catalog.decode(v_n, 'base64'), v_v::smallint) THEN
    PERFORM interno.email_gravar(v_auth, pg_catalog.decode(v_c, 'base64'), pg_catalog.decode(v_n, 'base64'), v_v::smallint);
  END IF;
  DELETE FROM balcao.troca_email WHERE conta_id = v_auth;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('trocado', true));
END $f$;

-- Limite do /auth/confirmar: 10 por 15 min por IP (config). Conta toda tentativa, antes do Auth.
CREATE OR REPLACE FUNCTION api.reservar_confirmacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_ip text; v_agora timestamptz := pg_catalog.clock_timestamp(); v_janela interval; v_lim integer; n integer; v_ref timestamptz;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, true) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ip := p_ctx ->> 'ip_hmac';
  v_janela := interno.cfg('confirmar_janela_s') * interval '1 second'; v_lim := interno.cfg('confirmar_limite_ip');
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('confirmar_ip:' || v_ip, 0));
  SELECT pg_catalog.count(*) INTO n FROM balcao.limite_evento WHERE acao = 'confirmar_ip' AND chave_hmac = v_ip AND estado = 'registrada' AND em > v_agora - v_janela;
  IF n >= v_lim THEN
    SELECT em INTO v_ref FROM balcao.limite_evento WHERE acao = 'confirmar_ip' AND chave_hmac = v_ip AND estado = 'registrada' AND em > v_agora - v_janela
     ORDER BY em OFFSET (n - v_lim) LIMIT 1;
    RETURN interno.erro_429(v_ref + v_janela);
  END IF;
  -- PONTO_CONFIRMAR
  INSERT INTO balcao.limite_evento (grupo, acao, chave_hmac, em, estado, concluida_em)
  VALUES (pg_catalog.gen_random_uuid(), 'confirmar_ip', v_ip, v_agora, 'registrada', v_agora);
  RETURN interno.resp(200, '{}'::jsonb);
END $f$;

-- Resultado do envio de e-mail. Falha: o canal fica "degradado" por canal_email_aberto_s e reservar_email recusa (503 igual para
-- todos); passado o prazo, o próximo envio testa de novo. Sucesso fecha o estado. Sem cobrança; sem dado pessoal.
CREATE OR REPLACE FUNCTION api.canal_email_resultado(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_cod text := 'FALHA_ENVIO'; v_agora timestamptz := pg_catalog.clock_timestamp(); r record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF pg_catalog.jsonb_typeof(p_dados -> 'ok') IS DISTINCT FROM 'boolean' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'erro_codigo' THEN
    v_cod := p_dados ->> 'erro_codigo';
    IF pg_catalog.jsonb_typeof(p_dados -> 'erro_codigo') IS DISTINCT FROM 'string' OR v_cod !~ '^[A-Z0-9_]{1,40}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  IF (p_dados -> 'ok') = 'true'::jsonb THEN
    INSERT INTO balcao.canal (nome, ligado, estado, falhas, aberto_ate, ultima_checagem, erro_codigo)
    VALUES ('email', true, 'ok', 0, NULL, v_agora, NULL)
    ON CONFLICT (nome) DO UPDATE SET estado = 'ok', falhas = 0, aberto_ate = NULL, ultima_checagem = v_agora, erro_codigo = NULL
    RETURNING estado, aberto_ate INTO r;
  ELSE
    INSERT INTO balcao.canal (nome, ligado, estado, falhas, aberto_ate, ultima_checagem, erro_codigo)
    VALUES ('email', true, 'degradado', 1, v_agora + interno.cfg('canal_email_aberto_s') * interval '1 second', v_agora, v_cod)
    ON CONFLICT (nome) DO UPDATE SET estado = 'degradado', falhas = balcao.canal.falhas + 1,
      aberto_ate = v_agora + interno.cfg('canal_email_aberto_s') * interval '1 second', ultima_checagem = v_agora, erro_codigo = v_cod
    RETURNING estado, aberto_ate INTO r;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', r.estado, 'aberto_ate', CASE WHEN r.aberto_ate IS NULL THEN NULL ELSE interno.iso(r.aberto_ate) END));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. EXECUTE por assinatura (funções de api do dono balcao_app) e fechamento do resto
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
-- 7. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou os papéis permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
REVOKE CREATE ON SCHEMA balcao FROM balcao_contato;
REVOKE USAGE, CREATE ON SCHEMA interno FROM balcao_contato;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_contato');
END $$;
