-- 0490 (07/12/2026): pedido do Rafael ("criar uma tarefa para ir me avisando" e a página de planos com lista de espera).
-- 1. Medição de uso, de hora em hora, pelo tick: banco (tamanho real), fotos (bytes registrados das fotos), IA por foto (teto do dia),
--    mensagens do robô (teto de 24 h do chip) e contas ativas (gatilho de 500 para começar a cobrar). Banco e fotos passam a encher
--    os medidores do /admin (balcao.cota, que até aqui ficava "sem dado"). A trava de 95% da 0160 (cota_verificar) ainda não é
--    chamada pelo BFF: a medição só informa.
-- 2. Aviso pelo WhatsApp do robô ao número ligado à conta admin quando um recurso SOBE de faixa: 50%, 70% e 90% para banco, fotos e
--    contas; só 90% para IA e robô (eles zeram todo dia). No máximo 1 mensagem a cada 20 h, juntando tudo o que subiu. Sem número de
--    admin ligado: nada sai e a faixa não anda (o aviso vai quando o número for ligado). Descer de faixa é silencioso.
-- 3. Lista de espera dos planos (página /planos): a conta marca interesse no Plano Vendedor e/ou no Radar na hora. Some quando a conta
--    é anonimizada (como o álbum) e entra na exportação (LGPD). O admin vê só as contagens.
-- A 0100 a 0480 NÃO são alteradas: tabelas novas, CREATE OR REPLACE e a troca da regra de tipo de wa_envio (+ 'aviso'). Reaplicável.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta TO balcao_app;   -- temporário (revogado no fim), igual à 0460
GRANT TRIGGER ON balcao.conta TO balcao_app;              -- só para criar o gatilho da lista de espera; revogado no fim

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
-- Última faixa avisada de cada recurso (0, 50, 70 ou 90) e a última medição.
CREATE TABLE IF NOT EXISTS balcao.uso_aviso (
  recurso text PRIMARY KEY CHECK (recurso IN ('banco','arquivos','ia','robo','contas')),
  faixa smallint NOT NULL DEFAULT 0 CHECK (faixa IN (0, 50, 70, 90)),
  percentual numeric(7,1) CHECK (percentual IS NULL OR percentual >= 0),
  medido_em timestamptz,
  avisado_em timestamptz
);

