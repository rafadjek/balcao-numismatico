-- 0410 (M4, 06/12/2026): correções da revisão do M4. A 0100 a 0400 NÃO são alteradas: só CREATE OR REPLACE, uma coluna e uma
-- regra de CHECK. Reaplicável.
--   1. Consentimento do Facebook no registro de consentimentos (tipo 'facebook', com a versão do texto): entra na exportação
--      LGPD e a restauração do backup (0170, passo 5) o mantém revogado. A coluna conta.facebook_consentido_em vira só cópia,
--      atualizada por interno.consent_gravar (também na restauração).
--   2. Checagem da página: o canal ligado fica 'degradado/SEM_CHECAGEM' até a primeira checagem boa (0160). fb_reservar passa a
--      pedir ao BFF que confira a página (quem é o dono do token) e o resultado vai por api.canal_checagem.
--   3. Exportação LGPD: consentimento 'facebook', posts da pessoa na página, alertas (M3) e vínculo do WhatsApp (sem o número,
--      que fica cifrado).
--   4. Referência de preços: período só com o mês (antes saía a data e a hora exatas das negociações).
--   5. Post incerto: confere 5 min depois e procura duas vezes antes de publicar de novo (evita post repetido na página).
--   6. Catálogo pelo WhatsApp: com o canal desligado o dia não é marcado como feito (ligar às 20 h ainda envia); depois das
--      22 h não envia mais naquele dia.
--   7. Painel: descartados nos últimos 7 dias pela data do descarte.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Consentimento 'facebook'
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'balcao.consentimento'::regclass AND conname = 'consentimento_tipo_check'
                   AND pg_catalog.pg_get_constraintdef(oid) LIKE '%''facebook''%') THEN
    ALTER TABLE balcao.consentimento DROP CONSTRAINT IF EXISTS consentimento_tipo_check;
    ALTER TABLE balcao.consentimento ADD CONSTRAINT consentimento_tipo_check CHECK (tipo IN ('termos','privacidade','contato','ia','facebook'));
  END IF;
END $$;

-- Igual à 0112 + a cópia do consentimento do Facebook na conta (a conciliação e o painel leem a coluna).
CREATE OR REPLACE FUNCTION interno.consent_gravar(p_conta uuid, p_tipo text, p_versao text, p_acao text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE u jsonb := interno.consent_ultimo(p_conta, p_tipo);
BEGIN
  IF p_acao = 'aceitou' AND u ->> 'acao' = 'aceitou' AND u ->> 'versao' = p_versao THEN RETURN false; END IF;
  IF p_acao = 'revogou' AND (u IS NULL OR u ->> 'acao' = 'revogou') THEN RETURN false; END IF;
  INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao) VALUES (p_conta, p_tipo, p_versao, p_acao);
  IF p_acao = 'revogou' THEN
    INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('consentimento', p_conta::text, 'revogou:' || p_tipo);
  END IF;
  IF p_tipo = 'facebook' THEN
    UPDATE balcao.conta SET facebook_consentido_em = CASE WHEN p_acao = 'aceitou' THEN COALESCE(facebook_consentido_em, pg_catalog.clock_timestamp()) ELSE NULL END
     WHERE id = p_conta;
  END IF;
  RETURN true;
END $f$;

-- Quem autorizou pela 0400 (só a coluna) ganha o registro, com a versão do primeiro texto.
INSERT INTO balcao.consentimento (conta_id, tipo, versao, acao, criado_em)
SELECT c.id, 'facebook', 'fb-2026-12-06', 'aceitou', c.facebook_consentido_em FROM balcao.conta c
 WHERE c.facebook_consentido_em IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM balcao.consentimento k WHERE k.conta_id = c.id AND k.tipo = 'facebook');

