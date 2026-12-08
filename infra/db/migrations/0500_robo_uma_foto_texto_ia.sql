-- 0500 (08/12/2026, pedido do Rafael depois de testar o anúncio pelo WhatsApp): uma foto só já basta, a IA lê todas as fotos e
-- escreve o texto do anúncio, e o robô avisa "aguarde" enquanto analisa.
-- 1. interno.anuncio_valido (igual à 0440): com 1 foto, ela basta (frente e verso juntos ou lote); com 2 ou mais, frente e verso como antes.
--    anuncio_fotos_min passa a 1 (o admin pode voltar a 2 em config).
-- 2. api.ia_concluir (igual à 0241): a sugestão guardada aceita também 'variante' (Radar de Garimpo, 0460; antes o banco recusava a
--    resposta inteira quando a IA apontava um indício, e o robô tratava como "IA indisponível") e 'texto' (texto do anúncio escrito pela IA).
-- 3. api.robo_responder (igual à 0440): 'manter' opcional; true não cancela a resposta que ainda não saiu (o "aguarde" das fotos).
-- A 0100 a 0490 NÃO são alteradas: só CREATE OR REPLACE de funções e um valor de config. Reaplicável. Dado pessoal novo: nenhum.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

CREATE OR REPLACE FUNCTION interno.anuncio_valido(p_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = '' AS
$f$
DECLARE a balcao.anuncio%ROWTYPE; v_fotos integer;
BEGIN
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF a.titulo IS NULL OR pg_catalog.char_length(pg_catalog.btrim(a.titulo)) < 3 THEN RETURN false; END IF;
  IF a.descricao IS NULL OR pg_catalog.char_length(pg_catalog.btrim(a.descricao)) < 10 THEN RETURN false; END IF;
  IF a.declaracoes_em IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.item WHERE anuncio_id = p_id) THEN RETURN false; END IF;
  SELECT pg_catalog.count(*) INTO v_fotos FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada';
  IF v_fotos < interno.cfg('anuncio_fotos_min') THEN RETURN false; END IF;
  -- 0500: com 1 foto só (frente e verso juntos na mesma foto, ou um lote), a foto única basta; com 2 ou mais, frente e verso.
  IF a.tipo IN ('moeda','cedula','selo') AND v_fotos >= 2 AND NOT (
       EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'anverso')
       AND EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'reverso')) THEN RETURN false; END IF;
  IF interno.ia_conferencia_pendente(p_id) THEN RETURN false; END IF;
  RETURN true;
END $f$;

UPDATE balcao.config SET valor = '1'::jsonb, versao = versao + 1 WHERE chave = 'anuncio_fotos_min' AND valor = '2'::jsonb;

-- Igual à 0241, com 'variante' e 'texto' na sugestão.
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
         OR NOT interno.chaves_ok(v_sug, ARRAY['tipo','titulo','campos','conservacao','pecas','variante','texto']))) THEN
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

-- Igual à 0440, com 'manter'.
CREATE OR REPLACE FUNCTION api.robo_responder(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; t jsonb; n integer := 0; v_hora integer; v_dia integer; v_todos integer; v_peso integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','estado','contexto','textos','manter']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
     OR (p_dados ? 'manter' AND pg_catalog.jsonb_typeof(p_dados -> 'manter') IS DISTINCT FROM 'boolean')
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
  -- recebe no máximo 60 respostas por hora e 200 por dia (0440: anunciar pelo WhatsApp usa ~8 respostas por peça).
  -- 0500: manter = true (fotos chegando em lote, resultado da IA) não cancela o "aguarde" que ainda não saiu.
  IF (p_dados -> 'manter') IS DISTINCT FROM 'true'::jsonb THEN
    UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'SUBSTITUIDA' WHERE numero_hmac = v_num AND tipo = 'resposta' AND estado = 'pendente';
  END IF;
  SELECT COALESCE(pg_catalog.sum(interno.wa_peso(texto)) FILTER (WHERE criado_em > pg_catalog.clock_timestamp() - interval '1 hour'), 0),
         COALESCE(pg_catalog.sum(interno.wa_peso(texto)), 0)
    INTO v_hora, v_dia FROM balcao.wa_envio
   WHERE numero_hmac = v_num AND tipo = 'resposta' AND estado IN ('reservado','enviado','incerto','falhou') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours';
  -- 30% da cota diária do chip fica para os avisos: respostas de todos juntos param em 70% de wa_por_dia.
  SELECT COALESCE(pg_catalog.sum(interno.wa_peso(texto)), 0) INTO v_todos FROM balcao.wa_envio
   WHERE tipo = 'resposta' AND estado IN ('reservado','enviado','incerto','falhou','pendente') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours';
  FOR t IN SELECT x FROM pg_catalog.jsonb_array_elements(p_dados -> 'textos') x LOOP
    v_peso := interno.wa_peso(t #>> '{}');
    EXIT WHEN v_hora + v_peso > 60 OR v_dia + v_peso > 200 OR (v_todos + v_peso) * 10 > interno.cfg('wa_por_dia') * 7;
    INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto) VALUES (v_num, 'resposta', t #>> '{}');
    n := n + 1; v_hora := v_hora + v_peso; v_dia := v_dia + v_peso; v_todos := v_todos + v_peso;
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('enfileiradas', n));
END $f$;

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
