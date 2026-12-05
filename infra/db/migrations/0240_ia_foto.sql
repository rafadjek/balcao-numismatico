-- 0240 (M2, 05/12/2026): IA por foto (F7, A51 a A63). A 0100 a 0230 NÃO são alteradas: tudo aqui é CREATE TABLE IF NOT EXISTS,
-- CREATE OR REPLACE, INSERT ... ON CONFLICT DO NOTHING ou ALTER condicionado. Reaplicável sem mudar o catálogo nem os dados.
--
-- Quem executa: o papel de migração, pelo executor, que abre a transação. Sem controle de transação aqui.
-- A foto enviada NUNCA é guardada aqui: o banco só conta os usos e guarda a sugestão já filtrada pelo BFF (lista branca, A56).
-- O que entra:
--   1. consentimento.tipo aceita 'ia'; api.consentimento_registrar igual à 0112 com 'ia' (versão livre de 1 a 40, como 'contato';
--      o BFF confere a versão vigente no uso). Revogar 'ia' só registra: o próximo uso pede de novo (A59).
--   2. Tabelas uso_ia (contador por conta e dia de Brasília), sugestao_ia (sugestão filtrada por foto) e conferencia_ia (por anúncio).
--   3. Config: ia_limite_dia_conta (10) e ia_teto_dia (200), com faixa em interno.config_valida (igual à 0190 + as duas).
--   4. RPCs: ia_reservar (consentimento, foto própria processada, canal 'ia', limites com trava da conta e trava global na cota 'ia'),
--      ia_concluir (ok/falhou; falha NÃO consome o limite; ok de anúncio grava a sugestão) e ia_conferir (PUT conferencia-ia).
--   5. A55: anúncio com sugestão numa foto sua e sem conferência posterior não vai à moderação. Bloqueio no banco em dois pontos:
--      interno.anuncio_valido (igual à 0121 + a conferência; vale para enviar e para a edição sensível que volta a pendente) e
--      api.anuncio_acao (igual à 0140 + o 422 com campos.conferencia_ia no "enviar", para a tela saber o motivo).
--   6. api.moderacao_detalhe igual à 0210 + `ia` (A62): campos sugeridos e se o valor atual difere do sugerido.
--   7. Retenção (igual à 0230 +): uso_ia e sugestao_ia 30 dias; conferência some com o conteúdo do anúncio; contador da cota 'ia'.
--   8. Exclusão (interno.exclusao_avancar igual à 0150 +): apaga e confere na varredura as três tabelas novas.
--   9. Canal 'ia': a credencial fica no BFF (sem a chave, a rota responde "indisponível"); o código AGUARDANDO_CREDENCIAL sai para o
--      admin poder ligar o canal. Ligado e com o circuito fechado (ou já vencido), a IA é usada; 5 falhas técnicas seguidas abrem 15 min.

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 9)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT REFERENCES ON TABLE balcao.conta, balcao.foto, balcao.anuncio TO balcao_app;   -- temporário (revogado no fim), igual à 0150

