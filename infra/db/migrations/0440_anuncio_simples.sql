-- 0440 (07/12/2026, pedido do Rafael): anunciar só com fotos, título, descrição e preço.
-- O site e o robô não perguntam mais tipo, país nem denominação; a IA os preenche quando reconhece a peça e, sem ela, o tipo sai do
-- título. Por isso interno.anuncio_valido deixa de exigir país e denominação em moeda, cédula e selo (o resto é igual à 0240:
-- título, descrição, declaração, item, fotos mínimas, frente e verso em moeda/cédula/selo e a conferência da IA, A55).
-- Também (mesmo dia): api.robo_responder (igual à 0300) sobe o teto de respostas por número de 20/h e 60/dia para 60/h e 200/dia,
-- porque um anúncio pelo WhatsApp, agora com opções para tocar e Voltar, usa umas 8 respostas. O teto do chip (70% de wa_por_dia
-- para respostas de todos) continua igual: é ele que protege o número de bloqueio.
-- A 0100 a 0430 NÃO são alteradas: só CREATE OR REPLACE de duas funções. Reaplicável. Dado pessoal novo: nenhum.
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
  IF a.tipo IN ('moeda','cedula','selo') AND NOT (
       EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'anverso')
       AND EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'reverso')) THEN RETURN false; END IF;
  IF interno.ia_conferencia_pendente(p_id) THEN RETURN false; END IF;
  RETURN true;
END $f$;

CREATE OR REPLACE FUNCTION api.robo_responder(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; t jsonb; n integer := 0; v_hora integer; v_dia integer; v_todos integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','estado','contexto','textos']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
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
  UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'SUBSTITUIDA' WHERE numero_hmac = v_num AND tipo = 'resposta' AND estado = 'pendente';
  SELECT pg_catalog.count(*) FILTER (WHERE criado_em > pg_catalog.clock_timestamp() - interval '1 hour'), pg_catalog.count(*)
    INTO v_hora, v_dia FROM balcao.wa_envio
   WHERE numero_hmac = v_num AND tipo = 'resposta' AND estado IN ('reservado','enviado','incerto','falhou') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours';
  -- 30% da cota diária do chip fica para os avisos: respostas de todos juntos param em 70% de wa_por_dia.
  SELECT pg_catalog.count(*) INTO v_todos FROM balcao.wa_envio
   WHERE tipo = 'resposta' AND estado IN ('reservado','enviado','incerto','falhou','pendente') AND criado_em > pg_catalog.clock_timestamp() - interval '24 hours';
  FOR t IN SELECT x FROM pg_catalog.jsonb_array_elements(p_dados -> 'textos') x LOOP
    EXIT WHEN v_hora + n >= 60 OR v_dia + n >= 200 OR (v_todos + n) * 10 >= interno.cfg('wa_por_dia') * 7;
    INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto) VALUES (v_num, 'resposta', t #>> '{}');
    n := n + 1;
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
