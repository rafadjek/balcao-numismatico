-- 0130: moderação, auditoria imutável, papéis, denúncias, contestações, sanções e notificações (L4B1).
-- As 0100 a 0121 já foram aplicadas e NÃO são alteradas: o que muda nelas é redefinido aqui (CREATE OR REPLACE).
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui. Reaplicável.
-- Donos: balcao_app (tabelas e funções de usuário e de moderação) e balcao_auditor (auditoria e suas 4 funções fixas).
-- Relógio: tudo usa clock_timestamp(); os testes avançam o tempo reescrevendo as datas gravadas. O gatilho da auditoria usa
--   o relógio REAL do banco (reter_ate gravado na inserção), nunca um valor vindo da aplicação.
-- Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}. RAISE só em erro inesperado (desfaz tudo).
-- O que esta migração muda em objetos antigos (sem mudar o comportamento já testado): interno.config_valida (3 chaves),
--   interno.exigir_acao (ação 'denunciar'), interno.sessao_resolver (expira suspensão vencida; 'sancao' só para a própria pessoa),
--   interno.transicionar (denunciante não decide; auditoria; decisao_id), interno.anuncio_tem_historico, interno.anuncio_caso_aberto.
-- Plano: seções 5, 6.1 e 7. Spec: A16, A17, A22 a A28, A30.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 12)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_auditor TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app, balcao_auditor;
GRANT USAGE ON SCHEMA interno TO balcao_auditor;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta TO balcao_app;
GRANT REFERENCES, TRIGGER ON TABLE balcao.decisao TO balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Configuração: faixas das chaves novas (a função é a mesma da 0120 mais as chaves deste lote)
-- ---------------------------------------------------------------------------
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
      WHEN 'anuncio_criacoes_max'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'anuncio_criacoes_janela_h' THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 168
      WHEN 'anuncio_limite_ativos'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'anuncio_desfazer_dias'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 90
      WHEN 'anuncio_moderador_unico_h' THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 168
      WHEN 'anuncio_itens_max'         THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 200
      WHEN 'anuncio_fotos_max'         THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 20
      WHEN 'anuncio_fotos_min'         THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 8
      WHEN 'anuncio_pagina_padrao'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 50
      WHEN 'anuncio_pagina_max'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 50
      WHEN 'anuncio_pagina_dono_max'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      WHEN 'foto_limite_dia'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100000
      WHEN 'foto_reserva_s'            THEN (p_valor #>> '{}')::bigint BETWEEN 10 AND 3600
      WHEN 'foto_proc_conta'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 20
      WHEN 'foto_proc_total'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      -- 0130: moderação
      WHEN 'denuncia_limite_dia'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'denuncia_limiar'           THEN (p_valor #>> '{}')::bigint BETWEEN 2 AND 100
      WHEN 'contestacao_prazo_dias'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 365
      WHEN 'suspensao_max_dias'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 3650
      WHEN 'moderacao_pagina_max'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES
  ('denuncia_limite_dia', '10'), ('denuncia_limiar', '3'), ('contestacao_prazo_dias', '30'), ('suspensao_max_dias', '365'), ('moderacao_pagina_max', '50')
ON CONFLICT (chave) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Tabelas do app: decisao (amplia os CHECK), denuncia, contestacao, sancao, notificacao
-- ---------------------------------------------------------------------------
ALTER TABLE balcao.decisao DROP CONSTRAINT IF EXISTS decisao_alvo_tipo_check;
ALTER TABLE balcao.decisao ADD CONSTRAINT decisao_alvo_tipo_check CHECK (alvo_tipo IN ('anuncio','conta'));
ALTER TABLE balcao.decisao DROP CONSTRAINT IF EXISTS decisao_acao_check;
ALTER TABLE balcao.decisao ADD CONSTRAINT decisao_acao_check CHECK (acao IN ('aprovar','recusar','remover','restaurar','pausar','reativar','suspender','banir','reintegrar'));

CREATE TABLE IF NOT EXISTS balcao.denuncia (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  denunciante_id uuid NOT NULL REFERENCES balcao.conta (id),
  alvo_tipo text NOT NULL CHECK (alvo_tipo = 'anuncio'),
  alvo_id uuid NOT NULL,                  -- sem FK: apagar o anúncio não apaga o histórico
  motivo text NOT NULL CHECK (motivo IN ('item_proibido','fotos_insuficientes','informacao_enganosa','contato_no_texto','replica_sem_marca','fora_do_tema','abuso','fraude','outro')),
  texto text CHECK (pg_catalog.char_length(texto) <= 1000),
  estado text NOT NULL DEFAULT 'aberta' CHECK (estado IN ('aberta','procedente','improcedente','encerrada')),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  encerrada_em timestamptz,
  decidida_por uuid,
  decisao_motivo text CHECK (pg_catalog.char_length(decisao_motivo) <= 200),
  justificativa text CHECK (pg_catalog.char_length(justificativa) <= 1000),
  CONSTRAINT denuncia_unica UNIQUE (denunciante_id, alvo_tipo, alvo_id),
  CONSTRAINT denuncia_encerrada CHECK ((estado = 'aberta') = (encerrada_em IS NULL))
);
CREATE INDEX IF NOT EXISTS denuncia_fila ON balcao.denuncia (em, id) WHERE estado = 'aberta';
CREATE INDEX IF NOT EXISTS denuncia_alvo ON balcao.denuncia (alvo_tipo, alvo_id, estado);
CREATE INDEX IF NOT EXISTS denuncia_dia ON balcao.denuncia (denunciante_id, em);

CREATE TABLE IF NOT EXISTS balcao.contestacao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  decisao_id uuid NOT NULL UNIQUE REFERENCES balcao.decisao (id),
  autor_id uuid NOT NULL REFERENCES balcao.conta (id),
  texto text CHECK (pg_catalog.char_length(texto) <= 1000),
  estado text NOT NULL DEFAULT 'aberta' CHECK (estado IN ('aberta','procedente','improcedente','prejudicada')),
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  prazo_ate timestamptz NOT NULL,
  revisor_id uuid,
  motivo text CHECK (pg_catalog.char_length(motivo) <= 200),
  justificativa text CHECK (pg_catalog.char_length(justificativa) <= 1000),
  revisao_unica boolean NOT NULL DEFAULT false,
  decidida_em timestamptz,
  CONSTRAINT contestacao_decidida CHECK ((estado IN ('procedente','improcedente')) = (decidida_em IS NOT NULL AND revisor_id IS NOT NULL) OR estado = 'prejudicada')
);
CREATE INDEX IF NOT EXISTS contestacao_fila ON balcao.contestacao (estado, criada_em, id);
CREATE INDEX IF NOT EXISTS contestacao_autor ON balcao.contestacao (autor_id, criada_em);

CREATE TABLE IF NOT EXISTS balcao.sancao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  tipo text NOT NULL CHECK (tipo IN ('suspensao','ban')),
  motivo text NOT NULL CHECK (pg_catalog.char_length(motivo) BETWEEN 1 AND 200),
  inicio timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  fim timestamptz,
  decisao_id uuid NOT NULL REFERENCES balcao.decisao (id),
  encerrada_em timestamptz,
  encerrada_motivo text CHECK (encerrada_motivo IN ('prazo','contestacao','substituida')),
  -- A28: suspensão exige prazo final depois do início; só o banimento tem fim vazio
  CONSTRAINT sancao_prazo CHECK ((tipo = 'suspensao' AND fim IS NOT NULL AND fim > inicio) OR (tipo = 'ban' AND fim IS NULL)),
  CONSTRAINT sancao_encerrada CHECK ((encerrada_em IS NULL) = (encerrada_motivo IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS sancao_aberta ON balcao.sancao (conta_id) WHERE encerrada_em IS NULL;
CREATE INDEX IF NOT EXISTS sancao_conta ON balcao.sancao (conta_id, encerrada_em);
CREATE INDEX IF NOT EXISTS sancao_vencimento ON balcao.sancao (fim) WHERE encerrada_em IS NULL AND tipo = 'suspensao';

CREATE TABLE IF NOT EXISTS balcao.notificacao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  tipo text NOT NULL CHECK (tipo ~ '^[a-z_]{3,40}$'),
  alvo_id uuid,
  dados jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(dados) = 'object'),
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  lida_em timestamptz,
  chave_dedupe text NOT NULL UNIQUE CHECK (pg_catalog.char_length(chave_dedupe) BETWEEN 3 AND 120)
);
CREATE INDEX IF NOT EXISTS notificacao_conta ON balcao.notificacao (conta_id, lida_em, criada_em);

-- Encerra o ciclo de denúncias do anúncio sempre que há uma decisão sobre ele.
CREATE OR REPLACE FUNCTION interno.tg_decisao_ciclo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF NEW.alvo_tipo = 'anuncio' THEN
    UPDATE balcao.denuncia SET estado = 'encerrada', encerrada_em = NEW.em
     WHERE alvo_tipo = 'anuncio' AND alvo_id = NEW.alvo_id AND estado = 'aberta';
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS decisao_ciclo ON balcao.decisao;
CREATE TRIGGER decisao_ciclo AFTER INSERT ON balcao.decisao FOR EACH ROW EXECUTE FUNCTION interno.tg_decisao_ciclo();

-- As FKs de contestacao e sancao para decisao travam a linha referenciada (FOR KEY SHARE), o que exige UPDATE em ao menos uma
-- coluna. Para a decisão continuar imutável, o UPDATE de verdade é barrado por gatilho (o bloqueio de linha não o dispara).
CREATE OR REPLACE FUNCTION interno.tg_decisao_imutavel()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$ BEGIN RAISE EXCEPTION 'decisão não pode ser alterada' USING ERRCODE = 'restrict_violation'; RETURN NULL; END $f$;
GRANT TRIGGER ON TABLE balcao.decisao TO balcao_app;
DROP TRIGGER IF EXISTS decisao_imutavel ON balcao.decisao;
CREATE TRIGGER decisao_imutavel BEFORE UPDATE ON balcao.decisao FOR EACH ROW EXECUTE FUNCTION interno.tg_decisao_imutavel();
GRANT UPDATE (revisao_unica) ON TABLE balcao.decisao TO balcao_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['denuncia','contestacao','sancao','notificacao'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
    EXECUTE pg_catalog.format('GRANT SELECT, INSERT, UPDATE ON TABLE balcao.%I TO balcao_app', t);
  END LOOP;
END $$;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;
REVOKE TRIGGER ON TABLE balcao.decisao FROM balcao_app;

-- ---------------------------------------------------------------------------
-- 4. Auditoria imutável (dono balcao_auditor). A aplicação só executa interno.auditar, interno.auditoria_ler e
--    interno.auditoria_expurgar. Antes das tabelas e funções: troca de dono de papel.
-- ---------------------------------------------------------------------------
RESET ROLE;
SET LOCAL ROLE balcao_auditor;

CREATE TABLE IF NOT EXISTS balcao.auditoria (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),   -- sem sequência: uma sequência do dono auditor travaria os REVOKE ALL ON ALL SEQUENCES das migrações antigas
  ator_id uuid,
  ator_tipo text NOT NULL CHECK (ator_tipo IN ('usuario','moderador','admin','sistema','script')),
  acao text NOT NULL CHECK (acao ~ '^[a-z_.]{2,60}$'),
  alvo_tipo text NOT NULL CHECK (alvo_tipo ~ '^[a-z_]{2,40}$'),
  alvo_id uuid,
  antes jsonb CHECK (pg_catalog.jsonb_typeof(antes) = 'object'),
  depois jsonb CHECK (pg_catalog.jsonb_typeof(depois) = 'object'),
  req_id text CHECK (pg_catalog.char_length(req_id) <= 64),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reter_ate timestamptz NOT NULL DEFAULT (pg_catalog.clock_timestamp() + interval '12 months')
);
CREATE INDEX IF NOT EXISTS auditoria_em ON balcao.auditoria (em);
CREATE INDEX IF NOT EXISTS auditoria_alvo ON balcao.auditoria (alvo_tipo, alvo_id);
CREATE INDEX IF NOT EXISTS auditoria_ator ON balcao.auditoria (ator_id, em);

-- Gatilhos: UPDATE e TRUNCATE nunca; DELETE só depois de reter_ate (relógio real do banco).
CREATE OR REPLACE FUNCTION interno.tg_auditoria_atualizar()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$ BEGIN RAISE EXCEPTION 'auditoria só aceita acréscimo' USING ERRCODE = 'restrict_violation'; RETURN NULL; END $f$;

CREATE OR REPLACE FUNCTION interno.tg_auditoria_apagar()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF OLD.reter_ate > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'auditoria dentro do prazo de retenção' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END $f$;

GRANT TRIGGER ON TABLE balcao.auditoria TO balcao_auditor;   -- só para recriar os gatilhos ao reaplicar; retirado logo depois
DROP TRIGGER IF EXISTS auditoria_sem_update ON balcao.auditoria;
CREATE TRIGGER auditoria_sem_update BEFORE UPDATE ON balcao.auditoria FOR EACH ROW EXECUTE FUNCTION interno.tg_auditoria_atualizar();
DROP TRIGGER IF EXISTS auditoria_sem_truncate ON balcao.auditoria;
CREATE TRIGGER auditoria_sem_truncate BEFORE TRUNCATE ON balcao.auditoria FOR EACH STATEMENT EXECUTE FUNCTION interno.tg_auditoria_atualizar();
DROP TRIGGER IF EXISTS auditoria_prazo_delete ON balcao.auditoria;
CREATE TRIGGER auditoria_prazo_delete BEFORE DELETE ON balcao.auditoria FOR EACH ROW EXECUTE FUNCTION interno.tg_auditoria_apagar();
ALTER TABLE balcao.auditoria ENABLE ALWAYS TRIGGER auditoria_sem_update;
ALTER TABLE balcao.auditoria ENABLE ALWAYS TRIGGER auditoria_sem_truncate;
ALTER TABLE balcao.auditoria ENABLE ALWAYS TRIGGER auditoria_prazo_delete;

ALTER TABLE balcao.auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE balcao.auditoria FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE balcao.auditoria FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_app, balcao_auditor;
GRANT SELECT, INSERT, DELETE ON TABLE balcao.auditoria TO balcao_auditor;   -- sem UPDATE, TRUNCATE, TRIGGER nem REFERENCES
GRANT SELECT ON TABLE balcao.auditoria TO balcao_backup;
DROP POLICY IF EXISTS aud_all ON balcao.auditoria;
CREATE POLICY aud_all ON balcao.auditoria FOR ALL TO balcao_auditor USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS backup_sel ON balcao.auditoria;
CREATE POLICY backup_sel ON balcao.auditoria FOR SELECT TO balcao_backup USING (true);

-- Insere uma linha. Só campos permitidos em antes/depois (sem e-mail, telefone, IP nem texto livre): chaves da lista e valores
-- escalares curtos e simples. Chamada pelas funções de moderação, na MESMA transação da ação.
CREATE OR REPLACE FUNCTION interno.auditar(p_ator uuid, p_ator_tipo text, p_acao text, p_alvo_tipo text, p_alvo uuid, p_antes jsonb, p_depois jsonb, p_req text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_id uuid; k text; v jsonb; r jsonb; v_lado jsonb; i integer;
  c_chaves text[] := ARRAY['estado','versao','motivo','acao','papel','origem','revisao_unica','resultado','tipo','fim','ciclo','contagem','decisao_id','conta_id','concedido','moderador_unico'];
  v_out jsonb[] := ARRAY['{}'::jsonb, '{}'::jsonb];
BEGIN
  IF p_ator_tipo IS NULL OR p_ator_tipo <> ALL (ARRAY['usuario','moderador','admin','sistema','script']) OR p_acao IS NULL OR p_acao !~ '^[a-z_.]{2,60}$'
     OR p_alvo_tipo IS NULL OR p_alvo_tipo !~ '^[a-z_]{2,40}$' OR (p_req IS NOT NULL AND pg_catalog.char_length(p_req) > 64) THEN
    RAISE EXCEPTION 'auditoria: argumento inválido' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR i IN 1..2 LOOP
    v_lado := CASE i WHEN 1 THEN p_antes ELSE p_depois END;
    IF v_lado IS NOT NULL AND pg_catalog.jsonb_typeof(v_lado) = 'object' THEN
      FOR k, v IN SELECT * FROM pg_catalog.jsonb_each(v_lado) LOOP
        IF k = ANY (c_chaves) AND (pg_catalog.jsonb_typeof(v) = 'boolean' OR pg_catalog.jsonb_typeof(v) = 'number'
             OR (pg_catalog.jsonb_typeof(v) = 'string' AND pg_catalog.char_length(v #>> '{}') <= 64 AND (v #>> '{}') ~ '^[A-Za-z0-9_:.+-]*$')) THEN
          v_out[i] := v_out[i] || pg_catalog.jsonb_build_object(k, v);
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  INSERT INTO balcao.auditoria (ator_id, ator_tipo, acao, alvo_tipo, alvo_id, antes, depois, req_id)
  VALUES (p_ator, p_ator_tipo, p_acao, p_alvo_tipo, p_alvo,
          CASE WHEN p_antes IS NULL THEN NULL ELSE v_out[1] END, CASE WHEN p_depois IS NULL THEN NULL ELSE v_out[2] END, p_req)
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;

-- Leitura paginada (mais novo primeiro) para o painel do admin.
CREATE OR REPLACE FUNCTION interno.auditoria_ler(p_limite integer, p_antes_em timestamptz, p_antes_id uuid, p_ator uuid, p_acao text, p_alvo_tipo text, p_de timestamptz, p_ate timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_itens jsonb; v_prox text; v_cnt integer; v_lim integer := LEAST(GREATEST(COALESCE(p_limite, 20), 1), 50);
BEGIN
  WITH x AS (
    SELECT * FROM balcao.auditoria a
     WHERE (p_antes_em IS NULL OR (a.em, a.id) < (p_antes_em, p_antes_id)) AND (p_ator IS NULL OR a.ator_id = p_ator) AND (p_acao IS NULL OR a.acao = p_acao)
       AND (p_alvo_tipo IS NULL OR a.alvo_tipo = p_alvo_tipo) AND (p_de IS NULL OR a.em >= p_de) AND (p_ate IS NULL OR a.em <= p_ate)
     ORDER BY a.em DESC, a.id DESC LIMIT v_lim + 1),
  n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.em DESC, x.id DESC) AS rn FROM x)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'em', pg_catalog.to_char(n.em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'ator_id', n.ator_id, 'ator_tipo', n.ator_tipo, 'acao', n.acao, 'alvo_tipo', n.alvo_tipo, 'alvo_id', n.alvo_id, 'antes', n.antes, 'depois', n.depois) ORDER BY n.rn)
           FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(pg_catalog.to_char(n.em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || n.id::text) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
    INTO v_itens, v_prox, v_cnt FROM n;
  RETURN pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END);
END $f$;

-- Expurgo FIXO (sem parâmetros): só linhas já vencidas (o gatilho confere de novo). Em lotes de 1000.
CREATE OR REPLACE FUNCTION interno.auditoria_expurgar()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  DELETE FROM balcao.auditoria WHERE id IN (SELECT id FROM balcao.auditoria WHERE reter_ate <= pg_catalog.clock_timestamp() ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;

REVOKE TRIGGER ON TABLE balcao.auditoria FROM balcao_auditor;
REVOKE ALL ON FUNCTION interno.auditar(uuid, text, text, text, uuid, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION interno.auditoria_ler(integer, timestamptz, uuid, uuid, text, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION interno.auditoria_expurgar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION interno.tg_auditoria_atualizar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION interno.tg_auditoria_apagar() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION interno.auditar(uuid, text, text, text, uuid, jsonb, jsonb, text) TO balcao_app;
GRANT EXECUTE ON FUNCTION interno.auditoria_ler(integer, timestamptz, uuid, uuid, text, text, timestamptz, timestamptz) TO balcao_app;
GRANT EXECUTE ON FUNCTION interno.auditoria_expurgar() TO balcao_app;

RESET ROLE;
SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 5. Redefinições de objetos antigos (comportamento anterior preservado)
-- ---------------------------------------------------------------------------
-- 5.1 exigir_acao: acrescenta 'denunciar' (bloqueada para conta suspensa e banida)
CREATE OR REPLACE FUNCTION interno.exigir_acao(p_sessao jsonb, p_acao text, p_reautenticacao boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_papeis jsonb := p_sessao -> 'papeis';
BEGIN
  IF p_sessao IS NULL OR p_sessao ->> 'escopo' <> 'normal' THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF p_acao NOT IN ('ler','publicar','revelar_contato','contestar','exportar','excluir','moderar','administrar','denunciar') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_sessao ->> 'estado' = 'banida' AND p_acao NOT IN ('ler','contestar','exportar','excluir') THEN
    RETURN interno.erro(403, 'CONTA_BANIDA');
  END IF;
  IF p_sessao ->> 'estado' = 'suspensa' AND p_acao IN ('publicar','revelar_contato','moderar','administrar','denunciar') THEN
    RETURN interno.erro(403, 'CONTA_SUSPENSA');
  END IF;
  IF p_acao = 'moderar' AND NOT (v_papeis ? 'moderador' OR v_papeis ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  IF p_acao = 'administrar' AND NOT (v_papeis ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  IF p_reautenticacao AND (p_sessao -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  RETURN NULL;
END $f$;

-- 5.2 sessao_resolver: expira suspensão vencida e mostra motivo e prazo só para a própria pessoa
CREATE OR REPLACE FUNCTION interno.sancao_expirar(p_conta uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE s balcao.sancao%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_conta IS NULL OR NOT EXISTS (SELECT 1 FROM balcao.sancao WHERE conta_id = p_conta AND tipo = 'suspensao' AND encerrada_em IS NULL AND fim <= v_agora) THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM balcao.conta WHERE id = p_conta FOR UPDATE;
  SELECT * INTO s FROM balcao.sancao WHERE conta_id = p_conta AND tipo = 'suspensao' AND encerrada_em IS NULL AND fim <= v_agora FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE balcao.sancao SET encerrada_em = v_agora, encerrada_motivo = 'prazo' WHERE id = s.id;
  UPDATE balcao.conta SET estado = 'ativa', versao = versao + 1 WHERE id = p_conta AND estado = 'suspensa';
  PERFORM interno.notificar(p_conta, 'sancao_encerrada', s.id, '{}'::jsonb, 'sancao-fim:' || s.id::text);
  PERFORM interno.auditar(NULL, 'sistema', 'sancao.encerrar', 'conta', p_conta,
    pg_catalog.jsonb_build_object('estado', 'suspensa', 'tipo', s.tipo), pg_catalog.jsonb_build_object('estado', 'ativa', 'motivo', 'prazo'), NULL);
  RETURN true;
END $f$;

CREATE OR REPLACE FUNCTION interno.sessao_resolver(p_hash text, p_tocar boolean, p_escopos text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  s record; c record; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_papeis jsonb := '[]'::jsonb; v_sancao jsonb; v_acesso text := 'completo'; v_reaut timestamptz; v_estado text;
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
    IF c.estado = 'suspensa' AND interno.sancao_expirar(c.id) THEN SELECT * INTO c FROM balcao.conta WHERE id = s.conta_id; END IF;
    v_estado := c.estado;
    IF c.estado = 'ativa' THEN
      SELECT COALESCE(pg_catalog.jsonb_agg(p.papel ORDER BY p.papel), '[]'::jsonb) INTO v_papeis FROM balcao.papel p WHERE p.conta_id = c.id;
    END IF;
    v_acesso := CASE c.estado WHEN 'ativa' THEN 'completo' WHEN 'suspensa' THEN 'limitado' ELSE 'restrito' END;
    IF c.estado IN ('suspensa','banida') THEN
      SELECT pg_catalog.jsonb_build_object('tipo', CASE z.tipo WHEN 'ban' THEN 'banimento' ELSE z.tipo END, 'motivo', z.motivo, 'fim', CASE WHEN z.fim IS NULL THEN NULL ELSE interno.iso(z.fim) END)
        INTO v_sancao FROM balcao.sancao z WHERE z.conta_id = c.id AND z.encerrada_em IS NULL;
    END IF;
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
    'criada_em', interno.iso(s.criada_em), 'expira_em', interno.iso(s.expira_em))
    || CASE WHEN v_sancao IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object('sancao', v_sancao) END;
END $f$;

-- 5.3 histórico e caso aberto
CREATE OR REPLACE FUNCTION interno.anuncio_tem_historico(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT EXISTS (SELECT 1 FROM balcao.decisao d WHERE d.alvo_tipo = 'anuncio' AND d.alvo_id = p_id)
      OR EXISTS (SELECT 1 FROM balcao.denuncia n WHERE n.alvo_tipo = 'anuncio' AND n.alvo_id = p_id)
      OR EXISTS (SELECT 1 FROM balcao.contestacao c JOIN balcao.decisao d ON d.id = c.decisao_id WHERE d.alvo_tipo = 'anuncio' AND d.alvo_id = p_id)
$f$;

CREATE OR REPLACE FUNCTION interno.anuncio_caso_aberto(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT EXISTS (SELECT 1 FROM balcao.denuncia n WHERE n.alvo_tipo = 'anuncio' AND n.alvo_id = p_id AND n.estado = 'aberta')
      OR EXISTS (SELECT 1 FROM balcao.contestacao c JOIN balcao.decisao d ON d.id = c.decisao_id
                  WHERE d.alvo_tipo = 'anuncio' AND d.alvo_id = p_id AND c.estado = 'aberta')
$f$;

-- ---------------------------------------------------------------------------
-- 6. Auxiliares da moderação
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.motivo_ok(p text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT COALESCE(p = ANY (ARRAY['item_proibido','fotos_insuficientes','informacao_enganosa','contato_no_texto','replica_sem_marca','fora_do_tema','abuso','fraude','outro']), false) $f$;

CREATE OR REPLACE FUNCTION interno.notificar(p_conta uuid, p_tipo text, p_alvo uuid, p_dados jsonb, p_dedupe text)
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$
  INSERT INTO balcao.notificacao (conta_id, tipo, alvo_id, dados, chave_dedupe) VALUES (p_conta, p_tipo, p_alvo, COALESCE(p_dados, '{}'::jsonb), p_dedupe)
  ON CONFLICT (chave_dedupe) DO NOTHING
$f$;

-- Existe outro moderador/admin ativo que não seja o dono (afetado), o autor da decisão nem denunciante do anúncio?
CREATE OR REPLACE FUNCTION interno.outro_apto(p_alvo uuid, p_afetado uuid, p_decisor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT EXISTS (SELECT 1 FROM balcao.papel pp JOIN balcao.conta cc ON cc.id = pp.conta_id
                  WHERE cc.estado = 'ativa' AND pp.conta_id <> p_afetado AND (p_decisor IS NULL OR pp.conta_id <> p_decisor)
                    AND NOT EXISTS (SELECT 1 FROM balcao.denuncia dn WHERE dn.alvo_tipo = 'anuncio' AND dn.alvo_id = p_alvo AND dn.denunciante_id = pp.conta_id))
$f$;

CREATE OR REPLACE FUNCTION interno.papel_ator(p_papeis jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT CASE WHEN p_papeis ? 'moderador' THEN 'moderador' ELSE 'admin' END $f$;

CREATE OR REPLACE FUNCTION interno.porta(p_sessao_hash text, p_ctx jsonb, p_dados jsonb, p_acao text, p_reaut boolean, OUT p_conta uuid, OUT p_erro jsonb, OUT p_papeis jsonb)
RETURNS record LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN p_erro := interno.erro(400, 'VALIDACAO'); RETURN; END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN p_erro := interno.erro(401, 'NAO_AUTENTICADO'); RETURN; END IF;
  p_erro := interno.exigir_acao(v, p_acao, p_reaut);
  IF p_erro IS NULL THEN p_conta := (v ->> 'conta_id')::uuid; p_papeis := v -> 'papeis'; END IF;
END $f$;

-- Só as chaves permitidas em p_dados (rejeita campos de papel, conta etc. vindos do cliente)
CREATE OR REPLACE FUNCTION interno.chaves_ok(p_dados jsonb, p_permitidas text[])
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) k WHERE k <> ALL (p_permitidas)) $f$;

CREATE OR REPLACE FUNCTION interno.cursor_ler(p_cursor text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS
$f$
BEGIN
  IF p_cursor IS NULL OR p_cursor !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,15}Z\|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('ts', pg_catalog.split_part(p_cursor, '|', 1), 'id', pg_catalog.split_part(p_cursor, '|', 2));
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $f$;

CREATE OR REPLACE FUNCTION interno.cursor_fmt(p_ts timestamptz, p_id uuid)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.to_char(p_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || p_id::text $f$;

-- ---------------------------------------------------------------------------
-- 7. interno.transicionar: mesma regra da 0120, mais (a) quem denunciou o anúncio não decide sobre ele, (b) denunciantes fora
--    do conjunto de moderadores aptos, (c) auditoria das ações de moderação/sistema, (d) decisao_id no resultado
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.transicionar(p_anuncio uuid, p_para text, p_papel text, p_ator uuid, p_versao integer, p_opcoes jsonb, p_req text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  o jsonb := COALESCE(p_opcoes, '{}'::jsonb);
  a balcao.anuncio%ROWTYPE; v_dono uuid; v_conta text; v_pausas text[]; v_ctx jsonb; r jsonb; d record;
  v_agora timestamptz := pg_catalog.clock_timestamp();
  v_para text := p_para; v_final text; v_fechar text[]; v_caso uuid; v_acao text; v_restam boolean := false; v_apagou boolean := false; v_dec uuid;
BEGIN
  IF p_anuncio IS NULL OR p_para IS NULL OR p_para <> ALL (ARRAY['rascunho','pendente','ativo','recusado','pausado','vendido','removido'])
     OR p_papel IS NULL OR p_papel <> ALL (ARRAY['dono','moderador','admin','sistema'])
     OR pg_catalog.jsonb_typeof(o) IS DISTINCT FROM 'object'
     OR (p_ator IS NULL AND p_papel <> 'sistema') OR (p_versao IS NULL AND p_papel <> 'sistema')
     OR (o ? 'motivo' AND (pg_catalog.jsonb_typeof(o -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(o ->> 'motivo') > 200))
     OR (o ? 'nota' AND (pg_catalog.jsonb_typeof(o -> 'nota') IS DISTINCT FROM 'string' OR pg_catalog.char_length(o ->> 'nota') > 500))
     OR (o ? 'origem_pausa' AND (o ->> 'origem_pausa') IS NOT NULL AND (o ->> 'origem_pausa') <> ALL (ARRAY['dono','denuncia','moderador','suspensao','exclusao','inatividade'])) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  BEGIN
    v_caso := (o ->> 'caso_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN interno.erro(400, 'VALIDACAO'); END;

  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = p_anuncio;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (pg_catalog.array_remove(ARRAY[v_dono, p_ator], NULL)) ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_anuncio FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT estado INTO v_conta FROM balcao.conta WHERE id = a.dono_id;
  IF p_papel IN ('moderador','admin') AND p_ator IS NOT NULL AND EXISTS (SELECT 1 FROM balcao.denuncia dn WHERE dn.alvo_tipo = 'anuncio' AND dn.alvo_id = a.id AND dn.denunciante_id = p_ator) THEN
    RETURN interno.erro(403, 'CASO_PROPRIO');   -- quem denunciou o anúncio não decide sobre ele
  END IF;

  IF p_versao IS NOT NULL AND a.versao <> p_versao THEN
    RETURN interno.erro(409, CASE WHEN p_papel IN ('moderador','admin') AND a.estado <> 'pendente' AND o ->> 'estado_visto' = 'pendente' THEN 'JA_DECIDIDO' ELSE 'VERSAO_ALTERADA' END);
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(origem ORDER BY origem), '{}'::text[]) INTO v_pausas FROM balcao.pausa WHERE anuncio_id = a.id AND encerrada_em IS NULL;
  IF a.estado = 'vendido' AND interno.tr_b(o, 'destino_automatico') THEN
    v_para := CASE WHEN pg_catalog.cardinality(v_pausas) > 0 THEN 'pausado' ELSE 'ativo' END;
  END IF;
  SELECT moderador_id, em INTO d FROM balcao.decisao WHERE alvo_tipo = 'anuncio' AND alvo_id = a.id AND acao IN ('recusar','remover') ORDER BY em DESC, id LIMIT 1;

  v_ctx := pg_catalog.jsonb_build_object(
    'donoId', a.dono_id::text, 'contaDonoAtiva', COALESCE(v_conta = 'ativa', false), 'pausasAbertas', pg_catalog.to_jsonb(v_pausas),
    'origemPausa', o -> 'origem_pausa', 'motivo', o -> 'motivo',
    'validacaoCompleta', CASE WHEN a.estado = 'rascunho' AND v_para = 'pendente' THEN interno.anuncio_valido(a.id) ELSE false END,
    'checklistOk', interno.tr_b(o, 'checklist_ok'), 'edicaoSensivel', interno.tr_b(o, 'edicao_sensivel'),
    'edicaoSensivelDesdeAprovacao', a.edicao_sensivel_desde_aprovacao, 'confirmacaoExplicita', interno.tr_b(o, 'confirmacao_explicita'),
    'contestacaoProcedente', interno.tr_b(o, 'contestacao_procedente'), 'justificativaNova', interno.tr_b(o, 'justificativa_nova'),
    'decisorAnteriorId', d.moderador_id::text,
    'decididoEm', CASE WHEN d.em IS NULL THEN NULL ELSE pg_catalog.floor(pg_catalog.date_part('epoch', d.em) * 1000) END,
    'existeOutroModeradorApto', interno.outro_apto(a.id, a.dono_id, d.moderador_id),
    'removidoPor', a.removido_por_tipo, 'origemRemocao', o -> 'origem_remocao', 'temHistorico', interno.anuncio_tem_historico(a.id),
    'vendidoEm', CASE WHEN a.vendido_em IS NULL THEN NULL ELSE pg_catalog.floor(pg_catalog.date_part('epoch', a.vendido_em) * 1000) END,
    'compradorConfirmou', a.confirmado_venda_em IS NOT NULL,
    'agora', pg_catalog.floor(pg_catalog.date_part('epoch', v_agora) * 1000),
    'ativosMaisPendentes', (SELECT pg_catalog.count(*) FROM balcao.anuncio x WHERE x.dono_id = a.dono_id AND x.estado IN ('ativo','pendente')),
    'limiteAnuncios', interno.cfg('anuncio_limite_ativos'), 'diasDesfazer', interno.cfg('anuncio_desfazer_dias'),
    'horasModeradorUnico', interno.cfg('anuncio_moderador_unico_h'));

  r := interno.decidir_transicao(a.estado, v_para, p_papel, p_ator::text, v_ctx);
  IF NOT (r ->> 'ok')::boolean THEN
    -- estados.ts devolve 409 em VALIDACAO_INCOMPLETA; o contrato da API (plano 10.1) a publica como 422
    RETURN interno.erro(CASE WHEN r ->> 'codigo' = 'VALIDACAO_INCOMPLETA' THEN 422 ELSE (r ->> 'http')::integer END, r ->> 'codigo', pg_catalog.jsonb_build_object('mensagem', r ->> 'mensagem'));
  END IF;
  v_final := r ->> 'para';

  -- descarte de rascunho sem histórico: apaga a linha (fotos soltas e marcadas para apagar; o resto cai em cascata)
  IF (r ->> 'apagarLinha')::boolean THEN
    UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL WHERE anuncio_id = a.id;
    INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo, req_id)
    VALUES (a.id, a.estado, 'removido', p_papel, p_ator, a.versao + 1, o ->> 'motivo', p_req);
    DELETE FROM balcao.anuncio WHERE id = a.id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', 'removido', 'versao', a.versao + 1, 'apagado', true));
  END IF;

  -- pausas que esta transição encerra
  v_fechar := CASE
    WHEN a.estado = 'ativo' OR v_final IN ('removido','recusado','rascunho','vendido','pausado') AND NOT (a.estado = 'pausado' AND v_final = 'ativo') THEN '{}'::text[]
    WHEN v_final = 'pendente' THEN ARRAY['dono','inatividade']
    WHEN a.estado = 'pausado' AND v_final = 'ativo' AND p_papel = 'dono' THEN ARRAY['dono','inatividade']
    WHEN a.estado = 'pausado' AND v_final = 'ativo' THEN ARRAY['denuncia','moderador']
    WHEN v_final = 'ativo' THEN ARRAY['dono','inatividade','denuncia','moderador']
    ELSE '{}'::text[] END;
  IF v_final = 'pendente' AND a.estado = 'rascunho' THEN v_fechar := '{}'::text[]; END IF;
  IF a.estado = 'pausado' AND v_final = 'ativo' AND p_papel IN ('moderador','admin') AND EXISTS (SELECT 1 FROM pg_catalog.unnest(v_pausas) x WHERE x <> ALL (v_fechar)) THEN
    v_restam := true;   -- sobrou pausa do dono: o anúncio só volta a ativo quando nenhuma pausa continuar aberta
  END IF;
  IF cardinality(v_fechar) > 0 THEN
    UPDATE balcao.pausa SET encerrada_em = v_agora, encerrada_por = p_ator WHERE anuncio_id = a.id AND encerrada_em IS NULL AND origem = ANY (v_fechar);
  END IF;
  IF v_restam THEN v_final := 'pausado'; END IF;

  IF a.estado = 'ativo' AND v_final = 'pausado' THEN
    INSERT INTO balcao.pausa (anuncio_id, origem, motivo, caso_id, em) VALUES (a.id, o ->> 'origem_pausa', o ->> 'motivo', v_caso, v_agora);
  END IF;

  IF v_final <> a.estado THEN
    UPDATE balcao.anuncio SET
      estado = v_final, versao = versao + 1,
      enviado_em = CASE WHEN v_final = 'pendente' THEN v_agora ELSE enviado_em END,
      aprovado_em = CASE WHEN v_final = 'ativo' AND a.estado IN ('pendente','recusado','removido') THEN v_agora ELSE aprovado_em END,
      vendido_em = CASE WHEN v_final = 'vendido' THEN v_agora WHEN a.estado = 'vendido' THEN NULL ELSE vendido_em END,
      confirmado_venda_em = CASE WHEN v_final = 'vendido' OR a.estado = 'vendido' THEN NULL ELSE confirmado_venda_em END,
      removido_em = CASE WHEN v_final = 'removido' THEN v_agora WHEN a.estado = 'removido' THEN NULL ELSE removido_em END,
      removido_por_tipo = CASE WHEN v_final = 'removido' THEN CASE p_papel WHEN 'dono' THEN 'dono' WHEN 'sistema' THEN 'exclusao' ELSE 'moderador' END
                               WHEN a.estado = 'removido' THEN NULL ELSE removido_por_tipo END,
      edicao_sensivel_desde_aprovacao = CASE WHEN a.estado IN ('ativo','pausado') AND v_final = 'pendente' THEN true
                                             WHEN v_final = 'ativo' AND a.estado IN ('pendente','recusado','removido') THEN false ELSE edicao_sensivel_desde_aprovacao END,
      disponivel_confirmado_em = CASE WHEN v_final = 'ativo' THEN v_agora ELSE disponivel_confirmado_em END
     WHERE id = a.id;
    PERFORM interno.versao_gravar(a.id, p_papel);
  END IF;

  IF p_papel IN ('moderador','admin') THEN
    v_acao := CASE WHEN a.estado = 'pendente' AND v_para = 'ativo' THEN 'aprovar' WHEN a.estado = 'pendente' AND v_para = 'recusado' THEN 'recusar'
                   WHEN v_para = 'removido' THEN 'remover' WHEN a.estado IN ('recusado','removido') AND v_para = 'ativo' THEN 'restaurar'
                   WHEN a.estado = 'ativo' AND v_para = 'pausado' THEN 'pausar' WHEN a.estado = 'pausado' AND v_para = 'ativo' THEN 'reativar' END;
    IF v_acao IS NOT NULL THEN
      INSERT INTO balcao.decisao (alvo_id, afetado_id, moderador_id, acao, motivo, nota, alvo_versao, revisao_unica, em)
      VALUES (a.id, a.dono_id, p_ator, v_acao, o ->> 'motivo', o ->> 'nota', a.versao, (r ->> 'revisaoUnica')::boolean, v_agora) RETURNING id INTO v_dec;
    END IF;
  END IF;
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo, req_id)
  VALUES (a.id, a.estado, v_final, p_papel, p_ator, CASE WHEN v_final <> a.estado THEN a.versao + 1 ELSE a.versao END, o ->> 'motivo', p_req);
  IF p_papel IN ('moderador','admin','sistema') THEN
    PERFORM interno.auditar(p_ator, p_papel, 'anuncio.' || COALESCE(v_acao, 'transicao'), 'anuncio', a.id,
      pg_catalog.jsonb_build_object('estado', a.estado, 'versao', a.versao),
      pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('estado', v_final, 'motivo', o ->> 'motivo', 'origem', o ->> 'origem_pausa', 'revisao_unica', (r ->> 'revisaoUnica')::boolean)), p_req);
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', v_final, 'versao', CASE WHEN v_final <> a.estado THEN a.versao + 1 ELSE a.versao END,
                                                          'pausas_restantes', v_restam, 'revisao_unica', (r ->> 'revisaoUnica')::boolean, 'decisao_id', v_dec));
END $f$;

-- ---------------------------------------------------------------------------
-- 8. Papéis (A22): só admin concede e retira; último admin protegido; admin inicial só por função fechada
-- ---------------------------------------------------------------------------
-- Admin inicial: SEM EXECUTE para ninguém além do dono. O script do PC (scripts/admin-inicial.ts) a chama com a confirmação
-- digitada, como a credencial de migração, dentro de uma transação. Não existe rota.
CREATE OR REPLACE FUNCTION interno.admin_inicial(p_conta uuid, p_confirmacao text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_estado text;
BEGIN
  IF p_conta IS NULL OR p_confirmacao IS DISTINCT FROM 'CRIAR_ADMIN_INICIAL' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  LOCK TABLE balcao.papel IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM balcao.papel WHERE papel = 'admin') THEN RETURN interno.erro(409, 'ADMIN_JA_EXISTE'); END IF;
  SELECT estado INTO v_estado FROM balcao.conta WHERE id = p_conta FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF v_estado <> 'ativa' THEN RETURN interno.erro(409, 'CONTA_INATIVA'); END IF;
  INSERT INTO balcao.papel (conta_id, papel, concedido_por) VALUES (p_conta, 'admin', NULL);
  PERFORM interno.auditar(NULL, 'script', 'papel.admin_inicial', 'conta', p_conta, NULL, pg_catalog.jsonb_build_object('papel', 'admin', 'concedido', true), NULL);
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('conta_id', p_conta, 'papel', 'admin'));
END $f$;

-- PUT /admin/papeis/:contaId/:papel
CREATE OR REPLACE FUNCTION api.papel_conceder(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_adm uuid; v_e jsonb; v_pap jsonb; v_alvo uuid; v_papel text; v_estado text; v_em timestamptz;
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'conta_id'); v_papel := p_dados ->> 'papel';
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id','papel','motivo']) OR v_alvo IS NULL OR v_papel IS NULL OR v_papel <> ALL (ARRAY['moderador','admin'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'papel') IS DISTINCT FROM 'string'
     OR (p_dados ? 'motivo' AND (pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'motivo') NOT BETWEEN 5 AND 500)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  LOCK TABLE balcao.papel IN SHARE ROW EXCLUSIVE MODE;
  SELECT estado INTO v_estado FROM balcao.conta WHERE id = v_alvo FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF v_estado <> 'ativa' THEN RETURN interno.erro(409, 'CONTA_INATIVA'); END IF;
  INSERT INTO balcao.papel (conta_id, papel, concedido_por) VALUES (v_alvo, v_papel, v_adm) ON CONFLICT (conta_id, papel) DO NOTHING;
  SELECT criado_em INTO v_em FROM balcao.papel WHERE conta_id = v_alvo AND papel = v_papel;
  PERFORM interno.revogar_sessoes(v_alvo, NULL, 'papel');
  PERFORM interno.auditar(v_adm, 'admin', 'papel.conceder', 'conta', v_alvo, NULL, pg_catalog.jsonb_build_object('papel', v_papel, 'concedido', true), p_ctx ->> 'req_id');
  PERFORM interno.notificar(v_alvo, 'papel_concedido', NULL, pg_catalog.jsonb_build_object('papel', v_papel), 'papel-c:' || v_alvo::text || ':' || v_papel || ':' || (p_ctx ->> 'req_id'));
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', v_alvo, 'papel', v_papel, 'concedido', true, 'concedido_em', interno.iso(v_em)));
END $f$;

-- DELETE /admin/papeis/:contaId/:papel
CREATE OR REPLACE FUNCTION api.papel_retirar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_adm uuid; v_e jsonb; v_pap jsonb; v_alvo uuid; v_papel text; n integer;
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'conta_id'); v_papel := p_dados ->> 'papel';
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id','papel','motivo']) OR v_alvo IS NULL OR v_papel IS NULL OR v_papel <> ALL (ARRAY['moderador','admin'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'papel') IS DISTINCT FROM 'string' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  LOCK TABLE balcao.papel IN SHARE ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT 1 FROM balcao.papel WHERE conta_id = v_alvo AND papel = v_papel) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF v_papel = 'admin' AND NOT EXISTS (SELECT 1 FROM balcao.papel p JOIN balcao.conta c ON c.id = p.conta_id
                                        WHERE p.papel = 'admin' AND p.conta_id <> v_alvo AND c.estado = 'ativa') THEN
    RETURN interno.erro(409, 'ULTIMO_ADMIN');
  END IF;
  DELETE FROM balcao.papel WHERE conta_id = v_alvo AND papel = v_papel;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM interno.revogar_sessoes(v_alvo, NULL, 'papel');
  PERFORM interno.auditar(v_adm, 'admin', 'papel.retirar', 'conta', v_alvo, pg_catalog.jsonb_build_object('papel', v_papel, 'concedido', true), pg_catalog.jsonb_build_object('papel', v_papel, 'concedido', false), p_ctx ->> 'req_id');
  PERFORM interno.notificar(v_alvo, 'papel_retirado', NULL, pg_catalog.jsonb_build_object('papel', v_papel), 'papel-r:' || v_alvo::text || ':' || v_papel || ':' || (p_ctx ->> 'req_id'));
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', v_alvo, 'papel', v_papel, 'concedido', false, 'removidos', n));
END $f$;

-- GET /admin/papeis/:contaId/:papel (e lista)
CREATE OR REPLACE FUNCTION api.papeis_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_adm uuid; v_e jsonb; v_pap jsonb;
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id']) OR (p_dados ? 'conta_id' AND interno.uuid_ou_nulo(p_dados ->> 'conta_id') IS NULL) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', COALESCE((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('conta_id', p.conta_id, 'papel', p.papel, 'concedido', true, 'concedido_em', interno.iso(p.criado_em)) ORDER BY p.criado_em, p.conta_id)
      FROM balcao.papel p WHERE (NOT p_dados ? 'conta_id') OR p.conta_id = (p_dados ->> 'conta_id')::uuid), '[]'::jsonb)));
END $f$;

-- GET /admin/auditoria
CREATE OR REPLACE FUNCTION api.auditoria_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_adm uuid; v_e jsonb; v_pap jsonb; v_de timestamptz; v_ate timestamptz; v_lim integer; v_cur jsonb;
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite','cursor','ator_id','acao','alvo_tipo','de','ate'])
     OR (p_dados ? 'limite' AND NOT interno.num_ok(p_dados -> 'limite', 1, 50, true))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL)
     OR (p_dados ? 'ator_id' AND interno.uuid_ou_nulo(p_dados ->> 'ator_id') IS NULL)
     OR (p_dados ? 'acao' AND (p_dados ->> 'acao') !~ '^[a-z_.]{2,60}$') OR (p_dados ? 'alvo_tipo' AND (p_dados ->> 'alvo_tipo') !~ '^[a-z_]{2,40}$') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  BEGIN
    v_de := (p_dados ->> 'de')::timestamptz; v_ate := (p_dados ->> 'ate')::timestamptz;
  EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  v_lim := (p_dados ->> 'limite')::integer; v_cur := interno.cursor_ler(p_dados ->> 'cursor');
  RETURN interno.resp(200, interno.auditoria_ler(v_lim, (v_cur ->> 'ts')::timestamptz, (v_cur ->> 'id')::uuid, (p_dados ->> 'ator_id')::uuid, p_dados ->> 'acao', p_dados ->> 'alvo_tipo', v_de, v_ate));
END $f$;

-- ---------------------------------------------------------------------------
-- 9. Fila e detalhe da moderação (A23): pendentes do mais antigo ao mais novo; denúncias e contestações idem
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.moderacao_fila(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_tipo text := p_dados ->> 'tipo'; v_max integer; v_lim integer; v_cur jsonb;
  v_ts timestamptz; v_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_max := interno.cfg('moderacao_pagina_max');
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','limite','cursor']) OR v_tipo IS NULL OR v_tipo <> ALL (ARRAY['anuncios','denuncias','contestacoes'])
     OR (p_dados ? 'limite' AND NOT interno.num_ok(p_dados -> 'limite', 1, v_max, true))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_lim := COALESCE((p_dados ->> 'limite')::integer, LEAST(20, v_max));
  v_cur := interno.cursor_ler(p_dados ->> 'cursor');
  IF v_cur IS NOT NULL THEN v_ts := (v_cur ->> 'ts')::timestamptz; v_id := (v_cur ->> 'id')::uuid; END IF;

  IF v_tipo = 'anuncios' THEN
    WITH x AS (SELECT a.id, a.numero, a.titulo, a.estado, a.enviado_em, a.dono_id FROM balcao.anuncio a
                WHERE a.estado = 'pendente' AND a.enviado_em IS NOT NULL AND (v_ts IS NULL OR (a.enviado_em, a.id) > (v_ts, v_id))
                ORDER BY a.enviado_em, a.id LIMIT v_lim + 1),
         n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.enviado_em, x.id) AS rn FROM x)
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'codigo', '#NUM-' || n.numero, 'titulo', COALESCE(n.titulo, ''), 'estado', n.estado,
             'enviado_em', interno.iso(n.enviado_em), 'proprio', n.dono_id = v_conta,
             'pausas_abertas', COALESCE((SELECT pg_catalog.jsonb_agg(p.origem ORDER BY p.origem) FROM balcao.pausa p WHERE p.anuncio_id = n.id AND p.encerrada_em IS NULL), '[]'::jsonb))
             ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
           pg_catalog.max(interno.cursor_fmt(n.enviado_em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
      INTO v_itens, v_prox, v_cnt FROM n;
  ELSIF v_tipo = 'denuncias' THEN
    WITH x AS (SELECT d.id, d.alvo_tipo, d.alvo_id, d.motivo, d.em, d.denunciante_id FROM balcao.denuncia d
                WHERE d.estado = 'aberta' AND (v_ts IS NULL OR (d.em, d.id) > (v_ts, v_id)) ORDER BY d.em, d.id LIMIT v_lim + 1),
         n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.em, x.id) AS rn FROM x)
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'alvo_tipo', n.alvo_tipo, 'alvo_id', n.alvo_id, 'motivo', n.motivo, 'criada_em', interno.iso(n.em),
             'prioridade', EXISTS (SELECT 1 FROM balcao.pausa p WHERE p.anuncio_id = n.alvo_id AND p.origem = 'denuncia' AND p.encerrada_em IS NULL),
             'proprio', n.denunciante_id = v_conta OR EXISTS (SELECT 1 FROM balcao.anuncio a WHERE a.id = n.alvo_id AND a.dono_id = v_conta))
             ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
           pg_catalog.max(interno.cursor_fmt(n.em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
      INTO v_itens, v_prox, v_cnt FROM n;
  ELSE
    WITH x AS (SELECT c.id, c.decisao_id, c.criada_em, c.autor_id, d.moderador_id FROM balcao.contestacao c JOIN balcao.decisao d ON d.id = c.decisao_id
                WHERE c.estado = 'aberta' AND (v_ts IS NULL OR (c.criada_em, c.id) > (v_ts, v_id)) ORDER BY c.criada_em, c.id LIMIT v_lim + 1),
         n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.criada_em, x.id) AS rn FROM x)
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'decisao_id', n.decisao_id, 'criada_em', interno.iso(n.criada_em),
             'proprio', n.autor_id = v_conta, 'decisor_anterior_e_voce', n.moderador_id = v_conta) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
           pg_catalog.max(interno.cursor_fmt(n.criada_em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
      INTO v_itens, v_prox, v_cnt FROM n;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- GET /moderacao/:tipo/:id. Sem e-mail, telefone nem autor da denúncia.
CREATE OR REPLACE FUNCTION api.moderacao_detalhe(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_tipo text := p_dados ->> 'tipo'; v_id uuid; a balcao.anuncio%ROWTYPE; dn balcao.denuncia%ROWTYPE;
  ct balcao.contestacao%ROWTYPE; d balcao.decisao%ROWTYPE; v_dono balcao.conta%ROWTYPE;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','id']) OR v_id IS NULL OR v_tipo IS NULL OR v_tipo <> ALL (ARRAY['anuncios','denuncias','contestacoes']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF v_tipo = 'anuncios' THEN
    SELECT * INTO a FROM balcao.anuncio WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO v_dono FROM balcao.conta WHERE id = a.dono_id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'anuncios', 'anuncio', interno.anuncio_dono_json(a.id), 'proprio', a.dono_id = v_conta,
      'dono', pg_catalog.jsonb_build_object('id', v_dono.id, 'nome', v_dono.nome, 'uf', v_dono.uf, 'conta_nova', v_dono.confianca = 'nova'),
      'denuncias', pg_catalog.jsonb_build_object('abertas', (SELECT pg_catalog.count(DISTINCT x.denunciante_id) FROM balcao.denuncia x WHERE x.alvo_tipo = 'anuncio' AND x.alvo_id = a.id AND x.estado = 'aberta'),
                   'motivos', COALESCE((SELECT pg_catalog.jsonb_agg(x.motivo ORDER BY x.em) FROM balcao.denuncia x WHERE x.alvo_tipo = 'anuncio' AND x.alvo_id = a.id AND x.estado = 'aberta'), '[]'::jsonb)),
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(h.em), 'tipo', 'transicao', 'resumo', COALESCE(h.de, 'novo') || ' > ' || h.para) ORDER BY h.em DESC)
                              FROM (SELECT * FROM balcao.anuncio_evento e WHERE e.anuncio_id = a.id ORDER BY e.em DESC LIMIT 100) h), '[]'::jsonb),
      'historico_preco', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(p.em), 'preco_centavos', p.novo) ORDER BY p.em DESC)
                                    FROM (SELECT * FROM balcao.preco_historico x WHERE x.anuncio_id = a.id ORDER BY x.em DESC LIMIT 100) p), '[]'::jsonb)));
  ELSIF v_tipo = 'denuncias' THEN
    SELECT * INTO dn FROM balcao.denuncia WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO a FROM balcao.anuncio WHERE id = dn.alvo_id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'denuncias', 'texto', dn.texto, 'estado', dn.estado,
      'item', pg_catalog.jsonb_build_object('id', dn.id, 'alvo_tipo', dn.alvo_tipo, 'alvo_id', dn.alvo_id, 'motivo', dn.motivo, 'criada_em', interno.iso(dn.em)),
      'versao', a.versao, 'proprio', dn.denunciante_id = v_conta OR a.dono_id = v_conta,
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(x.em), 'tipo', 'denuncia', 'resumo', x.motivo) ORDER BY x.em)
                              FROM balcao.denuncia x WHERE x.alvo_tipo = dn.alvo_tipo AND x.alvo_id = dn.alvo_id), '[]'::jsonb)));
  ELSE
    SELECT * INTO ct FROM balcao.contestacao WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO d FROM balcao.decisao WHERE id = ct.decisao_id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'contestacoes',
      'item', pg_catalog.jsonb_build_object('id', ct.id, 'decisao_id', ct.decisao_id, 'texto', COALESCE(ct.texto, ''), 'estado', ct.estado, 'criada_em', interno.iso(ct.criada_em), 'resultado_em', CASE WHEN ct.decidida_em IS NULL THEN NULL ELSE interno.iso(ct.decidida_em) END),
      'decisao', pg_catalog.jsonb_build_object('id', d.id, 'alvo_tipo', d.alvo_tipo, 'acao', d.acao, 'motivo', COALESCE(d.motivo, ''), 'nota', d.nota, 'em', interno.iso(d.em)),
      'versao', CASE WHEN d.alvo_tipo = 'anuncio' THEN (SELECT x.versao FROM balcao.anuncio x WHERE x.id = d.alvo_id) ELSE (SELECT x.versao FROM balcao.conta x WHERE x.id = d.alvo_id) END,
      'decisor_anterior_e_voce', d.moderador_id = v_conta, 'proprio', ct.autor_id = v_conta,
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(h.em), 'tipo', 'decisao', 'resumo', h.acao) ORDER BY h.em)
                              FROM balcao.decisao h WHERE h.alvo_tipo = d.alvo_tipo AND h.alvo_id = d.alvo_id), '[]'::jsonb)));
  END IF;
