-- 0400 (M4, 06/12/2026): página do Facebook (F11), catálogo do dia (A92/A93) e referência de preços (6.6, A94).
-- A 0100 a 0300 NÃO são alteradas: só tabelas novas, uma coluna na conta e funções novas. Reaplicável.
-- Facebook: o banco decide O QUE publicar e retirar (conciliação a cada tick); o BFF só executa na Graph API com o token
-- que nunca passa pelo banco. Sem FK para o anúncio: a retirada termina mesmo depois da exclusão (plano 6.1).
-- Catálogo: calculado na hora a partir dos anúncios públicos (retirar um anúncio tira do catálogo sozinho). O envio
-- pelo WhatsApp é uma vez por dia, só para quem pediu (opt-in "catalogo") e pela mesma fila/tetos do M3.
-- Referência: só negociação confirmada pelas duas partes (amostra_valida da 0140), nunca "preço justo".
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Tabelas e coluna nova
-- ---------------------------------------------------------------------------
ALTER TABLE balcao.conta ADD COLUMN IF NOT EXISTS facebook_consentido_em timestamptz;

-- Um post por anúncio (a página nunca repete o mesmo anúncio). anuncio_id sem FK.
CREATE TABLE IF NOT EXISTS balcao.fb_post (
  anuncio_id uuid PRIMARY KEY,
  numero bigint NOT NULL,
  estado text NOT NULL DEFAULT 'publicar' CHECK (estado IN ('publicar','incerto','publicado','retirar','retirado','cancelado','descartado')),
  post_id text CHECK (post_id IS NULL OR post_id ~ '^[0-9_]{1,80}$'),
  tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 1000),
  disponivel_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reservado_ate timestamptz,
  executor text CHECK (executor IS NULL OR executor ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  publicado_em timestamptz,
  retirado_em timestamptz,
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  CONSTRAINT fb_post_reserva CHECK ((reservado_ate IS NULL) = (executor IS NULL)),
  CONSTRAINT fb_post_publicado CHECK (estado NOT IN ('publicado','retirar') OR post_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS fb_post_fila ON balcao.fb_post (disponivel_em) WHERE estado IN ('publicar','incerto','retirar');
CREATE INDEX IF NOT EXISTS fb_post_publicado_em ON balcao.fb_post (publicado_em) WHERE publicado_em IS NOT NULL;

-- Catálogo enviado pelo WhatsApp: um por dia (horário de Brasília). Só contagem: os itens saem da busca pública.
CREATE TABLE IF NOT EXISTS balcao.catalogo_dia (
  dia date PRIMARY KEY,
  itens integer NOT NULL CHECK (itens >= 0),
  envios integer NOT NULL DEFAULT 0 CHECK (envios >= 0),
  gerado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fb_post','catalogo_dia'] LOOP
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
-- 2. Referência de preços (6.6, A94)
-- ---------------------------------------------------------------------------
-- Denominação comparável: sem espaços sobrando, minúscula e sem acento ("2000 RÉIS" = "2000 reis"). O banco usa
-- a ordenação C, em que lower() não mexe em letra acentuada: por isso o translate explícito.
CREATE OR REPLACE FUNCTION interno.denominacao_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT pg_catalog.lower(pg_catalog.translate(pg_catalog.regexp_replace(pg_catalog.btrim(p), '\s+', ' ', 'g'),
     'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç', 'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')) $f$;

-- Pública. Casa tipo, denominação (sem diferença de maiúsculas/espaços), ano e conservação, nas negociações confirmadas
-- dos últimos 24 meses. Abaixo de 5 amostras só devolve a contagem (nunca a faixa).
CREATE OR REPLACE FUNCTION api.referencia_preco(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_den text; v_n integer; v_min bigint; v_max bigint; v_de timestamptz; v_ate timestamptz; c_minimo constant integer := 5;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','denominacao','ano','conservacao'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR (p_dados ->> 'tipo') <> ALL (ARRAY['moeda','cedula','selo','medalha','outro'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'denominacao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'denominacao') NOT BETWEEN 1 AND 60
     OR NOT interno.num_ok(p_dados -> 'ano', 1, 2100, true)
     OR pg_catalog.jsonb_typeof(p_dados -> 'conservacao') IS DISTINCT FROM 'string' OR (p_dados ->> 'conservacao') <> ALL (ARRAY['FDC','SOB','MBC','BC','R']) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_den := interno.denominacao_norm(p_dados ->> 'denominacao');
  SELECT pg_catalog.count(*), pg_catalog.min(n.valor_declarado), pg_catalog.max(n.valor_declarado), pg_catalog.min(n.confirmada_em), pg_catalog.max(n.confirmada_em)
    INTO v_n, v_min, v_max, v_de, v_ate
    FROM balcao.negociacao n
   WHERE n.estado = 'confirmada' AND n.valor_declarado IS NOT NULL AND n.confirmada_em > pg_catalog.clock_timestamp() - interval '24 months'
     AND (n.dados_comparacao ->> 'amostra_valida') = 'true'
     AND n.dados_comparacao ->> 'tipo' = p_dados ->> 'tipo'
     AND interno.denominacao_norm(n.dados_comparacao #>> '{item,denominacao}') = v_den
     AND n.dados_comparacao #>> '{item,ano}' = p_dados ->> 'ano'
     AND n.dados_comparacao #>> '{item,conservacao}' = p_dados ->> 'conservacao';
  IF v_n < c_minimo THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', false, 'n', v_n, 'minimo', c_minimo));
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', true, 'n', v_n, 'minimo', c_minimo,
    'menor_centavos', v_min, 'maior_centavos', v_max, 'de', interno.iso(v_de), 'ate', interno.iso(v_ate)));
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Catálogo do dia (A92, A93)
-- ---------------------------------------------------------------------------
-- Anúncios públicos aprovados nas últimas 24 h (até 60), sem contato: código, título, preço, UF do vendedor e foto principal.
CREATE OR REPLACE FUNCTION interno.catalogo_itens(p_limite integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(x.j ORDER BY x.em DESC, x.id DESC), '[]'::jsonb) FROM (
    SELECT a.id, a.aprovado_em AS em, pg_catalog.jsonb_build_object(
      'codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'tipo', a.tipo, 'preco_centavos', a.preco_centavos,
      'preco_formatado', interno.preco_fmt(a.preco_centavos), 'replica', a.replica, 'uf', c.uf, 'aprovado_em', interno.iso(a.aprovado_em),
      'foto', (SELECT pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura)
                 FROM balcao.foto f WHERE f.anuncio_id = a.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1)) AS j
      FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id AND c.estado = 'ativa'
     WHERE a.estado = 'ativo' AND a.aprovado_em > pg_catalog.clock_timestamp() - interval '24 hours' AND interno.anuncio_publico(a.id)
     ORDER BY a.aprovado_em DESC, a.id DESC LIMIT p_limite
  ) x
$f$;

CREATE OR REPLACE FUNCTION api.catalogo_hoje(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_itens jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_itens := interno.catalogo_itens(60);
  -- sem novidade, sem catálogo (A92: nunca um catálogo vazio)
  IF pg_catalog.jsonb_array_length(v_itens) = 0 THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('gerado_em', interno.iso(pg_catalog.clock_timestamp()), 'itens', v_itens));
END $f$;

-- Interna (tick do BFF): a partir das 19 h de Brasília, uma vez por dia, põe na fila do WhatsApp um aviso curto com o link
-- do catálogo para cada número com opt-in "catalogo" que não mandou SAIR. Sem novidade, não envia nada.
CREATE OR REPLACE FUNCTION interno.catalogo_enfileirar_em(v_local timestamp)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_n integer; v_envios integer := 0;
BEGIN
  IF EXTRACT(HOUR FROM v_local) < 19 THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'cedo')); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.catalogo_dia'));
  IF EXISTS (SELECT 1 FROM balcao.catalogo_dia WHERE dia = v_local::date) THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'feito')); END IF;
  v_n := pg_catalog.jsonb_array_length(interno.catalogo_itens(60));
  IF v_n > 0 AND EXISTS (SELECT 1 FROM balcao.canal WHERE nome = 'whatsapp' AND ligado) THEN
    INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto)
    SELECT o.numero_hmac, 'catalogo',
           'Catálogo do dia do Balcão Numismático: ' || v_n || CASE WHEN v_n = 1 THEN ' peça nova' ELSE ' peças novas' END
           || ' nas últimas 24 horas. Veja com fotos: {site}/catalogo' || E'\n\n' || 'Para não receber mais, responda SAIR.'
      FROM balcao.wa_optin o JOIN balcao.wa_contato w ON w.numero_hmac = o.numero_hmac AND w.sair_em IS NULL
     WHERE o.tipo = 'catalogo' AND o.saida_em IS NULL;
    GET DIAGNOSTICS v_envios = ROW_COUNT;
  END IF;
  INSERT INTO balcao.catalogo_dia (dia, itens, envios) VALUES (v_local::date, v_n, v_envios);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'gerado', 'itens', v_n, 'envios', v_envios));
