-- 0200 (achado de 03/12/2026): foto recusada pelo processador (422) segurava a reserva por `foto_reserva_s` (60 s) e ocupava
-- uma das `foto_proc_total` vagas de processamento do site inteiro: 3 recusas seguidas (de contas diferentes) travavam o envio
-- de fotos de todo mundo por 60 s. A 0100 a 0190 NÃO são alteradas: tudo aqui é CREATE OR REPLACE. Reaplicável.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- O que entra:
--   1. api.foto_recusar (só o BFF chama, depois do 422 do processador): a reserva vence na hora (libera a vaga por conta e a
--      global), mas a linha fica e continua contando no limite diário (`foto_limite_dia`, contado por criada_em).
--   2. api.fotos_apagar_listar e api.fotos_apagar_concluir: iguais à 0121, mas a reserva vencida só sai depois de 1 h do
--      vencimento E 24 h da criação. Sem isso, a recusa (ou o envio abandonado) sumiria da conta diária depois de 1 h.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 4)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Recusa: a reserva vence agora; a linha fica para a conta diária
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.foto_recusar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; f balcao.foto%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'id') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO f FROM balcao.foto WHERE id = v_id FOR UPDATE;
  IF NOT FOUND OR f.dono_id <> v_conta THEN
    PERFORM interno.registrar_negado(v_conta, 'foto_recusar', v_id, p_ctx);
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF f.estado <> 'reservada' THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  IF f.reservado_ate > v_agora THEN UPDATE balcao.foto SET reservado_ate = v_agora WHERE id = f.id; END IF;   -- repetir: mesmo resultado
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', f.id, 'estado', 'recusada'));
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Fila do Storage: igual à 0121, com a reserva vencida presa por 24 h desde a criação
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.fotos_apagar_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_lim integer := 50; v_ids jsonb; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'limite') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, 200, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  UPDATE balcao.foto SET estado = 'apagar' WHERE estado = 'privada' AND anuncio_id IS NULL AND criada_em < v_agora - interval '24 hours';
  UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL WHERE estado = 'substituida' AND substituida_em < v_agora - interval '7 days';
  SELECT COALESCE(pg_catalog.jsonb_agg(x.id ORDER BY x.criada_em, x.id), '[]'::jsonb) INTO v_ids
    FROM (SELECT f.id, f.criada_em FROM balcao.foto f
           WHERE f.estado = 'apagar'
              OR (f.estado = 'reservada' AND f.reservado_ate < v_agora - interval '1 hour' AND f.criada_em < v_agora - interval '24 hours')
           ORDER BY f.criada_em, f.id LIMIT v_lim) x;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ids', v_ids));
END $f$;

CREATE OR REPLACE FUNCTION api.fotos_apagar_concluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid; n integer; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'id') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  DELETE FROM balcao.foto WHERE id = v_id
     AND (estado = 'apagar' OR (estado = 'reservada' AND reservado_ate < v_agora - interval '1 hour' AND criada_em < v_agora - interval '24 hours'));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', v_id, 'removida', n > 0));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE por assinatura (igual à 0190) e retirada das permissões TEMPORÁRIAS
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
