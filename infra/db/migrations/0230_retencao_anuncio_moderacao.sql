-- 0230 (05/12/2026): os dois prazos da spec (seção 9) que ainda não existiam no código. A 0100 a 0220 NÃO são alteradas:
-- tudo aqui é GRANT ou CREATE OR REPLACE. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- O que entra:
--   1. Anúncio removido há 90 dias: interno.limpar_anuncio (0121), a mesma da exclusão da conta. Sem histórico de moderação a linha
--      sai inteira; com histórico só o conteúdo (texto, itens, versões, preços, fotos para a fila do Storage), e a linha fica para a
--      decisão/denúncia não apontar para o nada; quando o histórico sai (item 2), a casca vazia sai também. Caso aberto (denúncia ou
--      contestação) e decisão ainda no prazo de contestação esperam: nem entram no lote.
--   2. Denúncias, contestações, sanções e decisões: 12 meses depois de encerradas. Fica a última decisão sobre um anúncio com conteúdo
--      ou uma conta não excluída (é a base do estado atual dele), e a decisão de sanção ainda guardada (FK) ou contestada.
--   3. api.anuncios_dono (GET /meus-anuncios): igual à 0120, sem os anúncios já limpos (o dono não vê uma casca vazia).
-- A Política de privacidade 2026-12-05 (0220) descreve estes prazos.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 5) e DELETE só para a retenção
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- O BFF (service_role) continua sem acesso às tabelas; só as funções de dono balcao_app, chamadas pelo tick, apagam.
GRANT DELETE ON balcao.denuncia, balcao.contestacao, balcao.sancao, balcao.decisao TO balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Retenção: igual à 0190 mais as seções 0230 no fim
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.retencao_executar()
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp(); r jsonb := '{}'::jsonb; n integer; a record; v_l jsonb; v_lin integer := 0; v_cont integer := 0; v_falha integer := 0;
BEGIN
  DELETE FROM balcao.revelacao_contato WHERE id IN (SELECT id FROM balcao.revelacao_contato WHERE em <= v_agora - interval '6 months' ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('revelacao_contato', n);
  DELETE FROM balcao.notificacao WHERE id IN (SELECT id FROM balcao.notificacao WHERE criada_em <= v_agora - interval '90 days' ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('notificacao', n);
  DELETE FROM balcao.sessao WHERE id IN (SELECT id FROM balcao.sessao WHERE expira_em <= v_agora ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('sessao', n);
  DELETE FROM balcao.limite_evento WHERE id IN (SELECT id FROM balcao.limite_evento WHERE em <= v_agora - interval '2 days' ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('limite_evento', n);
  DELETE FROM balcao.idempotencia WHERE (conta_id, rota, chave) IN (SELECT conta_id, rota, chave FROM balcao.idempotencia WHERE expira_em <= v_agora LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('idempotencia', n);
  UPDATE balcao.exportacao SET dados = NULL WHERE expira_em <= v_agora AND dados IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('exportacao_dados', n);
  -- A linha sem dado fica até o dia passar: é ela que garante "uma por dia".
  DELETE FROM balcao.exportacao WHERE id IN (SELECT id FROM balcao.exportacao WHERE expira_em <= v_agora AND dia < interno.dia_br() - 1 LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('exportacao', n);
  -- Cadastro pendente: 7 dias (a validade). Linha com usuário no Auth é limpa pelo BFF; aqui só as que não guardam mais nada.
  DELETE FROM balcao.cadastro_pendente WHERE id IN (SELECT id FROM balcao.cadastro_pendente WHERE expira_em <= v_agora
      AND (estado IN ('limpo','concluido') OR (estado = 'convidando' AND auth_user_id IS NULL)) LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('cadastro_pendente', n);
  DELETE FROM balcao.evento_seguranca WHERE id IN (SELECT id FROM balcao.evento_seguranca WHERE em <= v_agora - interval '30 days' ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('evento_seguranca', n);
  -- Diário de supressões: 37 dias depois de conferido. A marca "sair" (hash) fica enquanto for necessária.
  DELETE FROM balcao.supressao WHERE id IN (SELECT id FROM balcao.supressao WHERE tipo <> 'sair' AND exportado_em IS NOT NULL AND em <= v_agora - interval '37 days' LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('supressao', n);
  -- Outbox: concluída e cancelada 7 dias; falha e incerta 30 dias. Job pendente (inclusive exclusão) nunca sai por prazo.
  DELETE FROM balcao.outbox WHERE id IN (SELECT id FROM balcao.outbox WHERE (estado IN ('concluida','cancelada') AND encerrada_em <= v_agora - interval '7 days')
      OR (estado IN ('falhou','incerta') AND encerrada_em <= v_agora - interval '30 days') ORDER BY id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('outbox', n);
  -- 0190: motivo do pedido de dado de contato, 12 meses (o mesmo prazo da linha da auditoria a que pertence)
  DELETE FROM balcao.pedido_dado_contato WHERE auditoria_id IN (SELECT auditoria_id FROM balcao.pedido_dado_contato WHERE em <= v_agora - interval '12 months' ORDER BY auditoria_id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('pedido_dado_contato', n);

  -- 0230: anúncio removido há 90 dias. Lote pequeno: cada um trava a conta do dono. Caso aberto fica de fora (não trava a fila).
  FOR a IN SELECT x.id FROM balcao.anuncio x
            WHERE x.estado = 'removido' AND x.removido_em <= v_agora - interval '90 days'
              -- ainda com conteúdo, ou casca vazia que perdeu o histórico (as decisões e denúncias dela já saíram em 12 meses)
              AND (x.conteudo_apagado_em IS NULL OR NOT interno.anuncio_tem_historico(x.id))
              AND NOT interno.anuncio_caso_aberto(x.id)
              -- decisão que ainda pode ser contestada segura a limpeza (prazo configurável até 365 dias: restaurar uma casca vazia falharia)
              AND NOT EXISTS (SELECT 1 FROM balcao.decisao d WHERE d.alvo_tipo = 'anuncio' AND d.alvo_id = x.id AND d.acao IN ('recusar','remover')
                                AND d.em + interno.cfg('contestacao_prazo_dias') * interval '1 day' >= v_agora
                                AND NOT EXISTS (SELECT 1 FROM balcao.contestacao c WHERE c.decisao_id = d.id))
            ORDER BY x.removido_em, x.id LIMIT 100 LOOP
    -- Cada anúncio no seu próprio ponto de retorno: um que falhe não desfaz as outras regras desta retenção.
    BEGIN
      v_l := interno.limpar_anuncio(a.id, CASE WHEN interno.anuncio_tem_historico(a.id) THEN 'conteudo' ELSE 'linha' END, false);
      IF (v_l -> 'corpo' ->> 'linha_apagada')::boolean IS TRUE THEN v_lin := v_lin + 1;
      ELSIF (v_l ->> 'status')::integer = 200 AND (v_l -> 'corpo' ->> 'adiado') IS NULL THEN v_cont := v_cont + 1;
      ELSE v_falha := v_falha + 1; END IF;
    EXCEPTION WHEN OTHERS THEN v_falha := v_falha + 1;
    END;
  END LOOP;
  r := r || pg_catalog.jsonb_build_object('anuncio_linha', v_lin, 'anuncio_conteudo', v_cont, 'anuncio_falha', v_falha);

  -- 0230: moderação, 12 meses depois de encerrada. Contestação e sanção antes da decisão (as duas apontam para ela por FK).
  DELETE FROM balcao.denuncia WHERE id IN (SELECT id FROM balcao.denuncia WHERE estado <> 'aberta' AND encerrada_em <= v_agora - interval '12 months'
      ORDER BY encerrada_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('denuncia', n);
  DELETE FROM balcao.contestacao WHERE id IN (SELECT id FROM balcao.contestacao WHERE estado <> 'aberta' AND COALESCE(decidida_em, prazo_ate) <= v_agora - interval '12 months'
      ORDER BY criada_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('contestacao', n);
  DELETE FROM balcao.sancao WHERE id IN (SELECT id FROM balcao.sancao WHERE encerrada_em IS NOT NULL AND encerrada_em <= v_agora - interval '12 months'
      ORDER BY encerrada_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('sancao', n);
  DELETE FROM balcao.decisao WHERE id IN (
    SELECT d.id FROM balcao.decisao d
     WHERE d.em <= v_agora - interval '12 months'
       AND NOT EXISTS (SELECT 1 FROM balcao.contestacao c WHERE c.decisao_id = d.id)
       AND NOT EXISTS (SELECT 1 FROM balcao.sancao s WHERE s.decisao_id = d.id)
       AND (EXISTS (SELECT 1 FROM balcao.decisao d2 WHERE d2.alvo_tipo = d.alvo_tipo AND d2.alvo_id = d.alvo_id AND (d2.em, d2.id) > (d.em, d.id))
         OR (d.alvo_tipo = 'anuncio' AND NOT EXISTS (SELECT 1 FROM balcao.anuncio x WHERE x.id = d.alvo_id AND x.conteudo_apagado_em IS NULL))
         OR (d.alvo_tipo = 'conta' AND NOT EXISTS (SELECT 1 FROM balcao.conta c WHERE c.id = d.alvo_id AND c.estado <> 'excluida')))
     ORDER BY d.em, d.id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('decisao', n);

  -- Auditoria: a função (dono balcao_auditor) só apaga o que passou do reter_ate, e o gatilho confere de novo.
  r := r || pg_catalog.jsonb_build_object('auditoria', interno.auditoria_expurgar());
  RETURN r;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. GET /meus-anuncios: igual à 0120, sem os anúncios já limpos (conteudo_apagado_em)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.anuncios_dono(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; k text; v_lim integer := interno.cfg('anuncio_pagina_dono_max'); v_estado text; v_cur_em timestamptz; v_cur_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['estado','limite','cursor']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, v_lim, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  ELSE
    v_lim := LEAST(v_lim, 24);
  END IF;
  IF p_dados ? 'estado' THEN
    v_estado := p_dados ->> 'estado';
    IF pg_catalog.jsonb_typeof(p_dados -> 'estado') IS DISTINCT FROM 'string' OR v_estado <> ALL (ARRAY['rascunho','pendente','ativo','recusado','pausado','vendido','removido']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  IF p_dados ? 'cursor' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'cursor') IS DISTINCT FROM 'string' OR (p_dados ->> 'cursor') !~ '^[0-9T:.\-Z]{20,40}\|[0-9a-f-]{36}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    BEGIN
      v_cur_em := pg_catalog.split_part(p_dados ->> 'cursor', '|', 1)::timestamptz; v_cur_id := pg_catalog.split_part(p_dados ->> 'cursor', '|', 2)::uuid;
    EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  END IF;
  WITH base AS (
    SELECT a.id, a.atualizado_em FROM balcao.anuncio a
     WHERE a.dono_id = v_conta AND a.conteudo_apagado_em IS NULL
       AND ((v_estado IS NULL AND a.estado <> 'removido') OR (v_estado IS NOT NULL AND a.estado = v_estado))
     ORDER BY a.atualizado_em DESC, a.id DESC
  ), pag AS (
    SELECT b.id, b.atualizado_em FROM base b WHERE v_cur_em IS NULL OR (b.atualizado_em, b.id) < (v_cur_em, v_cur_id) ORDER BY b.atualizado_em DESC, b.id DESC LIMIT v_lim + 1
  )
  SELECT pg_catalog.count(*), COALESCE(pg_catalog.jsonb_agg(interno.anuncio_dono_json(p.id) ORDER BY p.atualizado_em DESC, p.id DESC) FILTER (WHERE p.rn <= v_lim), '[]'::jsonb),
         pg_catalog.max(pg_catalog.to_char(p.atualizado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || p.id::text) FILTER (WHERE p.rn = v_lim)
    INTO v_cnt, v_itens, v_prox
    FROM (SELECT pg.id, pg.atualizado_em, pg_catalog.row_number() OVER (ORDER BY pg.atualizado_em DESC, pg.id DESC) AS rn FROM pag pg) p;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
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
