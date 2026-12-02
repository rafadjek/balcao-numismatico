-- 0140: banco da negociação (L5B1). A 0100 a 0131 NÃO são alteradas: tudo aqui é objeto novo ou CREATE OR REPLACE. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}. RAISE só em erro inesperado (desfaz tudo).
-- O que entra:
--   1. config: revelacao_limite_dia (20 por dia de Brasília).
--   2. Tabelas favorito, interesse, bloqueio, negociacao, avaliacao, revelacao_contato (RLS forçada; só balcao_app e backup).
--   3. RPCs: favorito_definir, favoritos_listar, interesse_registrar, interesse_remover, interesses_listar, bloqueio_definir, bloqueios_listar,
--      contato_revelar, negociacao_confirmar, negociacoes_minhas, avaliacao_criar, perfil_reputacao.
--   4. api.anuncio_acao passa a usar comprador_id e valor ao vender (cria a negociação) e cancela a negociação aguardando ao desfazer.
--   5. api.denuncia_criar liga o alvo 'avaliacao' (era 404 na 0131).
-- O telefone nunca sai em claro: contato_revelar devolve só o cifrado de balcao.contato (dono balcao_contato) para o BFF decifrar.
-- Spec: 6.3, 6.5, 6.8, A06, A29, A31 a A33. Plano: tabelas favorito a revelacao_contato e seções 6 (ver contato) e 10.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 9)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta, balcao.anuncio TO balcao_app;   -- temporário (revogado na seção 11)

-- ---------------------------------------------------------------------------
-- 2. Configuração: a função é a mesma da 0130 mais a chave deste lote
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
      -- 0140: negociação
      WHEN 'revelacao_limite_dia'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES ('revelacao_limite_dia', '20') ON CONFLICT (chave) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Tabelas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.favorito (
  conta_id uuid NOT NULL REFERENCES balcao.conta (id) ON DELETE CASCADE,
  anuncio_id uuid NOT NULL REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (conta_id, anuncio_id)
);
CREATE INDEX IF NOT EXISTS favorito_anuncio ON balcao.favorito (anuncio_id, em);

CREATE TABLE IF NOT EXISTS balcao.interesse (
  conta_id uuid NOT NULL REFERENCES balcao.conta (id) ON DELETE CASCADE,
  anuncio_id uuid NOT NULL REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (conta_id, anuncio_id)
);
CREATE INDEX IF NOT EXISTS interesse_anuncio ON balcao.interesse (anuncio_id, em);

CREATE TABLE IF NOT EXISTS balcao.bloqueio (
  bloqueador_id uuid NOT NULL REFERENCES balcao.conta (id) ON DELETE CASCADE,
  bloqueado_id uuid NOT NULL REFERENCES balcao.conta (id) ON DELETE CASCADE,
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (bloqueador_id, bloqueado_id),
  CONSTRAINT bloqueio_diferentes CHECK (bloqueador_id <> bloqueado_id)
);
CREATE INDEX IF NOT EXISTS bloqueio_bloqueado ON balcao.bloqueio (bloqueado_id);

