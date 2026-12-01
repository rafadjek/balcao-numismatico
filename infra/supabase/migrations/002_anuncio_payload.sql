-- Guarda campos de apresentação que não fazem parte das colunas relacionais do anúncio.
ALTER TABLE anuncios
  ADD COLUMN IF NOT EXISTS payload JSONB;

CREATE INDEX IF NOT EXISTS idx_anuncios_payload_gin
  ON anuncios USING GIN (payload);