END $f$;

-- ---------------------------------------------------------------------------
-- 10. Decisões, denúncias, contestações, sanções e notificações
-- ---------------------------------------------------------------------------
-- POST /moderacao/anuncios/:id/decisao (A23): aprovar exige a versão vista e o checklist; recusar/remover/pausar exigem motivo da lista
CREATE OR REPLACE FUNCTION api.moderacao_decidir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_papel text; v_id uuid; v_acao text; v_ver integer; v_motivo text; v_nota text; v_flag boolean;
  a balcao.anuncio%ROWTYPE; v_op jsonb; r jsonb; v_para text; v_orig text[]; v_tipo text; v_dec uuid; v_corpo jsonb; v_req text := p_ctx ->> 'req_id';
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_papel := interno.papel_ator(v_pap);
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id'); v_acao := p_dados ->> 'acao';
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','acao','motivo','nota','versao','checklist','encerrar_pausas']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string'
     OR v_acao <> ALL (ARRAY['aprovar','recusar','pausar','reativar','encerrar_pausas','remover'])
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2000000000, true), false)
     OR (p_dados ? 'motivo' AND (pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR NOT interno.motivo_ok(p_dados ->> 'motivo')))
     OR (p_dados ? 'nota' AND (pg_catalog.jsonb_typeof(p_dados -> 'nota') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'nota') > 500))
     OR (p_dados ? 'encerrar_pausas' AND pg_catalog.jsonb_typeof(p_dados -> 'encerrar_pausas') IS DISTINCT FROM 'boolean')
     OR (p_dados ? 'checklist' AND (pg_catalog.jsonb_typeof(p_dados -> 'checklist') IS DISTINCT FROM 'object'
           OR NOT interno.chaves_ok(p_dados -> 'checklist', ARRAY['fotos','texto','itens_proibidos','replica','sem_contato'])
           OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(p_dados -> 'checklist') c WHERE pg_catalog.jsonb_typeof(c.value) <> 'boolean')))
     OR (v_acao = 'aprovar' AND NOT p_dados ? 'checklist') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ver := (p_dados ->> 'versao')::integer; v_motivo := p_dados ->> 'motivo'; v_nota := p_dados ->> 'nota';
  v_flag := COALESCE((p_dados ->> 'encerrar_pausas')::boolean, false);
  SELECT * INTO a FROM balcao.anuncio WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;

  IF v_acao = 'encerrar_pausas' OR (v_acao = 'pausar' AND a.estado = 'vendido') THEN
    PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[a.dono_id, v_conta]) ORDER BY id FOR UPDATE;
    SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    IF a.dono_id = v_conta OR EXISTS (SELECT 1 FROM balcao.denuncia dn WHERE dn.alvo_tipo = 'anuncio' AND dn.alvo_id = a.id AND dn.denunciante_id = v_conta) THEN
      RETURN interno.erro(403, 'CASO_PROPRIO');
    END IF;
    IF a.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
    IF v_acao = 'pausar' THEN
      r := interno.pausa_registrar(a.id, 'moderador', v_papel, v_conta, v_motivo, NULL, v_req);
      v_tipo := 'anuncio_pausado';
    ELSE
      v_orig := ARRAY(SELECT p.origem FROM balcao.pausa p WHERE p.anuncio_id = a.id AND p.encerrada_em IS NULL AND p.origem IN ('denuncia','moderador','suspensao') ORDER BY p.origem);
      IF pg_catalog.cardinality(v_orig) = 0 THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
      r := interno.pausa_encerrar(a.id, v_orig, v_papel, v_conta, v_flag, v_req);
      v_tipo := 'pausa_encerrada';
    END IF;
    IF (r ->> 'status')::integer <> 200 THEN RETURN r; END IF;
    PERFORM interno.auditar(v_conta, v_papel, 'anuncio.' || v_acao, 'anuncio', a.id, pg_catalog.jsonb_build_object('estado', a.estado, 'versao', a.versao),
      pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('estado', a.estado, 'motivo', v_motivo)), v_req);
    PERFORM interno.notificar(a.dono_id, v_tipo, a.id, pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('acao', v_acao, 'motivo', v_motivo)), 'dec:' || a.id::text || ':' || v_req);
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('decisao_id', a.id, 'estado', a.estado, 'versao', a.versao, 'revisao_sem_segundo_moderador', false));
  END IF;

  v_op := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('motivo', v_motivo, 'nota', v_nota));
  v_para := CASE v_acao WHEN 'aprovar' THEN 'ativo' WHEN 'recusar' THEN 'recusado' WHEN 'remover' THEN 'removido' WHEN 'pausar' THEN 'pausado' WHEN 'reativar' THEN 'ativo' END;
  v_tipo := CASE v_acao WHEN 'aprovar' THEN 'anuncio_aprovado' WHEN 'recusar' THEN 'anuncio_recusado' WHEN 'remover' THEN 'anuncio_removido'
                        WHEN 'pausar' THEN 'anuncio_pausado' ELSE 'anuncio_reativado' END;
  IF v_acao = 'aprovar' THEN
    v_op := v_op || pg_catalog.jsonb_build_object('checklist_ok', (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_each(p_dados -> 'checklist') c WHERE c.value = 'true'::jsonb) = 5,
                                                  'estado_visto', 'pendente', 'confirmacao_explicita', v_flag);
  ELSIF v_acao = 'recusar' THEN
    v_op := v_op || pg_catalog.jsonb_build_object('estado_visto', 'pendente');
  ELSIF v_acao = 'pausar' THEN
    v_op := v_op || pg_catalog.jsonb_build_object('origem_pausa', 'moderador');
  ELSIF v_acao = 'reativar' THEN
    v_op := v_op || pg_catalog.jsonb_build_object('confirmacao_explicita', v_flag);
  END IF;
  r := interno.transicionar(v_id, v_para, v_papel, v_conta, v_ver, v_op, v_req);
  IF (r ->> 'status')::integer <> 200 THEN RETURN r; END IF;
  v_corpo := r -> 'corpo'; v_dec := (v_corpo ->> 'decisao_id')::uuid;
  PERFORM interno.notificar(a.dono_id, v_tipo, a.id, pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('acao', v_acao, 'motivo', v_motivo)), 'dec:' || COALESCE(v_dec::text, a.id::text || ':' || v_req));
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('decisao_id', COALESCE(v_dec, a.id), 'estado', v_corpo ->> 'estado', 'versao', (v_corpo ->> 'versao')::integer,
                                                         'revisao_sem_segundo_moderador', COALESCE((v_corpo ->> 'revisao_unica')::boolean, false)));