CREATE TABLE IF NOT EXISTS balcao.negociacao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  anuncio_id uuid REFERENCES balcao.anuncio (id) ON DELETE SET NULL,
  vendedor_id uuid REFERENCES balcao.conta (id) ON DELETE SET NULL,
  comprador_id uuid REFERENCES balcao.conta (id) ON DELETE SET NULL,
  valor_declarado bigint CHECK (valor_declarado IS NULL OR valor_declarado BETWEEN 100 AND 1000000000),
  dados_comparacao jsonb CHECK (dados_comparacao IS NULL OR pg_catalog.jsonb_typeof(dados_comparacao) = 'object'),
  estado text NOT NULL DEFAULT 'aguardando' CHECK (estado IN ('aguardando','confirmada','cancelada')),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  confirmada_em timestamptz,
  CONSTRAINT negociacao_partes CHECK (vendedor_id IS NULL OR comprador_id IS NULL OR vendedor_id <> comprador_id),
  CONSTRAINT negociacao_confirmada CHECK ((estado = 'confirmada') = (confirmada_em IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS negociacao_anuncio_viva ON balcao.negociacao (anuncio_id) WHERE estado <> 'cancelada';
CREATE INDEX IF NOT EXISTS negociacao_vendedor ON balcao.negociacao (vendedor_id, em);
CREATE INDEX IF NOT EXISTS negociacao_comprador ON balcao.negociacao (comprador_id, em);

CREATE TABLE IF NOT EXISTS balcao.avaliacao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  negociacao_id uuid NOT NULL UNIQUE REFERENCES balcao.negociacao (id) ON DELETE RESTRICT,
  avaliador_id uuid REFERENCES balcao.conta (id) ON DELETE SET NULL,
  avaliado_id uuid REFERENCES balcao.conta (id) ON DELETE SET NULL,
  nota smallint NOT NULL CHECK (nota BETWEEN 1 AND 5),
  comentario text CHECK (pg_catalog.char_length(comentario) <= 300),
  estado text NOT NULL DEFAULT 'visivel' CHECK (estado IN ('visivel','removida')),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS avaliacao_avaliado ON balcao.avaliacao (avaliado_id, estado);

CREATE TABLE IF NOT EXISTS balcao.revelacao_contato (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conta_id uuid NOT NULL,             -- sem FK: o registro vale mesmo se a conta sair
  anuncio_id uuid NOT NULL,           -- sem FK: apagar o anúncio não apaga o registro
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  resultado text NOT NULL CHECK (resultado IN ('permitida','negada_conta','negada_proprio','negada_anuncio','negada_bloqueio','negada_sem_contato','negada_limite'))
);
CREATE INDEX IF NOT EXISTS revelacao_contato_conta ON balcao.revelacao_contato (conta_id, em);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['favorito','interesse','bloqueio','negociacao','avaliacao','revelacao_contato'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, DELETE ON balcao.favorito, balcao.interesse, balcao.bloqueio TO balcao_app;
GRANT SELECT, INSERT, UPDATE ON balcao.negociacao, balcao.avaliacao TO balcao_app;
GRANT SELECT, INSERT ON balcao.revelacao_contato TO balcao_app;   -- só acrescenta: o registro precede a resposta
REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;   -- igual à 0120: a sequência nova já nasce com a ACL final

-- ---------------------------------------------------------------------------
-- 4. Apoio
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.bloqueado_entre(p_a uuid, p_b uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT EXISTS (SELECT 1 FROM balcao.bloqueio b WHERE (b.bloqueador_id = p_a AND b.bloqueado_id = p_b) OR (b.bloqueador_id = p_b AND b.bloqueado_id = p_a)) $f$;

-- Registro da revelação (negada ou não): é o que o limite diário conta.
CREATE OR REPLACE FUNCTION interno.revelacao_registrar(p_conta uuid, p_anuncio uuid, p_resultado text)
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$ INSERT INTO balcao.revelacao_contato (conta_id, anuncio_id, resultado) VALUES (p_conta, p_anuncio, p_resultado) $f$;

-- ---------------------------------------------------------------------------
-- 5. Favorito (privado, sem contador) e interesse (um por anúncio)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.favorito_definir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; v_dono uuid; v_ativo boolean;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id','ativo']) OR v_id IS NULL OR pg_catalog.jsonb_typeof(p_dados -> 'ativo') IS DISTINCT FROM 'boolean' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ativo := (p_dados ->> 'ativo')::boolean;
  IF v_ativo THEN
    SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = v_id;
    IF NOT FOUND OR NOT interno.anuncio_publico(v_id) OR interno.bloqueado_entre(v_conta, v_dono) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    INSERT INTO balcao.favorito (conta_id, anuncio_id) VALUES (v_conta, v_id) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM balcao.favorito WHERE conta_id = v_conta AND anuncio_id = v_id;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('anuncio_id', v_id, 'favorito', v_ativo));
END $f$;

-- Só os favoritos da própria conta; some o que deixou de ser público ou é de alguém bloqueado (nos dois sentidos). Sem contagem.
CREATE OR REPLACE FUNCTION api.favoritos_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', a.id, 'codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'estado', a.estado,
           'preco_centavos', a.preco_centavos, 'favoritado_em', interno.iso(f.em)) ORDER BY f.em DESC, a.id), '[]'::jsonb)
    INTO v_itens
    FROM balcao.favorito f JOIN balcao.anuncio a ON a.id = f.anuncio_id
   WHERE f.conta_id = v_conta AND interno.anuncio_publico(a.id) AND NOT interno.bloqueado_entre(v_conta, a.dono_id);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

