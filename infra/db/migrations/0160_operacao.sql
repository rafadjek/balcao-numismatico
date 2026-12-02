-- 0160: operação (L6B1): outbox, canais, cotas, saúde, retenções e o tick interno. A 0100 a 0150 NÃO são alteradas: só objetos novos e ALTER TABLE ADD COLUMN.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui. Reaplicável.
-- Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}. RAISE só em erro inesperado (desfaz tudo).
-- O que entra:
--   1. outbox (fila): dedupe, reserva com SKIP LOCKED e trava de 60 s, 3 tentativas de canal (1 e 5 min, com variação), job interno repete até dar certo,
--      canal 'degradado' após 5 falhas seguidas (fila do canal pausa), resultado 'incerta' nunca repete.
--   2. canal: versão e autoria; WhatsApp, IA e Facebook nascem 'desligado' + AGUARDANDO_CREDENCIAL; liga/desliga só admin, com auditoria (A47).
--   3. cota: banco, arquivos, tráfego e IA; 80% aviso, 95% bloqueia; sem medida (ou medida velha) = 'sem_dado', nunca 'ok'; nenhum upgrade automático (A46).
--   4. api.admin_saude, api.supressoes_exportadas (diário conferido), api.canal_*, api.cota_*, api.outbox_*.
--   5. interno.retencao_executar: expurgo de regra fixa (sem parâmetros); NENHUMA RPC a expõe. Quem chama é o tick.
--   6. api.tick_interno: o que o POST /interno/tick chama. Uma transação, trava consultiva (dois ticks simultâneos não duplicam), idempotente.
-- A assinatura do tick e a verificação do nonce/assinatura são do BFF (L6B2). As RPCs internas só aceitam ctx válido e service_role.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  canal text NOT NULL CHECK (canal ~ '^[a-z_]{1,40}$'),
  tipo text NOT NULL CHECK (tipo ~ '^[a-z_]{2,40}$'),
  chave_dedupe text NOT NULL UNIQUE CHECK (pg_catalog.char_length(chave_dedupe) BETWEEN 3 AND 120),
  alvo_id uuid,
  estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','processando','concluida','falhou','incerta','cancelada')),
  tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  disponivel_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  trava_ate timestamptz,
  executor text CHECK (executor IS NULL OR pg_catalog.char_length(executor) BETWEEN 1 AND 64),
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  encerrada_em timestamptz,
  CONSTRAINT outbox_processando CHECK ((estado = 'processando') = (executor IS NOT NULL AND trava_ate IS NOT NULL)),
  CONSTRAINT outbox_encerrada CHECK ((estado IN ('concluida','falhou','incerta','cancelada')) = (encerrada_em IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS outbox_fila ON balcao.outbox (canal, disponivel_em, id) WHERE estado = 'pendente';
CREATE INDEX IF NOT EXISTS outbox_trava ON balcao.outbox (estado, trava_ate) WHERE estado = 'processando';
CREATE INDEX IF NOT EXISTS outbox_alvo ON balcao.outbox (alvo_id);

CREATE TABLE IF NOT EXISTS balcao.cota (
  recurso text PRIMARY KEY CHECK (recurso IN ('banco','arquivos','trafego','ia')),
  usado bigint NOT NULL DEFAULT 0 CHECK (usado >= 0),
  reservado bigint NOT NULL DEFAULT 0 CHECK (reservado >= 0),
  teto bigint NOT NULL DEFAULT 0 CHECK (teto >= 0),
  medido_em timestamptz,
  fonte text CHECK (fonte IS NULL OR pg_catalog.char_length(fonte) BETWEEN 1 AND 40)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['outbox','cota'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.outbox TO balcao_app;
GRANT SELECT, INSERT, UPDATE ON balcao.cota TO balcao_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;   -- igual à 0140: a sequência nova já nasce com a ACL final (reaplicar não muda o catálogo)

ALTER TABLE balcao.canal ADD COLUMN IF NOT EXISTS versao integer NOT NULL DEFAULT 1 CHECK (versao >= 1);
ALTER TABLE balcao.canal ADD COLUMN IF NOT EXISTS alterada_por uuid;
ALTER TABLE balcao.canal ADD COLUMN IF NOT EXISTS alterada_em timestamptz;

INSERT INTO balcao.cota (recurso) VALUES ('banco'), ('arquivos'), ('trafego'), ('ia') ON CONFLICT (recurso) DO NOTHING;
INSERT INTO balcao.canal (nome, ligado, estado, erro_codigo) VALUES
  ('whatsapp', false, 'desligado', 'AGUARDANDO_CREDENCIAL'), ('ia', false, 'desligado', 'AGUARDANDO_CREDENCIAL'), ('facebook', false, 'desligado', 'AGUARDANDO_CREDENCIAL')
ON CONFLICT (nome) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Apoio e outbox
-- ---------------------------------------------------------------------------
-- Porta das rotas internas: só ctx válido (a assinatura é do BFF) e corpo objeto. Devolve o envelope de erro ou NULL.
CREATE OR REPLACE FUNCTION interno.porta_interna(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT CASE WHEN NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN interno.erro(400, 'VALIDACAO') ELSE NULL END $f$;

CREATE OR REPLACE FUNCTION interno.outbox_enfileirar(p_canal text, p_tipo text, p_dedupe text, p_alvo uuid, p_atraso_s integer)
RETURNS bigint LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v bigint;
BEGIN
  INSERT INTO balcao.outbox (canal, tipo, chave_dedupe, alvo_id, disponivel_em)
  VALUES (p_canal, p_tipo, p_dedupe, p_alvo, pg_catalog.clock_timestamp() + COALESCE(p_atraso_s, 0) * interval '1 second')
  ON CONFLICT (chave_dedupe) DO NOTHING RETURNING id INTO v;
  IF v IS NULL THEN SELECT id INTO v FROM balcao.outbox WHERE chave_dedupe = p_dedupe; END IF;
  RETURN v;
END $f$;

-- Venda, pausa e SAIR cancelam jobs pendentes na mesma transação; na exclusão, os de canal da conta e dos anúncios dela.
CREATE OR REPLACE FUNCTION interno.outbox_cancelar_dono(p_conta uuid)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE n integer;
BEGIN
  UPDATE balcao.outbox SET estado = 'cancelada', encerrada_em = pg_catalog.clock_timestamp()
   WHERE estado = 'pendente' AND canal <> 'interno' AND (alvo_id = p_conta OR alvo_id IN (SELECT id FROM balcao.anuncio WHERE dono_id = p_conta));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;

-- Trava vencida permite retomar. Job de canal que já gastou as 3 tentativas falha; o interno volta para a fila.
CREATE OR REPLACE FUNCTION interno.outbox_liberar_vencidas()
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE n integer; m integer; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  UPDATE balcao.outbox SET estado = 'falhou', erro_codigo = 'TRAVA_VENCIDA', encerrada_em = v_agora, tentativas = tentativas + 1, trava_ate = NULL, executor = NULL
   WHERE estado = 'processando' AND trava_ate < v_agora AND canal NOT IN ('interno','site') AND tentativas + 1 >= 3;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE balcao.outbox SET estado = 'pendente', tentativas = tentativas + 1, disponivel_em = v_agora, trava_ate = NULL, executor = NULL
   WHERE estado = 'processando' AND trava_ate < v_agora;
  GET DIAGNOSTICS m = ROW_COUNT;
  RETURN n + m;
END $f$;

CREATE OR REPLACE FUNCTION api.outbox_enfileirar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v bigint; v_atraso integer := 0;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['canal','tipo','chave_dedupe','alvo_id','atraso_s'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'canal') IS DISTINCT FROM 'string' OR (p_dados ->> 'canal') !~ '^[a-z_]{1,40}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR (p_dados ->> 'tipo') !~ '^[a-z_]{2,40}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'chave_dedupe') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'chave_dedupe') NOT BETWEEN 3 AND 120
     OR (p_dados ? 'alvo_id' AND interno.uuid_ou_nulo(p_dados ->> 'alvo_id') IS NULL)
     OR (p_dados ? 'atraso_s' AND NOT COALESCE(interno.num_ok(p_dados -> 'atraso_s', 0, 604800, true), false)) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'atraso_s' THEN v_atraso := (p_dados ->> 'atraso_s')::integer; END IF;
  INSERT INTO balcao.outbox (canal, tipo, chave_dedupe, alvo_id, disponivel_em)
  VALUES (p_dados ->> 'canal', p_dados ->> 'tipo', p_dados ->> 'chave_dedupe', interno.uuid_ou_nulo(p_dados ->> 'alvo_id'), pg_catalog.clock_timestamp() + v_atraso * interval '1 second')
  ON CONFLICT (chave_dedupe) DO NOTHING RETURNING id INTO v;
  IF v IS NULL THEN
    SELECT id INTO v FROM balcao.outbox WHERE chave_dedupe = p_dados ->> 'chave_dedupe';
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', v, 'duplicada', true));
  END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('id', v, 'duplicada', false));
END $f$;

-- Reserva até 5 jobs, com 60 s de trava e o nome do executor. Canal desligado ou degradado não entrega job (a fila do canal pausa).
CREATE OR REPLACE FUNCTION api.outbox_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_lim integer := 5; v_exec text; v jsonb; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor','limite']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR pg_catalog.char_length(p_dados ->> 'executor') NOT BETWEEN 1 AND 64 OR (p_dados ? 'limite' AND NOT COALESCE(interno.num_ok(p_dados -> 'limite', 1, 5, true), false)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_exec := p_dados ->> 'executor';
  IF p_dados ? 'limite' THEN v_lim := (p_dados ->> 'limite')::integer; END IF;
  PERFORM interno.outbox_liberar_vencidas();
  v_agora := pg_catalog.clock_timestamp();   -- depois de liberar: o job recém-liberado já está disponível
  WITH c AS (
    SELECT o.id FROM balcao.outbox o
     WHERE o.estado = 'pendente' AND o.disponivel_em <= v_agora
       AND (o.canal IN ('interno','site') OR EXISTS (SELECT 1 FROM balcao.canal k WHERE k.nome = o.canal AND k.ligado AND k.estado = 'ok'))
     ORDER BY o.disponivel_em, o.id LIMIT v_lim FOR UPDATE OF o SKIP LOCKED),
  u AS (
    UPDATE balcao.outbox o SET estado = 'processando', trava_ate = v_agora + interval '60 seconds', executor = v_exec
      FROM c WHERE o.id = c.id RETURNING o.id, o.canal, o.tipo, o.alvo_id, o.tentativas)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', u.id, 'canal', u.canal, 'tipo', u.tipo, 'alvo_id', u.alvo_id, 'tentativas', u.tentativas) ORDER BY u.id), '[]'::jsonb)
    INTO v FROM u;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v));
