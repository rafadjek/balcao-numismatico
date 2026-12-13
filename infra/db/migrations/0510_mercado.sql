-- 0510 (12/12/2026): pedido do Rafael: diferenciar valor de catálogo de valor de mercado e achar oportunidade de verdade.
-- 1. balcao.mercado_ref: FAIXA DE MERCADO calculada fora daqui (vendas de leilão de 2026 contra a referência do Rafael), por tipo,
--    denominação, ano e conservação; `tema` = palavras do título para comemorativas com mercado próprio. Só a faixa derivada: nenhuma
--    tabela de catálogo entra no banco nem neste repositório. Carga: etapa mercado do montar, de um arquivo privado.
-- 2. balcao.metal_cotacao: prata e ouro em reais por grama, atualizados pelo tick (api.metal_pendente / api.metal_gravar). Peça de
--    prata ou ouro nunca vale menos que o metal; cotação com mais de 7 dias não conta.
-- 3. interno.mercado_faixa: a estimativa de uma peça. NULL em réplica, graduada, variante, erro, carimbo, lote ou país que não é o Brasil.
-- 4. Garimpo e termômetro: com 5 vendas confirmadas aqui valem as vendas (0460); sem elas, a estimativa.
-- A 0100 a 0500 NÃO são alteradas: tabelas novas e CREATE OR REPLACE. Reaplicável. Nenhum dado pessoal.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_leitura TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app, balcao_leitura;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.mercado_ref (
  tipo text NOT NULL CHECK (tipo IN ('moeda','cedula')),
  den text NOT NULL CHECK (pg_catalog.char_length(den) BETWEEN 3 AND 60),
  ano integer NOT NULL CHECK (ano BETWEEN 1500 AND 2100),
  conservacao text NOT NULL CHECK (conservacao IN ('FDC','SOB','MBC','BC','R')),
  tema text NOT NULL DEFAULT '' CHECK (tema ~ '^[a-z0-9 |]{0,80}$'),
  baixo_centavos bigint CHECK (baixo_centavos > 0),
  alto_centavos bigint,
  prata_g numeric(8,3) NOT NULL DEFAULT 0 CHECK (prata_g >= 0),
  ouro_g numeric(8,3) NOT NULL DEFAULT 0 CHECK (ouro_g >= 0),
  PRIMARY KEY (tipo, den, ano, conservacao, tema),
  CONSTRAINT mercado_ref_faixa CHECK ((baixo_centavos IS NULL AND alto_centavos IS NULL AND prata_g + ouro_g > 0) OR alto_centavos > baixo_centavos)
);

CREATE TABLE IF NOT EXISTS balcao.metal_cotacao (
  metal text PRIMARY KEY CHECK (metal IN ('prata','ouro')),
  centavos_g numeric(12,2) NOT NULL CHECK (centavos_g > 0),
  cotado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mercado_ref','metal_cotacao'] LOOP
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

-- ---------------------------------------------------------------------------
-- 2. Faixa de mercado de uma peça
-- ---------------------------------------------------------------------------
-- "2.000 RÉIS (estrelas soltas)", "2 mil réis" e "R$ 1" viram "2000 reis" e "1 real".
CREATE OR REPLACE FUNCTION interno.mercado_den(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE WHEN y.t = '1 reais' OR y.t = '1 real' THEN '1 real' ELSE pg_catalog.regexp_replace(y.t, '^(\d+) real$', '\1 reais') END
    FROM (SELECT pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(
                   pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(
                     interno.denominacao_norm(p), '\(.*?\)', ' ', 'g'), '(\d)\.(\d{3})', '\1\2', 'g'), '\s+', ' ', 'g')),
                   '^r\$ ?(\d+)$', '\1 reais'), '^(\d{1,3}) mil reis$', '\1000 reis'), '^1 (centavo|cruzeiro|cruzado)s?$', '1 \1') AS t) y
$f$;