END $f$;

CREATE OR REPLACE FUNCTION api.catalogo_enfileirar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados);
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.catalogo_enfileirar_em(pg_catalog.timezone('America/Sao_Paulo', pg_catalog.clock_timestamp()));
END $f$;

-- Opt-in / saída do catálogo pelo robô (A93): "CATALOGO" liga, "CATALOGO PARAR" desliga.
CREATE OR REPLACE FUNCTION api.robo_catalogo(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_num text;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero_hmac','ligar','texto_versao']) OR NOT interno.wa_num_ok(p_dados, 'numero_hmac')
     OR pg_catalog.jsonb_typeof(p_dados -> 'ligar') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_dados -> 'texto_versao') IS DISTINCT FROM 'string' OR (p_dados ->> 'texto_versao') !~ '^[a-z0-9.-]{1,20}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_num := p_dados ->> 'numero_hmac';
  PERFORM 1 FROM balcao.wa_contato WHERE numero_hmac = v_num AND sair_em IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF (p_dados ->> 'ligar')::boolean THEN
    INSERT INTO balcao.wa_optin (numero_hmac, tipo, texto_versao) VALUES (v_num, 'catalogo', p_dados ->> 'texto_versao')
    ON CONFLICT (numero_hmac, tipo) WHERE saida_em IS NULL DO NOTHING;
  ELSE
    UPDATE balcao.wa_optin SET saida_em = pg_catalog.clock_timestamp() WHERE numero_hmac = v_num AND tipo = 'catalogo' AND saida_em IS NULL;
    UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'OPTOUT' WHERE numero_hmac = v_num AND tipo = 'catalogo' AND estado = 'pendente';
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('catalogo', (p_dados ->> 'ligar')::boolean));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Facebook: consentimento do vendedor (F11)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.fb_situacao_json(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'consentido', c.facebook_consentido_em IS NOT NULL, 'consentido_em', interno.iso(c.facebook_consentido_em),
    'canal_ligado', EXISTS (SELECT 1 FROM balcao.canal k WHERE k.nome = 'facebook' AND k.ligado),
    'publicados', (SELECT pg_catalog.count(*) FROM balcao.fb_post p JOIN balcao.anuncio a ON a.id = p.anuncio_id WHERE a.dono_id = c.id AND p.estado = 'publicado'))
  FROM balcao.conta c WHERE c.id = p_conta
