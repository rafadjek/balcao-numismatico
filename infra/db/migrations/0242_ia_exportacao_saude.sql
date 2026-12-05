-- 0242 (M2, 05/12/2026): fecha as duas pendências de dados do M2. A 0100 a 0241 NÃO são alteradas: só CREATE OR REPLACE.
-- Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- 1. Exportação LGPD (interno.exportacao_montar igual à 0161 +): o consentimento 'ia' entra na lista (antes ficava de fora) e o bloco
--    `ia` traz os usos guardados (dia, tipo, resultado, quando) e as sugestões guardadas (foto, sugestão já filtrada, quando).
--    A foto enviada nunca é guardada, então não aparece. Usos e sugestões somem em 30 dias pela retenção da 0240.
-- 2. Painel do admin (api.admin_saude igual à 0170 +): `ia` com as chamadas à IA hoje (a mesma conta do teto global da 0241) e o teto.
-- 3. Sessão (api.sessao_conta igual à 0111 + `ia_ligada`): o canal 'ia' está ligado e utilizável (mesma regra do ia_reservar da 0241).
--    O BFF soma a isso a existência da chave do Gemini e a tela só mostra a busca por foto e o "Identificar pela foto" com os dois.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas no fim)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 2. Exportação (igual à 0161 + consentimento 'ia' + bloco ia)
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
                 FROM balcao.consentimento k WHERE k.conta_id = p_conta AND k.tipo IN ('termos','privacidade','contato','ia') AND k.acao IN ('aceitou','revogou')), '[]'::jsonb),
    'ia', pg_catalog.jsonb_build_object(
      'usos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('dia', u.dia::text, 'tipo', u.tipo, 'resultado', u.estado, 'em', interno.iso(u.criado_em))
                   ORDER BY u.criado_em, u.id) FROM balcao.uso_ia u WHERE u.conta_id = p_conta), '[]'::jsonb),
      'sugestoes', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('foto_id', s.foto_id, 'sugestao', s.sugestao, 'em', interno.iso(s.criado_em))
                   ORDER BY s.criado_em, s.id) FROM balcao.sugestao_ia s WHERE s.conta_id = p_conta), '[]'::jsonb)))
$f$;

-- ---------------------------------------------------------------------------
-- 3. Saúde do admin (igual à 0170 + ia)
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
    'ia', pg_catalog.jsonb_build_object('chamadas_hoje', interno.ia_chamadas_hoje(), 'teto_dia', interno.cfg('ia_teto_dia')),
    'prazos', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('nome', 'oauth_drive', 'alerta', interno.prazo_alerta(v_op.prazo_oauth_drive),
        'vence_em', CASE WHEN v_op.prazo_oauth_drive IS NULL THEN NULL ELSE interno.iso(v_op.prazo_oauth_drive) END),
      pg_catalog.jsonb_build_object('nome', 'disparo', 'alerta', interno.prazo_alerta(v_op.prazo_token_disparo),
        'vence_em', CASE WHEN v_op.prazo_token_disparo IS NULL THEN NULL ELSE interno.iso(v_op.prazo_token_disparo) END))));
END $f$;

-- ---------------------------------------------------------------------------
-- 4. Sessão (igual à 0111 + ia_ligada)
-- ---------------------------------------------------------------------------
-- Canal 'ia' ligado e com o circuito fechado (ou já vencido): a mesma condição que o ia_reservar usa para chamar a IA.
CREATE OR REPLACE FUNCTION interno.ia_canal_usavel()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE((SELECT k.ligado AND (k.estado = 'ok' OR (k.estado = 'degradado' AND COALESCE(k.aberto_ate, pg_catalog.clock_timestamp()) <= pg_catalog.clock_timestamp()))
                     FROM balcao.canal k WHERE k.nome = 'ia'), false)
$f$;

CREATE OR REPLACE FUNCTION api.sessao_conta(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; c record; v_escopo text := 'normal';
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'escopo' THEN
    v_escopo := p_dados ->> 'escopo';
    IF pg_catalog.jsonb_typeof(p_dados -> 'escopo') IS DISTINCT FROM 'string' OR v_escopo NOT IN ('normal','cadastro','recuperacao') THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY[v_escopo]);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v -> 'conta_id' = 'null'::jsonb THEN RETURN interno.resp(200, v || pg_catalog.jsonb_build_object('conta', NULL)); END IF;
  SELECT * INTO c FROM balcao.conta WHERE id = (v ->> 'conta_id')::uuid;
  IF NOT FOUND THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  RETURN interno.resp(200, v || pg_catalog.jsonb_build_object('conta', pg_catalog.jsonb_build_object(
    'id', c.id, 'nome', c.nome, 'uf', c.uf, 'estado', c.estado,
    'email_confirmado', c.email_confirmado_em IS NOT NULL, 'email', interno.email_ler(c.id)),
    'ia_ligada', interno.ia_canal_usavel()));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 5. EXECUTE por assinatura (igual à 0241) e retirada das permissões TEMPORÁRIAS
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
