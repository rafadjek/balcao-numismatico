-- 0170: backup e operação (L7, plano 12 e 14). A 0100 a 0161 NÃO são alteradas: só objetos novos, CREATE OR REPLACE e
-- a troca de duas funções públicas por uma "porta" que chama a original (movida para interno, sem mudar o corpo).
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui. Reaplicável.
-- O que entra:
--   1. backup_execucao: uma linha por tentativa (dia + modo + tentativa). Só informa o painel e a trava; NÃO controla a limpeza do Drive
--      (a limpeza usa os manifestos no Drive, plano 12). Sem dado pessoal.
--   2. operacao (linha única): restaurado (bloqueia tick e backup depois de uma restauração, até o CTO liberar) e os prazos das
--      credenciais do Drive e do disparo. A tabela config só aceita números; por isso as datas ficam aqui (mesma intenção do plano 12.7).
--   3. balcao_backup ganha SELECT nas sequências do schema balcao (o pg_dump lê o valor atual). Só SELECT: nada de USAGE/UPDATE.
--   4. RPCs internas do backup (chamadas só pelo BFF depois da assinatura BACKUP_HMAC): backup_iniciar, backup_diario,
--      backup_objetos, backup_foto_conferir, backup_concluir. Diário = linhas de supressao dos últimos 37 dias, só UUID/HMAC e metadados.
--   5. Porta do tick: com restaurado = true, o tick volta sem fazer nada (plano 12: "restaurado=true bloqueia jobs").
--   6. Porta do cadastro: exclusão parada há 72 h esperando o diário fecha novos cadastros (plano 12, tabela de atrasos).
--   7. admin_saude com o último backup (26 h sem backup completo = falhou; nunca vira "ok" sem execução) e os prazos (30/14/7/1 dias).

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.backup_execucao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  dia date NOT NULL,
  modo text NOT NULL CHECK (modo IN ('completo','diario','limpeza')),
  tentativa smallint NOT NULL CHECK (tentativa BETWEEN 1 AND 12),
  estado text NOT NULL DEFAULT 'andamento' CHECK (estado IN ('andamento','ok','falhou')),
  iniciada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  concluida_em timestamptz,
  manifesto_hash text CHECK (manifesto_hash ~ '^[0-9a-f]{64}$'),
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  CONSTRAINT backup_execucao_tentativa UNIQUE (dia, modo, tentativa),
  CONSTRAINT backup_execucao_fim CHECK ((estado = 'andamento') = (concluida_em IS NULL)),
  CONSTRAINT backup_execucao_hash CHECK (estado <> 'ok' OR manifesto_hash IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS backup_execucao_modo ON balcao.backup_execucao (modo, iniciada_em DESC);

CREATE TABLE IF NOT EXISTS balcao.operacao (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  restaurado boolean NOT NULL DEFAULT false,
  restaurado_em timestamptz,
  prazo_oauth_drive timestamptz,
  prazo_token_disparo timestamptz,
  alterada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT operacao_restaurado CHECK (NOT restaurado OR restaurado_em IS NOT NULL)
);
-- Linhas do diário de fato entregues a uma execução: só elas viram "exportadas" na conclusão. Uma supressão gravada antes
-- do início, mas confirmada depois da leitura das páginas, não está no arquivo e fica para o próximo diário (revisão do QA).
CREATE TABLE IF NOT EXISTS balcao.backup_diario_lido (
  execucao_id uuid NOT NULL REFERENCES balcao.backup_execucao (id) ON DELETE CASCADE,
  supressao_id uuid NOT NULL,
  PRIMARY KEY (execucao_id, supressao_id)
);

-- Semente só na primeira vez: dentro do DO o INSERT só é checado se rodar (balcao_app não tem INSERT depois da 1ª aplicação).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM balcao.operacao) THEN INSERT INTO balcao.operacao (id) VALUES (true); END IF;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['backup_execucao','operacao','backup_diario_lido'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('ALTER TABLE balcao.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE pg_catalog.format('REVOKE ALL ON TABLE balcao.%I FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS app_all ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY app_all ON balcao.%I FOR ALL TO balcao_app USING (true) WITH CHECK (true)', t);
    EXECUTE pg_catalog.format('DROP POLICY IF EXISTS backup_sel ON balcao.%I', t);
    EXECUTE pg_catalog.format('CREATE POLICY backup_sel ON balcao.%I FOR SELECT TO balcao_backup USING (true)', t);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE balcao.%I TO balcao_backup', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON balcao.backup_execucao TO balcao_app;
GRANT SELECT, UPDATE ON balcao.operacao TO balcao_app;
GRANT SELECT, INSERT, DELETE ON balcao.backup_diario_lido TO balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Funções de apoio
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.restaurado()
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT COALESCE((SELECT restaurado FROM balcao.operacao WHERE id), false) $f$;

-- Nível do aviso de um prazo (plano 12.7): 30, 14, 7 e 1 dia antes; sem data = sem_dado (impede o lançamento).
CREATE OR REPLACE FUNCTION interno.prazo_alerta(p_vence timestamptz)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT CASE
     WHEN p_vence IS NULL THEN 'sem_dado'
     WHEN p_vence <= pg_catalog.clock_timestamp() THEN 'vencido'
     WHEN p_vence - pg_catalog.clock_timestamp() <= interval '1 day' THEN '1'
     WHEN p_vence - pg_catalog.clock_timestamp() <= interval '7 days' THEN '7'
     WHEN p_vence - pg_catalog.clock_timestamp() <= interval '14 days' THEN '14'
     WHEN p_vence - pg_catalog.clock_timestamp() <= interval '30 days' THEN '30'
     ELSE 'ok' END $f$;

-- Último backup completo para o painel: ok só com execução concluída nas últimas 26 h. Execução em andamento há mais de 2 h conta como falha.
CREATE OR REPLACE FUNCTION interno.backup_estado()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  WITH ok AS (SELECT max(concluida_em) AS em FROM balcao.backup_execucao WHERE modo = 'completo' AND estado = 'ok'),
       tentou AS (SELECT count(*) AS n FROM balcao.backup_execucao WHERE modo = 'completo')
  SELECT CASE
    WHEN (SELECT n FROM tentou) = 0 THEN pg_catalog.jsonb_build_object('estado', 'sem_dado', 'em', NULL)
    WHEN (SELECT em FROM ok) IS NOT NULL AND (SELECT em FROM ok) >= pg_catalog.clock_timestamp() - interval '26 hours'
      THEN pg_catalog.jsonb_build_object('estado', 'ok', 'em', interno.iso((SELECT em FROM ok)))
    ELSE pg_catalog.jsonb_build_object('estado', 'falhou', 'em', CASE WHEN (SELECT em FROM ok) IS NULL THEN NULL ELSE interno.iso((SELECT em FROM ok)) END)
  END
$f$;

-- 72 h com exclusão parada esperando o diário: fecha novos cadastros (plano 12). Volta a abrir sozinho quando o diário for conferido.
CREATE OR REPLACE FUNCTION interno.cadastro_fechado()
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT EXISTS (SELECT 1 FROM balcao.pedido_exclusao
                    WHERE etapa = 'diario' AND estado IN ('apagando','bloqueado','atrasado')
                      AND executar_em <= pg_catalog.clock_timestamp() - interval '72 hours') $f$;

-- Execução em andamento do modo pedido (404 se não existe; 409 se é de outro modo ou já terminou).
CREATE OR REPLACE FUNCTION interno.backup_execucao_aberta(p_id text, p_modo text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS
$f$
DECLARE v_id uuid := interno.uuid_ou_nulo(p_id); x balcao.backup_execucao%ROWTYPE;
BEGIN
  IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO x FROM balcao.backup_execucao WHERE id = v_id;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF x.modo <> p_modo OR x.estado <> 'andamento' THEN RETURN interno.erro(409, 'EXECUCAO_INVALIDA'); END IF;
  RETURN NULL;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. RPCs internas do backup
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.backup_iniciar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_modo text; v_dia date := interno.dia_br(); v_t integer; v_id uuid; v_plano jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['modo']) OR pg_catalog.jsonb_typeof(p_dados -> 'modo') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'modo') NOT IN ('completo','diario','limpeza') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_modo := p_dados ->> 'modo';
  IF interno.restaurado() THEN RETURN interno.erro(503, 'RESTAURADO'); END IF;
  -- Trava única por modo: duas execuções do mesmo modo nunca andam juntas.
  PERFORM pg_catalog.pg_advisory_xact_lock(7461701, pg_catalog.hashtext(v_modo));
  UPDATE balcao.backup_execucao SET estado = 'falhou', concluida_em = pg_catalog.clock_timestamp(), erro_codigo = 'ABANDONADA'
   WHERE modo = v_modo AND estado = 'andamento' AND iniciada_em <= pg_catalog.clock_timestamp() - interval '2 hours';
  IF EXISTS (SELECT 1 FROM balcao.backup_execucao WHERE modo = v_modo AND estado = 'andamento') THEN RETURN interno.erro(409, 'EM_ANDAMENTO'); END IF;
  DELETE FROM balcao.backup_diario_lido l USING balcao.backup_execucao e WHERE e.id = l.execucao_id AND e.estado <> 'andamento';
  SELECT COALESCE(max(tentativa), 0) + 1 INTO v_t FROM balcao.backup_execucao WHERE dia = v_dia AND modo = v_modo;
  IF v_t > 12 THEN RETURN interno.erro(429, 'LIMITE_TENTATIVAS'); END IF;
  INSERT INTO balcao.backup_execucao (dia, modo, tentativa) VALUES (v_dia, v_modo, v_t) RETURNING id INTO v_id;
  v_plano := CASE v_modo
    WHEN 'diario' THEN pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('etapa', 'supressoes',
      'total', (SELECT pg_catalog.count(*) FROM balcao.supressao WHERE em >= pg_catalog.clock_timestamp() - interval '37 days')))
    WHEN 'completo' THEN pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('etapa', 'tabelas', 'total', (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                                                                   WHERE n.nspname = 'balcao' AND c.relkind = 'r')),
      pg_catalog.jsonb_build_object('etapa', 'fotos', 'total', (SELECT pg_catalog.count(*) FROM balcao.foto WHERE estado IN ('privada','vinculada'))))
    ELSE pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('etapa', 'limpeza', 'total', 0)) END;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('execucao_id', v_id, 'modo', v_modo, 'plano', v_plano));
