-- 0300 (M3, 05/12/2026): alertas (Radar) no site e no WhatsApp, vínculo da conta com o número, robô do WhatsApp (fila, limites, SAIR).
-- A 0100 a 0250 NÃO são alteradas: só CREATE OR REPLACE (config_valida = 0241 + chaves wa_*). Reaplicável.
-- Decisões: C2 (sino em 5 min; WhatsApp só com cota), C3 (só SAIR atrasado é aceito, conferido no BFF), C9 (cifra de disco do provedor).
-- O número nunca fica em claro: o BFF grava HMAC (busca) e AES-GCM (envio); a VM recebe o número só na reserva de um envio.
-- O texto recebido do usuário nunca é guardado: só o id da mensagem (repetição) e o estado da conversa (menu).
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta, balcao.anuncio TO balcao_app;   -- temporário (revogado no fim), igual à 0240
GRANT TRIGGER ON balcao.anuncio, balcao.conta TO balcao_app;              -- só para criar os gatilhos; revogado no fim

-- ---------------------------------------------------------------------------
-- 1. Configuração (0241 + limites do WhatsApp e dos alertas)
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
      -- 0190: dados de contato pedidos pela moderação
      WHEN 'dados_contato_limite_dia'  THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      -- 0240: IA por foto (A58)
      WHEN 'ia_limite_dia_conta'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'ia_teto_dia'               THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 100000
      -- 0241: falhas da IA por conta e dia (abuso da cota grátis)
      WHEN 'ia_falhas_dia_conta'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'wa_por_hora'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'wa_por_dia'            THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'wa_espaco_min_s'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 60
      WHEN 'wa_espaco_max_s'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 120
      WHEN 'wa_alertas_dia'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      WHEN 'wa_entrada_min'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'alertas_max_conta'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES
  ('wa_por_hora', '60'), ('wa_por_dia', '250'), ('wa_espaco_min_s', '4'), ('wa_espaco_max_s', '8'), ('wa_alertas_dia', '5'),
  ('wa_entrada_min', '30'), ('alertas_max_conta', '20')
ON CONFLICT (chave) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Tabelas
-- ---------------------------------------------------------------------------
-- Número que escreveu ao robô (A68: só quem escreveu primeiro recebe). conta_id = vínculo feito com o código do site.
CREATE TABLE IF NOT EXISTS balcao.wa_contato (
  numero_hmac text PRIMARY KEY CHECK (numero_hmac ~ '^[0-9a-f]{64}$'),
  numero_cifra text NOT NULL CHECK (pg_catalog.char_length(numero_cifra) BETWEEN 8 AND 200),
  numero_nonce text NOT NULL CHECK (pg_catalog.char_length(numero_nonce) BETWEEN 8 AND 64),
  chave_versao text NOT NULL CHECK (chave_versao ~ '^[A-Za-z0-9_-]{1,20}$'),
  conta_id uuid UNIQUE REFERENCES balcao.conta (id),
  vinculado_em timestamptz,
  primeira_msg_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  ultima_msg_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  sair_em timestamptz,
  CONSTRAINT wa_contato_vinculo CHECK ((conta_id IS NULL) = (vinculado_em IS NULL))
);

-- Opt-in (A69/A93): texto com versão; só um ativo por número e tipo. A saída fica registrada.
CREATE TABLE IF NOT EXISTS balcao.wa_optin (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  numero_hmac text NOT NULL REFERENCES balcao.wa_contato (numero_hmac) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('alertas','catalogo')),
  texto_versao text NOT NULL CHECK (texto_versao ~ '^[a-z0-9.-]{1,20}$'),
  aceito_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  saida_em timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS wa_optin_ativo ON balcao.wa_optin (numero_hmac, tipo) WHERE saida_em IS NULL;

-- Repetição (A65) e ritmo de entrada (A66). Só o id da mensagem, nunca o texto. Some em 7 dias.
CREATE TABLE IF NOT EXISTS balcao.wa_recebido (
  mensagem_id text PRIMARY KEY CHECK (pg_catalog.char_length(mensagem_id) BETWEEN 1 AND 128),
  numero_hmac text NOT NULL CHECK (numero_hmac ~ '^[0-9a-f]{64}$'),
  recebido_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS wa_recebido_numero ON balcao.wa_recebido (numero_hmac, recebido_em);
CREATE INDEX IF NOT EXISTS wa_recebido_em ON balcao.wa_recebido (recebido_em);

-- Estado da conversa (menu do robô): mínimo, vence em 2 h.
CREATE TABLE IF NOT EXISTS balcao.wa_sessao (
  numero_hmac text PRIMARY KEY REFERENCES balcao.wa_contato (numero_hmac) ON DELETE CASCADE,
  estado text NOT NULL CHECK (estado ~ '^[a-z_]{1,30}$'),
  contexto jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(contexto) = 'object' AND pg_catalog.octet_length(contexto::text) <= 2000),
  expira_em timestamptz NOT NULL
);

