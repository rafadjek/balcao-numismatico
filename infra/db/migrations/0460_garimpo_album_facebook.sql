-- 0460 (07/12/2026): pedidos do Rafael depois de reler o pedido original.
-- 1. Facebook: o post do anúncio leva TODAS as fotos (até 10; fb_reservar devolve os ids), vitrine semanal automática (domingo,
--    das 10 h às 21 h de Brasília, com os destaques e lotes ainda disponíveis de quem autorizou) e comentário-gatilho (o BFF lê os
--    comentários dos posts da página a cada 5 min e responde com o link; o banco guarda só o id do comentário, 90 dias).
-- 2. Termômetro de mercado: a referência de preços passa a dar também o preço médio (mesmas regras: só negociação confirmada pelas
--    duas partes, no mínimo 5).
-- 3. Radar de Garimpo: anúncio com indício de variante apontado pela IA (sugestão guardada da foto, 30 dias) ou com preço 20% ou
--    mais abaixo da média das vendas confirmadas (mínimo 5, só peça avulsa e não réplica). Sempre "indício, confira", nunca "raro"
--    ou "autêntico". O indício da IA só vai a público quando o VENDEDOR escolhe mostrar (F7: a IA só sugere ao vendedor).
-- 4. Meu Álbum: lista das peças que faltam na coleção de cada conta (até 200; sai na exportação e some com a conta).
-- A 0100 a 0451 NÃO são alteradas: tabelas novas e CREATE OR REPLACE. Reaplicável.
-- Dado pessoal novo: o texto do Meu Álbum (da própria conta) e o id de comentários no Facebook (sem nome nem texto).
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta TO balcao_app;   -- temporário (revogado no fim), igual à 0300
GRANT REFERENCES ON TABLE balcao.anuncio TO balcao_app; -- temporário: chave da escolha do indício (revogado no fim)
GRANT TRIGGER ON balcao.conta TO balcao_app;              -- só para criar o gatilho do álbum; revogado no fim

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
-- Vitrine semanal: uma por semana (segunda-feira da semana, horário de Brasília).
CREATE TABLE IF NOT EXISTS balcao.fb_vitrine (
  semana date PRIMARY KEY,
  estado text NOT NULL DEFAULT 'publicar' CHECK (estado IN ('publicar','publicado','retirado','falhou')),
  post_id text CHECK (post_id IS NULL OR post_id ~ '^[0-9_]{1,80}$'),
  itens integer NOT NULL DEFAULT 0 CHECK (itens BETWEEN 0 AND 10),
  tentativas integer NOT NULL DEFAULT 0 CHECK (tentativas BETWEEN 0 AND 100),
  disponivel_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  reservado_ate timestamptz,
  executor text CHECK (executor IS NULL OR executor ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  publicado_em timestamptz,
  retirado_em timestamptz,
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  -- os anúncios do post: se um deles sair (vendido, pausado, sem autorização, conta suspensa), a vitrine é retirada (A89)
  anuncios uuid[] NOT NULL DEFAULT '{}' CHECK (pg_catalog.cardinality(anuncios) <= 10),
  CONSTRAINT fb_vitrine_reserva CHECK ((reservado_ate IS NULL) = (executor IS NULL)),
  CONSTRAINT fb_vitrine_publicada CHECK (estado NOT IN ('publicado','retirado') OR post_id IS NOT NULL)
);

-- Comentário já tratado (a resposta sai uma vez só). Só ids e um código embaralhado (HMAC) de quem comentou, para responder
-- no máximo uma vez por pessoa e por post a cada 24 h: nem o texto nem o id da pessoa.
CREATE TABLE IF NOT EXISTS balcao.fb_comentario (
  comentario_id text PRIMARY KEY CHECK (comentario_id ~ '^[0-9_]{1,80}$'),
  post_id text NOT NULL CHECK (post_id ~ '^[0-9_]{1,80}$'),
  autor_hash text NOT NULL CHECK (autor_hash ~ '^[0-9a-f]{64}$'),
  estado text NOT NULL DEFAULT 'reservado' CHECK (estado IN ('reservado','privada','comentario','falhou','ignorado')),
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$'),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  respondido_em timestamptz
);
CREATE INDEX IF NOT EXISTS fb_comentario_criado ON balcao.fb_comentario (criado_em);
CREATE INDEX IF NOT EXISTS fb_comentario_autor ON balcao.fb_comentario (post_id, autor_hash, criado_em);

-- Rotinas da página que não são fila (hoje só a leitura dos comentários): quando roda de novo e o último erro.
CREATE TABLE IF NOT EXISTS balcao.fb_rotina (
  nome text PRIMARY KEY CHECK (nome IN ('comentarios')),
  proxima_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  executado_em timestamptz,
  ok_em timestamptz,
  erro_codigo text CHECK (erro_codigo IS NULL OR erro_codigo ~ '^[A-Z0-9_]{1,40}$')
);

-- Meu Álbum: peças que faltam na coleção (texto livre, como a pessoa procuraria: "1 cruzeiro 1945").
CREATE TABLE IF NOT EXISTS balcao.album_item (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  texto text NOT NULL CHECK (pg_catalog.char_length(texto) BETWEEN 2 AND 80),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS album_item_unico ON balcao.album_item (conta_id, pg_catalog.lower(texto));

-- Indício da IA (variante) que o VENDEDOR escolheu mostrar no anúncio. Sem linha ou mostrar = false: não aparece para ninguém.
-- foto_id e texto guardam O indício que ele aprovou: um indício novo (outra foto, outro texto) volta a esperar a decisão dele.
CREATE TABLE IF NOT EXISTS balcao.anuncio_indicio (
  anuncio_id uuid PRIMARY KEY REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  mostrar boolean NOT NULL,
  foto_id uuid,
  texto text CHECK (texto IS NULL OR pg_catalog.char_length(texto) <= 160),
  decidido_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fb_vitrine','fb_comentario','fb_rotina','album_item','anuncio_indicio'] LOOP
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

INSERT INTO balcao.fb_rotina (nome) VALUES ('comentarios') ON CONFLICT (nome) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Facebook: post com todas as fotos
-- ---------------------------------------------------------------------------
-- Até 10 fotos do anúncio, na ordem (a Graph aceita até 10 num post só).
CREATE OR REPLACE FUNCTION interno.fb_fotos(p_anuncio uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(x.id ORDER BY x.ordem), '[]'::jsonb)
    FROM (SELECT f.id, f.ordem FROM balcao.foto f WHERE f.anuncio_id = p_anuncio AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 10) x
$f$;

-- Igual à 0410 + `fotos` (ids, na ordem) e `categoria` no anúncio de cada publicação.
CREATE OR REPLACE FUNCTION api.fb_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); k balcao.canal%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_jobs jsonb := '[]'::jsonb; p record; v_hora integer; v_pub boolean; v_checar boolean;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.fb_post.reservar'));
  PERFORM interno.fb_conciliar();
  v_agora := pg_catalog.clock_timestamp();
  SELECT * INTO k FROM balcao.canal WHERE nome = 'facebook';
  SELECT pg_catalog.count(*) INTO v_hora FROM balcao.fb_post WHERE publicado_em > v_agora - interval '1 hour';
  v_checar := k.ligado AND k.estado <> 'ok' AND k.erro_codigo IS DISTINCT FROM 'AGUARDANDO_CREDENCIAL' AND (k.aberto_ate IS NULL OR k.aberto_ate <= v_agora);
  v_pub := k.ligado AND k.erro_codigo IS DISTINCT FROM 'AGUARDANDO_CREDENCIAL' AND (k.aberto_ate IS NULL OR k.aberto_ate <= v_agora) AND v_hora < 10;
  FOR p IN
    SELECT * FROM balcao.fb_post
     WHERE reservado_ate IS NULL AND disponivel_em <= v_agora
       AND (estado IN ('retirar','incerto') OR (v_pub AND estado = 'publicar'))
     ORDER BY CASE estado WHEN 'retirar' THEN 0 WHEN 'incerto' THEN 1 ELSE 2 END, disponivel_em, criado_em
     LIMIT 5 FOR UPDATE SKIP LOCKED
  LOOP
    IF p.estado = 'publicar' AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_jobs) j WHERE j ->> 'acao' = 'publicar') THEN CONTINUE; END IF;
    UPDATE balcao.fb_post SET reservado_ate = v_agora + interval '2 minutes', executor = p_dados ->> 'executor', tentativas = tentativas + 1
     WHERE anuncio_id = p.anuncio_id;
    v_jobs := v_jobs || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'anuncio_id', p.anuncio_id, 'numero', p.numero, 'post_id', p.post_id,
      'acao', CASE p.estado WHEN 'retirar' THEN 'retirar' WHEN 'incerto' THEN 'conferir' ELSE 'publicar' END,
      'anuncio', CASE WHEN p.estado = 'retirar' THEN NULL ELSE (
        SELECT pg_catalog.jsonb_build_object('codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'preco_formatado', interno.preco_fmt(a.preco_centavos),
                 'tipo', a.tipo, 'categoria', a.categoria, 'replica', a.replica, 'uf', c.uf, 'fotos', interno.fb_fotos(a.id))
          FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id WHERE a.id = p.anuncio_id) END));
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('jobs', v_jobs, 'canal_ligado', k.ligado, 'checar', COALESCE(v_checar, false)));
END $f$;