CREATE OR REPLACE FUNCTION api.interesse_registrar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; v_dono uuid; n integer;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_conta, v_dono]) ORDER BY id FOR UPDATE;   -- mesma ordem do bloqueio: nada fura a corrida
  IF NOT EXISTS (SELECT 1 FROM balcao.anuncio WHERE id = v_id AND estado = 'ativo') OR NOT interno.anuncio_publico(v_id) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF v_dono = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
  IF interno.bloqueado_entre(v_conta, v_dono) THEN RETURN interno.erro(403, 'BLOQUEADO'); END IF;
  INSERT INTO balcao.interesse (conta_id, anuncio_id) VALUES (v_conta, v_id) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('anuncio_id', v_id, 'interesse', true));
END $f$;

CREATE OR REPLACE FUNCTION api.interesse_remover(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  DELETE FROM balcao.interesse WHERE conta_id = v_conta AND anuncio_id = v_id;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('anuncio_id', v_id, 'interesse', false));
END $f$;

-- Só o dono vê quem tem interesse, e só pelo nome de exibição (sem e-mail nem telefone). Bloqueados nos dois sentidos e contas inativas não aparecem.
CREATE OR REPLACE FUNCTION api.interesses_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.anuncio WHERE id = v_id AND dono_id = v_conta) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('conta_id', c.id, 'nome', c.nome, 'em', interno.iso(i.em)) ORDER BY i.em, c.id), '[]'::jsonb)
    INTO v_itens
    FROM balcao.interesse i JOIN balcao.conta c ON c.id = i.conta_id
   WHERE i.anuncio_id = v_id AND c.estado = 'ativa' AND NOT interno.bloqueado_entre(v_conta, c.id);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. Bloqueio: vale nos dois sentidos para interesse, revelação e visibilidade; reversível
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.bloqueio_definir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_alvo uuid; v_ativo boolean;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'conta_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id','ativo']) OR v_alvo IS NULL OR pg_catalog.jsonb_typeof(p_dados -> 'ativo') IS DISTINCT FROM 'boolean' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ativo := (p_dados ->> 'ativo')::boolean;
  IF v_alvo = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_conta, v_alvo]) ORDER BY id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM balcao.conta WHERE id = v_alvo AND estado NOT IN ('excluindo','excluida')) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF v_ativo THEN
    INSERT INTO balcao.bloqueio (bloqueador_id, bloqueado_id) VALUES (v_conta, v_alvo) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM balcao.bloqueio WHERE bloqueador_id = v_conta AND bloqueado_id = v_alvo;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', v_alvo, 'bloqueado', v_ativo));
END $f$;

-- Só quem EU bloqueei. Quem me bloqueou nunca aparece.
CREATE OR REPLACE FUNCTION api.bloqueios_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('conta_id', b.bloqueado_id, 'nome', c.nome, 'em', interno.iso(b.em)) ORDER BY b.em, b.bloqueado_id), '[]'::jsonb)
    INTO v_itens FROM balcao.bloqueio b LEFT JOIN balcao.conta c ON c.id = b.bloqueado_id WHERE b.bloqueador_id = v_conta;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- ---------------------------------------------------------------------------
-- 7. Ver contato (A06, 6.8). Trava: conta de quem pede e do vendedor (ordem dos UUIDs), depois o anúncio. O registro (inclusive de negada) é
--    gravado ANTES da resposta, sem RAISE. Só o cifrado volta, e só se permitida. Sem telefone ou sem consentimento: SEM_CONTATO (C1 pendente).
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
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', v_dono, 'tipo', 'telefone', 'cifrado', v_ct ->> 'cifrado', 'nonce', v_ct ->> 'nonce', 'versao', (v_ct ->> 'versao')::integer));
END $f$;

