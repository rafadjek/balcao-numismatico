-- 0120: camada de banco dos anúncios (L3B1a). Anúncio, itens, fotos (modo simulado), versões, pausas, histórico de preço,
-- decisões do anúncio, histórico de transições, visibilidade pública única e as RPCs do schema api.
-- As 0100, 0110, 0111 e 0112 já foram aplicadas e NÃO são alteradas.
--
-- Quem executa: o papel de migração, pelo executor (que abre a transação). Sem controle de transação aqui.
-- Pode ser reaplicada sem mudar o catálogo nem os dados. Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}.
-- Relógio: tudo usa clock_timestamp(); os testes avançam o tempo reescrevendo as datas gravadas.
-- Donos: balcao_app (tabelas e funções de usuário) e balcao_leitura (só as 2 funções públicas de leitura).
-- Auditoria: a tabela `auditoria` (balcao_auditor) é do L4B. Aqui as transições ficam em balcao.anuncio_evento e a
--   negação por acesso alheio (A15) em balcao.evento_seguranca; o L4B liga as duas à auditoria imutável.
-- Fica para o L3B1b: busca (coluna tsvector, gatilho e GIN), rotas do BFF, links de mídia, limpeza (limpar_anuncio) e carga de 5 mil.
-- Fica para o L3B2: processamento real da foto, cota, A20 (a coluna phash e o índice já existem).
-- Fica para o L4B: aprovar/recusar/remover como RPC de moderação, denúncia e contestação (interno.anuncio_tem_historico
--   passa a olhar também essas tabelas), auditoria imutável.
-- Plano: seções 5, 6.1, 7 e 8. Spec: seções 6 e 7, A04, A12, A15 a A21, A30.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 11)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_leitura TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app, balcao_leitura;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Configuração: faixas das chaves novas (a função é a mesma da 0112 mais as chaves deste lote)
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
      -- 0120: anúncios e fotos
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
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES
  ('anuncio_criacoes_max', '10'), ('anuncio_criacoes_janela_h', '24'), ('anuncio_limite_ativos', '30'),
  ('anuncio_desfazer_dias', '7'), ('anuncio_moderador_unico_h', '24'), ('anuncio_itens_max', '50'),
  ('anuncio_fotos_max', '8'), ('anuncio_fotos_min', '2'),
  ('anuncio_pagina_padrao', '12'), ('anuncio_pagina_max', '24'), ('anuncio_pagina_dono_max', '50'),
  ('foto_limite_dia', '60'), ('foto_reserva_s', '60'), ('foto_proc_conta', '1'), ('foto_proc_total', '3')
ON CONFLICT (chave) DO NOTHING;

-- REFERENCES na conta só durante a criação das FKs (a 0110 o retirou do próprio dono); removido na seção 11.
GRANT REFERENCES ON TABLE balcao.conta TO balcao_app;

-- ---------------------------------------------------------------------------
-- 3. Tabelas. RLS ENABLE + FORCE; sem política para anon/authenticated.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.anuncio (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  numero bigint GENERATED ALWAYS AS IDENTITY (START WITH 1001) UNIQUE,   -- código #NUM-n, acima de qualquer código legado
  dono_id uuid NOT NULL REFERENCES balcao.conta (id),
  estado text NOT NULL DEFAULT 'rascunho' CHECK (estado IN ('rascunho','pendente','ativo','recusado','pausado','vendido','removido')),
  tipo text NOT NULL CHECK (tipo IN ('moeda','cedula','selo','medalha','outro')),
  categoria text NOT NULL CHECK (categoria IN ('peca_avulsa','lote_colecao','lote')),
  titulo text CHECK (pg_catalog.char_length(titulo) <= 120),
  descricao text CHECK (pg_catalog.char_length(descricao) <= 5000),
  preco_centavos bigint CHECK (preco_centavos IS NULL OR preco_centavos BETWEEN 100 AND 1000000000),
  quantidade integer NOT NULL DEFAULT 1 CHECK (quantidade BETWEEN 1 AND 10000),
  replica boolean NOT NULL DEFAULT false,
  procedencia text CHECK (pg_catalog.char_length(procedencia) <= 500),
  declaracoes_em timestamptz,
  origem text NOT NULL DEFAULT 'web' CHECK (origem IN ('web','ia','robo')),
  versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1),
  removido_por_tipo text CHECK (removido_por_tipo IN ('dono','moderador','exclusao')),
  edicao_sensivel_desde_aprovacao boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  atualizado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  enviado_em timestamptz,
  aprovado_em timestamptz,
  vendido_em timestamptz,
  removido_em timestamptz,
  confirmado_venda_em timestamptz,
  disponivel_confirmado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  conteudo_apagado_em timestamptz,
  CONSTRAINT anuncio_conteudo CHECK ((titulo IS NOT NULL AND descricao IS NOT NULL) OR (conteudo_apagado_em IS NOT NULL AND estado = 'removido')),
  CONSTRAINT anuncio_vendido_data CHECK ((estado = 'vendido') = (vendido_em IS NOT NULL)),
  CONSTRAINT anuncio_removido_data CHECK ((estado = 'removido') = (removido_em IS NOT NULL)),
  CONSTRAINT anuncio_confirmacao CHECK (confirmado_venda_em IS NULL OR estado = 'vendido')
);
CREATE INDEX IF NOT EXISTS anuncio_feed ON balcao.anuncio (aprovado_em DESC, id DESC) WHERE estado = 'ativo';
CREATE INDEX IF NOT EXISTS anuncio_dono ON balcao.anuncio (dono_id, estado, id);
CREATE INDEX IF NOT EXISTS anuncio_fila ON balcao.anuncio (enviado_em, id) WHERE estado = 'pendente';

CREATE TABLE IF NOT EXISTS balcao.item (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  anuncio_id uuid NOT NULL REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  ordem integer NOT NULL CHECK (ordem >= 1),
  pais text CHECK (pg_catalog.char_length(pais) BETWEEN 1 AND 60),
  periodo text CHECK (pg_catalog.char_length(periodo) BETWEEN 1 AND 60),
  denominacao text CHECK (pg_catalog.char_length(denominacao) BETWEEN 1 AND 80),
  ano integer CHECK (ano BETWEEN 1 AND 2100),
  material text CHECK (pg_catalog.char_length(material) BETWEEN 1 AND 60),
  conservacao text NOT NULL DEFAULT 'NAO_INFORMADA' CHECK (conservacao IN ('FDC','SOB','MBC','BC','R','NAO_INFORMADA')),
  peso_g numeric(7,2) CHECK (peso_g > 0),
  diametro_mm numeric(6,2) CHECK (diametro_mm > 0),
  espessura_mm numeric(6,2) CHECK (espessura_mm > 0),
  dados jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(dados) = 'object'),
  catalogos text CHECK (pg_catalog.char_length(catalogos) BETWEEN 1 AND 200),
  certificadora text CHECK (pg_catalog.char_length(certificadora) BETWEEN 1 AND 40),
  certificado text CHECK (pg_catalog.char_length(certificado) BETWEEN 1 AND 60),
  caixa text CHECK (pg_catalog.char_length(caixa) BETWEEN 1 AND 60),
  UNIQUE (anuncio_id, ordem)
);
CREATE INDEX IF NOT EXISTS item_filtro ON balcao.item (pais, periodo, material, conservacao);