END $f$;

-- POST /denuncias (A25, A26): uma por alvo por conta para sempre, até 10/dia; a 3ª conta distinta do ciclo aberto pausa e notifica
CREATE OR REPLACE FUNCTION api.denuncia_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_alvo uuid; v_dono uuid; a balcao.anuncio%ROWTYPE; v_id uuid; v_n integer; v_prim timestamptz; v_cont integer; r jsonb;
  v_req text := p_ctx ->> 'req_id';
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'denunciar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'alvo_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['alvo_tipo','alvo_id','motivo','texto']) OR v_alvo IS NULL OR p_dados ->> 'alvo_tipo' IS DISTINCT FROM 'anuncio'
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR NOT interno.motivo_ok(p_dados ->> 'motivo')
     OR (p_dados ? 'texto' AND NOT COALESCE(interno.txt_ok(p_dados -> 'texto', 1000), false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = v_alvo;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_dono, v_conta]) ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = v_alvo FOR UPDATE;
  IF NOT FOUND OR NOT interno.anuncio_publico(a.id) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- só se denuncia o que se vê
  IF a.dono_id = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
  IF EXISTS (SELECT 1 FROM balcao.denuncia WHERE denunciante_id = v_conta AND alvo_tipo = 'anuncio' AND alvo_id = a.id) THEN RETURN interno.erro(409, 'DENUNCIA_DUPLICADA'); END IF;
  SELECT pg_catalog.count(*), pg_catalog.min(em) INTO v_n, v_prim FROM balcao.denuncia WHERE denunciante_id = v_conta AND em > pg_catalog.clock_timestamp() - interval '24 hours';
  IF v_n >= interno.cfg('denuncia_limite_dia') THEN RETURN interno.erro_429(v_prim + interval '24 hours'); END IF;
  INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo, texto)
  VALUES (v_conta, 'anuncio', a.id, p_dados ->> 'motivo', p_dados ->> 'texto') RETURNING id INTO v_id;
  SELECT pg_catalog.count(DISTINCT denunciante_id) INTO v_cont FROM balcao.denuncia WHERE alvo_tipo = 'anuncio' AND alvo_id = a.id AND estado = 'aberta';
  IF v_cont >= interno.cfg('denuncia_limiar') AND NOT EXISTS (SELECT 1 FROM balcao.pausa WHERE anuncio_id = a.id AND origem = 'denuncia' AND encerrada_em IS NULL) THEN
    r := interno.pausa_registrar(a.id, 'denuncia', 'sistema', NULL, 'denuncias_de_contas_distintas', v_id, v_req);
    IF (r ->> 'status')::integer <> 200 THEN RAISE EXCEPTION 'pausa por denúncia falhou: %', r -> 'corpo' ->> 'codigo' USING ERRCODE = 'internal_error'; END IF;
    IF a.estado = 'vendido' THEN
      PERFORM interno.auditar(NULL, 'sistema', 'anuncio.pausar_denuncia', 'anuncio', a.id, pg_catalog.jsonb_build_object('estado', 'vendido', 'versao', a.versao),
        pg_catalog.jsonb_build_object('estado', 'vendido', 'origem', 'denuncia', 'contagem', v_cont), v_req);
    END IF;
    PERFORM interno.notificar(a.dono_id, 'anuncio_pausado_denuncia', a.id, '{}'::jsonb, 'pausa-denuncia:' || v_id::text);
  END IF;
  RETURN interno.resp(202, pg_catalog.jsonb_build_object('aceito', true));