$f$;

CREATE OR REPLACE FUNCTION api.facebook_situacao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, interno.fb_situacao_json(v_conta));
END $f$;

-- Dar ou tirar o consentimento. Tirar retira os posts já publicados (a conciliação marca "retirar" no próximo tick, A89).
CREATE OR REPLACE FUNCTION api.facebook_consentir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_sim boolean;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['consentir']) OR pg_catalog.jsonb_typeof(p_dados -> 'consentir') IS DISTINCT FROM 'boolean' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_sim := (p_dados ->> 'consentir')::boolean;
  UPDATE balcao.conta SET facebook_consentido_em = CASE WHEN v_sim THEN COALESCE(facebook_consentido_em, pg_catalog.clock_timestamp()) ELSE NULL END
   WHERE id = v_conta;
  IF NOT v_sim THEN
    UPDATE balcao.fb_post p SET estado = 'cancelado' FROM balcao.anuncio a
     WHERE a.id = p.anuncio_id AND a.dono_id = v_conta AND p.estado = 'publicar' AND p.reservado_ate IS NULL;
    UPDATE balcao.fb_post p SET estado = 'retirar', disponivel_em = pg_catalog.clock_timestamp(), tentativas = 0 FROM balcao.anuncio a
     WHERE a.id = p.anuncio_id AND a.dono_id = v_conta AND p.estado = 'publicado';
    INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('consentimento', v_conta::text, 'revogou:facebook');
  END IF;
  RETURN interno.resp(200, interno.fb_situacao_json(v_conta));