-- Canal do Facebook depois de uma chamada à Graph fora da fila de posts (vitrine, comentários): igual ao fim de api.fb_resultado.
CREATE OR REPLACE FUNCTION interno.fb_canal_marcar(p_ok boolean, p_codigo text, p_degradar boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_ok THEN
    UPDATE balcao.canal SET falhas = 0, estado = CASE WHEN ligado THEN 'ok' ELSE estado END, aberto_ate = NULL,
           erro_codigo = CASE WHEN erro_codigo = 'AGUARDANDO_CREDENCIAL' THEN erro_codigo ELSE NULL END, ultima_checagem = v_agora
     WHERE nome = 'facebook';
  ELSE
    UPDATE balcao.canal SET falhas = falhas + 1, ultima_checagem = v_agora,
           estado = CASE WHEN ligado AND (COALESCE(p_degradar, false) OR falhas + 1 >= 5) THEN 'degradado' ELSE estado END,
           aberto_ate = CASE WHEN COALESCE(p_degradar, false) OR falhas + 1 >= 5 THEN v_agora + interval '15 minutes' ELSE aberto_ate END,
           erro_codigo = COALESCE(p_codigo, 'FALHA')
     WHERE nome = 'facebook';
  END IF;
END $f$;

-- Canal pronto para publicar agora (ligado, conferido, sem pausa e com credencial).
CREATE OR REPLACE FUNCTION interno.fb_canal_pronto()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE((SELECT k.ligado AND k.estado = 'ok' AND k.erro_codigo IS DISTINCT FROM 'AGUARDANDO_CREDENCIAL'
                          AND (k.aberto_ate IS NULL OR k.aberto_ate <= pg_catalog.clock_timestamp())
                     FROM balcao.canal k WHERE k.nome = 'facebook'), false)
$f$;

-- ---------------------------------------------------------------------------
-- 3. Vitrine semanal
-- ---------------------------------------------------------------------------
-- Até 10 anúncios de quem autorizou o Facebook, ainda disponíveis: lotes primeiro, depois os mais procurados (favoritos e
-- interesses) e os mais novos. Só anúncios aprovados nos últimos 90 dias.
CREATE OR REPLACE FUNCTION interno.fb_vitrine_itens()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', x.id, 'codigo', '#NUM-' || x.numero, 'titulo', x.titulo,
           'preco_formatado', interno.preco_fmt(x.preco_centavos), 'categoria', x.categoria, 'quantidade', x.quantidade, 'foto_id', x.foto_id)
           ORDER BY x.lote DESC, x.procura DESC, x.aprovado_em DESC), '[]'::jsonb)
    FROM (
      SELECT a.id, a.numero, a.titulo, a.preco_centavos, a.categoria, a.quantidade, a.aprovado_em,
             a.categoria IN ('lote','lote_colecao') AS lote,
             (SELECT pg_catalog.count(*) FROM balcao.favorito v WHERE v.anuncio_id = a.id)
               + (SELECT pg_catalog.count(*) FROM balcao.interesse i WHERE i.anuncio_id = a.id) AS procura,
             (SELECT f.id FROM balcao.foto f WHERE f.anuncio_id = a.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1) AS foto_id
        FROM balcao.anuncio a
       WHERE a.estado = 'ativo' AND a.aprovado_em > pg_catalog.clock_timestamp() - interval '90 days' AND interno.fb_desejado(a.id)
       ORDER BY lote DESC, procura DESC, aprovado_em DESC
       LIMIT 10) x
   WHERE x.foto_id IS NOT NULL
