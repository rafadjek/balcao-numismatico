-- 0480 (07/12/2026): pedido do Rafael: aproveitar o Numista (já usado na loja, portal-das-moedas) no Balcão.
-- Ficha técnica automática da moeda: material, peso e diâmetro (só esses três, como nos anúncios da loja), com "Fonte: Numista"
-- e SEM link para o Numista (pedido do Rafael). Ninguém precisa fazer nada: o tick procura sozinho.
-- 1. balcao.numista_ref: uma ficha por moeda (chave = país | denominação | ano do 1º item), compartilhada por todos os anúncios da
--    mesma moeda para poupar a cota grátis do Numista (2.000 consultas/mês, dividida com a ferramenta da loja). "nao_achado" volta a
--    ser procurado depois de 30 dias; "erro" (Numista fora do ar, resposta estranha) depois de 1 dia.
-- 2. balcao.numista_uso: consultas por dia (Brasília). Teto de 50 por dia; cada moeda reserva 4 (1 busca + até 3 fichas) e o BFF
--    devolve o que não usou. Cota esgotada no Numista (429) fecha o dia.
-- 3. api.numista_pendentes / api.numista_gravar: só o tick (porta interna, sem sessão).
-- 4. api.anuncio_publico: igual à 0120 + a ficha nos dados da peça, só no que o vendedor deixou em branco, e `ficha_numista` com as
--    chaves que vieram do Numista. Só moeda avulsa, não réplica.
-- A 0100 a 0470 NÃO são alteradas: tabelas novas e CREATE OR REPLACE. Reaplicável. Nenhum dado pessoal: só dados de catálogo.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_leitura TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app, balcao_leitura;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.numista_ref (
  chave text PRIMARY KEY CHECK (pg_catalog.char_length(chave) BETWEEN 5 AND 200),
  situacao text NOT NULL CHECK (situacao IN ('achado','nao_achado','erro')),
  numista_id integer CHECK (numista_id > 0),
  material text CHECK (pg_catalog.char_length(material) BETWEEN 1 AND 60),
  peso_g numeric(7,2) CHECK (peso_g > 0),
  diametro_mm numeric(6,2) CHECK (diametro_mm > 0),
  buscado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT numista_ref_achado CHECK ((situacao = 'achado') = (numista_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS balcao.numista_uso (
  dia date PRIMARY KEY,
  consultas integer NOT NULL DEFAULT 0 CHECK (consultas >= 0)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['numista_ref','numista_uso'] LOOP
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
-- 2. Chave da moeda e ficha de um anúncio
-- ---------------------------------------------------------------------------
-- "brasil|1 real|1998": minúsculas, espaços juntados. Sem país, denominação ou ano: NULL (não procura).
CREATE OR REPLACE FUNCTION interno.numista_chave(p_pais text, p_den text, p_ano integer)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE WHEN pg_catalog.btrim(COALESCE(p_pais, '')) = '' OR pg_catalog.btrim(COALESCE(p_den, '')) = '' OR p_ano IS NULL THEN NULL
    ELSE pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(p_pais, '\s+', ' ', 'g'))) || '|'
      || pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(p_den, '\s+', ' ', 'g'))) || '|' || p_ano::text END
$f$;

-- Só o que o vendedor deixou em branco no 1º item. NULL quando não há ficha (ou nada a completar).
CREATE OR REPLACE FUNCTION interno.numista_ficha(p_anuncio uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT NULLIF(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'material', CASE WHEN i.material IS NULL AND NOT i.dados ? 'material' THEN r.material END,
           'peso_g', CASE WHEN i.peso_g IS NULL AND NOT i.dados ? 'peso_g' THEN r.peso_g END,
           'diametro_mm', CASE WHEN i.diametro_mm IS NULL AND NOT i.dados ? 'diametro_mm' THEN r.diametro_mm END)), '{}'::jsonb)
    FROM balcao.anuncio a
    JOIN LATERAL (SELECT x.pais, x.denominacao, x.ano, x.material, x.peso_g, x.diametro_mm, x.dados
                    FROM balcao.item x WHERE x.anuncio_id = a.id ORDER BY x.ordem LIMIT 1) i ON true
    JOIN balcao.numista_ref r ON r.chave = interno.numista_chave(i.pais, i.denominacao, i.ano) AND r.situacao = 'achado'
   WHERE a.id = p_anuncio AND a.tipo = 'moeda' AND a.categoria = 'peca_avulsa' AND NOT a.replica