-- Fila de envio. O texto é público (resposta do menu, título e link do anúncio): nunca telefone nem e-mail (A74).
CREATE TABLE IF NOT EXISTS balcao.wa_envio (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  numero_hmac text NOT NULL CHECK (numero_hmac ~ '^[0-9a-f]{64}$'),
  tipo text NOT NULL CHECK (tipo IN ('confirmacao','resposta','alerta','catalogo')),
  texto text NOT NULL CHECK (pg_catalog.char_length(texto) BETWEEN 1 AND 2000),
  anuncio_id uuid,
  alerta_id uuid,
  estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','reservado','enviado','falhou','cancelado','incerto')),
  tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 10),
  disponivel_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reservado_ate timestamptz,
  executor text CHECK (executor IS NULL OR executor ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  enviado_em timestamptz,
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  CONSTRAINT wa_envio_reserva CHECK ((estado = 'reservado') = (reservado_ate IS NOT NULL AND executor IS NOT NULL)),
  CONSTRAINT wa_envio_enviado CHECK ((estado = 'enviado') = (enviado_em IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS wa_envio_fila ON balcao.wa_envio (disponivel_em, id) WHERE estado = 'pendente';
CREATE INDEX IF NOT EXISTS wa_envio_enviados ON balcao.wa_envio (enviado_em) WHERE estado = 'enviado';
CREATE INDEX IF NOT EXISTS wa_envio_numero ON balcao.wa_envio (numero_hmac, criado_em);
CREATE INDEX IF NOT EXISTS wa_envio_anuncio ON balcao.wa_envio (anuncio_id) WHERE anuncio_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wa_envio_criado ON balcao.wa_envio (criado_em);

-- Código de vínculo gerado no site (6 dígitos, 10 min, uso único). Só o hash.
CREATE TABLE IF NOT EXISTS balcao.wa_codigo (
  conta_id uuid PRIMARY KEY REFERENCES balcao.conta (id),
  codigo_hash text NOT NULL UNIQUE CHECK (codigo_hash ~ '^[0-9a-f]{64}$'),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expira_em timestamptz NOT NULL
);
-- Tentativas erradas de código por número (5 por hora): barra adivinhação.
CREATE TABLE IF NOT EXISTS balcao.wa_codigo_falha (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  numero_hmac text NOT NULL CHECK (numero_hmac ~ '^[0-9a-f]{64}$'),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS wa_codigo_falha_numero ON balcao.wa_codigo_falha (numero_hmac, em);

-- Conexão do aparelho (A82/A83): uma linha. QR vive no máximo 60 s e some ao conectar.
CREATE TABLE IF NOT EXISTS balcao.wa_conexao (
  id smallint PRIMARY KEY CHECK (id = 1),
  estado text NOT NULL DEFAULT 'desligado' CHECK (estado IN ('desligado','aguardando_qr','conectado','desconectado','banido')),
  qr text CHECK (qr IS NULL OR pg_catalog.char_length(qr) BETWEEN 10 AND 4000),
  qr_expira_em timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT wa_conexao_qr CHECK ((qr IS NULL) = (qr_expira_em IS NULL))
);
INSERT INTO balcao.wa_conexao (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Alerta (Radar, F10/A79): de uma conta (site e, com vínculo e SIM, WhatsApp) ou de um número sem conta (só WhatsApp).
CREATE TABLE IF NOT EXISTS balcao.alerta (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid REFERENCES balcao.conta (id),
  numero_hmac text CHECK (numero_hmac IS NULL OR numero_hmac ~ '^[0-9a-f]{64}$'),
  filtros jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(filtros) = 'object' AND pg_catalog.octet_length(filtros::text) <= 2000),
  site boolean NOT NULL DEFAULT true,
  whatsapp boolean NOT NULL DEFAULT false,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT alerta_titular CHECK ((conta_id IS NULL) <> (numero_hmac IS NULL)),
  CONSTRAINT alerta_canal CHECK (site OR whatsapp OR NOT ativo),
  CONSTRAINT alerta_site_conta CHECK (NOT site OR conta_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS alerta_conta ON balcao.alerta (conta_id) WHERE conta_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS alerta_numero ON balcao.alerta (numero_hmac) WHERE numero_hmac IS NOT NULL;
CREATE INDEX IF NOT EXISTS alerta_ativo ON balcao.alerta (ativo) WHERE ativo;

-- Uma entrega por alerta, anúncio e canal (A80: uma vez por alerta).
CREATE TABLE IF NOT EXISTS balcao.alerta_entrega (
  alerta_id uuid NOT NULL REFERENCES balcao.alerta (id) ON DELETE CASCADE,
  anuncio_id uuid NOT NULL,
  canal text NOT NULL CHECK (canal IN ('site','whatsapp')),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (alerta_id, anuncio_id, canal)
);
CREATE INDEX IF NOT EXISTS alerta_entrega_em ON balcao.alerta_entrega (em);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wa_contato','wa_optin','wa_recebido','wa_sessao','wa_envio','wa_codigo','wa_codigo_falha','wa_conexao','alerta','alerta_entrega'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
    EXECUTE pg_catalog.format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE balcao.%I TO balcao_app', t);
  END LOOP;
END $$;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;   -- igual à 0160: as sequências novas já nascem com a ACL final (reaplicar não muda o catálogo)
GRANT SELECT ON SEQUENCE balcao.wa_envio_id_seq, balcao.wa_codigo_falha_id_seq TO balcao_backup;   -- o pg_dump do backup lê o valor (igual à 0170)

-- ---------------------------------------------------------------------------
-- 3. Apoio: filtros do alerta (mesmos da busca pública) e casamento com o anúncio
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.alerta_filtros_ok(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS
$f$
DECLARE k text;
BEGIN
  IF p IS NULL OR pg_catalog.jsonb_typeof(p) IS DISTINCT FROM 'object' OR p = '{}'::jsonb THEN RETURN false; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p) LOOP
    IF k <> ALL (ARRAY['q','tipo','categoria','pais','material','conservacao','uf','preco_min','preco_max','ano_min','ano_max']) THEN RETURN false; END IF;
    IF k IN ('preco_min','preco_max','ano_min','ano_max') THEN
      IF pg_catalog.jsonb_typeof(p -> k) IS DISTINCT FROM 'number' OR (p ->> k) !~ '^[0-9]{1,10}$' THEN RETURN false; END IF;
      IF k LIKE 'ano%' AND (p ->> k)::bigint NOT BETWEEN 1 AND 2100 THEN RETURN false; END IF;
      IF k LIKE 'preco%' AND (p ->> k)::bigint > 1000000000 THEN RETURN false; END IF;
    ELSIF pg_catalog.jsonb_typeof(p -> k) IS DISTINCT FROM 'string' THEN RETURN false;
    END IF;
  END LOOP;
  IF p ? 'q' AND (pg_catalog.char_length(pg_catalog.btrim(p ->> 'q')) NOT BETWEEN 2 AND 100 OR (p ->> 'q') ~ '[[:cntrl:]]') THEN RETURN false; END IF;
  IF p ? 'tipo' AND (p ->> 'tipo') <> ALL (ARRAY['moeda','cedula','selo','medalha','outro']) THEN RETURN false; END IF;
  IF p ? 'categoria' AND (p ->> 'categoria') <> ALL (ARRAY['peca_avulsa','lote_colecao','lote']) THEN RETURN false; END IF;
  IF p ? 'conservacao' AND (p ->> 'conservacao') <> ALL (ARRAY['FDC','SOB','MBC','BC','R']) THEN RETURN false; END IF;
  IF p ? 'uf' AND (p ->> 'uf') <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']) THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['pais','material'] LOOP
    IF p ? k AND (pg_catalog.char_length(pg_catalog.btrim(p ->> k)) NOT BETWEEN 2 AND 60 OR (p ->> k) ~ '[[:cntrl:]]') THEN RETURN false; END IF;
  END LOOP;
  IF p ? 'preco_min' AND p ? 'preco_max' AND (p ->> 'preco_min')::bigint > (p ->> 'preco_max')::bigint THEN RETURN false; END IF;
  IF p ? 'ano_min' AND p ? 'ano_max' AND (p ->> 'ano_min')::bigint > (p ->> 'ano_max')::bigint THEN RETURN false; END IF;
  RETURN true;
END $f$;

CREATE OR REPLACE FUNCTION interno.alerta_casa(p jsonb, p_anuncio uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT EXISTS (
    SELECT 1 FROM balcao.anuncio a
     WHERE a.id = p_anuncio
       AND (NOT p ? 'tipo' OR a.tipo = p ->> 'tipo')
       AND (NOT p ? 'categoria' OR a.categoria = p ->> 'categoria')
       AND (NOT p ? 'preco_min' OR a.preco_centavos >= (p ->> 'preco_min')::bigint)
       AND (NOT p ? 'preco_max' OR a.preco_centavos <= (p ->> 'preco_max')::bigint)
       AND (NOT p ? 'uf' OR interno.conta_uf(a.dono_id) = p ->> 'uf')
       AND (NOT p ? 'q' OR a.busca @@ pg_catalog.websearch_to_tsquery('pg_catalog.portuguese'::pg_catalog.regconfig, interno.sem_acento(p ->> 'q')))
       AND (NOT (p ?| ARRAY['pais','material','conservacao','ano_min','ano_max']) OR EXISTS (
             SELECT 1 FROM balcao.item i WHERE i.anuncio_id = a.id
                AND (NOT p ? 'pais' OR interno.sem_acento(i.pais) = interno.sem_acento(pg_catalog.btrim(p ->> 'pais')))
                AND (NOT p ? 'material' OR interno.sem_acento(i.material) = interno.sem_acento(pg_catalog.btrim(p ->> 'material')))
                AND (NOT p ? 'conservacao' OR i.conservacao = p ->> 'conservacao')
                AND (NOT p ? 'ano_min' OR i.ano >= (p ->> 'ano_min')::integer)
                AND (NOT p ? 'ano_max' OR i.ano <= (p ->> 'ano_max')::integer))))
$f$;

-- Resumo legível do alerta (lista do site e do robô).
CREATE OR REPLACE FUNCTION interno.alerta_resumo(p jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.left(pg_catalog.array_to_string(ARRAY[
    CASE WHEN p ? 'q' THEN '"' || (p ->> 'q') || '"' END,
    CASE p ->> 'tipo' WHEN 'moeda' THEN 'moedas' WHEN 'cedula' THEN 'cédulas' WHEN 'selo' THEN 'selos' WHEN 'medalha' THEN 'medalhas' WHEN 'outro' THEN 'outros' END,
    CASE p ->> 'categoria' WHEN 'lote' THEN 'lotes' WHEN 'lote_colecao' THEN 'lotes de coleção' WHEN 'peca_avulsa' THEN 'peças avulsas' END,
    CASE WHEN p ? 'ano_min' AND p ? 'ano_max' THEN 'de ' || (p ->> 'ano_min') || ' a ' || (p ->> 'ano_max')
         WHEN p ? 'ano_min' THEN 'a partir de ' || (p ->> 'ano_min') WHEN p ? 'ano_max' THEN 'até ' || (p ->> 'ano_max') END,
    p ->> 'pais', p ->> 'material', p ->> 'conservacao',
    CASE WHEN p ? 'preco_max' THEN 'até ' || interno.preco_fmt((p ->> 'preco_max')::bigint) END,
    CASE WHEN p ? 'preco_min' THEN 'a partir de ' || interno.preco_fmt((p ->> 'preco_min')::bigint) END,
    CASE WHEN p ? 'uf' THEN 'vendedor em ' || (p ->> 'uf') END
  ], ', '), 200)
$f$;

-- Texto do aviso no WhatsApp. "{site}" vira o endereço do site no BFF, na hora do envio. Sempre termina com SAIR (A70).
CREATE OR REPLACE FUNCTION interno.wa_texto_alerta(p_anuncio uuid)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT 'Radar do Balcão: apareceu uma peça que combina com o seu alerta.' || E'\n' ||
         pg_catalog.left(a.titulo, 120) || ' - ' || interno.preco_fmt(a.preco_centavos) || E'\n' ||
         '{site}/anuncio/NUM-' || a.numero || E'\n\n' || 'Para parar, responda SAIR'
    FROM balcao.anuncio a WHERE a.id = p_anuncio
$f$;

-- Alertas casados quando o anúncio fica ativo: sino do site na hora; WhatsApp na fila, até wa_alertas_dia por número (C2, A71).
CREATE OR REPLACE FUNCTION interno.alertas_disparar(p_anuncio uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  a balcao.anuncio%ROWTYPE; al record; v_num text; v_hoje integer; n integer := 0;
  v_inicio_dia timestamptz := (pg_catalog.date_trunc('day', pg_catalog.clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')) AT TIME ZONE 'America/Sao_Paulo';
BEGIN
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_anuncio;
  IF NOT FOUND OR a.estado <> 'ativo' OR NOT interno.anuncio_publico(a.id) THEN RETURN 0; END IF;
  FOR al IN SELECT * FROM balcao.alerta WHERE ativo ORDER BY criado_em, id LOOP
    CONTINUE WHEN al.conta_id = a.dono_id;
    CONTINUE WHEN al.conta_id IS NOT NULL AND (interno.bloqueado_entre(al.conta_id, a.dono_id)
                  OR NOT EXISTS (SELECT 1 FROM balcao.conta c WHERE c.id = al.conta_id AND c.estado = 'ativa'));
    CONTINUE WHEN NOT interno.alerta_casa(al.filtros, a.id);
    IF al.site THEN
      INSERT INTO balcao.alerta_entrega (alerta_id, anuncio_id, canal) VALUES (al.id, a.id, 'site') ON CONFLICT DO NOTHING;
      IF FOUND THEN
        INSERT INTO balcao.notificacao (conta_id, tipo, alvo_id, dados, chave_dedupe)
        VALUES (al.conta_id, 'alerta', a.id, pg_catalog.jsonb_build_object('codigo', '#NUM-' || a.numero, 'titulo', pg_catalog.left(a.titulo, 120),
                'preco', interno.preco_fmt(a.preco_centavos), 'alerta', interno.alerta_resumo(al.filtros)), 'alerta:' || al.id || ':' || a.id)
        ON CONFLICT (chave_dedupe) DO NOTHING;
        n := n + 1;
      END IF;
    END IF;
    IF al.whatsapp THEN
      v_num := COALESCE(al.numero_hmac, (SELECT numero_hmac FROM balcao.wa_contato WHERE conta_id = al.conta_id));
      CONTINUE WHEN v_num IS NULL;
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM balcao.wa_contato WHERE numero_hmac = v_num AND sair_em IS NULL);
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = v_num AND tipo = 'alertas' AND saida_em IS NULL);
      INSERT INTO balcao.alerta_entrega (alerta_id, anuncio_id, canal) VALUES (al.id, a.id, 'whatsapp') ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      SELECT pg_catalog.count(*) INTO v_hoje FROM balcao.wa_envio WHERE numero_hmac = v_num AND tipo = 'alerta' AND criado_em >= v_inicio_dia AND estado <> 'cancelado';
      -- Passou do teto do dia: fica só o sino do site (quando houver conta). Limitação registrada: o resumo do excesso não é enviado.
      CONTINUE WHEN v_hoje >= interno.cfg('wa_alertas_dia');
      INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto, anuncio_id, alerta_id) VALUES (v_num, 'alerta', interno.wa_texto_alerta(a.id), a.id, al.id);
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $f$;

-- Gatilho do anúncio: ficou ativo = dispara; saiu de ativo (venda, pausa, remoção) = cancela os avisos ainda na fila (A80).
CREATE OR REPLACE FUNCTION interno.tg_anuncio_alertas()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
BEGIN
  IF NEW.estado = 'ativo' AND OLD.estado IS DISTINCT FROM 'ativo' THEN
    PERFORM interno.alertas_disparar(NEW.id);
  ELSIF OLD.estado = 'ativo' AND NEW.estado <> 'ativo' THEN
    UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'ANUNCIO_INDISPONIVEL' WHERE anuncio_id = NEW.id AND estado = 'pendente';
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS anuncio_alertas ON balcao.anuncio;
CREATE TRIGGER anuncio_alertas AFTER UPDATE OF estado ON balcao.anuncio FOR EACH ROW EXECUTE FUNCTION interno.tg_anuncio_alertas();

-- Conta anonimizada pela exclusão (nome apagado na etapa "dados"): some tudo do M3 ligado a ela.
CREATE OR REPLACE FUNCTION interno.tg_conta_m3_apagar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_num text;
BEGIN
  IF OLD.nome IS NOT NULL AND NEW.nome IS NULL THEN
    DELETE FROM balcao.alerta WHERE conta_id = NEW.id;
    DELETE FROM balcao.wa_codigo WHERE conta_id = NEW.id;
    SELECT numero_hmac INTO v_num FROM balcao.wa_contato WHERE conta_id = NEW.id;
    IF v_num IS NOT NULL THEN
      DELETE FROM balcao.alerta WHERE numero_hmac = v_num;
      DELETE FROM balcao.wa_envio WHERE numero_hmac = v_num;
      DELETE FROM balcao.wa_contato WHERE numero_hmac = v_num;   -- opt-in e sessão vão junto (cascata)
    END IF;
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS conta_m3_apagar ON balcao.conta;
CREATE TRIGGER conta_m3_apagar AFTER UPDATE OF nome ON balcao.conta FOR EACH ROW EXECUTE FUNCTION interno.tg_conta_m3_apagar();

-- Retenção do M3 (chamada pela pulsação do robô e pelo tick do site): ids 7 dias, envios 30, entregas 90, sessões e códigos vencidos.
CREATE OR REPLACE FUNCTION interno.wa_limpar()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp(); r jsonb := '{}'::jsonb; n integer;
BEGIN
  DELETE FROM balcao.wa_recebido WHERE mensagem_id IN (SELECT mensagem_id FROM balcao.wa_recebido WHERE recebido_em < v_agora - interval '7 days' LIMIT 2000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('wa_recebido', n);
  DELETE FROM balcao.wa_envio WHERE id IN (SELECT id FROM balcao.wa_envio WHERE criado_em < v_agora - interval '30 days' AND estado <> 'reservado' LIMIT 2000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('wa_envio', n);
  DELETE FROM balcao.alerta_entrega WHERE em < v_agora - interval '90 days';
  DELETE FROM balcao.wa_sessao WHERE expira_em < v_agora;
  DELETE FROM balcao.wa_codigo WHERE expira_em < v_agora - interval '1 day';
  DELETE FROM balcao.wa_codigo_falha WHERE em < v_agora - interval '1 day';
  UPDATE balcao.wa_conexao SET qr = NULL, qr_expira_em = NULL WHERE qr_expira_em < v_agora;
  -- Reserva vencida: a VM pode ter enviado ou não. Nunca repete (A80/plano 11): vira "incerto".
  UPDATE balcao.wa_envio SET estado = 'incerto', reservado_ate = NULL, executor = NULL, erro_codigo = 'RESERVA_VENCIDA'
   WHERE estado = 'reservado' AND reservado_ate < v_agora;
  RETURN r;
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Site: alertas e vínculo do WhatsApp (conta)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.alerta_json(al balcao.alerta)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object('id', al.id, 'filtros', al.filtros, 'resumo', interno.alerta_resumo(al.filtros),
    'canais', (SELECT pg_catalog.jsonb_agg(c) FROM pg_catalog.unnest(ARRAY[CASE WHEN al.site THEN 'site' END, CASE WHEN al.whatsapp THEN 'whatsapp' END]) c WHERE c IS NOT NULL),
    'ativo', al.ativo, 'criado_em', interno.iso(al.criado_em))
$f$;

CREATE OR REPLACE FUNCTION api.alertas_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(interno.alerta_json(al) ORDER BY al.criado_em DESC, al.id), '[]'::jsonb) INTO v_itens
    FROM balcao.alerta al WHERE al.conta_id = v_conta AND al.ativo;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'maximo', interno.cfg('alertas_max_conta'),
    'whatsapp', interno.wa_situacao_json(v_conta)));
END $f$;

-- Situação do WhatsApp da conta: vínculo, opt-ins e se o canal está em uso (para a tela de alertas e a conta).
CREATE OR REPLACE FUNCTION interno.wa_situacao_json(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'vinculado', w.numero_hmac IS NOT NULL,
    'vinculado_em', interno.iso(w.vinculado_em),
    'alertas', EXISTS (SELECT 1 FROM balcao.wa_optin o WHERE o.numero_hmac = w.numero_hmac AND o.tipo = 'alertas' AND o.saida_em IS NULL),
    'catalogo', EXISTS (SELECT 1 FROM balcao.wa_optin o WHERE o.numero_hmac = w.numero_hmac AND o.tipo = 'catalogo' AND o.saida_em IS NULL),
    'canal_ligado', EXISTS (SELECT 1 FROM balcao.canal c WHERE c.nome = 'whatsapp' AND c.ligado))
  FROM (SELECT 1) x LEFT JOIN balcao.wa_contato w ON w.conta_id = p_conta
$f$;

CREATE OR REPLACE FUNCTION api.alerta_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_canais jsonb; v_site boolean; v_wa boolean; al balcao.alerta%ROWTYPE; v_num text;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_canais := p_dados -> 'canais';
  IF NOT interno.chaves_ok(p_dados, ARRAY['filtros','canais']) OR NOT interno.alerta_filtros_ok(p_dados -> 'filtros')
     OR pg_catalog.jsonb_typeof(v_canais) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_canais) NOT BETWEEN 1 AND 2
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_canais) c WHERE c NOT IN ('"site"'::jsonb, '"whatsapp"'::jsonb)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_site := v_canais ? 'site'; v_wa := v_canais ? 'whatsapp';
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;   -- trava: o teto de 20 não fura com dois pedidos juntos
  IF (SELECT pg_catalog.count(*) FROM balcao.alerta WHERE conta_id = v_conta AND ativo) >= interno.cfg('alertas_max_conta') THEN
    RETURN interno.erro(429, 'LIMITE_ATINGIDO');
  END IF;
  IF v_wa THEN
    -- WhatsApp só com número vinculado e SIM dado ao robô (A69/A79).
    SELECT numero_hmac INTO v_num FROM balcao.wa_contato WHERE conta_id = v_conta AND sair_em IS NULL;
    IF v_num IS NULL OR NOT EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = v_num AND tipo = 'alertas' AND saida_em IS NULL) THEN
      RETURN interno.erro(403, 'CONSENTIMENTO_NECESSARIO');
    END IF;
  END IF;
  INSERT INTO balcao.alerta (conta_id, filtros, site, whatsapp) VALUES (v_conta, p_dados -> 'filtros', v_site, v_wa) RETURNING * INTO al;
  RETURN interno.resp(201, interno.alerta_json(al));
END $f$;

CREATE OR REPLACE FUNCTION api.alerta_excluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  DELETE FROM balcao.alerta WHERE id = v_id AND conta_id = v_conta;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'ALERTA_EXCLUIDO' WHERE alerta_id = v_id AND estado = 'pendente';
  RETURN interno.resp(204, '{}'::jsonb);
END $f$;

CREATE OR REPLACE FUNCTION api.whatsapp_situacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, interno.wa_situacao_json(v_conta));
END $f$;

-- Código de 6 dígitos para mandar ao robô ("VINCULAR 123456"). Vale 10 min; um novo substitui o anterior; no máximo 1 por minuto.
CREATE OR REPLACE FUNCTION api.whatsapp_codigo(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_cod text; v_exp timestamptz; v_ant timestamptz; i integer;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT criado_em INTO v_ant FROM balcao.wa_codigo WHERE conta_id = v_conta;
  IF v_ant IS NOT NULL AND v_ant > pg_catalog.clock_timestamp() - interval '60 seconds' THEN RETURN interno.erro_429(v_ant + interval '60 seconds'); END IF;
  v_exp := pg_catalog.clock_timestamp() + interval '10 minutes';
  FOR i IN 1..5 LOOP
    v_cod := pg_catalog.lpad(((('x' || pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 8))::bit(32)::bigint % 1000000))::text, 6, '0');
    BEGIN
      INSERT INTO balcao.wa_codigo (conta_id, codigo_hash, expira_em) VALUES (v_conta, interno.wa_codigo_hash(v_cod), v_exp)
      ON CONFLICT (conta_id) DO UPDATE SET codigo_hash = EXCLUDED.codigo_hash, expira_em = EXCLUDED.expira_em, criado_em = pg_catalog.clock_timestamp();
      RETURN interno.resp(200, pg_catalog.jsonb_build_object('codigo', v_cod, 'expira_em', interno.iso(v_exp)));
    EXCEPTION WHEN unique_violation THEN NULL;   -- código já em uso por outra conta: sorteia de novo
    END;
  END LOOP;
  RETURN interno.erro(503, 'INDISPONIVEL');
END $f$;

CREATE OR REPLACE FUNCTION interno.wa_codigo_hash(p_codigo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('balcao-wa|' || p_codigo, 'UTF8')), 'hex') $f$;

-- Desvincula: o número continua podendo falar com o robô, mas perde a conta, os opt-ins e os alertas por WhatsApp.
CREATE OR REPLACE FUNCTION api.whatsapp_desvincular(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_num text;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT numero_hmac INTO v_num FROM balcao.wa_contato WHERE conta_id = v_conta FOR UPDATE;
  IF v_num IS NOT NULL THEN
    PERFORM interno.wa_parar(v_num, false);
    UPDATE balcao.wa_contato SET conta_id = NULL, vinculado_em = NULL WHERE numero_hmac = v_num;
  END IF;
  UPDATE balcao.alerta SET whatsapp = false, ativo = site WHERE conta_id = v_conta AND whatsapp;
  RETURN interno.resp(204, '{}'::jsonb);
END $f$;

-- Para tudo de um número (SAIR, desvínculo): opt-ins encerrados, alertas por WhatsApp desligados e fila cancelada (A70).
CREATE OR REPLACE FUNCTION interno.wa_parar(p_num text, p_sair boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid;
BEGIN
  SELECT conta_id INTO v_conta FROM balcao.wa_contato WHERE numero_hmac = p_num;
  UPDATE balcao.wa_optin SET saida_em = pg_catalog.clock_timestamp() WHERE numero_hmac = p_num AND saida_em IS NULL;
  UPDATE balcao.alerta SET whatsapp = false, ativo = site WHERE (numero_hmac = p_num OR (v_conta IS NOT NULL AND conta_id = v_conta)) AND whatsapp;
  UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'SAIR' WHERE numero_hmac = p_num AND estado = 'pendente';
  IF p_sair THEN UPDATE balcao.wa_contato SET sair_em = pg_catalog.clock_timestamp() WHERE numero_hmac = p_num; END IF;
  DELETE FROM balcao.wa_sessao WHERE numero_hmac = p_num;
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Administração do canal (A67, A82, A83)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.wa_admin_json(p_qr boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'conexao', x.estado, 'atualizado_em', interno.iso(x.atualizado_em),
    'qr', CASE WHEN p_qr AND x.qr_expira_em > pg_catalog.clock_timestamp() THEN x.qr END,
    'qr_expira_em', CASE WHEN p_qr AND x.qr_expira_em > pg_catalog.clock_timestamp() THEN interno.iso(x.qr_expira_em) END,
    'chip_confirmado_em', interno.iso(c.chip_confirmado_em), 'ligado', COALESCE(c.ligado, false), 'estado', COALESCE(c.estado, 'desligado'),
    'fila', pg_catalog.jsonb_build_object(
      'pendentes', (SELECT pg_catalog.count(*) FROM balcao.wa_envio WHERE estado = 'pendente'),
      'enviados_hora', (SELECT pg_catalog.count(*) FROM balcao.wa_envio WHERE estado = 'enviado' AND enviado_em > pg_catalog.clock_timestamp() - interval '1 hour'),
      'enviados_dia', (SELECT pg_catalog.count(*) FROM balcao.wa_envio WHERE estado = 'enviado' AND enviado_em > pg_catalog.clock_timestamp() - interval '24 hours'),
      'falhas_dia', (SELECT pg_catalog.count(*) FROM balcao.wa_envio WHERE estado IN ('falhou','incerto') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours'),
      'por_hora', interno.cfg('wa_por_hora'), 'por_dia', interno.cfg('wa_por_dia')),
    'contatos', (SELECT pg_catalog.count(*) FROM balcao.wa_contato), 'vinculados', (SELECT pg_catalog.count(*) FROM balcao.wa_contato WHERE conta_id IS NOT NULL))
  FROM balcao.wa_conexao x LEFT JOIN balcao.canal c ON c.nome = 'whatsapp' WHERE x.id = 1
$f$;

CREATE OR REPLACE FUNCTION api.whatsapp_admin(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb; v_qr boolean;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['qr']) OR (p_dados ? 'qr' AND pg_catalog.jsonb_typeof(p_dados -> 'qr') IS DISTINCT FROM 'boolean') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_qr := COALESCE((p_dados ->> 'qr')::boolean, false);
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', v_qr);   -- o QR pede senha confirmada (A83)
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF v_qr THEN
    PERFORM interno.auditar((v ->> 'conta_id')::uuid, 'admin', 'whatsapp.qr_ver', 'canal', NULL, NULL, pg_catalog.jsonb_build_object('tipo', 'whatsapp'), p_ctx ->> 'req_id');
  END IF;
  RETURN interno.resp(200, interno.wa_admin_json(v_qr));
END $f$;

-- "Chip exclusivo confirmado" (A67): sem isto o robô não envia nada. Pede senha confirmada e fica na auditoria.
CREATE OR REPLACE FUNCTION api.whatsapp_chip(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['confirmacao']) OR (p_dados -> 'confirmacao') IS DISTINCT FROM 'true'::jsonb THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  UPDATE balcao.canal SET chip_confirmado_em = pg_catalog.clock_timestamp() WHERE nome = 'whatsapp';
  PERFORM interno.auditar((v ->> 'conta_id')::uuid, 'admin', 'whatsapp.chip_confirmado', 'canal', NULL, NULL, pg_catalog.jsonb_build_object('tipo', 'whatsapp'), p_ctx ->> 'req_id');
  RETURN interno.resp(200, interno.wa_admin_json(false));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. Robô (internas: só o BFF, com a chave secreta; o BFF confere a assinatura da VM antes)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.wa_num_ok(p jsonb, k text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.jsonb_typeof(p -> k) = 'string' AND (p ->> k) ~ '^[0-9a-f]{64}$' $f$;

-- Mensagem recebida: repetição (A65), ritmo (A66), cadastro do número (escreveu primeiro, A68) e SAIR (A70) antes de qualquer outra coisa.
-- Devolve o que o BFF precisa para responder: sessão do menu, conta vinculada e opt-ins. Nunca o texto da mensagem.
CREATE OR REPLACE FUNCTION api.robo_receber(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; v_agora timestamptz := pg_catalog.clock_timestamp(); n integer;
  w balcao.wa_contato%ROWTYPE; s balcao.wa_sessao%ROWTYPE; v_sair boolean; v_novo boolean := false; v_ja_saiu boolean;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['mensagem_id','numero_hmac','numero_cifra','numero_nonce','chave_versao','sair'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'mensagem_id') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'mensagem_id') NOT BETWEEN 1 AND 128
     OR NOT interno.wa_num_ok(p_dados, 'numero_hmac') OR pg_catalog.jsonb_typeof(p_dados -> 'sair') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_dados -> 'numero_cifra') IS DISTINCT FROM 'string' OR pg_catalog.jsonb_typeof(p_dados -> 'numero_nonce') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave_versao') IS DISTINCT FROM 'string' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_num := p_dados ->> 'numero_hmac'; v_sair := (p_dados ->> 'sair')::boolean;
  INSERT INTO balcao.wa_recebido (mensagem_id, numero_hmac) VALUES (p_dados ->> 'mensagem_id', v_num) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'repetida')); END IF;
  -- SAIR vale sempre, mesmo acima do ritmo (A70); o resto passa pelo limite de entrada.
  IF NOT v_sair THEN
    SELECT pg_catalog.count(*) INTO n FROM balcao.wa_recebido WHERE numero_hmac = v_num AND recebido_em > v_agora - interval '60 seconds';
    IF n > interno.cfg('wa_entrada_min') THEN RETURN interno.resp(202, pg_catalog.jsonb_build_object('situacao', 'descartada')); END IF;
  END IF;
  v_ja_saiu := EXISTS (SELECT 1 FROM balcao.wa_contato WHERE numero_hmac = v_num AND sair_em IS NOT NULL);
  INSERT INTO balcao.wa_contato (numero_hmac, numero_cifra, numero_nonce, chave_versao)
  VALUES (v_num, p_dados ->> 'numero_cifra', p_dados ->> 'numero_nonce', p_dados ->> 'chave_versao')
  ON CONFLICT (numero_hmac) DO UPDATE SET numero_cifra = EXCLUDED.numero_cifra, numero_nonce = EXCLUDED.numero_nonce, chave_versao = EXCLUDED.chave_versao,
         ultima_msg_em = v_agora, sair_em = CASE WHEN v_sair THEN balcao.wa_contato.sair_em ELSE NULL END
  RETURNING (xmax = 0) INTO v_novo;
  SELECT * INTO w FROM balcao.wa_contato WHERE numero_hmac = v_num FOR UPDATE;
  IF v_sair THEN
    PERFORM interno.wa_parar(v_num, true);
    -- Uma confirmação só (A70): nada se o número já tinha saído ou se já houve confirmação nas últimas 24 h
    -- (SAIR repetido não pode gastar a cota do chip). A confirmação passa à frente da fila, mas respeita o teto (C2).
    IF NOT v_ja_saiu AND NOT EXISTS (SELECT 1 FROM balcao.wa_envio WHERE numero_hmac = v_num AND tipo = 'confirmacao' AND criado_em > v_agora - interval '24 hours') THEN
      INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto)
      VALUES (v_num, 'confirmacao', 'Pronto. Você não vai mais receber mensagens do Balcão Numismático. Se mudar de ideia, mande OI.');
    END IF;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'sair'));
  END IF;
  SELECT * INTO s FROM balcao.wa_sessao WHERE numero_hmac = v_num AND expira_em > v_agora;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'nova', 'primeira', v_novo,
    'estado', COALESCE(s.estado, 'inicio'), 'contexto', COALESCE(s.contexto, '{}'::jsonb),
    'conta', CASE WHEN w.conta_id IS NULL THEN NULL ELSE (SELECT pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome) FROM balcao.conta c WHERE c.id = w.conta_id) END,
    'alertas_optin', EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = v_num AND tipo = 'alertas' AND saida_em IS NULL),
    'catalogo_optin', EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = v_num AND tipo = 'catalogo' AND saida_em IS NULL)));
