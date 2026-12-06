-- 0420 (06/12/2026, pedido do Rafael): publicação automática, sem fila de aprovação manual.
-- A 0100 a 0410 NÃO são alteradas: só CREATE OR REPLACE e um RENAME guardado. Reaplicável.
--   1. interno.decidir_transicao: o 'sistema' passa a poder levar pendente -> ativo (conta ativa e sem pausa de denúncia,
--      moderação, suspensão ou exclusão). Moderador e admin seguem como antes (checklist).
--   2. interno.transicionar vira um invólucro: a regra antiga passa a se chamar interno.transicionar_regra; quando uma
--      transição termina em 'pendente' (envio do rascunho ou edição sensível), o sistema publica na mesma transação.
--      Se a publicação automática for recusada (pausa de denúncia aberta, por exemplo), o anúncio fica pendente para a moderação.
--      Os gatilhos de alertas (M3), catálogo e Facebook (M4) reagem ao estado 'ativo' como numa aprovação manual.
--   3. Os anúncios que estavam pendentes são publicados agora pelo mesmo caminho.
-- A segurança que continua automática: filtro de contato no texto, foto repetida (A20), limite de anúncios e a pausa
-- automática na 3ª denúncia de contas diferentes (A25/A26).
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Regra de transição (igual à 0120, mais o ramo do sistema em pendente -> ativo)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.decidir_transicao(p_de text, p_para text, p_papel text, p_ator_id text, p_ctx jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS
$f$
DECLARE
  v_par text := COALESCE(p_de, '') || '>' || COALESCE(p_para, '');
  v_ctx jsonb := COALESCE(p_ctx, '{}'::jsonb);
  v_pausas text[] := COALESCE(ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_ctx -> 'pausasAbertas')), '{}'::text[]);
  v_dono text := v_ctx ->> 'donoId';
  v_origem text := v_ctx ->> 'origemPausa';
  v_mod boolean := p_papel IN ('moderador', 'admin');
  v_destino text := p_para;
  v_apagar boolean := false; v_rev boolean := false; v_isenta boolean := false;
  v_f jsonb; v_m jsonb;
  v_agora numeric := (v_ctx ->> 'agora')::numeric; v_vend numeric := (v_ctx ->> 'vendidoEm')::numeric;
  v_dias numeric := (v_ctx ->> 'diasDesfazer')::numeric; v_lim numeric := (v_ctx ->> 'limiteAnuncios')::numeric;
  v_aumenta boolean;
  c_bloq text[] := ARRAY['denuncia','moderador','suspensao','exclusao'];