$f$;

-- ---------------------------------------------------------------------------
-- 3. Tick: moedas a procurar e resultado
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.numista_hoje()
RETURNS date LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT (pg_catalog.clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date $f$;

-- p_dados: limite (1 a 5). Devolve itens [{chave, pais, denominacao, ano}] e já reserva 4 consultas por item no dia.
CREATE OR REPLACE FUNCTION api.numista_pendentes(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_usadas integer; v_vagas integer; v_itens jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite']) OR NOT interno.num_ok(p_dados -> 'limite', 1, 5, true) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT u.consultas INTO v_usadas FROM balcao.numista_uso u WHERE u.dia = interno.numista_hoje();
  v_vagas := LEAST((p_dados ->> 'limite')::integer, (50 - COALESCE(v_usadas, 0)) / 4);
  IF v_vagas <= 0 THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', '[]'::jsonb)); END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('chave', p.chave, 'pais', p.pais, 'denominacao', p.denominacao, 'ano', p.ano)
                  ORDER BY p.aprovado_em DESC), '[]'::jsonb)
    INTO v_itens
    FROM (SELECT * FROM (
            SELECT DISTINCT ON (c.chave) c.chave, c.pais, c.denominacao, c.ano, c.aprovado_em
              FROM (SELECT interno.numista_chave(i.pais, i.denominacao, i.ano) AS chave, pg_catalog.btrim(i.pais) AS pais,
                           pg_catalog.btrim(i.denominacao) AS denominacao, i.ano, a.aprovado_em
                      FROM balcao.anuncio a
                      JOIN LATERAL (SELECT x.pais, x.denominacao, x.ano FROM balcao.item x WHERE x.anuncio_id = a.id ORDER BY x.ordem LIMIT 1) i ON true
                     WHERE a.estado = 'ativo' AND a.tipo = 'moeda' AND a.categoria = 'peca_avulsa' AND NOT a.replica) c
             WHERE c.chave IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM balcao.numista_ref r WHERE r.chave = c.chave
                                  AND (r.situacao = 'achado'
                                       OR (r.situacao = 'nao_achado' AND r.buscado_em > pg_catalog.clock_timestamp() - interval '30 days')
                                       OR (r.situacao = 'erro' AND r.buscado_em > pg_catalog.clock_timestamp() - interval '1 day')))
             ORDER BY c.chave, c.aprovado_em DESC) d
          ORDER BY d.aprovado_em DESC LIMIT v_vagas) p;

  IF pg_catalog.jsonb_array_length(v_itens) > 0 THEN
    INSERT INTO balcao.numista_uso AS u (dia, consultas) VALUES (interno.numista_hoje(), 4 * pg_catalog.jsonb_array_length(v_itens))
    ON CONFLICT (dia) DO UPDATE SET consultas = u.consultas + EXCLUDED.consultas;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- p_dados: chave, situacao ('achado','nao_achado','erro','cota'), consultas (0 a 4, as que o BFF fez de verdade) e, se achado,
