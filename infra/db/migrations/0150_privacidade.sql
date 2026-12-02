-- 0150: privacidade (L6B1): exportação (A35) e exclusão da conta (A36, plano 7 e 12). A 0100 a 0141 NÃO são alteradas: só objetos novos e CREATE OR REPLACE.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui. Reaplicável.
-- Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}. RAISE só em erro inesperado (desfaz tudo).
-- O que entra:
--   1. Tabelas parametro (carência), exportacao e pedido_exclusao (RLS forçada; só balcao_app e backup).
--   2. interno.exigir_acao (cópia da 0130): conta com pedido de exclusão em carência não publica nem revela contato (CONTA_EM_EXCLUSAO).
--   3. RPCs: exportacao_criar, exportacao_ler, exclusao_pedir, exclusao_cancelar.
--   4. Execução (chamada pelo tick da 0160): interno.exclusao_avancar, fase 1 na hora e fase 2 em etapas repetíveis
--      (diario -> anuncios -> dados -> externo -> varredura -> concluido). Falha de uma etapa NÃO desfaz as anteriores e NUNCA grava "concluido".
-- Carência: pedido mantém a conta 'ativa'; o bloqueio é o próprio pedido (estado 'pedido'). Só a fase 1 muda a conta para 'excluindo'.
-- O que fica fora do banco (plano 12, etapas 3 e 4): apagar arquivos no Storage (fila = fotos em 'apagar') e o usuário no Auth (job 'apagar_auth' na outbox).

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta TO balcao_app;   -- temporário (revogado no fim)

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.parametro (
  chave text PRIMARY KEY CHECK (chave IN ('exclusao_carencia_dias')),
  valor integer NOT NULL,
  CONSTRAINT parametro_faixa CHECK (chave <> 'exclusao_carencia_dias' OR valor BETWEEN 1 AND 30)
);

CREATE TABLE IF NOT EXISTS balcao.exportacao (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  dados jsonb CHECK (dados IS NULL OR pg_catalog.jsonb_typeof(dados) = 'object'),   -- sem e-mail nem telefone; vira NULL ao expirar
  dia date NOT NULL,                                                                  -- dia de Brasília: uma por dia
  criada_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expira_em timestamptz NOT NULL,
  CONSTRAINT exportacao_um_por_dia UNIQUE (conta_id, dia)
);
CREATE INDEX IF NOT EXISTS exportacao_expira ON balcao.exportacao (expira_em);