END $f$;

-- Grava o estado do menu e põe as respostas na fila (até 3 por mensagem). Número que mandou SAIR não recebe nada.
CREATE OR REPLACE FUNCTION api.robo_responder(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; t jsonb; n integer := 0; v_hora integer; v_dia integer; v_todos integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','estado','contexto','textos']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
     OR pg_catalog.jsonb_typeof(p_dados -> 'estado') IS DISTINCT FROM 'string' OR (p_dados ->> 'estado') !~ '^[a-z_]{1,30}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'contexto') IS DISTINCT FROM 'object' OR pg_catalog.octet_length((p_dados -> 'contexto')::text) > 2000
     OR pg_catalog.jsonb_typeof(p_dados -> 'textos') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(p_dados -> 'textos') NOT BETWEEN 0 AND 3
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_dados -> 'textos') x WHERE pg_catalog.jsonb_typeof(x) IS DISTINCT FROM 'string' OR pg_catalog.char_length(x #>> '{}') NOT BETWEEN 1 AND 2000) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_num := p_dados ->> 'numero_hmac';
  PERFORM 1 FROM balcao.wa_contato WHERE numero_hmac = v_num AND sair_em IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  INSERT INTO balcao.wa_sessao (numero_hmac, estado, contexto, expira_em)
  VALUES (v_num, p_dados ->> 'estado', p_dados -> 'contexto', pg_catalog.clock_timestamp() + interval '2 hours')
  ON CONFLICT (numero_hmac) DO UPDATE SET estado = EXCLUDED.estado, contexto = EXCLUDED.contexto, expira_em = EXCLUDED.expira_em;
  -- Um número não gasta a cota do chip (A66, C2): a resposta nova substitui a que ainda não saiu, e cada número
  -- recebe no máximo 20 respostas por hora e 60 por dia (acima disso o robô fica calado para ele até baixar).
  UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'SUBSTITUIDA' WHERE numero_hmac = v_num AND tipo = 'resposta' AND estado = 'pendente';
  SELECT pg_catalog.count(*) FILTER (WHERE criado_em > pg_catalog.clock_timestamp() - interval '1 hour'), pg_catalog.count(*)
    INTO v_hora, v_dia FROM balcao.wa_envio
   WHERE numero_hmac = v_num AND tipo = 'resposta' AND estado IN ('reservado','enviado','incerto','falhou') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours';
  -- 30% da cota diária do chip fica para os avisos: respostas de todos juntos param em 70% de wa_por_dia.
  SELECT pg_catalog.count(*) INTO v_todos FROM balcao.wa_envio
   WHERE tipo = 'resposta' AND estado IN ('reservado','enviado','incerto','falhou','pendente') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours';
  FOR t IN SELECT x FROM pg_catalog.jsonb_array_elements(p_dados -> 'textos') x LOOP
    EXIT WHEN v_hora + n >= 20 OR v_dia + n >= 60 OR (v_todos + n) * 10 >= interno.cfg('wa_por_dia') * 7;
    INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto) VALUES (v_num, 'resposta', t #>> '{}');
    n := n + 1;
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('enfileiradas', n));
END $f$;