END $f$;

-- ---------------------------------------------------------------------------
-- 5. Facebook: conciliação, fila e resultado (A86–A91)
-- ---------------------------------------------------------------------------
-- O anúncio deve estar na página? Ativo, público, dono ativo e com consentimento.
CREATE OR REPLACE FUNCTION interno.fb_desejado(p_anuncio uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT EXISTS (SELECT 1 FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id
                  WHERE a.id = p_anuncio AND a.estado = 'ativo' AND c.estado = 'ativa' AND c.facebook_consentido_em IS NOT NULL)
         AND interno.anuncio_publico(p_anuncio)
$f$;

CREATE OR REPLACE FUNCTION interno.fb_conciliar()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE k balcao.canal%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO k FROM balcao.canal WHERE nome = 'facebook';
  -- novos: só com o canal ligado, aprovados nas últimas 48 h e depois de o canal ser ligado (ligar não despeja o acervo na página)
  IF k.ligado THEN
    INSERT INTO balcao.fb_post (anuncio_id, numero)
    SELECT a.id, a.numero FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id
     WHERE a.estado = 'ativo' AND c.estado = 'ativa' AND c.facebook_consentido_em IS NOT NULL
       AND a.aprovado_em > GREATEST(v_agora - interval '48 hours', COALESCE(k.alterada_em, v_agora - interval '48 hours'))
       AND interno.anuncio_publico(a.id)
    ON CONFLICT (anuncio_id) DO NOTHING;
  END IF;
  -- não devem mais aparecer: pendente vira cancelado; publicado vira "retirar" (prioridade, A89)
  UPDATE balcao.fb_post SET estado = 'cancelado', erro_codigo = NULL
   WHERE estado = 'publicar' AND reservado_ate IS NULL AND NOT interno.fb_desejado(anuncio_id);
  UPDATE balcao.fb_post SET estado = 'retirar', disponivel_em = v_agora, tentativas = 0, erro_codigo = NULL
   WHERE estado = 'publicado' AND reservado_ate IS NULL AND NOT interno.fb_desejado(anuncio_id);
  -- fila retém 48 h; depois descarta com aviso no painel (A91)
  UPDATE balcao.fb_post SET estado = 'descartado', erro_codigo = COALESCE(erro_codigo, 'PRAZO_48H')
   WHERE estado = 'publicar' AND reservado_ate IS NULL AND criado_em < v_agora - interval '48 hours';
  -- reserva vencida (o BFF caiu no meio): publicar volta como incerto (pode ter saído); retirar volta para a fila
  UPDATE balcao.fb_post SET estado = CASE WHEN estado = 'publicar' THEN 'incerto' ELSE estado END, reservado_ate = NULL, executor = NULL
   WHERE reservado_ate IS NOT NULL AND reservado_ate < v_agora;
END $f$;

-- Interna (tick). Retiradas sempre primeiro e mesmo com o canal desligado (o token pode existir); publicações só com o
-- canal ligado, fora da pausa e no máximo 10 por hora. O retorno leva só dados públicos do anúncio.
CREATE OR REPLACE FUNCTION api.fb_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); k balcao.canal%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_jobs jsonb := '[]'::jsonb; p record; v_hora integer; v_pub boolean;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.fb_post.reservar'));
  PERFORM interno.fb_conciliar();
  v_agora := pg_catalog.clock_timestamp();   -- depois da conciliação: o que ela acabou de pôr na fila já vale
  SELECT * INTO k FROM balcao.canal WHERE nome = 'facebook';
  SELECT pg_catalog.count(*) INTO v_hora FROM balcao.fb_post WHERE publicado_em > v_agora - interval '1 hour';
  v_pub := k.ligado AND k.erro_codigo IS DISTINCT FROM 'AGUARDANDO_CREDENCIAL' AND (k.aberto_ate IS NULL OR k.aberto_ate <= v_agora) AND v_hora < 10;
  FOR p IN
    SELECT * FROM balcao.fb_post
     WHERE reservado_ate IS NULL AND disponivel_em <= v_agora
       AND (estado IN ('retirar','incerto') OR (v_pub AND estado = 'publicar'))
     ORDER BY CASE estado WHEN 'retirar' THEN 0 WHEN 'incerto' THEN 1 ELSE 2 END, disponivel_em, criado_em
     LIMIT 5 FOR UPDATE SKIP LOCKED
  LOOP
    -- no máximo 1 publicação por tick (ritmo de página, não de robô)
    IF p.estado = 'publicar' AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_jobs) j WHERE j ->> 'acao' = 'publicar') THEN CONTINUE; END IF;
    UPDATE balcao.fb_post SET reservado_ate = v_agora + interval '2 minutes', executor = p_dados ->> 'executor', tentativas = tentativas + 1
     WHERE anuncio_id = p.anuncio_id;
    v_jobs := v_jobs || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'anuncio_id', p.anuncio_id, 'numero', p.numero, 'post_id', p.post_id,
      'acao', CASE p.estado WHEN 'retirar' THEN 'retirar' WHEN 'incerto' THEN 'conferir' ELSE 'publicar' END,
      'anuncio', CASE WHEN p.estado = 'retirar' THEN NULL ELSE (
        SELECT pg_catalog.jsonb_build_object('codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'preco_formatado', interno.preco_fmt(a.preco_centavos),
                 'tipo', a.tipo, 'replica', a.replica, 'uf', c.uf)
          FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id WHERE a.id = p.anuncio_id) END));
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('jobs', v_jobs, 'canal_ligado', k.ligado));
END $f$;