-- ---------------------------------------------------------------------------
-- 8. Negociação, avaliação e reputação
-- ---------------------------------------------------------------------------
-- O comprador confirma "Sim, comprei". Disputa a MESMA trava do desfazer (contas por UUID e depois o anúncio): só um dos dois vence.
CREATE OR REPLACE FUNCTION api.negociacao_confirmar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; ng balcao.negociacao%ROWTYPE; a balcao.anuncio%ROWTYPE; v_dados jsonb; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO ng FROM balcao.negociacao WHERE id = v_id;
  IF NOT FOUND OR ng.comprador_id IS DISTINCT FROM v_conta OR ng.vendedor_id IS NULL OR ng.anuncio_id IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[ng.vendedor_id, ng.comprador_id]) ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = ng.anuncio_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT * INTO ng FROM balcao.negociacao WHERE id = v_id FOR UPDATE;
  IF ng.estado = 'confirmada' THEN RETURN interno.erro(409, 'JA_DECIDIDO'); END IF;
  IF ng.estado <> 'aguardando' OR a.estado <> 'vendido' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  IF interno.bloqueado_entre(ng.vendedor_id, ng.comprador_id) THEN RETURN interno.erro(403, 'BLOQUEADO'); END IF;
  -- amostra de preço (M4): só registrada aqui; vale peça avulsa, não réplica e com valor declarado
  v_dados := pg_catalog.jsonb_build_object('tipo', a.tipo, 'categoria', a.categoria, 'quantidade', a.quantidade, 'replica', a.replica,
    'item', (SELECT pg_catalog.jsonb_build_object('pais', i.pais, 'periodo', i.periodo, 'denominacao', i.denominacao, 'ano', i.ano, 'material', i.material, 'conservacao', i.conservacao)
               FROM balcao.item i WHERE i.anuncio_id = a.id AND i.ordem = 1),
    'amostra_valida', a.categoria = 'peca_avulsa' AND NOT a.replica AND ng.valor_declarado IS NOT NULL);
  UPDATE balcao.negociacao SET estado = 'confirmada', confirmada_em = v_agora, dados_comparacao = v_dados WHERE id = ng.id;
  UPDATE balcao.anuncio SET confirmado_venda_em = v_agora WHERE id = a.id;   -- sem subir a versão: o desfazer cai em COMPRADOR_JA_CONFIRMOU
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', ng.id, 'estado', 'confirmada', 'confirmada_em', interno.iso(v_agora)));
END $f$;

