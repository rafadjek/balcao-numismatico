-- 0241 (M2, 05/12/2026): correções do QA na IA por foto. A 0100 a 0240 NÃO são alteradas: só CREATE OR REPLACE, ALTER condicionado
-- e INSERT ... ON CONFLICT DO NOTHING. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- 1. Abuso da cota grátis (A58). Antes, 'falhou' não contava em limite nenhum: uma conta repetindo foto lisa esgotava a cota do Gemini.
--    Agora:
--    - teto global do dia: conta TODA reserva que chegou a chamar a IA (ok, falhou e reservas ainda abertas, de qualquer idade);
--    - por conta: 10 sucessos (ia_limite_dia_conta, como antes) E 20 falhas (ia_falhas_dia_conta, nova); a reserva aberta recente
--      conta nos dois (assim a corrida de várias abas não passa de nenhum);
--    - não conta em nada só o que não chegou à IA: resultado 'nao_enviado' (sem chave no servidor, foto sem 480 ou com metadados).
--      Canal desligado nem reserva. A pessoa continua vendo "IA indisponível, preencha manualmente" (nada cobrado dos 10 usos).
--    Circuito do canal: só falha técnica (tempo, 429, 5xx, rede). Resposta inválida NÃO entra, porque é provocável pela própria pessoa
--    (foto lisa): contá-la deixaria uma conta derrubar a IA de todos por 15 min; esse abuso já fica preso no limite de falhas da conta.
-- 2. ia_conferir (A55/A62): os campos conferidos saem da própria sugestão guardada (todo campo não vazio); a lista da tela só é validada
--    (formato), nunca decide. Conferir com campos [] registra os campos da sugestão.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas no fim)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Config (igual à 0240 + ia_falhas_dia_conta) e estado 'nao_enviado'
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
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES ('ia_falhas_dia_conta', '20') ON CONFLICT (chave) DO NOTHING;