CREATE TABLE IF NOT EXISTS balcao.pedido_exclusao (
  conta_id uuid PRIMARY KEY REFERENCES balcao.conta (id),
  pedido_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  executar_em timestamptz NOT NULL,
  cancelado_em timestamptz,
  iniciado_em timestamptz,
  concluido_em timestamptz,
  estado text NOT NULL DEFAULT 'pedido' CHECK (estado IN ('pedido','cancelado','bloqueado','apagando','atrasado','concluido')),
  etapa text CHECK (etapa IN ('diario','anuncios','dados','externo','varredura','concluido')),   -- PRÓXIMA etapa a executar
  etapas_feitas text[] NOT NULL DEFAULT '{}'::text[],
  tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas >= 0),
  proxima_tentativa_em timestamptz,
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  contato_estava_habilitado boolean NOT NULL DEFAULT false,
  CONSTRAINT pedido_exclusao_cancelado CHECK ((estado = 'cancelado') = (cancelado_em IS NOT NULL)),
  CONSTRAINT pedido_exclusao_concluido CHECK ((estado = 'concluido') = (concluido_em IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS pedido_exclusao_estado ON balcao.pedido_exclusao (estado, executar_em);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['parametro','exportacao','pedido_exclusao'] LOOP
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
GRANT SELECT, INSERT, UPDATE ON balcao.parametro TO balcao_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.exportacao TO balcao_app;
GRANT SELECT, INSERT, UPDATE ON balcao.pedido_exclusao TO balcao_app;
-- O que a exclusão e as retenções precisam apagar ou ajustar nas tabelas antigas (só o mínimo; o dono das tabelas é o próprio balcao_app).
GRANT DELETE ON balcao.consentimento, balcao.revelacao_contato, balcao.notificacao, balcao.sessao, balcao.limite_evento,
                balcao.cadastro_pendente, balcao.evento_seguranca, balcao.supressao, balcao.idempotencia TO balcao_app;
GRANT UPDATE (exportado_em) ON balcao.supressao TO balcao_app;
GRANT UPDATE (texto) ON balcao.denuncia, balcao.contestacao TO balcao_app;
GRANT SELECT ON balcao.denuncia, balcao.contestacao TO balcao_app;

INSERT INTO balcao.parametro (chave, valor) VALUES ('exclusao_carencia_dias', 7) ON CONFLICT (chave) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. exigir_acao: igual à 0130, mais o bloqueio da carência
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.exigir_acao(p_sessao jsonb, p_acao text, p_reautenticacao boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_papeis jsonb := p_sessao -> 'papeis';
BEGIN
  IF p_sessao IS NULL OR p_sessao ->> 'escopo' <> 'normal' THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF p_acao NOT IN ('ler','publicar','revelar_contato','contestar','exportar','excluir','moderar','administrar','denunciar') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_sessao ->> 'estado' = 'banida' AND p_acao NOT IN ('ler','contestar','exportar','excluir') THEN
    RETURN interno.erro(403, 'CONTA_BANIDA');
  END IF;
  IF p_sessao ->> 'estado' = 'suspensa' AND p_acao IN ('publicar','revelar_contato','moderar','administrar','denunciar') THEN
    RETURN interno.erro(403, 'CONTA_SUSPENSA');
  END IF;
  IF p_acao IN ('publicar','revelar_contato') AND p_sessao ->> 'conta_id' IS NOT NULL
     AND EXISTS (SELECT 1 FROM balcao.pedido_exclusao x WHERE x.conta_id = (p_sessao ->> 'conta_id')::uuid AND x.estado = 'pedido') THEN
    RETURN interno.erro(403, 'CONTA_EM_EXCLUSAO');
  END IF;
  IF p_acao = 'moderar' AND NOT (v_papeis ? 'moderador' OR v_papeis ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  IF p_acao = 'administrar' AND NOT (v_papeis ? 'admin') THEN RETURN interno.erro(403, 'PAPEL_NAO_PERMITIDO'); END IF;
  IF p_reautenticacao AND (p_sessao -> 'reautenticado_ate') = 'null'::jsonb THEN RETURN interno.erro(403, 'REAUTENTICACAO_NECESSARIA'); END IF;
  RETURN NULL;
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Exportação (A35)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.dia_br()
RETURNS date LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT (pg_catalog.clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date $f$;

-- Só dados do próprio dono. Nunca e-mail, telefone nem texto de terceiros (avaliação recebida sai só com nota e data).
CREATE OR REPLACE FUNCTION interno.exportacao_montar(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'perfil', (SELECT pg_catalog.jsonb_build_object('id', c.id, 'nome', c.nome, 'uf', c.uf, 'cidade', c.cidade, 'criada_em', interno.iso(c.criada_em),
                 'email_confirmado', c.email_confirmado_em IS NOT NULL) FROM balcao.conta c WHERE c.id = p_conta),
    'anuncios', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', a.id, 'codigo', '#NUM-' || a.numero, 'estado', a.estado, 'tipo', a.tipo,
                 'categoria', a.categoria, 'titulo', a.titulo, 'descricao', a.descricao, 'preco_centavos', a.preco_centavos, 'quantidade', a.quantidade,
                 'replica', a.replica, 'procedencia', a.procedencia, 'criado_em', interno.iso(a.criado_em)) ORDER BY a.numero)
                 FROM balcao.anuncio a WHERE a.dono_id = p_conta AND a.conteudo_apagado_em IS NULL), '[]'::jsonb),
    'interesses', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('anuncio_id', i.anuncio_id, 'em', interno.iso(i.em)) ORDER BY i.em, i.anuncio_id)
                 FROM balcao.interesse i WHERE i.conta_id = p_conta), '[]'::jsonb),
    'avaliacoes', pg_catalog.jsonb_build_object(
      'feitas', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', v.id, 'nota', v.nota, 'comentario', v.comentario, 'em', interno.iso(v.em)) ORDER BY v.em, v.id)
                 FROM balcao.avaliacao v WHERE v.avaliador_id = p_conta), '[]'::jsonb),
      'recebidas', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('nota', v.nota, 'em', interno.iso(v.em)) ORDER BY v.em, v.id)
                 FROM balcao.avaliacao v WHERE v.avaliado_id = p_conta AND v.estado = 'visivel'), '[]'::jsonb)),
    'consentimentos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tipo', k.tipo, 'versao', k.versao, 'acao', k.acao, 'em', interno.iso(k.criado_em)) ORDER BY k.id)
                 FROM balcao.consentimento k WHERE k.conta_id = p_conta), '[]'::jsonb))
