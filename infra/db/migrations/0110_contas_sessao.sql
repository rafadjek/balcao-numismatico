-- 0110: camada de banco das contas (L2B1a). Contas, papéis, sessão, cadastro pendente, limites e
-- tentativas de login/reautenticação, configuração com faixas validadas e as RPCs do schema api.
--
-- Quem executa: o papel de migração, pelo executor (scripts/migrar.ts), que abre a transação.
-- Este arquivo não controla transação. Pode ser reaplicado sem mudar o catálogo nem os dados.
-- Os objetos nascem com dono balcao_app (SET ROLE local à transação, por permissão TEMPORÁRIA
-- removida no fim; o ADMIN OPTION de quem criou os papéis permanece, como na 0100).
-- Relógio: tudo usa clock_timestamp(). Nenhum gancho de teste existe aqui: os testes avançam o
-- tempo reescrevendo as datas gravadas, como administrador.
-- Plano: seções 4, 5, 6.1 e 9. Contrato: o envelope devolvido é {status, corpo}; em erro,
-- corpo.codigo é um código de packages/shared/src/contratos/base.ts.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 9)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Funções de apoio puras (config, envelope, hash)
-- ---------------------------------------------------------------------------
-- Faixas permitidas de cada chave de config. Chave desconhecida ou fora da faixa = falso.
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
      ELSE false
    END
  END
$f$;

CREATE OR REPLACE FUNCTION interno.resp(p_status integer, p_corpo jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.jsonb_build_object('status', p_status, 'corpo', p_corpo) $f$;

CREATE OR REPLACE FUNCTION interno.erro(p_status integer, p_codigo text, p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.jsonb_build_object('status', p_status, 'corpo', pg_catalog.jsonb_build_object('codigo', p_codigo) || p_extra) $f$;

CREATE OR REPLACE FUNCTION interno.hash64(p_texto text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_texto, 'UTF8')), 'hex') $f$;