$f$;

-- Domingo, das 10 h às 21 h de Brasília, uma vez por semana, com pelo menos 3 anúncios. Devolve também as vitrines anteriores
-- ainda na página, para o BFF retirar depois de publicar a nova (a página não fica com vitrine velha de peça vendida).
CREATE OR REPLACE FUNCTION interno.fb_vitrine_reservar_em(p_dados jsonb, v_local timestamp)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp(); v_semana date := pg_catalog.date_trunc('week', v_local)::date;
  v balcao.fb_vitrine%ROWTYPE; v_itens jsonb; v_ant jsonb;
BEGIN
  IF NOT interno.fb_canal_pronto() THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'situacao', 'canal')); END IF;
  -- Retirada (A89, a qualquer hora): vitrine com mais de 7 dias ou com um anúncio que não pode mais estar na página.
  SELECT * INTO v FROM balcao.fb_vitrine x
   WHERE x.estado = 'publicado' AND (x.reservado_ate IS NULL OR x.reservado_ate < v_agora)
     AND (x.publicado_em < v_agora - interval '7 days'
          OR EXISTS (SELECT 1 FROM pg_catalog.unnest(x.anuncios) u(id) WHERE NOT interno.fb_desejado(u.id)))
   ORDER BY x.semana LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    UPDATE balcao.fb_vitrine SET reservado_ate = v_agora + interval '3 minutes', executor = p_dados ->> 'executor' WHERE semana = v.semana;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', pg_catalog.jsonb_build_object('semana', v.semana::text, 'retirar', v.post_id), 'situacao', 'retirar'));
  END IF;
  IF EXTRACT(ISODOW FROM v_local) <> 7 OR EXTRACT(HOUR FROM v_local) < 10 OR EXTRACT(HOUR FROM v_local) >= 21 THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'situacao', 'fora_do_horario'));
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.fb_vitrine'));
  SELECT * INTO v FROM balcao.fb_vitrine WHERE semana = v_semana FOR UPDATE;
  IF FOUND AND v.reservado_ate IS NOT NULL AND v.reservado_ate < v_agora THEN
    -- a reserva venceu sem resposta: pode ter saído; não repete (post duplicado é pior que uma semana sem vitrine)
    UPDATE balcao.fb_vitrine SET estado = 'falhou', erro_codigo = 'INCERTO', reservado_ate = NULL, executor = NULL WHERE semana = v_semana;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'situacao', 'falhou'));
  END IF;
  IF FOUND AND (v.estado <> 'publicar' OR v.reservado_ate IS NOT NULL OR v.disponivel_em > v_agora) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'situacao', v.estado));
  END IF;
  v_itens := interno.fb_vitrine_itens();
  IF pg_catalog.jsonb_array_length(v_itens) < 3 THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', NULL, 'situacao', 'poucos')); END IF;
  INSERT INTO balcao.fb_vitrine (semana, itens, anuncios, tentativas, reservado_ate, executor)
  VALUES (v_semana, pg_catalog.jsonb_array_length(v_itens), ARRAY(SELECT (e ->> 'id')::uuid FROM pg_catalog.jsonb_array_elements(v_itens) e),
          1, v_agora + interval '3 minutes', p_dados ->> 'executor')
  ON CONFLICT (semana) DO UPDATE SET itens = EXCLUDED.itens, anuncios = EXCLUDED.anuncios, tentativas = balcao.fb_vitrine.tentativas + 1,
     reservado_ate = EXCLUDED.reservado_ate, executor = EXCLUDED.executor;
  SELECT COALESCE(pg_catalog.jsonb_agg(post_id ORDER BY semana), '[]'::jsonb) INTO v_ant
    FROM balcao.fb_vitrine WHERE estado = 'publicado' AND semana < v_semana;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('job', pg_catalog.jsonb_build_object(
    'semana', v_semana::text, 'itens', v_itens, 'anteriores', v_ant), 'situacao', 'publicar'));
END $f$;

CREATE OR REPLACE FUNCTION api.fb_vitrine_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados);
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.fb_vitrine_reservar_em(p_dados, (pg_catalog.clock_timestamp() AT TIME ZONE 'America/Sao_Paulo'));
END $f$;