END $f$;

CREATE OR REPLACE FUNCTION api.outbox_concluir(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); o balcao.outbox%ROWTYPE;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','executor']) OR NOT COALESCE(interno.num_ok(p_dados -> 'id', 1, 9007199254740991, true), false)
     OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'executor') NOT BETWEEN 1 AND 64 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO o FROM balcao.outbox WHERE id = (p_dados ->> 'id')::bigint FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF o.estado = 'concluida' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', o.id, 'estado', 'concluida', 'ja', true)); END IF;
  IF o.estado <> 'processando' OR o.executor IS DISTINCT FROM (p_dados ->> 'executor') THEN RETURN interno.erro(409, 'TRAVA_PERDIDA'); END IF;
  UPDATE balcao.outbox SET estado = 'concluida', encerrada_em = pg_catalog.clock_timestamp(), trava_ate = NULL, executor = NULL, erro_codigo = NULL WHERE id = o.id;
  UPDATE balcao.canal SET falhas = 0 WHERE nome = o.canal AND falhas <> 0;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', o.id, 'estado', 'concluida', 'ja', false));
END $f$;

-- Falha: 3 tentativas de canal (esperas de 1 e 5 min, +0 a 20% de variação); interno repete com espera crescente até dar certo.
-- 'incerta' (a conexão caiu depois do envio) nunca se repete. 5 falhas seguidas no canal = 'degradado' por 15 min.
CREATE OR REPLACE FUNCTION api.outbox_falhar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); o balcao.outbox%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_cod text; v_inc boolean := false; t integer; v_estado text; v_disp timestamptz; v_atraso numeric;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','executor','codigo','incerta']) OR NOT COALESCE(interno.num_ok(p_dados -> 'id', 1, 9007199254740991, true), false)
     OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'executor') NOT BETWEEN 1 AND 64
     OR pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$'
     OR (p_dados ? 'incerta' AND pg_catalog.jsonb_typeof(p_dados -> 'incerta') IS DISTINCT FROM 'boolean') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_cod := p_dados ->> 'codigo';
  IF p_dados ? 'incerta' THEN v_inc := (p_dados ->> 'incerta')::boolean; END IF;
  SELECT * INTO o FROM balcao.outbox WHERE id = (p_dados ->> 'id')::bigint FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF o.estado <> 'processando' OR o.executor IS DISTINCT FROM (p_dados ->> 'executor') THEN RETURN interno.erro(409, 'TRAVA_PERDIDA'); END IF;
  t := o.tentativas + 1;
  IF v_inc THEN
    v_estado := 'incerta';
  ELSIF o.canal IN ('interno','site') THEN
    v_estado := 'pendente'; v_atraso := LEAST(60 * (2 ^ LEAST(t - 1, 6)), 3600);
  ELSIF t >= 3 THEN
    v_estado := 'falhou';
  ELSE
    v_estado := 'pendente'; v_atraso := CASE t WHEN 1 THEN 60 ELSE 300 END * (1 + pg_catalog.random() * 0.2);
  END IF;
  v_disp := CASE WHEN v_estado = 'pendente' THEN v_agora + v_atraso * interval '1 second' ELSE o.disponivel_em END;
  UPDATE balcao.outbox SET estado = v_estado, tentativas = t, disponivel_em = v_disp, trava_ate = NULL, executor = NULL, erro_codigo = v_cod,
         encerrada_em = CASE WHEN v_estado = 'pendente' THEN NULL ELSE v_agora END WHERE id = o.id;
  IF o.canal NOT IN ('interno','site') THEN
    UPDATE balcao.canal SET falhas = falhas + 1, erro_codigo = v_cod, ultima_checagem = v_agora,
           estado = CASE WHEN ligado AND falhas + 1 >= 5 THEN 'degradado' ELSE estado END,
           aberto_ate = CASE WHEN ligado AND falhas + 1 >= 5 THEN v_agora + interval '15 minutes' ELSE aberto_ate END
     WHERE nome = o.canal AND ligado;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', o.id, 'estado', v_estado, 'tentativas', t, 'disponivel_em', interno.iso(v_disp)));
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Canais (A47): liga/desliga só admin com reautenticação e auditoria; checagem vem do sistema
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.canal_definir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb; v_admin uuid; c balcao.canal%ROWTYPE; v_lig boolean; v_agora timestamptz := pg_catalog.clock_timestamp(); v_estado text; v_cod text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_admin := (v ->> 'conta_id')::uuid;
  IF NOT interno.chaves_ok(p_dados, ARRAY['nome','ligado','versao']) OR pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' OR (p_dados ->> 'nome') !~ '^[a-z_]{1,40}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'ligado') IS DISTINCT FROM 'boolean' OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2147483647, true), false) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_lig := (p_dados ->> 'ligado')::boolean;
  SELECT * INTO c FROM balcao.canal WHERE nome = p_dados ->> 'nome' FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF c.versao <> (p_dados ->> 'versao')::integer THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  IF v_lig AND c.erro_codigo = 'AGUARDANDO_CREDENCIAL' THEN RETURN interno.erro(409, 'CANAL_SEM_CREDENCIAL'); END IF;
  -- Ligar nunca vira 'ok' sozinho: fica 'degradado' (fila pausada) até a primeira checagem boa.
  v_estado := CASE WHEN v_lig THEN 'degradado' ELSE 'desligado' END;
  v_cod := CASE WHEN v_lig THEN 'SEM_CHECAGEM' ELSE NULL END;
  UPDATE balcao.canal SET ligado = v_lig, estado = v_estado, erro_codigo = v_cod, falhas = 0, aberto_ate = CASE WHEN v_lig THEN v_agora ELSE NULL END,
         versao = versao + 1, alterada_por = v_admin, alterada_em = v_agora WHERE nome = c.nome;
  PERFORM interno.auditar(v_admin, 'admin', CASE WHEN v_lig THEN 'canal.ligar' ELSE 'canal.desligar' END, 'canal', NULL,
    pg_catalog.jsonb_build_object('estado', c.estado, 'tipo', c.nome), pg_catalog.jsonb_build_object('estado', v_estado, 'tipo', c.nome), p_ctx ->> 'req_id');
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('nome', c.nome, 'ligado', v_lig, 'estado', v_estado, 'versao', c.versao + 1));
END $f$;