-- "VINCULAR 123456": liga o número à conta que gerou o código no site. 5 erros por hora por número.
CREATE OR REPLACE FUNCTION api.robo_vincular(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; k balcao.wa_codigo%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','codigo']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
     OR pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[0-9]{6}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_num := p_dados ->> 'numero_hmac';
  PERFORM 1 FROM balcao.wa_contato WHERE numero_hmac = v_num FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  -- 5 erros por hora por número e 30 por hora no total (muitos números tentando adivinhar códigos).
  IF (SELECT pg_catalog.count(*) FROM balcao.wa_codigo_falha WHERE numero_hmac = v_num AND em > v_agora - interval '1 hour') >= 5
     OR (SELECT pg_catalog.count(*) FROM balcao.wa_codigo_falha WHERE em > v_agora - interval '1 hour') >= 30 THEN
    RETURN interno.resp(429, pg_catalog.jsonb_build_object('situacao', 'limite'));
  END IF;
  SELECT * INTO k FROM balcao.wa_codigo WHERE codigo_hash = interno.wa_codigo_hash(p_dados ->> 'codigo') AND expira_em > v_agora FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM balcao.conta WHERE id = k.conta_id AND estado = 'ativa') THEN
    INSERT INTO balcao.wa_codigo_falha (numero_hmac) VALUES (v_num);
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'codigo_invalido'));
  END IF;
  -- A conta pode ter outro número antes: este passa a valer (o antigo perde o vínculo e os alertas por WhatsApp).
  PERFORM interno.wa_parar(w.numero_hmac, false) FROM balcao.wa_contato w WHERE w.conta_id = k.conta_id AND w.numero_hmac <> v_num;
  UPDATE balcao.wa_contato SET conta_id = NULL, vinculado_em = NULL WHERE conta_id = k.conta_id AND numero_hmac <> v_num;
  UPDATE balcao.wa_contato SET conta_id = k.conta_id, vinculado_em = v_agora WHERE numero_hmac = v_num;
  DELETE FROM balcao.wa_codigo WHERE conta_id = k.conta_id;
  -- Alertas que o número criou sem conta passam para a conta (com site ligado).
  UPDATE balcao.alerta SET conta_id = k.conta_id, numero_hmac = NULL, site = true WHERE numero_hmac = v_num;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'vinculado', 'nome', (SELECT nome FROM balcao.conta WHERE id = k.conta_id)));
