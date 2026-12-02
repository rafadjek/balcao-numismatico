-- 0131: o que o contrato v3 pede e a 0130 não tinha (L4B2). A 0130 (e as anteriores) NÃO é alterada: tudo aqui é CREATE OR REPLACE,
-- troca de CHECK (DROP IF EXISTS + ADD) ou objeto novo. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}. RAISE só em erro inesperado (desfaz tudo).
-- O que muda:
--   1. denuncia.alvo_tipo aceita 'conta' (perfil); sancao.encerrada_motivo aceita 'manual'.
--   2. O ciclo de denúncias da conta se encerra a cada decisão sobre a conta (suspender, banir, reintegrar).
--   3. api.midia_conferir: moderação vê as fotos de anúncio que não é rascunho (para analisar).
--   4. Saídas só com os campos do contrato v3: fila (denuncias_no_alvo, sem proprio/prioridade), detalhe (origem; versao da conta quando o alvo
--      não é anúncio; sem proprio/denuncias/estado), decisoes_minhas (sem acao/nota/contestacao_id).
--   5. api.denuncia_criar com alvo 'conta'; 'avaliacao' responde 404 até o L5. api.denuncia_decidir com alvo 'conta'.
--   6. api.sancoes_listar (cursor, filtro ativa/encerrada, sem dizer quem decidiu) e api.sancao_encerrar (encerramento manual).
-- Spec: A22 a A28. Plano: seções 5, 6.1 e 10.1.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 9)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Tabelas: alvo 'conta' na denúncia; encerramento manual da sanção; ciclo da conta
-- ---------------------------------------------------------------------------
ALTER TABLE balcao.denuncia DROP CONSTRAINT IF EXISTS denuncia_alvo_tipo_check;
ALTER TABLE balcao.denuncia ADD CONSTRAINT denuncia_alvo_tipo_check CHECK (alvo_tipo IN ('anuncio','conta'));
ALTER TABLE balcao.sancao DROP CONSTRAINT IF EXISTS sancao_encerrada_motivo_check;
ALTER TABLE balcao.sancao ADD CONSTRAINT sancao_encerrada_motivo_check CHECK (encerrada_motivo IN ('prazo','contestacao','substituida','manual'));

CREATE OR REPLACE FUNCTION interno.tg_decisao_ciclo()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF NEW.alvo_tipo IN ('anuncio','conta') THEN
    UPDATE balcao.denuncia SET estado = 'encerrada', encerrada_em = NEW.em
     WHERE alvo_tipo = NEW.alvo_tipo AND alvo_id = NEW.alvo_id AND estado = 'aberta';
  END IF;
  RETURN NULL;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Mídia: a moderação vê as fotos vinculadas de anúncio que não é rascunho. O campo `dono` do resultado passa a valer "pode ver o
