-- 0420 (06/12/2026, pedido do Rafael): publicação automática, sem fila de aprovação manual.
-- A 0100 a 0410 NÃO são alteradas: só CREATE OR REPLACE e um RENAME guardado. Reaplicável.
--   1. interno.decidir_transicao: o 'sistema' passa a poder levar pendente -> ativo (conta ativa e sem pausa de denúncia,
--      moderação, suspensão ou exclusão). Moderador e admin seguem como antes (checklist).
--   2. interno.transicionar vira um invólucro: a regra antiga passa a se chamar interno.transicionar_regra; quando uma
--      transição termina em 'pendente' (envio do rascunho ou edição sensível), o sistema publica na mesma transação.
--      Se a publicação automática for recusada (pausa de denúncia aberta, por exemplo), o anúncio fica pendente para a moderação.
--      Os gatilhos de alertas (M3), catálogo e Facebook (M4) reagem ao estado 'ativo' como numa aprovação manual.
--   3. Os anúncios que estavam pendentes são publicados agora pelo mesmo caminho.
--   4. Chave 'publicacao_automatica' (1 = ligada, padrão; 0 = volta a fila de aprovação manual, freio de emergência
--      contra spam), alterada pelo admin em PATCH /admin/config/publicacao_automatica (com reautenticação e auditoria).
--   5. Termos de uso versão "2026-12-06" (só o item 3 muda: o anúncio aparece ao publicar). Conteúdo em
--      apps/bff/src/textos-legais.ts; aqui só o SHA-256 (teste: tests/verificacao/textos-legais.test.ts).
--      ORDEM NA PRODUÇÃO: publicar o site (que já conhece a versão) ANTES desta migração.
-- A segurança que continua automática: filtro de contato no texto, foto repetida (A20), limite de anúncios e a pausa
-- automática na 3ª denúncia de contas diferentes (A25/A26).
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 0. Configuração (0300 + publicacao_automatica)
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
      WHEN 'wa_por_hora'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'wa_por_dia'            THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'wa_espaco_min_s'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 60
      WHEN 'wa_espaco_max_s'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 120
      WHEN 'wa_alertas_dia'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      WHEN 'wa_entrada_min'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'alertas_max_conta'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      -- 0420: publicação automática (1 ligada, 0 fila manual)
      WHEN 'publicacao_automatica' THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 1
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES ('publicacao_automatica', '1') ON CONFLICT (chave) DO NOTHING;

-- Termos 2026-12-06 (a Política segue na 2026-12-05)
INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256, a_validar_juridicamente) VALUES
  ('termos', '2026-12-06', TIMESTAMPTZ '2026-12-06 00:00:00-03', '95c60f7614340b9347be93f871a610359ae9ecabfbcbd0f5e1c3f09b075aa359', true)
ON CONFLICT (tipo, versao) DO NOTHING;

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
  IF (r ->> 'status')::integer = 200 AND r -> 'corpo' ->> 'estado' = 'pendente'
     AND COALESCE((SELECT (c.valor #>> '{}')::integer FROM balcao.config c WHERE c.chave = 'publicacao_automatica'), 1) = 1 THEN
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
  -- Com o freio ligado (publicacao_automatica = 0) uma reaplicação não esvazia a fila da moderação.
  IF COALESCE((SELECT (c.valor #>> '{}')::integer FROM balcao.config c WHERE c.chave = 'publicacao_automatica'), 1) <> 1 THEN RETURN; END IF;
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