END $f$;

-- Diário de supressões (plano 12): TODO o histórico dos últimos 37 dias até o início da execução, em páginas de até 500.
-- Só UUID, HMAC e metadados (tipo, efeito, horário). A referência UUID vai nos metadados; a de 64 hex (HMAC) vai em `hmac`.
CREATE OR REPLACE FUNCTION api.backup_diario(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_ini timestamptz; v_cur jsonb; v_ts timestamptz; v_cid uuid; v_linhas jsonb; v_ult record; n integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['execucao_id','cursor']) OR pg_catalog.jsonb_typeof(p_dados -> 'execucao_id') IS DISTINCT FROM 'string'
     OR (p_dados ? 'cursor' AND pg_catalog.jsonb_typeof(p_dados -> 'cursor') IS DISTINCT FROM 'string') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_e := interno.backup_execucao_aberta(p_dados ->> 'execucao_id', 'diario');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  SELECT iniciada_em INTO v_ini FROM balcao.backup_execucao WHERE id = (p_dados ->> 'execucao_id')::uuid;
  IF p_dados ? 'cursor' THEN
    v_cur := interno.cursor_ler(p_dados ->> 'cursor');
    IF v_cur IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_ts := (v_cur ->> 'ts')::timestamptz; v_cid := (v_cur ->> 'id')::uuid;
  END IF;
  WITH pagina AS (
    SELECT s.id, s.tipo, s.referencia, s.efeito, s.em FROM balcao.supressao s
     WHERE s.em >= v_ini - interval '37 days' AND s.em <= v_ini
       AND (v_ts IS NULL OR (s.em, s.id) > (v_ts, v_cid))
     ORDER BY s.em, s.id LIMIT 500)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tabela', 'supressao', 'id', p.id,
           'hmac', CASE WHEN p.referencia ~ '^[0-9a-f]{64}$' THEN p.referencia ELSE NULL END,
           'metadados', pg_catalog.jsonb_build_object('tipo', p.tipo, 'efeito', p.efeito, 'em', interno.iso(p.em))
                        || CASE WHEN p.referencia ~ '^[0-9a-f]{64}$' THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object('referencia', p.referencia) END)
         ORDER BY p.em, p.id), '[]'::jsonb), pg_catalog.count(*)
    INTO v_linhas, n FROM pagina p;
  INSERT INTO balcao.backup_diario_lido (execucao_id, supressao_id)
  SELECT (p_dados ->> 'execucao_id')::uuid, (x ->> 'id')::uuid FROM pg_catalog.jsonb_array_elements(v_linhas) x
  ON CONFLICT DO NOTHING;
  IF n < 500 THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('linhas', v_linhas, 'proximo_cursor', NULL));
  END IF;
  SELECT (x ->> 'id')::uuid AS id, (x -> 'metadados' ->> 'em') AS em INTO v_ult FROM pg_catalog.jsonb_array_elements(v_linhas) WITH ORDINALITY AS a(x, i) ORDER BY i DESC LIMIT 1;
  -- O cursor precisa do horário exato (microssegundos): interno.iso pode arredondar, então lê da tabela.
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('linhas', v_linhas, 'proximo_cursor',
    pg_catalog.to_char((SELECT em FROM balcao.supressao WHERE id = v_ult.id) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || v_ult.id::text));