END $f$;

-- POST /moderacao/denuncias/:id/decisao
CREATE OR REPLACE FUNCTION api.denuncia_decidir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_papel text; v_id uuid; v_res text; v_acao text; v_motivo text; v_ver integer; dn balcao.denuncia%ROWTYPE; a balcao.anuncio%ROWTYPE;
  r jsonb; v_corpo jsonb; v_dec uuid; v_req text := p_ctx ->> 'req_id'; v_estado text; v_versao integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_papel := interno.papel_ator(v_pap);
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id'); v_res := p_dados ->> 'resultado'; v_acao := COALESCE(p_dados ->> 'acao', 'nenhuma'); v_motivo := p_dados ->> 'motivo';
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','resultado','acao','motivo','justificativa','versao']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'resultado') IS DISTINCT FROM 'string' OR v_res <> ALL (ARRAY['procedente','improcedente'])
     OR (p_dados ? 'acao' AND (pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string' OR v_acao <> ALL (ARRAY['nenhuma','pausar_anuncio','remover_anuncio'])))
     OR (v_res = 'improcedente' AND v_acao <> 'nenhuma')
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR NOT interno.motivo_ok(v_motivo)
     OR pg_catalog.jsonb_typeof(p_dados -> 'justificativa') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'justificativa') NOT BETWEEN 10 AND 1000
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2000000000, true), false) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ver := (p_dados ->> 'versao')::integer;
  SELECT * INTO dn FROM balcao.denuncia WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT * INTO a FROM balcao.anuncio WHERE id = dn.alvo_id;
  IF NOT FOUND THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[a.dono_id, v_conta]) ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = dn.alvo_id FOR UPDATE;
  SELECT * INTO dn FROM balcao.denuncia WHERE id = v_id FOR UPDATE;
  IF dn.estado <> 'aberta' THEN RETURN interno.erro(409, 'JA_DECIDIDO'); END IF;
  IF a.dono_id = v_conta OR EXISTS (SELECT 1 FROM balcao.denuncia x WHERE x.alvo_tipo = 'anuncio' AND x.alvo_id = a.id AND x.denunciante_id = v_conta) THEN
    RETURN interno.erro(403, 'CASO_PROPRIO');
  END IF;
  IF a.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  v_estado := a.estado; v_versao := a.versao;
  IF v_res = 'procedente' AND v_acao = 'pausar_anuncio' AND a.estado IN ('ativo','vendido') THEN
    IF a.estado = 'ativo' THEN
      r := interno.transicionar(a.id, 'pausado', v_papel, v_conta, a.versao, pg_catalog.jsonb_build_object('motivo', v_motivo, 'origem_pausa', 'moderador'), v_req);
    ELSE
      r := interno.pausa_registrar(a.id, 'moderador', v_papel, v_conta, v_motivo, NULL, v_req);
    END IF;
    IF (r ->> 'status')::integer <> 200 THEN RETURN r; END IF;
  ELSIF v_res = 'procedente' AND v_acao = 'pausar_anuncio' AND a.estado <> 'pausado' THEN
    RETURN interno.erro(409, 'TRANSICAO_INVALIDA');
  ELSIF v_res = 'procedente' AND v_acao = 'remover_anuncio' THEN
    r := interno.transicionar(a.id, 'removido', v_papel, v_conta, a.versao, pg_catalog.jsonb_build_object('motivo', v_motivo), v_req);
    IF (r ->> 'status')::integer <> 200 THEN RETURN r; END IF;
  END IF;
  IF r IS NOT NULL THEN
    v_corpo := r -> 'corpo'; v_dec := (v_corpo ->> 'decisao_id')::uuid; v_estado := v_corpo ->> 'estado'; v_versao := COALESCE((v_corpo ->> 'versao')::integer, a.versao);
    PERFORM interno.notificar(a.dono_id, CASE v_acao WHEN 'remover_anuncio' THEN 'anuncio_removido' ELSE 'anuncio_pausado' END, a.id,
      pg_catalog.jsonb_build_object('acao', v_acao, 'motivo', v_motivo), 'den:' || dn.id::text);
  END IF;
  UPDATE balcao.denuncia SET estado = v_res, encerrada_em = COALESCE(encerrada_em, pg_catalog.clock_timestamp()), decidida_por = v_conta,
         decisao_motivo = v_motivo, justificativa = p_dados ->> 'justificativa' WHERE id = dn.id;
  PERFORM interno.auditar(v_conta, v_papel, 'denuncia.decidir', 'anuncio', a.id, pg_catalog.jsonb_build_object('estado', 'aberta'),
    pg_catalog.jsonb_build_object('resultado', v_res, 'acao', v_acao, 'motivo', v_motivo), v_req);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('decisao_id', COALESCE(v_dec, dn.id), 'estado', v_estado, 'versao', v_versao, 'revisao_sem_segundo_moderador', false));