--    original privado" (dono da foto OU moderação); rascunho de outra pessoa continua fechado para todos.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.midia_conferir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_conta uuid; v_ids jsonb; e jsonb; f record; v_pub boolean; v_dono boolean; v_mod boolean; v_ver boolean; v_out jsonb := '[]'::jsonb; v_id uuid;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'ids') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ids := p_dados -> 'ids';
  IF pg_catalog.jsonb_typeof(v_ids) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_ids) NOT BETWEEN 1 AND 24 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR e IN SELECT x FROM pg_catalog.jsonb_array_elements(v_ids) x LOOP
    IF pg_catalog.jsonb_typeof(e) IS DISTINCT FROM 'string' OR interno.uuid_ou_nulo(e #>> '{}') IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v := interno.sessao_resolver(p_sessao_hash, false, ARRAY['normal']);
  v_conta := CASE WHEN v IS NULL THEN NULL ELSE (v ->> 'conta_id')::uuid END;
  v_mod := v IS NOT NULL AND ((v -> 'papeis') ? 'moderador' OR (v -> 'papeis') ? 'admin');
  FOR v_id IN SELECT DISTINCT (x #>> '{}')::uuid FROM pg_catalog.jsonb_array_elements(v_ids) x LOOP
    SELECT fo.id, fo.dono_id, fo.estado, fo.anuncio_id, fo.largura, fo.altura INTO f FROM balcao.foto fo WHERE fo.id = v_id;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_pub := f.estado = 'vinculada' AND f.anuncio_id IS NOT NULL AND interno.anuncio_publico(f.anuncio_id);
    v_dono := v_conta IS NOT NULL AND f.dono_id = v_conta AND f.estado IN ('privada','vinculada','substituida');
    v_ver := v_mod AND f.estado = 'vinculada' AND f.anuncio_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM balcao.anuncio an WHERE an.id = f.anuncio_id AND an.estado <> 'rascunho');
    IF v_conta IS NOT NULL AND f.dono_id <> v_conta AND NOT v_pub AND NOT v_ver THEN PERFORM interno.registrar_negado(v_conta, 'midia_conferir', v_id, p_ctx); END IF;
    IF v_pub OR v_dono OR v_ver THEN
      v_out := v_out || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id', f.id, 'publica', v_pub, 'dono', v_dono OR v_ver, 'largura', f.largura, 'altura', f.altura));
    END IF;
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_out));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Fila e detalhe da moderação com os campos do contrato v3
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
     OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, v_max, true), false))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_lim := COALESCE((p_dados ->> 'limite')::integer, LEAST(20, v_max));
  v_cur := interno.cursor_ler(p_dados ->> 'cursor');
  IF v_cur IS NOT NULL THEN v_ts := (v_cur ->> 'ts')::timestamptz; v_id := (v_cur ->> 'id')::uuid; END IF;

  IF v_tipo = 'anuncios' THEN
    WITH x AS (SELECT a.id, a.numero, a.titulo, a.estado, a.enviado_em FROM balcao.anuncio a
                WHERE a.estado = 'pendente' AND a.enviado_em IS NOT NULL AND (v_ts IS NULL OR (a.enviado_em, a.id) > (v_ts, v_id))
                ORDER BY a.enviado_em, a.id LIMIT v_lim + 1),
         n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.enviado_em, x.id) AS rn FROM x)
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'codigo', '#NUM-' || n.numero, 'titulo', COALESCE(n.titulo, ''), 'estado', n.estado,
             'enviado_em', interno.iso(n.enviado_em),
             'pausas_abertas', COALESCE((SELECT pg_catalog.jsonb_agg(p.origem ORDER BY p.origem) FROM balcao.pausa p WHERE p.anuncio_id = n.id AND p.encerrada_em IS NULL), '[]'::jsonb))
             ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
           pg_catalog.max(interno.cursor_fmt(n.enviado_em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
      INTO v_itens, v_prox, v_cnt FROM n;
  ELSIF v_tipo = 'denuncias' THEN
    WITH x AS (SELECT d.id, d.alvo_tipo, d.alvo_id, d.motivo, d.em FROM balcao.denuncia d
                WHERE d.estado = 'aberta' AND (v_ts IS NULL OR (d.em, d.id) > (v_ts, v_id)) ORDER BY d.em, d.id LIMIT v_lim + 1),
         n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.em, x.id) AS rn FROM x)
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'alvo_tipo', n.alvo_tipo, 'alvo_id', n.alvo_id, 'motivo', n.motivo, 'criada_em', interno.iso(n.em),
             'denuncias_no_alvo', (SELECT pg_catalog.count(DISTINCT z.denunciante_id) FROM balcao.denuncia z WHERE z.alvo_tipo = n.alvo_tipo AND z.alvo_id = n.alvo_id AND z.estado = 'aberta'))
             ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
           pg_catalog.max(interno.cursor_fmt(n.em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
      INTO v_itens, v_prox, v_cnt FROM n;
  ELSE
    WITH x AS (SELECT c.id, c.decisao_id, c.criada_em FROM balcao.contestacao c
                WHERE c.estado = 'aberta' AND (v_ts IS NULL OR (c.criada_em, c.id) > (v_ts, v_id)) ORDER BY c.criada_em, c.id LIMIT v_lim + 1),
         n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.criada_em, x.id) AS rn FROM x)
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'decisao_id', n.decisao_id, 'criada_em', interno.iso(n.criada_em)) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
           pg_catalog.max(interno.cursor_fmt(n.criada_em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
      INTO v_itens, v_prox, v_cnt FROM n;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- GET /moderacao/:tipo/:id. Sem e-mail, telefone nem autor da denúncia. Anúncio em rascunho não aparece (é da pessoa).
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
                                    FROM (SELECT * FROM balcao.preco_historico x WHERE x.anuncio_id = a.id ORDER BY x.em DESC LIMIT 100) p), '[]'::jsonb)));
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