-- numista_id, material, peso_g, diametro_mm (os três opcionais, mas ao menos um). 'erro' devolve a reserva e a chave espera 1 dia
-- (uma moeda que sempre falha não gasta a cota nem trava as outras); 'cota' fecha o dia (o Numista disse que acabou).
CREATE OR REPLACE FUNCTION api.numista_gravar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_sit text := p_dados ->> 'situacao'; v_achado boolean;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_achado := v_sit = 'achado';
  IF NOT interno.chaves_ok(p_dados, ARRAY['chave','situacao','consultas','numista_id','material','peso_g','diametro_mm'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'chave') NOT BETWEEN 5 AND 200
     OR pg_catalog.jsonb_typeof(p_dados -> 'situacao') IS DISTINCT FROM 'string' OR v_sit <> ALL (ARRAY['achado','nao_achado','erro','cota'])
     OR NOT interno.num_ok(p_dados -> 'consultas', 0, 4, true)
     OR (v_achado AND NOT interno.num_ok(p_dados -> 'numista_id', 1, 2000000000, true))
     OR (NOT v_achado AND (p_dados ?| ARRAY['numista_id','material','peso_g','diametro_mm']))
     OR (v_achado AND NOT (p_dados ?| ARRAY['material','peso_g','diametro_mm']))
     OR (p_dados ? 'material' AND (pg_catalog.jsonb_typeof(p_dados -> 'material') IS DISTINCT FROM 'string'
          OR pg_catalog.char_length(pg_catalog.btrim(p_dados ->> 'material')) NOT BETWEEN 1 AND 60))
     OR (p_dados ? 'peso_g' AND NOT interno.num_ok(p_dados -> 'peso_g', 0.01, 99999, false))
     OR (p_dados ? 'diametro_mm' AND NOT interno.num_ok(p_dados -> 'diametro_mm', 0.01, 9999, false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;

  IF v_sit IN ('achado','nao_achado','erro') THEN
    INSERT INTO balcao.numista_ref AS r (chave, situacao, numista_id, material, peso_g, diametro_mm, buscado_em)
    VALUES (p_dados ->> 'chave', v_sit, (p_dados ->> 'numista_id')::integer, pg_catalog.btrim(p_dados ->> 'material'),
            pg_catalog.round((p_dados ->> 'peso_g')::numeric, 2), pg_catalog.round((p_dados ->> 'diametro_mm')::numeric, 2), pg_catalog.clock_timestamp())
    ON CONFLICT (chave) DO UPDATE SET situacao = EXCLUDED.situacao, numista_id = EXCLUDED.numista_id, material = EXCLUDED.material,
      peso_g = EXCLUDED.peso_g, diametro_mm = EXCLUDED.diametro_mm, buscado_em = EXCLUDED.buscado_em;
  END IF;

  IF v_sit = 'cota' THEN
    INSERT INTO balcao.numista_uso AS u (dia, consultas) VALUES (interno.numista_hoje(), 50)
    ON CONFLICT (dia) DO UPDATE SET consultas = GREATEST(u.consultas, 50);
  ELSE
    UPDATE balcao.numista_uso SET consultas = GREATEST(consultas - (4 - (p_dados ->> 'consultas')::integer), 0) WHERE dia = interno.numista_hoje();
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ok', true));
END $f$;

GRANT EXECUTE ON FUNCTION interno.numista_ficha(uuid), interno.numista_chave(text, text, integer) TO balcao_leitura;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 4. Página pública do anúncio: igual à 0120 + a ficha do Numista (dono balcao_leitura, como antes)
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_leitura;
CREATE OR REPLACE FUNCTION api.anuncio_publico(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE a record; k text; v_campos jsonb; v_ficha jsonb;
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
  v_ficha := interno.numista_ficha(a.id);
  IF v_ficha IS NOT NULL THEN v_campos := v_campos || v_ficha; END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object(
    'id', a.id, 'codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'descricao', a.descricao, 'tipo', a.tipo, 'categoria', a.categoria, 'preco_centavos', a.preco_centavos,
    'preco_formatado', interno.preco_fmt(a.preco_centavos), 'quantidade', a.quantidade, 'replica', a.replica, 'estado', a.estado,
    'campos_dominio', v_campos,
    'ficha_numista', CASE WHEN v_ficha IS NULL THEN NULL
                          ELSE (SELECT pg_catalog.jsonb_agg(f.k ORDER BY f.k) FROM pg_catalog.jsonb_object_keys(v_ficha) AS f(k)) END,
    'preco_por_peca', CASE WHEN a.preco_centavos IS NOT NULL AND a.quantidade > 1 AND a.preco_centavos / a.quantidade >= 1
                           THEN pg_catalog.jsonb_build_object('centavos', a.preco_centavos / a.quantidade, 'formatado', interno.preco_fmt(a.preco_centavos / a.quantidade), 'rotulo', 'por peça') ELSE NULL END,
    'fotos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura, 'papel', f.papel, 'ordem', f.ordem) ORDER BY f.ordem)
                          FROM balcao.foto f WHERE f.anuncio_id = a.id AND f.estado = 'vinculada'), '[]'::jsonb),
    'publicado_em', interno.iso(a.aprovado_em), 'faixa', CASE WHEN a.estado = 'vendido' THEN 'vendida' ELSE NULL END,
    'vendedor', interno.conta_publica(a.dono_id)));
END $f$;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 5. EXECUTE por assinatura (igual à 0120: também as do balcao_leitura) e retirada das permissões TEMPORÁRIAS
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
