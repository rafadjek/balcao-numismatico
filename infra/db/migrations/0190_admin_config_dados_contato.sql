-- 0190 (L8): as duas últimas RPCs do contrato M1 que faltavam. A 0100 a 0180 NÃO são alteradas:
-- tudo aqui é CREATE OR REPLACE ou INSERT ... ON CONFLICT DO NOTHING. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- O que entra:
--   1. interno.config_valida: igual à 0140, mais 'dados_contato_limite_dia' (padrão 10 por moderador por dia).
--   2. api.config_definir (PATCH /admin/config/:nome): só admin, com reautenticação; só chave que JÁ existe; versão conferida;
--      valor conferido pela mesma regra da tabela; antes/depois na auditoria (nome e números, nada livre).
--   3. api.dados_contato_pedir (POST /moderacao/contas/:id/dados-contato): moderador/admin com reautenticação pede o e-mail
--      (de login) ou o telefone (contato do tipo telefone) de uma conta ligada a um caso (denúncia ou contestação).
--      Nunca de si mesmo nem de caso em que é parte (inclusive a contestação de uma decisão sua). Limite por moderador por dia.
--      Cada pedido vai para a auditoria (alvo = o caso; depois = qual dado e de qual conta) e o MOTIVO vai para
--      balcao.pedido_dado_contato (spec, seção 2: nada de ver e-mail/telefone "sem motivo registrado"). A auditoria não
--      aceita texto livre (regra da 0130), por isso o motivo fica numa tabela própria, só de acréscimo, ligada pela linha da auditoria.
--      O dado sai CIFRADO: só o BFF decifra. O motivo é apagado em 12 meses (interno.retencao_executar, redefinida aqui).

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 5)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Configuração: a função é a mesma da 0140 mais a chave deste lote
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
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES ('dados_contato_limite_dia', '10') ON CONFLICT (chave) DO NOTHING;

-- Motivo de cada pedido de dado de contato (a linha da auditoria diz quem, de quem, qual dado e qual caso).
-- Também é a contagem do limite diário por moderador. Sem UPDATE; DELETE só pela retenção (12 meses, seção 4b).
CREATE TABLE IF NOT EXISTS balcao.pedido_dado_contato (
  auditoria_id uuid PRIMARY KEY,
  moderador_id uuid NOT NULL,
  motivo text NOT NULL CHECK (pg_catalog.char_length(motivo) BETWEEN 5 AND 500),
  em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS pedido_dado_contato_mod ON balcao.pedido_dado_contato (moderador_id, em);
ALTER TABLE balcao.pedido_dado_contato ENABLE ROW LEVEL SECURITY;
ALTER TABLE balcao.pedido_dado_contato FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE balcao.pedido_dado_contato FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app;
DROP POLICY IF EXISTS app_all ON balcao.pedido_dado_contato;
CREATE POLICY app_all ON balcao.pedido_dado_contato FOR ALL TO balcao_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS backup_sel ON balcao.pedido_dado_contato;
CREATE POLICY backup_sel ON balcao.pedido_dado_contato FOR SELECT TO balcao_backup USING (true);
GRANT SELECT ON TABLE balcao.pedido_dado_contato TO balcao_backup;
GRANT SELECT, INSERT, DELETE ON TABLE balcao.pedido_dado_contato TO balcao_app;

-- ---------------------------------------------------------------------------
-- 3. PATCH /admin/config/:nome
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.config_definir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_adm uuid; v_e jsonb; v_pap jsonb; c balcao.config%ROWTYPE; v_nome text := p_dados ->> 'nome'; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['nome','valor','versao']) OR NOT (p_dados ? 'valor')
     OR pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' OR v_nome !~ '^[a-z][a-z0-9_]{1,63}$'
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2147483647, true), false) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO c FROM balcao.config WHERE chave = v_nome FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;   -- só ajusta o que existe: nada de chave nova pela API
  IF c.versao <> (p_dados ->> 'versao')::integer THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  IF NOT interno.config_valida(v_nome, p_dados -> 'valor') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  UPDATE balcao.config SET valor = p_dados -> 'valor', versao = versao + 1, alterada_por = v_adm, alterada_em = v_agora WHERE chave = v_nome;
  PERFORM interno.auditar(v_adm, 'admin', 'config.alterar', 'config', NULL,
    pg_catalog.jsonb_build_object('tipo', v_nome, 'contagem', c.valor, 'versao', c.versao),
    pg_catalog.jsonb_build_object('tipo', v_nome, 'contagem', p_dados -> 'valor', 'versao', c.versao + 1), p_ctx ->> 'req_id');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('nome', v_nome, 'valor', p_dados -> 'valor', 'versao', c.versao + 1));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. POST /moderacao/contas/:id/dados-contato
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.dados_contato_pedir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_mod uuid; v_e jsonb; v_pap jsonb; v_conta uuid; v_caso uuid; v_dado text := p_dados ->> 'dado'; v_origem text; v_parte boolean := false;
  v_lido jsonb; v_feitos integer; v_lim integer; v_agora timestamptz := pg_catalog.clock_timestamp(); v_ini timestamptz; v_fim timestamptz;
  d balcao.denuncia%ROWTYPE; v_aud uuid;