-- ---------------------------------------------------------------------------
-- 5. Denúncia: alvo 'conta' (perfil) no banco; 'avaliacao' só a partir do L5 (404 até lá)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.denuncia_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_alvo uuid; v_tipo text; v_dono uuid; a balcao.anuncio%ROWTYPE; v_id uuid; v_n integer; v_prim timestamptz; v_cont integer; r jsonb;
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
  IF v_tipo = 'avaliacao' THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- avaliação só existe no L5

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

-- POST /moderacao/denuncias/:id/decisao. Alvo 'conta': só resultado (acao 'nenhuma'); a pena é pela rota de sanções, que exige prazo (A28).
CREATE OR REPLACE FUNCTION api.denuncia_decidir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_papel text; v_id uuid; v_res text; v_acao text; v_motivo text; v_ver integer; dn balcao.denuncia%ROWTYPE; a balcao.anuncio%ROWTYPE;
  cn balcao.conta%ROWTYPE; r jsonb; v_corpo jsonb; v_dec uuid; v_req text := p_ctx ->> 'req_id'; v_estado text; v_versao integer;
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

  IF dn.alvo_tipo = 'conta' THEN
    IF v_acao <> 'nenhuma' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[dn.alvo_id, v_conta]) ORDER BY id FOR UPDATE;
    SELECT * INTO cn FROM balcao.conta WHERE id = dn.alvo_id;
    IF NOT FOUND THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
    SELECT * INTO dn FROM balcao.denuncia WHERE id = v_id FOR UPDATE;
    IF dn.estado <> 'aberta' THEN RETURN interno.erro(409, 'JA_DECIDIDO'); END IF;
    IF cn.id = v_conta OR EXISTS (SELECT 1 FROM balcao.denuncia x WHERE x.alvo_tipo = 'conta' AND x.alvo_id = cn.id AND x.denunciante_id = v_conta) THEN
      RETURN interno.erro(403, 'CASO_PROPRIO');
    END IF;
    IF cn.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
    UPDATE balcao.denuncia SET estado = v_res, encerrada_em = COALESCE(encerrada_em, pg_catalog.clock_timestamp()), decidida_por = v_conta,
           decisao_motivo = v_motivo, justificativa = p_dados ->> 'justificativa' WHERE id = dn.id;
    PERFORM interno.auditar(v_conta, v_papel, 'denuncia.decidir', 'conta', cn.id, pg_catalog.jsonb_build_object('estado', 'aberta'),
      pg_catalog.jsonb_build_object('resultado', v_res, 'acao', v_acao, 'motivo', v_motivo), v_req);
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('decisao_id', dn.id, 'estado', cn.estado, 'versao', cn.versao, 'revisao_sem_segundo_moderador', false));
  END IF;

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