-- Igual à 0400, com a versão do texto mostrado (obrigatória ao autorizar) e o registro pelo consent_gravar.
CREATE OR REPLACE FUNCTION api.facebook_consentir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_sim boolean; u jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['consentir','versao']) OR pg_catalog.jsonb_typeof(p_dados -> 'consentir') IS DISTINCT FROM 'boolean'
     OR (p_dados ? 'versao' AND (pg_catalog.jsonb_typeof(p_dados -> 'versao') IS DISTINCT FROM 'string' OR (p_dados ->> 'versao') !~ '^fb-[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
     OR ((p_dados ->> 'consentir')::boolean AND NOT p_dados ? 'versao') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_sim := (p_dados ->> 'consentir')::boolean;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  -- conta banida não autoriza (igual à rota genérica de consentimentos, 0240); retirar continua valendo
  IF v_sim AND EXISTS (SELECT 1 FROM balcao.conta WHERE id = v_conta AND estado = 'banida') THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  IF v_sim THEN
    PERFORM interno.consent_gravar(v_conta, 'facebook', p_dados ->> 'versao', 'aceitou');
  ELSE
    u := interno.consent_ultimo(v_conta, 'facebook');
    IF u IS NOT NULL THEN PERFORM interno.consent_gravar(v_conta, 'facebook', u ->> 'versao', 'revogou'); END IF;
    UPDATE balcao.conta SET facebook_consentido_em = NULL WHERE id = v_conta AND facebook_consentido_em IS NOT NULL;
    UPDATE balcao.fb_post p SET estado = 'cancelado' FROM balcao.anuncio a
     WHERE a.id = p.anuncio_id AND a.dono_id = v_conta AND p.estado = 'publicar' AND p.reservado_ate IS NULL;
    UPDATE balcao.fb_post p SET estado = 'retirar', disponivel_em = pg_catalog.clock_timestamp(), tentativas = 0 FROM balcao.anuncio a
     WHERE a.id = p.anuncio_id AND a.dono_id = v_conta AND p.estado = 'publicado';
  END IF;
  RETURN interno.resp(200, interno.fb_situacao_json(v_conta));
END $f$;

-- ---------------------------------------------------------------------------
-- 2. Exportação (igual à 0242 + consentimento 'facebook', facebook, alertas e whatsapp)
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
                WHERE a.dono_id = p_conta AND a.numero IS NOT NULL AND p.estado IN ('publicado','retirar','retirado','incerto')), '[]'::jsonb)))
$f$;

-- ---------------------------------------------------------------------------
-- 3. Referência de preços: período só com o mês (igual à 0400, menos a data exata)
-- ---------------------------------------------------------------------------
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
  -- só o mês (início do mês em Brasília): a data e a hora de cada negociação não saem
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('suficiente', true, 'n', v_n, 'minimo', c_minimo,
    'menor_centavos', v_min, 'maior_centavos', v_max,
    'de', interno.iso(pg_catalog.date_trunc('month', v_de, 'America/Sao_Paulo')), 'ate', interno.iso(pg_catalog.date_trunc('month', v_ate, 'America/Sao_Paulo'))));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Catálogo pelo WhatsApp: das 19 h às 22 h de Brasília, só com o canal ligado
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.catalogo_enfileirar_em(v_local timestamp)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_n integer; v_envios integer := 0;
BEGIN
  IF EXTRACT(HOUR FROM v_local) < 19 THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'cedo')); END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.catalogo_dia'));
  IF EXISTS (SELECT 1 FROM balcao.catalogo_dia WHERE dia = v_local::date) THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'feito')); END IF;
  -- nada de mensagem tarde da noite; e com o canal desligado o dia fica em aberto (ligar às 20 h ainda envia)
  IF EXTRACT(HOUR FROM v_local) >= 22 THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'tarde')); END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.canal WHERE nome = 'whatsapp' AND ligado) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'sem_canal'));
  END IF;
  v_n := pg_catalog.jsonb_array_length(interno.catalogo_itens(60));
  IF v_n > 0 THEN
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

-- ---------------------------------------------------------------------------
-- 5. Facebook: data do descarte, conferência sem post repetido e checagem da página
-- ---------------------------------------------------------------------------
RESET ROLE;
ALTER TABLE balcao.fb_post ADD COLUMN IF NOT EXISTS descartado_em timestamptz;
SET LOCAL ROLE balcao_app;