END $f$;

-- Quais destes ids são fotos ativas (privada ou vinculada) que o backup completo deve copiar.
CREATE OR REPLACE FUNCTION api.backup_objetos(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_ids uuid[];
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['execucao_id','ids']) OR pg_catalog.jsonb_typeof(p_dados -> 'execucao_id') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(p_dados -> 'ids') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(p_dados -> 'ids') NOT BETWEEN 1 AND 100 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_dados -> 'ids') x WHERE pg_catalog.jsonb_typeof(x) IS DISTINCT FROM 'string' OR interno.uuid_ou_nulo(x #>> '{}') IS NULL) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_e := interno.backup_execucao_aberta(p_dados ->> 'execucao_id', 'completo');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  SELECT pg_catalog.array_agg(DISTINCT (x #>> '{}')::uuid) INTO v_ids FROM pg_catalog.jsonb_array_elements(p_dados -> 'ids') x;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens',
    COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', f.id, 'tamanho', f.bytes) ORDER BY f.id)
                FROM balcao.foto f WHERE f.id = ANY (v_ids) AND f.estado IN ('privada','vinculada')), '[]'::jsonb)));
END $f$;

-- O link de 60 s do backup (/midia/:id/1600?k=b) confere aqui que a foto ainda está ativa e que há um backup completo em andamento.
CREATE OR REPLACE FUNCTION api.backup_foto_conferir(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_id uuid;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['id']) OR pg_catalog.jsonb_typeof(p_dados -> 'id') IS DISTINCT FROM 'string' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object(
    'ativa', EXISTS (SELECT 1 FROM balcao.foto WHERE id = v_id AND estado IN ('privada','vinculada')),
    'em_andamento', EXISTS (SELECT 1 FROM balcao.backup_execucao WHERE modo = 'completo' AND estado = 'andamento')));