-- Interesse nos planos pagos (ainda não cobrados). Uma linha por conta; sem nenhum dos dois marcados, a linha sai.
CREATE TABLE IF NOT EXISTS balcao.lista_espera (
  conta_id uuid PRIMARY KEY REFERENCES balcao.conta (id),
  vendedor boolean NOT NULL DEFAULT false,
  radar boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  atualizado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT lista_espera_algum CHECK (vendedor OR radar)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['uso_aviso','lista_espera'] LOOP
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

INSERT INTO balcao.uso_aviso (recurso) VALUES ('banco'), ('arquivos'), ('ia'), ('robo'), ('contas') ON CONFLICT (recurso) DO NOTHING;

-- Fila do robô: novo tipo 'aviso' (mensagem ao admin). Texto sem telefone nem e-mail, como os demais (A74).
ALTER TABLE balcao.wa_envio DROP CONSTRAINT IF EXISTS wa_envio_tipo_check;
ALTER TABLE balcao.wa_envio ADD CONSTRAINT wa_envio_tipo_check CHECK (tipo IN ('confirmacao','resposta','alerta','catalogo','aviso'));

-- ---------------------------------------------------------------------------
-- 2. Medição e aviso
-- ---------------------------------------------------------------------------
-- Limites do plano gratuito do Supabase (500 MB de banco, 1 GB de arquivos) e o gatilho de cobrança (500 contas). Mudou o plano:
-- nova migração com os números novos.
CREATE OR REPLACE FUNCTION interno.uso_tetos()
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$ SELECT '{"banco": 524288000, "arquivos": 1073741824, "contas": 500}'::jsonb $f$;

-- Faixa de um percentual: banco, fotos e contas avisam em 50/70/90; IA e robô (zeram todo dia) só em 90.
CREATE OR REPLACE FUNCTION interno.uso_faixa(p_recurso text, p_pct numeric)
RETURNS smallint LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT (CASE
    WHEN p_pct IS NULL THEN 0
    WHEN p_pct >= 90 THEN 90
    WHEN p_recurso IN ('ia','robo') THEN 0
    WHEN p_pct >= 70 THEN 70
    WHEN p_pct >= 50 THEN 50
    ELSE 0 END)::smallint
$f$;

-- Números de WhatsApp ligados a contas admin ativas (quem recebe o aviso).
CREATE OR REPLACE FUNCTION interno.uso_numeros_admin()
RETURNS SETOF text LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT w.numero_hmac FROM balcao.wa_contato w
    JOIN balcao.papel p ON p.conta_id = w.conta_id AND p.papel = 'admin'
    JOIN balcao.conta c ON c.id = w.conta_id AND c.estado = 'ativa'
   WHERE w.sair_em IS NULL
$f$;

-- Mede tudo e grava em uso_aviso (e banco/fotos também em balcao.cota). Devolve os percentuais. Não avisa.
CREATE OR REPLACE FUNCTION interno.uso_medir_agora(p_agora timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  t jsonb := interno.uso_tetos(); v_banco bigint; v_arq bigint; v_ia_teto bigint := interno.cfg('ia_teto_dia'); v_wa_teto bigint := interno.cfg('wa_por_dia');
  v_pct jsonb := '{}'::jsonb; v_contas bigint; v_robo bigint;
BEGIN
  BEGIN
    v_banco := pg_catalog.pg_database_size(pg_catalog.current_database());
  EXCEPTION WHEN insufficient_privilege THEN v_banco := NULL;   -- sem permissão no servidor: fica sem dado, o resto segue
  END;
  v_arq := COALESCE((SELECT pg_catalog.sum(f.bytes) FROM balcao.foto f WHERE f.bytes IS NOT NULL), 0);
  v_contas := (SELECT pg_catalog.count(*) FROM balcao.conta c WHERE c.estado = 'ativa');
  v_robo := COALESCE((SELECT pg_catalog.sum(interno.wa_peso(e.texto)) FROM balcao.wa_envio e
                       WHERE e.estado = 'enviado' AND e.enviado_em > p_agora - interval '24 hours'), 0);

  IF v_banco IS NOT NULL THEN
    UPDATE balcao.cota SET usado = v_banco, reservado = 0, teto = (t ->> 'banco')::bigint, medido_em = p_agora, fonte = 'tamanho_do_banco' WHERE recurso = 'banco';
    v_pct := v_pct || pg_catalog.jsonb_build_object('banco', pg_catalog.round(v_banco * 100.0 / (t ->> 'banco')::bigint, 1));
  END IF;
  UPDATE balcao.cota SET usado = v_arq, reservado = 0, teto = (t ->> 'arquivos')::bigint, medido_em = p_agora, fonte = 'fotos_registradas' WHERE recurso = 'arquivos';
  v_pct := v_pct || pg_catalog.jsonb_build_object(
    'arquivos', pg_catalog.round(v_arq * 100.0 / (t ->> 'arquivos')::bigint, 1),
    'contas', pg_catalog.round(v_contas * 100.0 / (t ->> 'contas')::bigint, 1),
    'ia', CASE WHEN v_ia_teto > 0 THEN pg_catalog.round(interno.ia_chamadas_hoje() * 100.0 / v_ia_teto, 1) ELSE NULL END,
    'robo', CASE WHEN v_wa_teto > 0 THEN pg_catalog.round(v_robo * 100.0 / v_wa_teto, 1) ELSE NULL END);

  UPDATE balcao.uso_aviso u SET percentual = (v_pct ->> u.recurso)::numeric, medido_em = p_agora WHERE v_pct ? u.recurso;
  RETURN v_pct || pg_catalog.jsonb_build_object('_contas', v_contas, '_ia_teto', v_ia_teto, '_wa_teto', v_wa_teto);
END $f$;

-- Linha do aviso de um recurso, em português simples.
CREATE OR REPLACE FUNCTION interno.uso_linha(p_recurso text, p_pct numeric, p_m jsonb)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT '• ' || CASE p_recurso
    WHEN 'banco' THEN 'Banco de dados: ' || pg_catalog.round(p_pct)::bigint || '% dos 500 MB grátis'
    WHEN 'arquivos' THEN 'Fotos: ' || pg_catalog.round(p_pct)::bigint || '% do 1 GB grátis'
    WHEN 'contas' THEN 'Cadastros: ' || (p_m ->> '_contas') || ' contas ativas (' || pg_catalog.round(p_pct)::bigint || '% da meta de 500 para começar a cobrar)'
    WHEN 'ia' THEN 'IA por foto: ' || pg_catalog.round(p_pct)::bigint || '% do teto de hoje (' || (p_m ->> '_ia_teto') || ' por dia)'
    ELSE 'Mensagens do robô: ' || pg_catalog.round(p_pct)::bigint || '% do teto de 24 h do chip (' || (p_m ->> '_wa_teto') || ')' END
$f$;

-- Chamada pelo tick a cada minuto; mede de hora em hora. Porta interna (sem sessão).
CREATE OR REPLACE FUNCTION api.uso_medir(p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_e jsonb := interno.porta_interna(p_ctx, p_dados); v_agora timestamptz := pg_catalog.clock_timestamp(); v_m jsonb; x record;
  v_novas jsonb := '{}'::jsonb; v_linhas text[] := ARRAY[]::text[]; v_txt text; v_n integer := 0; v_lista bigint; v_f smallint;
BEGIN
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF EXISTS (SELECT 1 FROM balcao.uso_aviso WHERE recurso = 'arquivos' AND medido_em > v_agora - interval '55 minutes') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'cedo'));
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('balcao.uso_medir'));
  IF EXISTS (SELECT 1 FROM balcao.uso_aviso WHERE recurso = 'arquivos' AND medido_em > v_agora - interval '55 minutes') THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'cedo'));
  END IF;
  v_m := interno.uso_medir_agora(v_agora);

  FOR x IN SELECT recurso, faixa FROM balcao.uso_aviso WHERE v_m ? recurso ORDER BY CASE recurso WHEN 'arquivos' THEN 1 WHEN 'banco' THEN 2 WHEN 'robo' THEN 3 WHEN 'ia' THEN 4 ELSE 5 END LOOP
    v_f := interno.uso_faixa(x.recurso, (v_m ->> x.recurso)::numeric);
    IF v_f < x.faixa THEN
      UPDATE balcao.uso_aviso SET faixa = v_f WHERE recurso = x.recurso;            -- desceu: silencioso (pode avisar de novo depois)
    ELSIF v_f > x.faixa THEN
      v_novas := v_novas || pg_catalog.jsonb_build_object(x.recurso, v_f);
      v_linhas := v_linhas || interno.uso_linha(x.recurso, (v_m ->> x.recurso)::numeric, v_m);
    END IF;
  END LOOP;

  IF v_novas <> '{}'::jsonb AND EXISTS (SELECT 1 FROM interno.uso_numeros_admin())
     AND NOT EXISTS (SELECT 1 FROM balcao.wa_envio WHERE tipo = 'aviso' AND criado_em > v_agora - interval '20 hours') THEN
    v_lista := (SELECT pg_catalog.count(*) FROM balcao.lista_espera);
    v_txt := 'Aviso do Balcão: uso do plano gratuito subiu.' || pg_catalog.chr(10) || pg_catalog.array_to_string(v_linhas, pg_catalog.chr(10))
          || pg_catalog.chr(10) || 'Lista de espera dos planos: ' || v_lista || CASE WHEN v_lista = 1 THEN ' pessoa.' ELSE ' pessoas.' END
          || pg_catalog.chr(10) || CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(v_novas) k WHERE k.value::integer >= 90)
                                      THEN 'Algo passou de 90%: hora de decidir a mudança de plano ou ligar a cobrança.'
                                      ELSE 'Nada para fazer agora; é só para acompanhar.' END
          || pg_catalog.chr(10) || 'Painel: {site}/admin';
    -- Aviso antigo que não saiu (robô desligado) é trocado pelo novo: nunca chegam vários atrasados de uma vez.
    UPDATE balcao.wa_envio SET estado = 'cancelado', erro_codigo = 'SUBSTITUIDO' WHERE tipo = 'aviso' AND estado = 'pendente';
    INSERT INTO balcao.wa_envio (numero_hmac, tipo, texto) SELECT n, 'aviso', pg_catalog.left(v_txt, 2000) FROM interno.uso_numeros_admin() AS n;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    UPDATE balcao.uso_aviso u SET faixa = (v_novas ->> u.recurso)::smallint, avisado_em = v_agora WHERE v_novas ? u.recurso;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('situacao', 'medido', 'avisos', v_n));
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Lista de espera
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.lista_espera_json(p_conta uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$
  SELECT COALESCE((SELECT pg_catalog.jsonb_build_object('vendedor', l.vendedor, 'radar', l.radar, 'desde', interno.iso(l.criado_em))
                     FROM balcao.lista_espera l WHERE l.conta_id = p_conta),
                  pg_catalog.jsonb_build_object('vendedor', false, 'radar', false, 'desde', NULL))
$f$;

CREATE OR REPLACE FUNCTION api.lista_espera_ler(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  RETURN interno.resp(200, interno.lista_espera_json(v_conta));
END $f$;

-- Marca ou desmarca os dois interesses de uma vez. Os dois falsos = sair da lista.
CREATE OR REPLACE FUNCTION api.lista_espera_marcar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_vend boolean; v_radar boolean;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['vendedor','radar']) OR NOT (p_dados ? 'vendedor') OR NOT (p_dados ? 'radar')
     OR pg_catalog.jsonb_typeof(p_dados -> 'vendedor') IS DISTINCT FROM 'boolean' OR pg_catalog.jsonb_typeof(p_dados -> 'radar') IS DISTINCT FROM 'boolean' THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_vend := (p_dados ->> 'vendedor')::boolean;
  v_radar := (p_dados ->> 'radar')::boolean;
  IF NOT v_vend AND NOT v_radar THEN
    DELETE FROM balcao.lista_espera WHERE conta_id = v_conta;
  ELSE
    INSERT INTO balcao.lista_espera (conta_id, vendedor, radar) VALUES (v_conta, v_vend, v_radar)
      ON CONFLICT (conta_id) DO UPDATE SET vendedor = EXCLUDED.vendedor, radar = EXCLUDED.radar, atualizado_em = pg_catalog.clock_timestamp();
  END IF;
  RETURN interno.resp(200, interno.lista_espera_json(v_conta));
END $f$;

-- Admin: contagens da lista, uso medido e se há número para receber o aviso. Nunca quem está na lista.
CREATE OR REPLACE FUNCTION api.admin_planos(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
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
    'lista', pg_catalog.jsonb_build_object(
      'total', (SELECT pg_catalog.count(*) FROM balcao.lista_espera),
      'vendedor', (SELECT pg_catalog.count(*) FROM balcao.lista_espera WHERE vendedor),
      'radar', (SELECT pg_catalog.count(*) FROM balcao.lista_espera WHERE radar)),
    'uso', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('recurso', u.recurso, 'percentual', u.percentual, 'faixa', u.faixa,
               'medido_em', CASE WHEN u.medido_em IS NULL THEN NULL ELSE interno.iso(u.medido_em) END,
               'avisado_em', CASE WHEN u.avisado_em IS NULL THEN NULL ELSE interno.iso(u.avisado_em) END)
             ORDER BY CASE u.recurso WHEN 'arquivos' THEN 1 WHEN 'banco' THEN 2 WHEN 'robo' THEN 3 WHEN 'ia' THEN 4 ELSE 5 END) FROM balcao.uso_aviso u), '[]'::jsonb),
    'aviso_whatsapp', EXISTS (SELECT 1 FROM interno.uso_numeros_admin())));