-- Resultado de uma verificação de canal (feita pelo BFF/robô). Só um canal ligado sai de 'degradado'; desligado continua desligado.
CREATE OR REPLACE FUNCTION api.canal_checagem(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); c balcao.canal%ROWTYPE; v_ok boolean; v_cod text; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['nome','ok','codigo']) OR pg_catalog.jsonb_typeof(p_dados -> 'nome') IS DISTINCT FROM 'string' OR (p_dados ->> 'nome') !~ '^[a-z_]{1,40}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'ok') IS DISTINCT FROM 'boolean'
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$')) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_ok := (p_dados ->> 'ok')::boolean; v_cod := COALESCE(p_dados ->> 'codigo', 'CHECAGEM_FALHOU');
  SELECT * INTO c FROM balcao.canal WHERE nome = p_dados ->> 'nome' FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF NOT c.ligado THEN
    UPDATE balcao.canal SET ultima_checagem = v_agora WHERE nome = c.nome;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('nome', c.nome, 'estado', 'desligado'));
  END IF;
  IF v_ok THEN
    UPDATE balcao.canal SET estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, ultima_checagem = v_agora WHERE nome = c.nome;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('nome', c.nome, 'estado', 'ok'));
  END IF;
  UPDATE balcao.canal SET estado = 'degradado', falhas = falhas + 1, aberto_ate = v_agora + interval '15 minutes', erro_codigo = v_cod, ultima_checagem = v_agora WHERE nome = c.nome;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('nome', c.nome, 'estado', 'degradado'));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Cotas (A46): sem medida confiável = 'sem_dado' (nunca 'ok'); 80% aviso; 95% bloqueia. Nenhuma rota de upgrade existe.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.cota_estado(p_recurso text)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT CASE
    WHEN c.medido_em IS NULL OR c.teto <= 0 OR c.medido_em < pg_catalog.clock_timestamp() - interval '48 hours' THEN 'sem_dado'
    WHEN (c.usado + c.reservado) * 100 >= c.teto * 95 THEN 'bloqueio'
    WHEN (c.usado + c.reservado) * 100 >= c.teto * 80 THEN 'aviso'
    ELSE 'ok' END
    FROM balcao.cota c WHERE c.recurso = p_recurso