CREATE OR REPLACE FUNCTION api.fb_vitrine_resultado(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v balcao.fb_vitrine%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_res text; v_ret text[];
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['semana','executor','resultado','post_id','codigo','degradar','retirados'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'semana') IS DISTINCT FROM 'string' OR (p_dados ->> 'semana') !~ '^\d{4}-\d{2}-\d{2}$'
     OR (p_dados ->> 'executor') IS NULL OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$'
     OR (p_dados ->> 'resultado') IS NULL OR (p_dados ->> 'resultado') <> ALL (ARRAY['ok','incerto','falha'])
     OR (p_dados ? 'post_id' AND (pg_catalog.jsonb_typeof(p_dados -> 'post_id') IS DISTINCT FROM 'string' OR (p_dados ->> 'post_id') !~ '^[0-9_]{1,80}$'))
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$'))
     OR (p_dados ? 'degradar' AND pg_catalog.jsonb_typeof(p_dados -> 'degradar') IS DISTINCT FROM 'boolean')
     OR (p_dados ? 'retirados' AND (pg_catalog.jsonb_typeof(p_dados -> 'retirados') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(p_dados -> 'retirados') > 20
         OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_dados -> 'retirados') r WHERE pg_catalog.jsonb_typeof(r) IS DISTINCT FROM 'string' OR (r #>> '{}') !~ '^[0-9_]{1,80}$'))) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_res := p_dados ->> 'resultado';
  BEGIN
    SELECT * INTO v FROM balcao.fb_vitrine WHERE semana = (p_dados ->> 'semana')::date FOR UPDATE;
  EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
  IF NOT FOUND OR v.executor IS DISTINCT FROM p_dados ->> 'executor' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  -- publicar exige o id do post novo; a retirada (vitrine já publicada) não
  IF v_res = 'ok' AND v.estado <> 'publicado' AND NOT p_dados ? 'post_id' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF v.estado = 'publicado' THEN
    -- fim de uma retirada: ok = saiu (ou já não existia); falha = tenta de novo no próximo minuto
    IF v_res = 'ok' THEN
      UPDATE balcao.fb_vitrine SET estado = 'retirado', retirado_em = v_agora, reservado_ate = NULL, executor = NULL WHERE semana = v.semana;
    ELSE
      UPDATE balcao.fb_vitrine SET reservado_ate = NULL, executor = NULL, erro_codigo = COALESCE(p_dados ->> 'codigo', 'FALHA') WHERE semana = v.semana;
    END IF;
    IF v_res <> 'incerto' THEN PERFORM interno.fb_canal_marcar(v_res = 'ok', p_dados ->> 'codigo', COALESCE((p_dados ->> 'degradar')::boolean, false)); END IF;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', (SELECT estado FROM balcao.fb_vitrine WHERE semana = v.semana)));
  END IF;
  IF v_res = 'ok' THEN
    UPDATE balcao.fb_vitrine SET estado = 'publicado', post_id = p_dados ->> 'post_id', publicado_em = v_agora, reservado_ate = NULL, executor = NULL, erro_codigo = NULL
     WHERE semana = v.semana;
  ELSIF v_res = 'incerto' THEN
    UPDATE balcao.fb_vitrine SET estado = 'falhou', reservado_ate = NULL, executor = NULL, erro_codigo = 'INCERTO' WHERE semana = v.semana;
  ELSE
    UPDATE balcao.fb_vitrine SET estado = CASE WHEN tentativas >= 3 THEN 'falhou' ELSE 'publicar' END, reservado_ate = NULL, executor = NULL,
           disponivel_em = v_agora + interval '15 minutes', erro_codigo = COALESCE(p_dados ->> 'codigo', 'FALHA')
     WHERE semana = v.semana;
  END IF;
  IF p_dados ? 'retirados' THEN
    SELECT pg_catalog.array_agg(r #>> '{}') INTO v_ret FROM pg_catalog.jsonb_array_elements(p_dados -> 'retirados') r;
    UPDATE balcao.fb_vitrine SET estado = 'retirado', retirado_em = v_agora WHERE estado = 'publicado' AND post_id = ANY (v_ret) AND semana <> v.semana;
  END IF;
  IF v_res <> 'incerto' THEN PERFORM interno.fb_canal_marcar(v_res = 'ok', p_dados ->> 'codigo', COALESCE((p_dados ->> 'degradar')::boolean, false)); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', (SELECT estado FROM balcao.fb_vitrine WHERE semana = v.semana)));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Comentário-gatilho
-- ---------------------------------------------------------------------------
-- A cada 5 min (canal pronto): os posts da página que valem a pena olhar (anúncios publicados nos últimos 60 dias e vitrines
-- das últimas 3 semanas), com o código do anúncio ou 'vitrine', e quantas respostas ainda cabem na hora (teto 30).
CREATE OR REPLACE FUNCTION api.fb_comentarios_reservar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); r balcao.fb_rotina%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
  v_posts jsonb; v_cota integer;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['executor']) OR pg_catalog.jsonb_typeof(p_dados -> 'executor') IS DISTINCT FROM 'string'
     OR (p_dados ->> 'executor') !~ '^[A-Za-z0-9_.:-]{1,64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.fb_canal_pronto() THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('checar', false)); END IF;
  SELECT * INTO r FROM balcao.fb_rotina WHERE nome = 'comentarios' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR r.proxima_em > v_agora THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('checar', false)); END IF;
  UPDATE balcao.fb_rotina SET proxima_em = v_agora + interval '5 minutes', executado_em = v_agora WHERE nome = 'comentarios';
  DELETE FROM balcao.fb_comentario WHERE criado_em < v_agora - interval '90 days';
  SELECT pg_catalog.jsonb_object_agg(x.post_id, x.alvo) INTO v_posts FROM (
    SELECT p.post_id, '#NUM-' || p.numero AS alvo FROM balcao.fb_post p
     WHERE p.estado = 'publicado' AND p.post_id IS NOT NULL AND p.publicado_em > v_agora - interval '60 days'
    UNION ALL
    SELECT v.post_id, 'vitrine' FROM balcao.fb_vitrine v WHERE v.estado = 'publicado' AND v.publicado_em > v_agora - interval '21 days') x;
  IF v_posts IS NULL THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('checar', false)); END IF;
  SELECT 30 - pg_catalog.count(*) INTO v_cota FROM balcao.fb_comentario WHERE criado_em > v_agora - interval '1 hour' AND estado <> 'ignorado';
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('checar', v_cota > 0, 'posts', v_posts, 'cota', GREATEST(v_cota, 0)));
END $f$;

