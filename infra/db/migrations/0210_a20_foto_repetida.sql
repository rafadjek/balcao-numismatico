-- 0210 (A20, 04/12/2026): mesma foto do mesmo vendedor em dois anúncios abertos é avisada e bloqueada (409 FOTO_REPETIDA).
-- A 0100 a 0200 NÃO são alteradas: tudo aqui é ALTER TABLE ... IF NOT EXISTS ou CREATE OR REPLACE. Reaplicável.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- Calibração: infra/provas/a20-resultado.md. O dHash da 0120 não reconhecia recorte e confundia moedas diferentes no mesmo
-- fundo; a foto passa a guardar a ASSINATURA de packages/foto/src/assinatura.ts: 37 quadros de 512 bits (o inteiro e 36
-- recortes), cada um com o pHash do quadro e o do miolo. Mesma foto = SHA dos pixels igual OU distância <= 56 bits.
-- O que entra:
--   1. balcao.foto.assinatura (bit(512)[]); phash passa a ser o pHash do quadro inteiro (para o aviso entre contas).
--   2. interno.a20_distancia, interno.a20_repetida (mesma conta) e interno.a20_outras_contas (aviso ao moderador).
--   3. api.foto_concluir: recebe `assinatura` (o BFF repassa a do processador) no lugar de `phash`.
--   4. api.anuncio_editar: igual à 0120, mais a conferência ao vincular fotos a um anúncio aberto.
--   5. interno.transicionar: igual à 0130, mais a conferência quando um anúncio vendido/removido volta a ficar aberto.
--   6. api.moderacao_detalhe: igual à 0131, mais `fotos_em_outras_contas` (até 5 códigos; só avisa, nunca bloqueia).
-- Abertos = rascunho, pendente, ativo, recusado e pausado (plano 8). A conta do dono está travada (FOR UPDATE) nos dois pontos.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 8)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

ALTER TABLE balcao.foto ADD COLUMN IF NOT EXISTS assinatura bit(512)[];
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'foto_assinatura_tamanho' AND conrelid = 'balcao.foto'::regclass) THEN
    ALTER TABLE balcao.foto ADD CONSTRAINT foto_assinatura_tamanho CHECK (assinatura IS NULL OR pg_catalog.cardinality(assinatura) = 37);
  END IF;
END $$;
COMMENT ON COLUMN balcao.foto.phash IS 'pHash de 256 bits do quadro inteiro (0210; antes dHash). Aviso entre contas.';
COMMENT ON COLUMN balcao.foto.assinatura IS 'A20: 37 quadros de 512 bits (packages/foto/src/assinatura.ts). Só comparação; nunca sai do banco.';

-- ---------------------------------------------------------------------------
-- 2. Comparação
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.a20_limite() RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = '' AS $f$ SELECT 56 $f$;

