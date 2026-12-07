-- 0470 (07/12/2026): pedido do Rafael: ver os dados cadastrais de quem se cadastrou, para decidir se remove ou não.
-- 1. api.admin_contas: lista SÓ DO ADMIN com o cadastro de cada conta (nome, cidade, UF, data, e-mail confirmado, papéis) e o que
--    ajuda a decidir (anúncios, vendas confirmadas, denúncias, sanção em vigor, WhatsApp e Facebook ligados, último acesso).
--    Nunca o e-mail nem o telefone: esses saem um por vez pela função 2. Conta excluída ou sendo apagada não aparece (já não tem dado); a que pediu exclusão e
--    ainda está nos 7 dias de desistência ('carencia') aparece como "Pediu exclusão", porque os dados ainda existem.
-- 2. api.admin_conta_dado: o admin vê o e-mail de cadastro ou o telefone de contato de UMA conta, com motivo e senha digitada de novo
--    (reautenticação), dentro do mesmo limite diário do pedido da moderação (dados_contato_limite_dia) e com registro na auditoria.
--    Base: interesse legítimo de moderação e prevenção de golpes (Política, item 4). Sem caso aberto: o admin é o responsável.
-- Remover a conta continua pela sanção que já existe (suspender com prazo ou banir), com motivo, aviso à pessoa e contestação.
-- A 0100 a 0460 NÃO são alteradas: só funções novas. Reaplicável. Nenhum dado pessoal novo é guardado.
-- Quem executa: o papel de migração, pelo executor, que abre a transação.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;

-- ---------------------------------------------------------------------------
-- 1. Lista de contas (admin)
-- ---------------------------------------------------------------------------
-- p_dados: busca (2 a 60 letras, no nome ou na cidade, sem acento), estado ('ativa','suspensa','banida'), limite (1 a 100, padrão 50).
-- Mais recentes primeiro. `totais` conta todas as contas por estado (sem a busca), para o resumo da tela.
CREATE OR REPLACE FUNCTION api.admin_contas(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_adm uuid; v_e jsonb; v_pap jsonb; v_busca text; v_estado text; v_lim integer; v_itens jsonb; v_totais jsonb;
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', false);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY['busca','estado','limite'])
     OR (p_dados ? 'busca' AND (pg_catalog.jsonb_typeof(p_dados -> 'busca') IS DISTINCT FROM 'string'
          OR pg_catalog.char_length(pg_catalog.btrim(p_dados ->> 'busca')) NOT BETWEEN 2 AND 60))
     OR (p_dados ? 'estado' AND (pg_catalog.jsonb_typeof(p_dados -> 'estado') IS DISTINCT FROM 'string'
          OR (p_dados ->> 'estado') <> ALL (ARRAY['ativa','suspensa','banida'])))
     OR (p_dados ? 'limite' AND (pg_catalog.jsonb_typeof(p_dados -> 'limite') IS DISTINCT FROM 'number'
          OR (p_dados ->> 'limite') !~ '^[0-9]{1,3}$' OR (p_dados ->> 'limite')::integer NOT BETWEEN 1 AND 100)) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  -- Os curingas do LIKE (% e _) viram texto comum: a busca é só por pedaço de nome ou cidade.
  v_busca := CASE WHEN p_dados ? 'busca'
    THEN '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(interno.sem_acento(pg_catalog.btrim(p_dados ->> 'busca')), '\', '\\'), '%', '\%'), '_', '\_') || '%' END;
  v_estado := p_dados ->> 'estado';
  v_lim := COALESCE((p_dados ->> 'limite')::integer, 50);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', x.id, 'nome', x.nome, 'uf', x.uf, 'cidade', x.cidade, 'estado', x.estado, 'versao', x.versao,
           'criada_em', interno.iso(x.criada_em), 'email_confirmado', x.email_confirmado_em IS NOT NULL,
           'papeis', COALESCE((SELECT pg_catalog.jsonb_agg(p.papel ORDER BY p.papel) FROM balcao.papel p WHERE p.conta_id = x.id), '[]'::jsonb),
           'anuncios_ativos', (SELECT pg_catalog.count(*) FROM balcao.anuncio a WHERE a.dono_id = x.id AND a.estado = 'ativo'),
           'anuncios_total', (SELECT pg_catalog.count(*) FROM balcao.anuncio a WHERE a.dono_id = x.id AND a.estado NOT IN ('rascunho','removido')),
           'vendas_confirmadas', (SELECT pg_catalog.count(*) FROM balcao.negociacao n WHERE n.vendedor_id = x.id AND n.estado = 'confirmada'),
           'denuncias_abertas', (SELECT pg_catalog.count(*) FROM balcao.denuncia d JOIN balcao.anuncio a ON a.id = d.alvo_id
                                  WHERE d.alvo_tipo = 'anuncio' AND a.dono_id = x.id AND d.estado = 'aberta'),
           'denuncias_procedentes', (SELECT pg_catalog.count(*) FROM balcao.denuncia d JOIN balcao.anuncio a ON a.id = d.alvo_id
                                      WHERE d.alvo_tipo = 'anuncio' AND a.dono_id = x.id AND d.estado = 'procedente'),
           'sancao', (SELECT pg_catalog.jsonb_build_object('id', s.id, 'tipo', CASE s.tipo WHEN 'ban' THEN 'banimento' ELSE 'suspensao' END,
                              'motivo', s.motivo, 'fim', interno.iso(s.fim))
                        FROM balcao.sancao s WHERE s.conta_id = x.id AND s.encerrada_em IS NULL),
           'whatsapp', EXISTS (SELECT 1 FROM balcao.wa_contato w WHERE w.conta_id = x.id),
           'facebook', x.facebook_consentido_em IS NOT NULL,
           -- e-mail e contato ficam em tabelas fechadas: só pelas funções de leitura de sempre (aqui só "tem ou não tem")
           'tem_email', interno.email_ler(x.id) IS NOT NULL,
           'tem_telefone', COALESCE(interno.contato_ler(x.id) ->> 'tipo' = 'telefone', false),
           'ultimo_acesso', interno.iso((SELECT pg_catalog.max(z.usada_em) FROM balcao.sessao z WHERE z.conta_id = x.id)))
           ORDER BY x.criada_em DESC, x.id), '[]'::jsonb)
    INTO v_itens
    FROM (SELECT c.* FROM balcao.conta c
           WHERE c.estado IN ('ativa','suspensa','banida','carencia')
             AND (v_estado IS NULL OR c.estado = v_estado)
             AND (v_busca IS NULL OR interno.sem_acento(c.nome) LIKE v_busca OR interno.sem_acento(COALESCE(c.cidade, '')) LIKE v_busca)
           ORDER BY c.criada_em DESC, c.id LIMIT v_lim) x;

  SELECT pg_catalog.jsonb_build_object(
           'ativa', pg_catalog.count(*) FILTER (WHERE estado = 'ativa'),
           'suspensa', pg_catalog.count(*) FILTER (WHERE estado = 'suspensa'),
           'banida', pg_catalog.count(*) FILTER (WHERE estado = 'banida'),
           'novas_7d', pg_catalog.count(*) FILTER (WHERE estado IN ('ativa','suspensa','banida','carencia') AND criada_em > pg_catalog.clock_timestamp() - interval '7 days'))
    INTO v_totais FROM balcao.conta;

  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'totais', v_totais));
