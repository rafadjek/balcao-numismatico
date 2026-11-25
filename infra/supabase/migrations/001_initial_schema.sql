-- Migração Inicial: Balcão Inteligente Omnichannel de Numismática
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "unaccent";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TYPE canal_origem AS ENUM ('whatsapp_grupo', 'whatsapp_privado', 'web_pwa', 'facebook');
CREATE TYPE categoria_oferta AS ENUM ('peca_avulsa', 'lote_colecao', 'lote_revenda');
CREATE TYPE status_anuncio AS ENUM ('rascunho_ia', 'aguardando_confirmacao', 'ativo', 'pausado', 'vendido', 'cancelado');
CREATE TYPE tipo_oportunidade AS ENUM ('tesouro_oculto', 'abaixo_mercado', 'ambos');
CREATE TYPE tipo_peca AS ENUM ('moeda', 'cedula', 'medalha', 'outro');
CREATE TYPE estado_conservacao AS ENUM ('FDC', 'SOB', 'MBC', 'BC', 'R', 'NAO_IDENTIFICADO');
CREATE TYPE perfil_usuario AS ENUM ('vendedor', 'comprador', 'revendedor', 'hibrido');
CREATE TYPE estado_sessao_wa AS ENUM (
  'MENU_INICIAL',
  'FLUXO_VENDEDOR_CONFIRMACAO',
  'FLUXO_VENDEDOR_CORRECAO',
  'FLUXO_COMPRADOR_BUSCA',
  'FLUXO_RADAR_CONFIG',
  'FLUXO_AVALIACAO_P2P'
);

CREATE SEQUENCE seq_codigo_anuncio START 1001;