END $f$;

-- POST /contestacoes (A27): uma por decisão, até 30 dias, texto até 1000, só o afetado
CREATE OR REPLACE FUNCTION api.contestacao_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_pap jsonb; v_dec uuid; d balcao.decisao%ROWTYPE; v_prazo timestamptz; v_id uuid; v_criada timestamptz;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'contestar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_dec := interno.uuid_ou_nulo(p_dados ->> 'decisao_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['decisao_id','texto']) OR v_dec IS NULL OR (p_dados ? 'texto' AND NOT COALESCE(interno.txt_ok(p_dados -> 'texto', 1000), false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO d FROM balcao.decisao WHERE id = v_dec;
  IF NOT FOUND OR d.afetado_id <> v_conta THEN
    PERFORM interno.registrar_negado(v_conta, 'contestacao_criar', v_dec, p_ctx);
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF d.acao NOT IN ('recusar','remover','suspender','banir') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  IF EXISTS (SELECT 1 FROM balcao.contestacao WHERE decisao_id = d.id) THEN RETURN interno.erro(409, 'CONTESTACAO_DUPLICADA'); END IF;
  v_prazo := d.em + interno.cfg('contestacao_prazo_dias') * interval '1 day';
  IF pg_catalog.clock_timestamp() > v_prazo THEN RETURN interno.erro(409, 'PRAZO_CONTESTACAO_EXPIRADO'); END IF;
  INSERT INTO balcao.contestacao (decisao_id, autor_id, texto, prazo_ate) VALUES (d.id, v_conta, p_dados ->> 'texto', v_prazo) RETURNING id, criada_em INTO v_id, v_criada;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('id', v_id, 'decisao_id', d.id, 'texto', COALESCE(p_dados ->> 'texto', ''), 'estado', 'aberta',
                                                         'criada_em', interno.iso(v_criada), 'resultado_em', NULL));
END $f$;

-- POST /moderacao/contestacoes/:id/decisao: moderador diferente; moderador único (24 h + justificativa + marca + aviso); procedente restaura acima do limite
CREATE OR REPLACE FUNCTION api.contestacao_decidir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_papel text; v_id uuid; v_res text; v_acao text; v_motivo text; v_just text; v_ver integer;
  ct balcao.contestacao%ROWTYPE; d balcao.decisao%ROWTYPE; a balcao.anuncio%ROWTYPE; cn balcao.conta%ROWTYPE; s balcao.sancao%ROWTYPE;
  v_unica boolean := false; v_m jsonb; v_ctx jsonb; r jsonb; v_req text := p_ctx ->> 'req_id'; v_estado text; v_versao integer; v_achou boolean := false; v_nova uuid;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_papel := interno.papel_ator(v_pap);
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id'); v_res := p_dados ->> 'resultado'; v_acao := p_dados ->> 'acao'; v_motivo := p_dados ->> 'motivo'; v_just := p_dados ->> 'justificativa';
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','resultado','acao','motivo','justificativa','versao']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'resultado') IS DISTINCT FROM 'string' OR v_res <> ALL (ARRAY['procedente','improcedente'])
     OR (p_dados ? 'acao' AND (pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string' OR v_acao <> CASE v_res WHEN 'procedente' THEN 'restaurar' ELSE 'manter' END))
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR NOT interno.motivo_ok(v_motivo)
     OR pg_catalog.jsonb_typeof(p_dados -> 'justificativa') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_just) NOT BETWEEN 10 AND 1000
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2000000000, true), false) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ver := (p_dados ->> 'versao')::integer;
  SELECT * INTO ct FROM balcao.contestacao WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT * INTO d FROM balcao.decisao WHERE id = ct.decisao_id;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[d.afetado_id, v_conta]) ORDER BY id FOR UPDATE;
  IF d.alvo_tipo = 'anuncio' THEN
    SELECT * INTO a FROM balcao.anuncio WHERE id = d.alvo_id FOR UPDATE;
    v_achou := FOUND;
  END IF;
  SELECT * INTO ct FROM balcao.contestacao WHERE id = v_id FOR UPDATE;
  IF ct.estado <> 'aberta' THEN RETURN interno.erro(409, 'JA_DECIDIDO'); END IF;
  IF v_conta = ct.autor_id OR v_conta = d.afetado_id
     OR (d.alvo_tipo = 'anuncio' AND EXISTS (SELECT 1 FROM balcao.denuncia x WHERE x.alvo_tipo = 'anuncio' AND x.alvo_id = d.alvo_id AND x.denunciante_id = v_conta)) THEN
    RETURN interno.erro(403, 'CASO_PROPRIO');
  END IF;
  SELECT * INTO cn FROM balcao.conta WHERE id = d.afetado_id;
  v_versao := CASE WHEN d.alvo_tipo = 'anuncio' THEN a.versao ELSE cn.versao END;
  IF d.alvo_tipo = 'anuncio' AND NOT v_achou THEN
    IF v_res = 'procedente' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  ELSIF v_versao <> v_ver THEN
    RETURN interno.erro(409, 'VERSAO_ALTERADA');
  END IF;
  -- moderador diferente do que decidiu; sem outro apto: só após 24 h e com justificativa (sempre exigida aqui)
  v_ctx := pg_catalog.jsonb_build_object('decisorAnteriorId', d.moderador_id::text, 'existeOutroModeradorApto', interno.outro_apto(d.alvo_id, d.afetado_id, d.moderador_id),
    'decididoEm', pg_catalog.floor(pg_catalog.date_part('epoch', d.em) * 1000), 'agora', pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp()) * 1000),
    'horasModeradorUnico', interno.cfg('anuncio_moderador_unico_h'), 'justificativaNova', true);
  v_m := interno.tr_moderador_diferente(v_conta::text, v_ctx);
  IF NOT (v_m ->> 'ok')::boolean THEN RETURN interno.erro((v_m ->> 'http')::integer, v_m ->> 'codigo', pg_catalog.jsonb_build_object('mensagem', v_m ->> 'mensagem')); END IF;
  v_unica := (v_m ->> 'revisao')::boolean;

  v_estado := CASE v_res WHEN 'procedente' THEN 'procedente' ELSE 'improcedente' END;
  IF v_res = 'procedente' THEN
    IF d.alvo_tipo = 'anuncio' THEN
      r := interno.transicionar(a.id, 'ativo', v_papel, v_conta, a.versao,
             pg_catalog.jsonb_build_object('motivo', v_motivo, 'contestacao_procedente', true, 'justificativa_nova', true), v_req);
      IF (r ->> 'status')::integer <> 200 THEN RETURN r; END IF;
      v_nova := (r -> 'corpo' ->> 'decisao_id')::uuid; v_versao := (r -> 'corpo' ->> 'versao')::integer;
    ELSE
      SELECT * INTO s FROM balcao.sancao WHERE decisao_id = d.id FOR UPDATE;
      IF FOUND AND s.encerrada_em IS NULL THEN
        UPDATE balcao.sancao SET encerrada_em = pg_catalog.clock_timestamp(), encerrada_motivo = 'contestacao' WHERE id = s.id;
        UPDATE balcao.conta SET estado = 'ativa', versao = versao + 1 WHERE id = d.afetado_id AND estado IN ('suspensa','banida') RETURNING versao INTO v_versao;
        INSERT INTO balcao.decisao (alvo_tipo, alvo_id, afetado_id, moderador_id, acao, motivo, alvo_versao, revisao_unica)
        VALUES ('conta', d.afetado_id, d.afetado_id, v_conta, 'reintegrar', v_motivo, COALESCE(v_versao, cn.versao), v_unica) RETURNING id INTO v_nova;
        PERFORM interno.auditar(v_conta, v_papel, 'sancao.reintegrar', 'conta', d.afetado_id, pg_catalog.jsonb_build_object('estado', cn.estado),
          pg_catalog.jsonb_build_object('estado', 'ativa', 'motivo', v_motivo, 'revisao_unica', v_unica), v_req);
      END IF;
      v_versao := COALESCE(v_versao, cn.versao);
    END IF;
  END IF;
  UPDATE balcao.contestacao SET estado = v_estado, revisor_id = v_conta, motivo = v_motivo, justificativa = v_just, revisao_unica = v_unica, decidida_em = pg_catalog.clock_timestamp()
   WHERE id = ct.id;
  PERFORM interno.auditar(v_conta, v_papel, 'contestacao.decidir', 'contestacao', ct.id, pg_catalog.jsonb_build_object('estado', 'aberta'),
    pg_catalog.jsonb_build_object('resultado', v_estado, 'motivo', v_motivo, 'revisao_unica', v_unica), v_req);
  PERFORM interno.notificar(d.afetado_id, 'contestacao_decidida', ct.id, pg_catalog.jsonb_build_object('resultado', v_estado, 'revisao_unica', v_unica), 'cont:' || ct.id::text);
  IF v_unica THEN
    PERFORM interno.notificar(d.afetado_id, 'revisao_sem_segundo_moderador', ct.id, '{}'::jsonb, 'rev-unica:' || ct.id::text);
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('decisao_id', COALESCE(v_nova, ct.id), 'estado', v_estado, 'versao', v_versao, 'revisao_sem_segundo_moderador', v_unica));
END $f$;

