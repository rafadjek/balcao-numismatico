-- 0161: o que o BFF precisa para ligar privacidade e operação (L6B2). A 0100 a 0160 NÃO são alteradas: só objetos novos e CREATE OR REPLACE.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui. Reaplicável.
-- Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}.
-- O que entra:
--   1. nonce_interno + api.nonce_usar: o valor único das chamadas internas assinadas (/interno/*) fica no banco, não na memória
--      de uma instância (o Worker não guarda estado entre requisições). Vida de 10 min (o BFF recusa horário com mais de 60 s).
--   2. interno.exportacao_montar no formato do contrato (Exportacao): anúncios como anuncio_dono_json (sem procedência),
--      interesses por código, avaliações feitas e recebidas numa lista só (a recebida sai SEM comentário: é texto de terceiro).
--      O blob continua SEM e-mail e SEM telefone (nem cifrados): o BFF completa o perfil na leitura, com a sessão do dono.
--   3. api.outbox_reservar com filtro opcional `canais`: cada executor (BFF, robô) só reserva os jobs que sabe fazer.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Valor único das chamadas internas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.nonce_interno (
  nonce_hash text PRIMARY KEY CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  expira_em timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS nonce_interno_expira ON balcao.nonce_interno (expira_em);

ALTER TABLE balcao.nonce_interno ENABLE ROW LEVEL SECURITY;
ALTER TABLE balcao.nonce_interno FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE balcao.nonce_interno FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app;
DROP POLICY IF EXISTS app_all ON balcao.nonce_interno;
CREATE POLICY app_all ON balcao.nonce_interno FOR ALL TO balcao_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS backup_sel ON balcao.nonce_interno;
CREATE POLICY backup_sel ON balcao.nonce_interno FOR SELECT TO balcao_backup USING (true);
GRANT SELECT ON TABLE balcao.nonce_interno TO balcao_backup;
GRANT SELECT, INSERT, DELETE ON balcao.nonce_interno TO balcao_app;

-- 201 = gasto agora; 409 = já usado. Limpa até 200 vencidos por chamada (a tabela não cresce sem limite).
CREATE OR REPLACE FUNCTION api.nonce_usar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_agora timestamptz := pg_catalog.clock_timestamp(); n integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['nonce']) OR pg_catalog.jsonb_typeof(p_dados -> 'nonce') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'nonce') !~ '^[A-Za-z0-9_-]{22,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  DELETE FROM balcao.nonce_interno WHERE nonce_hash IN (SELECT nonce_hash FROM balcao.nonce_interno WHERE expira_em <= v_agora ORDER BY expira_em LIMIT 200);
  INSERT INTO balcao.nonce_interno (nonce_hash, expira_em) VALUES (interno.hash64('nonce:' || (p_dados ->> 'nonce')), v_agora + interval '10 minutes')
  ON CONFLICT (nonce_hash) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN interno.erro(409, 'NONCE_USADO'); END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('gasto', true));
END $f$;

-- ---------------------------------------------------------------------------
-- 2. Exportação no formato do contrato
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.exportacao_montar(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'perfil', (SELECT pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf, 'cidade', c.cidade, 'estado', c.estado, 'criada_em', interno.iso(c.criada_em),
                 'email_confirmado', c.email_confirmado_em IS NOT NULL) FROM balcao.conta c WHERE c.id = p_conta),
    'anuncios', COALESCE((SELECT pg_catalog.jsonb_agg(interno.anuncio_dono_json(a.id) - 'procedencia' ORDER BY a.numero)
                 FROM balcao.anuncio a WHERE a.dono_id = p_conta AND a.conteudo_apagado_em IS NULL), '[]'::jsonb),
    'interesses', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('anuncio_codigo', '#NUM-' || a.numero, 'desde', interno.iso(i.em)) ORDER BY i.em, i.anuncio_id)
                 FROM balcao.interesse i JOIN balcao.anuncio a ON a.id = i.anuncio_id WHERE i.conta_id = p_conta AND a.numero IS NOT NULL), '[]'::jsonb),
    'avaliacoes', COALESCE((SELECT pg_catalog.jsonb_agg(x.j ORDER BY x.em, x.id) FROM (
                   SELECT v.id, v.em, pg_catalog.jsonb_build_object('id', v.id, 'nota', v.nota, 'comentario', v.comentario, 'em', interno.iso(v.em)) AS j
                     FROM balcao.avaliacao v WHERE v.avaliador_id = p_conta
                   UNION ALL
                   SELECT v.id, v.em, pg_catalog.jsonb_build_object('id', v.id, 'nota', v.nota, 'comentario', NULL, 'em', interno.iso(v.em))
                     FROM balcao.avaliacao v WHERE v.avaliado_id = p_conta AND v.estado = 'visivel') x), '[]'::jsonb),
    'consentimentos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tipo', k.tipo, 'versao', k.versao, 'acao', k.acao, 'em', interno.iso(k.criado_em)) ORDER BY k.id)
                 FROM balcao.consentimento k WHERE k.conta_id = p_conta AND k.tipo IN ('termos','privacidade','contato') AND k.acao IN ('aceitou','revogou')), '[]'::jsonb))
$f$;

-- ---------------------------------------------------------------------------
-- 3. Reserva da fila com filtro de canais (igual à 0160, mais `canais`)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.outbox_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_lim integer := 5; v_exec text; v jsonb; v_agora timestamptz := pg_catalog.clock_timestamp(); v_canais text[];
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor','limite','canais']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR pg_catalog.char_length(p_dados ->> 'executor') NOT BETWEEN 1 AND 64 OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, 5, true), false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_dados ? 'canais' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'canais') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(p_dados -> 'canais') NOT BETWEEN 1 AND 10
       OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_dados -> 'canais') e WHERE pg_catalog.jsonb_typeof(e) IS DISTINCT FROM 'string' OR (e #>> '{}') !~ '^[a-z_]{1,40}$') THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
    SELECT pg_catalog.array_agg(e) INTO v_canais FROM pg_catalog.jsonb_array_elements_text(p_dados -> 'canais') e;
  END IF;
  v_exec := p_dados ->> 'executor';
  IF p_dados ? 'limite' THEN v_lim := (p_dados ->> 'limite')::integer; END IF;
  PERFORM interno.outbox_liberar_vencidas();
  v_agora := pg_catalog.clock_timestamp();   -- depois de liberar: o job recém-liberado já está disponível
  WITH c AS (
    SELECT o.id FROM balcao.outbox o
     WHERE o.estado = 'pendente' AND o.disponivel_em <= v_agora AND (v_canais IS NULL OR o.canal = ANY (v_canais))
       AND (o.canal IN ('interno','site') OR EXISTS (SELECT 1 FROM balcao.canal k WHERE k.nome = o.canal AND k.ligado AND k.estado = 'ok'))
     ORDER BY o.disponivel_em, o.id LIMIT v_lim FOR UPDATE OF o SKIP LOCKED),
  u AS (
    UPDATE balcao.outbox o SET estado = 'processando', trava_ate = v_agora + interval '60 seconds', executor = v_exec
      FROM c WHERE o.id = c.id RETURNING o.id, o.canal, o.tipo, o.alvo_id, o.tentativas)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', u.id, 'canal', u.canal, 'tipo', u.tipo, 'alvo_id', u.alvo_id, 'tentativas', u.tentativas) ORDER BY u.id), '[]'::jsonb)
    INTO v FROM u;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE por assinatura e fechamento (igual à 0160)
-- ---------------------------------------------------------------------------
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