CREATE OR REPLACE FUNCTION interno.iso(p_ts timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.to_char(p_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') $f$;

-- 429 com Retry-After (segundos) e tentar_em
CREATE OR REPLACE FUNCTION interno.erro_429(p_vaga timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_s integer := GREATEST(1, pg_catalog.ceil(pg_catalog.date_part('epoch', p_vaga - pg_catalog.clock_timestamp()))::integer);
BEGIN
  RETURN interno.erro(429, 'LIMITE_ATINGIDO', pg_catalog.jsonb_build_object('retry_after', v_s, 'tentar_em', interno.iso(p_vaga)));
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Tabelas (schema balcao). RLS ENABLE + FORCE; sem política para anon/authenticated.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.config (
  chave text PRIMARY KEY,
  valor jsonb NOT NULL,
  versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1),
  alterada_por uuid,
  alterada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT config_faixa CHECK (interno.config_valida(chave, valor))
);

CREATE TABLE IF NOT EXISTS balcao.conta (
  id uuid PRIMARY KEY,  -- = auth.users.id, sem FK
  email_hmac text UNIQUE CHECK (email_hmac ~ '^[0-9a-f]{64}$'),
  email_hmac_versao smallint NOT NULL DEFAULT 1 CHECK (email_hmac_versao >= 1),
  nome text CHECK (pg_catalog.char_length(nome) BETWEEN 2 AND 60),
  uf text CHECK (uf = ANY (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'])),
  cidade text CHECK (cidade IS NULL OR pg_catalog.char_length(cidade) BETWEEN 1 AND 80),
  estado text NOT NULL DEFAULT 'ativa' CHECK (estado IN ('ativa','suspensa','banida','carencia','excluindo','excluida')),
  confianca text NOT NULL DEFAULT 'nova' CHECK (confianca IN ('nova','confiavel')),
  email_confirmado_em timestamptz,
  versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1),
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT conta_dados_pessoais CHECK (estado IN ('excluindo','excluida') OR (nome IS NOT NULL AND uf IS NOT NULL AND email_hmac IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS conta_estado ON balcao.conta (estado);

CREATE TABLE IF NOT EXISTS balcao.papel (
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  papel text NOT NULL CHECK (papel IN ('moderador','admin')),
  concedido_por uuid,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (conta_id, papel)
);

CREATE TABLE IF NOT EXISTS balcao.sessao (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  conta_id uuid REFERENCES balcao.conta (id),
  auth_user_id uuid NOT NULL,
  escopo text NOT NULL DEFAULT 'normal' CHECK (escopo IN ('normal','cadastro','recuperacao')),
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  usada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reautenticada_em timestamptz,
  expira_em timestamptz NOT NULL,
  revogada_em timestamptz,
  motivo_revogacao text CHECK (motivo_revogacao IS NULL OR motivo_revogacao IN
    ('logout','login_novo','reautenticacao','reautenticacao_incompleta','papel','senha_nova','suspensao','banimento','conta')),
  CONSTRAINT sessao_escopo_conta CHECK ((escopo = 'cadastro') = (conta_id IS NULL))
);
CREATE INDEX IF NOT EXISTS sessao_conta ON balcao.sessao (conta_id);
CREATE INDEX IF NOT EXISTS sessao_expira ON balcao.sessao (expira_em);

CREATE TABLE IF NOT EXISTS balcao.cadastro_pendente (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  email_hmac text UNIQUE CHECK (email_hmac ~ '^[0-9a-f]{64}$'),
  auth_user_id uuid UNIQUE,
  nome text CHECK (pg_catalog.char_length(nome) BETWEEN 2 AND 60),
  uf text CHECK (uf = ANY (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'])),
  versao_termos text CHECK (pg_catalog.char_length(versao_termos) BETWEEN 1 AND 40),
  versao_privacidade text CHECK (pg_catalog.char_length(versao_privacidade) BETWEEN 1 AND 40),
  estado text NOT NULL DEFAULT 'convidando' CHECK (estado IN ('convidando','pendente','concluindo','concluido','expirando','limpo')),
  operacao_id uuid,
  trava_ate timestamptz,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expira_em timestamptz NOT NULL,
  CONSTRAINT cadastro_email CHECK (email_hmac IS NOT NULL OR estado IN ('concluido','limpo')),
  CONSTRAINT cadastro_auth CHECK (auth_user_id IS NOT NULL OR estado IN ('convidando','limpo')),
  CONSTRAINT cadastro_dados CHECK (estado IN ('expirando','concluido','limpo')
    OR (nome IS NOT NULL AND uf IS NOT NULL AND versao_termos IS NOT NULL AND versao_privacidade IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS cadastro_estado_expira ON balcao.cadastro_pendente (estado, expira_em);

-- Eventos de limite (login, reautenticação, cadastro). Uma linha por chave de cada reserva.
-- Contam nos 15 min: reservada, falha, registrada. Não contam: indefinido, estornada, zerada.
CREATE TABLE IF NOT EXISTS balcao.limite_evento (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grupo uuid NOT NULL,
  acao text NOT NULL CHECK (acao IN ('login_ip','login_conta','login_par','reaut_conta','cadastro_ip')),
  chave_hmac text NOT NULL CHECK (chave_hmac ~ '^[0-9a-f]{64}$'),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  estado text NOT NULL CHECK (estado IN ('reservada','falha','registrada','indefinido','estornada','zerada')),
  concluida_em timestamptz
);
CREATE INDEX IF NOT EXISTS limite_evento_chave ON balcao.limite_evento (chave_hmac, acao, em);
CREATE INDEX IF NOT EXISTS limite_evento_grupo ON balcao.limite_evento (grupo);
CREATE INDEX IF NOT EXISTS limite_evento_indef ON balcao.limite_evento (acao, chave_hmac, concluida_em) WHERE estado = 'indefinido';

-- RLS, políticas e permissões mínimas
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['config','conta','papel','sessao','cadastro_pendente','limite_evento'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
  END LOOP;
  -- sequências das colunas identity: ACL explícita (fechada), igual à que a 0100 produz ao ser reaplicada
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;
  -- balcao_app: o mínimo de cada tabela (sem TRUNCATE/REFERENCES/TRIGGER; DELETE só onde há retenção por vir)
  REVOKE ALL ON balcao.config, balcao.conta, balcao.papel, balcao.sessao, balcao.cadastro_pendente, balcao.limite_evento FROM balcao_app;
  GRANT SELECT, INSERT, UPDATE ON balcao.config TO balcao_app;
  GRANT SELECT, INSERT, UPDATE ON balcao.conta TO balcao_app;
  GRANT SELECT, INSERT, DELETE ON balcao.papel TO balcao_app;
  GRANT SELECT, INSERT, UPDATE ON balcao.sessao TO balcao_app;
  GRANT SELECT, INSERT, UPDATE ON balcao.cadastro_pendente TO balcao_app;
  GRANT SELECT, INSERT, UPDATE ON balcao.limite_evento TO balcao_app;
END $$;

-- Valores iniciais (hipóteses da decisão C12; ajustáveis em config, sempre dentro das faixas)
INSERT INTO balcao.config (chave, valor) VALUES
  ('login_janela_s', '900'), ('login_limite_par', '10'), ('login_limite_conta', '30'), ('login_limite_ip', '50'),
  ('login_teto_min_par', '5'), ('login_teto_min_ip', '20'),
  ('reaut_janela_s', '900'), ('reaut_limite', '10'), ('reaut_teto_min', '5'),
  ('indef_janela_s', '60'), ('indef_retry_max_s', '60'),
  ('cadastro_janela_s', '3600'), ('cadastro_limite_ip', '5'), ('cadastro_validade_dias', '7'), ('cadastro_trava_s', '300'),
  ('sessao_ociosa_dias', '7'), ('sessao_total_dias', '30'), ('sessao_uso_min', '10'), ('sessao_restrita_min', '15'),
  ('reaut_validade_min', '10')
ON CONFLICT (chave) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Funções internas (sem EXECUTE para ninguém além do dono)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.cfg(p_chave text)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v integer;
BEGIN
  SELECT (c.valor #>> '{}')::integer INTO v FROM balcao.config c WHERE c.chave = p_chave;
  IF v IS NULL THEN RAISE EXCEPTION 'config ausente: %', p_chave USING ERRCODE = 'invalid_parameter_value'; END IF;
  RETURN v;
END $f$;

CREATE OR REPLACE FUNCTION interno.ctx_valido(p_ctx jsonb, p_exigir_ip boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_typeof(p_ctx) = 'object'
     AND pg_catalog.jsonb_typeof(p_ctx -> 'req_id') = 'string' AND (p_ctx ->> 'req_id') ~ '^[A-Za-z0-9_-]{8,64}$'
     AND (NOT p_exigir_ip OR (pg_catalog.jsonb_typeof(p_ctx -> 'ip_hmac') = 'string' AND (p_ctx ->> 'ip_hmac') ~ '^[0-9a-f]{64}$')), false)
$f$;

CREATE OR REPLACE FUNCTION interno.dados_validos(p_dados jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT COALESCE(pg_catalog.jsonb_typeof(p_dados) = 'object', false) $f$;

-- Resolve a sessão DENTRO do banco. O papel só vem da tabela papel; nada do cliente entra aqui.
-- Devolve NULL se a sessão não vale (inexistente, revogada, vencida, escopo fora da lista, conta inapta).
CREATE OR REPLACE FUNCTION interno.sessao_resolver(p_hash text, p_tocar boolean, p_escopos text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  s record; c record; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_papeis jsonb := '[]'::jsonb; v_acesso text := 'completo'; v_reaut timestamptz; v_estado text;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  SELECT * INTO s FROM balcao.sessao WHERE token_hash = p_hash;
  IF NOT FOUND OR s.revogada_em IS NOT NULL OR NOT (s.escopo = ANY (p_escopos)) OR s.expira_em <= v_agora THEN RETURN NULL; END IF;
  IF s.escopo = 'normal' AND (v_agora - s.usada_em > interno.cfg('sessao_ociosa_dias') * interval '1 day'
                              OR v_agora - s.criada_em > interno.cfg('sessao_total_dias') * interval '1 day') THEN
    RETURN NULL;
  END IF;
  IF s.conta_id IS NOT NULL THEN
    SELECT * INTO c FROM balcao.conta WHERE id = s.conta_id;
    IF NOT FOUND OR c.estado NOT IN ('ativa','suspensa','banida') THEN RETURN NULL; END IF;
    v_estado := c.estado;
    IF c.estado = 'ativa' THEN
      SELECT COALESCE(pg_catalog.jsonb_agg(p.papel ORDER BY p.papel), '[]'::jsonb) INTO v_papeis FROM balcao.papel p WHERE p.conta_id = c.id;
    END IF;
    v_acesso := CASE c.estado WHEN 'ativa' THEN 'completo' WHEN 'suspensa' THEN 'limitado' ELSE 'restrito' END;
  END IF;
  IF p_tocar AND s.escopo = 'normal' AND v_agora - s.usada_em > interno.cfg('sessao_uso_min') * interval '1 minute' THEN
    UPDATE balcao.sessao SET usada_em = v_agora WHERE id = s.id;
  END IF;
  IF s.reautenticada_em IS NOT NULL AND s.reautenticada_em + interno.cfg('reaut_validade_min') * interval '1 minute' > v_agora THEN
    v_reaut := s.reautenticada_em + interno.cfg('reaut_validade_min') * interval '1 minute';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'conta_id', s.conta_id, 'auth_user_id', s.auth_user_id, 'escopo', s.escopo, 'estado', v_estado,
    'acesso', v_acesso, 'papeis', v_papeis, 'reautenticado_ate', CASE WHEN v_reaut IS NULL THEN NULL ELSE interno.iso(v_reaut) END,
    'criada_em', interno.iso(s.criada_em), 'expira_em', interno.iso(s.expira_em));
END $f$;

-- Conclui o grupo de uma reserva. Só age em reserva ainda aberta (nunca desfaz resultado já gravado).
CREATE OR REPLACE FUNCTION interno.concluir_grupo(p_grupo uuid, p_estado text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  IF p_estado NOT IN ('falha','indefinido','estornada') THEN RAISE EXCEPTION 'estado de conclusão inválido' USING ERRCODE = 'invalid_parameter_value'; END IF;
  UPDATE balcao.limite_evento SET estado = p_estado, concluida_em = pg_catalog.clock_timestamp()
   WHERE grupo = p_grupo AND estado = 'reservada';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END $f$;

-- Revoga as sessões de uma conta (opcionalmente poupando uma).
CREATE OR REPLACE FUNCTION interno.revogar_sessoes(p_conta uuid, p_exceto text, p_motivo text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  UPDATE balcao.sessao SET revogada_em = pg_catalog.clock_timestamp(), motivo_revogacao = p_motivo
   WHERE conta_id = p_conta AND revogada_em IS NULL AND (p_exceto IS NULL OR token_hash <> p_exceto);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;

-- Troca o token: revoga o atual e cria outro com a MESMA criação e vencimento (não estende o prazo total).
CREATE OR REPLACE FUNCTION interno.rotacionar_sessao(p_hash text, p_novo text, p_motivo text, p_reautenticar boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE o record; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  UPDATE balcao.sessao SET revogada_em = v_agora, motivo_revogacao = p_motivo
   WHERE token_hash = p_hash AND revogada_em IS NULL AND escopo = 'normal'
   RETURNING conta_id, auth_user_id, criada_em, expira_em, reautenticada_em INTO o;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, criada_em, usada_em, reautenticada_em, expira_em)
  VALUES (p_novo, o.conta_id, o.auth_user_id, 'normal', o.criada_em, v_agora,
          CASE WHEN p_reautenticar THEN v_agora ELSE o.reautenticada_em END, o.expira_em);
  RETURN true;
END $f$;

-- ---------------------------------------------------------------------------
-- 5. RPCs: sessão
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.resolver_sessao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal','cadastro','recuperacao']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  RETURN interno.resp(200, v);
END $f$;

-- Porta de acesso por ação (A22, A28). Usada pelas rotas e pelos lotes futuros; o papel vem só da tabela.
CREATE OR REPLACE FUNCTION interno.exigir_acao(p_sessao jsonb, p_acao text, p_reautenticacao boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_papeis jsonb := p_sessao -> 'papeis';
BEGIN
  IF p_sessao IS NULL OR p_sessao ->> 'escopo' <> 'normal' THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF p_acao NOT IN ('ler','publicar','revelar_contato','contestar','exportar','excluir','moderar','administrar') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_sessao ->> 'estado' = 'banida' AND p_acao NOT IN ('ler','contestar','exportar','excluir') THEN
    RETURN interno.erro(403, 'CONTA_BANIDA');
  END IF;
  IF p_sessao ->> 'estado' = 'suspensa' AND p_acao IN ('publicar','revelar_contato','moderar','administrar') THEN
    RETURN interno.erro(403, 'CONTA_SUSPENSA');
  END IF;
  IF p_acao = 'moderar' AND NOT (v_papeis ? 'moderador' OR v_papeis ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  IF p_acao = 'administrar' AND NOT (v_papeis ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  IF p_reautenticacao AND (p_sessao -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  RETURN NULL;
END $f$;

CREATE OR REPLACE FUNCTION api.verificar_acao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; e jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string'
     OR (p_dados ? 'reautenticacao' AND pg_catalog.jsonb_typeof(p_dados -> 'reautenticacao') IS DISTINCT FROM 'boolean') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  e := interno.exigir_acao(v, p_dados ->> 'acao', COALESCE((p_dados ->> 'reautenticacao')::boolean, false));
  IF e IS NOT NULL THEN RETURN e; END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', v -> 'conta_id', 'acesso', v -> 'acesso', 'papeis', v -> 'papeis'));
END $f$;

-- Abre a sessão normal (login). Token novo a cada login. Com `tentativa`, estorna a PRÓPRIA reserva
-- na mesma transação; com a sessão anterior em p_sessao_hash, revoga-a (só se for da mesma conta).
CREATE OR REPLACE FUNCTION api.abrir_sessao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_auth uuid; v_h text; v_g uuid; c record; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_h := p_dados ->> 'token_hash';
  IF pg_catalog.jsonb_typeof(p_dados -> 'token_hash') IS DISTINCT FROM 'string' OR v_h !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  BEGIN
    v_auth := (p_dados ->> 'auth_user_id')::uuid;
    IF p_dados ? 'tentativa' THEN v_g := (p_dados ->> 'tentativa')::uuid; END IF;
  EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_auth IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO c FROM balcao.conta WHERE id = v_auth FOR SHARE;
  IF NOT FOUND OR c.estado NOT IN ('ativa','suspensa','banida') THEN
    IF v_g IS NOT NULL THEN PERFORM interno.concluir_grupo(v_g, 'falha'); END IF;  -- mesma mensagem de senha errada
    RETURN interno.erro(401, 'CREDENCIAL_INVALIDA');
  END IF;
  BEGIN
    INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, criada_em, usada_em, expira_em)
    VALUES (v_h, c.id, v_auth, 'normal', v_agora, v_agora, v_agora + interno.cfg('sessao_total_dias') * interval '1 day');
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  IF p_sessao_hash IS NOT NULL AND p_sessao_hash ~ '^[0-9a-f]{64}$' THEN
    UPDATE balcao.sessao SET revogada_em = v_agora, motivo_revogacao = 'login_novo'
     WHERE token_hash = p_sessao_hash AND conta_id = c.id AND revogada_em IS NULL;
  END IF;
  IF v_g IS NOT NULL THEN PERFORM interno.concluir_grupo(v_g, 'estornada'); END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('conta_id', c.id, 'estado', c.estado));
END $f$;

-- Reautenticação: contador próprio; o id do Auth precisa ser o da sessão; gera outro token.
CREATE OR REPLACE FUNCTION api.reautenticar_sessao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_s jsonb; v_g uuid; v_auth uuid; v_novo text; v_chave text; v_ok boolean;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_novo := p_dados ->> 'novo_hash';
  IF pg_catalog.jsonb_typeof(p_dados -> 'novo_hash') IS DISTINCT FROM 'string' OR v_novo !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  BEGIN
    v_g := (p_dados ->> 'tentativa')::uuid; v_auth := (p_dados ->> 'auth_user_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_g IS NULL OR v_auth IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_s := interno.sessao_resolver(p_sessao_hash, false, ARRAY['normal']);
  IF v_s IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_chave := interno.hash64('reaut:' || (v_s ->> 'conta_id'));
  -- a reserva precisa ser desta conta
  IF NOT EXISTS (SELECT 1 FROM balcao.limite_evento WHERE grupo = v_g AND acao = 'reaut_conta' AND chave_hmac = v_chave) THEN
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF v_auth <> (v_s ->> 'auth_user_id')::uuid THEN
    PERFORM interno.concluir_grupo(v_g, 'falha');
    RETURN interno.erro(401, 'CREDENCIAL_INVALIDA');
  END IF;
  v_ok := interno.rotacionar_sessao(p_sessao_hash, v_novo, 'reautenticacao', true);
  IF NOT v_ok THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  PERFORM interno.concluir_grupo(v_g, 'estornada');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object(
    'reautenticado_ate', interno.iso(pg_catalog.clock_timestamp() + interno.cfg('reaut_validade_min') * interval '1 minute')));
END $f$;

-- Troca de token por troca de papel (a concessão em si é do lote de moderação).
CREATE OR REPLACE FUNCTION api.rotacionar_sessao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_novo text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_novo := p_dados ->> 'novo_hash';
  IF pg_catalog.jsonb_typeof(p_dados -> 'novo_hash') IS DISTINCT FROM 'string' OR v_novo !~ '^[0-9a-f]{64}$' OR p_dados ->> 'motivo' IS DISTINCT FROM 'papel' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF interno.sessao_resolver(p_sessao_hash, false, ARRAY['normal']) IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF NOT interno.rotacionar_sessao(p_sessao_hash, v_novo, 'papel', false) THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  RETURN interno.resp(200, '{}'::jsonb);
END $f$;

-- Encerra a sessão atual (logout ou revogação por falha de logout do Auth). Repetir é seguro.
CREATE OR REPLACE FUNCTION api.encerrar_sessao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_motivo text; n integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR p_sessao_hash IS NULL OR p_sessao_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_motivo := COALESCE(p_dados ->> 'motivo', 'logout');
  IF v_motivo NOT IN ('logout','reautenticacao_incompleta') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  UPDATE balcao.sessao SET revogada_em = pg_catalog.clock_timestamp(), motivo_revogacao = v_motivo
   WHERE token_hash = p_sessao_hash AND revogada_em IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('revogada', n > 0));
END $f$;

-- Revoga as sessões da conta. Só a própria conta (qualquer escopo válido) ou admin pode pedir.
CREATE OR REPLACE FUNCTION api.revogar_sessoes_da_conta(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_s jsonb; v_alvo uuid; v_exceto text; n integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_s := interno.sessao_resolver(p_sessao_hash, false, ARRAY['normal','recuperacao']);
  IF v_s IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  BEGIN v_alvo := COALESCE((p_dados ->> 'conta_id')::uuid, (v_s ->> 'conta_id')::uuid);
  EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_alvo <> (v_s ->> 'conta_id')::uuid AND NOT ((v_s -> 'papeis') ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  v_exceto := CASE WHEN COALESCE((p_dados ->> 'poupar_atual')::boolean, false) THEN p_sessao_hash ELSE NULL END;
  n := interno.revogar_sessoes(v_alvo, v_exceto, 'conta');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('revogadas', n));
END $f$;

-- Sessão restrita (link de e-mail confirmado): o BANCO escolhe o escopo, não o tipo do link.
CREATE OR REPLACE FUNCTION api.abrir_sessao_restrita(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_h text; v_auth uuid; c record; k record; v_agora timestamptz := pg_catalog.clock_timestamp(); v_exp timestamptz; v_escopo text; v_conta uuid;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_h := p_dados ->> 'token_hash';
  IF pg_catalog.jsonb_typeof(p_dados -> 'token_hash') IS DISTINCT FROM 'string' OR v_h !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  BEGIN v_auth := (p_dados ->> 'auth_user_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_auth IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_exp := v_agora + interno.cfg('sessao_restrita_min') * interval '1 minute';
  SELECT * INTO c FROM balcao.conta WHERE id = v_auth FOR SHARE;
  IF FOUND THEN
    IF c.estado NOT IN ('ativa','suspensa','banida') THEN RETURN interno.erro(400, 'LINK_INVALIDO'); END IF;
    v_escopo := 'recuperacao'; v_conta := c.id;
  ELSE
    SELECT * INTO k FROM balcao.cadastro_pendente WHERE auth_user_id = v_auth FOR SHARE;
    IF NOT FOUND THEN RETURN interno.erro(400, 'LINK_INVALIDO'); END IF;
    IF k.estado NOT IN ('pendente','concluindo') OR (k.estado = 'pendente' AND k.expira_em <= v_agora)
       OR (k.estado = 'concluindo' AND k.expira_em <= v_agora AND k.trava_ate <= v_agora) THEN
      RETURN interno.erro(409, 'CADASTRO_EXPIRADO');
    END IF;
    v_escopo := 'cadastro'; v_conta := NULL;
  END IF;
  BEGIN
    INSERT INTO balcao.sessao (token_hash, conta_id, auth_user_id, escopo, criada_em, usada_em, expira_em)
    VALUES (v_h, v_conta, v_auth, v_escopo, v_agora, v_agora, v_exp);
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('escopo', v_escopo, 'expira_em', interno.iso(v_exp)));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. RPCs: limites e tentativas (C12, plano seção 9)
-- ---------------------------------------------------------------------------
-- Reserva atômica e "tudo ou nada". Ordem das travas: IP, conta, par. Reserva em andamento ocupa vaga.
-- 429 não cria reserva e não prolonga o bloqueio. 503 (teto de indefinidos) também não reserva.
CREATE OR REPLACE FUNCTION api.reservar_tentativa(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_tipo text; v_ip text; v_conta text; v_par text; v_s jsonb; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_janela interval; v_g uuid := pg_catalog.gen_random_uuid();
  v_acoes text[]; v_chaves text[]; v_lims integer[];
  v_tacoes text[]; v_tchaves text[]; v_tlims integer[];
  i integer; n integer; v_ref timestamptz; v_vaga timestamptz; v_bloq boolean := false; v_ij interval; v_max integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, true) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_tipo := p_dados ->> 'tipo'; v_ip := p_ctx ->> 'ip_hmac';
  IF v_tipo = 'login' THEN
    v_conta := p_dados ->> 'conta_chave';
    IF pg_catalog.jsonb_typeof(p_dados -> 'conta_chave') IS DISTINCT FROM 'string' OR v_conta !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_par := interno.hash64('par:' || v_conta || ':' || v_ip);
    v_janela := interno.cfg('login_janela_s') * interval '1 second';
    v_acoes := ARRAY['login_ip','login_conta','login_par'];  v_chaves := ARRAY[v_ip, v_conta, v_par];
    v_lims := ARRAY[interno.cfg('login_limite_ip'), interno.cfg('login_limite_conta'), interno.cfg('login_limite_par')];
    v_tacoes := ARRAY['login_par','login_ip']; v_tchaves := ARRAY[v_par, v_ip];
    v_tlims := ARRAY[interno.cfg('login_teto_min_par'), interno.cfg('login_teto_min_ip')];
  ELSIF v_tipo = 'reautenticacao' THEN
    v_s := interno.sessao_resolver(p_sessao_hash, false, ARRAY['normal']);
    IF v_s IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
    v_conta := interno.hash64('reaut:' || (v_s ->> 'conta_id'));
    v_janela := interno.cfg('reaut_janela_s') * interval '1 second';
    v_acoes := ARRAY['reaut_conta']; v_chaves := ARRAY[v_conta]; v_lims := ARRAY[interno.cfg('reaut_limite')];
    v_tacoes := ARRAY['reaut_conta']; v_tchaves := ARRAY[v_conta]; v_tlims := ARRAY[interno.cfg('reaut_teto_min')];
  ELSE
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;

  -- TRAVAS (ordem fixa: IP, conta, par)
  FOR i IN 1 .. pg_catalog.array_length(v_acoes, 1) LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_acoes[i] || ':' || v_chaves[i], 0));
  END LOOP;

  -- limites de 15 min: todas as chaves são conferidas
  FOR i IN 1 .. pg_catalog.array_length(v_acoes, 1) LOOP
    SELECT pg_catalog.count(*) INTO n FROM balcao.limite_evento
     WHERE acao = v_acoes[i] AND chave_hmac = v_chaves[i] AND estado IN ('reservada','falha','registrada') AND em > v_agora - v_janela;
    IF n >= v_lims[i] THEN
      SELECT em INTO v_ref FROM balcao.limite_evento
       WHERE acao = v_acoes[i] AND chave_hmac = v_chaves[i] AND estado IN ('reservada','falha','registrada') AND em > v_agora - v_janela
       ORDER BY em OFFSET (n - v_lims[i]) LIMIT 1;
      IF v_vaga IS NULL OR v_ref + v_janela > v_vaga THEN v_vaga := v_ref + v_janela; END IF;
      v_bloq := true;
    END IF;
  END LOOP;
  IF v_bloq THEN RETURN interno.erro_429(v_vaga); END IF;

  -- teto de resultados indefinidos por minuto (só os já gravados): 503 sem reservar, sem chamar o Auth
  v_ij := interno.cfg('indef_janela_s') * interval '1 second'; v_max := interno.cfg('indef_retry_max_s');
  FOR i IN 1 .. pg_catalog.array_length(v_tacoes, 1) LOOP
    SELECT pg_catalog.count(*) INTO n FROM balcao.limite_evento
     WHERE acao = v_tacoes[i] AND chave_hmac = v_tchaves[i] AND estado = 'indefinido' AND concluida_em > v_agora - v_ij;
    IF n >= v_tlims[i] THEN
      SELECT concluida_em INTO v_ref FROM balcao.limite_evento
       WHERE acao = v_tacoes[i] AND chave_hmac = v_tchaves[i] AND estado = 'indefinido' AND concluida_em > v_agora - v_ij
       ORDER BY concluida_em OFFSET (n - v_tlims[i]) LIMIT 1;
      IF v_vaga IS NULL OR v_ref + v_ij > v_vaga THEN v_vaga := v_ref + v_ij; END IF;
      v_bloq := true;
    END IF;
  END LOOP;
  IF v_bloq THEN
    RETURN interno.erro(503, 'INDISPONIVEL', pg_catalog.jsonb_build_object('retry_after', LEAST(v_max,
      GREATEST(1, pg_catalog.ceil(pg_catalog.date_part('epoch', v_vaga - pg_catalog.clock_timestamp()))::integer))));
  END IF;

  -- PONTO_INSERCAO
  FOR i IN 1 .. pg_catalog.array_length(v_acoes, 1) LOOP
    INSERT INTO balcao.limite_evento (grupo, acao, chave_hmac, em, estado) VALUES (v_g, v_acoes[i], v_chaves[i], v_agora, 'reservada');
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('tentativa', v_g));
END $f$;

-- Registra o resultado. Sucesso estorna só a PRÓPRIA reserva. Falha conta só se o Auth respondeu 4xx (exceto 429).
-- 429, 5xx, timeout e erro de logout = indefinido: não conta nos 15 min.
CREATE OR REPLACE FUNCTION api.concluir_tentativa(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_g uuid; v_res text; v_http integer; v_final text; v_feito boolean;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_res := p_dados ->> 'resultado';
  IF pg_catalog.jsonb_typeof(p_dados -> 'resultado') IS DISTINCT FROM 'string' OR v_res NOT IN ('sucesso','falha','indefinido','timeout','erro_logout') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  BEGIN
    v_g := (p_dados ->> 'tentativa')::uuid;
    IF p_dados ? 'http_status' THEN v_http := (p_dados ->> 'http_status')::integer; END IF;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_g IS NULL OR (v_http IS NOT NULL AND v_http NOT BETWEEN 100 AND 599) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_final := CASE v_res WHEN 'sucesso' THEN 'estornada' WHEN 'falha' THEN 'falha' ELSE 'indefinido' END;
  -- defesa: "falha" só vale com 4xx diferente de 429; qualquer outro código vira indefinido
  IF v_final = 'falha' AND v_http IS NOT NULL AND (v_http < 400 OR v_http >= 500 OR v_http = 429) THEN v_final := 'indefinido'; END IF;
  v_feito := interno.concluir_grupo(v_g, v_final);
  IF NOT v_feito AND NOT EXISTS (SELECT 1 FROM balcao.limite_evento WHERE grupo = v_g) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('aplicada', v_feito, 'resultado', CASE WHEN v_feito THEN v_final ELSE NULL END));
END $f$;

-- Senha nova confirmada pelo Auth: zera as falhas da conta e do par ATUAL (nunca as do IP) e revoga todas as sessões.
CREATE OR REPLACE FUNCTION api.concluir_recuperacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_s jsonb; v_conta text; v_par text; n integer; r integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, true) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_conta := p_dados ->> 'conta_chave';
  IF pg_catalog.jsonb_typeof(p_dados -> 'conta_chave') IS DISTINCT FROM 'string' OR v_conta !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_s := interno.sessao_resolver(p_sessao_hash, false, ARRAY['recuperacao']);
  IF v_s IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_par := interno.hash64('par:' || v_conta || ':' || (p_ctx ->> 'ip_hmac'));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('login_conta:' || v_conta, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('login_par:' || v_par, 0));
  UPDATE balcao.limite_evento SET estado = 'zerada'
   WHERE estado = 'falha' AND ((acao = 'login_conta' AND chave_hmac = v_conta) OR (acao = 'login_par' AND chave_hmac = v_par));
  GET DIAGNOSTICS n = ROW_COUNT;
  r := interno.revogar_sessoes((v_s ->> 'conta_id')::uuid, NULL, 'senha_nova');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('zeradas', n, 'revogadas', r));
END $f$;

-- ---------------------------------------------------------------------------
-- 7. RPCs: cadastro pendente
-- ---------------------------------------------------------------------------
-- Reserva o limite por IP e cria/reencontra a linha, ANTES do Auth. Só o servidor vê o caso.
CREATE OR REPLACE FUNCTION api.iniciar_cadastro(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_ip text; v_email text; v_nome text; v_uf text; v_t text; v_p text; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_janela interval; v_lim integer; n integer; v_ref timestamptz; k record; v_id uuid; v_exp timestamptz;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, true) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ip := p_ctx ->> 'ip_hmac'; v_email := p_dados ->> 'email_hmac'; v_nome := pg_catalog.btrim(p_dados ->> 'nome'); v_uf := p_dados ->> 'uf';
  v_t := p_dados ->> 'versao_termos'; v_p := p_dados ->> 'versao_privacidade';
  IF pg_catalog.jsonb_typeof(p_dados -> 'email_hmac') IS DISTINCT FROM 'string' OR v_email !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_nome) NOT BETWEEN 2 AND 60
     OR pg_catalog.jsonb_typeof(p_dados -> 'uf') IS DISTINCT FROM 'string'
     OR v_uf <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'versao_termos') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_t) NOT BETWEEN 1 AND 40
     OR pg_catalog.jsonb_typeof(p_dados -> 'versao_privacidade') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_p) NOT BETWEEN 1 AND 40
     OR p_dados -> 'aceite' IS DISTINCT FROM 'true'::jsonb OR p_dados -> 'maioridade' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_janela := interno.cfg('cadastro_janela_s') * interval '1 second'; v_lim := interno.cfg('cadastro_limite_ip');
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cadastro_ip:' || v_ip, 0));
  SELECT pg_catalog.count(*) INTO n FROM balcao.limite_evento WHERE acao = 'cadastro_ip' AND chave_hmac = v_ip AND estado = 'registrada' AND em > v_agora - v_janela;
  IF n >= v_lim THEN
    SELECT em INTO v_ref FROM balcao.limite_evento WHERE acao = 'cadastro_ip' AND chave_hmac = v_ip AND estado = 'registrada' AND em > v_agora - v_janela
     ORDER BY em OFFSET (n - v_lim) LIMIT 1;
    RETURN interno.erro_429(v_ref + v_janela);
  END IF;
  INSERT INTO balcao.limite_evento (grupo, acao, chave_hmac, em, estado, concluida_em)
  VALUES (pg_catalog.gen_random_uuid(), 'cadastro_ip', v_ip, v_agora, 'registrada', v_agora);

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('cadastro_email:' || v_email, 0));
  IF EXISTS (SELECT 1 FROM balcao.conta WHERE email_hmac = v_email) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'concluida'));
  END IF;
  v_exp := v_agora + interno.cfg('cadastro_validade_dias') * interval '1 day';
  SELECT * INTO k FROM balcao.cadastro_pendente WHERE email_hmac = v_email FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO balcao.cadastro_pendente (email_hmac, nome, uf, versao_termos, versao_privacidade, estado, criado_em, expira_em)
    VALUES (v_email, v_nome, v_uf, v_t, v_p, 'convidando', v_agora, v_exp) RETURNING id INTO v_id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'novo', 'cadastro_id', v_id, 'auth_user_id', NULL));
  END IF;
  IF k.estado = 'expirando' THEN RETURN interno.erro(503, 'INDISPONIVEL'); END IF;
  IF k.estado IN ('convidando','pendente') THEN
    UPDATE balcao.cadastro_pendente SET nome = v_nome, uf = v_uf, versao_termos = v_t, versao_privacidade = v_p, expira_em = v_exp WHERE id = k.id;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('caso', 'pendente', 'cadastro_id', k.id, 'auth_user_id', k.auth_user_id));
END $f$;

-- Grava o id do Auth depois do convite (convidando -> pendente). Repetir com o mesmo id é seguro.
CREATE OR REPLACE FUNCTION api.vincular_auth_cadastro(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid; v_auth uuid; k record;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  BEGIN v_id := (p_dados ->> 'cadastro_id')::uuid; v_auth := (p_dados ->> 'auth_user_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF v_id IS NULL OR v_auth IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO k FROM balcao.cadastro_pendente WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF k.estado IN ('expirando','limpo','concluido') THEN RETURN interno.erro(409, 'CADASTRO_EXPIRADO'); END IF;
  IF k.auth_user_id IS NOT NULL THEN
    IF k.auth_user_id = v_auth THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', k.estado)); END IF;
    RETURN interno.erro(409, 'CONFLITO');
  END IF;
  IF EXISTS (SELECT 1 FROM balcao.conta WHERE id = v_auth) THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  BEGIN
    UPDATE balcao.cadastro_pendente SET auth_user_id = v_auth, estado = 'pendente' WHERE id = v_id;
  EXCEPTION WHEN unique_violation THEN RETURN interno.erro(409, 'CONFLITO');
  END;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', 'pendente'));
END $f$;

-- Trava o cadastro e grava "concluindo" com identificador da operação e prazo (cadastro_trava_s).
CREATE OR REPLACE FUNCTION api.iniciar_conclusao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_s jsonb; k record; v_nome text; v_uf text; v_agora timestamptz := pg_catalog.clock_timestamp(); v_op uuid; v_trava timestamptz;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_nome := pg_catalog.btrim(p_dados ->> 'nome'); v_uf := p_dados ->> 'uf';
  IF pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_nome) NOT BETWEEN 2 AND 60
     OR pg_catalog.jsonb_typeof(p_dados -> 'uf') IS DISTINCT FROM 'string'
     OR v_uf <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'])
     OR p_dados -> 'aceite' IS DISTINCT FROM 'true'::jsonb OR p_dados -> 'maioridade' IS DISTINCT FROM 'true'::jsonb THEN
    RETURN interno.erro(400, 'VALIDACAO');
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
  UPDATE balcao.cadastro_pendente SET estado = 'concluindo', operacao_id = v_op, trava_ate = v_trava, nome = v_nome, uf = v_uf WHERE id = k.id;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('operacao_id', v_op, 'trava_ate', interno.iso(v_trava)));
END $f$;

-- Cria a conta e grava "concluido" na MESMA transação. Repetir não duplica.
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
  UPDATE balcao.cadastro_pendente SET estado = 'concluido', email_hmac = NULL, nome = NULL, uf = NULL, versao_termos = NULL,
         versao_privacidade = NULL, operacao_id = NULL, trava_ate = NULL WHERE id = k.id;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('conta', pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf, 'estado', c.estado)));
END $f$;

-- Job: trava a linha e só marca "expirando" se vencido, sem conclusão em curso e SEM conta.
-- Depois disso, iniciar_conclusao e concluir_cadastro recusam sempre.
CREATE OR REPLACE FUNCTION api.marcar_cadastro_expirando(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_lim integer := 100; r record; n integer := 0; k record; v_agora timestamptz;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'limite' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'limite') IS DISTINCT FROM 'number' OR (p_dados ->> 'limite') !~ '^[0-9]{1,3}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
    IF v_lim NOT BETWEEN 1 AND 500 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  FOR r IN SELECT id FROM balcao.cadastro_pendente
            WHERE estado IN ('convidando','pendente','concluindo') AND expira_em <= pg_catalog.clock_timestamp()
            ORDER BY expira_em, id LIMIT v_lim LOOP
    SELECT * INTO k FROM balcao.cadastro_pendente WHERE id = r.id FOR UPDATE;   -- trava, depois confere de novo
    v_agora := pg_catalog.clock_timestamp();
    IF k.estado IN ('convidando','pendente','concluindo') AND k.expira_em <= v_agora AND (k.trava_ate IS NULL OR k.trava_ate <= v_agora)
       AND NOT EXISTS (SELECT 1 FROM balcao.conta WHERE id = k.auth_user_id OR email_hmac = k.email_hmac) THEN
      UPDATE balcao.cadastro_pendente SET estado = 'expirando', operacao_id = NULL, trava_ate = NULL WHERE id = k.id;
      n := n + 1;
    END IF;
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('marcados', n));
END $f$;

-- ---------------------------------------------------------------------------
-- 8. Donos, EXECUTE por assinatura e fechamento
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
-- 9. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou o papel permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app'); END $$;