$f$;

-- Uma por dia de Brasília. O token só aparece aqui, uma vez: no banco fica o hash.
CREATE OR REPLACE FUNCTION api.exportacao_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_token text; v_exp timestamptz; v_id uuid; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'exportar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  IF EXISTS (SELECT 1 FROM balcao.exportacao WHERE conta_id = v_conta AND dia = interno.dia_br()) THEN RETURN interno.erro(429, 'LIMITE_ATINGIDO'); END IF;
  v_token := pg_catalog.replace(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, '-', '');
  v_exp := v_agora + interval '24 hours';
  INSERT INTO balcao.exportacao (conta_id, token_hash, dados, dia, criada_em, expira_em)
  VALUES (v_conta, interno.hash64(v_token), interno.exportacao_montar(v_conta), interno.dia_br(), v_agora, v_exp) RETURNING id INTO v_id;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('token', v_token, 'expira_em', interno.iso(v_exp)));
END $f$;

-- Link de 24 h que exige também a sessão do dono. Token de outra pessoa, vencido ou inexistente: o mesmo 404.
CREATE OR REPLACE FUNCTION api.exportacao_ler(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; x balcao.exportacao%ROWTYPE;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'exportar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['token']) OR pg_catalog.jsonb_typeof(p_dados -> 'token') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'token') !~ '^[A-Za-z0-9_-]{32,128}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT * INTO x FROM balcao.exportacao WHERE token_hash = interno.hash64(p_dados ->> 'token') AND conta_id = v_conta
     AND expira_em > pg_catalog.clock_timestamp() AND dados IS NOT NULL;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('gerada_em', interno.iso(x.criada_em), 'expira_em', interno.iso(x.expira_em), 'dados', x.dados));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Exclusão: pedido e cancelamento
-- ---------------------------------------------------------------------------
-- Pausa (origem 'exclusao') todo anúncio que aparece ou pode aparecer: ativo, pendente, pausado e vendido (vendido some pela regra de visibilidade).
CREATE OR REPLACE FUNCTION interno.exclusao_pausar(p_conta uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE a record; r jsonb; n integer := 0;
BEGIN
  FOR a IN SELECT id FROM balcao.anuncio WHERE dono_id = p_conta AND estado IN ('ativo','pendente','pausado','vendido') ORDER BY id LOOP
    r := interno.pausa_registrar(a.id, 'exclusao', 'sistema', NULL, 'exclusao_pedida', NULL, NULL);
    IF (r ->> 'status')::integer >= 400 THEN RAISE EXCEPTION 'pausa de exclusão falhou' USING ERRCODE = 'internal_error'; END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $f$;

CREATE OR REPLACE FUNCTION api.exclusao_pedir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v jsonb; v_e jsonb; v_conta uuid; p balcao.pedido_exclusao%ROWTYPE; v_dias integer; v_hab boolean; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_req text := p_ctx ->> 'req_id'; v_cancelado boolean := false;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'excluir', true);
  IF v_e IS NOT NULL THEN
    IF v_e -> 'corpo' ->> 'codigo' = 'REAUTENTICACAO_NECESSARIA' THEN RETURN interno.erro(403, 'REAUTENTICACAO_INCOMPLETA'); END IF;
    RETURN v_e;
  END IF;
  v_conta := (v ->> 'conta_id')::uuid;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = v_conta FOR UPDATE;
  IF FOUND THEN
    v_cancelado := p.estado = 'cancelado';
    IF p.estado = 'pedido' THEN
      RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', 'carencia', 'pedido_em', interno.iso(p.pedido_em), 'executar_em', interno.iso(p.executar_em)));
    ELSIF p.estado <> 'cancelado' THEN
      RETURN interno.erro(409, 'EXCLUSAO_EXECUTANDO');
    END IF;
  END IF;
  SELECT valor INTO v_dias FROM balcao.parametro WHERE chave = 'exclusao_carencia_dias';
  v_dias := COALESCE(v_dias, 7);
  v_hab := COALESCE((interno.contato_ler(v_conta) ->> 'habilitado')::boolean, false);
  IF v_cancelado THEN
    UPDATE balcao.pedido_exclusao SET estado = 'pedido', pedido_em = v_agora, executar_em = v_agora + v_dias * interval '1 day', cancelado_em = NULL, iniciado_em = NULL,
           etapa = NULL, etapas_feitas = '{}'::text[], tentativas = 0, proxima_tentativa_em = NULL, erro_codigo = NULL, contato_estava_habilitado = v_hab
     WHERE conta_id = v_conta;
  ELSE
    INSERT INTO balcao.pedido_exclusao (conta_id, pedido_em, executar_em, contato_estava_habilitado) VALUES (v_conta, v_agora, v_agora + v_dias * interval '1 day', v_hab);
  END IF;
  PERFORM interno.exclusao_pausar(v_conta);
  PERFORM interno.contato_habilitar(v_conta, false);
  INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('exclusao', v_conta::text, 'pedida');
  PERFORM interno.auditar(v_conta, 'usuario', 'conta.exclusao_pedir', 'conta', v_conta, NULL, pg_catalog.jsonb_build_object('estado', 'pedido'), v_req);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', 'carencia', 'pedido_em', interno.iso(v_agora), 'executar_em', interno.iso(v_agora + v_dias * interval '1 day')));