-- Resultado de um job do Facebook.
--   publicar:  ok (post_id) | incerto | falha (codigo, degradar)
--   conferir:  achado (post_id) | nao_achado | falha
--   retirar:   ok | nao_existe | falha
-- degradar = token vencido, permissão tirada, limite da Meta ou página errada: o canal fica "degradado" por 15 min
-- (a verificação seguinte reabre) sem afetar o site (A91). 5 falhas seguidas também degradam.
CREATE OR REPLACE FUNCTION api.fb_resultado(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); p balcao.fb_post%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_res text; v_cod text; v_esp interval;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id','executor','resultado','post_id','codigo','degradar'])
     OR interno.uuid_ou_nulo(p_dados ->> 'anuncio_id') IS NULL OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$'
     OR (p_dados ->> 'resultado') IS NULL OR (p_dados ->> 'resultado') <> ALL (ARRAY['ok','incerto','falha','achado','nao_achado','nao_existe'])
     OR (p_dados ? 'post_id' AND (pg_catalog.jsonb_typeof(p_dados -> 'post_id') IS DISTINCT FROM 'string' OR (p_dados ->> 'post_id') !~ '^[0-9_]{1,80}$'))
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$'))
     OR (p_dados ? 'degradar' AND pg_catalog.jsonb_typeof(p_dados -> 'degradar') IS DISTINCT FROM 'boolean') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO p FROM balcao.fb_post WHERE anuncio_id = (p_dados ->> 'anuncio_id')::uuid FOR UPDATE;
  IF NOT FOUND OR p.executor IS DISTINCT FROM p_dados ->> 'executor' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  v_res := p_dados ->> 'resultado'; v_cod := p_dados ->> 'codigo';
  IF v_res IN ('ok','achado') AND p.estado IN ('publicar','incerto') AND NOT p_dados ? 'post_id' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_esp := CASE WHEN p.tentativas <= 1 THEN interval '1 minute' WHEN p.tentativas = 2 THEN interval '5 minutes' ELSE interval '15 minutes' END;
  IF p.estado = 'retirar' THEN
    IF v_res IN ('ok','nao_existe') THEN
      UPDATE balcao.fb_post SET estado = 'retirado', retirado_em = v_agora, reservado_ate = NULL, executor = NULL, erro_codigo = NULL WHERE anuncio_id = p.anuncio_id;
    ELSE
      UPDATE balcao.fb_post SET reservado_ate = NULL, executor = NULL, disponivel_em = v_agora + v_esp, erro_codigo = COALESCE(v_cod, 'FALHA') WHERE anuncio_id = p.anuncio_id;
    END IF;
  ELSIF v_res IN ('ok','achado') THEN
    UPDATE balcao.fb_post SET estado = 'publicado', post_id = p_dados ->> 'post_id', publicado_em = COALESCE(publicado_em, v_agora),
           reservado_ate = NULL, executor = NULL, erro_codigo = NULL WHERE anuncio_id = p.anuncio_id;
  ELSIF v_res = 'incerto' THEN
    UPDATE balcao.fb_post SET estado = 'incerto', reservado_ate = NULL, executor = NULL, disponivel_em = v_agora + interval '1 minute', erro_codigo = 'INCERTO'
     WHERE anuncio_id = p.anuncio_id;
  ELSIF v_res = 'nao_achado' THEN
    -- não saiu: volta a "publicar" (a conciliação cancela se não for mais desejado)
    UPDATE balcao.fb_post SET estado = 'publicar', reservado_ate = NULL, executor = NULL, disponivel_em = v_agora, erro_codigo = NULL WHERE anuncio_id = p.anuncio_id;
  ELSE
    UPDATE balcao.fb_post SET reservado_ate = NULL, executor = NULL, disponivel_em = v_agora + v_esp, erro_codigo = COALESCE(v_cod, 'FALHA') WHERE anuncio_id = p.anuncio_id;
  END IF;
  IF v_res = 'incerto' THEN
    NULL;   -- não sabe se saiu: não conta nem como sucesso nem como falha do canal
  ELSIF v_res <> 'falha' THEN
    UPDATE balcao.canal SET falhas = 0, estado = CASE WHEN ligado THEN 'ok' ELSE estado END, aberto_ate = NULL,
           erro_codigo = CASE WHEN erro_codigo = 'AGUARDANDO_CREDENCIAL' THEN erro_codigo ELSE NULL END, ultima_checagem = v_agora
     WHERE nome = 'facebook';
  ELSE
    UPDATE balcao.canal SET falhas = falhas + 1, ultima_checagem = v_agora,
           estado = CASE WHEN ligado AND (COALESCE((p_dados ->> 'degradar')::boolean, false) OR falhas + 1 >= 5) THEN 'degradado' ELSE estado END,
           aberto_ate = CASE WHEN COALESCE((p_dados ->> 'degradar')::boolean, false) OR falhas + 1 >= 5 THEN v_agora + interval '15 minutes' ELSE aberto_ate END,
           erro_codigo = COALESCE(v_cod, 'FALHA')
     WHERE nome = 'facebook';
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', (SELECT estado FROM balcao.fb_post WHERE anuncio_id = p.anuncio_id)));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. Facebook: painel do admin e verificação da página (A86, A90)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.fb_admin_json()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'ligado', k.ligado, 'estado', k.estado, 'erro_codigo', k.erro_codigo, 'ultima_checagem', interno.iso(k.ultima_checagem),
    'versao', k.versao,
    'fila', pg_catalog.jsonb_build_object(
      'publicar', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE estado IN ('publicar','incerto')),
      'publicados', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE estado = 'publicado'),
      'retirar', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE estado = 'retirar'),
      'retirar_com_falha', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE estado = 'retirar' AND tentativas >= 3),
      'descartados_7d', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE estado = 'descartado' AND criado_em > pg_catalog.clock_timestamp() - interval '9 days'),
      'publicados_24h', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE publicado_em > pg_catalog.clock_timestamp() - interval '24 hours')),
    'consentimentos', (SELECT pg_catalog.count(*) FROM balcao.conta WHERE facebook_consentido_em IS NOT NULL AND estado = 'ativa'))
  FROM balcao.canal k WHERE k.nome = 'facebook'
