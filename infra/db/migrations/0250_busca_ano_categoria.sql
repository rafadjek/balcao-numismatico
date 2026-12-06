-- 0250 (layout final, 05/12/2026): a busca pública ganha ano_min, ano_max e categoria, para a barra de períodos
-- (Império 1822-1889, República 1889-1942, Cruzeiro 1942-1967, Plano Real 1994-hoje) e o atalho "Lotes".
-- api.anuncios_publicos igual à 0121 + os três filtros. A 0100 a 0242 NÃO são alteradas: só CREATE OR REPLACE.
-- Ano vale por peça (balcao.item.ano): um lote entra se alguma peça cai na faixa. Reaplicável.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_leitura TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_leitura;

SET LOCAL ROLE balcao_leitura;

CREATE OR REPLACE FUNCTION api.anuncios_publicos(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_lim integer := interno.cfg('anuncio_pagina_padrao'); v_max integer := interno.cfg('anuncio_pagina_max'); k text;
  v_q text; v_num bigint; v_tsq tsquery; v_tipo text; v_pais text; v_per text; v_mat text; v_cons text; v_uf text; v_vend uuid;
  v_pmin bigint; v_pmax bigint; v_amin integer; v_amax integer; v_cat text; v_cur_em timestamptz; v_cur_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
  v_where text := $q$a.estado = 'ativo'$q$; v_item text := '';
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['q','tipo','pais','periodo','material','conservacao','uf','vendedor','preco_min','preco_max','ano_min','ano_max','categoria','cursor','limite']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, v_max, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  IF p_dados ? 'q' THEN
    IF NOT interno.txt_ok(p_dados -> 'q', 100) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_q := pg_catalog.btrim(p_dados ->> 'q');
    IF v_q ~* '^#?[[:space:]]*num[[:space:]]*-?[[:space:]]*[0-9]{1,9}[[:space:]]*$' THEN
      v_num := (substring(v_q from '([0-9]{1,9})[[:space:]]*$'))::bigint;
      v_where := v_where || ' AND a.numero = $5';
    ELSE
      v_tsq := pg_catalog.websearch_to_tsquery('pg_catalog.portuguese'::pg_catalog.regconfig, interno.sem_acento(v_q));
      IF v_tsq::text = '' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', '[]'::jsonb, 'proximo_cursor', NULL)); END IF;
      v_where := v_where || ' AND a.busca @@ $6';
    END IF;
  END IF;
  IF p_dados ? 'tipo' THEN
    v_tipo := p_dados ->> 'tipo';
    IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo <> ALL (ARRAY['moeda','cedula','selo','medalha','outro']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND a.tipo = $7';
  END IF;
  IF p_dados ? 'vendedor' THEN
    v_vend := interno.uuid_ou_nulo(p_dados ->> 'vendedor');
    IF pg_catalog.jsonb_typeof(p_dados -> 'vendedor') IS DISTINCT FROM 'string' OR v_vend IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND a.dono_id = $8';
  END IF;
  IF p_dados ? 'preco_min' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_min', 0, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_pmin := (p_dados ->> 'preco_min')::bigint; v_where := v_where || ' AND a.preco_centavos >= $9';
  END IF;
  IF p_dados ? 'preco_max' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_max', 0, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_pmax := (p_dados ->> 'preco_max')::bigint; v_where := v_where || ' AND a.preco_centavos <= $10';
  END IF;
  IF v_pmin IS NOT NULL AND v_pmax IS NOT NULL AND v_pmin > v_pmax THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'uf' THEN
    v_uf := p_dados ->> 'uf';
    IF pg_catalog.jsonb_typeof(p_dados -> 'uf') IS DISTINCT FROM 'string'
       OR v_uf <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND interno.conta_uf(a.dono_id) = $11';
  END IF;
  IF p_dados ? 'pais' THEN
    IF NOT interno.txt_ok(p_dados -> 'pais', 60) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_pais := interno.sem_acento(pg_catalog.btrim(p_dados ->> 'pais')); v_item := v_item || ' AND interno.sem_acento(i.pais) = $12';
  END IF;
  IF p_dados ? 'periodo' THEN
    IF NOT interno.txt_ok(p_dados -> 'periodo', 60) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_per := interno.sem_acento(pg_catalog.btrim(p_dados ->> 'periodo')); v_item := v_item || ' AND interno.sem_acento(i.periodo) = $13';
  END IF;
  IF p_dados ? 'material' THEN
    IF NOT interno.txt_ok(p_dados -> 'material', 60) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_mat := interno.sem_acento(pg_catalog.btrim(p_dados ->> 'material')); v_item := v_item || ' AND interno.sem_acento(i.material) = $14';
  END IF;
  IF p_dados ? 'conservacao' THEN
    v_cons := p_dados ->> 'conservacao';
    IF pg_catalog.jsonb_typeof(p_dados -> 'conservacao') IS DISTINCT FROM 'string' OR v_cons <> ALL (ARRAY['FDC','SOB','MBC','BC','R']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_item := v_item || ' AND i.conservacao = $15';
  END IF;
  IF p_dados ? 'ano_min' THEN
    IF NOT interno.num_ok(p_dados -> 'ano_min', 1, 2100, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_amin := (p_dados ->> 'ano_min')::integer; v_item := v_item || ' AND i.ano >= $16';
  END IF;
  IF p_dados ? 'ano_max' THEN
    IF NOT interno.num_ok(p_dados -> 'ano_max', 1, 2100, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_amax := (p_dados ->> 'ano_max')::integer; v_item := v_item || ' AND i.ano <= $17';
  END IF;
  IF v_amin IS NOT NULL AND v_amax IS NOT NULL AND v_amin > v_amax THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'categoria' THEN
    v_cat := p_dados ->> 'categoria';
    IF pg_catalog.jsonb_typeof(p_dados -> 'categoria') IS DISTINCT FROM 'string' OR v_cat <> ALL (ARRAY['peca_avulsa','lote_colecao','lote']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND a.categoria = $18';
  END IF;
  IF v_item <> '' THEN v_where := v_where || ' AND EXISTS (SELECT 1 FROM balcao.item i WHERE i.anuncio_id = a.id' || v_item || ')'; END IF;
  IF p_dados ? 'cursor' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'cursor') IS DISTINCT FROM 'string' OR (p_dados ->> 'cursor') !~ '^[0-9T:.\-Z]{20,40}\|[0-9a-f-]{36}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    BEGIN
      v_cur_em := pg_catalog.split_part(p_dados ->> 'cursor', '|', 1)::timestamptz; v_cur_id := pg_catalog.split_part(p_dados ->> 'cursor', '|', 2)::uuid;
    EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
    v_where := v_where || ' AND (a.aprovado_em, a.id) < ($3, $4)';
  END IF;
  EXECUTE
    $q$WITH pag AS (
      SELECT a.id, a.numero, a.dono_id, a.titulo, a.tipo, a.categoria, a.preco_centavos, a.replica, a.estado, a.aprovado_em
        FROM balcao.anuncio a WHERE $q$ || v_where || $q$
       ORDER BY a.aprovado_em DESC, a.id DESC LIMIT $1
    ), num AS (
      SELECT p.*, pg_catalog.row_number() OVER (ORDER BY p.aprovado_em DESC, p.id DESC) AS rn FROM pag p
    )
    SELECT pg_catalog.count(*),
           COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'codigo', '#NUM-' || n.numero, 'titulo', n.titulo, 'tipo', n.tipo, 'categoria', n.categoria, 'preco_centavos', n.preco_centavos,
             'preco_formatado', interno.preco_fmt(n.preco_centavos), 'replica', n.replica, 'estado', n.estado,
             'foto', (SELECT pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura)
                        FROM balcao.foto f WHERE f.anuncio_id = n.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1),
             'vendedor', interno.conta_publica(n.dono_id)) ORDER BY n.aprovado_em DESC, n.id DESC) FILTER (WHERE n.rn <= $2), '[]'::jsonb),
           pg_catalog.max(pg_catalog.to_char(n.aprovado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || n.id::text) FILTER (WHERE n.rn = $2)
      FROM num n$q$
    INTO v_cnt, v_itens, v_prox
    USING v_lim + 1, v_lim, v_cur_em, v_cur_id, v_num, v_tsq, v_tipo, v_vend, v_pmin, v_pmax, v_uf, v_pais, v_per, v_mat, v_cons, v_amin, v_amax, v_cat;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

RESET ROLE;

REVOKE ALL ON FUNCTION api.anuncios_publicos(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION api.anuncios_publicos(text, jsonb, jsonb) TO service_role;

REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_leitura;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_leitura');
END $$;