$f$;

CREATE OR REPLACE FUNCTION interno.cota_percentual(p_recurso text)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT CASE WHEN interno.cota_estado(c.recurso) = 'sem_dado' THEN NULL ELSE pg_catalog.round((c.usado + c.reservado) * 100.0 / c.teto, 1) END
      FROM balcao.cota c WHERE c.recurso = p_recurso $f$;

-- Novos uploads e anúncios ficam bloqueados quando banco ou arquivos chegam a 95%.
CREATE OR REPLACE FUNCTION interno.cota_bloqueia()
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT COALESCE(interno.cota_estado('banco') = 'bloqueio' OR interno.cota_estado('arquivos') = 'bloqueio', false) $f$;

CREATE OR REPLACE FUNCTION api.cota_medir(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_res bigint := 0;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['recurso','usado','reservado','teto','fonte'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'recurso') IS DISTINCT FROM 'string' OR (p_dados ->> 'recurso') <> ALL (ARRAY['banco','arquivos','trafego','ia'])
     OR NOT COALESCE(interno.num_ok(p_dados -> 'usado', 0, 9007199254740991, true), false) OR NOT COALESCE(interno.num_ok(p_dados -> 'teto', 1, 9007199254740991, true), false)
     OR (p_dados ? 'reservado' AND NOT COALESCE(interno.num_ok(p_dados -> 'reservado', 0, 9007199254740991, true), false))
     OR pg_catalog.jsonb_typeof(p_dados -> 'fonte') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'fonte') NOT BETWEEN 1 AND 40 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_dados ? 'reservado' THEN v_res := (p_dados ->> 'reservado')::bigint; END IF;
  UPDATE balcao.cota SET usado = (p_dados ->> 'usado')::bigint, reservado = v_res, teto = (p_dados ->> 'teto')::bigint, medido_em = pg_catalog.clock_timestamp(),
         fonte = p_dados ->> 'fonte' WHERE recurso = p_dados ->> 'recurso';
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('recurso', p_dados ->> 'recurso', 'estado', interno.cota_estado(p_dados ->> 'recurso')));
END $f$;