-- Reserva a resposta de um comentário (uma vez só, teto de 30 por hora, uma por pessoa e por post a cada 24 h).
-- novo = false: já tratado, teto cheio ou a mesma pessoa já recebeu o link deste post (fica 'ignorado', não volta a perguntar).
CREATE OR REPLACE FUNCTION api.fb_comentario_marcar(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_n integer; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['comentario_id','post_id','autor_hash'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'comentario_id') IS DISTINCT FROM 'string' OR (p_dados ->> 'comentario_id') !~ '^[0-9_]{1,80}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'post_id') IS DISTINCT FROM 'string' OR (p_dados ->> 'post_id') !~ '^[0-9_]{1,80}$'
     OR pg_catalog.jsonb_typeof(p_dados -> 'autor_hash') IS DISTINCT FROM 'string' OR (p_dados ->> 'autor_hash') !~ '^[0-9a-f]{64}$' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  -- só comentário de post nosso que está sendo olhado
  IF NOT EXISTS (SELECT 1 FROM balcao.fb_post WHERE post_id = p_dados ->> 'post_id' AND estado = 'publicado')
     AND NOT EXISTS (SELECT 1 FROM balcao.fb_vitrine WHERE post_id = p_dados ->> 'post_id' AND estado = 'publicado') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('novo', false));
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.fb_comentario'));
  IF EXISTS (SELECT 1 FROM balcao.fb_comentario WHERE comentario_id = p_dados ->> 'comentario_id') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('novo', false));
  END IF;
  IF EXISTS (SELECT 1 FROM balcao.fb_comentario WHERE post_id = p_dados ->> 'post_id' AND autor_hash = p_dados ->> 'autor_hash'
              AND estado <> 'ignorado' AND criado_em > v_agora - interval '24 hours') THEN
    INSERT INTO balcao.fb_comentario (comentario_id, post_id, autor_hash, estado)
    VALUES (p_dados ->> 'comentario_id', p_dados ->> 'post_id', p_dados ->> 'autor_hash', 'ignorado') ON CONFLICT (comentario_id) DO NOTHING;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('novo', false));
  END IF;
  SELECT pg_catalog.count(*) INTO v_n FROM balcao.fb_comentario WHERE criado_em > v_agora - interval '1 hour' AND estado <> 'ignorado';
  IF v_n >= 30 THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('novo', false)); END IF;
  INSERT INTO balcao.fb_comentario (comentario_id, post_id, autor_hash)
  VALUES (p_dados ->> 'comentario_id', p_dados ->> 'post_id', p_dados ->> 'autor_hash') ON CONFLICT (comentario_id) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('novo', v_n = 1));
END $f$;

CREATE OR REPLACE FUNCTION api.fb_comentario_resultado(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados);
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['comentario_id','resultado','codigo'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'comentario_id') IS DISTINCT FROM 'string' OR (p_dados ->> 'comentario_id') !~ '^[0-9_]{1,80}$'
     OR (p_dados ->> 'resultado') IS NULL OR (p_dados ->> 'resultado') <> ALL (ARRAY['privada','comentario','falhou'])
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$')) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  UPDATE balcao.fb_comentario SET estado = p_dados ->> 'resultado', erro_codigo = p_dados ->> 'codigo',
         respondido_em = CASE WHEN p_dados ->> 'resultado' = 'falhou' THEN NULL ELSE pg_catalog.clock_timestamp() END
   WHERE comentario_id = p_dados ->> 'comentario_id' AND estado = 'reservado';
  IF NOT FOUND THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ok', true));
END $f$;

-- Fim de uma rodada da rotina. Sem permissão (o token ainda não tem leitura de comentários): pausa de 6 h, sem mexer no canal,
-- porque a publicação continua funcionando.
CREATE OR REPLACE FUNCTION api.fb_rotina_fim(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['nome','ok','codigo','pausa_min'])
     OR (p_dados ->> 'nome') IS DISTINCT FROM 'comentarios' OR pg_catalog.jsonb_typeof(p_dados -> 'ok') IS DISTINCT FROM 'boolean'
     OR (p_dados ? 'codigo' AND (pg_catalog.jsonb_typeof(p_dados -> 'codigo') IS DISTINCT FROM 'string' OR (p_dados ->> 'codigo') !~ '^[A-Z0-9_]{1,40}$'))
     OR (p_dados ? 'pausa_min' AND NOT interno.num_ok(p_dados -> 'pausa_min', 5, 1440, true)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF (p_dados ->> 'ok')::boolean THEN
    UPDATE balcao.fb_rotina SET erro_codigo = NULL, ok_em = v_agora WHERE nome = 'comentarios';
  ELSE
    UPDATE balcao.fb_rotina SET erro_codigo = COALESCE(p_dados ->> 'codigo', 'FALHA'),
           proxima_em = v_agora + pg_catalog.make_interval(mins => COALESCE((p_dados ->> 'pausa_min')::integer, 5))
     WHERE nome = 'comentarios';
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ok', true));
END $f$;

-- Painel do admin: igual à 0410 + vitrine e comentários.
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
      'descartados_7d', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE estado = 'descartado'
                           AND COALESCE(descartado_em, criado_em + interval '48 hours') > pg_catalog.clock_timestamp() - interval '7 days'),
      'publicados_24h', (SELECT pg_catalog.count(*) FROM balcao.fb_post WHERE publicado_em > pg_catalog.clock_timestamp() - interval '24 hours')),
    'consentimentos', (SELECT pg_catalog.count(*) FROM balcao.conta WHERE facebook_consentido_em IS NOT NULL AND estado = 'ativa'),
    'vitrine', (SELECT pg_catalog.jsonb_build_object('semana', v.semana::text, 'estado', v.estado, 'itens', v.itens,
                  'publicado_em', CASE WHEN v.publicado_em IS NULL THEN NULL ELSE interno.iso(v.publicado_em) END, 'erro_codigo', v.erro_codigo)
                  FROM balcao.fb_vitrine v ORDER BY v.semana DESC LIMIT 1),
    'comentarios', (SELECT pg_catalog.jsonb_build_object('erro_codigo', r.erro_codigo,
                  'ok_em', CASE WHEN r.ok_em IS NULL THEN NULL ELSE interno.iso(r.ok_em) END,
                  'respondidos_7d', (SELECT pg_catalog.count(*) FROM balcao.fb_comentario WHERE estado IN ('privada','comentario')
                                      AND respondido_em > pg_catalog.clock_timestamp() - interval '7 days'))
                  FROM balcao.fb_rotina r WHERE r.nome = 'comentarios'))
  FROM balcao.canal k WHERE k.nome = 'facebook'
$f$;

-- ---------------------------------------------------------------------------
-- 5. Termômetro de mercado (referência com preço médio)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.referencia_amostra(p_tipo text, p_den text, p_ano text, p_cons text,
  OUT n integer, OUT menor bigint, OUT maior bigint, OUT medio bigint, OUT de timestamptz, OUT ate timestamptz)