END $f$;

-- Conclusão: só depois de o executor conferir o arquivo no destino (hash remoto). No diário, marca as supressões até o INÍCIO da execução
-- (o que entrou depois vai no próximo diário). Repetir com o mesmo hash = confirmado de novo; com outro hash = 409.
CREATE OR REPLACE FUNCTION api.backup_concluir(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_id uuid; x balcao.backup_execucao%ROWTYPE; n integer := 0;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['execucao_id','hash_remoto']) OR pg_catalog.jsonb_typeof(p_dados -> 'execucao_id') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(p_dados -> 'hash_remoto') IS DISTINCT FROM 'string' OR (p_dados ->> 'hash_remoto') !~ '^[0-9a-f]{64}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'execucao_id');
  IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO x FROM balcao.backup_execucao WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF x.estado = 'ok' THEN
    IF x.manifesto_hash = p_dados ->> 'hash_remoto' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('confirmado', true, 'marcadas', 0)); END IF;
    RETURN interno.erro(409, 'EXECUCAO_INVALIDA');
  END IF;
  IF x.estado <> 'andamento' THEN RETURN interno.erro(409, 'EXECUCAO_INVALIDA'); END IF;
  UPDATE balcao.backup_execucao SET estado = 'ok', concluida_em = pg_catalog.clock_timestamp(), manifesto_hash = p_dados ->> 'hash_remoto' WHERE id = v_id;
  IF x.modo = 'diario' THEN
    UPDATE balcao.supressao SET exportado_em = pg_catalog.clock_timestamp()
     WHERE exportado_em IS NULL AND id IN (SELECT supressao_id FROM balcao.backup_diario_lido WHERE execucao_id = v_id);
    GET DIAGNOSTICS n = ROW_COUNT;
    DELETE FROM balcao.backup_diario_lido WHERE execucao_id = v_id;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('confirmado', true, 'marcadas', n));