DO $$
DECLARE v_nome text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'balcao.uso_ia'::regclass AND contype = 'c'
                    AND pg_catalog.pg_get_constraintdef(oid) LIKE '%nao_enviado%') THEN
    FOR v_nome IN SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = 'balcao.uso_ia'::regclass AND contype = 'c'
                     AND pg_catalog.pg_get_constraintdef(oid) LIKE '%falhou%' AND pg_catalog.pg_get_constraintdef(oid) NOT LIKE '%concluido_em%' LOOP
      EXECUTE pg_catalog.format('ALTER TABLE balcao.uso_ia DROP CONSTRAINT %I', v_nome);
    END LOOP;
    ALTER TABLE balcao.uso_ia ADD CONSTRAINT uso_ia_estado_check CHECK (estado IN ('reservado','ok','falhou','nao_enviado'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Contadores
-- ---------------------------------------------------------------------------
-- Chamadas à IA hoje (todas as contas): ok, falhou e reserva aberta de qualquer idade (reserva que não fechou pode ter chegado à IA).
CREATE OR REPLACE FUNCTION interno.ia_chamadas_hoje()
RETURNS integer LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.count(*)::integer FROM balcao.uso_ia u WHERE u.dia = interno.dia_br() AND u.estado IN ('ok','falhou','reservado')
$f$;

-- Falhas da conta hoje (com a reserva aberta recente, como o limite de sucessos da 0240).
CREATE OR REPLACE FUNCTION interno.ia_falhas_hoje(p_conta uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.count(*)::integer FROM balcao.uso_ia u
   WHERE u.dia = interno.dia_br() AND u.conta_id = p_conta
     AND (u.estado = 'falhou' OR (u.estado = 'reservado' AND u.criado_em > pg_catalog.clock_timestamp() - interval '2 minutes'))
$f$;

-- Contador do admin (cota 'ia' da 0160): chamadas do dia contra o teto global.
CREATE OR REPLACE FUNCTION interno.ia_cota_atualizar()
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$
  UPDATE balcao.cota SET usado = interno.ia_chamadas_hoje(), reservado = 0, teto = interno.cfg('ia_teto_dia'),
         medido_em = pg_catalog.clock_timestamp(), fonte = 'uso_ia'
   WHERE recurso = 'ia'
$f$;

-- ---------------------------------------------------------------------------
-- 4. RPCs
-- ---------------------------------------------------------------------------
-- Igual à 0240, com os limites novos: 10 sucessos e 20 falhas por conta; teto global = chamadas à IA do dia.
CREATE OR REPLACE FUNCTION api.ia_reservar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_tipo text := p_dados ->> 'tipo'; v_ver text := p_dados ->> 'consentimento_versao'; v_foto uuid; f balcao.foto%ROWTYPE;
  u jsonb; k balcao.canal%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp(); v_fim timestamptz; v_lim integer; v_teto integer;
  v_lim_falhas integer; v_meus integer; v_id uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, CASE WHEN v_tipo = 'busca' THEN 'ler' ELSE 'publicar' END);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_foto := interno.uuid_ou_nulo(p_dados ->> 'foto_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','foto_id','consentimento_versao']) OR v_foto IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo NOT IN ('anuncio','busca')
     OR pg_catalog.jsonb_typeof(p_dados -> 'consentimento_versao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_ver) NOT BETWEEN 1 AND 40 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  u := interno.consent_ultimo(v_conta, 'ia');
  IF u IS NULL OR u ->> 'acao' <> 'aceitou' OR u ->> 'versao' <> v_ver THEN RETURN interno.erro(409, 'CONSENTIMENTO_NECESSARIO'); END IF;
  SELECT * INTO f FROM balcao.foto WHERE id = v_foto;
  IF NOT FOUND OR f.dono_id <> v_conta OR f.estado NOT IN ('privada','vinculada') THEN
    IF FOUND AND f.dono_id <> v_conta THEN PERFORM interno.registrar_negado(v_conta, 'ia_reservar', v_foto, p_ctx); END IF;
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  SELECT * INTO k FROM balcao.canal WHERE nome = 'ia';
  IF NOT FOUND OR NOT k.ligado OR NOT (k.estado = 'ok' OR (k.estado = 'degradado' AND COALESCE(k.aberto_ate, v_agora) <= v_agora)) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('disponivel', false, 'motivo', 'canal'));
  END IF;
  -- trava da conta (duas abas da mesma pessoa) e trava global (a linha 'ia' da cota), sempre nesta ordem
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  PERFORM 1 FROM balcao.cota WHERE recurso = 'ia' FOR UPDATE;
  v_lim := interno.cfg('ia_limite_dia_conta'); v_teto := interno.cfg('ia_teto_dia'); v_lim_falhas := interno.cfg('ia_falhas_dia_conta');
  v_fim := (pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo';
  v_meus := interno.ia_usos_hoje(v_conta);
  IF v_meus >= v_lim OR interno.ia_falhas_hoje(v_conta) >= v_lim_falhas THEN
    RETURN pg_catalog.jsonb_set(interno.erro_429(v_fim), '{corpo,limite}', '"conta"'::jsonb);
  END IF;
  IF interno.ia_chamadas_hoje() >= v_teto THEN RETURN pg_catalog.jsonb_set(interno.erro_429(v_fim), '{corpo,limite}', '"global"'::jsonb); END IF;
  INSERT INTO balcao.uso_ia (conta_id, dia, tipo, foto_id, criado_em) VALUES (v_conta, interno.dia_br(), v_tipo, v_foto, v_agora) RETURNING id INTO v_id;
  PERFORM interno.ia_cota_atualizar();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('disponivel', true, 'reserva_id', v_id, 'usos_restantes', GREATEST(v_lim - v_meus - 1, 0)));
END $f$;

-- Igual à 0240 + resultado 'nao_enviado' (não chegou à IA: não conta em limite nenhum nem no circuito).
-- 'falhou' (chegou à IA, sem resposta útil) conta no teto global e no limite de falhas da conta; falha técnica conta para o circuito.
CREATE OR REPLACE FUNCTION api.ia_concluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; u balcao.uso_ia%ROWTYPE; v_res text := p_dados ->> 'resultado'; v_sug jsonb := p_dados -> 'sugestao';
  v_tec boolean := false; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'reserva_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['reserva_id','resultado','sugestao','falha_tecnica']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'resultado') IS DISTINCT FROM 'string' OR v_res NOT IN ('ok','falhou','nao_enviado')
     OR (p_dados ? 'falha_tecnica' AND (pg_catalog.jsonb_typeof(p_dados -> 'falha_tecnica') IS DISTINCT FROM 'boolean' OR v_res <> 'falhou'))
     OR (v_sug IS NOT NULL AND (v_res <> 'ok' OR pg_catalog.jsonb_typeof(v_sug) IS DISTINCT FROM 'object' OR pg_catalog.octet_length(v_sug::text) > 16000
         OR NOT interno.chaves_ok(v_sug, ARRAY['tipo','titulo','campos','conservacao','pecas']))) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_tec := (p_dados -> 'falha_tecnica') = 'true'::jsonb;
  SELECT * INTO u FROM balcao.uso_ia WHERE id = v_id AND conta_id = v_conta FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF u.estado <> 'reservado' THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  IF v_res = 'ok' AND u.tipo = 'anuncio' AND v_sug IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  UPDATE balcao.uso_ia SET estado = v_res, concluido_em = v_agora WHERE id = u.id;
  IF v_res = 'ok' AND u.tipo = 'anuncio' AND EXISTS (SELECT 1 FROM balcao.foto x WHERE x.id = u.foto_id AND x.dono_id = v_conta) THEN
    INSERT INTO balcao.sugestao_ia (conta_id, foto_id, sugestao, criado_em) VALUES (v_conta, u.foto_id, v_sug, v_agora);
  END IF;
  IF v_res = 'ok' THEN
    UPDATE balcao.canal SET estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, ultima_checagem = v_agora
     WHERE nome = 'ia' AND ligado AND (estado <> 'ok' OR falhas > 0);
  ELSIF v_tec THEN
    UPDATE balcao.canal SET falhas = falhas + 1, ultima_checagem = v_agora,
           estado = CASE WHEN falhas + 1 >= 5 THEN 'degradado' ELSE estado END,
           aberto_ate = CASE WHEN falhas + 1 >= 5 THEN v_agora + interval '15 minutes' ELSE aberto_ate END,
           erro_codigo = CASE WHEN falhas + 1 >= 5 THEN 'IA_FALHAS' ELSE erro_codigo END
     WHERE nome = 'ia' AND ligado;
  END IF;
  PERFORM interno.ia_cota_atualizar();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', v_res,
    'usos_restantes', GREATEST(interno.cfg('ia_limite_dia_conta') - interno.ia_usos_hoje(v_conta), 0)));