RETURNS record LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.count(*)::integer, pg_catalog.min(x.valor_declarado), pg_catalog.max(x.valor_declarado),
         pg_catalog.round(pg_catalog.avg(x.valor_declarado))::bigint, pg_catalog.min(x.confirmada_em), pg_catalog.max(x.confirmada_em)
    FROM balcao.negociacao x
   WHERE x.estado = 'confirmada' AND x.valor_declarado IS NOT NULL AND x.confirmada_em > pg_catalog.clock_timestamp() - interval '24 months'
     AND (x.dados_comparacao ->> 'amostra_valida') = 'true'
     AND x.dados_comparacao ->> 'tipo' = p_tipo
     AND interno.denominacao_norm(x.dados_comparacao #>> '{item,denominacao}') = interno.denominacao_norm(p_den)
     AND x.dados_comparacao #>> '{item,ano}' = p_ano
     AND x.dados_comparacao #>> '{item,conservacao}' = p_cons
$f$;

-- Igual à 0410 + medio_centavos (o termômetro: menor, médio e maior).
CREATE OR REPLACE FUNCTION api.referencia_preco(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE r record; c_minimo constant integer := 5;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','denominacao','ano','conservacao'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR (p_dados ->> 'tipo') <> ALL (ARRAY['moeda','cedula','selo','medalha','outro'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'denominacao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'denominacao') NOT BETWEEN 1 AND 60
     OR NOT interno.num_ok(p_dados -> 'ano', 1, 2100, true)
     OR pg_catalog.jsonb_typeof(p_dados -> 'conservacao') IS DISTINCT FROM 'string' OR (p_dados ->> 'conservacao') <> ALL (ARRAY['FDC','SOB','MBC','BC','R']) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  SELECT * INTO r FROM interno.referencia_amostra(p_dados ->> 'tipo', p_dados ->> 'denominacao', p_dados ->> 'ano', p_dados ->> 'conservacao');
  IF r.n < c_minimo THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', false, 'n', r.n, 'minimo', c_minimo));
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', true, 'n', r.n, 'minimo', c_minimo,
    'menor_centavos', r.menor, 'maior_centavos', r.maior, 'medio_centavos', r.medio,
    'de', interno.iso(pg_catalog.date_trunc('month', r.de, 'America/Sao_Paulo')), 'ate', interno.iso(pg_catalog.date_trunc('month', r.ate, 'America/Sao_Paulo'))));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. Radar de Garimpo