-- O BFF consulta antes de aceitar upload ou anúncio novo. Resposta 200 em qualquer caso: bloquear é decisão do BFF (nunca 500).
CREATE OR REPLACE FUNCTION api.cota_verificar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados);
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('bloqueia', interno.cota_bloqueia(), 'banco', interno.cota_estado('banco'), 'arquivos', interno.cota_estado('arquivos')));
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Diário conferido e saúde do admin
-- ---------------------------------------------------------------------------
-- O backup confere o diário no Drive e marca as supressões até o instante dele; só então a fase 2 das exclusões pode andar.
CREATE OR REPLACE FUNCTION api.supressoes_exportadas(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); n integer; v_ate timestamptz;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['ate']) OR pg_catalog.jsonb_typeof(p_dados -> 'ate') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'ate') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,15}Z$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ate := (p_dados ->> 'ate')::timestamptz;
  IF v_ate > pg_catalog.clock_timestamp() THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  UPDATE balcao.supressao SET exportado_em = pg_catalog.clock_timestamp() WHERE exportado_em IS NULL AND em <= v_ate;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('marcadas', n));
END $f$;

CREATE OR REPLACE FUNCTION api.admin_saude(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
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
    'backup', pg_catalog.jsonb_build_object('estado', 'sem_dado')));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. Retenções: regra fixa, sem parâmetros, em lotes de 1000. Dono balcao_app; só o tick chama.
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
  -- Auditoria: a função (dono balcao_auditor) só apaga o que passou do reter_ate, e o gatilho confere de novo.
  r := r || pg_catalog.jsonb_build_object('auditoria', interno.auditoria_expurgar());
  RETURN r;