END $f$;

-- Igual à 0240, mas os campos registrados saem da sugestão guardada (todo campo não vazio, na ordem de CAMPOS_IA).
-- `campos` da tela: só o formato é validado (lista de até 8 nomes da lista branca); não escolhe nada.
CREATE OR REPLACE FUNCTION api.ia_conferir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; a balcao.anuncio%ROWTYPE; s jsonb; v_c text; v_val text; v_lista jsonb := '[]'::jsonb; v_campos jsonb := p_dados -> 'campos';
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','campos','conferido','versao']) OR v_id IS NULL OR (p_dados -> 'conferido') IS DISTINCT FROM 'true'::jsonb
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2000000000, true), false)
     OR pg_catalog.jsonb_typeof(v_campos) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_campos) > 8
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_campos) x WHERE pg_catalog.jsonb_typeof(x) IS DISTINCT FROM 'string'
                  OR (x #>> '{}') <> ALL (ARRAY['tipo','titulo','pais','periodo','denominacao','ano','material','conservacao'])) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF interno.anuncio_do_dono(v_conta, v_id, 'ia_conferir', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF a.versao <> (p_dados ->> 'versao')::integer THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  IF a.estado NOT IN ('rascunho','recusado','ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  SELECT x.sugestao INTO s FROM balcao.sugestao_ia x JOIN balcao.foto f ON f.id = x.foto_id
   WHERE x.conta_id = v_conta AND ((f.anuncio_id = a.id AND f.estado = 'vinculada') OR (f.anuncio_id IS NULL AND f.estado = 'privada'))
   ORDER BY (f.anuncio_id IS NOT NULL) DESC, x.criado_em DESC, x.id LIMIT 1;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  FOREACH v_c IN ARRAY ARRAY['tipo','titulo','pais','periodo','denominacao','ano','material','conservacao'] LOOP
    v_val := interno.ia_sugestao_valor(s, v_c);
    IF v_val IS NOT NULL THEN v_lista := v_lista || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('campo', v_c, 'sugerido', v_val)); END IF;
  END LOOP;
  INSERT INTO balcao.conferencia_ia (anuncio_id, campos, conferido_em) VALUES (a.id, v_lista, pg_catalog.clock_timestamp())
  ON CONFLICT (anuncio_id) DO UPDATE SET campos = EXCLUDED.campos, conferido_em = EXCLUDED.conferido_em;
  IF a.origem <> 'ia' THEN UPDATE balcao.anuncio SET origem = 'ia' WHERE id = a.id; END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('aceito', true));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 5. EXECUTE por assinatura (igual à 0240) e retirada das permissões TEMPORÁRIAS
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