-- GET /decisoes (própria pessoa; nunca revela quem decidiu)
CREATE OR REPLACE FUNCTION api.decisoes_minhas(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_pap jsonb; v_lim integer; v_cur jsonb; v_ts timestamptz; v_id uuid; v_itens jsonb; v_prox text; v_cnt integer; v_dias integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'ler', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite','cursor']) OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, 50, true), false))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_lim := COALESCE((p_dados ->> 'limite')::integer, 20); v_cur := interno.cursor_ler(p_dados ->> 'cursor'); v_dias := interno.cfg('contestacao_prazo_dias');
  IF v_cur IS NOT NULL THEN v_ts := (v_cur ->> 'ts')::timestamptz; v_id := (v_cur ->> 'id')::uuid; END IF;
  WITH x AS (SELECT d.*, c.id AS cid FROM balcao.decisao d LEFT JOIN balcao.contestacao c ON c.decisao_id = d.id
              WHERE d.afetado_id = v_conta AND d.acao IN ('recusar','remover','suspender','banir') AND (v_ts IS NULL OR (d.em, d.id) < (v_ts, v_id))
              ORDER BY d.em DESC, d.id DESC LIMIT v_lim + 1),
       n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.em DESC, x.id DESC) AS rn FROM x)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'alvo_tipo', n.alvo_tipo,
           'alvo_resumo', CASE WHEN n.alvo_tipo = 'conta' THEN 'Sua conta' ELSE COALESCE((SELECT x2.titulo FROM balcao.anuncio x2 WHERE x2.id = n.alvo_id), 'Anúncio removido') END,
           'tipo', CASE n.acao WHEN 'recusar' THEN 'recusa' WHEN 'remover' THEN 'remocao' ELSE 'suspensao' END, 'acao', n.acao,
           'motivo', COALESCE(n.motivo, ''), 'nota', n.nota, 'em', interno.iso(n.em), 'contestavel_ate', interno.iso(n.em + v_dias * interval '1 day'),
           'contestada', n.cid IS NOT NULL, 'contestacao_id', n.cid) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(interno.cursor_fmt(n.em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
    INTO v_itens, v_prox, v_cnt FROM n;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- GET /contestacoes (as próprias)
CREATE OR REPLACE FUNCTION api.contestacoes_minhas(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_pap jsonb; v_lim integer; v_cur jsonb; v_ts timestamptz; v_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'ler', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite','cursor']) OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, 50, true), false))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_lim := COALESCE((p_dados ->> 'limite')::integer, 20); v_cur := interno.cursor_ler(p_dados ->> 'cursor');
  IF v_cur IS NOT NULL THEN v_ts := (v_cur ->> 'ts')::timestamptz; v_id := (v_cur ->> 'id')::uuid; END IF;
  WITH x AS (SELECT c.* FROM balcao.contestacao c WHERE c.autor_id = v_conta AND (v_ts IS NULL OR (c.criada_em, c.id) < (v_ts, v_id)) ORDER BY c.criada_em DESC, c.id DESC LIMIT v_lim + 1),
       n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.criada_em DESC, x.id DESC) AS rn FROM x)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'decisao_id', n.decisao_id, 'texto', COALESCE(n.texto, ''), 'estado', n.estado,
           'criada_em', interno.iso(n.criada_em), 'resultado_em', CASE WHEN n.decidida_em IS NULL THEN NULL ELSE interno.iso(n.decidida_em) END) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(interno.cursor_fmt(n.criada_em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
    INTO v_itens, v_prox, v_cnt FROM n;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- POST /moderacao/contas/:id/sancoes (A28): suspensão exige motivo e prazo final; só o banimento tem fim vazio; pausa os anúncios
CREATE OR REPLACE FUNCTION api.sancao_aplicar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_papel text; v_alvo uuid; v_tipo text; v_db text; v_motivo text; v_fim timestamptz; cn balcao.conta%ROWTYPE; s balcao.sancao%ROWTYPE;
  v_dec uuid; v_san uuid; v_versao integer; x record; v_req text := p_ctx ->> 'req_id'; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_papel := interno.papel_ator(v_pap);
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'conta_id'); v_tipo := p_dados ->> 'tipo'; v_motivo := p_dados ->> 'motivo';
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id','tipo','motivo','fim','nota']) OR v_alvo IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo <> ALL (ARRAY['suspensao','banimento'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR NOT interno.motivo_ok(v_motivo)
     OR (p_dados ? 'nota' AND (pg_catalog.jsonb_typeof(p_dados -> 'nota') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'nota') > 500))
     OR (v_tipo = 'suspensao' AND (pg_catalog.jsonb_typeof(p_dados -> 'fim') IS DISTINCT FROM 'string'
          OR (p_dados ->> 'fim') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'))
     OR (v_tipo = 'banimento' AND p_dados ? 'fim' AND pg_catalog.jsonb_typeof(p_dados -> 'fim') <> 'null') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_db := CASE v_tipo WHEN 'banimento' THEN 'ban' ELSE 'suspensao' END;
  IF v_tipo = 'suspensao' THEN
    BEGIN
      v_fim := (p_dados ->> 'fim')::timestamptz;
    EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
    IF v_fim <= v_agora OR v_fim > v_agora + interno.cfg('suspensao_max_dias') * interval '1 day' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  IF v_alvo = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_alvo, v_conta]) ORDER BY id FOR UPDATE;
  SELECT * INTO cn FROM balcao.conta WHERE id = v_alvo;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF (v_db = 'ban' OR EXISTS (SELECT 1 FROM balcao.papel WHERE conta_id = v_alvo AND papel = 'admin')) AND NOT v_pap ? 'admin' THEN
    RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO');   -- banimento só admin; moderador não pune admin
  END IF;
  IF interno.sancao_expirar(v_alvo) THEN SELECT * INTO cn FROM balcao.conta WHERE id = v_alvo; END IF;
  IF cn.estado NOT IN ('ativa','suspensa') THEN RETURN interno.erro(409, 'CONTA_INATIVA'); END IF;
  IF EXISTS (SELECT 1 FROM balcao.papel WHERE conta_id = v_alvo AND papel = 'admin')
     AND NOT EXISTS (SELECT 1 FROM balcao.papel p JOIN balcao.conta c ON c.id = p.conta_id WHERE p.papel = 'admin' AND p.conta_id <> v_alvo AND c.estado = 'ativa') THEN
    RETURN interno.erro(409, 'ULTIMO_ADMIN');
  END IF;
  SELECT * INTO s FROM balcao.sancao WHERE conta_id = v_alvo AND encerrada_em IS NULL FOR UPDATE;
  IF FOUND THEN
    IF v_db = 'suspensao' OR s.tipo = 'ban' THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
    UPDATE balcao.sancao SET encerrada_em = v_agora, encerrada_motivo = 'substituida' WHERE id = s.id;
  END IF;
  INSERT INTO balcao.decisao (alvo_tipo, alvo_id, afetado_id, moderador_id, acao, motivo, nota, alvo_versao, em)
  VALUES ('conta', v_alvo, v_alvo, v_conta, CASE v_db WHEN 'ban' THEN 'banir' ELSE 'suspender' END, v_motivo, p_dados ->> 'nota', cn.versao, v_agora) RETURNING id INTO v_dec;
  INSERT INTO balcao.sancao (conta_id, tipo, motivo, inicio, fim, decisao_id) VALUES (v_alvo, v_db, v_motivo, v_agora, v_fim, v_dec) RETURNING id INTO v_san;
  UPDATE balcao.conta SET estado = CASE v_db WHEN 'ban' THEN 'banida' ELSE 'suspensa' END, versao = versao + 1 WHERE id = v_alvo RETURNING versao INTO v_versao;
  FOR x IN SELECT id FROM balcao.anuncio WHERE dono_id = v_alvo AND estado IN ('ativo','vendido','pausado','pendente') ORDER BY id LOOP
    PERFORM interno.pausa_registrar(x.id, 'suspensao', 'sistema', NULL, 'sancao_da_conta', v_dec, v_req);
  END LOOP;
  PERFORM interno.notificar(v_alvo, 'sancao_aplicada', v_san, pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('tipo', v_tipo, 'motivo', v_motivo, 'fim', CASE WHEN v_fim IS NULL THEN NULL ELSE interno.iso(v_fim) END)), 'sancao:' || v_san::text);
  PERFORM interno.auditar(v_conta, v_papel, 'sancao.aplicar', 'conta', v_alvo, pg_catalog.jsonb_build_object('estado', cn.estado, 'versao', cn.versao),
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('estado', CASE v_db WHEN 'ban' THEN 'banida' ELSE 'suspensa' END, 'tipo', v_tipo, 'motivo', v_motivo,
      'fim', CASE WHEN v_fim IS NULL THEN NULL ELSE interno.iso(v_fim) END)), v_req);
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('sancao_id', v_san, 'tipo', v_tipo, 'fim', CASE WHEN v_fim IS NULL THEN NULL ELSE interno.iso(v_fim) END, 'encerrada', false, 'versao', v_versao));
END $f$;