-- ---------------------------------------------------------------------------
-- 2. Consentimento 'ia' e config
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'balcao.consentimento'::regclass AND conname = 'consentimento_tipo_check'
                   AND pg_catalog.pg_get_constraintdef(oid) LIKE '%''ia''%') THEN
    ALTER TABLE balcao.consentimento DROP CONSTRAINT IF EXISTS consentimento_tipo_check;
    ALTER TABLE balcao.consentimento ADD CONSTRAINT consentimento_tipo_check CHECK (tipo IN ('termos','privacidade','contato','ia'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION interno.config_valida(p_chave text, p_valor jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT CASE
    WHEN p_valor IS NULL OR pg_catalog.jsonb_typeof(p_valor) IS DISTINCT FROM 'number' OR (p_valor #>> '{}') !~ '^[0-9]{1,9}$' THEN false
    ELSE CASE p_chave
      WHEN 'login_janela_s'        THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'login_limite_par'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'login_limite_conta'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'login_limite_ip'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100000
      WHEN 'login_teto_min_par'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'login_teto_min_ip'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'reaut_janela_s'        THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'reaut_limite'          THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'reaut_teto_min'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'indef_janela_s'        THEN (p_valor #>> '{}')::bigint BETWEEN 10 AND 600
      WHEN 'indef_retry_max_s'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 600
      WHEN 'cadastro_janela_s'     THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'cadastro_limite_ip'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'cadastro_validade_dias' THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 90
      WHEN 'cadastro_trava_s'      THEN (p_valor #>> '{}')::bigint BETWEEN 30 AND 3600
      WHEN 'sessao_ociosa_dias'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 90
      WHEN 'sessao_total_dias'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 365
      WHEN 'sessao_uso_min'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1440
      WHEN 'sessao_restrita_min'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 120
      WHEN 'reaut_validade_min'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 120
      WHEN 'email_dest_limite'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      WHEN 'email_dest_janela_s'   THEN (p_valor #>> '{}')::bigint BETWEEN 3600 AND 604800
      WHEN 'email_rec_ip_limite'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'email_rec_ip_janela_s' THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'email_teto_dia'        THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 1000000
      WHEN 'email_teto_janela_s'   THEN (p_valor #>> '{}')::bigint BETWEEN 3600 AND 604800
      WHEN 'email_cadastro_pct'    THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 100
      WHEN 'email_canal_degradado' THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 1
      WHEN 'confirmar_janela_s'    THEN (p_valor #>> '{}')::bigint BETWEEN 60 AND 86400
      WHEN 'confirmar_limite_ip'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'troca_email_horas'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 168
      WHEN 'canal_email_aberto_s'  THEN (p_valor #>> '{}')::bigint BETWEEN 30 AND 86400
      WHEN 'anuncio_criacoes_max'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'anuncio_criacoes_janela_h' THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 168
      WHEN 'anuncio_limite_ativos'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 10000
      WHEN 'anuncio_desfazer_dias'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 90
      WHEN 'anuncio_moderador_unico_h' THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 168
      WHEN 'anuncio_itens_max'         THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 200
      WHEN 'anuncio_fotos_max'         THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 20
      WHEN 'anuncio_fotos_min'         THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 8
      WHEN 'anuncio_pagina_padrao'     THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 50
      WHEN 'anuncio_pagina_max'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 50
      WHEN 'anuncio_pagina_dono_max'   THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      WHEN 'foto_limite_dia'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100000
      WHEN 'foto_reserva_s'            THEN (p_valor #>> '{}')::bigint BETWEEN 10 AND 3600
      WHEN 'foto_proc_conta'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 20
      WHEN 'foto_proc_total'           THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      -- 0130: moderação
      WHEN 'denuncia_limite_dia'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'denuncia_limiar'           THEN (p_valor #>> '{}')::bigint BETWEEN 2 AND 100
      WHEN 'contestacao_prazo_dias'    THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 365
      WHEN 'suspensao_max_dias'        THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 3650
      WHEN 'moderacao_pagina_max'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      -- 0140: negociação
      WHEN 'revelacao_limite_dia'      THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      -- 0190: dados de contato pedidos pela moderação
      WHEN 'dados_contato_limite_dia'  THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 100
      -- 0240: IA por foto (A58)
      WHEN 'ia_limite_dia_conta'       THEN (p_valor #>> '{}')::bigint BETWEEN 1 AND 1000
      WHEN 'ia_teto_dia'               THEN (p_valor #>> '{}')::bigint BETWEEN 0 AND 100000
      ELSE false
    END
  END
$f$;

INSERT INTO balcao.config (chave, valor) VALUES ('ia_limite_dia_conta', '10'), ('ia_teto_dia', '200') ON CONFLICT (chave) DO NOTHING;

-- Sem credencial no banco: quem sabe se a chave existe é o BFF. O admin liga o canal; sem chave a rota responde "indisponível".
UPDATE balcao.canal SET erro_codigo = NULL WHERE nome = 'ia' AND erro_codigo = 'AGUARDANDO_CREDENCIAL' AND NOT ligado;

CREATE OR REPLACE FUNCTION api.consentimento_registrar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; k text; v_tipo text; v_versao text; v_acao text; v_id uuid; v_vig text;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k NOT IN ('tipo','versao','acao') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_tipo := p_dados ->> 'tipo'; v_versao := p_dados ->> 'versao'; v_acao := p_dados ->> 'acao';
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo NOT IN ('termos','privacidade','contato','ia')
     OR pg_catalog.jsonb_typeof(p_dados -> 'versao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_versao) NOT BETWEEN 1 AND 40
     OR pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string' OR v_acao NOT IN ('aceitou','revogou') THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v := interno.sessao_resolver(p_sessao_hash, true, ARRAY['normal']);
  IF v IS NULL THEN RETURN interno.erro(401, 'NAO_AUTENTICADO'); END IF;
  IF v ->> 'estado' = 'banida' AND v_acao = 'aceitou' THEN RETURN interno.erro(403, 'CONTA_BANIDA'); END IF;
  v_id := (v ->> 'conta_id')::uuid;
  IF v_tipo IN ('termos','privacidade') THEN
    IF v_acao = 'aceitou' THEN
      SELECT versao INTO v_vig FROM balcao.texto_legal WHERE tipo = v_tipo AND vigente_desde <= pg_catalog.clock_timestamp()
       ORDER BY vigente_desde DESC, id DESC LIMIT 1;
      IF v_vig IS DISTINCT FROM v_versao THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM balcao.texto_legal WHERE tipo = v_tipo AND versao = v_versao) THEN
      RETURN interno.erro(400, 'VALIDACAO');
    END IF;
  END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_id FOR UPDATE;
  PERFORM interno.consent_gravar(v_id, v_tipo, v_versao, v_acao);
  IF v_tipo = 'contato' THEN PERFORM interno.contato_habilitar(v_id, v_acao = 'aceitou'); END IF;
  RETURN interno.resp(201, pg_catalog.jsonb_build_object('itens', interno.consent_lista(v_id)));
END $f$;

-- ---------------------------------------------------------------------------
-- 3. Tabelas
-- ---------------------------------------------------------------------------
-- Um uso da IA (reserva). Conta no limite só 'ok' e reserva recente (2 min); 'falhou' não conta (A58: nada cobrado na falha).
CREATE TABLE IF NOT EXISTS balcao.uso_ia (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  dia date NOT NULL,                                                   -- dia de Brasília
  tipo text NOT NULL CHECK (tipo IN ('anuncio','busca')),
  estado text NOT NULL DEFAULT 'reservado' CHECK (estado IN ('reservado','ok','falhou')),
  foto_id uuid,                                                        -- só para ligar a sugestão à foto; nunca a imagem
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  concluido_em timestamptz,
  CONSTRAINT uso_ia_concluido CHECK ((estado = 'reservado') = (concluido_em IS NULL))
);
CREATE INDEX IF NOT EXISTS uso_ia_dia_conta ON balcao.uso_ia (dia, conta_id);
CREATE INDEX IF NOT EXISTS uso_ia_criado ON balcao.uso_ia (criado_em);
CREATE INDEX IF NOT EXISTS uso_ia_conta ON balcao.uso_ia (conta_id);

-- Sugestão já filtrada pelo BFF (lista branca de packages/shared/src/dominio/ia.ts). Some com a foto, com a conta e em 30 dias.
CREATE TABLE IF NOT EXISTS balcao.sugestao_ia (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  conta_id uuid NOT NULL REFERENCES balcao.conta (id),
  foto_id uuid NOT NULL REFERENCES balcao.foto (id) ON DELETE CASCADE,
  sugestao jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(sugestao) = 'object' AND pg_catalog.octet_length(sugestao::text) <= 16000),
  criado_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS sugestao_ia_foto ON balcao.sugestao_ia (foto_id, criado_em DESC);
CREATE INDEX IF NOT EXISTS sugestao_ia_conta ON balcao.sugestao_ia (conta_id);
CREATE INDEX IF NOT EXISTS sugestao_ia_criado ON balcao.sugestao_ia (criado_em);

-- "Conferi todos os campos" (A55): os campos que vieram da IA e o valor sugerido. Se o vendedor alterou, a moderação calcula (A62).
CREATE TABLE IF NOT EXISTS balcao.conferencia_ia (
  anuncio_id uuid PRIMARY KEY REFERENCES balcao.anuncio (id) ON DELETE CASCADE,
  campos jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(campos) = 'array' AND pg_catalog.jsonb_array_length(campos) <= 8),
  conferido_em timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['uso_ia','sugestao_ia','conferencia_ia'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.uso_ia TO balcao_app;
GRANT SELECT, INSERT, DELETE ON balcao.sugestao_ia TO balcao_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON balcao.conferencia_ia TO balcao_app;

-- ---------------------------------------------------------------------------
-- 4. Apoio
-- ---------------------------------------------------------------------------
-- Contador do admin (cota 'ia' da 0160): usos do dia (ok + reservas recentes) contra o teto global. Medida do próprio banco.
CREATE OR REPLACE FUNCTION interno.ia_cota_atualizar()
RETURNS void LANGUAGE sql SET search_path = '' AS
$f$
  UPDATE balcao.cota SET usado = (SELECT pg_catalog.count(*) FROM balcao.uso_ia u WHERE u.dia = interno.dia_br()
                                    AND (u.estado = 'ok' OR (u.estado = 'reservado' AND u.criado_em > pg_catalog.clock_timestamp() - interval '2 minutes'))),
         reservado = 0, teto = interno.cfg('ia_teto_dia'), medido_em = pg_catalog.clock_timestamp(), fonte = 'uso_ia'
   WHERE recurso = 'ia'
$f$;

-- Usos que contam hoje para uma conta (NULL = todas).
CREATE OR REPLACE FUNCTION interno.ia_usos_hoje(p_conta uuid)
RETURNS integer LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.count(*)::integer FROM balcao.uso_ia u
   WHERE u.dia = interno.dia_br() AND (p_conta IS NULL OR u.conta_id = p_conta)
     AND (u.estado = 'ok' OR (u.estado = 'reservado' AND u.criado_em > pg_catalog.clock_timestamp() - interval '2 minutes'))
$f$;

-- Valor sugerido de um campo da lista branca (texto, para comparar e mostrar).
CREATE OR REPLACE FUNCTION interno.ia_sugestao_valor(p_s jsonb, p_campo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.left(NULLIF(pg_catalog.btrim(CASE WHEN p_campo IN ('tipo','titulo','conservacao') THEN p_s ->> p_campo
                                                     WHEN p_campo IN ('pais','periodo','denominacao','ano','material') THEN p_s -> 'campos' ->> p_campo END), ''), 200)
$f$;

-- Valor atual do mesmo campo no anúncio (tipo, título) ou no primeiro item.
CREATE OR REPLACE FUNCTION interno.ia_valor_atual(p_anuncio uuid, p_campo text)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT CASE p_campo
    WHEN 'tipo' THEN (SELECT a.tipo FROM balcao.anuncio a WHERE a.id = p_anuncio)
    WHEN 'titulo' THEN (SELECT NULLIF(pg_catalog.btrim(a.titulo), '') FROM balcao.anuncio a WHERE a.id = p_anuncio)
    ELSE (SELECT CASE p_campo WHEN 'pais' THEN i.pais WHEN 'periodo' THEN i.periodo WHEN 'denominacao' THEN i.denominacao WHEN 'ano' THEN i.ano::text
                              WHEN 'material' THEN i.material WHEN 'conservacao' THEN NULLIF(i.conservacao, 'NAO_INFORMADA') END
            FROM balcao.item i WHERE i.anuncio_id = p_anuncio ORDER BY i.ordem LIMIT 1) END
$f$;

-- A55: existe sugestão numa foto vinculada ao anúncio que é mais nova que a última conferência?
CREATE OR REPLACE FUNCTION interno.ia_conferencia_pendente(p_anuncio uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT EXISTS (SELECT 1 FROM balcao.sugestao_ia s JOIN balcao.foto f ON f.id = s.foto_id
                  WHERE f.anuncio_id = p_anuncio AND f.estado = 'vinculada'
                    AND NOT EXISTS (SELECT 1 FROM balcao.conferencia_ia c WHERE c.anuncio_id = p_anuncio AND c.conferido_em >= s.criado_em))
$f$;

-- A62: null = anúncio sem IA; senão os campos sugeridos e se o valor atual difere do sugerido.
CREATE OR REPLACE FUNCTION interno.ia_conferida_json(p_anuncio uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.jsonb_build_object(
    'campos', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('campo', x.e ->> 'campo', 'sugerido', x.e ->> 'sugerido',
                   'alterado', interno.ia_valor_atual(p_anuncio, x.e ->> 'campo') IS DISTINCT FROM (x.e ->> 'sugerido')) ORDER BY x.o)
                 FROM pg_catalog.jsonb_array_elements(c.campos) WITH ORDINALITY x(e, o)), '[]'::jsonb),
    'conferido_em', interno.iso(c.conferido_em))
    FROM balcao.conferencia_ia c WHERE c.anuncio_id = p_anuncio
$f$;

-- ---------------------------------------------------------------------------
-- 5. RPCs da IA (o BFF chama; quem decide conta, foto, consentimento, canal e limites é o banco)
-- ---------------------------------------------------------------------------
-- POST /ia/anuncio e /ia/busca, antes de chamar a IA. Anúncio exige conta ativa ('publicar'); busca só sessão ('ler').
-- 409 CONSENTIMENTO_NECESSARIO: o mais recente de 'ia' não é "aceitou" desta versão (A52/A59). 404: foto alheia ou não processada.
-- 200 {disponivel:false}: canal desligado ou com o circuito aberto. 429: limite da conta ou teto global do dia (até a meia-noite de Brasília).
CREATE OR REPLACE FUNCTION api.ia_reservar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_tipo text := p_dados ->> 'tipo'; v_ver text := p_dados ->> 'consentimento_versao'; v_foto uuid; f balcao.foto%ROWTYPE;
  u jsonb; k balcao.canal%ROWTYPE; v_agora timestamptz := pg_catalog.clock_timestamp(); v_fim timestamptz; v_lim integer; v_teto integer;
  v_meus integer; v_todos integer; v_id uuid;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, CASE WHEN v_tipo = 'busca' THEN 'ler' ELSE 'publicar' END);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_foto := interno.uuid_ou_nulo(p_dados ->> 'foto_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','foto_id','consentimento_versao']) OR v_foto IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo NOT IN ('anuncio','busca')
     OR pg_catalog.jsonb_typeof(p_dados -> 'consentimento_versao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(v_ver) NOT BETWEEN 1 AND 40 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  u := interno.consent_ultimo(v_conta, 'ia');
  IF u IS NULL OR u ->> 'acao' <> 'aceitou' OR u ->> 'versao' <> v_ver THEN RETURN interno.erro(409, 'CONSENTIMENTO_NECESSARIO'); END IF;
  SELECT * INTO f FROM balcao.foto WHERE id = v_foto;
  IF NOT FOUND OR f.dono_id <> v_conta OR f.estado NOT IN ('privada','vinculada') THEN
    IF FOUND AND f.dono_id <> v_conta THEN PERFORM interno.registrar_negado(v_conta, 'ia_reservar', v_foto, p_ctx); END IF;
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  SELECT * INTO k FROM balcao.canal WHERE nome = 'ia';
  IF NOT FOUND OR NOT k.ligado OR NOT (k.estado = 'ok' OR (k.estado = 'degradado' AND COALESCE(k.aberto_ate, v_agora) <= v_agora)) THEN
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('disponivel', false, 'motivo', 'canal'));
  END IF;
  -- trava da conta (duas abas da mesma pessoa) e trava global (a linha 'ia' da cota), sempre nesta ordem
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  PERFORM 1 FROM balcao.cota WHERE recurso = 'ia' FOR UPDATE;
  v_lim := interno.cfg('ia_limite_dia_conta'); v_teto := interno.cfg('ia_teto_dia');
  v_fim := (pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo';
  v_meus := interno.ia_usos_hoje(v_conta); v_todos := interno.ia_usos_hoje(NULL);
  IF v_meus >= v_lim THEN RETURN pg_catalog.jsonb_set(interno.erro_429(v_fim), '{corpo,limite}', '"conta"'::jsonb); END IF;
  IF v_todos >= v_teto THEN RETURN pg_catalog.jsonb_set(interno.erro_429(v_fim), '{corpo,limite}', '"global"'::jsonb); END IF;
  INSERT INTO balcao.uso_ia (conta_id, dia, tipo, foto_id, criado_em) VALUES (v_conta, interno.dia_br(), v_tipo, v_foto, v_agora) RETURNING id INTO v_id;
  PERFORM interno.ia_cota_atualizar();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('disponivel', true, 'reserva_id', v_id, 'usos_restantes', GREATEST(v_lim - v_meus - 1, 0)));
END $f$;

-- Depois da IA: ok (anúncio grava a sugestão filtrada) ou falhou (não conta no limite). Falha técnica (timeout, 429, 5xx) conta
-- para o circuito do canal: 5 seguidas abrem 15 min. Resposta inválida da IA não é falha técnica.
CREATE OR REPLACE FUNCTION api.ia_concluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; u balcao.uso_ia%ROWTYPE; v_res text := p_dados ->> 'resultado'; v_sug jsonb := p_dados -> 'sugestao';
  v_tec boolean := false; v_agora timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'reserva_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['reserva_id','resultado','sugestao','falha_tecnica']) OR v_id IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'resultado') IS DISTINCT FROM 'string' OR v_res NOT IN ('ok','falhou')
     OR (p_dados ? 'falha_tecnica' AND (pg_catalog.jsonb_typeof(p_dados -> 'falha_tecnica') IS DISTINCT FROM 'boolean' OR v_res <> 'falhou'))
     OR (v_sug IS NOT NULL AND (v_res <> 'ok' OR pg_catalog.jsonb_typeof(v_sug) IS DISTINCT FROM 'object' OR pg_catalog.octet_length(v_sug::text) > 16000
         OR NOT interno.chaves_ok(v_sug, ARRAY['tipo','titulo','campos','conservacao','pecas']))) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  v_tec := (p_dados -> 'falha_tecnica') = 'true'::jsonb;
  SELECT * INTO u FROM balcao.uso_ia WHERE id = v_id AND conta_id = v_conta FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF u.estado <> 'reservado' THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  IF v_res = 'ok' AND u.tipo = 'anuncio' AND v_sug IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  UPDATE balcao.uso_ia SET estado = v_res, concluido_em = v_agora WHERE id = u.id;
  IF v_res = 'ok' AND u.tipo = 'anuncio' AND EXISTS (SELECT 1 FROM balcao.foto x WHERE x.id = u.foto_id AND x.dono_id = v_conta) THEN
    INSERT INTO balcao.sugestao_ia (conta_id, foto_id, sugestao, criado_em) VALUES (v_conta, u.foto_id, v_sug, v_agora);
  END IF;
  IF v_res = 'ok' THEN
    UPDATE balcao.canal SET estado = 'ok', falhas = 0, aberto_ate = NULL, erro_codigo = NULL, ultima_checagem = v_agora
     WHERE nome = 'ia' AND ligado AND (estado <> 'ok' OR falhas > 0);
  ELSIF v_tec THEN
    UPDATE balcao.canal SET falhas = falhas + 1, ultima_checagem = v_agora,
           estado = CASE WHEN falhas + 1 >= 5 THEN 'degradado' ELSE estado END,
           aberto_ate = CASE WHEN falhas + 1 >= 5 THEN v_agora + interval '15 minutes' ELSE aberto_ate END,
           erro_codigo = CASE WHEN falhas + 1 >= 5 THEN 'IA_FALHAS' ELSE erro_codigo END
     WHERE nome = 'ia' AND ligado;
  END IF;
  PERFORM interno.ia_cota_atualizar();
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('estado', v_res,
    'usos_restantes', GREATEST(interno.cfg('ia_limite_dia_conta') - interno.ia_usos_hoje(v_conta), 0)));
END $f$;

-- PUT /meus-anuncios/:id/conferencia-ia: o dono marca "Conferi todos os campos". `campos` = os campos que a tela preencheu com a IA.
-- Sugestão usada: a mais nova das fotos do anúncio; sem nenhuma, a mais nova das fotos soltas (ainda não ligadas) da conta.
-- Grava o valor sugerido de cada campo; se o vendedor alterou, a moderação calcula comparando com o anúncio atual. origem = 'ia'.
CREATE OR REPLACE FUNCTION api.ia_conferir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; a balcao.anuncio%ROWTYPE; s jsonb; v_c text; v_val text; v_lista jsonb := '[]'::jsonb; v_campos jsonb := p_dados -> 'campos';
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['id','campos','conferido','versao']) OR v_id IS NULL OR (p_dados -> 'conferido') IS DISTINCT FROM 'true'::jsonb
     OR NOT COALESCE(interno.num_ok(p_dados -> 'versao', 1, 2000000000, true), false)
     OR pg_catalog.jsonb_typeof(v_campos) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_campos) > 8
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_campos) x WHERE pg_catalog.jsonb_typeof(x) IS DISTINCT FROM 'string'
                  OR (x #>> '{}') <> ALL (ARRAY['tipo','titulo','pais','periodo','denominacao','ano','material','conservacao'])) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF interno.anuncio_do_dono(v_conta, v_id, 'ia_conferir', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  IF a.versao <> (p_dados ->> 'versao')::integer THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
  IF a.estado NOT IN ('rascunho','recusado','ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  SELECT x.sugestao INTO s FROM balcao.sugestao_ia x JOIN balcao.foto f ON f.id = x.foto_id
   WHERE x.conta_id = v_conta AND ((f.anuncio_id = a.id AND f.estado = 'vinculada') OR (f.anuncio_id IS NULL AND f.estado = 'privada'))
   ORDER BY (f.anuncio_id IS NOT NULL) DESC, x.criado_em DESC, x.id LIMIT 1;
  IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  FOREACH v_c IN ARRAY ARRAY['tipo','titulo','pais','periodo','denominacao','ano','material','conservacao'] LOOP
    IF v_campos ? v_c THEN
      v_val := interno.ia_sugestao_valor(s, v_c);
      IF v_val IS NOT NULL THEN v_lista := v_lista || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('campo', v_c, 'sugerido', v_val)); END IF;
    END IF;
  END LOOP;
  INSERT INTO balcao.conferencia_ia (anuncio_id, campos, conferido_em) VALUES (a.id, v_lista, pg_catalog.clock_timestamp())
  ON CONFLICT (anuncio_id) DO UPDATE SET campos = EXCLUDED.campos, conferido_em = EXCLUDED.conferido_em;
  IF a.origem <> 'ia' THEN UPDATE balcao.anuncio SET origem = 'ia' WHERE id = a.id; END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('aceito', true));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. A55: bloqueio do envio sem conferência
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.anuncio_valido(p_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = '' AS
$f$
DECLARE a balcao.anuncio%ROWTYPE; v_fotos integer;
BEGIN
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF a.titulo IS NULL OR pg_catalog.char_length(pg_catalog.btrim(a.titulo)) < 3 THEN RETURN false; END IF;
  IF a.descricao IS NULL OR pg_catalog.char_length(pg_catalog.btrim(a.descricao)) < 10 THEN RETURN false; END IF;
  IF a.declaracoes_em IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.item WHERE anuncio_id = p_id) THEN RETURN false; END IF;
  IF a.tipo IN ('moeda','cedula','selo') AND EXISTS (SELECT 1 FROM balcao.item WHERE anuncio_id = p_id AND (pais IS NULL OR denominacao IS NULL)) THEN RETURN false; END IF;
  SELECT pg_catalog.count(*) INTO v_fotos FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada';
  IF v_fotos < interno.cfg('anuncio_fotos_min') THEN RETURN false; END IF;
  IF a.tipo IN ('moeda','cedula','selo') AND NOT (
       EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'anverso')
       AND EXISTS (SELECT 1 FROM balcao.foto WHERE anuncio_id = p_id AND estado = 'vinculada' AND papel = 'reverso')) THEN RETURN false; END IF;
  -- 0240 (A55): sugestão da IA numa foto do anúncio sem a conferência do vendedor depois dela
  IF interno.ia_conferencia_pendente(p_id) THEN RETURN false; END IF;
  RETURN true;
END $f$;

CREATE OR REPLACE FUNCTION api.anuncio_acao(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_id uuid; k text; v_acao text; v_ver integer; v_motivo text; a balcao.anuncio%ROWTYPE; v_para text; v_op jsonb := '{}'::jsonb; r jsonb; v_perm text;
  v_comp uuid; v_valor bigint;
BEGIN
  v_acao := p_dados ->> 'acao';
  v_perm := CASE WHEN v_acao IN ('remover','descartar') THEN 'ler' ELSE 'publicar' END;
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, v_perm);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['id','acao','versao','motivo','comprador_id','valor']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR pg_catalog.jsonb_typeof(p_dados -> 'acao') IS DISTINCT FROM 'string'
     OR v_acao <> ALL (ARRAY['enviar','retirar','pausar','reativar','vender','desfazer','remover','descartar','confirmar_disponivel','corrigir'])
     OR NOT interno.num_ok(p_dados -> 'versao', 1, 2000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ver := (p_dados ->> 'versao')::integer;
  IF p_dados ? 'motivo' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'motivo') NOT BETWEEN 1 AND 200 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_motivo := p_dados ->> 'motivo';
    v_op := pg_catalog.jsonb_build_object('motivo', v_motivo);
  END IF;
  IF (p_dados ? 'comprador_id' AND (interno.uuid_ou_nulo(p_dados ->> 'comprador_id') IS NULL)) OR (p_dados ? 'valor' AND NOT interno.num_ok(p_dados -> 'valor', 100, 1000000000, true))
     OR ((p_dados ? 'comprador_id' OR p_dados ? 'valor') AND v_acao <> 'vender') OR (v_acao = 'pausar' AND v_motivo IS NULL) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF interno.anuncio_do_dono(v_conta, v_id, 'anuncio_acao', p_ctx) IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
  -- 0240 (A55): enviar com sugestão da IA ainda não conferida = 422 com o campo conferencia_ia (o mesmo bloqueio está em anuncio_valido)
  IF v_acao = 'enviar' AND interno.ia_conferencia_pendente(v_id) THEN
    RETURN interno.erro(422, 'VALIDACAO_INCOMPLETA', pg_catalog.jsonb_build_object('campos', pg_catalog.jsonb_build_object('conferencia_ia', 'Confira os campos sugeridos pela IA e marque "Conferi todos os campos".')));
  END IF;
  IF p_dados ? 'comprador_id' THEN v_comp := (p_dados ->> 'comprador_id')::uuid; END IF;
  IF p_dados ? 'valor' THEN v_valor := (p_dados ->> 'valor')::bigint; END IF;
  IF v_valor IS NOT NULL AND v_comp IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;   -- valor declarado é da negociação
  IF v_comp IS NOT NULL THEN
    IF v_comp = v_conta THEN RETURN interno.erro(403, 'CASO_PROPRIO'); END IF;
    PERFORM 1 FROM balcao.conta WHERE id = ANY (ARRAY[v_conta, v_comp]) ORDER BY id FOR UPDATE;   -- mesma ordem de negociacao_confirmar
    IF interno.bloqueado_entre(v_conta, v_comp) THEN RETURN interno.erro(403, 'BLOQUEADO'); END IF;
    IF NOT EXISTS (SELECT 1 FROM balcao.interesse i JOIN balcao.conta c ON c.id = i.conta_id WHERE i.anuncio_id = v_id AND i.conta_id = v_comp AND c.estado = 'ativa') THEN
      RETURN interno.erro(400, 'VALIDACAO');   -- o comprador precisa estar entre os interessados
    END IF;
    IF EXISTS (SELECT 1 FROM balcao.negociacao WHERE anuncio_id = v_id AND estado = 'confirmada') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  END IF;

  IF v_acao = 'confirmar_disponivel' THEN
    PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
    SELECT * INTO a FROM balcao.anuncio WHERE id = v_id FOR UPDATE;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    IF a.versao <> v_ver THEN RETURN interno.erro(409, 'VERSAO_ALTERADA'); END IF;
    IF a.estado NOT IN ('ativo','pausado') THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
    IF a.estado = 'pausado' AND NOT EXISTS (SELECT 1 FROM balcao.pausa WHERE anuncio_id = a.id AND encerrada_em IS NULL AND origem <> 'inatividade') THEN
      RETURN interno.transicionar(a.id, 'ativo', 'dono', v_conta, a.versao, '{}'::jsonb, p_ctx ->> 'req_id');   -- encerra a pausa de inatividade e reativa (ou recusa, sem efeito)
    END IF;
    UPDATE balcao.anuncio SET disponivel_confirmado_em = pg_catalog.clock_timestamp() WHERE id = a.id;
    UPDATE balcao.pausa SET encerrada_em = pg_catalog.clock_timestamp(), encerrada_por = v_conta WHERE anuncio_id = a.id AND encerrada_em IS NULL AND origem = 'inatividade';
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'estado', a.estado, 'versao', a.versao));
  END IF;

  v_para := CASE v_acao WHEN 'enviar' THEN 'pendente' WHEN 'retirar' THEN 'rascunho' WHEN 'pausar' THEN 'pausado' WHEN 'reativar' THEN 'ativo'
                        WHEN 'vender' THEN 'vendido' WHEN 'desfazer' THEN 'ativo' WHEN 'remover' THEN 'removido' WHEN 'descartar' THEN 'removido' WHEN 'corrigir' THEN 'rascunho' END;
  IF v_acao = 'pausar' THEN v_op := v_op || pg_catalog.jsonb_build_object('origem_pausa', 'dono'); END IF;
  IF v_acao = 'desfazer' THEN v_op := v_op || pg_catalog.jsonb_build_object('destino_automatico', true); END IF;
  IF v_acao = 'descartar' AND (SELECT estado FROM balcao.anuncio WHERE id = v_id) <> 'rascunho' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  r := interno.transicionar(v_id, v_para, 'dono', v_conta, v_ver, v_op, p_ctx ->> 'req_id');
  IF (r ->> 'status')::integer = 200 THEN
    IF v_acao = 'vender' AND v_comp IS NOT NULL THEN
      UPDATE balcao.negociacao SET estado = 'cancelada' WHERE anuncio_id = v_id AND estado = 'aguardando';
      INSERT INTO balcao.negociacao (anuncio_id, vendedor_id, comprador_id, valor_declarado) VALUES (v_id, v_conta, v_comp, v_valor);
    ELSIF v_acao = 'desfazer' THEN
      UPDATE balcao.negociacao SET estado = 'cancelada' WHERE anuncio_id = v_id AND estado = 'aguardando';
    END IF;
  END IF;
  RETURN r;
END $f$;

-- ---------------------------------------------------------------------------
-- 7. Moderação (A62)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.moderacao_detalhe(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_conta uuid; v_e jsonb; v_pap jsonb; v_tipo text := p_dados ->> 'tipo'; v_id uuid; a balcao.anuncio%ROWTYPE; dn balcao.denuncia%ROWTYPE;
  ct balcao.contestacao%ROWTYPE; d balcao.decisao%ROWTYPE; v_dono balcao.conta%ROWTYPE; v_ver integer; v_resumo text; v_dias integer;
BEGIN
  SELECT * INTO v_conta, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'moderar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['tipo','id']) OR v_id IS NULL OR v_tipo IS NULL OR v_tipo <> ALL (ARRAY['anuncios','denuncias','contestacoes']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF v_tipo = 'anuncios' THEN
    SELECT * INTO a FROM balcao.anuncio WHERE id = v_id AND estado <> 'rascunho';
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO v_dono FROM balcao.conta WHERE id = a.dono_id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'anuncios', 'anuncio', interno.anuncio_dono_json(a.id) - 'procedencia', 'origem', a.origem,
      'dono', pg_catalog.jsonb_build_object('id', v_dono.id, 'nome', COALESCE(v_dono.nome, ''), 'uf', v_dono.uf, 'conta_nova', v_dono.confianca = 'nova'),
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(h.em), 'tipo', 'transicao', 'resumo', COALESCE(h.de, 'novo') || ' > ' || h.para) ORDER BY h.em DESC)
                              FROM (SELECT * FROM balcao.anuncio_evento e WHERE e.anuncio_id = a.id ORDER BY e.em DESC LIMIT 100) h), '[]'::jsonb),
      'historico_preco', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(p.em), 'preco_centavos', p.novo) ORDER BY p.em DESC)
                                    FROM (SELECT * FROM balcao.preco_historico x WHERE x.anuncio_id = a.id ORDER BY x.em DESC LIMIT 100) p), '[]'::jsonb),
      'fotos_em_outras_contas', interno.a20_outras_contas(a.id), 'ia', interno.ia_conferida_json(a.id)));
  ELSIF v_tipo = 'denuncias' THEN
    SELECT * INTO dn FROM balcao.denuncia WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    v_ver := COALESCE(CASE dn.alvo_tipo WHEN 'anuncio' THEN (SELECT x.versao FROM balcao.anuncio x WHERE x.id = dn.alvo_id)
                                          ELSE (SELECT x.versao FROM balcao.conta x WHERE x.id = dn.alvo_id) END, 1);
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'denuncias', 'texto', dn.texto,
      'item', pg_catalog.jsonb_build_object('id', dn.id, 'alvo_tipo', dn.alvo_tipo, 'alvo_id', dn.alvo_id, 'motivo', dn.motivo, 'criada_em', interno.iso(dn.em)),
      'versao', v_ver,
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(x.em), 'tipo', 'denuncia', 'resumo', x.motivo) ORDER BY x.em)
                              FROM balcao.denuncia x WHERE x.alvo_tipo = dn.alvo_tipo AND x.alvo_id = dn.alvo_id), '[]'::jsonb)));
  ELSE
    SELECT * INTO ct FROM balcao.contestacao WHERE id = v_id;
    IF NOT FOUND THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;
    SELECT * INTO d FROM balcao.decisao WHERE id = ct.decisao_id;
    v_dias := interno.cfg('contestacao_prazo_dias');
    v_ver := COALESCE(CASE d.alvo_tipo WHEN 'anuncio' THEN (SELECT x.versao FROM balcao.anuncio x WHERE x.id = d.alvo_id)
                                        ELSE (SELECT x.versao FROM balcao.conta x WHERE x.id = d.alvo_id) END, 1);
    v_resumo := CASE d.alvo_tipo WHEN 'conta' THEN 'Conta de ' || COALESCE((SELECT x.nome FROM balcao.conta x WHERE x.id = d.alvo_id), 'pessoa')
                                 ELSE COALESCE((SELECT x.titulo FROM balcao.anuncio x WHERE x.id = d.alvo_id), 'Anúncio removido') END;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('tipo', 'contestacoes',
      'item', pg_catalog.jsonb_build_object('id', ct.id, 'decisao_id', ct.decisao_id, 'texto', COALESCE(ct.texto, ''), 'estado', ct.estado, 'criada_em', interno.iso(ct.criada_em),
                                            'resultado_em', CASE WHEN ct.decidida_em IS NULL THEN NULL ELSE interno.iso(ct.decidida_em) END),
      'decisao', pg_catalog.jsonb_build_object('id', d.id, 'alvo_tipo', d.alvo_tipo, 'alvo_resumo', pg_catalog.left(v_resumo, 200),
                                               'tipo', CASE d.acao WHEN 'recusar' THEN 'recusa' WHEN 'remover' THEN 'remocao' ELSE 'suspensao' END,
                                               'motivo', COALESCE(d.motivo, ''), 'em', interno.iso(d.em), 'contestavel_ate', interno.iso(d.em + v_dias * interval '1 day'), 'contestada', true),
      'decisor_anterior_e_voce', d.moderador_id = v_conta, 'versao', v_ver,
      'historico', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('em', interno.iso(h.em), 'tipo', 'decisao', 'resumo', h.acao) ORDER BY h.em)
                              FROM balcao.decisao h WHERE h.alvo_tipo = d.alvo_tipo AND h.alvo_id = d.alvo_id), '[]'::jsonb)));
  END IF;