-- ---------------------------------------------------------------------------
-- Indício de variante que a IA apontou numa foto do anúncio (sugestão guardada; some em 30 dias, com a foto ou com a conta).
-- p_publico: só o indício que o vendedor aprovou, mesma foto e mesmo texto (a tela do dono pede com false, para ele decidir).
CREATE OR REPLACE FUNCTION interno.garimpo_indicio(p_anuncio uuid, p_publico boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object('texto', s.sugestao #>> '{variante,texto}', 'foto_id', f.id, 'ordem', f.ordem,
           'caixa', CASE WHEN pg_catalog.jsonb_typeof(s.sugestao #> '{variante,caixa}') = 'array' THEN s.sugestao #> '{variante,caixa}' ELSE NULL END)
    FROM balcao.foto f JOIN balcao.sugestao_ia s ON s.foto_id = f.id AND s.conta_id = f.dono_id
   WHERE f.anuncio_id = p_anuncio AND f.estado = 'vinculada'
     AND (NOT p_publico OR EXISTS (SELECT 1 FROM balcao.anuncio_indicio z WHERE z.anuncio_id = p_anuncio AND z.mostrar
                                    AND z.foto_id = f.id AND z.texto = s.sugestao #>> '{variante,texto}'))
     AND pg_catalog.jsonb_typeof(s.sugestao #> '{variante,texto}') = 'string'
     AND pg_catalog.char_length(s.sugestao #>> '{variante,texto}') BETWEEN 3 AND 160
   ORDER BY f.ordem, s.criado_em DESC
   LIMIT 1
$f$;

-- Preço 20% ou mais abaixo da média das vendas confirmadas (peça avulsa, não réplica, uma peça com tipo, denominação, ano e
-- conservação; mínimo 5 vendas). Réplica nunca entra: compará-la com peças verdadeiras enganaria o comprador.
CREATE OR REPLACE FUNCTION interno.garimpo_abaixo(p_anuncio uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE a record; r record;
BEGIN
  SELECT an.tipo, an.preco_centavos, i.denominacao, i.ano, i.conservacao INTO a
    FROM balcao.anuncio an JOIN balcao.item i ON i.anuncio_id = an.id
   WHERE an.id = p_anuncio AND an.quantidade = 1 AND an.preco_centavos IS NOT NULL AND an.categoria = 'peca_avulsa' AND NOT an.replica
     AND i.denominacao IS NOT NULL AND i.ano IS NOT NULL AND i.conservacao <> 'NAO_INFORMADA'
     AND (SELECT pg_catalog.count(*) FROM balcao.item j WHERE j.anuncio_id = an.id) = 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO r FROM interno.referencia_amostra(a.tipo, a.denominacao, a.ano::text, a.conservacao);
  IF r.n < 5 OR r.medio IS NULL OR r.medio <= 0 OR a.preco_centavos > r.medio * 0.8 THEN RETURN NULL; END IF;
  RETURN pg_catalog.jsonb_build_object('medio_centavos', r.medio, 'n', r.n,
    'percentual', (100 - pg_catalog.round(a.preco_centavos * 100.0 / r.medio))::integer);
END $f$;

-- Lista pública do Radar: os anúncios ativos mais novos com algum dos dois sinais (até `limite`, padrão 24, máximo 60).
-- As médias saem de UMA leitura das negociações, agrupada por tipo, denominação, ano e conservação (o BFF ainda guarda a
-- resposta por 5 min). Olha só os 500 anúncios ativos mais novos.
CREATE OR REPLACE FUNCTION api.garimpo_publicos(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_lim integer := 24; v_itens jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['limite']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, 60, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  WITH cand AS (
    SELECT x.id, x.numero, x.titulo, x.tipo, x.categoria, x.preco_centavos, x.replica, x.estado, x.dono_id, x.quantidade, x.aprovado_em
      FROM balcao.anuncio x WHERE x.estado = 'ativo' ORDER BY x.aprovado_em DESC, x.id DESC LIMIT 500
  ), ref AS (
    SELECT n.dados_comparacao ->> 'tipo' AS tipo, interno.denominacao_norm(n.dados_comparacao #>> '{item,denominacao}') AS den,
           n.dados_comparacao #>> '{item,ano}' AS ano, n.dados_comparacao #>> '{item,conservacao}' AS cons,
           pg_catalog.count(*)::integer AS n, pg_catalog.round(pg_catalog.avg(n.valor_declarado))::bigint AS medio
      FROM balcao.negociacao n
     WHERE n.estado = 'confirmada' AND n.valor_declarado IS NOT NULL AND n.confirmada_em > pg_catalog.clock_timestamp() - interval '24 months'
       AND (n.dados_comparacao ->> 'amostra_valida') = 'true'
     GROUP BY 1, 2, 3, 4 HAVING pg_catalog.count(*) >= 5
  ), ab AS (
    SELECT c.id, (100 - pg_catalog.round(c.preco_centavos * 100.0 / r.medio))::integer AS pct
      FROM cand c JOIN balcao.item i ON i.anuncio_id = c.id
      JOIN ref r ON r.tipo = c.tipo AND r.den = interno.denominacao_norm(i.denominacao) AND r.ano = i.ano::text AND r.cons = i.conservacao
     WHERE c.categoria = 'peca_avulsa' AND NOT c.replica AND c.quantidade = 1 AND c.preco_centavos IS NOT NULL
       AND i.denominacao IS NOT NULL AND i.ano IS NOT NULL AND i.conservacao <> 'NAO_INFORMADA'
       AND (SELECT pg_catalog.count(*) FROM balcao.item j WHERE j.anuncio_id = c.id) = 1
       AND r.medio > 0 AND c.preco_centavos <= r.medio * 0.8
  ), sinais AS (
    SELECT c.*, ab.pct,
           CASE WHEN EXISTS (SELECT 1 FROM balcao.anuncio_indicio z WHERE z.anuncio_id = c.id AND z.mostrar) THEN interno.garimpo_indicio(c.id) END AS ind
      FROM cand c LEFT JOIN ab ON ab.id = c.id
  ), lista AS (
    SELECT s.* FROM sinais s
     WHERE (s.ind IS NOT NULL OR s.pct IS NOT NULL) AND interno.anuncio_publico(s.id)
     ORDER BY s.aprovado_em DESC, s.id DESC LIMIT v_lim
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'codigo', '#NUM-' || l.numero, 'titulo', l.titulo, 'tipo', l.tipo, 'categoria', l.categoria, 'preco_centavos', l.preco_centavos,
      'preco_formatado', interno.preco_fmt(l.preco_centavos), 'replica', l.replica, 'estado', l.estado,
      'foto', (SELECT pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura)
                 FROM balcao.foto f WHERE f.anuncio_id = l.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1),
      'vendedor', interno.conta_publica(l.dono_id),
      'garimpo', pg_catalog.jsonb_build_object('variante', l.ind ->> 'texto', 'abaixo_percentual', l.pct))
      ORDER BY l.aprovado_em DESC, l.id DESC), '[]'::jsonb) INTO v_itens
    FROM lista l;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

-- Sinais do Radar na página de um anúncio público (o pino dourado na foto e o aviso de preço).
CREATE OR REPLACE FUNCTION api.anuncio_garimpo(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['numero']) OR NOT interno.num_ok(p_dados -> 'numero', 1, 999999999, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT a.id INTO v_id FROM balcao.anuncio a WHERE a.numero = (p_dados ->> 'numero')::bigint AND a.estado = 'ativo';
  IF v_id IS NULL OR NOT interno.anuncio_publico(v_id) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('indicio', interno.garimpo_indicio(v_id), 'abaixo', interno.garimpo_abaixo(v_id)));
END $f$;

-- O dono vê o indício que a IA apontou no anúncio dele e decide se mostra aos compradores (F7).
CREATE OR REPLACE FUNCTION api.anuncio_indicio_ler(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; v_ind jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.anuncio WHERE id = v_id AND dono_id = v_conta) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  v_ind := interno.garimpo_indicio(v_id, false);
  -- "mostrando" só se o indício de agora é o mesmo que ele aprovou
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('indicio', v_ind,
    'mostrar', EXISTS (SELECT 1 FROM balcao.anuncio_indicio z WHERE z.anuncio_id = v_id AND z.mostrar
                         AND z.foto_id = (v_ind ->> 'foto_id')::uuid AND z.texto = v_ind ->> 'texto')));
END $f$;

CREATE OR REPLACE FUNCTION api.anuncio_indicio_mostrar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; v_ind jsonb; v_mostrar boolean;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'anuncio_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['anuncio_id','mostrar']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'mostrar') IS DISTINCT FROM 'boolean' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.anuncio WHERE id = v_id AND dono_id = v_conta) THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  v_mostrar := (p_dados ->> 'mostrar')::boolean;
  v_ind := interno.garimpo_indicio(v_id, false);
  IF v_mostrar AND v_ind IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  -- guarda exatamente o indício que ele viu na tela agora (foto e texto)
  INSERT INTO balcao.anuncio_indicio (anuncio_id, mostrar, foto_id, texto)
  VALUES (v_id, v_mostrar, CASE WHEN v_mostrar THEN (v_ind ->> 'foto_id')::uuid END, CASE WHEN v_mostrar THEN v_ind ->> 'texto' END)
  ON CONFLICT (anuncio_id) DO UPDATE SET mostrar = EXCLUDED.mostrar, foto_id = EXCLUDED.foto_id, texto = EXCLUDED.texto,
    decidido_em = pg_catalog.clock_timestamp();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('indicio', v_ind, 'mostrar', v_mostrar));
END $f$;

-- ---------------------------------------------------------------------------
-- 7. Meu Álbum
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.album_json(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', i.id, 'texto', i.texto, 'criado_em', interno.iso(i.criado_em))
           ORDER BY i.criado_em DESC, i.id), '[]'::jsonb)
    FROM balcao.album_item i WHERE i.conta_id = p_conta
$f$;

CREATE OR REPLACE FUNCTION api.album_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', interno.album_json(v_conta), 'maximo', 200));
END $f$;

CREATE OR REPLACE FUNCTION api.album_adicionar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_txt text;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['texto']) OR pg_catalog.jsonb_typeof(p_dados -> 'texto') IS DISTINCT FROM 'string' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_txt := pg_catalog.regexp_replace(pg_catalog.btrim(p_dados ->> 'texto'), '\s+', ' ', 'g');
  IF pg_catalog.char_length(v_txt) NOT BETWEEN 2 AND 80 OR v_txt ~ '[[:cntrl:]<>]' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;   -- o teto de 200 não fura com dois pedidos juntos
  IF NOT EXISTS (SELECT 1 FROM balcao.album_item WHERE conta_id = v_conta AND pg_catalog.lower(texto) = pg_catalog.lower(v_txt)) THEN
    IF (SELECT pg_catalog.count(*) FROM balcao.album_item WHERE conta_id = v_conta) >= 200 THEN RETURN interno.erro(429, 'LIMITE_ATINGIDO'); END IF;
    INSERT INTO balcao.album_item (conta_id, texto) VALUES (v_conta, v_txt);
  END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('itens', interno.album_json(v_conta), 'maximo', 200));
END $f$;

CREATE OR REPLACE FUNCTION api.album_remover(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['id']) OR v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  DELETE FROM balcao.album_item WHERE id = v_id AND conta_id = v_conta;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', interno.album_json(v_conta), 'maximo', 200));
END $f$;

-- Conta anonimizada pela exclusão (nome apagado na etapa "dados"): o álbum some junto.
CREATE OR REPLACE FUNCTION interno.tg_conta_album_apagar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
BEGIN
  IF OLD.nome IS NOT NULL AND NEW.nome IS NULL THEN
    DELETE FROM balcao.album_item WHERE conta_id = NEW.id;
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS conta_album_apagar ON balcao.conta;
CREATE TRIGGER conta_album_apagar AFTER UPDATE OF nome ON balcao.conta FOR EACH ROW EXECUTE FUNCTION interno.tg_conta_album_apagar();

-- Exportação (LGPD): igual à 0410 + o Meu Álbum.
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
                 FROM balcao.consentimento k WHERE k.conta_id = p_conta AND k.tipo IN ('termos','privacidade','contato','ia','facebook') AND k.acao IN ('aceitou','revogou')), '[]'::jsonb),
    'ia', pg_catalog.jsonb_build_object(
      'usos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('dia', u.dia::text, 'tipo', u.tipo, 'resultado', u.estado, 'em', interno.iso(u.criado_em))
                   ORDER BY u.criado_em, u.id) FROM balcao.uso_ia u WHERE u.conta_id = p_conta), '[]'::jsonb),
      'sugestoes', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('foto_id', s.foto_id, 'sugestao', s.sugestao, 'em', interno.iso(s.criado_em))
                   ORDER BY s.criado_em, s.id) FROM balcao.sugestao_ia s WHERE s.conta_id = p_conta), '[]'::jsonb)),
    -- M3: alertas da conta e os do número vinculado (os filtros como a pessoa salvou)
    'alertas', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', l.id, 'filtros', l.filtros, 'site', l.site, 'whatsapp', l.whatsapp,
                   'ativo', l.ativo, 'criado_em', interno.iso(l.criado_em)) ORDER BY l.criado_em, l.id)
                 FROM balcao.alerta l WHERE l.conta_id = p_conta
                    OR l.numero_hmac = (SELECT w.numero_hmac FROM balcao.wa_contato w WHERE w.conta_id = p_conta)), '[]'::jsonb),
    -- M3: vínculo com o WhatsApp do robô (o número fica cifrado e não sai aqui) e os pedidos de receber mensagens
    'whatsapp', (SELECT pg_catalog.jsonb_build_object('vinculado_em', interno.iso(w.vinculado_em),
                   'optins', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tipo', o.tipo, 'versao', o.texto_versao, 'aceito_em', interno.iso(o.aceito_em),
                     'saida_em', CASE WHEN o.saida_em IS NULL THEN NULL ELSE interno.iso(o.saida_em) END) ORDER BY o.aceito_em, o.id)
                     FROM balcao.wa_optin o WHERE o.numero_hmac = w.numero_hmac), '[]'::jsonb))
                 FROM balcao.wa_contato w WHERE w.conta_id = p_conta),
    -- M4: anúncios da pessoa que foram para a página do Facebook
    'facebook', pg_catalog.jsonb_build_object('posts', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('anuncio_codigo', '#NUM-' || a.numero, 'estado', p.estado,
                   'publicado_em', CASE WHEN p.publicado_em IS NULL THEN NULL ELSE interno.iso(p.publicado_em) END,
                   'retirado_em', CASE WHEN p.retirado_em IS NULL THEN NULL ELSE interno.iso(p.retirado_em) END) ORDER BY p.criado_em, p.anuncio_id)
                 FROM balcao.fb_post p JOIN balcao.anuncio a ON a.id = p.anuncio_id
                WHERE a.dono_id = p_conta AND a.numero IS NOT NULL AND p.estado IN ('publicado','retirar','retirado','incerto')), '[]'::jsonb)),
    -- 0460: Meu Álbum (peças que faltam na coleção)
    'album', interno.album_json(p_conta))
$f$;

REVOKE REFERENCES ON TABLE balcao.conta FROM balcao_app;
REVOKE REFERENCES ON TABLE balcao.anuncio FROM balcao_app;
REVOKE TRIGGER ON balcao.conta FROM balcao_app;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 8. EXECUTE por assinatura (igual à 0410) e retirada das permissões TEMPORÁRIAS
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
