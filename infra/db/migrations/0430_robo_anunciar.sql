-- 0430 (06/12/2026, pedido do Rafael): anunciar pelo WhatsApp (opção 6 do robô).
-- A 0100 a 0420 NÃO são alteradas: uma tabela nova, CREATE OR REPLACE de interno.porta_dono (igual à 0120 + o ramo do robô) e 3 RPCs
-- internas. Reaplicável.
--   1. balcao.wa_robo_sessao: sessão CURTA (15 min) de uma conta, aberta pelo BFF para o número vinculado (wa_contato.conta_id) a uma
--      conta ativa. O BFF gera o token, guarda só na memória do pedido e manda o hash; fecha a sessão no fim do mesmo pedido.
--      NÃO é uma linha de balcao.sessao: login, conta, senha, e-mail, privacidade, negociação, moderação e admin (sessao_resolver)
--      nunca a enxergam.
--   2. interno.porta_dono aceita essa sessão SÓ quando quem chama é uma das funções de foto e anúncio (lista fechada, conferida pela
--      pilha de chamadas): foto_reservar, foto_concluir, foto_apagar, foto_recusar, anuncio_criar, anuncio_editar, anuncio_dono,
--      anuncio_acao (só 'enviar'), ia_reservar (só tipo 'anuncio'), ia_concluir e ia_conferir. Os limites da conta (fotos por dia,
--      criações, anúncios ativos, A20, IA) são os mesmos do site, porque as funções são as mesmas.
--   3. api.robo_sessao_abrir / api.robo_sessao_fechar (fechar marca origem 'robo' no anúncio criado, se ainda 'web') e
--      api.robo_conversa (só o estado da conversa: CANCELAR dentro do anúncio não é SAIR).
-- Dado pessoal novo: nenhum. A tabela guarda o hash do token, o HMAC do número (já existente na wa_contato) e o id da conta, por 15 min.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.wa_contato TO balcao_app;   -- temporário (revogado no fim), igual à 0300

-- ---------------------------------------------------------------------------
-- 1. Tabela
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.wa_robo_sessao (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  numero_hmac text NOT NULL REFERENCES balcao.wa_contato (numero_hmac) ON DELETE CASCADE,
  conta_id uuid NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expira_em timestamptz NOT NULL,
  CONSTRAINT wa_robo_sessao_prazo CHECK (expira_em > criada_em AND expira_em <= criada_em + interval '15 minutes')
);
CREATE INDEX IF NOT EXISTS wa_robo_sessao_numero ON balcao.wa_robo_sessao (numero_hmac);
CREATE INDEX IF NOT EXISTS wa_robo_sessao_expira ON balcao.wa_robo_sessao (expira_em);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wa_robo_sessao'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
    EXECUTE pg_catalog.format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE balcao.%I TO balcao_app', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Sessão do robô: quem chama decide se ela vale
-- ---------------------------------------------------------------------------
-- p_pilha = pilha de chamadas (PG_CONTEXT) lida dentro de interno.porta_dono. Vale a função api.* MAIS PRÓXIMA na pilha (a que pediu
-- a porta), reconhecida pela assinatura (text,jsonb,jsonb), que só aparece nas linhas de função, nunca no texto dos comandos SQL
-- (que trazem os nomes dos argumentos). Só o nome é lido: o resto da linha muda com o idioma do servidor. Fora da lista, ou sessão vencida, ou número sem vínculo com a
-- mesma conta ativa: NULL (o chamador responde 401 como para qualquer sessão inválida).
CREATE OR REPLACE FUNCTION interno.robo_sessao_resolver(p_hash text, p_pilha text, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE s balcao.wa_robo_sessao%ROWTYPE; v_fn text;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  SELECT (pg_catalog.regexp_match(t.l, '\mapi\.([a-z_]+)\(text,jsonb,jsonb\)'))[1] INTO v_fn
    FROM pg_catalog.regexp_split_to_table(COALESCE(p_pilha, ''), E'\n') WITH ORDINALITY AS t(l, n)
   WHERE t.n > 1 AND t.l ~ '\mapi\.[a-z_]+\(text,jsonb,jsonb\)'
   ORDER BY t.n LIMIT 1;
  IF v_fn IS NULL THEN RETURN NULL; END IF;
  IF NOT (v_fn = ANY (ARRAY['foto_reservar','foto_concluir','foto_apagar','foto_recusar','anuncio_criar','anuncio_editar','anuncio_dono','ia_concluir','ia_conferir'])
          OR (v_fn = 'anuncio_acao' AND (p_dados -> 'acao') = '"enviar"'::jsonb)
          OR (v_fn = 'ia_reservar' AND (p_dados -> 'tipo') = '"anuncio"'::jsonb)) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO s FROM balcao.wa_robo_sessao WHERE token_hash = p_hash AND expira_em > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.wa_contato w JOIN balcao.conta c ON c.id = w.conta_id
                  WHERE w.numero_hmac = s.numero_hmac AND w.conta_id = s.conta_id AND w.sair_em IS NULL AND c.estado = 'ativa') THEN
    RETURN NULL;
  END IF;
  -- Mesmo formato de interno.sessao_resolver, para interno.exigir_acao (conta ativa, sem papéis, sem reautenticação).
  RETURN pg_catalog.jsonb_build_object(
    'conta_id', s.conta_id, 'auth_user_id', NULL, 'escopo', 'normal', 'estado', 'ativa', 'acesso', 'completo', 'papeis', '[]'::jsonb,
    'reautenticado_ate', NULL, 'criada_em', interno.iso(s.criada_em), 'expira_em', interno.iso(s.expira_em), 'robo', true);