-- Igual a distanciaAssinaturas (TS): menor entre "inteiro de A x quadros de B" e "inteiro de B x quadros de A".
CREATE OR REPLACE FUNCTION interno.a20_distancia(p_a bit(512)[], p_b bit(512)[])
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT LEAST(
    (SELECT pg_catalog.min(pg_catalog.bit_count(p_a[1] # q)) FROM pg_catalog.unnest(p_b) q),
    (SELECT pg_catalog.min(pg_catalog.bit_count(p_b[1] # q)) FROM pg_catalog.unnest(p_a) q))::integer
$f$;

-- Código (#NUM-n) do primeiro outro anúncio ABERTO da conta com uma foto igual a alguma de p_fotos; NULL se nenhum.
CREATE OR REPLACE FUNCTION interno.a20_repetida(p_dono uuid, p_anuncio uuid, p_fotos uuid[])
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT '#NUM-' || a.numero
    FROM balcao.foto n
    JOIN balcao.foto o ON o.dono_id = p_dono AND o.estado = 'vinculada' AND o.anuncio_id IS DISTINCT FROM p_anuncio AND o.id <> n.id
    JOIN balcao.anuncio a ON a.id = o.anuncio_id AND a.estado IN ('rascunho','pendente','ativo','recusado','pausado')
   WHERE n.id = ANY (p_fotos) AND n.dono_id = p_dono
     AND (n.sha256 = o.sha256 OR (n.assinatura IS NOT NULL AND o.assinatura IS NOT NULL AND interno.a20_distancia(n.assinatura, o.assinatura) <= interno.a20_limite()))
   ORDER BY a.numero
   LIMIT 1
$f$;

-- Aviso ao moderador: anúncios (fora rascunho) de OUTRAS contas com a mesma foto. Só o quadro inteiro e o SHA, para não varrer
-- os 37 quadros de todas as fotos do site; pega a mesma foto reenviada, recomprimida ou reduzida (não pega recorte).
CREATE OR REPLACE FUNCTION interno.a20_outras_contas(p_anuncio uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(c ORDER BY c), '[]'::jsonb) FROM (
    SELECT DISTINCT '#NUM-' || a.numero AS c
      FROM balcao.foto n
      JOIN balcao.anuncio d ON d.id = n.anuncio_id
      JOIN balcao.foto o ON o.estado = 'vinculada' AND o.dono_id <> d.dono_id
      JOIN balcao.anuncio a ON a.id = o.anuncio_id AND a.estado <> 'rascunho'
     WHERE n.anuncio_id = p_anuncio AND n.estado = 'vinculada'
       AND (n.sha256 = o.sha256 OR (n.assinatura IS NOT NULL AND o.assinatura IS NOT NULL
            AND pg_catalog.bit_count(n.assinatura[1] # o.assinatura[1]) <= interno.a20_limite()))
     ORDER BY c LIMIT 5) x
$f$;

-- ---------------------------------------------------------------------------
-- 3. foto_concluir: assinatura no lugar do phash
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.foto_concluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; k text; f balcao.foto%ROWTYPE; v_sig text; v_arr bit(512)[];
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['foto_id','bytes','largura','altura','sha256','assinatura']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'foto_id');
  v_sig := p_dados ->> 'assinatura';
  IF v_id IS NULL OR NOT interno.num_ok(p_dados -> 'bytes', 1, 8388608, true) OR NOT interno.num_ok(p_dados -> 'largura', 1, 40000, true) OR NOT interno.num_ok(p_dados -> 'altura', 1, 40000, true)
     OR pg_catalog.jsonb_typeof(p_dados -> 'sha256') IS DISTINCT FROM 'string' OR (p_dados ->> 'sha256') !~ '^[0-9a-f]{64}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'assinatura') IS DISTINCT FROM 'string' OR pg_catalog.length(v_sig) <> 37 * 128 OR v_sig !~ '^[0-9a-f]+$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_arr := ARRAY(SELECT ('x' || pg_catalog.substr(v_sig, i * 128 + 1, 128))::bit(512) FROM pg_catalog.generate_series(0, 36) i ORDER BY i);
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO f FROM balcao.foto WHERE id = v_id FOR UPDATE;
  IF NOT FOUND OR f.dono_id <> v_conta THEN
    PERFORM interno.registrar_negado(v_conta, 'foto_concluir', v_id, p_ctx);
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF f.estado <> 'reservada' OR f.reservado_ate <= pg_catalog.clock_timestamp() THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  UPDATE balcao.foto SET estado = 'privada', reservado_ate = NULL, bytes = (p_dados ->> 'bytes')::integer, largura = (p_dados ->> 'largura')::integer,
         altura = (p_dados ->> 'altura')::integer, sha256 = p_dados ->> 'sha256', assinatura = v_arr, phash = pg_catalog.substring(v_arr[1], 1, 256)::bit(256)
   WHERE id = f.id;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('id', f.id, 'largura', (p_dados ->> 'largura')::integer, 'altura', (p_dados ->> 'altura')::integer));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. anuncio_editar (igual à 0120 + A20 ao vincular)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.anuncio_editar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; a balcao.anuncio%ROWTYPE; k text; v_ver integer; v_norm jsonb; v_tipo text; v_cat text; v_tit text; v_desc text;
  v_preco bigint; v_qtd integer; v_rep boolean; v_proc text; v_fotos jsonb; v_sens boolean := false; v_mudou_preco boolean; v_falha jsonb; r jsonb;
  f jsonb; v_atuais jsonb; v_novas jsonb; v_n integer; v_fid uuid; v_decl boolean; v_estado_novo text; v_a20 text;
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
    -- A20 (0210): com a conta já travada, nenhuma foto pode repetir a de outro anúncio aberto da mesma conta.
    IF a.estado IN ('rascunho','pendente','ativo','recusado','pausado') THEN
      v_a20 := interno.a20_repetida(v_conta, a.id, ARRAY(SELECT (x ->> 'id')::uuid FROM pg_catalog.jsonb_array_elements(v_fotos) x));
      IF v_a20 IS NOT NULL THEN RETURN interno.erro(409, 'FOTO_REPETIDA', pg_catalog.jsonb_build_object('anuncio', v_a20)); END IF;
    END IF;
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

-- ---------------------------------------------------------------------------
-- 5. transicionar (igual à 0130 + A20 ao reabrir)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.transicionar(p_anuncio uuid, p_para text, p_papel text, p_ator uuid, p_versao integer, p_opcoes jsonb, p_req text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  o jsonb := COALESCE(p_opcoes, '{}'::jsonb);
  a balcao.anuncio%ROWTYPE; v_dono uuid; v_conta text; v_pausas text[]; v_ctx jsonb; r jsonb; d record;
  v_agora timestamptz := pg_catalog.clock_timestamp();
  v_para text := p_para; v_final text; v_fechar text[]; v_caso uuid; v_acao text; v_restam boolean := false; v_apagou boolean := false; v_dec uuid; v_a20 text;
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

  -- A20 (0210): voltar de vendido/removido para um estado aberto (desfazer venda, restaurar) não pode repetir foto de outro aberto.
  IF a.estado IN ('vendido','removido') AND v_final IN ('rascunho','pendente','ativo','recusado','pausado') THEN
    v_a20 := interno.a20_repetida(a.dono_id, a.id, ARRAY(SELECT x.id FROM balcao.foto x WHERE x.anuncio_id = a.id AND x.estado = 'vinculada'));
    IF v_a20 IS NOT NULL THEN RETURN interno.erro(409, 'FOTO_REPETIDA', pg_catalog.jsonb_build_object('anuncio', v_a20)); END IF;
  END IF;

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
-- 6. moderacao_detalhe (igual à 0131 + fotos_em_outras_contas)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.moderacao_detalhe(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_tipo text := p_dados ->> 'tipo'; v_id uuid; a balcao.anuncio%ROWTYPE; dn balcao.denuncia%ROWTYPE;
  ct balcao.contestacao%ROWTYPE; d balcao.decisao%ROWTYPE; v_dono balcao.conta%ROWTYPE; v_ver integer; v_resumo text; v_dias integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','id']) OR v_id IS NULL OR v_tipo IS NULL OR v_tipo <> ALL (ARRAY['anuncios','denuncias','contestacoes']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF v_tipo = 'anuncios' THEN
    SELECT * INTO a FROM balcao.anuncio WHERE id = v_id AND estado <> 'rascunho';
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO v_dono FROM balcao.conta WHERE id = a.dono_id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'anuncios', 'anuncio', interno.anuncio_dono_json(a.id) - 'procedencia', 'origem', a.origem,
      'dono', pg_catalog.jsonb_build_object('id', v_dono.id, 'nome', COALESCE(v_dono.nome, ''), 'uf', v_dono.uf, 'conta_nova', v_dono.confianca = 'nova'),
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(h.em), 'tipo', 'transicao', 'resumo', COALESCE(h.de, 'novo') || ' > ' || h.para) ORDER BY h.em DESC)
                              FROM (SELECT * FROM balcao.anuncio_evento e WHERE e.anuncio_id = a.id ORDER BY e.em DESC LIMIT 100) h), '[]'::jsonb),
      'historico_preco', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(p.em), 'preco_centavos', p.novo) ORDER BY p.em DESC)
                                    FROM (SELECT * FROM balcao.preco_historico x WHERE x.anuncio_id = a.id ORDER BY x.em DESC LIMIT 100) p), '[]'::jsonb),
      'fotos_em_outras_contas', interno.a20_outras_contas(a.id)));
  ELSIF v_tipo = 'denuncias' THEN
    SELECT * INTO dn FROM balcao.denuncia WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    v_ver := COALESCE(CASE dn.alvo_tipo WHEN 'anuncio' THEN (SELECT x.versao FROM balcao.anuncio x WHERE x.id = dn.alvo_id)
                                          ELSE (SELECT x.versao FROM balcao.conta x WHERE x.id = dn.alvo_id) END, 1);
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'denuncias', 'texto', dn.texto,
      'item', pg_catalog.jsonb_build_object('id', dn.id, 'alvo_tipo', dn.alvo_tipo, 'alvo_id', dn.alvo_id, 'motivo', dn.motivo, 'criada_em', interno.iso(dn.em)),
      'versao', v_ver,
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(x.em), 'tipo', 'denuncia', 'resumo', x.motivo) ORDER BY x.em)
                              FROM balcao.denuncia x WHERE x.alvo_tipo = dn.alvo_tipo AND x.alvo_id = dn.alvo_id), '[]'::jsonb)));
  ELSE
    SELECT * INTO ct FROM balcao.contestacao WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO d FROM balcao.decisao WHERE id = ct.decisao_id;
    v_dias := interno.cfg('contestacao_prazo_dias');
    v_ver := COALESCE(CASE d.alvo_tipo WHEN 'anuncio' THEN (SELECT x.versao FROM balcao.anuncio x WHERE x.id = d.alvo_id)
                                        ELSE (SELECT x.versao FROM balcao.conta x WHERE x.id = d.alvo_id) END, 1);
    v_resumo := CASE d.alvo_tipo WHEN 'conta' THEN 'Conta de ' || COALESCE((SELECT x.nome FROM balcao.conta x WHERE x.id = d.alvo_id), 'pessoa')
                                 ELSE COALESCE((SELECT x.titulo FROM balcao.anuncio x WHERE x.id = d.alvo_id), 'Anúncio removido') END;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'contestacoes',
      'item', pg_catalog.jsonb_build_object('id', ct.id, 'decisao_id', ct.decisao_id, 'texto', COALESCE(ct.texto, ''), 'estado', ct.estado, 'criada_em', interno.iso(ct.criada_em),
                                            'resultado_em', CASE WHEN ct.decidida_em IS NULL THEN NULL ELSE interno.iso(ct.decidida_em) END),
      'decisao', pg_catalog.jsonb_build_object('id', d.id, 'alvo_tipo', d.alvo_tipo, 'alvo_resumo', pg_catalog.left(v_resumo, 200),
                                               'tipo', CASE d.acao WHEN 'recusar' THEN 'recusa' WHEN 'remover' THEN 'remocao' ELSE 'suspensao' END,
                                               'motivo', COALESCE(d.motivo, ''), 'em', interno.iso(d.em), 'contestavel_ate', interno.iso(d.em + v_dias * interval '1 day'), 'contestada', true),
      'decisor_anterior_e_voce', d.moderador_id = v_conta, 'versao', v_ver,
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(h.em), 'tipo', 'decisao', 'resumo', h.acao) ORDER BY h.em)
                              FROM balcao.decisao h WHERE h.alvo_tipo = d.alvo_tipo AND h.alvo_id = d.alvo_id), '[]'::jsonb)));
  END IF;
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 7. Exclusão da conta e retenção já zeram phash ao soltar a foto; a assinatura sai junto (gatilho, sem redefinir as funções)
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_app;
CREATE OR REPLACE FUNCTION interno.a20_limpar_assinatura() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$ BEGIN IF NEW.estado = 'apagar' OR NEW.phash IS NULL THEN NEW.assinatura := NULL; END IF; RETURN NEW; END $f$;
GRANT TRIGGER ON balcao.foto TO balcao_app;   -- só para criar o gatilho (igual à 0121); retirado logo depois
DROP TRIGGER IF EXISTS foto_a20_limpar ON balcao.foto;
CREATE TRIGGER foto_a20_limpar BEFORE UPDATE ON balcao.foto FOR EACH ROW EXECUTE FUNCTION interno.a20_limpar_assinatura();
REVOKE TRIGGER ON balcao.foto FROM balcao_app;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 8. EXECUTE por assinatura (igual à 0200) e retirada das permissões TEMPORÁRIAS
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

REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
END $$;