END $f$;

-- "Meus anúncios" (A75): só da conta vinculada ao número.
CREATE OR REPLACE FUNCTION api.robo_meus(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_conta uuid; v_itens jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT conta_id INTO v_conta FROM balcao.wa_contato WHERE numero_hmac = p_dados ->> 'numero_hmac';
  IF v_conta IS NULL THEN RETURN interno.erro(403, 'NAO_VINCULADO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('codigo', '#NUM-' || a.numero, 'titulo', pg_catalog.left(a.titulo, 80), 'estado', a.estado,
           'preco', interno.preco_fmt(a.preco_centavos)) ORDER BY a.atualizado_em DESC), '[]'::jsonb)
    INTO v_itens
    FROM (SELECT * FROM balcao.anuncio WHERE dono_id = v_conta AND conteudo_apagado_em IS NULL AND estado <> 'removido' ORDER BY atualizado_em DESC LIMIT 10) a;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- "VENDIDO #NUM-1234" (A75): marca como vendida só se o anúncio é da conta vinculada e está ativo ou pausado.
CREATE OR REPLACE FUNCTION api.robo_vendido(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_conta uuid; a balcao.anuncio%ROWTYPE; r jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','numero']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
     OR NOT COALESCE(interno.num_ok(p_dados -> 'numero', 1, 999999999, true), false) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT conta_id INTO v_conta FROM balcao.wa_contato WHERE numero_hmac = p_dados ->> 'numero_hmac';
  IF v_conta IS NULL THEN RETURN interno.erro(403, 'NAO_VINCULADO'); END IF;
  SELECT * INTO a FROM balcao.anuncio WHERE numero = (p_dados ->> 'numero')::bigint;
  IF NOT FOUND OR a.dono_id <> v_conta THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- de outra conta: mesma recusa (A75)
  IF a.estado NOT IN ('ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  r := interno.transicionar(a.id, 'vendido', 'dono', v_conta, a.versao, '{}'::jsonb, p_ctx ->> 'req_id');
  IF (r ->> 'status')::integer <> 200 THEN RETURN r; END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('codigo', '#NUM-' || a.numero, 'titulo', pg_catalog.left(a.titulo, 80)));
END $f$;

-- Alerta pelo WhatsApp depois do SIM (A69): grava o opt-in com a versão do texto e o alerta (da conta, se vinculada).
CREATE OR REPLACE FUNCTION api.robo_alerta(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; v_conta uuid; v_n integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','filtros','texto_versao']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
     OR NOT interno.alerta_filtros_ok(p_dados -> 'filtros')
     OR pg_catalog.jsonb_typeof(p_dados -> 'texto_versao') IS DISTINCT FROM 'string' OR (p_dados ->> 'texto_versao') !~ '^[a-z0-9.-]{1,20}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_num := p_dados ->> 'numero_hmac';
  SELECT conta_id INTO v_conta FROM balcao.wa_contato WHERE numero_hmac = v_num AND sair_em IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM balcao.alerta WHERE ativo AND (numero_hmac = v_num OR (v_conta IS NOT NULL AND conta_id = v_conta));
  IF v_n >= interno.cfg('alertas_max_conta') THEN RETURN interno.erro(429, 'LIMITE_ATINGIDO'); END IF;
  INSERT INTO balcao.wa_optin (numero_hmac, tipo, texto_versao) VALUES (v_num, 'alertas', p_dados ->> 'texto_versao')
  ON CONFLICT (numero_hmac, tipo) WHERE saida_em IS NULL DO NOTHING;
  IF v_conta IS NULL THEN
    INSERT INTO balcao.alerta (numero_hmac, filtros, site, whatsapp) VALUES (v_num, p_dados -> 'filtros', false, true);
  ELSE
    INSERT INTO balcao.alerta (conta_id, filtros, site, whatsapp) VALUES (v_conta, p_dados -> 'filtros', true, true);
  END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('resumo', interno.alerta_resumo(p_dados -> 'filtros')));
END $f$;

-- Alertas do número (e da conta vinculada) para o menu do robô.
CREATE OR REPLACE FUNCTION api.robo_alertas(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; v_conta uuid; v_itens jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_num := p_dados ->> 'numero_hmac';
  SELECT conta_id INTO v_conta FROM balcao.wa_contato WHERE numero_hmac = v_num;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('resumo', interno.alerta_resumo(al.filtros), 'whatsapp', al.whatsapp) ORDER BY al.criado_em), '[]'::jsonb)
    INTO v_itens FROM balcao.alerta al WHERE al.ativo AND (al.numero_hmac = v_num OR (v_conta IS NOT NULL AND al.conta_id = v_conta));
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- A VM pede o próximo envio. Tudo é conferido aqui, no banco, na hora (A68, A71, A82, plano 11 "antes do envio"):
-- canal ligado, chip confirmado, aparelho conectado, tetos por hora e por dia, espaço mínimo entre envios, número sem SAIR,
-- anúncio ainda ativo e opt-in ativo (aviso de alerta). Reserva de 60 s; a reserva vencida vira "incerto" e não se repete.
CREATE OR REPLACE FUNCTION api.robo_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_agora timestamptz := pg_catalog.clock_timestamp(); c balcao.canal%ROWTYPE; v_con text;
  v_ult timestamptz; v_hora integer; v_dia integer; j balcao.wa_envio%ROWTYPE; w balcao.wa_contato%ROWTYPE; v_ok boolean; v_esp integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM interno.wa_limpar();
  SELECT * INTO c FROM balcao.canal WHERE nome = 'whatsapp';
  SELECT estado INTO v_con FROM balcao.wa_conexao WHERE id = 1;
  IF NOT c.ligado THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'canal_desligado', 'espera_s', 60)); END IF;
  IF c.chip_confirmado_em IS NULL THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'chip_nao_confirmado', 'espera_s', 60)); END IF;
  IF v_con IS DISTINCT FROM 'conectado' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'desconectado', 'espera_s', 30)); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.wa_envio.reservar'));   -- um envio por vez: o espaço entre envios vale para todos
  IF EXISTS (SELECT 1 FROM balcao.wa_envio WHERE estado = 'reservado') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'ocupado', 'espera_s', 5));
  END IF;
  SELECT pg_catalog.max(enviado_em), pg_catalog.count(*) FILTER (WHERE enviado_em > v_agora - interval '1 hour'), pg_catalog.count(*)
    INTO v_ult, v_hora, v_dia FROM balcao.wa_envio WHERE estado = 'enviado' AND enviado_em > v_agora - interval '24 hours';
  IF v_hora >= interno.cfg('wa_por_hora') OR v_dia >= interno.cfg('wa_por_dia') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'teto', 'espera_s', 300));
  END IF;
  -- Espaço aleatório entre envios (A71): o próximo só sai depois de min + sorteio até max segundos do último.
  v_esp := interno.cfg('wa_espaco_min_s') + pg_catalog.floor(pg_catalog.random() * (GREATEST(interno.cfg('wa_espaco_max_s') - interno.cfg('wa_espaco_min_s'), 0) + 1))::integer;
  IF v_ult IS NOT NULL AND v_ult + v_esp * interval '1 second' > v_agora THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'espaco', 'espera_s', GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM (v_ult + v_esp * interval '1 second' - v_agora)))::integer)));
  END IF;
  LOOP
    SELECT * INTO j FROM balcao.wa_envio WHERE estado = 'pendente' AND disponivel_em <= v_agora
     ORDER BY CASE tipo WHEN 'confirmacao' THEN 0 WHEN 'resposta' THEN 1 ELSE 2 END, disponivel_em, id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'vazia', 'espera_s', 5)); END IF;
    SELECT * INTO w FROM balcao.wa_contato WHERE numero_hmac = j.numero_hmac;
    v_ok := FOUND AND (w.sair_em IS NULL OR j.tipo = 'confirmacao');
    IF v_ok AND j.tipo = 'alerta' THEN
      v_ok := EXISTS (SELECT 1 FROM balcao.anuncio a WHERE a.id = j.anuncio_id AND a.estado = 'ativo') AND interno.anuncio_publico(j.anuncio_id)
              AND EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = j.numero_hmac AND tipo = 'alertas' AND saida_em IS NULL)
              AND EXISTS (SELECT 1 FROM balcao.alerta WHERE id = j.alerta_id AND ativo AND whatsapp);
    ELSIF v_ok AND j.tipo = 'catalogo' THEN
      -- catálogo velho não sai (o do dia seguinte já vem): só até 20 h depois de entrar na fila
      v_ok := j.criado_em > v_agora - interval '20 hours'
              AND EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = j.numero_hmac AND tipo = 'catalogo' AND saida_em IS NULL);
    END IF;
    IF NOT v_ok THEN
      UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'CONFERENCIA' WHERE id = j.id;
      CONTINUE;
    END IF;
    UPDATE balcao.wa_envio SET estado = 'reservado', reservado_ate = v_agora + interval '60 seconds', executor = p_dados ->> 'executor', tentativas = tentativas + 1
     WHERE id = j.id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', pg_catalog.jsonb_build_object('id', j.id, 'texto', j.texto,
      'numero_cifra', w.numero_cifra, 'numero_nonce', w.numero_nonce, 'chave_versao', w.chave_versao, 'numero_hmac', w.numero_hmac)));
  END LOOP;