BEGIN
  IF v_par <> ALL (ARRAY['rascunho>pendente','rascunho>removido','pendente>ativo','pendente>recusado','pendente>rascunho','pendente>removido',
                         'ativo>pausado','ativo>pendente','ativo>vendido','ativo>removido','recusado>rascunho','recusado>ativo','recusado>removido',
                         'pausado>ativo','pausado>pendente','pausado>vendido','pausado>removido','vendido>ativo','vendido>pausado','vendido>removido','removido>ativo']) THEN
    RETURN interno.tr_recusa('TRANSICAO_INVALIDA', 'Transição ' || v_par || ' não existe.');
  END IF;
  IF v_dias IS NULL OR v_lim IS NULL OR (v_ctx ->> 'horasModeradorUnico') IS NULL THEN
    RAISE EXCEPTION 'contexto sem diasDesfazer, horasModeradorUnico ou limiteAnuncios' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_par = 'rascunho>pendente' THEN
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL AND NOT interno.tr_b(v_ctx, 'validacaoCompleta') THEN v_f := interno.tr_recusa('VALIDACAO_INCOMPLETA', 'Faltam campos, fotos ou declarações.'); END IF;
  ELSIF v_par = 'rascunho>removido' THEN
    IF p_papel = 'sistema' THEN
      IF v_ctx ->> 'origemRemocao' IS DISTINCT FROM 'exclusao' THEN v_f := interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Sistema só remove por exclusão.', 403); END IF;
    ELSE
      v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    END IF;
    v_apagar := NOT interno.tr_b(v_ctx, 'temHistorico');
  ELSIF v_par = 'pendente>ativo' AND p_papel = 'sistema' THEN
    -- 0420: publicação automática. Conta ativa e nenhuma pausa de denúncia, moderação, suspensão ou exclusão aberta.
    v_f := interno.tr_conta_ok(v_ctx);
    IF v_f IS NULL AND v_pausas && c_bloq THEN v_f := interno.tr_recusa('PAUSA_BLOQUEIA_APROVACAO', 'Pausa de denúncia, moderação, suspensão ou exclusão aberta.'); END IF;
  ELSIF v_par = 'pendente>ativo' THEN
    v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL AND NOT interno.tr_b(v_ctx, 'checklistOk') THEN v_f := interno.tr_recusa('CHECKLIST_PENDENTE', 'Checklist incompleto.'); END IF;
    IF v_f IS NULL THEN v_f := interno.tr_pausas_aprovacao(v_pausas, v_ctx); END IF;
  ELSIF v_par = 'pendente>recusado' THEN
    v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_exige_motivo(v_ctx); END IF;
  ELSIF v_par IN ('pendente>rascunho', 'recusado>rascunho') THEN
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
  ELSIF v_par IN ('pendente>removido', 'ativo>removido', 'recusado>removido', 'pausado>removido', 'vendido>removido') THEN
    IF p_papel = 'sistema' THEN
      IF v_ctx ->> 'origemRemocao' IS DISTINCT FROM 'exclusao' THEN v_f := interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Sistema só remove por exclusão da conta.', 403); END IF;
    ELSE
      v_f := interno.tr_exige_papel(ARRAY['dono','moderador','admin'], p_papel, p_ator_id, v_dono);
      IF v_f IS NULL AND v_mod THEN v_f := interno.tr_exige_motivo(v_ctx); END IF;
    END IF;
  ELSIF v_par = 'ativo>pausado' THEN
    v_f := interno.tr_exige_motivo(v_ctx);
    IF v_f IS NULL THEN
      IF p_papel = 'dono' THEN
        v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
        IF v_f IS NULL AND v_origem IS DISTINCT FROM 'dono' THEN v_f := interno.tr_recusa('ORIGEM_PAUSA_INVALIDA', 'Dono pausa só com origem dono.'); END IF;
      ELSIF v_mod THEN
        v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
        IF v_f IS NULL AND v_origem IS DISTINCT FROM 'moderador' THEN v_f := interno.tr_recusa('ORIGEM_PAUSA_INVALIDA', 'Moderador pausa com origem moderador.'); END IF;
      ELSIF NOT COALESCE(v_origem IN ('denuncia','inatividade','suspensao','exclusao'), false) THEN
        v_f := interno.tr_recusa('ORIGEM_PAUSA_INVALIDA', 'Origem de pausa do sistema inválida.');
      END IF;
    END IF;
  ELSIF v_par IN ('ativo>pendente', 'pausado>pendente') THEN
    IF p_papel IN ('sistema', 'dono') THEN
      IF p_papel = 'dono' THEN v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono); END IF;
      IF v_f IS NULL AND NOT interno.tr_b(v_ctx, 'edicaoSensivel') THEN v_f := interno.tr_recusa('EDICAO_NAO_SENSIVEL', 'Só edição sensível volta a pendente.'); END IF;
    ELSE
      v_f := interno.tr_recusa('PAPEL_NAO_PERMITIDO', 'Só o dono ou o sistema.', 403);
    END IF;
    IF v_f IS NULL AND p_papel = 'dono' THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
  ELSIF v_par IN ('ativo>vendido', 'pausado>vendido') THEN
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL AND v_pausas && c_bloq THEN v_f := interno.tr_recusa('PAUSA_BLOQUEIA_VENDA', 'Pausa de denúncia, moderador, suspensão ou exclusão.'); END IF;
  ELSIF v_par IN ('recusado>ativo', 'removido>ativo') THEN
    v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL THEN
      IF p_de = 'removido' AND v_ctx ->> 'removidoPor' IS DISTINCT FROM 'moderador' THEN
        v_f := interno.tr_recusa('REMOCAO_NAO_CONTESTAVEL', 'Só remoção por moderação pode ser restaurada.');
      ELSIF NOT interno.tr_b(v_ctx, 'contestacaoProcedente') THEN
        v_f := interno.tr_recusa('CONTESTACAO_NAO_PROCEDENTE', 'Exige contestação procedente.');
      ELSE
        v_m := interno.tr_moderador_diferente(p_ator_id, v_ctx);
        IF (v_m ->> 'ok')::boolean THEN
          v_rev := (v_m ->> 'revisao')::boolean;
          v_f := interno.tr_pausas_aprovacao(v_pausas, v_ctx);
        ELSE
          v_f := v_m;
        END IF;
        v_isenta := true;
      END IF;
    END IF;
  ELSIF v_par = 'pausado>ativo' THEN
    IF p_papel = 'dono' THEN
      v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
      IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
      IF v_f IS NULL AND EXISTS (SELECT 1 FROM pg_catalog.unnest(v_pausas) x WHERE x <> ALL (ARRAY['dono','inatividade'])) THEN
        v_f := interno.tr_recusa('PAUSA_SO_MODERADOR', 'Só o moderador encerra essa pausa.');
      END IF;
      IF v_f IS NULL AND interno.tr_b(v_ctx, 'edicaoSensivelDesdeAprovacao') THEN
        v_f := interno.tr_recusa('EDICAO_SENSIVEL_PENDENTE', 'Edição sensível exige nova aprovação.');
      END IF;
    ELSE
      v_f := interno.tr_exige_papel(ARRAY['moderador','admin'], p_papel, p_ator_id, v_dono);
      IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
      IF v_f IS NULL AND 'exclusao' = ANY (v_pausas) THEN v_f := interno.tr_recusa('PAUSA_EXCLUSAO_BLOQUEIA', 'Só o cancelamento da exclusão encerra essa pausa.'); END IF;
      IF v_f IS NULL AND ('denuncia' = ANY (v_pausas) OR 'moderador' = ANY (v_pausas)) AND NOT interno.tr_b(v_ctx, 'confirmacaoExplicita') THEN
        v_f := interno.tr_recusa('CONFIRMACAO_EXPLICITA_OBRIGATORIA', 'Confirme o encerramento da pausa.');
      END IF;
    END IF;
  ELSE  -- vendido>ativo, vendido>pausado
    v_f := interno.tr_exige_papel(ARRAY['dono'], p_papel, p_ator_id, v_dono);
    IF v_f IS NULL THEN v_f := interno.tr_conta_ok(v_ctx); END IF;
    IF v_f IS NULL THEN
      IF v_agora IS NULL OR v_vend IS NULL OR v_agora - v_vend > v_dias * 86400000 THEN
        v_f := interno.tr_recusa('PRAZO_DESFAZER_EXPIRADO', 'O prazo para desfazer a venda terminou.');
      ELSIF (v_ctx -> 'compradorConfirmou') IS DISTINCT FROM 'false'::jsonb THEN
        v_f := interno.tr_recusa('COMPRADOR_JA_CONFIRMOU', 'O comprador já confirmou a compra.');
      ELSE
        v_destino := CASE WHEN COALESCE(pg_catalog.cardinality(v_pausas), 0) > 0 THEN 'pausado' ELSE 'ativo' END;
        IF v_destino <> p_para THEN v_f := interno.tr_recusa('DESTINO_DIFERENTE_DO_ANTERIOR', 'Desfazer leva a ' || v_destino || '.'); END IF;
      END IF;
    END IF;
  END IF;
  IF v_f IS NOT NULL THEN RETURN v_f; END IF;

  v_aumenta := p_de NOT IN ('ativo', 'pendente') AND v_destino IN ('ativo', 'pendente');
  IF v_aumenta AND NOT v_isenta THEN
    IF COALESCE((v_ctx ->> 'ativosMaisPendentes')::numeric, 0) >= v_lim THEN
      RETURN interno.tr_recusa('LIMITE_ANUNCIOS', 'Limite de anúncios ativos e pendentes.');
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'de', p_de, 'para', v_destino, 'apagarLinha', v_apagar, 'revisaoUnica', v_rev, 'aumentaContagem', v_aumenta);
END $f$;