END $f$;

-- Conta anonimizada pela exclusão (nome apagado na etapa "dados"): sai da lista junto (como o álbum, 0460).
CREATE OR REPLACE FUNCTION interno.tg_conta_lista_espera_apagar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
BEGIN
  IF OLD.nome IS NOT NULL AND NEW.nome IS NULL THEN
    DELETE FROM balcao.lista_espera WHERE conta_id = NEW.id;
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS conta_lista_espera_apagar ON balcao.conta;
CREATE TRIGGER conta_lista_espera_apagar AFTER UPDATE OF nome ON balcao.conta FOR EACH ROW EXECUTE FUNCTION interno.tg_conta_lista_espera_apagar();

-- Exportação (LGPD): igual à 0460 + a lista de espera.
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
    'alertas', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', l.id, 'filtros', l.filtros, 'site', l.site, 'whatsapp', l.whatsapp,
                   'ativo', l.ativo, 'criado_em', interno.iso(l.criado_em)) ORDER BY l.criado_em, l.id)
                 FROM balcao.alerta l WHERE l.conta_id = p_conta
                    OR l.numero_hmac = (SELECT w.numero_hmac FROM balcao.wa_contato w WHERE w.conta_id = p_conta)), '[]'::jsonb),
    'whatsapp', (SELECT pg_catalog.jsonb_build_object('vinculado_em', interno.iso(w.vinculado_em),
                   'optins', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('tipo', o.tipo, 'versao', o.texto_versao, 'aceito_em', interno.iso(o.aceito_em),
                     'saida_em', CASE WHEN o.saida_em IS NULL THEN NULL ELSE interno.iso(o.saida_em) END) ORDER BY o.aceito_em, o.id)
                     FROM balcao.wa_optin o WHERE o.numero_hmac = w.numero_hmac), '[]'::jsonb))
                 FROM balcao.wa_contato w WHERE w.conta_id = p_conta),
    'facebook', pg_catalog.jsonb_build_object('posts', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('anuncio_codigo', '#NUM-' || a.numero, 'estado', p.estado,
                   'publicado_em', CASE WHEN p.publicado_em IS NULL THEN NULL ELSE interno.iso(p.publicado_em) END,
                   'retirado_em', CASE WHEN p.retirado_em IS NULL THEN NULL ELSE interno.iso(p.retirado_em) END) ORDER BY p.criado_em, p.anuncio_id)
                 FROM balcao.fb_post p JOIN balcao.anuncio a ON a.id = p.anuncio_id
                WHERE a.dono_id = p_conta AND a.numero IS NOT NULL AND p.estado IN ('publicado','retirar','retirado','incerto')), '[]'::jsonb)),
    'album', interno.album_json(p_conta),
    -- 0490: lista de espera dos planos (só se a pessoa entrou)
    'lista_espera', (SELECT pg_catalog.jsonb_build_object('vendedor', l.vendedor, 'radar', l.radar, 'desde', interno.iso(l.criado_em))
                       FROM balcao.lista_espera l WHERE l.conta_id = p_conta))
$f$;

REVOKE REFERENCES ON TABLE balcao.conta FROM balcao_app;
REVOKE TRIGGER ON balcao.conta FROM balcao_app;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 4. EXECUTE por assinatura (igual à 0460) e retirada das permissões TEMPORÁRIAS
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