-- Tarefa do sistema (sem sessão): encerra suspensões vencidas. Idempotente; pode ser chamada por qualquer lote.
CREATE OR REPLACE FUNCTION api.sancoes_expirar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE x record; n integer := 0;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR x IN SELECT conta_id FROM balcao.sancao WHERE tipo = 'suspensao' AND encerrada_em IS NULL AND fim <= pg_catalog.clock_timestamp() ORDER BY fim LIMIT 100 LOOP
    IF interno.sancao_expirar(x.conta_id) THEN n := n + 1; END IF;
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('encerradas', n));
END $f$;

-- A moderação vê o estado da conta e as sanções (motivo e prazo)
CREATE OR REPLACE FUNCTION api.conta_moderacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_pap jsonb; v_alvo uuid; cn balcao.conta%ROWTYPE;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'conta_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id']) OR v_alvo IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM interno.sancao_expirar(v_alvo);
  SELECT * INTO cn FROM balcao.conta WHERE id = v_alvo;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', cn.id, 'nome', cn.nome, 'uf', cn.uf, 'estado', cn.estado, 'confianca', cn.confianca, 'versao', cn.versao,
    'sancoes', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'tipo', CASE s.tipo WHEN 'ban' THEN 'banimento' ELSE s.tipo END, 'motivo', s.motivo,
         'inicio', interno.iso(s.inicio), 'fim', CASE WHEN s.fim IS NULL THEN NULL ELSE interno.iso(s.fim) END,
         'encerrada_em', CASE WHEN s.encerrada_em IS NULL THEN NULL ELSE interno.iso(s.encerrada_em) END, 'encerrada_motivo', s.encerrada_motivo) ORDER BY s.inicio DESC)
         FROM balcao.sancao s WHERE s.conta_id = cn.id), '[]'::jsonb)));