-- ---------------------------------------------------------------------------
-- 2. transicionar = regra antiga + publicação automática
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'interno' AND p.proname = 'transicionar_regra') THEN
    ALTER FUNCTION interno.transicionar(uuid, text, text, uuid, integer, jsonb, text) RENAME TO transicionar_regra;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION interno.transicionar(p_anuncio uuid, p_para text, p_papel text, p_ator uuid, p_versao integer, p_opcoes jsonb, p_req text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE r jsonb; p jsonb;
BEGIN
  r := interno.transicionar_regra(p_anuncio, p_para, p_papel, p_ator, p_versao, p_opcoes, p_req);
  IF (r ->> 'status')::integer = 200 AND r -> 'corpo' ->> 'estado' = 'pendente' THEN
    p := interno.transicionar_regra(p_anuncio, 'ativo', 'sistema', NULL, NULL, '{"motivo":"publicação automática"}'::jsonb, p_req);
    IF (p ->> 'status')::integer = 200 THEN
      r := pg_catalog.jsonb_set(r, '{corpo}', (r -> 'corpo') || pg_catalog.jsonb_build_object('estado', p -> 'corpo' ->> 'estado', 'versao', (p -> 'corpo' ->> 'versao')::integer, 'publicado_automatico', true));
    END IF;
  END IF;
  RETURN r;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Pendentes de antes da 0420
-- ---------------------------------------------------------------------------
DO $$
DECLARE a record;
BEGIN
  FOR a IN SELECT id FROM balcao.anuncio WHERE estado = 'pendente' ORDER BY enviado_em NULLS LAST, id LOOP
    PERFORM interno.transicionar_regra(a.id, 'ativo', 'sistema', NULL, NULL, '{"motivo":"publicação automática"}'::jsonb, 'migracao-0420');
  END LOOP;
END $$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE por assinatura (igual à 0410) e retirada das permissões TEMPORÁRIAS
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