END $f$;

-- ---------------------------------------------------------------------------
-- 3b. Restauração (plano 12, passos 3 e 4): só o CTO, como administrador, num banco NOVO. Sem EXECUTE para ninguém da API.
--     Recria as linhas do diário em supressao (já exportadas) e reapaga o que o diário manda; revoga sessões, desliga canais e
--     marca restaurado = true (tick e backup param até o CTO conferir e liberar com interno.restauracao_liberar()).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.restauracao_aplicar(p_linhas jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE
  l jsonb; v_ref text; v_tipo text; v_ef text; v_em timestamptz; v_id uuid; r record; u jsonb; v_car integer;
  n_ins integer := 0; n_exc integer := 0; n_ped integer := 0; n_can integer := 0; n_fot integer := 0; n_anu integer := 0; n_con integer := 0; n_ign integer := 0; n integer;
BEGIN
  IF pg_catalog.jsonb_typeof(p_linhas) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'diário inválido' USING ERRCODE = 'invalid_parameter_value'; END IF;
  -- 1. Linhas do diário de volta em supressao (mesmo id; já exportadas, porque vieram de um diário conferido)
  FOR l IN SELECT x FROM pg_catalog.jsonb_array_elements(p_linhas) x LOOP
    v_id := interno.uuid_ou_nulo(l ->> 'id');
    v_tipo := l -> 'metadados' ->> 'tipo'; v_ef := l -> 'metadados' ->> 'efeito'; v_em := (l -> 'metadados' ->> 'em')::timestamptz;
    v_ref := COALESCE(l -> 'metadados' ->> 'referencia', l ->> 'hmac');
    IF l ->> 'tabela' IS DISTINCT FROM 'supressao' OR v_id IS NULL OR v_ref IS NULL OR v_tipo IS NULL OR v_ef IS NULL OR v_em IS NULL THEN
      RAISE EXCEPTION 'linha do diário inválida' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO balcao.supressao (id, tipo, referencia, efeito, em, exportado_em) VALUES (v_id, v_tipo, v_ref, v_ef, v_em, pg_catalog.clock_timestamp())
    ON CONFLICT (id) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; n_ins := n_ins + n;
  END LOOP;
  SELECT valor INTO v_car FROM balcao.parametro WHERE chave = 'exclusao_carencia_dias';
  v_car := COALESCE(v_car, 7);
  -- 2. Exclusões: vale o ÚLTIMO efeito de cada conta
  FOR r IN SELECT DISTINCT ON (referencia) referencia, efeito, em FROM balcao.supressao
            WHERE tipo = 'exclusao' AND efeito IN ('pedida','cancelada','executada','concluida') ORDER BY referencia, em DESC, id DESC LOOP
    v_id := interno.uuid_ou_nulo(r.referencia);
    CONTINUE WHEN v_id IS NULL OR NOT EXISTS (SELECT 1 FROM balcao.conta WHERE id = v_id);
    IF r.efeito IN ('executada','concluida') THEN
      INSERT INTO balcao.pedido_exclusao (conta_id, pedido_em, executar_em) VALUES (v_id, r.em, r.em) ON CONFLICT (conta_id) DO NOTHING;
      IF (SELECT estado FROM balcao.conta WHERE id = v_id) NOT IN ('excluindo','excluida') THEN
        UPDATE balcao.pedido_exclusao SET estado = 'pedido', cancelado_em = NULL, concluido_em = NULL WHERE conta_id = v_id AND estado IN ('cancelado','concluido');
        PERFORM interno.exclusao_fase1(v_id);
        n_exc := n_exc + 1;
      END IF;
    ELSIF r.efeito = 'pedida' THEN
      IF (SELECT estado FROM balcao.conta WHERE id = v_id) NOT IN ('excluindo','excluida') THEN
        INSERT INTO balcao.pedido_exclusao (conta_id, pedido_em, executar_em) VALUES (v_id, r.em, r.em + v_car * interval '1 day')
        ON CONFLICT (conta_id) DO UPDATE SET estado = 'pedido', cancelado_em = NULL, pedido_em = EXCLUDED.pedido_em, executar_em = EXCLUDED.executar_em
          WHERE balcao.pedido_exclusao.estado = 'cancelado';
        PERFORM interno.exclusao_pausar(v_id);
        n_ped := n_ped + 1;
      END IF;
    ELSIF r.efeito = 'cancelada' THEN
      UPDATE balcao.pedido_exclusao SET estado = 'cancelado', cancelado_em = r.em WHERE conta_id = v_id AND estado = 'pedido';
      GET DIAGNOSTICS n = ROW_COUNT; n_can := n_can + n;
    END IF;
  END LOOP;
  -- 3. Fotos apagadas não voltam: saem do anúncio e entram na fila do Storage
  FOR r IN SELECT DISTINCT referencia FROM balcao.supressao WHERE tipo = 'foto' AND efeito = 'apagar' LOOP
    UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL
     WHERE id = interno.uuid_ou_nulo(r.referencia) AND estado <> 'apagar';
    GET DIAGNOSTICS n = ROW_COUNT; n_fot := n_fot + n;
  END LOOP;
  -- 4. Anúncios com conteúdo (ou linha) apagado: removidos pelo sistema e limpos de novo
  FOR r IN SELECT referencia, bool_or(efeito = 'linha_apagada') AS linha FROM balcao.supressao
            WHERE tipo = 'anuncio' AND efeito IN ('conteudo_apagado','linha_apagada') GROUP BY referencia LOOP
    v_id := interno.uuid_ou_nulo(r.referencia);
    CONTINUE WHEN v_id IS NULL OR NOT EXISTS (SELECT 1 FROM balcao.anuncio WHERE id = v_id AND (conteudo_apagado_em IS NULL OR r.linha));
    INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo)
    SELECT id, estado, 'removido', 'sistema', NULL, versao + 1, 'restauracao' FROM balcao.anuncio WHERE id = v_id AND estado <> 'removido';
    UPDATE balcao.anuncio SET estado = 'removido', removido_em = pg_catalog.clock_timestamp(), removido_por_tipo = 'exclusao', vendido_em = NULL, confirmado_venda_em = NULL,
           versao = versao + 1 WHERE id = v_id AND estado <> 'removido';
    u := interno.limpar_anuncio(v_id, CASE WHEN r.linha THEN 'linha' ELSE 'conteudo' END, true);
    IF (u ->> 'status')::integer >= 400 THEN n_ign := n_ign + 1; ELSE n_anu := n_anu + 1; END IF;
  END LOOP;
  -- 5. Consentimentos revogados continuam revogados (contato revogado também desliga a exibição do contato)
  FOR r IN SELECT DISTINCT referencia, pg_catalog.split_part(efeito, ':', 2) AS t FROM balcao.supressao WHERE tipo = 'consentimento' AND efeito LIKE 'revogou:%' LOOP
    v_id := interno.uuid_ou_nulo(r.referencia);
    CONTINUE WHEN v_id IS NULL OR NOT EXISTS (SELECT 1 FROM balcao.conta WHERE id = v_id);
    u := interno.consent_ultimo(v_id, r.t);
    IF u IS NOT NULL AND u ->> 'acao' = 'aceitou' THEN
      PERFORM interno.consent_gravar(v_id, r.t, u ->> 'versao', 'revogou');
      IF r.t = 'contato' THEN PERFORM interno.contato_habilitar(v_id, false); END IF;
      n_con := n_con + 1;
    END IF;
  END LOOP;
  -- 6. Passo 4 do plano: todas as sessões revogadas, canais desligados, jobs parados até a conferência
  DELETE FROM balcao.sessao;
  UPDATE balcao.canal SET ligado = false, estado = 'desligado', versao = versao + 1, alterada_em = pg_catalog.clock_timestamp() WHERE ligado;
  UPDATE balcao.operacao SET restaurado = true, restaurado_em = pg_catalog.clock_timestamp(), alterada_em = pg_catalog.clock_timestamp() WHERE id;
  RETURN pg_catalog.jsonb_build_object('supressoes_inseridas', n_ins, 'exclusoes_reexecutadas', n_exc, 'pedidos_recriados', n_ped, 'pedidos_cancelados', n_can,
    'fotos_reapagadas', n_fot, 'anuncios_relimpos', n_anu, 'anuncios_adiados', n_ign, 'consentimentos_revogados', n_con);