END $f$;

-- Igual à 0120, mais o ramo do robô (só para 'publicar' e 'ler', e só se o hash for de uma sessão do robô).
CREATE OR REPLACE FUNCTION interno.porta_dono(p_sessao_hash text, p_ctx jsonb, p_dados jsonb, p_acao text, OUT p_conta uuid, OUT p_erro jsonb)
RETURNS record LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v jsonb; v_pilha text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN p_erro := interno.erro(400, 'VALIDACAO'); RETURN; END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL AND p_acao IN ('publicar','ler') AND p_sessao_hash ~ '^[0-9a-f]{64}$'
     AND EXISTS (SELECT 1 FROM balcao.wa_robo_sessao WHERE token_hash = p_sessao_hash) THEN
    GET DIAGNOSTICS v_pilha = PG_CONTEXT;
    v := interno.robo_sessao_resolver(p_sessao_hash, v_pilha, p_dados);
  END IF;
  IF v IS NULL THEN p_erro := interno.erro(401, 'NAO_AUTENTICADO'); RETURN; END IF;
  p_erro := interno.exigir_acao(v, p_acao, false);
  IF p_erro IS NULL THEN p_conta := (v ->> 'conta_id')::uuid; END IF;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. RPCs internas (só o BFF, depois de conferir a assinatura da VM)
-- ---------------------------------------------------------------------------
-- Abre a sessão curta para o número vinculado a uma conta ativa. 403 NAO_VINCULADO / CONTA_INATIVA; no máximo 5 abertas por número.
CREATE OR REPLACE FUNCTION api.robo_sessao_abrir(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text; v_conta uuid; v_estado text; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','token_hash']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac') OR NOT interno.wa_num_ok(p_dados, 'token_hash') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_num := p_dados ->> 'numero_hmac';
  SELECT w.conta_id, c.estado INTO v_conta, v_estado
    FROM balcao.wa_contato w LEFT JOIN balcao.conta c ON c.id = w.conta_id
   WHERE w.numero_hmac = v_num AND w.sair_em IS NULL;
  IF v_conta IS NULL THEN RETURN interno.erro(403, 'NAO_VINCULADO'); END IF;
  IF v_estado IS DISTINCT FROM 'ativa' THEN RETURN interno.erro(403, 'CONTA_INATIVA'); END IF;
  DELETE FROM balcao.wa_robo_sessao WHERE expira_em <= v_agora;
  IF (SELECT pg_catalog.count(*) FROM balcao.wa_robo_sessao WHERE numero_hmac = v_num) >= 5 THEN
    RETURN interno.erro_429((SELECT pg_catalog.min(expira_em) FROM balcao.wa_robo_sessao WHERE numero_hmac = v_num));
  END IF;
  INSERT INTO balcao.wa_robo_sessao (token_hash, numero_hmac, conta_id, criada_em, expira_em)
  VALUES (p_dados ->> 'token_hash', v_num, v_conta, v_agora, v_agora + interval '15 minutes') ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('expira_em', interno.iso(v_agora + interval '15 minutes')));
END $f$;

-- Fecha a sessão (fim do pedido). Com anuncio_id: o anúncio criado nesta sessão passa a ter origem 'robo' (se ainda 'web';
-- o que veio da IA continua 'ia', que a moderação usa para comparar com a sugestão).
CREATE OR REPLACE FUNCTION api.robo_sessao_fechar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_conta uuid; v_id uuid;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['token_hash','anuncio_id']) OR NOT interno.wa_num_ok(p_dados, 'token_hash') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'anuncio_id' THEN
    v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
    IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END IF;
  DELETE FROM balcao.wa_robo_sessao WHERE token_hash = p_dados ->> 'token_hash' RETURNING conta_id INTO v_conta;
  IF v_conta IS NOT NULL AND v_id IS NOT NULL THEN
    UPDATE balcao.anuncio SET origem = 'robo' WHERE id = v_id AND dono_id = v_conta AND origem = 'web';
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('fechada', v_conta IS NOT NULL));
END $f$;

-- Só o ponto da conversa do número (sem contexto e sem gravar nada): o BFF pergunta antes de tratar CANCELAR.
CREATE OR REPLACE FUNCTION api.robo_conversa(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_est text;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT estado INTO v_est FROM balcao.wa_sessao WHERE numero_hmac = p_dados ->> 'numero_hmac' AND expira_em > pg_catalog.clock_timestamp();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', COALESCE(v_est, 'inicio')));
END $f$;

REVOKE REFERENCES ON TABLE balcao.wa_contato FROM balcao_app;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE por assinatura (igual à 0420) e retirada das permissões TEMPORÁRIAS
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