$f$;

CREATE OR REPLACE FUNCTION api.facebook_admin(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  RETURN interno.resp(200, interno.fb_admin_json());
END $f$;

-- Grava o resultado da verificação feita pelo BFF na Graph API (senha confirmada). ok = token é da página configurada:
-- tira "aguardando credencial" e reabre o canal. Não ok (página errada, perfil pessoal, token vencido): fica o código.
CREATE OR REPLACE FUNCTION api.facebook_verificado(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_e jsonb; v_ok boolean; v_cod text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR NOT interno.chaves_ok(p_dados, ARRAY['ok','codigo'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'ok') IS DISTINCT FROM 'boolean'
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$')) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  v_e := interno.exigir_acao(v, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_ok := (p_dados ->> 'ok')::boolean; v_cod := COALESCE(p_dados ->> 'codigo', 'FALHA');
  IF v_ok THEN
    UPDATE balcao.canal SET erro_codigo = NULL, falhas = 0, aberto_ate = NULL, ultima_checagem = pg_catalog.clock_timestamp(),
           estado = CASE WHEN ligado THEN 'ok' ELSE estado END
     WHERE nome = 'facebook';
  ELSE
    UPDATE balcao.canal SET erro_codigo = CASE WHEN erro_codigo = 'AGUARDANDO_CREDENCIAL' THEN erro_codigo ELSE v_cod END,
           ultima_checagem = pg_catalog.clock_timestamp(), estado = CASE WHEN ligado THEN 'degradado' ELSE estado END
     WHERE nome = 'facebook';
  END IF;
  PERFORM interno.auditar((v ->> 'conta_id')::uuid, 'admin', 'facebook.verificado', 'canal', NULL, NULL,
    pg_catalog.jsonb_build_object('tipo', 'facebook', 'ok', v_ok, 'codigo', CASE WHEN v_ok THEN NULL ELSE v_cod END), p_ctx ->> 'req_id');
  RETURN interno.resp(200, interno.fb_admin_json() || pg_catalog.jsonb_build_object('verificacao', pg_catalog.jsonb_build_object('ok', v_ok, 'codigo', CASE WHEN v_ok THEN NULL ELSE v_cod END)));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 7. EXECUTE por assinatura (igual à 0300) e retirada das permissões TEMPORÁRIAS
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