END $f$;

-- Depois da conferência do CTO (contagens, fotos e amostras), os jobs voltam.
CREATE OR REPLACE FUNCTION interno.restauracao_liberar()
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$ UPDATE balcao.operacao SET restaurado = false, alterada_em = pg_catalog.clock_timestamp() WHERE id $f$;

-- ---------------------------------------------------------------------------
-- 4. Portas do tick e do cadastro: a função original vai para interno (mesmo corpo, mesmo dono) e a de api passa a conferir antes.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'interno' AND p.proname = 'tick_interno_base') THEN
    ALTER FUNCTION api.tick_interno(jsonb, jsonb) SET SCHEMA interno;
    ALTER FUNCTION interno.tick_interno(jsonb, jsonb) RENAME TO tick_interno_base;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'interno' AND p.proname = 'iniciar_cadastro_base') THEN
    ALTER FUNCTION api.iniciar_cadastro(text, jsonb, jsonb) SET SCHEMA interno;
    ALTER FUNCTION interno.iniciar_cadastro(text, jsonb, jsonb) RENAME TO iniciar_cadastro_base;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION api.tick_interno(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE r jsonb;
BEGIN
  -- Depois de uma restauração, nenhum job roda até o CTO conferir e liberar (plano 12, restauração passo 6).
  IF interno.restaurado() AND interno.porta_interna(p_ctx, p_dados) IS NULL THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('ocupado', false, 'restaurado', true));
  END IF;
  r := interno.tick_interno_base(p_ctx, p_dados);
  -- O agendador usa esta contagem para disparar só o diário de novo (plano 12: exclusões esperando o diário conferido).
  IF (r ->> 'status') = '200' AND COALESCE((r -> 'corpo' ->> 'ocupado')::boolean, false) = false THEN
    r := pg_catalog.jsonb_set(r, '{corpo,aguardando_diario}', pg_catalog.to_jsonb((SELECT pg_catalog.count(*) FROM balcao.pedido_exclusao
           WHERE etapa = 'diario' AND estado IN ('apagando','bloqueado','atrasado'))));
  END IF;
  RETURN r;