-- Estimativa: {baixo_centavos, alto_centavos|null, metal_centavos|null, metal|null}. NULL quando não há referência segura.
CREATE OR REPLACE FUNCTION interno.mercado_faixa(p_tipo text, p_pais text, p_den text, p_ano integer, p_cons text, p_titulo text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_den text := interno.mercado_den(p_den); v_pais text := interno.denominacao_norm(COALESCE(p_pais, ''));
  v_tit text := interno.denominacao_norm(COALESCE(p_titulo, '')); r record; v_metal bigint; v_nome text; v_baixo bigint;
BEGIN
  IF p_tipo IS NULL OR p_tipo NOT IN ('moeda','cedula') OR v_den IS NULL OR p_ano IS NULL OR p_cons IS NULL THEN RETURN NULL; END IF;
  -- centavo, real e réis também existem em outros países: sem país, só as unidades que são só do Brasil
  IF v_pais !~ '\m(brasil|brazil)\M' AND NOT (v_pais = '' AND v_den ~ '(cruzeiro|cruzado)') THEN RETURN NULL; END IF;
  -- graduada, variante, erro, carimbo, reposição e lote têm preço próprio: sem estimativa
  IF v_tit ~ '(\mngc\M|\mpcgs\M|\mpmg\M|\manacs\M|gradua|certific|revers|bone\M|\merros?\M|anomal|sem (o )?zero|\mmula\M|duplo|dupla|trincad|descentr|deslocad|bifac|reposi|autograf|asterisco|carimb|ensaio|\mprova\M|proof|sobredata|data emendada|variante|bbasil|\mlote\M|polimero|replica|copia|\mfals|furo|furad|solda)' THEN RETURN NULL; END IF;
  SELECT m.* INTO r FROM balcao.mercado_ref m
   WHERE m.tipo = p_tipo AND m.den = v_den AND m.ano = p_ano AND m.conservacao = p_cons AND (m.tema = '' OR v_tit ~ m.tema)
   ORDER BY (m.tema <> '') DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT pg_catalog.round(q.centavos_g * (CASE q.metal WHEN 'prata' THEN r.prata_g ELSE r.ouro_g END))::bigint, q.metal INTO v_metal, v_nome
    FROM balcao.metal_cotacao q
   WHERE q.cotado_em > pg_catalog.clock_timestamp() - interval '7 days' AND (CASE q.metal WHEN 'prata' THEN r.prata_g ELSE r.ouro_g END) > 0
   LIMIT 1;
  IF r.baixo_centavos IS NULL THEN
    IF v_metal IS NULL THEN RETURN NULL; END IF;
    RETURN pg_catalog.jsonb_build_object('baixo_centavos', v_metal, 'alto_centavos', NULL, 'metal_centavos', v_metal, 'metal', v_nome);
  END IF;
  v_baixo := GREATEST(r.baixo_centavos, COALESCE(v_metal, 0));
  RETURN pg_catalog.jsonb_build_object('baixo_centavos', v_baixo, 'alto_centavos', GREATEST(r.alto_centavos, pg_catalog.ceil(v_baixo * 1.25)::bigint),
    'metal_centavos', v_metal, 'metal', v_nome);
END $f$;

-- A estimativa de um anúncio: peça avulsa, não réplica, uma peça, sem certificadora.
CREATE OR REPLACE FUNCTION interno.mercado_anuncio(p_anuncio uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT interno.mercado_faixa(a.tipo, i.pais, i.denominacao, i.ano, i.conservacao, a.titulo)
    FROM balcao.anuncio a JOIN balcao.item i ON i.anuncio_id = a.id
   WHERE a.id = p_anuncio AND a.quantidade = 1 AND a.categoria = 'peca_avulsa' AND NOT a.replica
     AND pg_catalog.btrim(COALESCE(i.certificadora, '')) = ''
     AND (SELECT pg_catalog.count(*) FROM balcao.item j WHERE j.anuncio_id = a.id) = 1
$f$;

-- Preço abaixo do metal (10% ou mais) ou 20% ou mais abaixo do COMEÇO da faixa (nunca do meio: na dúvida, não aponta).
-- Faixa que começa em menos de R$ 20 não gera sinal: moeda comum barata não é achado.
CREATE OR REPLACE FUNCTION interno.mercado_abaixo(p_anuncio uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb := interno.mercado_anuncio(p_anuncio); v_preco bigint; v_baixo bigint; v_metal bigint;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  SELECT a.preco_centavos INTO v_preco FROM balcao.anuncio a WHERE a.id = p_anuncio;
  v_baixo := (v ->> 'baixo_centavos')::bigint; v_metal := (v ->> 'metal_centavos')::bigint;
  IF v_preco IS NULL OR v_baixo < 2000 THEN RETURN NULL; END IF;
  IF v_metal IS NOT NULL AND v_preco <= v_metal * 0.9 THEN
    RETURN pg_catalog.jsonb_build_object('base', 'metal', 'medio_centavos', v_metal, 'n', 0, 'percentual', (100 - pg_catalog.round(v_preco * 100.0 / v_metal))::integer);
  END IF;
  IF v_preco <= v_baixo * 0.8 THEN
    RETURN pg_catalog.jsonb_build_object('base', 'estimativa', 'medio_centavos', v_baixo, 'n', 0, 'percentual', (100 - pg_catalog.round(v_preco * 100.0 / v_baixo))::integer);
  END IF;
  RETURN NULL;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Cotação do metal (só o tick)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.metal_pendente(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados);
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('pendente',
    (SELECT pg_catalog.count(*) FROM balcao.metal_cotacao q WHERE q.cotado_em > pg_catalog.clock_timestamp() - interval '12 hours') < 2));
END $f$;

-- Centavos por grama. Limites largos e salto de no máximo 3x sobre a cotação anterior recente: resposta estranha não entra.
CREATE OR REPLACE FUNCTION api.metal_gravar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados);
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['prata','ouro']) OR interno.num_ok(p_dados -> 'prata', 50, 20000, false) IS NOT TRUE
     OR interno.num_ok(p_dados -> 'ouro', 5000, 1000000, false) IS NOT TRUE THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF EXISTS (SELECT 1 FROM balcao.metal_cotacao q WHERE q.cotado_em > pg_catalog.clock_timestamp() - interval '30 days'
              AND (p_dados ->> q.metal)::numeric NOT BETWEEN q.centavos_g / 3 AND q.centavos_g * 3) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  INSERT INTO balcao.metal_cotacao AS q (metal, centavos_g)
  VALUES ('prata', (p_dados ->> 'prata')::numeric), ('ouro', (p_dados ->> 'ouro')::numeric)
  ON CONFLICT (metal) DO UPDATE SET centavos_g = EXCLUDED.centavos_g, cotado_em = pg_catalog.clock_timestamp();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ok', true));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Termômetro: igual à 0460 + `estimativa` (e país e título, opcionais, para achar a peça certa)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.referencia_preco(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE r record; v_est jsonb; c_minimo constant integer := 5;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','denominacao','ano','conservacao','pais','titulo'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR (p_dados ->> 'tipo') <> ALL (ARRAY['moeda','cedula','selo','medalha','outro'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'denominacao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'denominacao') NOT BETWEEN 1 AND 60
     OR NOT interno.num_ok(p_dados -> 'ano', 1, 2100, true)
     OR pg_catalog.jsonb_typeof(p_dados -> 'conservacao') IS DISTINCT FROM 'string' OR (p_dados ->> 'conservacao') <> ALL (ARRAY['FDC','SOB','MBC','BC','R'])
     OR (p_dados ? 'pais' AND (pg_catalog.jsonb_typeof(p_dados -> 'pais') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'pais') > 60))
     OR (p_dados ? 'titulo' AND (pg_catalog.jsonb_typeof(p_dados -> 'titulo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'titulo') > 160)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO r FROM interno.referencia_amostra(p_dados ->> 'tipo', p_dados ->> 'denominacao', p_dados ->> 'ano', p_dados ->> 'conservacao');
  v_est := interno.mercado_faixa(p_dados ->> 'tipo', p_dados ->> 'pais', p_dados ->> 'denominacao', (p_dados ->> 'ano')::integer,
                                 p_dados ->> 'conservacao', p_dados ->> 'titulo');
  IF r.n < c_minimo THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', false, 'n', r.n, 'minimo', c_minimo, 'estimativa', v_est));
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', true, 'n', r.n, 'minimo', c_minimo, 'estimativa', v_est,
    'menor_centavos', r.menor, 'maior_centavos', r.maior, 'medio_centavos', r.medio,
    'de', interno.iso(pg_catalog.date_trunc('month', r.de, 'America/Sao_Paulo')), 'ate', interno.iso(pg_catalog.date_trunc('month', r.ate, 'America/Sao_Paulo'))));
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Garimpo: iguais às da 0460 + a estimativa quando não há 5 vendas
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.garimpo_abaixo(p_anuncio uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE a record; r record;
BEGIN
  SELECT an.tipo, an.preco_centavos, i.denominacao, i.ano, i.conservacao INTO a
    FROM balcao.anuncio an JOIN balcao.item i ON i.anuncio_id = an.id
   WHERE an.id = p_anuncio AND an.quantidade = 1 AND an.preco_centavos IS NOT NULL AND an.categoria = 'peca_avulsa' AND NOT an.replica
     AND i.denominacao IS NOT NULL AND i.ano IS NOT NULL AND i.conservacao <> 'NAO_INFORMADA'
     AND (SELECT pg_catalog.count(*) FROM balcao.item j WHERE j.anuncio_id = an.id) = 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO r FROM interno.referencia_amostra(a.tipo, a.denominacao, a.ano::text, a.conservacao);
  IF r.n < 5 OR r.medio IS NULL OR r.medio <= 0 THEN RETURN interno.mercado_abaixo(p_anuncio); END IF;  -- 0510
  IF a.preco_centavos > r.medio * 0.8 THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('base', 'vendas', 'medio_centavos', r.medio, 'n', r.n,
    'percentual', (100 - pg_catalog.round(a.preco_centavos * 100.0 / r.medio))::integer);
END $f$;

CREATE OR REPLACE FUNCTION api.garimpo_publicos(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_lim integer := 24; v_itens jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, 60, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  WITH cand AS (
    SELECT x.id, x.numero, x.titulo, x.tipo, x.categoria, x.preco_centavos, x.replica, x.estado, x.dono_id, x.quantidade, x.aprovado_em
      FROM balcao.anuncio x WHERE x.estado = 'ativo' ORDER BY x.aprovado_em DESC, x.id DESC LIMIT 500
  ), ref AS (
    SELECT n.dados_comparacao ->> 'tipo' AS tipo, interno.denominacao_norm(n.dados_comparacao #>> '{item,denominacao}') AS den,
           n.dados_comparacao #>> '{item,ano}' AS ano, n.dados_comparacao #>> '{item,conservacao}' AS cons,
           pg_catalog.count(*)::integer AS n, pg_catalog.round(pg_catalog.avg(n.valor_declarado))::bigint AS medio
      FROM balcao.negociacao n
     WHERE n.estado = 'confirmada' AND n.valor_declarado IS NOT NULL AND n.confirmada_em > pg_catalog.clock_timestamp() - interval '24 months'
       AND (n.dados_comparacao ->> 'amostra_valida') = 'true'
     GROUP BY 1, 2, 3, 4 HAVING pg_catalog.count(*) >= 5
  ), ab AS (
    SELECT c.id, (100 - pg_catalog.round(c.preco_centavos * 100.0 / r.medio))::integer AS pct
      FROM cand c JOIN balcao.item i ON i.anuncio_id = c.id
      JOIN ref r ON r.tipo = c.tipo AND r.den = interno.denominacao_norm(i.denominacao) AND r.ano = i.ano::text AND r.cons = i.conservacao
     WHERE c.categoria = 'peca_avulsa' AND NOT c.replica AND c.quantidade = 1 AND c.preco_centavos IS NOT NULL
       AND i.denominacao IS NOT NULL AND i.ano IS NOT NULL AND i.conservacao <> 'NAO_INFORMADA'
       AND (SELECT pg_catalog.count(*) FROM balcao.item j WHERE j.anuncio_id = c.id) = 1
       AND r.medio > 0 AND c.preco_centavos <= r.medio * 0.8
  ), est AS MATERIALIZED (
    -- sem 5 vendas confirmadas: a faixa de mercado (0510) e o valor do metal. MATERIALIZED: uma conta por anúncio.
    SELECT c.id, interno.mercado_abaixo(c.id) AS j FROM cand c
     WHERE c.categoria = 'peca_avulsa' AND NOT c.replica AND c.quantidade = 1 AND c.preco_centavos IS NOT NULL
       -- peça com 5 vendas daqui (mesmo com preço normal) nunca usa a faixa: valem as vendas, como em garimpo_abaixo
       AND NOT EXISTS (SELECT 1 FROM balcao.item i JOIN ref r ON r.tipo = c.tipo AND r.den = interno.denominacao_norm(i.denominacao)
                        AND r.ano = i.ano::text AND r.cons = i.conservacao WHERE i.anuncio_id = c.id)
  ), sinais AS (
    SELECT c.*, COALESCE(ab.pct, (est.j ->> 'percentual')::integer) AS pct,
           CASE WHEN ab.pct IS NOT NULL THEN 'vendas' ELSE est.j ->> 'base' END AS base,
           CASE WHEN EXISTS (SELECT 1 FROM balcao.anuncio_indicio z WHERE z.anuncio_id = c.id AND z.mostrar) THEN interno.garimpo_indicio(c.id) END AS ind
      FROM cand c LEFT JOIN ab ON ab.id = c.id LEFT JOIN est ON est.id = c.id
  ), lista AS (
    SELECT s.* FROM sinais s
     WHERE (s.ind IS NOT NULL OR s.pct IS NOT NULL) AND interno.anuncio_publico(s.id)
     ORDER BY s.aprovado_em DESC, s.id DESC LIMIT v_lim
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'codigo', '#NUM-' || l.numero, 'titulo', l.titulo, 'tipo', l.tipo, 'categoria', l.categoria, 'preco_centavos', l.preco_centavos,
      'preco_formatado', interno.preco_fmt(l.preco_centavos), 'replica', l.replica, 'estado', l.estado,
      'foto', (SELECT pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura)
                 FROM balcao.foto f WHERE f.anuncio_id = l.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1),
      'vendedor', interno.conta_publica(l.dono_id),
      'garimpo', pg_catalog.jsonb_build_object('variante', l.ind ->> 'texto', 'abaixo_percentual', l.pct, 'base', l.base))
      ORDER BY l.aprovado_em DESC, l.id DESC), '[]'::jsonb) INTO v_itens
    FROM lista l;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

CREATE OR REPLACE FUNCTION api.anuncio_garimpo(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero']) OR NOT interno.num_ok(p_dados -> 'numero', 1, 999999999, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT a.id INTO v_id FROM balcao.anuncio a WHERE a.numero = (p_dados ->> 'numero')::bigint AND a.estado = 'ativo';
  IF v_id IS NULL OR NOT interno.anuncio_publico(v_id) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('indicio', interno.garimpo_indicio(v_id), 'abaixo', interno.garimpo_abaixo(v_id), 'mercado', interno.mercado_anuncio(v_id)));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 6. EXECUTE por assinatura (igual à 0120: também as do balcao_leitura) e retirada das permissões TEMPORÁRIAS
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

REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app, balcao_leitura;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_leitura');
END $$;