END $f$;

-- Resultado do envio (A84): ok = enviado; falha = até 3 tentativas com espera de 1, 5 e 15 min, depois "falhou"; incerto não se repete.
CREATE OR REPLACE FUNCTION api.robo_resultado(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); j balcao.wa_envio%ROWTYPE; v_res text; v_cod text; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','executor','resultado','codigo']) OR NOT COALESCE(interno.num_ok(p_dados -> 'id', 1, 9007199254740991, true), false)
     OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'resultado') IS NULL OR (p_dados ->> 'resultado') <> ALL (ARRAY['enviado','falhou','incerto'])
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$')) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_res := p_dados ->> 'resultado'; v_cod := p_dados ->> 'codigo';
  SELECT * INTO j FROM balcao.wa_envio WHERE id = (p_dados ->> 'id')::bigint FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  -- Repetir o mesmo resultado é inofensivo (a VM pode reenviar a resposta se a rede cair).
  IF j.estado IN ('enviado','falhou','incerto','cancelado') THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', j.estado)); END IF;
  IF j.estado <> 'reservado' OR j.executor IS DISTINCT FROM p_dados ->> 'executor' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  IF v_res = 'enviado' THEN
    UPDATE balcao.wa_envio SET estado = 'enviado', enviado_em = v_agora, reservado_ate = NULL, executor = NULL, erro_codigo = NULL WHERE id = j.id;
  ELSIF v_res = 'incerto' OR j.tentativas >= 3 THEN
    UPDATE balcao.wa_envio SET estado = CASE WHEN v_res = 'incerto' THEN 'incerto' ELSE 'falhou' END, reservado_ate = NULL, executor = NULL,
           erro_codigo = COALESCE(v_cod, 'FALHA_ENVIO') WHERE id = j.id;
  ELSE
    UPDATE balcao.wa_envio SET estado = 'pendente', reservado_ate = NULL, executor = NULL, erro_codigo = COALESCE(v_cod, 'FALHA_ENVIO'),
           disponivel_em = v_agora + (CASE j.tentativas WHEN 1 THEN 60 WHEN 2 THEN 300 ELSE 900 END) * interval '1 second' WHERE id = j.id;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', (SELECT estado FROM balcao.wa_envio WHERE id = j.id)));