END $f$;

CREATE OR REPLACE FUNCTION api.iniciar_cadastro(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
BEGIN
  -- 503 neutro, o mesmo do canal de e-mail fora do ar: não diz a ninguém por que o cadastro parou.
  IF interno.cadastro_fechado() OR interno.restaurado() THEN RETURN interno.erro(503, 'CADASTRO_FECHADO'); END IF;
  RETURN interno.iniciar_cadastro_base(p_sessao_hash, p_ctx, p_dados);
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Saúde do admin: igual à 0160, com backup e prazos de verdade
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.admin_saude(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb; v_op balcao.operacao%ROWTYPE;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  SELECT * INTO v_op FROM balcao.operacao WHERE id;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object(
    'canais', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('nome', k.nome, 'ligado', k.ligado, 'estado', CASE WHEN k.erro_codigo = 'AGUARDANDO_CREDENCIAL' THEN 'aguardando_credencial' ELSE k.estado END,
         'ultima_checagem', CASE WHEN k.ultima_checagem IS NULL THEN NULL ELSE interno.iso(k.ultima_checagem) END, 'erro_codigo', k.erro_codigo, 'falhas', k.falhas, 'versao', k.versao,
         'fila', (SELECT pg_catalog.count(*) FROM balcao.outbox o WHERE o.canal = k.nome AND o.estado IN ('pendente','processando'))) ORDER BY k.nome) FROM balcao.canal k), '[]'::jsonb),
    'cotas', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('recurso', c.recurso, 'estado', interno.cota_estado(c.recurso), 'percentual', interno.cota_percentual(c.recurso),
         'medido_em', CASE WHEN c.medido_em IS NULL THEN NULL ELSE interno.iso(c.medido_em) END) ORDER BY c.recurso) FROM balcao.cota c), '[]'::jsonb),
    'fila', pg_catalog.jsonb_build_object(
      'pendentes', (SELECT pg_catalog.count(*) FROM balcao.outbox WHERE estado = 'pendente'), 'falhou', (SELECT pg_catalog.count(*) FROM balcao.outbox WHERE estado = 'falhou'),
      'incertas', (SELECT pg_catalog.count(*) FROM balcao.outbox WHERE estado = 'incerta')),
    'exclusoes', pg_catalog.jsonb_build_object(
      'em_andamento', (SELECT pg_catalog.count(*) FROM balcao.pedido_exclusao WHERE estado = 'apagando'),
      'bloqueadas', (SELECT pg_catalog.count(*) FROM balcao.pedido_exclusao WHERE estado = 'bloqueado'),
      'atrasadas', (SELECT pg_catalog.count(*) FROM balcao.pedido_exclusao WHERE estado = 'atrasado')),
    'backup', interno.backup_estado(),
    'restaurado', COALESCE(v_op.restaurado, false),
    'cadastro_fechado', interno.cadastro_fechado(),
    'prazos', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('nome', 'oauth_drive', 'alerta', interno.prazo_alerta(v_op.prazo_oauth_drive),
        'vence_em', CASE WHEN v_op.prazo_oauth_drive IS NULL THEN NULL ELSE interno.iso(v_op.prazo_oauth_drive) END),
      pg_catalog.jsonb_build_object('nome', 'disparo', 'alerta', interno.prazo_alerta(v_op.prazo_token_disparo),
        'vence_em', CASE WHEN v_op.prazo_token_disparo IS NULL THEN NULL ELSE interno.iso(v_op.prazo_token_disparo) END))));
END $f$;

-- O pg_dump do backup lê o valor das sequências do schema balcao: só SELECT (nada de nextval/setval). Todas são de balcao_app;
-- se aparecer outro dono, a migração para (rever antes de seguir).
DO $$
DECLARE s record;
BEGIN
  FOR s IN SELECT c.oid::regclass AS seq, pg_catalog.pg_get_userbyid(c.relowner) AS dono FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'balcao' AND c.relkind = 'S' LOOP
    IF s.dono <> 'balcao_app' THEN RAISE EXCEPTION 'sequência % com dono inesperado (%): rever a 0170', s.seq, s.dono; END IF;
    EXECUTE pg_catalog.format('GRANT SELECT ON SEQUENCE %s TO balcao_backup', s.seq);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. EXECUTE por assinatura e fechamento (igual à 0161)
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
