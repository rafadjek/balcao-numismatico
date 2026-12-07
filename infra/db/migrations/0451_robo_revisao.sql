-- 0451 (07/12/2026, revisão da 0450):
-- 1. api.robo_meus (igual à 0300): rascunho sai no próprio banco, antes do corte de 10 (antes o BFF tirava depois do corte e quem
--    tinha 10 rascunhos recentes lia "você ainda não tem anúncios").
-- 2. api.robo_reservar (igual à 0450): o espaço das respostas é sorteado de 1 a 3 s (antes 1 s fixo), para não parecer robô.
-- 3. Os rascunhos que o robô deixou antes da 0450 (publicação que falhou) são descartados como o dono faria (interno.transicionar,
--    'removido'): não aparecem em lugar nenhum e não travam as mesmas fotos num anúncio novo.
-- A 0100 a 0450 NÃO são alteradas: só CREATE OR REPLACE de funções e a transição desses rascunhos. Reaplicável. Dado pessoal novo: nenhum.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

CREATE OR REPLACE FUNCTION api.robo_meus(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_conta uuid; v_itens jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT conta_id INTO v_conta FROM balcao.wa_contato WHERE numero_hmac = p_dados ->> 'numero_hmac';
  IF v_conta IS NULL THEN RETURN interno.erro(403, 'NAO_VINCULADO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('codigo', '#NUM-' || a.numero, 'titulo', pg_catalog.left(a.titulo, 80), 'estado', a.estado,
           'preco', interno.preco_fmt(a.preco_centavos)) ORDER BY a.atualizado_em DESC), '[]'::jsonb)
    INTO v_itens
    FROM (SELECT * FROM balcao.anuncio WHERE dono_id = v_conta AND conteudo_apagado_em IS NULL AND estado NOT IN ('removido','rascunho') ORDER BY atualizado_em DESC LIMIT 10) a;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

CREATE OR REPLACE FUNCTION api.robo_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_agora timestamptz := pg_catalog.clock_timestamp(); c balcao.canal%ROWTYPE; v_con text;
  v_ult timestamptz; v_hora integer; v_dia integer; j balcao.wa_envio%ROWTYPE; w balcao.wa_contato%ROWTYPE; v_ok boolean; v_esp integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM interno.wa_limpar();
  SELECT * INTO c FROM balcao.canal WHERE nome = 'whatsapp';
  SELECT estado INTO v_con FROM balcao.wa_conexao WHERE id = 1;
  IF NOT c.ligado THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'canal_desligado', 'espera_s', 60)); END IF;
  IF c.chip_confirmado_em IS NULL THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'chip_nao_confirmado', 'espera_s', 60)); END IF;
  IF v_con IS DISTINCT FROM 'conectado' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'desconectado', 'espera_s', 30)); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.wa_envio.reservar'));   -- um envio por vez: o espaço entre envios vale para todos
  IF EXISTS (SELECT 1 FROM balcao.wa_envio WHERE estado = 'reservado') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'ocupado', 'espera_s', 5));
  END IF;
  -- 0440: resposta com opções sai como 2 mensagens no WhatsApp (o texto e a enquete) e conta 2 no teto do chip.
  SELECT pg_catalog.max(enviado_em), COALESCE(pg_catalog.sum(interno.wa_peso(texto)) FILTER (WHERE enviado_em > v_agora - interval '1 hour'), 0),
         COALESCE(pg_catalog.sum(interno.wa_peso(texto)), 0)
    INTO v_ult, v_hora, v_dia FROM balcao.wa_envio WHERE estado = 'enviado' AND enviado_em > v_agora - interval '24 hours';
  IF v_hora >= interno.cfg('wa_por_hora') OR v_dia >= interno.cfg('wa_por_dia') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'teto', 'espera_s', 300));
  END IF;
  -- Espaço aleatório entre envios (A71): o próximo só sai depois de min + sorteio até max segundos do último.
  v_esp := interno.cfg('wa_espaco_min_s') + pg_catalog.floor(pg_catalog.random() * (GREATEST(interno.cfg('wa_espaco_max_s') - interno.cfg('wa_espaco_min_s'), 0) + 1))::integer;
  -- 0450/0451: resposta e confirmação são a conversa que a pessoa puxou; esperam de 1 a 3 s. O espaço sorteado vale para o resto (alertas, catálogo).
  IF NOT EXISTS (SELECT 1 FROM balcao.wa_envio WHERE estado = 'pendente' AND disponivel_em <= v_agora AND tipo NOT IN ('resposta','confirmacao')) THEN v_esp := 1 + pg_catalog.floor(pg_catalog.random() * 3)::integer; END IF;
  IF v_ult IS NOT NULL AND v_ult + v_esp * interval '1 second' > v_agora THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'espaco', 'espera_s', GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM (v_ult + v_esp * interval '1 second' - v_agora)))::integer)));
  END IF;
  LOOP
    SELECT * INTO j FROM balcao.wa_envio WHERE estado = 'pendente' AND disponivel_em <= v_agora
     ORDER BY CASE tipo WHEN 'confirmacao' THEN 0 WHEN 'resposta' THEN 1 ELSE 2 END, disponivel_em, id LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'motivo', 'vazia', 'espera_s', 5)); END IF;
    SELECT * INTO w FROM balcao.wa_contato WHERE numero_hmac = j.numero_hmac;
    v_ok := FOUND AND (w.sair_em IS NULL OR j.tipo = 'confirmacao');
    IF v_ok AND j.tipo = 'alerta' THEN
      v_ok := EXISTS (SELECT 1 FROM balcao.anuncio a WHERE a.id = j.anuncio_id AND a.estado = 'ativo') AND interno.anuncio_publico(j.anuncio_id)
              AND EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = j.numero_hmac AND tipo = 'alertas' AND saida_em IS NULL)
              AND EXISTS (SELECT 1 FROM balcao.alerta WHERE id = j.alerta_id AND ativo AND whatsapp);
    ELSIF v_ok AND j.tipo = 'catalogo' THEN
      -- catálogo velho não sai (o do dia seguinte já vem): só até 20 h depois de entrar na fila
      v_ok := j.criado_em > v_agora - interval '20 hours'
              AND EXISTS (SELECT 1 FROM balcao.wa_optin WHERE numero_hmac = j.numero_hmac AND tipo = 'catalogo' AND saida_em IS NULL);
    END IF;
    IF NOT v_ok THEN
      UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'CONFERENCIA' WHERE id = j.id;
      CONTINUE;
    END IF;
    UPDATE balcao.wa_envio SET estado = 'reservado', reservado_ate = v_agora + interval '60 seconds', executor = p_dados ->> 'executor', tentativas = tentativas + 1
     WHERE id = j.id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', pg_catalog.jsonb_build_object('id', j.id, 'texto', j.texto,
      'numero_cifra', w.numero_cifra, 'numero_nonce', w.numero_nonce, 'chave_versao', w.chave_versao, 'numero_hmac', w.numero_hmac)));
  END LOOP;
END $f$;

DO $$
DECLARE a record;
BEGIN
  FOR a IN SELECT id, dono_id, versao FROM balcao.anuncio WHERE origem = 'robo' AND estado = 'rascunho' LOOP
    PERFORM interno.transicionar(a.id, 'removido', 'dono', a.dono_id, a.versao, '{}'::jsonb, 'migracao-0451');
  END LOOP;
END $$;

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