-- ---------------------------------------------------------------------------
-- 6. GET /decisoes: só os campos do contrato (a pessoa nunca vê quem decidiu, nem a nota interna)
-- ---------------------------------------------------------------------------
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
           'alvo_resumo', CASE WHEN n.alvo_tipo = 'conta' THEN 'Sua conta' ELSE pg_catalog.left(COALESCE((SELECT x2.titulo FROM balcao.anuncio x2 WHERE x2.id = n.alvo_id), 'Anúncio removido'), 200) END,
           'tipo', CASE n.acao WHEN 'recusar' THEN 'recusa' WHEN 'remover' THEN 'remocao' ELSE 'suspensao' END,
           'motivo', COALESCE(n.motivo, ''), 'em', interno.iso(n.em), 'contestavel_ate', interno.iso(n.em + v_dias * interval '1 day'),
           'contestada', n.cid IS NOT NULL) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(interno.cursor_fmt(n.em, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
    INTO v_itens, v_prox, v_cnt FROM n;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- ---------------------------------------------------------------------------
-- 7. Sanções: lista (moderação) e encerramento manual
-- ---------------------------------------------------------------------------
-- GET /moderacao/sancoes. Sem filtro: ativas e encerradas, da mais recente para a mais antiga. Nunca devolve quem decidiu.
-- Antes de listar, encerra as suspensões vencidas (até 100), para "ativa" nunca mostrar prazo já passado.
CREATE OR REPLACE FUNCTION api.sancoes_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_max integer; v_lim integer; v_cur jsonb; v_ts timestamptz; v_id uuid; v_est text := p_dados ->> 'estado';
  v_itens jsonb; v_prox text; v_cnt integer; y record;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_max := interno.cfg('moderacao_pagina_max');
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite','cursor','estado'])
     OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, v_max, true), false))
     OR (p_dados ? 'cursor' AND interno.cursor_ler(p_dados ->> 'cursor') IS NULL)
     OR (p_dados ? 'estado' AND (pg_catalog.jsonb_typeof(p_dados -> 'estado') IS DISTINCT FROM 'string' OR v_est <> ALL (ARRAY['ativa','encerrada']))) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_lim := COALESCE((p_dados ->> 'limite')::integer, LEAST(20, v_max));
  v_cur := interno.cursor_ler(p_dados ->> 'cursor');
  IF v_cur IS NOT NULL THEN v_ts := (v_cur ->> 'ts')::timestamptz; v_id := (v_cur ->> 'id')::uuid; END IF;
  FOR y IN SELECT conta_id FROM balcao.sancao WHERE tipo = 'suspensao' AND encerrada_em IS NULL AND fim <= pg_catalog.clock_timestamp() ORDER BY fim LIMIT 100 LOOP
    PERFORM interno.sancao_expirar(y.conta_id);
  END LOOP;
  WITH x AS (SELECT s.*, c.nome AS conta_nome, c.versao AS conta_versao FROM balcao.sancao s JOIN balcao.conta c ON c.id = s.conta_id
              WHERE (v_est IS NULL OR (v_est = 'ativa' AND s.encerrada_em IS NULL) OR (v_est = 'encerrada' AND s.encerrada_em IS NOT NULL))
                AND (v_ts IS NULL OR (s.inicio, s.id) < (v_ts, v_id))
              ORDER BY s.inicio DESC, s.id DESC LIMIT v_lim + 1),
       n AS (SELECT x.*, pg_catalog.row_number() OVER (ORDER BY x.inicio DESC, x.id DESC) AS rn FROM x)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'conta_id', n.conta_id, 'conta_nome', pg_catalog.left(COALESCE(n.conta_nome, ''), 60),
           'tipo', CASE n.tipo WHEN 'ban' THEN 'banimento' ELSE n.tipo END, 'motivo', n.motivo, 'inicio', interno.iso(n.inicio),
           'fim', CASE WHEN n.fim IS NULL THEN NULL ELSE interno.iso(n.fim) END,
           'encerrada_em', CASE WHEN n.encerrada_em IS NULL THEN NULL ELSE interno.iso(n.encerrada_em) END, 'encerrada_motivo', n.encerrada_motivo,
           'versao', n.conta_versao) ORDER BY n.rn) FILTER (WHERE n.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(interno.cursor_fmt(n.inicio, n.id)) FILTER (WHERE n.rn = v_lim), pg_catalog.count(*)::integer
    INTO v_itens, v_prox, v_cnt FROM n;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

-- POST /moderacao/sancoes/:id/encerrar. `versao` é a da CONTA (a mesma de GET /moderacao/sancoes). Nunca a própria sanção; banimento e conta admin só admin.
CREATE OR REPLACE FUNCTION api.sancao_encerrar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_papel text; v_id uuid; v_ver integer; s balcao.sancao%ROWTYPE; cn balcao.conta%ROWTYPE; v_versao integer;
  v_req text := p_ctx ->> 'req_id'; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_papel := interno.papel_ator(v_pap);
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','motivo','versao']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'motivo') NOT BETWEEN 5 AND 500
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2000000000, true), false) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ver := (p_dados ->> 'versao')::integer;
  SELECT * INTO s FROM balcao.sancao WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[s.conta_id, v_conta]) ORDER BY id FOR UPDATE;
  PERFORM interno.sancao_expirar(s.conta_id);   -- suspensão já vencida: o sistema a encerrou (JA_DECIDIDO abaixo)
  SELECT * INTO s FROM balcao.sancao WHERE id = v_id FOR UPDATE;
  IF s.encerrada_em IS NOT NULL THEN RETURN interno.erro(409, 'JA_DECIDIDO'); END IF;
  IF s.conta_id = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
  IF (s.tipo = 'ban' OR EXISTS (SELECT 1 FROM balcao.papel WHERE conta_id = s.conta_id AND papel = 'admin')) AND NOT v_pap ? 'admin' THEN
    RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO');   -- banimento só admin; moderador não mexe na sanção de admin
  END IF;
  SELECT * INTO cn FROM balcao.conta WHERE id = s.conta_id;
  IF cn.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  UPDATE balcao.sancao SET encerrada_em = v_agora, encerrada_motivo = 'manual' WHERE id = s.id;
  UPDATE balcao.conta SET estado = 'ativa', versao = versao + 1 WHERE id = cn.id AND estado IN ('suspensa','banida') RETURNING versao INTO v_versao;
  v_versao := COALESCE(v_versao, cn.versao);
  INSERT INTO balcao.decisao (alvo_tipo, alvo_id, afetado_id, moderador_id, acao, motivo, nota, alvo_versao, em)
  VALUES ('conta', cn.id, cn.id, v_conta, 'reintegrar', 'encerramento_manual', p_dados ->> 'motivo', v_versao, v_agora);
  PERFORM interno.notificar(cn.id, 'sancao_encerrada', s.id, '{}'::jsonb, 'sancao-fim:' || s.id::text);
  PERFORM interno.auditar(v_conta, v_papel, 'sancao.encerrar', 'conta', cn.id, pg_catalog.jsonb_build_object('estado', cn.estado, 'tipo', s.tipo, 'versao', cn.versao),
    pg_catalog.jsonb_build_object('estado', 'ativa', 'motivo', 'manual'), v_req);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('sancao_id', s.id, 'tipo', CASE s.tipo WHEN 'ban' THEN 'banimento' ELSE s.tipo END,
    'fim', CASE WHEN s.fim IS NULL THEN NULL ELSE interno.iso(s.fim) END, 'encerrada', true, 'versao', v_versao));
END $f$;

-- ---------------------------------------------------------------------------
-- 8. EXECUTE por assinatura e fechamento (igual à 0130)
-- ---------------------------------------------------------------------------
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
-- 9. Remove as permissões TEMPORÁRIAS. O ADMIN OPTION de quem criou os papéis permanece (limite da 0100).
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
END $$;