END $f$;

-- Cancelar desfaz só o que a pausa de exclusão fez: fecha as pausas 'exclusao' e reativa o anúncio que só estava pausado por elas.
-- Pausa de dono, moderador, denúncia ou suspensão continua aberta e continua mandando.
CREATE OR REPLACE FUNCTION api.exclusao_cancelar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v jsonb; v_e jsonb; v_conta uuid; p balcao.pedido_exclusao%ROWTYPE; v_ids uuid[]; v_agora timestamptz := pg_catalog.clock_timestamp(); v_req text := p_ctx ->> 'req_id';
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'excluir', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_conta := (v ->> 'conta_id')::uuid;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = v_conta FOR UPDATE;
  IF NOT FOUND OR p.estado = 'cancelado' THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF p.estado <> 'pedido' THEN RETURN interno.erro(409, 'EXCLUSAO_EXECUTANDO'); END IF;
  WITH fechadas AS (
    UPDATE balcao.pausa SET encerrada_em = v_agora, encerrada_por = v_conta
     WHERE encerrada_em IS NULL AND origem = 'exclusao' AND anuncio_id IN (SELECT id FROM balcao.anuncio WHERE dono_id = v_conta)
     RETURNING anuncio_id)
  SELECT COALESCE(pg_catalog.array_agg(anuncio_id), '{}'::uuid[]) INTO v_ids FROM fechadas;
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo, req_id)
  SELECT a.id, 'pausado', 'ativo', 'dono', v_conta, a.versao + 1, 'exclusao_cancelada', v_req
    FROM balcao.anuncio a
   WHERE a.id = ANY (v_ids) AND a.estado = 'pausado' AND NOT EXISTS (SELECT 1 FROM balcao.pausa x WHERE x.anuncio_id = a.id AND x.encerrada_em IS NULL);
  UPDATE balcao.anuncio a SET estado = 'ativo', versao = a.versao + 1, disponivel_confirmado_em = v_agora
   WHERE a.id = ANY (v_ids) AND a.estado = 'pausado' AND NOT EXISTS (SELECT 1 FROM balcao.pausa x WHERE x.anuncio_id = a.id AND x.encerrada_em IS NULL);
  IF p.contato_estava_habilitado THEN PERFORM interno.contato_habilitar(v_conta, true); END IF;
  UPDATE balcao.pedido_exclusao SET estado = 'cancelado', cancelado_em = v_agora WHERE conta_id = v_conta;
  INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('exclusao', v_conta::text, 'cancelada');
  PERFORM interno.auditar(v_conta, 'usuario', 'conta.exclusao_cancelar', 'conta', v_conta, pg_catalog.jsonb_build_object('estado', 'pedido'), pg_catalog.jsonb_build_object('estado', 'cancelado'), v_req);
  RETURN interno.resp(204, '{}'::jsonb);
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Execução: fase 1 (sem volta, sem esperar backup) e fase 2 (etapas repetíveis)
-- ---------------------------------------------------------------------------
-- Fase 1: a conta deixa de existir para o site e para o login. Nada aqui espera backup, Storage ou Auth.
CREATE OR REPLACE FUNCTION interno.exclusao_fase1(p_conta uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  UPDATE balcao.conta SET estado = 'excluindo', nome = NULL, uf = NULL, cidade = NULL, versao = versao + 1 WHERE id = p_conta;
  PERFORM interno.revogar_sessoes(p_conta, NULL, 'conta');
  DELETE FROM balcao.papel WHERE conta_id = p_conta;
  PERFORM interno.contato_habilitar(p_conta, false);
  PERFORM interno.outbox_cancelar_dono(p_conta);
  UPDATE balcao.negociacao SET estado = 'cancelada' WHERE estado = 'aguardando' AND (vendedor_id = p_conta OR comprador_id = p_conta);
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, motivo)
  SELECT id, estado, 'removido', 'sistema', NULL, versao + 1, 'exclusao' FROM balcao.anuncio WHERE dono_id = p_conta AND estado <> 'removido';
  UPDATE balcao.anuncio SET estado = 'removido', removido_em = v_agora, removido_por_tipo = 'exclusao', vendido_em = NULL, confirmado_venda_em = NULL, versao = versao + 1
   WHERE dono_id = p_conta AND estado <> 'removido';
  INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('exclusao', p_conta::text, 'executada');
  PERFORM interno.auditar(NULL, 'sistema', 'conta.exclusao_executar', 'conta', p_conta, pg_catalog.jsonb_build_object('estado', 'ativa'), pg_catalog.jsonb_build_object('estado', 'excluindo'), NULL);
  UPDATE balcao.pedido_exclusao SET estado = 'apagando', iniciado_em = v_agora, etapa = 'diario', etapas_feitas = ARRAY['fase1'], tentativas = 0,
         proxima_tentativa_em = v_agora, erro_codigo = NULL WHERE conta_id = p_conta;