CREATE OR REPLACE FUNCTION api.negociacoes_minhas(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'anuncio_id', n.anuncio_id, 'papel', CASE WHEN n.vendedor_id = v_conta THEN 'vendedor' ELSE 'comprador' END,
           'outra_parte', pg_catalog.jsonb_build_object('conta_id', o.id, 'nome', o.nome), 'estado', n.estado, 'valor_declarado', n.valor_declarado,
           'em', interno.iso(n.em), 'confirmada_em', CASE WHEN n.confirmada_em IS NULL THEN NULL ELSE interno.iso(n.confirmada_em) END,
           'avaliada', EXISTS (SELECT 1 FROM balcao.avaliacao av WHERE av.negociacao_id = n.id)) ORDER BY n.em DESC, n.id), '[]'::jsonb)
    INTO v_itens
    FROM balcao.negociacao n LEFT JOIN balcao.conta o ON o.id = CASE WHEN n.vendedor_id = v_conta THEN n.comprador_id ELSE n.vendedor_id END
   WHERE (n.vendedor_id = v_conta OR n.comprador_id = v_conta) AND n.estado <> 'cancelada';
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- A32: só o comprador avalia o vendedor, depois da confirmação das duas partes; uma por negociação. Qualquer outra tentativa: 403.
CREATE OR REPLACE FUNCTION api.avaliacao_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; ng balcao.negociacao%ROWTYPE; v_av uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'negociacao_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['negociacao_id','nota','comentario']) OR v_id IS NULL
     OR NOT COALESCE(interno.num_ok(p_dados -> 'nota', 1, 5, true), false)
     OR (p_dados ? 'comentario' AND NOT COALESCE(interno.txt_ok(p_dados -> 'comentario', 300), false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO ng FROM balcao.negociacao WHERE id = v_id;
  IF NOT FOUND OR ng.comprador_id IS DISTINCT FROM v_conta THEN RETURN interno.erro(403, 'AVALIACAO_NAO_PERMITIDA'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (pg_catalog.array_remove(ARRAY[ng.vendedor_id, ng.comprador_id], NULL)) ORDER BY id FOR UPDATE;
  SELECT * INTO ng FROM balcao.negociacao WHERE id = v_id FOR UPDATE;
  IF ng.estado <> 'confirmada' OR ng.vendedor_id IS NULL THEN RETURN interno.erro(403, 'AVALIACAO_NAO_PERMITIDA'); END IF;
  IF EXISTS (SELECT 1 FROM balcao.avaliacao WHERE negociacao_id = ng.id) THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  INSERT INTO balcao.avaliacao (negociacao_id, avaliador_id, avaliado_id, nota, comentario)
  VALUES (ng.id, v_conta, ng.vendedor_id, (p_dados ->> 'nota')::smallint, pg_catalog.btrim(p_dados ->> 'comentario')) RETURNING id INTO v_av;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('id', v_av, 'negociacao_id', ng.id));
END $f$;

-- 6.3 / A33: só dados reais. Nota média só com 3 ou mais avaliações visíveis; abaixo disso, só a contagem. Perfil público (sessão opcional).
CREATE OR REPLACE FUNCTION api.perfil_reputacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid; c balcao.conta%ROWTYPE; v_neg integer; v_n integer; v_media numeric;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'conta_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO c FROM balcao.conta WHERE id = v_id AND estado = 'ativa';
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT pg_catalog.count(*) INTO v_neg FROM balcao.negociacao WHERE estado = 'confirmada' AND (vendedor_id = v_id OR comprador_id = v_id);
  SELECT pg_catalog.count(*), pg_catalog.avg(nota) INTO v_n, v_media FROM balcao.avaliacao WHERE avaliado_id = v_id AND estado = 'visivel';
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('conta_id', c.id, 'nome', c.nome, 'uf', c.uf, 'membro_desde', interno.iso(c.criada_em),
    'negociacoes_confirmadas', v_neg, 'avaliacoes', v_n, 'nota_media', CASE WHEN v_n >= 3 THEN pg_catalog.round(v_media, 1) ELSE NULL END));
END $f$;

-- ---------------------------------------------------------------------------
-- 9. api.anuncio_acao: comprador_id e valor passam a valer (vender cria a negociação); desfazer cancela a que aguarda. O resto é igual à 0120.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.anuncio_acao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; k text; v_acao text; v_ver integer; v_motivo text; a balcao.anuncio%ROWTYPE; v_para text; v_op jsonb := '{}'::jsonb; r jsonb; v_perm text;
  v_comp uuid; v_valor bigint;
BEGIN
  v_acao := p_dados ->> 'acao';
  v_perm := CASE WHEN v_acao IN ('remover','descartar') THEN 'ler' ELSE 'publicar' END;
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, v_perm);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['id','acao','versao','motivo','comprador_id','valor']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string'
     OR v_acao <> ALL (ARRAY['enviar','retirar','pausar','reativar','vender','desfazer','remover','descartar','confirmar_disponivel','corrigir'])
     OR NOT interno.num_ok(p_dados -> 'versao', 1, 2000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ver := (p_dados ->> 'versao')::integer;
  IF p_dados ? 'motivo' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'motivo') NOT BETWEEN 1 AND 200 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_motivo := p_dados ->> 'motivo';
    v_op := pg_catalog.jsonb_build_object('motivo', v_motivo);
  END IF;
  IF (p_dados ? 'comprador_id' AND (interno.uuid_ou_nulo(p_dados ->> 'comprador_id') IS NULL)) OR (p_dados ? 'valor' AND NOT interno.num_ok(p_dados -> 'valor', 100, 1000000000, true))
     OR ((p_dados ? 'comprador_id' OR p_dados ? 'valor') AND v_acao <> 'vender') OR (v_acao = 'pausar' AND v_motivo IS NULL) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF interno.anuncio_do_dono(v_conta, v_id, 'anuncio_acao', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF p_dados ? 'comprador_id' THEN v_comp := (p_dados ->> 'comprador_id')::uuid; END IF;
  IF p_dados ? 'valor' THEN v_valor := (p_dados ->> 'valor')::bigint; END IF;
  IF v_valor IS NOT NULL AND v_comp IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;   -- valor declarado é da negociação
  IF v_comp IS NOT NULL THEN
    IF v_comp = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
    PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_conta, v_comp]) ORDER BY id FOR UPDATE;   -- mesma ordem de negociacao_confirmar
    IF interno.bloqueado_entre(v_conta, v_comp) THEN RETURN interno.erro(403, 'BLOQUEADO'); END IF;
    IF NOT EXISTS (SELECT 1 FROM balcao.interesse i JOIN balcao.conta c ON c.id = i.conta_id WHERE i.anuncio_id = v_id AND i.conta_id = v_comp AND c.estado = 'ativa') THEN
      RETURN interno.erro(400, 'VALIDACAO');   -- o comprador precisa estar entre os interessados
    END IF;
    IF EXISTS (SELECT 1 FROM balcao.negociacao WHERE anuncio_id = v_id AND estado = 'confirmada') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  END IF;

  IF v_acao = 'confirmar_disponivel' THEN
    PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
    SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    IF a.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
    IF a.estado NOT IN ('ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
    IF a.estado = 'pausado' AND NOT EXISTS (SELECT 1 FROM balcao.pausa WHERE anuncio_id = a.id AND encerrada_em IS NULL AND origem <> 'inatividade') THEN
      RETURN interno.transicionar(a.id, 'ativo', 'dono', v_conta, a.versao, '{}'::jsonb, p_ctx ->> 'req_id');   -- encerra a pausa de inatividade e reativa (ou recusa, sem efeito)
    END IF;
    UPDATE balcao.anuncio SET disponivel_confirmado_em = pg_catalog.clock_timestamp() WHERE id = a.id;
    UPDATE balcao.pausa SET encerrada_em = pg_catalog.clock_timestamp(), encerrada_por = v_conta WHERE anuncio_id = a.id AND encerrada_em IS NULL AND origem = 'inatividade';
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', a.estado, 'versao', a.versao));
  END IF;

  v_para := CASE v_acao WHEN 'enviar' THEN 'pendente' WHEN 'retirar' THEN 'rascunho' WHEN 'pausar' THEN 'pausado' WHEN 'reativar' THEN 'ativo'
                        WHEN 'vender' THEN 'vendido' WHEN 'desfazer' THEN 'ativo' WHEN 'remover' THEN 'removido' WHEN 'descartar' THEN 'removido' WHEN 'corrigir' THEN 'rascunho' END;
  IF v_acao = 'pausar' THEN v_op := v_op || pg_catalog.jsonb_build_object('origem_pausa', 'dono'); END IF;
  IF v_acao = 'desfazer' THEN v_op := v_op || pg_catalog.jsonb_build_object('destino_automatico', true); END IF;
  IF v_acao = 'descartar' AND (SELECT estado FROM balcao.anuncio WHERE id = v_id) <> 'rascunho' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  r := interno.transicionar(v_id, v_para, 'dono', v_conta, v_ver, v_op, p_ctx ->> 'req_id');
  IF (r ->> 'status')::integer = 200 THEN
    IF v_acao = 'vender' AND v_comp IS NOT NULL THEN
      UPDATE balcao.negociacao SET estado = 'cancelada' WHERE anuncio_id = v_id AND estado = 'aguardando';
      INSERT INTO balcao.negociacao (anuncio_id, vendedor_id, comprador_id, valor_declarado) VALUES (v_id, v_conta, v_comp, v_valor);
    ELSIF v_acao = 'desfazer' THEN
      UPDATE balcao.negociacao SET estado = 'cancelada' WHERE anuncio_id = v_id AND estado = 'aguardando';
    END IF;
  END IF;
  RETURN r;
END $f$;

-- ---------------------------------------------------------------------------
-- 10. api.denuncia_criar: alvo 'avaliacao' (a 0131 respondia 404)
-- ---------------------------------------------------------------------------
ALTER TABLE balcao.denuncia DROP CONSTRAINT IF EXISTS denuncia_alvo_tipo_check;
ALTER TABLE balcao.denuncia ADD CONSTRAINT denuncia_alvo_tipo_check CHECK (alvo_tipo IN ('anuncio','conta','avaliacao'));

CREATE OR REPLACE FUNCTION api.denuncia_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_alvo uuid; v_tipo text; v_dono uuid; a balcao.anuncio%ROWTYPE; av balcao.avaliacao%ROWTYPE; v_id uuid; v_n integer; v_prim timestamptz; v_cont integer; r jsonb;
  v_req text := p_ctx ->> 'req_id';
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'denunciar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_alvo := interno.uuid_ou_nulo(p_dados ->> 'alvo_id'); v_tipo := p_dados ->> 'alvo_tipo';
  IF NOT interno.chaves_ok(p_dados, ARRAY['alvo_tipo','alvo_id','motivo','texto']) OR v_alvo IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'alvo_tipo') IS DISTINCT FROM 'string' OR v_tipo <> ALL (ARRAY['anuncio','conta','avaliacao'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR NOT interno.motivo_ok(p_dados ->> 'motivo')
     OR (p_dados ? 'texto' AND NOT COALESCE(interno.txt_ok(p_dados -> 'texto', 1000), false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF v_tipo = 'avaliacao' THEN
    PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
    SELECT * INTO av FROM balcao.avaliacao WHERE id = v_alvo;
    IF NOT FOUND OR av.estado <> 'visivel' THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- só se denuncia o que se vê
    IF av.avaliador_id = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
    IF EXISTS (SELECT 1 FROM balcao.denuncia WHERE denunciante_id = v_conta AND alvo_tipo = 'avaliacao' AND alvo_id = v_alvo) THEN RETURN interno.erro(409, 'DENUNCIA_DUPLICADA'); END IF;
    SELECT pg_catalog.count(*), pg_catalog.min(em) INTO v_n, v_prim FROM balcao.denuncia WHERE denunciante_id = v_conta AND em > pg_catalog.clock_timestamp() - interval '24 hours';
    IF v_n >= interno.cfg('denuncia_limite_dia') THEN RETURN interno.erro_429(v_prim + interval '24 hours'); END IF;
    INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo, texto) VALUES (v_conta, 'avaliacao', v_alvo, p_dados ->> 'motivo', p_dados ->> 'texto');
    RETURN interno.resp(202, pg_catalog.jsonb_build_object('aceito', true));
  END IF;

  IF v_tipo = 'conta' THEN
    PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_alvo, v_conta]) ORDER BY id FOR UPDATE;
    IF interno.conta_publica(v_alvo) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- só se denuncia o que se vê
    IF v_alvo = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
    IF EXISTS (SELECT 1 FROM balcao.denuncia WHERE denunciante_id = v_conta AND alvo_tipo = 'conta' AND alvo_id = v_alvo) THEN RETURN interno.erro(409, 'DENUNCIA_DUPLICADA'); END IF;
    SELECT pg_catalog.count(*), pg_catalog.min(em) INTO v_n, v_prim FROM balcao.denuncia WHERE denunciante_id = v_conta AND em > pg_catalog.clock_timestamp() - interval '24 hours';
    IF v_n >= interno.cfg('denuncia_limite_dia') THEN RETURN interno.erro_429(v_prim + interval '24 hours'); END IF;
    INSERT INTO balcao.denuncia (denunciante_id, alvo_tipo, alvo_id, motivo, texto) VALUES (v_conta, 'conta', v_alvo, p_dados ->> 'motivo', p_dados ->> 'texto');
    RETURN interno.resp(202, pg_catalog.jsonb_build_object('aceito', true));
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

-- ---------------------------------------------------------------------------
-- 11. EXECUTE por assinatura e fechamento (igual à 0131)
-- ---------------------------------------------------------------------------
REVOKE REFERENCES ON TABLE balcao.conta, balcao.anuncio FROM balcao_app;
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
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
END $$;