END $f$;

-- ---------------------------------------------------------------------------
-- 8. Retenção e exclusão
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION interno.retencao_executar()
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE v_agora timestamptz := pg_catalog.clock_timestamp(); r jsonb := '{}'::jsonb; n integer; a record; v_l jsonb; v_lin integer := 0; v_cont integer := 0; v_falha integer := 0;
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
  -- 0190: motivo do pedido de dado de contato, 12 meses (o mesmo prazo da linha da auditoria a que pertence)
  DELETE FROM balcao.pedido_dado_contato WHERE auditoria_id IN (SELECT auditoria_id FROM balcao.pedido_dado_contato WHERE em <= v_agora - interval '12 months' ORDER BY auditoria_id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('pedido_dado_contato', n);

  -- 0230: anúncio removido há 90 dias. Lote pequeno: cada um trava a conta do dono. Caso aberto fica de fora (não trava a fila).
  FOR a IN SELECT x.id FROM balcao.anuncio x
            WHERE x.estado = 'removido' AND x.removido_em <= v_agora - interval '90 days'
              -- ainda com conteúdo, ou casca vazia que perdeu o histórico (as decisões e denúncias dela já saíram em 12 meses)
              AND (x.conteudo_apagado_em IS NULL OR NOT interno.anuncio_tem_historico(x.id))
              AND NOT interno.anuncio_caso_aberto(x.id)
              -- decisão que ainda pode ser contestada segura a limpeza (prazo configurável até 365 dias: restaurar uma casca vazia falharia)
              AND NOT EXISTS (SELECT 1 FROM balcao.decisao d WHERE d.alvo_tipo = 'anuncio' AND d.alvo_id = x.id AND d.acao IN ('recusar','remover')
                                AND d.em + interno.cfg('contestacao_prazo_dias') * interval '1 day' >= v_agora
                                AND NOT EXISTS (SELECT 1 FROM balcao.contestacao c WHERE c.decisao_id = d.id))
            ORDER BY x.removido_em, x.id LIMIT 100 LOOP
    -- Cada anúncio no seu próprio ponto de retorno: um que falhe não desfaz as outras regras desta retenção.
    BEGIN
      v_l := interno.limpar_anuncio(a.id, CASE WHEN interno.anuncio_tem_historico(a.id) THEN 'conteudo' ELSE 'linha' END, false);
      IF (v_l -> 'corpo' ->> 'linha_apagada')::boolean IS TRUE THEN v_lin := v_lin + 1;
      ELSIF (v_l ->> 'status')::integer = 200 AND (v_l -> 'corpo' ->> 'adiado') IS NULL THEN v_cont := v_cont + 1;
      ELSE v_falha := v_falha + 1; END IF;
    EXCEPTION WHEN OTHERS THEN v_falha := v_falha + 1;
    END;
  END LOOP;
  r := r || pg_catalog.jsonb_build_object('anuncio_linha', v_lin, 'anuncio_conteudo', v_cont, 'anuncio_falha', v_falha);

  -- 0230: moderação, 12 meses depois de encerrada. Contestação e sanção antes da decisão (as duas apontam para ela por FK).
  DELETE FROM balcao.denuncia WHERE id IN (SELECT id FROM balcao.denuncia WHERE estado <> 'aberta' AND encerrada_em <= v_agora - interval '12 months'
      ORDER BY encerrada_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('denuncia', n);
  DELETE FROM balcao.contestacao WHERE id IN (SELECT id FROM balcao.contestacao WHERE estado <> 'aberta' AND COALESCE(decidida_em, prazo_ate) <= v_agora - interval '12 months'
      ORDER BY criada_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('contestacao', n);
  DELETE FROM balcao.sancao WHERE id IN (SELECT id FROM balcao.sancao WHERE encerrada_em IS NOT NULL AND encerrada_em <= v_agora - interval '12 months'
      ORDER BY encerrada_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('sancao', n);
  DELETE FROM balcao.decisao WHERE id IN (
    SELECT d.id FROM balcao.decisao d
     WHERE d.em <= v_agora - interval '12 months'
       AND NOT EXISTS (SELECT 1 FROM balcao.contestacao c WHERE c.decisao_id = d.id)
       AND NOT EXISTS (SELECT 1 FROM balcao.sancao s WHERE s.decisao_id = d.id)
       AND (EXISTS (SELECT 1 FROM balcao.decisao d2 WHERE d2.alvo_tipo = d.alvo_tipo AND d2.alvo_id = d.alvo_id AND (d2.em, d2.id) > (d.em, d.id))
         OR (d.alvo_tipo = 'anuncio' AND NOT EXISTS (SELECT 1 FROM balcao.anuncio x WHERE x.id = d.alvo_id AND x.conteudo_apagado_em IS NULL))
         OR (d.alvo_tipo = 'conta' AND NOT EXISTS (SELECT 1 FROM balcao.conta c WHERE c.id = d.alvo_id AND c.estado <> 'excluida')))
     ORDER BY d.em, d.id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('decisao', n);

  -- 0240: IA por foto. Uso e sugestão 30 dias (A58, plano 6.2); conferência some com o conteúdo do anúncio.
  DELETE FROM balcao.uso_ia WHERE id IN (SELECT id FROM balcao.uso_ia WHERE criado_em <= v_agora - interval '30 days' ORDER BY criado_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('uso_ia', n);
  DELETE FROM balcao.sugestao_ia WHERE id IN (SELECT id FROM balcao.sugestao_ia WHERE criado_em <= v_agora - interval '30 days' ORDER BY criado_em, id LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('sugestao_ia', n);
  DELETE FROM balcao.conferencia_ia WHERE anuncio_id IN (SELECT c.anuncio_id FROM balcao.conferencia_ia c JOIN balcao.anuncio x ON x.id = c.anuncio_id
                                                         WHERE x.conteudo_apagado_em IS NOT NULL LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; r := r || pg_catalog.jsonb_build_object('conferencia_ia', n);
  PERFORM interno.ia_cota_atualizar();   -- o contador do admin vira o dia mesmo sem uso

  -- Auditoria: a função (dono balcao_auditor) só apaga o que passou do reter_ate, e o gatilho confere de novo.
  r := r || pg_catalog.jsonb_build_object('auditoria', interno.auditoria_expurgar());
  RETURN r;
END $f$;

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
        DELETE FROM balcao.uso_ia WHERE conta_id = p_conta;
        DELETE FROM balcao.sugestao_ia WHERE conta_id = p_conta;
        DELETE FROM balcao.conferencia_ia WHERE anuncio_id IN (SELECT id FROM balcao.anuncio WHERE dono_id = p_conta);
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
             + (SELECT pg_catalog.count(*) FROM balcao.uso_ia WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.sugestao_ia WHERE conta_id = p_conta)
             + (SELECT pg_catalog.count(*) FROM balcao.conferencia_ia c JOIN balcao.anuncio x ON x.id = c.anuncio_id WHERE x.dono_id = p_conta)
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

REVOKE REFERENCES ON TABLE balcao.conta, balcao.foto, balcao.anuncio FROM balcao_app;
RESET ROLE;

-- ---------------------------------------------------------------------------
-- 9. EXECUTE por assinatura (igual à 0230) e retirada das permissões TEMPORÁRIAS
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