END $f$;

-- Estado do atraso (plano 12): 24 h = bloqueado; 7 dias = atrasado. Nunca vira "concluido" por prazo.
CREATE OR REPLACE FUNCTION interno.exclusao_estado_atraso(p_executar_em timestamptz)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT CASE WHEN pg_catalog.clock_timestamp() - p_executar_em >= interval '7 days' THEN 'atrasado'
                WHEN pg_catalog.clock_timestamp() - p_executar_em >= interval '24 hours' THEN 'bloqueado' ELSE 'apagando' END $f$;

-- Avança UMA conta o quanto der. Cada etapa roda numa subtransação: se falhar, as anteriores ficam gravadas e esta se repete na próxima chamada.
-- Devolve o estado do pedido. Idempotente e segura em corrida (trava a conta e o pedido).
CREATE OR REPLACE FUNCTION interno.exclusao_avancar(p_conta uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  p balcao.pedido_exclusao%ROWTYPE; v_agora timestamptz; v_cod text; v_voltar text; a record; r jsonb; v_prox text; v_n integer; v_hash text;
BEGIN
  PERFORM 1 FROM balcao.conta WHERE id = p_conta FOR UPDATE;
  SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = p_conta FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'inexistente'; END IF;
  IF p.estado NOT IN ('pedido','apagando','bloqueado','atrasado') THEN RETURN p.estado; END IF;
  v_agora := pg_catalog.clock_timestamp();
  IF p.estado = 'pedido' THEN
    IF p.executar_em > v_agora OR COALESCE(p.proxima_tentativa_em, p.executar_em) > v_agora THEN RETURN 'pedido'; END IF;
    BEGIN
      PERFORM interno.exclusao_fase1(p_conta);
    EXCEPTION WHEN OTHERS THEN
      UPDATE balcao.pedido_exclusao SET erro_codigo = 'FALHA_FASE1', tentativas = tentativas + 1,
             proxima_tentativa_em = v_agora + LEAST(60 * (2 ^ LEAST(tentativas, 6))::integer, 3600) * interval '1 second' WHERE conta_id = p_conta;
      RETURN 'pedido';
    END;
    SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = p_conta;
  END IF;
  LOOP
    EXIT WHEN p.etapa = 'concluido';
    v_cod := NULL; v_voltar := NULL;
    BEGIN
      IF p.etapa = 'diario' THEN
        -- Fase 2 só depois que o diário com este pedido foi conferido no Drive (supressão marcada como exportada).
        IF NOT EXISTS (SELECT 1 FROM balcao.supressao WHERE tipo = 'exclusao' AND referencia = p_conta::text AND efeito = 'executada' AND exportado_em IS NOT NULL) THEN
          v_cod := 'AGUARDANDO_DIARIO';
        END IF;
      ELSIF p.etapa = 'anuncios' THEN
        FOR a IN SELECT id FROM balcao.anuncio WHERE dono_id = p_conta AND conteudo_apagado_em IS NULL ORDER BY id LOOP
          r := interno.limpar_anuncio(a.id, 'conteudo', false);
          IF (r ->> 'status')::integer >= 400 OR (r -> 'corpo' ->> 'adiado') IS NOT NULL THEN RAISE EXCEPTION 'limpeza do anúncio não concluída' USING ERRCODE = 'internal_error'; END IF;
        END LOOP;
        -- Fotos soltas (reservadas, privadas) também entram na fila do Storage. A linha só sai quando o Storage confirmar.
        UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL, alt = NULL, phash = NULL, reservado_ate = NULL,
               sha256 = COALESCE(sha256, interno.hash64(id::text)), bytes = COALESCE(bytes, 1), largura = COALESCE(largura, 1), altura = COALESCE(altura, 1)
         WHERE dono_id = p_conta AND estado <> 'apagar';
      ELSIF p.etapa = 'dados' THEN
        SELECT email_hmac INTO v_hash FROM balcao.conta WHERE id = p_conta;
        DELETE FROM balcao.favorito WHERE conta_id = p_conta;
        DELETE FROM balcao.interesse WHERE conta_id = p_conta;
        DELETE FROM balcao.bloqueio WHERE bloqueador_id = p_conta OR bloqueado_id = p_conta;
        DELETE FROM balcao.notificacao WHERE conta_id = p_conta;
        DELETE FROM balcao.exportacao WHERE conta_id = p_conta;
        DELETE FROM balcao.idempotencia WHERE conta_id = p_conta;
        DELETE FROM balcao.sessao WHERE conta_id = p_conta;
        DELETE FROM balcao.consentimento WHERE conta_id = p_conta;
        DELETE FROM balcao.troca_email WHERE conta_id = p_conta;
        IF v_hash IS NOT NULL THEN DELETE FROM balcao.cadastro_pendente WHERE email_hmac = v_hash; END IF;
        PERFORM interno.contato_apagar(p_conta);
        PERFORM interno.email_apagar(p_conta);
        UPDATE balcao.avaliacao SET avaliador_id = NULL, comentario = NULL WHERE avaliador_id = p_conta;
        UPDATE balcao.avaliacao SET avaliado_id = NULL, comentario = NULL WHERE avaliado_id = p_conta;
        UPDATE balcao.negociacao SET dados_comparacao = NULL WHERE vendedor_id = p_conta OR comprador_id = p_conta;
        UPDATE balcao.negociacao SET vendedor_id = NULL WHERE vendedor_id = p_conta;
        UPDATE balcao.negociacao SET comprador_id = NULL WHERE comprador_id = p_conta;
        UPDATE balcao.denuncia SET texto = NULL WHERE denunciante_id = p_conta AND texto IS NOT NULL;
        UPDATE balcao.contestacao SET texto = NULL WHERE autor_id = p_conta AND texto IS NOT NULL;
        UPDATE balcao.conta SET email_hmac = NULL, nome = NULL, uf = NULL, cidade = NULL WHERE id = p_conta;
      ELSIF p.etapa = 'externo' THEN
        -- Auth: job interno da outbox (o BFF apaga o usuário e conclui o job). Storage: fotos em 'apagar' (fila própria).
        PERFORM interno.outbox_enfileirar('interno', 'apagar_auth', 'excl-auth:' || p_conta::text, p_conta, 0);
        IF NOT EXISTS (SELECT 1 FROM balcao.outbox WHERE chave_dedupe = 'excl-auth:' || p_conta::text AND estado = 'concluida') THEN
          v_cod := 'AGUARDANDO_EXTERNO';
        ELSIF EXISTS (SELECT 1 FROM balcao.foto WHERE dono_id = p_conta) THEN
          v_cod := 'AGUARDANDO_EXTERNO';
        END IF;
      ELSIF p.etapa = 'varredura' THEN
        SELECT (SELECT pg_catalog.count(*) FROM balcao.favorito WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.interesse WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.bloqueio WHERE bloqueador_id = p_conta OR bloqueado_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.notificacao WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.exportacao WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.idempotencia WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.sessao WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.consentimento WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.troca_email WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.foto WHERE dono_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.anuncio WHERE dono_id = p_conta AND conteudo_apagado_em IS NULL)
             + (SELECT pg_catalog.count(*) FROM balcao.avaliacao WHERE avaliador_id = p_conta OR avaliado_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.negociacao WHERE vendedor_id = p_conta OR comprador_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.conta WHERE id = p_conta AND (nome IS NOT NULL OR uf IS NOT NULL OR cidade IS NOT NULL OR email_hmac IS NOT NULL))
             + CASE WHEN interno.contato_ler(p_conta) IS NOT NULL THEN 1 ELSE 0 END
             + CASE WHEN interno.email_ler(p_conta) IS NOT NULL THEN 1 ELSE 0 END
          INTO v_n;
        IF v_n > 0 THEN
          v_cod := 'RESIDUO'; v_voltar := 'anuncios';
        ELSE
          UPDATE balcao.conta SET estado = 'excluida', versao = versao + 1 WHERE id = p_conta;
          UPDATE balcao.pedido_exclusao SET estado = 'concluido', concluido_em = pg_catalog.clock_timestamp(), etapa = 'concluido',
                 etapas_feitas = etapas_feitas || 'varredura'::text, erro_codigo = NULL, proxima_tentativa_em = NULL WHERE conta_id = p_conta;
          INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('exclusao', p_conta::text, 'concluida');
          PERFORM interno.auditar(NULL, 'sistema', 'conta.exclusao_concluir', 'conta', p_conta, pg_catalog.jsonb_build_object('estado', 'excluindo'), pg_catalog.jsonb_build_object('estado', 'excluida'), NULL);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_cod := 'FALHA_' || pg_catalog.upper(p.etapa); v_voltar := NULL;
    END;
    IF v_cod IS NOT NULL THEN
      UPDATE balcao.pedido_exclusao SET erro_codigo = v_cod, tentativas = tentativas + 1, etapa = COALESCE(v_voltar, etapa),
             estado = interno.exclusao_estado_atraso(executar_em),
             proxima_tentativa_em = pg_catalog.clock_timestamp() + LEAST(60 * (2 ^ LEAST(tentativas, 6))::integer, 3600) * interval '1 second'
       WHERE conta_id = p_conta;
      SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = p_conta;
      RETURN p.estado;
    END IF;
    SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = p_conta;
    EXIT WHEN p.estado = 'concluido';
    v_prox := CASE p.etapa WHEN 'diario' THEN 'anuncios' WHEN 'anuncios' THEN 'dados' WHEN 'dados' THEN 'externo' WHEN 'externo' THEN 'varredura' END;
    UPDATE balcao.pedido_exclusao SET etapas_feitas = etapas_feitas || p.etapa, etapa = v_prox, erro_codigo = NULL, tentativas = 0
     WHERE conta_id = p_conta;
    SELECT * INTO p FROM balcao.pedido_exclusao WHERE conta_id = p_conta;
  END LOOP;
  RETURN p.estado;
END $f$;

-- ---------------------------------------------------------------------------
-- 6. EXECUTE por assinatura e fechamento (igual à 0141)
-- ---------------------------------------------------------------------------
REVOKE REFERENCES ON TABLE balcao.conta FROM balcao_app;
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