END $f$;

-- ---------------------------------------------------------------------------
-- 2. E-mail de cadastro ou telefone de contato de uma conta (admin, reautenticado, com motivo e auditoria)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION api.admin_conta_dado(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_adm uuid; v_e jsonb; v_pap jsonb; v_conta uuid; v_dado text := p_dados ->> 'dado'; v_lido jsonb; v_feitos integer; v_lim integer;
  v_agora timestamptz := pg_catalog.clock_timestamp(); v_ini timestamptz; v_fim timestamptz; v_aud uuid;
BEGIN
  SELECT * INTO v_adm, v_e, v_pap FROM interno.porta(p_sessao_hash, p_ctx, p_dados, 'administrar', true);
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_conta := interno.uuid_ou_nulo(p_dados ->> 'conta_id');
  IF NOT interno.chaves_ok(p_dados, ARRAY['conta_id','motivo','dado']) OR v_conta IS NULL
     OR pg_catalog.jsonb_typeof(p_dados -> 'dado') IS DISTINCT FROM 'string' OR v_dado <> ALL (ARRAY['email','telefone'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'motivo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(pg_catalog.btrim(p_dados ->> 'motivo')) NOT BETWEEN 5 AND 500 THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM balcao.conta WHERE id = v_conta AND estado IN ('ativa','suspensa','banida','carencia')) THEN
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;

  -- Mesmo limite por pessoa e por dia (de Brasília) do pedido da moderação, contado na mesma tabela.
  v_ini := pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  v_fim := (pg_catalog.date_trunc('day', v_agora AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo';
  v_lim := interno.cfg('dados_contato_limite_dia');
  PERFORM 1 FROM balcao.conta WHERE id = v_adm FOR UPDATE;   -- dois pedidos simultâneos não passam do limite
  SELECT pg_catalog.count(*) INTO v_feitos FROM balcao.pedido_dado_contato WHERE moderador_id = v_adm AND em >= v_ini;
  IF v_feitos >= v_lim THEN RETURN interno.erro_429(v_fim); END IF;

  IF v_dado = 'email' THEN
    v_lido := interno.email_ler(v_conta);
  ELSE
    v_lido := interno.contato_ler(v_conta);
    IF v_lido IS NOT NULL AND v_lido ->> 'tipo' IS DISTINCT FROM 'telefone' THEN v_lido := NULL; END IF;
  END IF;
  IF v_lido IS NULL THEN RETURN interno.erro(404, 'NAO_ENCONTRADO'); END IF;

  v_aud := interno.auditar(v_adm, 'admin', 'conta.dados_contato', 'conta', v_conta,
    NULL, pg_catalog.jsonb_build_object('tipo', v_dado, 'conta_id', v_conta), p_ctx ->> 'req_id');
  INSERT INTO balcao.pedido_dado_contato (auditoria_id, moderador_id, motivo) VALUES (v_aud, v_adm, pg_catalog.btrim(p_dados ->> 'motivo'));
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('dado', v_dado, 'conta_id', v_conta, 'cifrado', v_lido ->> 'cifrado', 'nonce', v_lido ->> 'nonce',
    'versao', (v_lido ->> 'versao')::integer, 'restantes_hoje', GREATEST(v_lim - v_feitos - 1, 0)));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 3. EXECUTE por assinatura (igual à 0460) e retirada das permissões TEMPORÁRIAS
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