-- Igual à 0400 + descartado_em e, na reserva vencida de uma publicação, conferência só 5 min depois (o post pode demorar a
-- aparecer no feed).
CREATE OR REPLACE FUNCTION interno.fb_conciliar()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE k balcao.canal%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO k FROM balcao.canal WHERE nome = 'facebook';
  IF k.ligado THEN
    INSERT INTO balcao.fb_post (anuncio_id, numero)
    SELECT a.id, a.numero FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id
     WHERE a.estado = 'ativo' AND c.estado = 'ativa' AND c.facebook_consentido_em IS NOT NULL
       AND a.aprovado_em > GREATEST(v_agora - interval '48 hours', COALESCE(k.alterada_em, v_agora - interval '48 hours'))
       AND interno.anuncio_publico(a.id)
    ON CONFLICT (anuncio_id) DO NOTHING;
  END IF;
  UPDATE balcao.fb_post SET estado = 'cancelado', erro_codigo = NULL
   WHERE estado = 'publicar' AND reservado_ate IS NULL AND NOT interno.fb_desejado(anuncio_id);
  UPDATE balcao.fb_post SET estado = 'retirar', disponivel_em = v_agora, tentativas = 0, erro_codigo = NULL
   WHERE estado = 'publicado' AND reservado_ate IS NULL AND NOT interno.fb_desejado(anuncio_id);
  UPDATE balcao.fb_post SET estado = 'descartado', descartado_em = v_agora, erro_codigo = COALESCE(erro_codigo, 'PRAZO_48H')
   WHERE estado = 'publicar' AND reservado_ate IS NULL AND criado_em < v_agora - interval '48 hours';
  UPDATE balcao.fb_post SET estado = CASE WHEN estado = 'publicar' THEN 'incerto' ELSE estado END,
         disponivel_em = CASE WHEN estado = 'publicar' THEN v_agora + interval '5 minutes' ELSE disponivel_em END,
         reservado_ate = NULL, executor = NULL
   WHERE reservado_ate IS NOT NULL AND reservado_ate < v_agora;
END $f$;

-- Igual à 0400 + `checar`: canal ligado que ainda não passou numa checagem (recém-ligado ou fim da pausa). O BFF confere de
-- quem é o token e devolve por api.canal_checagem: ok = canal 'ok'; não = pausa de 15 min com o código.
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
                 'tipo', a.tipo, 'replica', a.replica, 'uf', c.uf)
          FROM balcao.anuncio a JOIN balcao.conta c ON c.id = a.dono_id WHERE a.id = p.anuncio_id) END));
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('jobs', v_jobs, 'canal_ligado', k.ligado, 'checar', COALESCE(v_checar, false)));
END $f$;

-- Igual à 0400, com a conferência sem post repetido: "incerto" confere 5 min depois e "não achado" procura mais uma vez
-- (5 min depois) antes de voltar a publicar.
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
    UPDATE balcao.fb_post SET estado = 'incerto', reservado_ate = NULL, executor = NULL, disponivel_em = v_agora + interval '5 minutes', erro_codigo = 'INCERTO'
     WHERE anuncio_id = p.anuncio_id;
  ELSIF v_res = 'nao_achado' AND p.erro_codigo IS DISTINCT FROM 'NAO_ACHADO_1' THEN
    -- 1ª busca sem resultado: o feed pode atrasar; procura de novo em 5 min antes de publicar outra vez
    UPDATE balcao.fb_post SET reservado_ate = NULL, executor = NULL, disponivel_em = v_agora + interval '5 minutes', erro_codigo = 'NAO_ACHADO_1'
     WHERE anuncio_id = p.anuncio_id;
  ELSIF v_res = 'nao_achado' THEN
    UPDATE balcao.fb_post SET estado = 'publicar', reservado_ate = NULL, executor = NULL, disponivel_em = v_agora, erro_codigo = NULL WHERE anuncio_id = p.anuncio_id;
  ELSE
    UPDATE balcao.fb_post SET reservado_ate = NULL, executor = NULL, disponivel_em = v_agora + v_esp, erro_codigo = COALESCE(v_cod, 'FALHA') WHERE anuncio_id = p.anuncio_id;
  END IF;
  IF v_res = 'incerto' THEN
    NULL;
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

-- Igual à 0400, com os descartados dos últimos 7 dias pela data do descarte.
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
    'consentimentos', (SELECT pg_catalog.count(*) FROM balcao.conta WHERE facebook_consentido_em IS NOT NULL AND estado = 'ativa'))
  FROM balcao.canal k WHERE k.nome = 'facebook'
$f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 6. EXECUTE por assinatura (igual à 0400) e retirada das permissões TEMPORÁRIAS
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