CREATE TABLE IF NOT EXISTS balcao.foto (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  dono_id uuid NOT NULL REFERENCES balcao.conta (id),
  anuncio_id uuid REFERENCES balcao.anuncio (id) ON DELETE NO ACTION,   -- foto nunca usa CASCADE; a limpeza solta o vínculo antes
  papel text CHECK (papel IN ('anverso','reverso','detalhe')),
  ordem integer CHECK (ordem BETWEEN 0 AND 19),
  alt text CHECK (pg_catalog.char_length(alt) <= 180),
  estado text NOT NULL DEFAULT 'reservada' CHECK (estado IN ('reservada','privada','vinculada','substituida','apagar')),
  bytes integer CHECK (bytes > 0),
  largura integer CHECK (largura > 0),
  altura integer CHECK (altura > 0),
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  phash bit(256),                       -- dHash de 256 bits; a comparação (A20) é do L3B2
  reservado_ate timestamptz,
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT foto_reserva CHECK ((estado = 'reservada') = (reservado_ate IS NOT NULL AND sha256 IS NULL)),
  CONSTRAINT foto_medida CHECK (estado = 'reservada' OR (sha256 IS NOT NULL AND bytes IS NOT NULL AND largura IS NOT NULL AND altura IS NOT NULL)),
  CONSTRAINT foto_vinculo CHECK (estado <> 'vinculada' OR (anuncio_id IS NOT NULL AND papel IS NOT NULL AND ordem IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS foto_ordem ON balcao.foto (anuncio_id, ordem) WHERE estado = 'vinculada';
CREATE INDEX IF NOT EXISTS foto_dono_estado ON balcao.foto (dono_id, estado);
CREATE INDEX IF NOT EXISTS foto_sha ON balcao.foto (sha256);
CREATE INDEX IF NOT EXISTS foto_dono_sha ON balcao.foto (dono_id, sha256) WHERE estado IN ('privada','vinculada');
CREATE INDEX IF NOT EXISTS foto_phash ON balcao.foto (phash) WHERE phash IS NOT NULL;
CREATE INDEX IF NOT EXISTS foto_reserva ON balcao.foto (estado, reservado_ate);
CREATE INDEX IF NOT EXISTS foto_anuncio ON balcao.foto (anuncio_id);

CREATE TABLE IF NOT EXISTS balcao.anuncio_versao (
  anuncio_id uuid NOT NULL REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  versao integer NOT NULL CHECK (versao >= 1),
  instantaneo jsonb NOT NULL,           -- sem contato
  autor_tipo text NOT NULL CHECK (autor_tipo IN ('dono','moderador','admin','sistema')),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (anuncio_id, versao)
);

CREATE TABLE IF NOT EXISTS balcao.preco_historico (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  anuncio_id uuid NOT NULL REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  anterior bigint,
  novo bigint,
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS preco_historico_anuncio ON balcao.preco_historico (anuncio_id, em);

CREATE TABLE IF NOT EXISTS balcao.pausa (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  anuncio_id uuid NOT NULL REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  origem text NOT NULL CHECK (origem IN ('dono','denuncia','moderador','suspensao','exclusao','inatividade')),
  motivo text CHECK (pg_catalog.char_length(motivo) <= 200),
  caso_id uuid,                         -- sem FK (caso de moderação do L4B)
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  encerrada_em timestamptz,
  encerrada_por uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS pausa_aberta ON balcao.pausa (anuncio_id, origem) WHERE encerrada_em IS NULL;

-- Decisões sobre o anúncio. O L4B acrescenta os outros alvos (CHECK) e as tabelas de denúncia e contestação.
CREATE TABLE IF NOT EXISTS balcao.decisao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  alvo_tipo text NOT NULL DEFAULT 'anuncio' CHECK (alvo_tipo = 'anuncio'),
  alvo_id uuid NOT NULL,                -- sem FK: apagar o anúncio não apaga o histórico
  afetado_id uuid NOT NULL,
  moderador_id uuid NOT NULL,
  acao text NOT NULL CHECK (acao IN ('aprovar','recusar','remover','restaurar','pausar','reativar')),
  motivo text CHECK (pg_catalog.char_length(motivo) <= 200),
  nota text CHECK (pg_catalog.char_length(nota) <= 500),
  alvo_versao integer NOT NULL,
  revisao_unica boolean NOT NULL DEFAULT false,
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS decisao_alvo ON balcao.decisao (alvo_id);
CREATE INDEX IF NOT EXISTS decisao_moderador ON balcao.decisao (moderador_id);

-- Histórico de transições (e das criações, que alimentam o limite de 10 em 24 h mesmo se o rascunho for apagado).
CREATE TABLE IF NOT EXISTS balcao.anuncio_evento (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  anuncio_id uuid NOT NULL,             -- sem FK
  de text,
  para text NOT NULL,
  ator_tipo text NOT NULL CHECK (ator_tipo IN ('dono','moderador','admin','sistema')),
  ator_id uuid,
  versao integer,
  motivo text CHECK (pg_catalog.char_length(motivo) <= 200),
  req_id text CHECK (pg_catalog.char_length(req_id) <= 64),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS anuncio_evento_anuncio ON balcao.anuncio_evento (anuncio_id, em);
CREATE INDEX IF NOT EXISTS anuncio_evento_criacao ON balcao.anuncio_evento (ator_id, em) WHERE de IS NULL;

-- Registro mínimo de acessos negados (A15). Sem IP, e-mail, telefone nem texto livre. O L4B pode ampliar.
CREATE TABLE IF NOT EXISTS balcao.evento_seguranca (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ator_id uuid,
  ip_hmac text CHECK (ip_hmac ~ '^[0-9a-f]{64}$'),
  acao text NOT NULL CHECK (pg_catalog.char_length(acao) BETWEEN 1 AND 60),
  alvo_id uuid,
  resultado text NOT NULL CHECK (resultado IN ('negado','limitado')),
  req_id text CHECK (pg_catalog.char_length(req_id) <= 64),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS evento_seguranca_em ON balcao.evento_seguranca (em);
CREATE INDEX IF NOT EXISTS evento_seguranca_ator ON balcao.evento_seguranca (ator_id, em);

-- gatilho: atualizado_em
CREATE OR REPLACE FUNCTION interno.tg_anuncio_atualizado()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  NEW.atualizado_em := pg_catalog.clock_timestamp();
  RETURN NEW;
END $f$;
GRANT TRIGGER ON balcao.anuncio TO balcao_app;   -- só para recriar o gatilho ao reaplicar; retirado logo depois
DROP TRIGGER IF EXISTS anuncio_atualizado ON balcao.anuncio;
CREATE TRIGGER anuncio_atualizado BEFORE UPDATE ON balcao.anuncio FOR EACH ROW EXECUTE FUNCTION interno.tg_anuncio_atualizado();
REVOKE TRIGGER ON balcao.anuncio FROM balcao_app;

-- RLS, políticas e permissões mínimas
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['anuncio','item','foto','anuncio_versao','preco_historico','pausa','decisao','anuncio_evento','evento_seguranca'] LOOP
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
REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.anuncio TO balcao_app;   -- DELETE só no descarte sem histórico e na limpeza
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.item TO balcao_app;
GRANT SELECT, INSERT, UPDATE ON balcao.foto TO balcao_app;              -- a linha só sai depois do Storage (L3B2)
GRANT SELECT, INSERT ON balcao.decisao, balcao.anuncio_evento, balcao.evento_seguranca TO balcao_app;
GRANT SELECT, INSERT, DELETE ON balcao.anuncio_versao, balcao.preco_historico TO balcao_app;   -- DELETE: cascata do descarte e da limpeza
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.pausa TO balcao_app;   -- DELETE: cascata do descarte e da limpeza

-- Visibilidade pública: só colunas públicas e só as linhas que interno.anuncio_publico aceita.
GRANT SELECT (id, numero, dono_id, estado, tipo, categoria, titulo, descricao, preco_centavos, quantidade, replica, procedencia, aprovado_em, vendido_em)
  ON balcao.anuncio TO balcao_leitura;
GRANT SELECT (id, anuncio_id, ordem, pais, periodo, denominacao, ano, material, conservacao, peso_g, diametro_mm, espessura_mm, dados, catalogos, certificadora, certificado, caixa)
  ON balcao.item TO balcao_leitura;
GRANT SELECT (id, anuncio_id, papel, ordem, alt, estado, largura, altura) ON balcao.foto TO balcao_leitura;

-- ---------------------------------------------------------------------------
-- 4. Funções puras: envelope de recusa, regra de transição (espelho de packages/shared/src/dominio/estados.ts)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.tr_recusa(p_codigo text, p_msg text, p_http integer DEFAULT 409)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.jsonb_build_object('ok', false, 'codigo', p_codigo, 'http', p_http, 'mensagem', p_msg) $f$;

CREATE OR REPLACE FUNCTION interno.tr_b(p_ctx jsonb, p_k text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT COALESCE((p_ctx -> p_k) = 'true'::jsonb, false) $f$;

CREATE OR REPLACE FUNCTION interno.tr_exige_papel(p_papeis text[], p_papel text, p_id text, p_dono text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE
    WHEN p_papel IS NULL OR NOT (p_papel = ANY (p_papeis)) THEN interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Papel não pode fazer esta transição.', 403)
    WHEN p_papel = 'dono' AND (COALESCE(p_id, '') = '' OR COALESCE(p_dono, '') = '' OR p_id <> p_dono) THEN interno.tr_recusa('NAO_E_DONO', 'Só o dono do anúncio pode fazer isso.', 403)
    WHEN p_papel IN ('moderador', 'admin') AND (COALESCE(p_id, '') = '' OR (COALESCE(p_dono, '') <> '' AND p_id = p_dono)) THEN interno.tr_recusa('CASO_PROPRIO', 'Ninguém decide sobre anúncio próprio.', 403)
    ELSE NULL
  END
$f$;

CREATE OR REPLACE FUNCTION interno.tr_conta_ok(p_ctx jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT CASE WHEN interno.tr_b(p_ctx, 'contaDonoAtiva') THEN NULL ELSE interno.tr_recusa('CONTA_INATIVA', 'Conta do dono não está ativa.') END $f$;

CREATE OR REPLACE FUNCTION interno.tr_exige_motivo(p_ctx jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_ctx -> 'motivo') = 'string' AND pg_catalog.btrim(p_ctx ->> 'motivo', E' \t\r\n\f\v') <> ''
              THEN NULL ELSE interno.tr_recusa('MOTIVO_OBRIGATORIO', 'Motivo obrigatório.') END
$f$;

-- Aprovação ou reativação por moderador com pausas abertas.
CREATE OR REPLACE FUNCTION interno.tr_pausas_aprovacao(p_pausas text[], p_ctx jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE
    WHEN 'suspensao' = ANY (p_pausas) OR 'exclusao' = ANY (p_pausas) THEN interno.tr_recusa('PAUSA_BLOQUEIA_APROVACAO', 'Suspensão ou exclusão ainda abertas.')
    WHEN ('denuncia' = ANY (p_pausas) OR 'moderador' = ANY (p_pausas)) AND NOT interno.tr_b(p_ctx, 'confirmacaoExplicita')
      THEN interno.tr_recusa('CONFIRMACAO_EXPLICITA_OBRIGATORIA', 'Confirme o encerramento da pausa.')
    ELSE NULL
  END
$f$;

-- Moderador diferente do que decidiu antes (com a exceção do moderador único). Devolve a recusa, ou {"ok":true,"revisao":bool}.
CREATE OR REPLACE FUNCTION interno.tr_moderador_diferente(p_ator_id text, p_ctx jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS
$f$
DECLARE v_horas numeric; v_lim numeric := (p_ctx ->> 'horasModeradorUnico')::numeric;
BEGIN
  IF COALESCE(p_ator_id, '') = '' OR COALESCE(p_ctx ->> 'decisorAnteriorId', '') = '' OR p_ator_id <> (p_ctx ->> 'decisorAnteriorId') THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'revisao', false);
  END IF;
  IF (p_ctx -> 'existeOutroModeradorApto') IS DISTINCT FROM 'false'::jsonb THEN
    RETURN interno.tr_recusa('MODERADOR_DIFERENTE_OBRIGATORIO', 'Outro moderador deve decidir.', 403);
  END IF;
  IF (p_ctx ->> 'decididoEm') IS NULL THEN RETURN interno.tr_recusa('ESPERA_24H', 'Aguarde o prazo do moderador único.'); END IF;
  v_horas := (COALESCE((p_ctx ->> 'agora')::numeric, 0) - (p_ctx ->> 'decididoEm')::numeric) / 3600000.0;
  IF NOT (v_horas >= v_lim) THEN RETURN interno.tr_recusa('ESPERA_24H', 'Aguarde o prazo do moderador único.'); END IF;
  IF NOT interno.tr_b(p_ctx, 'justificativaNova') THEN RETURN interno.tr_recusa('JUSTIFICATIVA_OBRIGATORIA', 'Nova justificativa obrigatória.'); END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'revisao', true);
END $f$;

-- A regra pura. Mesmas decisões e mesmos códigos de estados.ts (validarTransicao). O contexto tem as mesmas chaves do
-- ContextoTransicao do TypeScript (datas em milissegundos) mais diasDesfazer, horasModeradorUnico e limiteAnuncios,
-- que vêm da configuração (nenhum valor de limite fica fixo aqui).
CREATE OR REPLACE FUNCTION interno.decidir_transicao(p_de text, p_para text, p_papel text, p_ator_id text, p_ctx jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS
$f$
DECLARE
  v_par text := COALESCE(p_de, '') || '>' || COALESCE(p_para, '');
  v_ctx jsonb := COALESCE(p_ctx, '{}'::jsonb);
  v_pausas text[] := COALESCE(ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_ctx -> 'pausasAbertas')), '{}'::text[]);
  v_dono text := v_ctx ->> 'donoId';
  v_origem text := v_ctx ->> 'origemPausa';
  v_mod boolean := p_papel IN ('moderador', 'admin');
  v_destino text := p_para;
  v_apagar boolean := false; v_rev boolean := false; v_isenta boolean := false;
  v_f jsonb; v_m jsonb;
  v_agora numeric := (v_ctx ->> 'agora')::numeric; v_vend numeric := (v_ctx ->> 'vendidoEm')::numeric;
  v_dias numeric := (v_ctx ->> 'diasDesfazer')::numeric; v_lim numeric := (v_ctx ->> 'limiteAnuncios')::numeric;
  v_aumenta boolean;
  c_bloq text[] := ARRAY['denuncia','moderador','suspensao','exclusao'];
BEGIN
  IF v_par <> ALL (ARRAY['rascunho>pendente','rascunho>removido','pendente>ativo','pendente>recusado','pendente>rascunho','pendente>removido',
                         'ativo>pausado','ativo>pendente','ativo>vendido','ativo>removido','recusado>rascunho','recusado>ativo','recusado>removido',
                         'pausado>ativo','pausado>pendente','pausado>vendido','pausado>removido','vendido>ativo','vendido>pausado','vendido>removido','removido>ativo']) THEN
    RETURN interno.tr_recusa('TRANSICAO_INVALIDA', 'Transição ' || v_par || ' não existe.');
  END IF;
  IF v_dias IS NULL OR v_lim IS NULL OR (v_ctx ->> 'horasModeradorUnico') IS NULL THEN
    RAISE EXCEPTION 'contexto sem diasDesfazer, horasModeradorUnico ou limiteAnuncios' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_par = 'rascunho>pendente' THEN
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL AND NOT interno.tr_b(v_ctx, 'validacaoCompleta') THEN v_f := interno.tr_recusa('VALIDACAO_INCOMPLETA', 'Faltam campos, fotos ou declarações.'); END IF;
  ELSIF v_par = 'rascunho>removido' THEN
    IF p_papel = 'sistema' THEN
      IF v_ctx ->> 'origemRemocao' IS DISTINCT FROM 'exclusao' THEN v_f := interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Sistema só remove por exclusão.', 403); END IF;
    ELSE
      v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    END IF;
    v_apagar := NOT interno.tr_b(v_ctx, 'temHistorico');
  ELSIF v_par = 'pendente>ativo' THEN
    v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL AND NOT interno.tr_b(v_ctx, 'checklistOk') THEN v_f := interno.tr_recusa('CHECKLIST_PENDENTE', 'Checklist incompleto.'); END IF;
    IF v_f IS NULL THEN v_f := interno.tr_pausas_aprovacao(v_pausas, v_ctx); END IF;
  ELSIF v_par = 'pendente>recusado' THEN
    v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_exige_motivo(v_ctx); END IF;
  ELSIF v_par IN ('pendente>rascunho', 'recusado>rascunho') THEN
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
  ELSIF v_par IN ('pendente>removido', 'ativo>removido', 'recusado>removido', 'pausado>removido', 'vendido>removido') THEN
    IF p_papel = 'sistema' THEN
      IF v_ctx ->> 'origemRemocao' IS DISTINCT FROM 'exclusao' THEN v_f := interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Sistema só remove por exclusão da conta.', 403); END IF;
    ELSE
      v_f := interno.tr_exige_papel(ARRAY['dono','moderador','admin'], p_papel, p_ator_id, v_dono);
      IF v_f IS NULL AND v_mod THEN v_f := interno.tr_exige_motivo(v_ctx); END IF;
    END IF;
  ELSIF v_par = 'ativo>pausado' THEN
    v_f := interno.tr_exige_motivo(v_ctx);
    IF v_f IS NULL THEN
      IF p_papel = 'dono' THEN
        v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
        IF v_f IS NULL AND v_origem IS DISTINCT FROM 'dono' THEN v_f := interno.tr_recusa('ORIGEM_PAUSA_INVALIDA', 'Dono pausa só com origem dono.'); END IF;
      ELSIF v_mod THEN
        v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
        IF v_f IS NULL AND v_origem IS DISTINCT FROM 'moderador' THEN v_f := interno.tr_recusa('ORIGEM_PAUSA_INVALIDA', 'Moderador pausa com origem moderador.'); END IF;
      ELSIF NOT COALESCE(v_origem IN ('denuncia','inatividade','suspensao','exclusao'), false) THEN
        v_f := interno.tr_recusa('ORIGEM_PAUSA_INVALIDA', 'Origem de pausa do sistema inválida.');
      END IF;
    END IF;
  ELSIF v_par IN ('ativo>pendente', 'pausado>pendente') THEN
    IF p_papel IN ('sistema', 'dono') THEN
      IF p_papel = 'dono' THEN v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono); END IF;
      IF v_f IS NULL AND NOT interno.tr_b(v_ctx, 'edicaoSensivel') THEN v_f := interno.tr_recusa('EDICAO_NAO_SENSIVEL', 'Só edição sensível volta a pendente.'); END IF;
    ELSE
      v_f := interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Só o dono ou o sistema.', 403);
    END IF;
    IF v_f IS NULL AND p_papel = 'dono' THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
  ELSIF v_par IN ('ativo>vendido', 'pausado>vendido') THEN
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL AND v_pausas && c_bloq THEN v_f := interno.tr_recusa('PAUSA_BLOQUEIA_VENDA', 'Pausa de denúncia, moderador, suspensão ou exclusão.'); END IF;
  ELSIF v_par IN ('recusado>ativo', 'removido>ativo') THEN
    v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL THEN
      IF p_de = 'removido' AND v_ctx ->> 'removidoPor' IS DISTINCT FROM 'moderador' THEN
        v_f := interno.tr_recusa('REMOCAO_NAO_CONTESTAVEL', 'Só remoção por moderação pode ser restaurada.');
      ELSIF NOT interno.tr_b(v_ctx, 'contestacaoProcedente') THEN
        v_f := interno.tr_recusa('CONTESTACAO_NAO_PROCEDENTE', 'Exige contestação procedente.');
      ELSE
        v_m := interno.tr_moderador_diferente(p_ator_id, v_ctx);
        IF (v_m ->> 'ok')::boolean THEN
          v_rev := (v_m ->> 'revisao')::boolean;
          v_f := interno.tr_pausas_aprovacao(v_pausas, v_ctx);
        ELSE
          v_f := v_m;
        END IF;
        v_isenta := true;
      END IF;
    END IF;
  ELSIF v_par = 'pausado>ativo' THEN
    IF p_papel = 'dono' THEN
      v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
      IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
      IF v_f IS NULL AND EXISTS (SELECT 1 FROM pg_catalog.unnest(v_pausas) x WHERE x <> ALL (ARRAY['dono','inatividade'])) THEN
        v_f := interno.tr_recusa('PAUSA_SO_MODERADOR', 'Só o moderador encerra essa pausa.');
      END IF;
      IF v_f IS NULL AND interno.tr_b(v_ctx, 'edicaoSensivelDesdeAprovacao') THEN
        v_f := interno.tr_recusa('EDICAO_SENSIVEL_PENDENTE', 'Edição sensível exige nova aprovação.');
      END IF;
    ELSE
      v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
      IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
      IF v_f IS NULL AND 'exclusao' = ANY (v_pausas) THEN v_f := interno.tr_recusa('PAUSA_EXCLUSAO_BLOQUEIA', 'Só o cancelamento da exclusão encerra essa pausa.'); END IF;
      IF v_f IS NULL AND ('denuncia' = ANY (v_pausas) OR 'moderador' = ANY (v_pausas)) AND NOT interno.tr_b(v_ctx, 'confirmacaoExplicita') THEN
        v_f := interno.tr_recusa('CONFIRMACAO_EXPLICITA_OBRIGATORIA', 'Confirme o encerramento da pausa.');
      END IF;
    END IF;
  ELSE  -- vendido>ativo, vendido>pausado
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL THEN
      IF v_agora IS NULL OR v_vend IS NULL OR v_agora - v_vend > v_dias * 86400000 THEN
        v_f := interno.tr_recusa('PRAZO_DESFAZER_EXPIRADO', 'O prazo para desfazer a venda terminou.');
      ELSIF (v_ctx -> 'compradorConfirmou') IS DISTINCT FROM 'false'::jsonb THEN
        v_f := interno.tr_recusa('COMPRADOR_JA_CONFIRMOU', 'O comprador já confirmou a compra.');
      ELSE
        v_destino := CASE WHEN COALESCE(pg_catalog.cardinality(v_pausas), 0) > 0 THEN 'pausado' ELSE 'ativo' END;
        IF v_destino <> p_para THEN v_f := interno.tr_recusa('DESTINO_DIFERENTE_DO_ANTERIOR', 'Desfazer leva a ' || v_destino || '.'); END IF;
      END IF;
    END IF;
  END IF;
  IF v_f IS NOT NULL THEN RETURN v_f; END IF;

  v_aumenta := p_de NOT IN ('ativo', 'pendente') AND v_destino IN ('ativo', 'pendente');
  IF v_aumenta AND NOT v_isenta THEN
    IF COALESCE((v_ctx ->> 'ativosMaisPendentes')::numeric, 0) >= v_lim THEN
      RETURN interno.tr_recusa('LIMITE_ANUNCIOS', 'Limite de anúncios ativos e pendentes.');
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'de', p_de, 'para', v_destino, 'apagarLinha', v_apagar, 'revisaoUnica', v_rev, 'aumentaContagem', v_aumenta);
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Auxiliares: preço, itens (R1 por tipo), validação de envio, visibilidade, JSON do anúncio
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.preco_fmt(p_centavos bigint)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE WHEN p_centavos IS NULL THEN 'A combinar'
              ELSE 'R$ ' || pg_catalog.regexp_replace((p_centavos / 100)::text, '(\d)(?=(\d{3})+$)', '\1.', 'g') || ',' || pg_catalog.lpad((p_centavos % 100)::text, 2, '0') END
$f$;

CREATE OR REPLACE FUNCTION interno.txt_ok(p_v jsonb, p_max integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.jsonb_typeof(p_v) = 'string' AND pg_catalog.char_length(pg_catalog.btrim(p_v #>> '{}')) BETWEEN 1 AND p_max AND pg_catalog.char_length(p_v #>> '{}') <= p_max $f$;

CREATE OR REPLACE FUNCTION interno.num_ok(p_v jsonb, p_min numeric, p_max numeric, p_inteiro boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_typeof(p_v) = 'number' AND (p_v #>> '{}')::numeric BETWEEN p_min AND p_max
         AND (NOT p_inteiro OR (p_v #>> '{}')::numeric = pg_catalog.trunc((p_v #>> '{}')::numeric))
$f$;

CREATE OR REPLACE FUNCTION interno.lista_txt_ok(p_v jsonb, p_max_itens integer, p_max integer, p_permitidos text[])
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_typeof(p_v) = 'array' AND pg_catalog.jsonb_array_length(p_v) <= p_max_itens
         AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_v) e
                          WHERE NOT interno.txt_ok(e, p_max) OR (p_permitidos IS NOT NULL AND (e #>> '{}') <> ALL (p_permitidos)))
$f$;

-- Um campo do item. Chave desconhecida para o tipo = falso (R1: campos por tipo; valor "informado pelo vendedor").
CREATE OR REPLACE FUNCTION interno.item_campo_ok(p_tipo text, p_k text, p_v jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE p_k
    WHEN 'pais' THEN interno.txt_ok(p_v, 60) WHEN 'material' THEN interno.txt_ok(p_v, 60) WHEN 'certificado' THEN interno.txt_ok(p_v, 60)
    WHEN 'caixa' THEN interno.txt_ok(p_v, 60) WHEN 'certificadora' THEN interno.txt_ok(p_v, 40) WHEN 'catalogos' THEN interno.txt_ok(p_v, 200)
    WHEN 'denominacao' THEN interno.txt_ok(p_v, 80)
    WHEN 'periodo' THEN CASE WHEN p_tipo = 'moeda' THEN pg_catalog.jsonb_typeof(p_v) = 'string' AND (p_v #>> '{}') = ANY (ARRAY['Brasil Colônia','Império','República','Plano Real','Mundial'])
                             ELSE interno.txt_ok(p_v, 60) END
    WHEN 'ano' THEN interno.num_ok(p_v, 1, 2100, true)
    WHEN 'peso_g' THEN interno.num_ok(p_v, 0.01, 99999.99, false)
    WHEN 'diametro_mm' THEN interno.num_ok(p_v, 0.01, 9999.99, false)
    WHEN 'espessura_mm' THEN interno.num_ok(p_v, 0.01, 9999.99, false)
    WHEN 'conservacao' THEN pg_catalog.jsonb_typeof(p_v) = 'string' AND (p_v #>> '{}') = ANY (ARRAY['FDC','SOB','MBC','BC','R','NAO_INFORMADA'])
    WHEN 'borda' THEN p_tipo = 'moeda' AND interno.txt_ok(p_v, 60)
    WHEN 'tiragem' THEN p_tipo = 'moeda' AND interno.num_ok(p_v, 1, 2000000000, true)
    WHEN 'anomalias' THEN p_tipo = 'moeda' AND interno.lista_txt_ok(p_v, 8, 40, ARRAY['reverso_invertido','bone','cunho_quebrado','data_vazada','batida_dupla','meia_lua','nucleo_deslocado','mula'])
    WHEN 'estampa' THEN p_tipo = 'cedula' AND interno.txt_ok(p_v, 60)
    WHEN 'serie' THEN p_tipo = 'cedula' AND interno.txt_ok(p_v, 30)
    WHEN 'numero_serie' THEN p_tipo = 'cedula' AND interno.txt_ok(p_v, 40)
    WHEN 'assinaturas' THEN p_tipo = 'cedula' AND interno.txt_ok(p_v, 120)
    WHEN 'substrato' THEN p_tipo = 'cedula' AND pg_catalog.jsonb_typeof(p_v) = 'string' AND (p_v #>> '{}') = ANY (ARRAY['papel','polimero'])
    WHEN 'catalogo_codigo' THEN p_tipo = 'selo' AND interno.txt_ok(p_v, 60)
    WHEN 'goma' THEN p_tipo = 'selo' AND pg_catalog.jsonb_typeof(p_v) = 'string' AND (p_v #>> '{}') = ANY (ARRAY['MNH','MH','MNG','usado'])
    WHEN 'centragem' THEN p_tipo = 'selo' AND interno.txt_ok(p_v, 60)
    WHEN 'denteacao' THEN p_tipo = 'selo' AND interno.txt_ok(p_v, 60)
    WHEN 'defeitos' THEN p_tipo = 'selo' AND interno.lista_txt_ok(p_v, 12, 60, NULL)
    ELSE false
  END
$f$;

-- Normaliza e valida os itens: devolve um array canônico [{ordem, <colunas>, dados:{extras}}] ou NULL se algo for inválido.
CREATE OR REPLACE FUNCTION interno.itens_normalizar(p_tipo text, p_itens jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS
$f$
DECLARE
  v_out jsonb := '[]'::jsonb; v_reg jsonb; v_ord bigint; k text; v jsonb; v_col jsonb; v_dados jsonb;
  c_cols text[] := ARRAY['pais','periodo','denominacao','ano','material','conservacao','peso_g','diametro_mm','espessura_mm','catalogos','certificadora','certificado','caixa'];
BEGIN
  IF pg_catalog.jsonb_typeof(p_itens) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(p_itens) < 1
     OR pg_catalog.jsonb_array_length(p_itens) > interno.cfg('anuncio_itens_max') THEN RETURN NULL; END IF;
  FOR v_reg, v_ord IN SELECT e.value, e.ordinality FROM pg_catalog.jsonb_array_elements(p_itens) WITH ORDINALITY e LOOP
    IF pg_catalog.jsonb_typeof(v_reg) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
    v_col := '{}'::jsonb; v_dados := '{}'::jsonb;
    FOR k, v IN SELECT key, value FROM pg_catalog.jsonb_each(v_reg) LOOP
      IF NOT interno.item_campo_ok(p_tipo, k, v) THEN RETURN NULL; END IF;
      IF k = ANY (c_cols) THEN v_col := v_col || pg_catalog.jsonb_build_object(k, v); ELSE v_dados := v_dados || pg_catalog.jsonb_build_object(k, v); END IF;
    END LOOP;
    v_out := v_out || pg_catalog.jsonb_build_array(v_col || pg_catalog.jsonb_build_object('ordem', v_ord, 'dados', v_dados));
  END LOOP;
  RETURN v_out;
END $f$;

-- Itens atuais do anúncio, na mesma forma canônica.
CREATE OR REPLACE FUNCTION interno.itens_atuais(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'ordem', i.ordem, 'pais', i.pais, 'periodo', i.periodo, 'denominacao', i.denominacao, 'ano', i.ano, 'material', i.material,
      'conservacao', CASE WHEN i.conservacao = 'NAO_INFORMADA' THEN NULL ELSE i.conservacao END,
      'peso_g', i.peso_g, 'diametro_mm', i.diametro_mm, 'espessura_mm', i.espessura_mm, 'catalogos', i.catalogos,
      'certificadora', i.certificadora, 'certificado', i.certificado, 'caixa', i.caixa)) || pg_catalog.jsonb_build_object('dados', i.dados) ORDER BY i.ordem), '[]'::jsonb)
    FROM balcao.item i WHERE i.anuncio_id = p_id
$f$;

CREATE OR REPLACE FUNCTION interno.itens_gravar(p_id uuid, p_norm jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  DELETE FROM balcao.item WHERE anuncio_id = p_id;
  INSERT INTO balcao.item (anuncio_id, ordem, pais, periodo, denominacao, ano, material, conservacao, peso_g, diametro_mm, espessura_mm, dados, catalogos, certificadora, certificado, caixa)
  SELECT p_id, (e ->> 'ordem')::integer, e ->> 'pais', e ->> 'periodo', e ->> 'denominacao', (e ->> 'ano')::integer, e ->> 'material',
         COALESCE(e ->> 'conservacao', 'NAO_INFORMADA'), (e ->> 'peso_g')::numeric, (e ->> 'diametro_mm')::numeric, (e ->> 'espessura_mm')::numeric,
         COALESCE(e -> 'dados', '{}'::jsonb), e ->> 'catalogos', e ->> 'certificadora', e ->> 'certificado', e ->> 'caixa'
    FROM pg_catalog.jsonb_array_elements(p_norm) e;
END $f$;

-- campos_dominio do contrato: os campos do primeiro item (colunas e extras juntos).
CREATE OR REPLACE FUNCTION interno.campos_dominio(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT COALESCE((SELECT (a.i - 'ordem' - 'dados') || (a.i -> 'dados')
                     FROM (SELECT x AS i FROM pg_catalog.jsonb_array_elements(interno.itens_atuais(p_id)) x LIMIT 1) a), '{}'::jsonb)
$f$;

-- Validação completa do envio (spec A12): textos, itens, fotos mínimas, declarações.
CREATE OR REPLACE FUNCTION interno.anuncio_valido(p_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = '' AS
$f$
DECLARE a balcao.anuncio%ROWTYPE; v_fotos integer; v_min integer;
BEGIN
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF a.titulo IS NULL OR pg_catalog.char_length(pg_catalog.btrim(a.titulo)) < 3 THEN RETURN false; END IF;
  IF a.descricao IS NULL OR pg_catalog.char_length(pg_catalog.btrim(a.descricao)) < 10 THEN RETURN false; END IF;
  IF a.declaracoes_em IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.item WHERE anuncio_id = p_id) THEN RETURN false; END IF;
  IF a.tipo IN ('moeda','cedula','selo') AND EXISTS (SELECT 1 FROM balcao.item WHERE anuncio_id = p_id AND (pais IS NULL OR denominacao IS NULL)) THEN RETURN false; END IF;
  SELECT pg_catalog.count(*) INTO v_fotos FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada';
  v_min := CASE WHEN a.tipo IN ('moeda','cedula','selo') THEN interno.cfg('anuncio_fotos_min') ELSE 1 END;
  IF v_fotos < v_min THEN RETURN false; END IF;
  IF a.tipo IN ('moeda','cedula','selo') AND NOT (
       EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'anverso')
       AND EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'reverso')) THEN RETURN false; END IF;
  RETURN true;
END $f$;

-- Histórico que impede apagar o rascunho de verdade. O L4B inclui denúncia e contestação.
CREATE OR REPLACE FUNCTION interno.anuncio_tem_historico(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT EXISTS (SELECT 1 FROM balcao.decisao d WHERE d.alvo_tipo = 'anuncio' AND d.alvo_id = p_id) $f$;

-- Visibilidade única (plano 7): conta que pode aparecer e anúncio ativo sem pausa aberta, ou vendido sem pausa bloqueadora.
CREATE OR REPLACE FUNCTION interno.anuncio_publico(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT EXISTS (
    SELECT 1 FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id
     WHERE a.id = p_id AND c.estado = 'ativa'
       AND ((a.estado = 'ativo' AND NOT EXISTS (SELECT 1 FROM balcao.pausa p WHERE p.anuncio_id = a.id AND p.encerrada_em IS NULL))
         OR (a.estado = 'vendido' AND NOT EXISTS (SELECT 1 FROM balcao.pausa p WHERE p.anuncio_id = a.id AND p.encerrada_em IS NULL
                                                    AND p.origem IN ('denuncia','moderador','suspensao','exclusao')))))
$f$;

CREATE OR REPLACE FUNCTION interno.conta_publica(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$ SELECT pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf) FROM balcao.conta c WHERE c.id = p_id AND c.estado = 'ativa' $f$;

-- Instantâneo sem contato (anuncio_versao).
CREATE OR REPLACE FUNCTION interno.versao_gravar(p_id uuid, p_autor text)
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$
  INSERT INTO balcao.anuncio_versao (anuncio_id, versao, instantaneo, autor_tipo)
  SELECT a.id, a.versao, pg_catalog.jsonb_build_object('estado', a.estado, 'tipo', a.tipo, 'categoria', a.categoria, 'titulo', a.titulo, 'descricao', a.descricao,
           'preco_centavos', a.preco_centavos, 'quantidade', a.quantidade, 'replica', a.replica, 'procedencia', a.procedencia,
           'itens', interno.itens_atuais(a.id),
           'fotos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', f.id, 'papel', f.papel, 'ordem', f.ordem, 'alt', f.alt) ORDER BY f.ordem)
                                FROM balcao.foto f WHERE f.anuncio_id = a.id AND f.estado = 'vinculada'), '[]'::jsonb)), p_autor
    FROM balcao.anuncio a WHERE a.id = p_id
  ON CONFLICT (anuncio_id, versao) DO NOTHING
$f$;

CREATE OR REPLACE FUNCTION interno.anuncio_dono_json(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'id', a.id, 'codigo', '#NUM-' || a.numero, 'estado', a.estado, 'tipo', a.tipo, 'categoria', a.categoria,
    'titulo', COALESCE(a.titulo, ''), 'descricao', COALESCE(a.descricao, ''), 'procedencia', a.procedencia,
    'preco_centavos', a.preco_centavos, 'preco_formatado', interno.preco_fmt(a.preco_centavos),
    'quantidade', a.quantidade, 'replica', a.replica, 'campos_dominio', interno.campos_dominio(a.id),
    'fotos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', f.id, 'papel', f.papel, 'ordem', f.ordem, 'alt', COALESCE(f.alt, ''),
                                                           'largura', f.largura, 'altura', f.altura) ORDER BY f.ordem)
                         FROM balcao.foto f WHERE f.anuncio_id = a.id AND f.estado = 'vinculada'), '[]'::jsonb),
    'pausas_abertas', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('origem', p.origem, 'desde', interno.iso(p.em)) ORDER BY p.em)
                                  FROM balcao.pausa p WHERE p.anuncio_id = a.id AND p.encerrada_em IS NULL), '[]'::jsonb),
    'decisao_recente', (SELECT pg_catalog.jsonb_build_object('tipo', CASE d.acao WHEN 'recusar' THEN 'recusa' ELSE 'remocao' END,
                                                             'motivo', COALESCE(d.motivo, ''), 'em', interno.iso(d.em))
                          FROM balcao.decisao d WHERE d.alvo_id = a.id AND d.acao IN ('recusar','remover') AND a.estado IN ('recusado','removido')
                         ORDER BY d.em DESC LIMIT 1),
    'versao', a.versao, 'criado_em', interno.iso(a.criado_em), 'atualizado_em', interno.iso(a.atualizado_em))
    FROM balcao.anuncio a WHERE a.id = p_id
$f$;

CREATE OR REPLACE FUNCTION interno.registrar_negado(p_ator uuid, p_acao text, p_alvo uuid, p_ctx jsonb)
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$ INSERT INTO balcao.evento_seguranca (ator_id, ip_hmac, acao, alvo_id, resultado, req_id)
    VALUES (p_ator, p_ctx ->> 'ip_hmac', p_acao, p_alvo, 'negado', p_ctx ->> 'req_id') $f$;

-- ---------------------------------------------------------------------------
-- 6. interno.transicionar: o ÚNICO lugar que muda anuncio.estado
-- ---------------------------------------------------------------------------
-- Ordem das travas: contas (por UUID) e depois o anúncio. Confere versão, papel, dono, conta, pausas, prazo e limite;
-- muda o estado, sobe a versão, grava versão, decisão (se moderação) e histórico, tudo na mesma transação.
-- p_opcoes (fatos que o chamador de confiança já apurou; o L4B os tira de denúncia/contestação/checklist):
--   motivo, nota, origem_pausa, caso_id, edicao_sensivel, checklist_ok, confirmacao_explicita, contestacao_procedente,
--   justificativa_nova, origem_remocao ('exclusao'), destino_automatico (desfazer venda), estado_visto (para JA_DECIDIDO).
CREATE OR REPLACE FUNCTION interno.transicionar(p_anuncio uuid, p_para text, p_papel text, p_ator uuid, p_versao integer, p_opcoes jsonb, p_req text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  o jsonb := COALESCE(p_opcoes, '{}'::jsonb);
  a balcao.anuncio%ROWTYPE; v_dono uuid; v_conta text; v_pausas text[]; v_ctx jsonb; r jsonb; d record;
  v_agora timestamptz := pg_catalog.clock_timestamp();
  v_para text := p_para; v_final text; v_fechar text[]; v_caso uuid; v_acao text; v_restam boolean := false; v_apagou boolean := false;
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
    'existeOutroModeradorApto', EXISTS (SELECT 1 FROM balcao.papel pp JOIN balcao.conta cc ON cc.id = pp.conta_id
                                         WHERE cc.estado = 'ativa' AND pp.conta_id <> a.dono_id AND (d.moderador_id IS NULL OR pp.conta_id <> d.moderador_id)),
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
      VALUES (a.id, a.dono_id, p_ator, v_acao, o ->> 'motivo', o ->> 'nota', a.versao, (r ->> 'revisaoUnica')::boolean, v_agora);
    END IF;
  END IF;
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo, req_id)
  VALUES (a.id, a.estado, v_final, p_papel, p_ator, CASE WHEN v_final <> a.estado THEN a.versao + 1 ELSE a.versao END, o ->> 'motivo', p_req);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', v_final, 'versao', CASE WHEN v_final <> a.estado THEN a.versao + 1 ELSE a.versao END,
                                                          'pausas_restantes', v_restam, 'revisao_unica', (r ->> 'revisaoUnica')::boolean));
END $f$;

-- O comprador confirma a compra (a negociação real é do L5). Disputa a mesma trava do desfazer: só um vence.
CREATE OR REPLACE FUNCTION interno.confirmar_venda(p_anuncio uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_dono uuid; a balcao.anuncio%ROWTYPE;
BEGIN
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = p_anuncio;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_dono FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_anuncio FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF a.estado <> 'vendido' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  UPDATE balcao.anuncio SET confirmado_venda_em = COALESCE(confirmado_venda_em, pg_catalog.clock_timestamp()) WHERE id = a.id;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', 'vendido', 'versao', a.versao));
END $f$;

-- Pausa de moderador, denúncia, suspensão, exclusão ou inatividade. Ativo: transição para pausado. Vendido, pausado e
-- pendente: a pausa é gravada sem mudar o estado. Os outros estados: 409. Usa a regra pura para conferir o ator.
CREATE OR REPLACE FUNCTION interno.pausa_registrar(p_anuncio uuid, p_origem text, p_papel text, p_ator uuid, p_motivo text, p_caso uuid, p_req text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_dono uuid; a balcao.anuncio%ROWTYPE; r jsonb;
BEGIN
  IF p_origem IS NULL OR p_origem <> ALL (ARRAY['moderador','denuncia','suspensao','exclusao','inatividade'])
     OR p_papel IS NULL OR p_papel <> ALL (ARRAY['moderador','admin','sistema'])
     OR p_motivo IS NULL OR pg_catalog.btrim(p_motivo) = '' OR pg_catalog.char_length(p_motivo) > 200 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = p_anuncio;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (pg_catalog.array_remove(ARRAY[v_dono, p_ator], NULL)) ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_anuncio FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  r := interno.decidir_transicao('ativo', 'pausado', p_papel, p_ator::text,
         pg_catalog.jsonb_build_object('donoId', a.dono_id::text, 'motivo', p_motivo, 'origemPausa', p_origem, 'diasDesfazer', 0, 'horasModeradorUnico', 0, 'limiteAnuncios', 0));
  IF NOT (r ->> 'ok')::boolean THEN RETURN interno.erro((r ->> 'http')::integer, r ->> 'codigo'); END IF;
  IF a.estado = 'ativo' THEN
    RETURN interno.transicionar(a.id, 'pausado', p_papel, p_ator, a.versao,
      pg_catalog.jsonb_build_object('motivo', p_motivo, 'origem_pausa', p_origem, 'caso_id', p_caso), p_req);
  ELSIF a.estado IN ('vendido','pausado','pendente') THEN
    INSERT INTO balcao.pausa (anuncio_id, origem, motivo, caso_id) VALUES (a.id, p_origem, p_motivo, p_caso) ON CONFLICT DO NOTHING;
    INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo, req_id)
    VALUES (a.id, a.estado, a.estado, p_papel, p_ator, a.versao, p_motivo, p_req);
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', a.estado, 'versao', a.versao, 'pausa_aberta', true));
  END IF;
  RETURN interno.erro(409, 'TRANSICAO_INVALIDA');
END $f$;

-- Encerra pausas de um anúncio que NÃO está em ativo/pausado (vendido, pendente) sem mudar o estado. Em pausado, a saída é
-- interno.transicionar(pausado -> ativo). Exclusão só sai pelo sistema (cancelamento do pedido); suspensão exige conta ativa.
CREATE OR REPLACE FUNCTION interno.pausa_encerrar(p_anuncio uuid, p_origens text[], p_papel text, p_ator uuid, p_confirmacao boolean, p_req text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_dono uuid; a balcao.anuncio%ROWTYPE; v_conta text; n integer;
BEGIN
  IF p_origens IS NULL OR pg_catalog.cardinality(p_origens) = 0 OR p_origens <@ ARRAY[]::text[]
     OR NOT (p_origens <@ ARRAY['denuncia','moderador','suspensao','exclusao','inatividade'])
     OR p_papel IS NULL OR p_papel <> ALL (ARRAY['moderador','admin','sistema']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = p_anuncio;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (pg_catalog.array_remove(ARRAY[v_dono, p_ator], NULL)) ORDER BY id FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_anuncio FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF a.estado IN ('ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  IF p_papel IN ('moderador','admin') THEN
    IF p_ator IS NULL OR p_ator = a.dono_id THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
    IF 'exclusao' = ANY (p_origens) THEN RETURN interno.erro(409, 'PAUSA_EXCLUSAO_BLOQUEIA'); END IF;
    IF ('denuncia' = ANY (p_origens) OR 'moderador' = ANY (p_origens)) AND NOT COALESCE(p_confirmacao, false) THEN
      RETURN interno.erro(409, 'CONFIRMACAO_EXPLICITA_OBRIGATORIA');
    END IF;
    SELECT estado INTO v_conta FROM balcao.conta WHERE id = a.dono_id;
    IF 'suspensao' = ANY (p_origens) AND v_conta <> 'ativa' THEN RETURN interno.erro(409, 'CONTA_INATIVA'); END IF;
  ELSIF p_origens <> ARRAY['exclusao']::text[] AND NOT (p_origens <@ ARRAY['exclusao','inatividade']) THEN
    RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO');
  END IF;
  UPDATE balcao.pausa SET encerrada_em = pg_catalog.clock_timestamp(), encerrada_por = p_ator
   WHERE anuncio_id = a.id AND encerrada_em IS NULL AND origem = ANY (p_origens);
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo, req_id)
  VALUES (a.id, a.estado, a.estado, p_papel, p_ator, a.versao, NULL, p_req);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', a.estado, 'versao', a.versao, 'encerradas', n));
END $f$;

-- ---------------------------------------------------------------------------
-- 7. RPCs do dono (schema api): criar, editar, preço, ações, leituras
-- ---------------------------------------------------------------------------
-- Porta comum do dono: contexto, dados, sessão normal, ação permitida. Devolve o envelope de erro ou NULL; a conta vai em p_conta.
CREATE OR REPLACE FUNCTION interno.porta_dono(p_sessao_hash text, p_ctx jsonb, p_dados jsonb, p_acao text, OUT p_conta uuid, OUT p_erro jsonb)
RETURNS record LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN p_erro := interno.erro(400, 'VALIDACAO'); RETURN; END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN p_erro := interno.erro(401, 'NAO_AUTENTICADO'); RETURN; END IF;
  p_erro := interno.exigir_acao(v, p_acao, false);
  IF p_erro IS NULL THEN p_conta := (v ->> 'conta_id')::uuid; END IF;
END $f$;

CREATE OR REPLACE FUNCTION interno.uuid_ou_nulo(p_texto text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS
$f$
BEGIN
  IF p_texto IS NULL OR p_texto !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
  RETURN p_texto::uuid;
END $f$;

-- Cria o rascunho. A19: limite de criações na janela (configurável) com a conta travada.
CREATE OR REPLACE FUNCTION api.anuncio_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_norm jsonb; v_id uuid; v_tipo text; v_cat text; v_tit text := ''; v_desc text := ''; v_preco bigint; v_qtd integer := 1;
  v_rep boolean := false; v_proc text; v_n integer; v_primeira timestamptz; v_itens jsonb; k text;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['tipo','categoria','titulo','descricao','preco_centavos','quantidade','replica','procedencia','campos_dominio','itens']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_tipo := p_dados ->> 'tipo'; v_cat := p_dados ->> 'categoria';
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo <> ALL (ARRAY['moeda','cedula','selo','medalha','outro'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'categoria') IS DISTINCT FROM 'string' OR v_cat <> ALL (ARRAY['peca_avulsa','lote_colecao','lote']) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_dados ? 'titulo' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'titulo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'titulo') > 120 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_tit := pg_catalog.btrim(p_dados ->> 'titulo');
  END IF;
  IF p_dados ? 'descricao' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'descricao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'descricao') > 5000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_desc := pg_catalog.btrim(p_dados ->> 'descricao');
  END IF;
  IF p_dados ? 'preco_centavos' AND pg_catalog.jsonb_typeof(p_dados -> 'preco_centavos') <> 'null' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_centavos', 100, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_preco := (p_dados ->> 'preco_centavos')::bigint;
  END IF;
  IF p_dados ? 'quantidade' THEN
    IF NOT interno.num_ok(p_dados -> 'quantidade', 1, 10000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_qtd := (p_dados ->> 'quantidade')::integer;
  END IF;
  IF p_dados ? 'replica' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'replica') IS DISTINCT FROM 'boolean' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_rep := (p_dados -> 'replica') = 'true'::jsonb;
  END IF;
  IF p_dados ? 'procedencia' AND pg_catalog.jsonb_typeof(p_dados -> 'procedencia') <> 'null' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'procedencia') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'procedencia') > 500 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_proc := p_dados ->> 'procedencia';
  END IF;
  v_itens := CASE WHEN p_dados ? 'itens' THEN p_dados -> 'itens'
                  WHEN p_dados ? 'campos_dominio' THEN pg_catalog.jsonb_build_array(p_dados -> 'campos_dominio')
                  ELSE pg_catalog.jsonb_build_array('{}'::jsonb) END;
  v_norm := interno.itens_normalizar(v_tipo, v_itens);
  IF v_norm IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;

  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT pg_catalog.count(*), pg_catalog.min(em) INTO v_n, v_primeira FROM balcao.anuncio_evento
   WHERE ator_id = v_conta AND de IS NULL AND em > pg_catalog.clock_timestamp() - interno.cfg('anuncio_criacoes_janela_h') * interval '1 hour';
  IF v_n >= interno.cfg('anuncio_criacoes_max') THEN
    PERFORM interno.registrar_limitado(v_conta, 'anuncio_criar', p_ctx);
    RETURN interno.erro_429(v_primeira + interno.cfg('anuncio_criacoes_janela_h') * interval '1 hour');
  END IF;
  INSERT INTO balcao.anuncio (dono_id, tipo, categoria, titulo, descricao, preco_centavos, quantidade, replica, procedencia)
  VALUES (v_conta, v_tipo, v_cat, v_tit, v_desc, v_preco, v_qtd, v_rep, v_proc) RETURNING id INTO v_id;
  PERFORM interno.itens_gravar(v_id, v_norm);
  PERFORM interno.versao_gravar(v_id, 'dono');
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, req_id) VALUES (v_id, NULL, 'rascunho', 'dono', v_conta, 1, p_ctx ->> 'req_id');
  IF v_preco IS NOT NULL THEN INSERT INTO balcao.preco_historico (anuncio_id, anterior, novo) VALUES (v_id, NULL, v_preco); END IF;
  RETURN interno.resp(201, interno.anuncio_dono_json(v_id));
END $f$;

CREATE OR REPLACE FUNCTION interno.registrar_limitado(p_ator uuid, p_acao text, p_ctx jsonb)
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$ INSERT INTO balcao.evento_seguranca (ator_id, ip_hmac, acao, alvo_id, resultado, req_id)
    VALUES (p_ator, p_ctx ->> 'ip_hmac', p_acao, NULL, 'limitado', p_ctx ->> 'req_id') $f$;

-- Carrega e confere o dono: devolve a linha travada ou registra o acesso alheio (A15) e dá 404 uniforme.
CREATE OR REPLACE FUNCTION interno.anuncio_do_dono(p_conta uuid, p_id uuid, p_acao text, p_ctx jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_dono uuid;
BEGIN
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = p_id;
  IF NOT FOUND OR v_dono <> p_conta THEN
    PERFORM interno.registrar_negado(p_conta, p_acao, p_id, p_ctx);
    RETURN NULL;
  END IF;
  RETURN p_id;
END $f$;

-- PUT /meus-anuncios/:id. Sensível (fotos, textos, tipo, categoria, campos, réplica, quantidade) em ativo/pausado volta a pendente;
-- só preço mantém o estado e grava histórico. Rascunho edita no lugar; recusado vira rascunho; pendente, vendido e removido: 409.
CREATE OR REPLACE FUNCTION api.anuncio_editar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; a balcao.anuncio%ROWTYPE; k text; v_ver integer; v_norm jsonb; v_tipo text; v_cat text; v_tit text; v_desc text;
  v_preco bigint; v_qtd integer; v_rep boolean; v_proc text; v_fotos jsonb; v_sens boolean := false; v_mudou_preco boolean; v_falha jsonb; r jsonb;
  f jsonb; v_atuais jsonb; v_novas jsonb; v_n integer; v_fid uuid; v_decl boolean; v_estado_novo text;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['id','versao','tipo','categoria','titulo','descricao','preco_centavos','quantidade','replica','procedencia','campos_dominio','itens','fotos','declaracao_itens_proibidos']) THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END LOOP;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR NOT interno.num_ok(p_dados -> 'versao', 1, 2000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ver := (p_dados ->> 'versao')::integer;
  IF interno.anuncio_do_dono(v_conta, v_id, 'anuncio_editar', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF a.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  IF a.estado NOT IN ('rascunho','recusado','ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;

  v_tipo := COALESCE(p_dados ->> 'tipo', a.tipo); v_cat := COALESCE(p_dados ->> 'categoria', a.categoria);
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') NOT IN ('string') AND p_dados ? 'tipo' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF v_tipo <> ALL (ARRAY['moeda','cedula','selo','medalha','outro']) OR v_cat <> ALL (ARRAY['peca_avulsa','lote_colecao','lote']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_tit := a.titulo; v_desc := a.descricao; v_preco := a.preco_centavos; v_qtd := a.quantidade; v_rep := a.replica; v_proc := a.procedencia;
  IF p_dados ? 'titulo' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'titulo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'titulo') > 120 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_tit := pg_catalog.btrim(p_dados ->> 'titulo');
  END IF;
  IF p_dados ? 'descricao' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'descricao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'descricao') > 5000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_desc := pg_catalog.btrim(p_dados ->> 'descricao');
  END IF;
  IF p_dados ? 'preco_centavos' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'preco_centavos') = 'null' THEN v_preco := NULL;
    ELSIF interno.num_ok(p_dados -> 'preco_centavos', 100, 1000000000, true) THEN v_preco := (p_dados ->> 'preco_centavos')::bigint;
    ELSE RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  IF p_dados ? 'quantidade' THEN
    IF NOT interno.num_ok(p_dados -> 'quantidade', 1, 10000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_qtd := (p_dados ->> 'quantidade')::integer;
  END IF;
  IF p_dados ? 'replica' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'replica') IS DISTINCT FROM 'boolean' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_rep := (p_dados -> 'replica') = 'true'::jsonb;
  END IF;
  IF p_dados ? 'procedencia' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'procedencia') = 'null' THEN v_proc := NULL;
    ELSIF pg_catalog.jsonb_typeof(p_dados -> 'procedencia') = 'string' AND pg_catalog.char_length(p_dados ->> 'procedencia') <= 500 THEN v_proc := p_dados ->> 'procedencia';
    ELSE RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  v_decl := a.declaracoes_em IS NOT NULL;
  IF p_dados ? 'declaracao_itens_proibidos' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'declaracao_itens_proibidos') IS DISTINCT FROM 'boolean' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_decl := (p_dados -> 'declaracao_itens_proibidos') = 'true'::jsonb;
  END IF;
  -- itens: só se vierem; senão o conjunto atual é revalidado para o tipo novo
  v_atuais := interno.itens_atuais(a.id);
  v_norm := interno.itens_normalizar(v_tipo, CASE WHEN p_dados ? 'itens' THEN p_dados -> 'itens'
                                                  WHEN p_dados ? 'campos_dominio' THEN pg_catalog.jsonb_build_array(p_dados -> 'campos_dominio')
                                                  ELSE (SELECT pg_catalog.jsonb_agg((e.value - 'ordem' - 'dados') || (e.value -> 'dados') ORDER BY e.ordinality)
                                                          FROM pg_catalog.jsonb_array_elements(v_atuais) WITH ORDINALITY e) END);
  IF v_norm IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  -- fotos: só se vierem
  IF p_dados ? 'fotos' THEN
    v_fotos := p_dados -> 'fotos';
    IF pg_catalog.jsonb_typeof(v_fotos) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_fotos) > interno.cfg('anuncio_fotos_max') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    FOR f IN SELECT * FROM pg_catalog.jsonb_array_elements(v_fotos) LOOP
      IF pg_catalog.jsonb_typeof(f) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(f) kk WHERE kk <> ALL (ARRAY['id','papel','ordem','alt']))
         OR interno.uuid_ou_nulo(f ->> 'id') IS NULL OR pg_catalog.jsonb_typeof(f -> 'papel') IS DISTINCT FROM 'string' OR (f ->> 'papel') <> ALL (ARRAY['anverso','reverso','detalhe'])
         OR NOT interno.num_ok(f -> 'ordem', 0, 19, true) OR NOT interno.txt_ok(f -> 'alt', 180) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    END LOOP;
    IF (SELECT pg_catalog.count(DISTINCT (x ->> 'ordem')) FROM pg_catalog.jsonb_array_elements(v_fotos) x) <> pg_catalog.jsonb_array_length(v_fotos)
       OR (SELECT pg_catalog.count(DISTINCT (x ->> 'id')) FROM pg_catalog.jsonb_array_elements(v_fotos) x) <> pg_catalog.jsonb_array_length(v_fotos) THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
    FOR f IN SELECT * FROM pg_catalog.jsonb_array_elements(v_fotos) LOOP
      v_fid := (f ->> 'id')::uuid;
      IF NOT EXISTS (SELECT 1 FROM balcao.foto x WHERE x.id = v_fid AND x.dono_id = v_conta
                       AND ((x.estado = 'privada' AND x.anuncio_id IS NULL) OR (x.anuncio_id = a.id AND x.estado IN ('vinculada','substituida')))) THEN
        IF EXISTS (SELECT 1 FROM balcao.foto x WHERE x.id = v_fid AND x.dono_id = v_conta) THEN RETURN interno.erro(409, 'FOTO_EM_USO'); END IF;
        PERFORM interno.registrar_negado(v_conta, 'anuncio_editar_foto', v_fid, p_ctx);
        RETURN interno.erro(404, 'NAO_ENCONTRADO');
      END IF;
    END LOOP;
    v_novas := (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', x ->> 'id', 'papel', x ->> 'papel', 'ordem', (x ->> 'ordem')::integer, 'alt', x ->> 'alt') ORDER BY (x ->> 'ordem')::integer), '[]'::jsonb)
                  FROM pg_catalog.jsonb_array_elements(v_fotos) x);
    IF v_novas IS DISTINCT FROM (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', ff.id::text, 'papel', ff.papel, 'ordem', ff.ordem, 'alt', COALESCE(ff.alt, '')) ORDER BY ff.ordem), '[]'::jsonb)
                                   FROM balcao.foto ff WHERE ff.anuncio_id = a.id AND ff.estado = 'vinculada') THEN v_sens := true; END IF;
  END IF;
  IF v_tit IS DISTINCT FROM a.titulo OR v_desc IS DISTINCT FROM a.descricao OR v_tipo <> a.tipo OR v_cat <> a.categoria OR v_rep <> a.replica OR v_qtd <> a.quantidade
     OR v_proc IS DISTINCT FROM a.procedencia OR v_norm IS DISTINCT FROM v_atuais OR (v_decl AND a.declaracoes_em IS NULL) THEN v_sens := true; END IF;
  v_mudou_preco := v_preco IS DISTINCT FROM a.preco_centavos;

  -- bloco interno: se algo recusar, desfaz as gravações e devolve o envelope (sem RAISE para o chamador)
  BEGIN
    UPDATE balcao.anuncio SET tipo = v_tipo, categoria = v_cat, titulo = v_tit, descricao = v_desc, preco_centavos = v_preco, quantidade = v_qtd, replica = v_rep,
           procedencia = v_proc, declaracoes_em = CASE WHEN v_decl THEN COALESCE(declaracoes_em, pg_catalog.clock_timestamp()) ELSE NULL END
     WHERE id = a.id;
    IF v_mudou_preco THEN INSERT INTO balcao.preco_historico (anuncio_id, anterior, novo) VALUES (a.id, a.preco_centavos, v_preco); END IF;
    IF v_norm IS DISTINCT FROM v_atuais THEN PERFORM interno.itens_gravar(a.id, v_norm); END IF;
    IF p_dados ? 'fotos' THEN
      UPDATE balcao.foto SET estado = 'substituida' WHERE anuncio_id = a.id AND estado = 'vinculada';
      -- A20 (duplicata por pHash/SHA entre anúncios da mesma conta) entra aqui no L3B2, com a conta já travada.
      FOR f IN SELECT * FROM pg_catalog.jsonb_array_elements(v_fotos) LOOP
        UPDATE balcao.foto SET estado = 'vinculada', anuncio_id = a.id, papel = f ->> 'papel', ordem = (f ->> 'ordem')::integer, alt = f ->> 'alt' WHERE id = (f ->> 'id')::uuid;
      END LOOP;
    END IF;
    v_estado_novo := a.estado;
    IF a.estado = 'recusado' THEN
      r := interno.transicionar(a.id, 'rascunho', 'dono', v_conta, a.versao, '{}'::jsonb, p_ctx ->> 'req_id');
      v_estado_novo := 'rascunho';
    ELSIF a.estado IN ('ativo','pausado') AND v_sens THEN
      IF NOT interno.anuncio_valido(a.id) THEN
        v_falha := interno.erro(422, 'VALIDACAO_INCOMPLETA');
        RAISE EXCEPTION 'rollback_interno' USING ERRCODE = 'P0001';
      END IF;
      r := interno.transicionar(a.id, 'pendente', 'dono', v_conta, a.versao, pg_catalog.jsonb_build_object('edicao_sensivel', true), p_ctx ->> 'req_id');
      v_estado_novo := 'pendente';
    ELSE
      r := NULL;
      IF v_sens OR v_mudou_preco THEN
        UPDATE balcao.anuncio SET versao = versao + 1 WHERE id = a.id;
        PERFORM interno.versao_gravar(a.id, 'dono');
      END IF;
    END IF;
    IF r IS NOT NULL AND (r ->> 'status')::integer >= 400 THEN
      v_falha := r;
      RAISE EXCEPTION 'rollback_interno' USING ERRCODE = 'P0001';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF v_falha IS NULL THEN RAISE; END IF;
  END;
  IF v_falha IS NOT NULL THEN RETURN v_falha; END IF;
  RETURN interno.resp(200, interno.anuncio_dono_json(a.id));
END $f$;

-- PATCH /meus-anuncios/:id/preco: não é edição sensível; mantém o estado e grava o histórico.
CREATE OR REPLACE FUNCTION api.anuncio_preco(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; a balcao.anuncio%ROWTYPE; k text; v_preco bigint;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['id','versao','preco_centavos']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR NOT interno.num_ok(p_dados -> 'versao', 1, 2000000000, true) OR NOT (p_dados ? 'preco_centavos') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF pg_catalog.jsonb_typeof(p_dados -> 'preco_centavos') <> 'null' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_centavos', 100, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_preco := (p_dados ->> 'preco_centavos')::bigint;
  END IF;
  IF interno.anuncio_do_dono(v_conta, v_id, 'anuncio_preco', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF a.versao <> (p_dados ->> 'versao')::integer THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  IF a.estado IN ('vendido','removido') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  IF v_preco IS DISTINCT FROM a.preco_centavos THEN
    UPDATE balcao.anuncio SET preco_centavos = v_preco, versao = versao + 1 WHERE id = a.id;
    INSERT INTO balcao.preco_historico (anuncio_id, anterior, novo) VALUES (a.id, a.preco_centavos, v_preco);
    PERFORM interno.versao_gravar(a.id, 'dono');
  END IF;
  RETURN interno.resp(200, interno.anuncio_dono_json(a.id));
END $f$;

-- POST /meus-anuncios/:id/acoes. Tudo passa por interno.transicionar (menos confirmar_disponivel, que só encerra a pausa de inatividade).
-- comprador_id e valor são aceitos e ignorados: a negociação (indicar comprador entre os interessados) é do L5.
CREATE OR REPLACE FUNCTION api.anuncio_acao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; k text; v_acao text; v_ver integer; v_motivo text; a balcao.anuncio%ROWTYPE; v_para text; v_op jsonb := '{}'::jsonb; r jsonb; v_perm text;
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
  RETURN r;
END $f$;

-- GET /meus-anuncios/:id
CREATE OR REPLACE FUNCTION api.anuncio_dono(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'id') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF interno.anuncio_do_dono(v_conta, v_id, 'anuncio_dono', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, interno.anuncio_dono_json(v_id));
END $f$;

-- GET /meus-anuncios (cursor por atualizado_em e id)
CREATE OR REPLACE FUNCTION api.anuncios_dono(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; k text; v_lim integer := interno.cfg('anuncio_pagina_dono_max'); v_estado text; v_cur_em timestamptz; v_cur_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['estado','limite','cursor']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, v_lim, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  ELSE
    v_lim := LEAST(v_lim, 24);
  END IF;
  IF p_dados ? 'estado' THEN
    v_estado := p_dados ->> 'estado';
    IF pg_catalog.jsonb_typeof(p_dados -> 'estado') IS DISTINCT FROM 'string' OR v_estado <> ALL (ARRAY['rascunho','pendente','ativo','recusado','pausado','vendido','removido']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  IF p_dados ? 'cursor' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'cursor') IS DISTINCT FROM 'string' OR (p_dados ->> 'cursor') !~ '^[0-9T:.\-Z]{20,40}\|[0-9a-f-]{36}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    BEGIN
      v_cur_em := pg_catalog.split_part(p_dados ->> 'cursor', '|', 1)::timestamptz; v_cur_id := pg_catalog.split_part(p_dados ->> 'cursor', '|', 2)::uuid;
    EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  END IF;
  WITH base AS (
    SELECT a.id, a.atualizado_em FROM balcao.anuncio a
     WHERE a.dono_id = v_conta AND (v_estado IS NULL OR a.estado = v_estado) AND a.estado <> 'removido' OR (a.dono_id = v_conta AND v_estado = 'removido' AND a.estado = 'removido')
     ORDER BY a.atualizado_em DESC, a.id DESC
  ), pag AS (
    SELECT b.id, b.atualizado_em FROM base b WHERE v_cur_em IS NULL OR (b.atualizado_em, b.id) < (v_cur_em, v_cur_id) ORDER BY b.atualizado_em DESC, b.id DESC LIMIT v_lim + 1
  )
  SELECT pg_catalog.count(*), COALESCE(pg_catalog.jsonb_agg(interno.anuncio_dono_json(p.id) ORDER BY p.atualizado_em DESC, p.id DESC) FILTER (WHERE p.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(pg_catalog.to_char(p.atualizado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || p.id::text) FILTER (WHERE p.rn = v_lim)
    INTO v_cnt, v_itens, v_prox
    FROM (SELECT pg.id, pg.atualizado_em, pg_catalog.row_number() OVER (ORDER BY pg.atualizado_em DESC, pg.id DESC) AS rn FROM pag pg) p;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- ---------------------------------------------------------------------------
-- 8. Fotos (modo simulado): reserva e conclusão. O processamento real é do L3B2.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.foto_reservar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_n integer; v_id uuid; v_ate timestamptz; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF p_dados <> '{}'::jsonb THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(1850027, 120);   -- teto total de processamentos simultâneos
  SELECT pg_catalog.count(*) INTO v_n FROM balcao.foto WHERE dono_id = v_conta AND criada_em > v_agora - interval '24 hours';
  IF v_n >= interno.cfg('foto_limite_dia') THEN
    PERFORM interno.registrar_limitado(v_conta, 'foto_reservar', p_ctx);
    RETURN interno.erro_429((SELECT pg_catalog.min(criada_em) FROM balcao.foto WHERE dono_id = v_conta AND criada_em > v_agora - interval '24 hours') + interval '24 hours');
  END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM balcao.foto WHERE dono_id = v_conta AND estado = 'reservada' AND reservado_ate > v_agora;
  IF v_n >= interno.cfg('foto_proc_conta') THEN
    RETURN interno.erro_429((SELECT pg_catalog.min(reservado_ate) FROM balcao.foto WHERE dono_id = v_conta AND estado = 'reservada' AND reservado_ate > v_agora));
  END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM balcao.foto WHERE estado = 'reservada' AND reservado_ate > v_agora;
  IF v_n >= interno.cfg('foto_proc_total') THEN
    RETURN interno.erro_429((SELECT pg_catalog.min(reservado_ate) FROM balcao.foto WHERE estado = 'reservada' AND reservado_ate > v_agora));
  END IF;
  v_ate := v_agora + interno.cfg('foto_reserva_s') * interval '1 second';
  INSERT INTO balcao.foto (dono_id, estado, reservado_ate) VALUES (v_conta, 'reservada', v_ate) RETURNING id INTO v_id;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('foto_id', v_id, 'reservado_ate', interno.iso(v_ate)));
END $f$;

-- Troca a reserva pelos bytes reais (simulados). phash e sha256 chegam como 64 caracteres hexadecimais.
CREATE OR REPLACE FUNCTION api.foto_concluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; k text; f balcao.foto%ROWTYPE;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['foto_id','bytes','largura','altura','sha256','phash']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'foto_id');
  IF v_id IS NULL OR NOT interno.num_ok(p_dados -> 'bytes', 1, 8388608, true) OR NOT interno.num_ok(p_dados -> 'largura', 1, 40000, true) OR NOT interno.num_ok(p_dados -> 'altura', 1, 40000, true)
     OR pg_catalog.jsonb_typeof(p_dados -> 'sha256') IS DISTINCT FROM 'string' OR (p_dados ->> 'sha256') !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'phash') IS DISTINCT FROM 'string' OR (p_dados ->> 'phash') !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO f FROM balcao.foto WHERE id = v_id FOR UPDATE;
  IF NOT FOUND OR f.dono_id <> v_conta THEN
    PERFORM interno.registrar_negado(v_conta, 'foto_concluir', v_id, p_ctx);
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF f.estado <> 'reservada' OR f.reservado_ate <= pg_catalog.clock_timestamp() THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  UPDATE balcao.foto SET estado = 'privada', reservado_ate = NULL, bytes = (p_dados ->> 'bytes')::integer, largura = (p_dados ->> 'largura')::integer,
         altura = (p_dados ->> 'altura')::integer, sha256 = p_dados ->> 'sha256', phash = ('x' || (p_dados ->> 'phash'))::bit(256) WHERE id = f.id;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('id', f.id, 'largura', (p_dados ->> 'largura')::integer, 'altura', (p_dados ->> 'altura')::integer));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 9. Permissões da leitura pública e as duas funções públicas (dono balcao_leitura)
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_app;
DROP POLICY IF EXISTS leitura_sel ON balcao.anuncio;
CREATE POLICY leitura_sel ON balcao.anuncio FOR SELECT TO balcao_leitura USING (interno.anuncio_publico(id));
DROP POLICY IF EXISTS leitura_sel ON balcao.item;
CREATE POLICY leitura_sel ON balcao.item FOR SELECT TO balcao_leitura USING (interno.anuncio_publico(anuncio_id));
DROP POLICY IF EXISTS leitura_sel ON balcao.foto;
CREATE POLICY leitura_sel ON balcao.foto FOR SELECT TO balcao_leitura USING (estado = 'vinculada' AND anuncio_id IS NOT NULL AND interno.anuncio_publico(anuncio_id));
REVOKE ALL ON FUNCTION interno.anuncio_publico(uuid), interno.conta_publica(uuid), interno.cfg(text), interno.resp(integer, jsonb), interno.erro(integer, text, jsonb),
  interno.iso(timestamptz), interno.ctx_valido(jsonb, boolean), interno.dados_validos(jsonb), interno.preco_fmt(bigint), interno.num_ok(jsonb, numeric, numeric, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION interno.anuncio_publico(uuid), interno.conta_publica(uuid), interno.cfg(text), interno.resp(integer, jsonb), interno.erro(integer, text, jsonb),
  interno.iso(timestamptz), interno.ctx_valido(jsonb, boolean), interno.dados_validos(jsonb), interno.preco_fmt(bigint), interno.num_ok(jsonb, numeric, numeric, boolean) TO balcao_leitura;
RESET ROLE;

SET LOCAL ROLE balcao_leitura;

-- Lista pública: só anúncios ATIVOS visíveis (vendido não entra na lista). Cursor por (aprovado_em, id).
CREATE OR REPLACE FUNCTION api.anuncios_publicos(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_lim integer := interno.cfg('anuncio_pagina_padrao'); v_max integer := interno.cfg('anuncio_pagina_max'); k text; v_cur_em timestamptz; v_cur_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['limite','cursor']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, v_max, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  IF p_dados ? 'cursor' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'cursor') IS DISTINCT FROM 'string' OR (p_dados ->> 'cursor') !~ '^[0-9T:.\-Z]{20,40}\|[0-9a-f-]{36}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    BEGIN
      v_cur_em := pg_catalog.split_part(p_dados ->> 'cursor', '|', 1)::timestamptz; v_cur_id := pg_catalog.split_part(p_dados ->> 'cursor', '|', 2)::uuid;
    EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  END IF;
  WITH pag AS (
    SELECT a.id, a.numero, a.dono_id, a.titulo, a.tipo, a.categoria, a.preco_centavos, a.replica, a.estado, a.aprovado_em
      FROM balcao.anuncio a
     WHERE a.estado = 'ativo' AND (v_cur_em IS NULL OR (a.aprovado_em, a.id) < (v_cur_em, v_cur_id))
     ORDER BY a.aprovado_em DESC, a.id DESC LIMIT v_lim + 1
  ), num AS (
    SELECT p.*, pg_catalog.row_number() OVER (ORDER BY p.aprovado_em DESC, p.id DESC) AS rn FROM pag p
  )
  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'codigo', '#NUM-' || n.numero, 'titulo', n.titulo, 'tipo', n.tipo, 'categoria', n.categoria, 'preco_centavos', n.preco_centavos,
           'preco_formatado', interno.preco_fmt(n.preco_centavos), 'replica', n.replica, 'estado', n.estado,
           'foto', (SELECT pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura)
                      FROM balcao.foto f WHERE f.anuncio_id = n.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1),
           'vendedor', interno.conta_publica(n.dono_id)) ORDER BY n.aprovado_em DESC, n.id DESC) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(pg_catalog.to_char(n.aprovado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || n.id::text) FILTER (WHERE n.rn = v_lim)
    INTO v_cnt, v_itens, v_prox FROM num n;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- Detalhe público por número (#NUM-n). Ativo ou vendido (com faixa), sem pausa bloqueadora; o resto dá 404 uniforme.
CREATE OR REPLACE FUNCTION api.anuncio_publico(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE a record; k text; v_campos jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> 'numero' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF NOT interno.num_ok(p_dados -> 'numero', 1000, 999999999, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT x.id, x.numero, x.dono_id, x.titulo, x.descricao, x.tipo, x.categoria, x.preco_centavos, x.quantidade, x.replica, x.estado, x.aprovado_em, x.vendido_em
    INTO a FROM balcao.anuncio x WHERE x.numero = (p_dados ->> 'numero')::bigint;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  SELECT COALESCE((SELECT (pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('pais', i.pais, 'periodo', i.periodo, 'denominacao', i.denominacao, 'ano', i.ano, 'material', i.material,
           'conservacao', CASE WHEN i.conservacao = 'NAO_INFORMADA' THEN NULL ELSE i.conservacao END, 'peso_g', i.peso_g, 'diametro_mm', i.diametro_mm,
           'espessura_mm', i.espessura_mm, 'catalogos', i.catalogos, 'certificadora', i.certificadora, 'certificado', i.certificado, 'caixa', i.caixa)) || i.dados)
           FROM balcao.item i WHERE i.anuncio_id = a.id ORDER BY i.ordem LIMIT 1), '{}'::jsonb) INTO v_campos;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object(
    'id', a.id, 'codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'descricao', a.descricao, 'tipo', a.tipo, 'categoria', a.categoria, 'preco_centavos', a.preco_centavos,
    'preco_formatado', interno.preco_fmt(a.preco_centavos), 'quantidade', a.quantidade, 'replica', a.replica, 'estado', a.estado,
    'campos_dominio', v_campos,
    'preco_por_peca', CASE WHEN a.preco_centavos IS NOT NULL AND a.quantidade > 1 AND a.preco_centavos / a.quantidade >= 1
                           THEN pg_catalog.jsonb_build_object('centavos', a.preco_centavos / a.quantidade, 'formatado', interno.preco_fmt(a.preco_centavos / a.quantidade), 'rotulo', 'por peça') ELSE NULL END,
    'fotos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura, 'papel', f.papel, 'ordem', f.ordem) ORDER BY f.ordem)
                          FROM balcao.foto f WHERE f.anuncio_id = a.id AND f.estado = 'vinculada'), '[]'::jsonb),
    'publicado_em', interno.iso(a.aprovado_em), 'faixa', CASE WHEN a.estado = 'vendido' THEN 'vendida' ELSE NULL END,
    'vendedor', interno.conta_publica(a.dono_id)));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 10. Donos, EXECUTE por assinatura e fechamento
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname AS esq
             FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('api','interno') AND pg_catalog.pg_get_userbyid(p.proowner) IN ('balcao_app','balcao_leitura')
              AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.esq = 'api' THEN EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig); END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 11. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou os papéis permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE REFERENCES ON TABLE balcao.conta FROM balcao_app;
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app, balcao_leitura;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_leitura');
END $$;