END $f$;

-- Pulsação e estado do aparelho (A82). Desconectado ou banido: canal degradado (a fila para sozinha na reserva) e o admin vê.
-- O QR vem como texto e vive até 60 s (A83); some ao conectar. Também roda a limpeza do M3.
CREATE OR REPLACE FUNCTION api.robo_estado(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_est text; v_agora timestamptz := pg_catalog.clock_timestamp(); c balcao.canal%ROWTYPE;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_est := p_dados ->> 'estado';
  IF NOT interno.chaves_ok(p_dados, ARRAY['estado','qr']) OR v_est IS NULL OR v_est <> ALL (ARRAY['aguardando_qr','conectado','desconectado','banido'])
     OR (p_dados ? 'qr' AND (pg_catalog.jsonb_typeof(p_dados -> 'qr') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'qr') NOT BETWEEN 10 AND 4000))
     OR (p_dados ? 'qr' AND v_est <> 'aguardando_qr') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  UPDATE balcao.wa_conexao SET estado = v_est, atualizado_em = v_agora,
         qr = CASE WHEN v_est = 'aguardando_qr' AND p_dados ? 'qr' THEN p_dados ->> 'qr' WHEN v_est = 'aguardando_qr' THEN qr END,
         qr_expira_em = CASE WHEN v_est = 'aguardando_qr' AND p_dados ? 'qr' THEN v_agora + interval '60 seconds' WHEN v_est = 'aguardando_qr' THEN qr_expira_em END
   WHERE id = 1;
  SELECT * INTO c FROM balcao.canal WHERE nome = 'whatsapp' FOR UPDATE;
  -- A VM existe: o canal deixa de "aguardar credencial" (o admin ainda precisa confirmar o chip e ligar).
  IF c.erro_codigo = 'AGUARDANDO_CREDENCIAL' AND NOT c.ligado THEN UPDATE balcao.canal SET erro_codigo = NULL WHERE nome = 'whatsapp'; END IF;
  IF c.ligado THEN
    IF v_est = 'conectado' THEN
      UPDATE balcao.canal SET estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, ultima_checagem = v_agora WHERE nome = 'whatsapp';
    ELSE
      UPDATE balcao.canal SET estado = 'degradado', ultima_checagem = v_agora,
             erro_codigo = CASE v_est WHEN 'banido' THEN 'WHATSAPP_BANIDO' WHEN 'aguardando_qr' THEN 'WHATSAPP_QR' ELSE 'WHATSAPP_DESCONECTADO' END
       WHERE nome = 'whatsapp';
    END IF;
  END IF;
  PERFORM interno.wa_limpar();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', v_est));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 7. EXECUTE por assinatura (igual à 0242) e retirada das permissões TEMPORÁRIAS
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_app;
REVOKE REFERENCES ON TABLE balcao.conta, balcao.anuncio FROM balcao_app;
REVOKE TRIGGER ON balcao.anuncio, balcao.conta FROM balcao_app;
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

REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
END $$;