CREATE TABLE vendedores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  telefone_e164 VARCHAR(20) NOT NULL UNIQUE,
  nome_exibicao VARCHAR(120),
  perfil perfil_usuario NOT NULL DEFAULT 'hibrido',
  uf CHAR(2),
  cidade VARCHAR(80),
  vendas_concluidas INTEGER NOT NULL DEFAULT 0,
  avaliacao_media NUMERIC(3,2) NOT NULL DEFAULT 0.00,
  total_avaliacoes INTEGER NOT NULL DEFAULT 0,
  grupos_em_comum_count INTEGER NOT NULL DEFAULT 0,
  selo_reputacao VARCHAR(30) GENERATED ALWAYS AS (
    CASE
      WHEN vendas_concluidas >= 20 AND avaliacao_media >= 4.70 THEN 'OURO_VERIFICADO'
      WHEN vendas_concluidas >= 5  AND avaliacao_media >= 4.20 THEN 'PRATA_CONFIAVEL'
      WHEN vendas_concluidas >= 1 THEN 'BRONZE_ATIVO'
      ELSE 'NOVO_NO_BALCAO'
    END
  ) STORED,
  bloqueado BOOLEAN NOT NULL DEFAULT FALSE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE grupos_parceiros (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  whatsapp_group_jid VARCHAR(120) NOT NULL UNIQUE,
  nome_grupo VARCHAR(160) NOT NULL,
  captacao_passiva_ativa BOOLEAN NOT NULL DEFAULT TRUE,
  total_ofertas_captadas INTEGER NOT NULL DEFAULT 0,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE catalogo_referencia (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo tipo_peca NOT NULL,
  pais VARCHAR(60) NOT NULL DEFAULT 'Brasil',
  plano_monetario VARCHAR(80) NOT NULL,
  valor_facial VARCHAR(60) NOT NULL,
  ano_inicio SMALLINT,
  ano_fim SMALLINT,
  periodo_monarca VARCHAR(100),
  material VARCHAR(60),
  peso_gramas NUMERIC(7,2),
  diametro_mm NUMERIC(6,2),
  codigo_bentes VARCHAR(40),
  codigo_rhm VARCHAR(40),
  codigo_km VARCHAR(40),
  codigo_numista VARCHAR(40),
  imagem_fdc_anverso_url TEXT NOT NULL,
  imagem_fdc_reverso_url TEXT,
  embedding_visual vector(768),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_catalogo_busca ON catalogo_referencia (plano_monetario, valor_facial, ano_inicio);

CREATE TABLE anuncios (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo_num VARCHAR(16) NOT NULL UNIQUE DEFAULT ('#NUM-' || nextval('seq_codigo_anuncio')::TEXT),
  vendedor_id UUID NOT NULL REFERENCES vendedores(id),
  grupo_origem_id UUID REFERENCES grupos_parceiros(id),
  canal_origem canal_origem NOT NULL,
  categoria_oferta categoria_oferta NOT NULL DEFAULT 'peca_avulsa',
  status status_anuncio NOT NULL DEFAULT 'rascunho_ia',
  titulo VARCHAR(160) NOT NULL,
  descricao_original TEXT,
  preco_total_centavos INTEGER,
  qtd_itens_detectados INTEGER NOT NULL DEFAULT 1,
  custo_medio_unitario_centavos INTEGER GENERATED ALWAYS AS (
    CASE
      WHEN preco_total_centavos IS NOT NULL AND qtd_itens_detectados > 0
      THEN (preco_total_centavos / qtd_itens_detectados)
      ELSE NULL
    END
  ) STORED,
  oportunidade_ia BOOLEAN NOT NULL DEFAULT FALSE,
  tipo_oportunidade tipo_oportunidade,
  motivo_oportunidade TEXT,
  phash_imagem_principal VARCHAR(64) NOT NULL,
  imagens_originais_urls JSONB NOT NULL DEFAULT '[]'::JSONB,
  imagem_overview_numerada_url TEXT,
  facebook_post_id VARCHAR(100),
  search_tsv tsvector,
  publicado_em TIMESTAMPTZ,
  vendido_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_anuncio_vendedor_phash_ativo
  ON anuncios (vendedor_id, phash_imagem_principal)
  WHERE status IN ('aguardando_confirmacao', 'ativo', 'pausado');

CREATE INDEX idx_anuncios_feed ON anuncios (status, categoria_oferta, publicado_em DESC);
CREATE INDEX idx_anuncios_oportunidade ON anuncios (oportunidade_ia, status) WHERE oportunidade_ia = TRUE;
CREATE INDEX idx_anuncios_tsv ON anuncios USING GIN (search_tsv);

CREATE OR REPLACE FUNCTION fn_anuncios_tsv_update() RETURNS trigger AS $$
BEGIN
  NEW.search_tsv := to_tsvector('portuguese', unaccent(
    coalesce(NEW.codigo_num, '') || ' ' ||
    coalesce(NEW.titulo, '') || ' ' ||
    coalesce(NEW.descricao_original, '') || ' ' ||
    coalesce(NEW.motivo_oportunidade, '')
  ));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_anuncios_tsv
  BEFORE INSERT OR UPDATE ON anuncios
  FOR EACH ROW EXECUTE FUNCTION fn_anuncios_tsv_update();

CREATE TABLE itens_identificados (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  anuncio_id UUID NOT NULL REFERENCES anuncios(id) ON DELETE CASCADE,
  referencia_id UUID REFERENCES catalogo_referencia(id),
  ordem_pino SMALLINT NOT NULL,
  tipo tipo_peca NOT NULL,
  pais VARCHAR(60) NOT NULL DEFAULT 'Brasil',
  plano_monetario VARCHAR(80),
  valor_facial VARCHAR(60),
  ano SMALLINT,
  letra_monetaria VARCHAR(10),
  periodo_monarca VARCHAR(100),
  material_estimado VARCHAR(60),
  conservacao_estimada estado_conservacao NOT NULL DEFAULT 'NAO_IDENTIFICADO',
  possivel_variante BOOLEAN NOT NULL DEFAULT FALSE,
  descricao_variante TEXT,
  confianca_ia NUMERIC(4,3) NOT NULL CHECK (confianca_ia >= 0 AND confianca_ia <= 1),
  bounding_box JSONB NOT NULL,
  imagem_recortada_url TEXT,
  preco_estimado_mercado_centavos INTEGER,
  embedding_visual vector(768),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_itens_anuncio ON itens_identificados (anuncio_id, ordem_pino);
CREATE INDEX idx_itens_busca ON itens_identificados (plano_monetario, valor_facial, ano);
CREATE INDEX idx_itens_variante ON itens_identificados (possivel_variante) WHERE possivel_variante = TRUE;

CREATE TABLE historico_precos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referencia_id UUID REFERENCES catalogo_referencia(id),
  anuncio_id UUID REFERENCES anuncios(id) ON DELETE SET NULL,
  plano_monetario VARCHAR(80) NOT NULL,
  valor_facial VARCHAR(60) NOT NULL,
  ano SMALLINT,
  conservacao estado_conservacao NOT NULL,
  preco_realizado_centavos INTEGER NOT NULL,
  registrado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_historico_termometro ON historico_precos (plano_monetario, valor_facial, ano, conservacao);

CREATE TABLE radar_alertas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_telefone VARCHAR(20) NOT NULL,
  tipo_alerta VARCHAR(20) NOT NULL CHECK (tipo_alerta IN ('peca_especifica', 'lote_revenda')),
  plano_monetario VARCHAR(80),
  valor_facial VARCHAR(60),
  ano_min SMALLINT,
  ano_max SMALLINT,
  palavra_chave VARCHAR(120),
  preco_max_centavos INTEGER,
  apenas_oportunidades BOOLEAN NOT NULL DEFAULT FALSE,
  ativo BOOLEAN NOT NULL DEFAULT TRUE,
  ultimo_disparo_em TIMESTAMPTZ,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_radar_ativos ON radar_alertas (ativo, tipo_alerta) WHERE ativo = TRUE;

CREATE TABLE avaliacoes_p2p (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  anuncio_id UUID NOT NULL REFERENCES anuncios(id),
  vendedor_id UUID NOT NULL REFERENCES vendedores(id),
  avaliador_telefone VARCHAR(20) NOT NULL,
  nota SMALLINT NOT NULL CHECK (nota BETWEEN 1 AND 5),
  comentario VARCHAR(300),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (anuncio_id, avaliador_telefone)
);

CREATE TABLE sessoes_whatsapp (
  telefone_e164 VARCHAR(20) PRIMARY KEY,
  estado_atual estado_sessao_wa NOT NULL DEFAULT 'MENU_INICIAL',
  anuncio_rascunho_id UUID REFERENCES anuncios(id) ON DELETE SET NULL,
  contexto JSONB NOT NULL DEFAULT '{}'::JSONB,
  ultima_interacao_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expira_em TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 hours')
);