BEGIN
  SELECT * INTO v_mod, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_conta := interno.uuid_ou_nulo(p_dados ->> 'conta_id');
  v_caso := interno.uuid_ou_nulo(p_dados ->> 'caso_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id','caso_id','motivo','dado']) OR v_conta IS NULL OR v_caso IS NULL
     OR v_dado IS NULL OR v_dado <> ALL (ARRAY['email','telefone'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(pg_catalog.btrim(p_dados ->> 'motivo')) NOT BETWEEN 5 AND 500 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF v_conta = v_mod THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;

  -- O caso precisa envolver a conta: denúncia contra ela (perfil, anúncio ou avaliação dela) ou feita por ela; ou contestação dela.
  SELECT * INTO d FROM balcao.denuncia WHERE id = v_caso;
  IF FOUND THEN
    v_origem := 'denuncia';
    IF d.denunciante_id = v_mod
       OR (d.alvo_tipo = 'conta' AND d.alvo_id = v_mod)
       OR (d.alvo_tipo = 'anuncio' AND EXISTS (SELECT 1 FROM balcao.anuncio a WHERE a.id = d.alvo_id AND a.dono_id = v_mod))
       OR (d.alvo_tipo = 'avaliacao' AND EXISTS (SELECT 1 FROM balcao.avaliacao x WHERE x.id = d.alvo_id AND (x.avaliador_id = v_mod OR x.avaliado_id = v_mod))) THEN
      RETURN interno.erro(403, 'CASO_PROPRIO');
    END IF;
    v_parte := d.denunciante_id = v_conta
       OR (d.alvo_tipo = 'conta' AND d.alvo_id = v_conta)
       OR (d.alvo_tipo = 'anuncio' AND EXISTS (SELECT 1 FROM balcao.anuncio a WHERE a.id = d.alvo_id AND a.dono_id = v_conta))
       OR (d.alvo_tipo = 'avaliacao' AND EXISTS (SELECT 1 FROM balcao.avaliacao x WHERE x.id = d.alvo_id AND x.avaliador_id = v_conta));
  ELSE
    SELECT 'contestacao', c.autor_id = v_conta INTO v_origem, v_parte FROM balcao.contestacao c WHERE c.id = v_caso;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    -- quem tomou a decisão contestada (ou é o autor da contestação) é parte do caso
    IF EXISTS (SELECT 1 FROM balcao.contestacao c JOIN balcao.decisao x ON x.id = c.decisao_id
                WHERE c.id = v_caso AND (x.moderador_id = v_mod OR c.autor_id = v_mod)) THEN
      RETURN interno.erro(403, 'CASO_PROPRIO');
    END IF;
  END IF;
  IF NOT v_parte THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;

  -- Limite por moderador por dia (dia de Brasília), contado na própria auditoria.
  v_ini := pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  v_fim := (pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo';
  v_lim := interno.cfg('dados_contato_limite_dia');
  PERFORM 1 FROM balcao.conta WHERE id = v_mod FOR UPDATE;   -- dois pedidos simultâneos do mesmo moderador não passam do limite
  SELECT pg_catalog.count(*) INTO v_feitos FROM balcao.pedido_dado_contato WHERE moderador_id = v_mod AND em >= v_ini;
  IF v_feitos >= v_lim THEN RETURN interno.erro_429(v_fim); END IF;

  IF v_dado = 'email' THEN
    v_lido := interno.email_ler(v_conta);
  ELSE
    v_lido := interno.contato_ler(v_conta);
    IF v_lido IS NOT NULL AND v_lido ->> 'tipo' IS DISTINCT FROM 'telefone' THEN v_lido := NULL; END IF;
  END IF;
  IF v_lido IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;

  v_aud := interno.auditar(v_mod, CASE WHEN v_pap ? 'admin' THEN 'admin' ELSE 'moderador' END, 'conta.dados_contato', v_origem, v_caso,
    NULL, pg_catalog.jsonb_build_object('tipo', v_dado, 'conta_id', v_conta), p_ctx ->> 'req_id');
  INSERT INTO balcao.pedido_dado_contato (auditoria_id, moderador_id, motivo) VALUES (v_aud, v_mod, pg_catalog.btrim(p_dados ->> 'motivo'));
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('dado', v_dado, 'conta_id', v_conta, 'cifrado', v_lido ->> 'cifrado', 'nonce', v_lido ->> 'nonce',
    'versao', (v_lido ->> 'versao')::integer, 'restantes_hoje', GREATEST(v_lim - v_feitos - 1, 0)));
END $f$;

-- ---------------------------------------------------------------------------
-- 4b. Retenção: igual à 0160 mais o motivo do pedido de dado de contato (12 meses)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.retencao_executar()
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp(); r jsonb := '{}'::jsonb; n integer;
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
  -- Auditoria: a função (dono balcao_auditor) só apaga o que passou do reter_ate, e o gatilho confere de novo.
  r := r || pg_catalog.jsonb_build_object('auditoria', interno.auditoria_expurgar());
  RETURN r;
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 5. EXECUTE por assinatura (igual à 0180) e retirada das permissões TEMPORÁRIAS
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