END $f$;

-- ---------------------------------------------------------------------------
-- 7. Tick interno: uma transação; a trava consultiva faz o segundo tick simultâneo voltar sem fazer nada.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.tick_interno(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_lote integer; c record; v_est text; n integer; v_lib integer := 0; v_sanc integer := 0;
  v_proc integer := 0; v_conc integer := 0; v_ret jsonb := '{}'::jsonb; v_erros text[] := '{}'::text[]; v_ativ bigint; v_ver integer; v_cad integer; v_fila jsonb;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['lote']) OR NOT COALESCE(interno.num_ok(p_dados -> 'lote', 1, 5, true), false) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_lote := (p_dados ->> 'lote')::integer;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(7461601) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('ocupado', true));
  END IF;
  BEGIN v_lib := interno.outbox_liberar_vencidas();
  EXCEPTION WHEN OTHERS THEN v_erros := v_erros || 'outbox'; END;
  BEGIN
    FOR c IN SELECT conta_id FROM balcao.sancao WHERE tipo = 'suspensao' AND encerrada_em IS NULL AND fim <= pg_catalog.clock_timestamp() ORDER BY fim, conta_id LIMIT 100 LOOP
      IF interno.sancao_expirar(c.conta_id) THEN v_sanc := v_sanc + 1; END IF;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN v_erros := v_erros || 'sancoes'; END;
  BEGIN
    FOR c IN SELECT conta_id FROM balcao.pedido_exclusao
              WHERE (estado = 'pedido' AND executar_em <= pg_catalog.clock_timestamp() AND COALESCE(proxima_tentativa_em, executar_em) <= pg_catalog.clock_timestamp())
                 OR (estado IN ('apagando','bloqueado','atrasado') AND COALESCE(proxima_tentativa_em, pg_catalog.clock_timestamp()) <= pg_catalog.clock_timestamp())
              ORDER BY executar_em, conta_id LIMIT v_lote * 20 LOOP
      v_est := interno.exclusao_avancar(c.conta_id);
      v_proc := v_proc + 1;
      IF v_est = 'concluido' THEN v_conc := v_conc + 1; END IF;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN v_erros := v_erros || 'exclusoes'; END;
  BEGIN v_ret := interno.retencao_executar();
  EXCEPTION WHEN OTHERS THEN v_erros := v_erros || 'retencao'; END;
  -- Atividade real no banco (reduz o risco de pausa por inatividade): uma leitura de verdade, não um SELECT 1.
  SELECT pg_catalog.count(*) INTO v_ativ FROM balcao.conta;
  SELECT pg_catalog.count(*) INTO v_ver FROM balcao.canal WHERE ligado AND estado = 'degradado' AND COALESCE(aberto_ate, pg_catalog.clock_timestamp()) <= pg_catalog.clock_timestamp();
  SELECT pg_catalog.count(*) INTO v_cad FROM balcao.cadastro_pendente WHERE expira_em <= pg_catalog.clock_timestamp() AND estado IN ('convidando','pendente','expirando');
  SELECT pg_catalog.jsonb_build_object('pendentes', pg_catalog.count(*) FILTER (WHERE estado = 'pendente'), 'falhou', pg_catalog.count(*) FILTER (WHERE estado = 'falhou'),
         'incertas', pg_catalog.count(*) FILTER (WHERE estado = 'incerta')) INTO v_fila FROM balcao.outbox;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ocupado', false, 'outbox_liberadas', v_lib, 'fila', v_fila, 'sancoes_expiradas', v_sanc,
    'exclusoes_processadas', v_proc, 'exclusoes_concluidas', v_conc, 'retencao', v_ret, 'canais_a_verificar', v_ver, 'cadastros_a_limpar', v_cad,
    'atividade', v_ativ, 'erros', pg_catalog.to_jsonb(v_erros)));
END $f$;

-- ---------------------------------------------------------------------------
-- 8. EXECUTE por assinatura e fechamento (igual à 0141)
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