END $f$;

-- GET /notificacoes e POST /notificacoes/lidas (só as próprias)
CREATE OR REPLACE FUNCTION api.notificacoes_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_pap jsonb; v_lim integer; v_cur jsonb; v_ts timestamptz; v_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'ler', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite','cursor']) OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, 50, true), false))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_lim := COALESCE((p_dados ->> 'limite')::integer, 20); v_cur := interno.cursor_ler(p_dados ->> 'cursor');
  IF v_cur IS NOT NULL THEN v_ts := (v_cur ->> 'ts')::timestamptz; v_id := (v_cur ->> 'id')::uuid; END IF;
  WITH x AS (SELECT t.* FROM balcao.notificacao t WHERE t.conta_id = v_conta AND (v_ts IS NULL OR (t.criada_em, t.id) < (v_ts, v_id)) ORDER BY t.criada_em DESC, t.id DESC LIMIT v_lim + 1),
       n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.criada_em DESC, x.id DESC) AS rn FROM x)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'tipo', n.tipo, 'alvo_id', n.alvo_id, 'dados', n.dados, 'lida', n.lida_em IS NOT NULL,
           'em', interno.iso(n.criada_em)) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(interno.cursor_fmt(n.criada_em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
    INTO v_itens, v_prox, v_cnt FROM n;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

CREATE OR REPLACE FUNCTION api.notificacoes_lidas(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_pap jsonb; v_ids uuid[]; n integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'ler', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['ids']) OR pg_catalog.jsonb_typeof(p_dados -> 'ids') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_dados -> 'ids') NOT BETWEEN 1 AND 50
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_dados -> 'ids') i WHERE pg_catalog.jsonb_typeof(i) <> 'string' OR interno.uuid_ou_nulo(i #>> '{}') IS NULL) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT pg_catalog.array_agg((i #>> '{}')::uuid) INTO v_ids FROM pg_catalog.jsonb_array_elements(p_dados -> 'ids') i;
  UPDATE balcao.notificacao SET lida_em = pg_catalog.clock_timestamp() WHERE conta_id = v_conta AND id = ANY (v_ids) AND lida_em IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('marcadas', n));
END $f$;


-- ---------------------------------------------------------------------------
-- 11. Donos, EXECUTE por assinatura e fechamento
-- ---------------------------------------------------------------------------
REVOKE REFERENCES ON TABLE balcao.conta FROM balcao_app;
REVOKE REFERENCES ON TABLE balcao.decisao FROM balcao_app;
RESET ROLE;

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
-- 12. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou os papéis permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app, balcao_auditor;
REVOKE USAGE ON SCHEMA interno FROM balcao_auditor;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_auditor');
END $$;
