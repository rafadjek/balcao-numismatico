-- 0121: busca em português (FTS), filtros, mídia, limpeza e idempotência dos anúncios (L3B1b).
-- A 0120 (e as anteriores) NÃO é alterada: tudo aqui é CREATE OR REPLACE, ADD COLUMN IF NOT EXISTS ou objeto novo.
--
-- Quem executa: o papel de migração, pelo executor (que abre a transação). Sem controle de transação aqui.
-- Pode ser reaplicada sem mudar o catálogo nem os dados. Nenhuma RPC devolve erro por RAISE: o envelope é {status, corpo}.
-- Plano: seções 6 (busca A07), 7 (visibilidade), 8 (links de mídia), 10.1 e 11 (limpeza). Spec: A04, A05, A07, A15 a A19, A21.
--
-- O que entra: interno.sem_acento; anuncio.busca (tsvector mantido por gatilho, com os itens) + GIN parcial; lista pública
--   com filtros, vendedor, cursor (aprovado_em,id) e #NUM exato; api.midia_conferir (visibilidade de foto); DELETE de foto;
--   limpeza de fotos vencidas; interno.limpar_anuncio (única rotina de limpeza do conteúdo e da linha); idempotência da criação.
-- Fica para o L4B: caso aberto (denúncia/contestação) em interno.anuncio_caso_aberto. Para o L6B: expurgo por prazo (chama limpar_anuncio).
-- Fica para o L3B2: foto real (processamento, cota, A20). Fila de jobs do Storage = fotos em 'apagar' (outbox é do L6B).

-- ---------------------------------------------------------------------------
-- 1. Permissões temporárias (removidas na seção 9)
-- ---------------------------------------------------------------------------
GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT balcao_leitura TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app, balcao_leitura;
GRANT CREATE ON SCHEMA balcao, interno TO balcao_app;

SET LOCAL ROLE balcao_app;
GRANT TRIGGER ON balcao.anuncio, balcao.item, balcao.foto TO balcao_app;   -- só para (re)criar gatilhos; retirado logo depois dos gatilhos

-- ---------------------------------------------------------------------------
-- 2. Texto sem acento (não depende de unaccent) e coluna de busca
-- ---------------------------------------------------------------------------
-- NFC + translate fixo (maiúsculas e minúsculas: não depende do locale do banco) + minúsculas.
CREATE OR REPLACE FUNCTION interno.sem_acento(p_texto text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS
$f$
  SELECT pg_catalog.lower(pg_catalog.translate(normalize(COALESCE(p_texto, ''), NFC),
    'ÁÀÂÃÄÅáàâãäåÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñÝýÿ',
    'AAAAAAaaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNnYyy'))
$f$;

ALTER TABLE balcao.anuncio ADD COLUMN IF NOT EXISTS busca tsvector;
ALTER TABLE balcao.foto ADD COLUMN IF NOT EXISTS substituida_em timestamptz;

-- Título (A), dados dos itens (B) e descrição (C). Tudo passa por sem_acento antes do analisador português.
CREATE OR REPLACE FUNCTION interno.busca_montar(p_id uuid, p_titulo text, p_descricao text, p_tipo text)
RETURNS tsvector LANGUAGE sql STABLE SET search_path = '' AS
$f$
  SELECT pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.portuguese'::pg_catalog.regconfig, interno.sem_acento(COALESCE(p_titulo, ''))), 'A')
      || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.portuguese'::pg_catalog.regconfig, interno.sem_acento(
           COALESCE(p_tipo, '') || ' ' || COALESCE((SELECT pg_catalog.string_agg(pg_catalog.concat_ws(' ', i.pais, i.periodo, i.denominacao, i.ano::text, i.material, i.catalogos, i.certificadora), ' ' ORDER BY i.ordem)
                                                       FROM balcao.item i WHERE i.anuncio_id = p_id), ''))), 'B')
      || pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.portuguese'::pg_catalog.regconfig, interno.sem_acento(COALESCE(p_descricao, ''))), 'C')
$f$;

-- Gatilho do anúncio: recalcula quando título, descrição ou tipo mudam (na mesma transação). Conteúdo apagado: sem busca.
CREATE OR REPLACE FUNCTION interno.tg_anuncio_busca()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF NEW.conteudo_apagado_em IS NOT NULL THEN
    NEW.busca := NULL;
  ELSIF TG_OP = 'INSERT' OR NEW.titulo IS DISTINCT FROM OLD.titulo OR NEW.descricao IS DISTINCT FROM OLD.descricao OR NEW.tipo IS DISTINCT FROM OLD.tipo THEN
    NEW.busca := interno.busca_montar(NEW.id, NEW.titulo, NEW.descricao, NEW.tipo);
  END IF;
  RETURN NEW;
END $f$;

-- Gatilho dos itens (uma execução por comando, com as tabelas de transição): recalcula a busca dos anúncios afetados.
CREATE OR REPLACE FUNCTION interno.tg_item_busca()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE balcao.anuncio a SET busca = interno.busca_montar(a.id, a.titulo, a.descricao, a.tipo)
     WHERE a.conteudo_apagado_em IS NULL AND a.id IN (SELECT n.anuncio_id FROM novos n);
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE balcao.anuncio a SET busca = interno.busca_montar(a.id, a.titulo, a.descricao, a.tipo)
     WHERE a.conteudo_apagado_em IS NULL AND a.id IN (SELECT v.anuncio_id FROM velhos v);
  ELSE
    UPDATE balcao.anuncio a SET busca = interno.busca_montar(a.id, a.titulo, a.descricao, a.tipo)
     WHERE a.conteudo_apagado_em IS NULL AND a.id IN (SELECT n.anuncio_id FROM novos n UNION SELECT v.anuncio_id FROM velhos v);
  END IF;
  RETURN NULL;
END $f$;

-- atualizado_em não muda quando só a busca foi recalculada (a edição já o atualizou).
CREATE OR REPLACE FUNCTION interno.tg_anuncio_atualizado()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF NEW.busca IS DISTINCT FROM OLD.busca AND (pg_catalog.to_jsonb(NEW) - 'busca') = (pg_catalog.to_jsonb(OLD) - 'busca') THEN
    RETURN NEW;
  END IF;
  NEW.atualizado_em := pg_catalog.clock_timestamp();
  RETURN NEW;
END $f$;

-- Foto: marca quando foi substituída (a limpeza espera 7 dias) e grava a supressão ao entrar em 'apagar' (diário de exclusões).
CREATE OR REPLACE FUNCTION interno.tg_foto_antes()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  IF NEW.estado = 'substituida' AND OLD.estado IS DISTINCT FROM 'substituida' THEN NEW.substituida_em := pg_catalog.clock_timestamp();
  ELSIF NEW.estado <> 'substituida' THEN NEW.substituida_em := NULL; END IF;
  RETURN NEW;
END $f$;

CREATE OR REPLACE FUNCTION interno.tg_foto_supressao()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('foto', NEW.id::text, 'apagar');
  RETURN NULL;
END $f$;

-- Caso aberto (denúncia ou contestação não encerrada). O L4B troca o corpo; até lá não existe caso.
CREATE OR REPLACE FUNCTION interno.anuncio_caso_aberto(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS
$f$ SELECT false $f$;

-- Descartar rascunho COM histórico: o conteúdo sai na hora (sem caso aberto) e a linha fica como removido.
CREATE OR REPLACE FUNCTION interno.tg_anuncio_descartado()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS
$f$
BEGIN
  PERFORM interno.limpar_anuncio(NEW.id, 'conteudo', false);
  RETURN NULL;
END $f$;

DROP TRIGGER IF EXISTS anuncio_busca ON balcao.anuncio;
CREATE TRIGGER anuncio_busca BEFORE INSERT OR UPDATE ON balcao.anuncio FOR EACH ROW EXECUTE FUNCTION interno.tg_anuncio_busca();
DROP TRIGGER IF EXISTS anuncio_descartado ON balcao.anuncio;
CREATE TRIGGER anuncio_descartado AFTER UPDATE OF estado ON balcao.anuncio FOR EACH ROW
  WHEN (OLD.estado = 'rascunho' AND NEW.estado = 'removido' AND NEW.removido_por_tipo = 'dono') EXECUTE FUNCTION interno.tg_anuncio_descartado();
DROP TRIGGER IF EXISTS item_busca_ins ON balcao.item;
CREATE TRIGGER item_busca_ins AFTER INSERT ON balcao.item REFERENCING NEW TABLE AS novos FOR EACH STATEMENT EXECUTE FUNCTION interno.tg_item_busca();
DROP TRIGGER IF EXISTS item_busca_upd ON balcao.item;
CREATE TRIGGER item_busca_upd AFTER UPDATE ON balcao.item REFERENCING OLD TABLE AS velhos NEW TABLE AS novos FOR EACH STATEMENT EXECUTE FUNCTION interno.tg_item_busca();
DROP TRIGGER IF EXISTS item_busca_del ON balcao.item;
CREATE TRIGGER item_busca_del AFTER DELETE ON balcao.item REFERENCING OLD TABLE AS velhos FOR EACH STATEMENT EXECUTE FUNCTION interno.tg_item_busca();
DROP TRIGGER IF EXISTS foto_antes ON balcao.foto;
CREATE TRIGGER foto_antes BEFORE UPDATE ON balcao.foto FOR EACH ROW EXECUTE FUNCTION interno.tg_foto_antes();
DROP TRIGGER IF EXISTS foto_supressao ON balcao.foto;
CREATE TRIGGER foto_supressao AFTER UPDATE OF estado ON balcao.foto FOR EACH ROW
  WHEN (NEW.estado = 'apagar' AND OLD.estado IS DISTINCT FROM 'apagar') EXECUTE FUNCTION interno.tg_foto_supressao();

REVOKE TRIGGER ON balcao.anuncio, balcao.item, balcao.foto FROM balcao_app;

CREATE INDEX IF NOT EXISTS anuncio_busca_gin ON balcao.anuncio USING gin (busca) WHERE estado = 'ativo';
CREATE INDEX IF NOT EXISTS anuncio_vendedor_feed ON balcao.anuncio (dono_id, aprovado_em DESC, id DESC) WHERE estado = 'ativo';
CREATE INDEX IF NOT EXISTS anuncio_numero_ativo ON balcao.anuncio (numero) WHERE estado = 'ativo';

-- Anúncios que já existiam (reaplicar não muda nada: só toca linhas sem busca)
UPDATE balcao.anuncio a SET busca = interno.busca_montar(a.id, a.titulo, a.descricao, a.tipo) WHERE a.busca IS NULL AND a.conteudo_apagado_em IS NULL;

-- ---------------------------------------------------------------------------
-- 3. Idempotência da criação (plano 6.1: PK(conta_id, rota, chave), 24 h)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS balcao.idempotencia (
  conta_id uuid NOT NULL,
  rota text NOT NULL CHECK (pg_catalog.char_length(rota) BETWEEN 1 AND 60),
  chave uuid NOT NULL,
  corpo_hash text NOT NULL CHECK (corpo_hash ~ '^[0-9a-f]{64}$'),
  resposta jsonb NOT NULL,
  expira_em timestamptz NOT NULL,
  PRIMARY KEY (conta_id, rota, chave)
);
CREATE INDEX IF NOT EXISTS idempotencia_expira ON balcao.idempotencia (expira_em);

DO $$
BEGIN
  ALTER TABLE balcao.idempotencia ENABLE ROW LEVEL SECURITY;
  ALTER TABLE balcao.idempotencia FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE balcao.idempotencia FROM PUBLIC, anon, authenticated, service_role, balcao_leitura, balcao_contato, balcao_auditor, balcao_app;
  DROP POLICY IF EXISTS app_all ON balcao.idempotencia;
  CREATE POLICY app_all ON balcao.idempotencia FOR ALL TO balcao_app USING (true) WITH CHECK (true);
  DROP POLICY IF EXISTS backup_sel ON balcao.idempotencia;
  CREATE POLICY backup_sel ON balcao.idempotencia FOR SELECT TO balcao_backup USING (true);
  GRANT SELECT ON TABLE balcao.idempotencia TO balcao_backup;
  GRANT SELECT, INSERT, DELETE ON TABLE balcao.idempotencia TO balcao_app;
  GRANT DELETE ON TABLE balcao.foto TO balcao_app;   -- só a limpeza e a reserva abandonada (a linha de foto privada só sai depois do Storage)
  GRANT SELECT (busca) ON balcao.anuncio TO balcao_leitura;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA balcao FROM PUBLIC, anon, authenticated, service_role;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Visibilidade e validação (ajustes)
-- ---------------------------------------------------------------------------
-- Contrato v2: medalha e outro também pedem o mínimo de fotos da configuração (hipótese do CTO); anverso e reverso só em moeda, cédula e selo.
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
  RETURN true;
END $f$;

CREATE OR REPLACE FUNCTION interno.conta_uf(p_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS
$f$ SELECT c.uf FROM balcao.conta c WHERE c.id = p_id AND c.estado = 'ativa' $f$;

-- ---------------------------------------------------------------------------
-- 5. Limpeza: a ÚNICA rotina que apaga conteúdo de anúncio (plano 6.1)
-- ---------------------------------------------------------------------------
-- modo 'conteudo': o conteúdo sai e a linha fica (id, número, dono, estado removido e datas). modo 'linha': apaga também a linha
-- (sem histórico, ou com p_forcar quando o prazo do histórico venceu). Só vale para anúncio removido. Repetir não muda o resultado.
-- Ordem: travar conta e anúncio -> soltar as fotos (estado 'apagar', que é a fila do Storage) -> apagar os dados vinculados ->
-- gravar a supressão -> esvaziar ou apagar o anúncio. Jobs de post e catálogo (M4) e de alerta (M3) não existem ainda: ficam para L5/L6B.
CREATE OR REPLACE FUNCTION interno.limpar_anuncio(p_anuncio uuid, p_modo text DEFAULT 'conteudo', p_forcar boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_dono uuid; a balcao.anuncio%ROWTYPE; v_ja boolean;
BEGIN
  IF p_anuncio IS NULL OR p_modo IS NULL OR p_modo <> ALL (ARRAY['conteudo','linha']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT dono_id INTO v_dono FROM balcao.anuncio WHERE id = p_anuncio;
  IF NOT FOUND THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', p_anuncio, 'ja', true)); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_dono FOR UPDATE;
  SELECT * INTO a FROM balcao.anuncio WHERE id = p_anuncio FOR UPDATE;
  IF NOT FOUND THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', p_anuncio, 'ja', true)); END IF;
  IF a.estado <> 'removido' THEN RETURN interno.erro(409, 'TRANSICAO_INVALIDA'); END IF;
  IF interno.anuncio_caso_aberto(a.id) THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'adiado', true)); END IF;
  IF p_modo = 'linha' AND interno.anuncio_tem_historico(a.id) AND NOT COALESCE(p_forcar, false) THEN RETURN interno.erro(409, 'CONFLITO'); END IF;
  v_ja := a.conteudo_apagado_em IS NOT NULL;
  UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL WHERE anuncio_id = a.id;
  IF NOT v_ja THEN
    DELETE FROM balcao.item WHERE anuncio_id = a.id;
    DELETE FROM balcao.anuncio_versao WHERE anuncio_id = a.id;
    DELETE FROM balcao.preco_historico WHERE anuncio_id = a.id;
    UPDATE balcao.pausa SET motivo = NULL WHERE anuncio_id = a.id AND motivo IS NOT NULL;
    INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('anuncio', a.id::text, 'conteudo_apagado');
    UPDATE balcao.anuncio SET titulo = NULL, descricao = NULL, procedencia = NULL, preco_centavos = NULL, quantidade = 1, replica = false,
           declaracoes_em = NULL, busca = NULL, conteudo_apagado_em = pg_catalog.clock_timestamp() WHERE id = a.id;
  END IF;
  IF p_modo = 'linha' THEN
    INSERT INTO balcao.supressao (tipo, referencia, efeito) VALUES ('anuncio', a.id::text, 'linha_apagada');
    DELETE FROM balcao.anuncio WHERE id = a.id;
  END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', a.id, 'modo', p_modo, 'ja', v_ja AND p_modo = 'conteudo', 'linha_apagada', p_modo = 'linha'));
END $f$;

-- ---------------------------------------------------------------------------
-- 6. RPCs do dono (fotos e criação idempotente)
-- ---------------------------------------------------------------------------
-- DELETE /fotos/:id. Reserva abandonada: a linha sai (o BFF já apagou o que tinha gravado). Foto privada: vira 'apagar' (fila do Storage);
-- a linha só sai em fotos_apagar_concluir. Vinculada ou substituída (presa a um anúncio): 409 FOTO_EM_USO. Alheia ou inexistente: 404 + registro (A15).
CREATE OR REPLACE FUNCTION api.foto_apagar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_id uuid; f balcao.foto%ROWTYPE;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'id') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT * INTO f FROM balcao.foto WHERE id = v_id FOR UPDATE;
  IF NOT FOUND OR f.dono_id <> v_conta THEN
    PERFORM interno.registrar_negado(v_conta, 'foto_apagar', v_id, p_ctx);
    RETURN interno.erro(404, 'NAO_ENCONTRADO');
  END IF;
  IF f.anuncio_id IS NOT NULL OR f.estado IN ('vinculada','substituida') THEN RETURN interno.erro(409, 'FOTO_EM_USO'); END IF;
  IF f.estado = 'reservada' THEN
    DELETE FROM balcao.foto WHERE id = f.id;
    RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', f.id, 'estado', 'removida'));
  END IF;
  IF f.estado = 'privada' THEN UPDATE balcao.foto SET estado = 'apagar' WHERE id = f.id; END IF;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', f.id, 'estado', 'apagar'));
END $f$;

-- Fila do Storage (chamada interna do BFF, sem sessão). Marca como 'apagar' as fotos órfãs de mais de 24 h e as substituídas há mais de 7 dias
-- (a regra "7 dias após a decisão" liga à decisão no L4B) e devolve as ids a apagar, mais as reservas vencidas há mais de 1 h.
CREATE OR REPLACE FUNCTION api.fotos_apagar_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_lim integer := 50; v_ids jsonb;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'limite') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, 200, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  UPDATE balcao.foto SET estado = 'apagar' WHERE estado = 'privada' AND anuncio_id IS NULL AND criada_em < pg_catalog.clock_timestamp() - interval '24 hours';
  UPDATE balcao.foto SET estado = 'apagar', anuncio_id = NULL, papel = NULL, ordem = NULL WHERE estado = 'substituida' AND substituida_em < pg_catalog.clock_timestamp() - interval '7 days';
  SELECT COALESCE(pg_catalog.jsonb_agg(x.id ORDER BY x.criada_em, x.id), '[]'::jsonb) INTO v_ids
    FROM (SELECT f.id, f.criada_em FROM balcao.foto f
           WHERE f.estado = 'apagar' OR (f.estado = 'reservada' AND f.reservado_ate < pg_catalog.clock_timestamp() - interval '1 hour')
           ORDER BY f.criada_em, f.id LIMIT v_lim) x;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('ids', v_ids));
END $f$;

-- Depois que o Storage confirmou a exclusão do arquivo: a linha sai. Só vale para 'apagar' ou reserva vencida (nunca para foto em uso).
CREATE OR REPLACE FUNCTION api.fotos_apagar_concluir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_id uuid; n integer;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'id') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_id := interno.uuid_ou_nulo(p_dados ->> 'id');
  IF v_id IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  DELETE FROM balcao.foto WHERE id = v_id AND (estado = 'apagar' OR (estado = 'reservada' AND reservado_ate < pg_catalog.clock_timestamp() - interval '1 hour'));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('id', v_id, 'removida', n > 0));
END $f$;

-- Visibilidade de foto para o link de mídia (plano 8). `publica`: foto vinculada de anúncio visível (interno.anuncio_publico). `dono`: foto da
-- própria conta (privada, vinculada ou substituída). Quem pede com sessão uma foto alheia que não é pública deixa registro (A15).
CREATE OR REPLACE FUNCTION api.midia_conferir(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v jsonb; v_conta uuid; v_ids jsonb; e jsonb; f record; v_pub boolean; v_dono boolean; v_out jsonb := '[]'::jsonb; v_id uuid;
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(p_dados) kk WHERE kk <> 'ids') THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_ids := p_dados -> 'ids';
  IF pg_catalog.jsonb_typeof(v_ids) IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(v_ids) NOT BETWEEN 1 AND 24 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR e IN SELECT x FROM pg_catalog.jsonb_array_elements(v_ids) x LOOP
    IF pg_catalog.jsonb_typeof(e) IS DISTINCT FROM 'string' OR interno.uuid_ou_nulo(e #>> '{}') IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v := interno.sessao_resolver(p_sessao_hash, false, ARRAY['normal']);
  v_conta := CASE WHEN v IS NULL THEN NULL ELSE (v ->> 'conta_id')::uuid END;
  FOR v_id IN SELECT DISTINCT (x #>> '{}')::uuid FROM pg_catalog.jsonb_array_elements(v_ids) x LOOP
    SELECT fo.id, fo.dono_id, fo.estado, fo.anuncio_id, fo.largura, fo.altura INTO f FROM balcao.foto fo WHERE fo.id = v_id;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_pub := f.estado = 'vinculada' AND f.anuncio_id IS NOT NULL AND interno.anuncio_publico(f.anuncio_id);
    v_dono := v_conta IS NOT NULL AND f.dono_id = v_conta AND f.estado IN ('privada','vinculada','substituida');
    IF v_conta IS NOT NULL AND f.dono_id <> v_conta AND NOT v_pub THEN PERFORM interno.registrar_negado(v_conta, 'midia_conferir', v_id, p_ctx); END IF;
    IF v_pub OR v_dono THEN
      v_out := v_out || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id', f.id, 'publica', v_pub, 'dono', v_dono, 'largura', f.largura, 'altura', f.altura));
    END IF;
  END LOOP;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_out));
END $f$;

-- POST /meus-anuncios. O corpo da 0120 (regras e limites iguais) passa a ser interno.anuncio_criar_corpo; api.anuncio_criar acrescenta a
-- Idempotency-Key: mesma chave e mesmo corpo devolve a resposta guardada (24 h); outro corpo, 409 IDEMPOTENCIA_CONFLITO. A conta fica travada,
-- então duas instâncias com a mesma chave criam um anúncio só. Sem chave, o comportamento é o da 0120. (api.* não chama api.*: o dono não tem USAGE em api.)
CREATE OR REPLACE FUNCTION interno.anuncio_criar_corpo(v_conta uuid, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS
$f$
DECLARE
  v_norm jsonb; v_id uuid; v_tipo text; v_cat text; v_tit text := ''; v_desc text := ''; v_preco bigint; v_qtd integer := 1;
  v_rep boolean := false; v_proc text; v_n integer; v_primeira timestamptz; v_itens jsonb; k text;
BEGIN
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['tipo','categoria','titulo','descricao','preco_centavos','quantidade','replica','procedencia','campos_dominio','itens']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  v_tipo := p_dados ->> 'tipo'; v_cat := p_dados ->> 'categoria';
  IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo <> ALL (ARRAY['moeda','cedula','selo','medalha','outro'])
     OR pg_catalog.jsonb_typeof(p_dados -> 'categoria') IS DISTINCT FROM 'string' OR v_cat <> ALL (ARRAY['peca_avulsa','lote_colecao','lote']) THEN
    RETURN interno.erro(400, 'VALIDACAO');
  END IF;
  IF p_dados ? 'titulo' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'titulo') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'titulo') > 120 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_tit := pg_catalog.btrim(p_dados ->> 'titulo');
  END IF;
  IF p_dados ? 'descricao' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'descricao') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'descricao') > 5000 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_desc := pg_catalog.btrim(p_dados ->> 'descricao');
  END IF;
  IF p_dados ? 'preco_centavos' AND pg_catalog.jsonb_typeof(p_dados -> 'preco_centavos') <> 'null' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_centavos', 100, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_preco := (p_dados ->> 'preco_centavos')::bigint;
  END IF;
  IF p_dados ? 'quantidade' THEN
    IF NOT interno.num_ok(p_dados -> 'quantidade', 1, 10000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_qtd := (p_dados ->> 'quantidade')::integer;
  END IF;
  IF p_dados ? 'replica' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'replica') IS DISTINCT FROM 'boolean' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_rep := (p_dados -> 'replica') = 'true'::jsonb;
  END IF;
  IF p_dados ? 'procedencia' AND pg_catalog.jsonb_typeof(p_dados -> 'procedencia') <> 'null' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'procedencia') IS DISTINCT FROM 'string' OR pg_catalog.char_length(p_dados ->> 'procedencia') > 500 THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_proc := p_dados ->> 'procedencia';
  END IF;
  v_itens := CASE WHEN p_dados ? 'itens' THEN p_dados -> 'itens'
                  WHEN p_dados ? 'campos_dominio' THEN pg_catalog.jsonb_build_array(p_dados -> 'campos_dominio')
                  ELSE pg_catalog.jsonb_build_array('{}'::jsonb) END;
  v_norm := interno.itens_normalizar(v_tipo, v_itens);
  IF v_norm IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;

  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  SELECT pg_catalog.count(*), pg_catalog.min(em) INTO v_n, v_primeira FROM balcao.anuncio_evento
   WHERE ator_id = v_conta AND de IS NULL AND em > pg_catalog.clock_timestamp() - interno.cfg('anuncio_criacoes_janela_h') * interval '1 hour';
  IF v_n >= interno.cfg('anuncio_criacoes_max') THEN
    PERFORM interno.registrar_limitado(v_conta, 'anuncio_criar', p_ctx);
    RETURN interno.erro_429(v_primeira + interno.cfg('anuncio_criacoes_janela_h') * interval '1 hour');
  END IF;
  INSERT INTO balcao.anuncio (dono_id, tipo, categoria, titulo, descricao, preco_centavos, quantidade, replica, procedencia)
  VALUES (v_conta, v_tipo, v_cat, v_tit, v_desc, v_preco, v_qtd, v_rep, v_proc) RETURNING id INTO v_id;
  PERFORM interno.itens_gravar(v_id, v_norm);
  PERFORM interno.versao_gravar(v_id, 'dono');
  INSERT INTO balcao.anuncio_evento (anuncio_id, de, para, ator_tipo, ator_id, versao, req_id) VALUES (v_id, NULL, 'rascunho', 'dono', v_conta, 1, p_ctx ->> 'req_id');
  IF v_preco IS NOT NULL THEN INSERT INTO balcao.preco_historico (anuncio_id, anterior, novo) VALUES (v_id, NULL, v_preco); END IF;
  RETURN interno.resp(201, interno.anuncio_dono_json(v_id));
END $f$;

CREATE OR REPLACE FUNCTION api.anuncio_criar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_chave uuid; v_hash text; i balcao.idempotencia%ROWTYPE; r jsonb; v_dados jsonb := p_dados;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'publicar');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT (p_dados ? 'idem_chave' OR p_dados ? 'idem_hash') THEN RETURN interno.anuncio_criar_corpo(v_conta, p_ctx, p_dados); END IF;
  v_chave := interno.uuid_ou_nulo(p_dados ->> 'idem_chave'); v_hash := p_dados ->> 'idem_hash';
  IF v_chave IS NULL OR pg_catalog.jsonb_typeof(p_dados -> 'idem_hash') IS DISTINCT FROM 'string' OR v_hash !~ '^[0-9a-f]{64}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  v_dados := p_dados - 'idem_chave' - 'idem_hash';
  PERFORM 1 FROM balcao.conta WHERE id = v_conta FOR UPDATE;
  DELETE FROM balcao.idempotencia WHERE conta_id = v_conta AND expira_em < pg_catalog.clock_timestamp();
  SELECT * INTO i FROM balcao.idempotencia WHERE conta_id = v_conta AND rota = 'anuncio_criar' AND chave = v_chave;
  IF FOUND THEN
    IF i.corpo_hash <> v_hash THEN RETURN interno.erro(409, 'IDEMPOTENCIA_CONFLITO'); END IF;
    RETURN i.resposta;
  END IF;
  r := interno.anuncio_criar_corpo(v_conta, p_ctx, v_dados);
  IF (r ->> 'status')::integer = 201 THEN
    INSERT INTO balcao.idempotencia (conta_id, rota, chave, corpo_hash, resposta, expira_em)
    VALUES (v_conta, 'anuncio_criar', v_chave, v_hash, r, pg_catalog.clock_timestamp() + interval '24 hours');
  END IF;
  RETURN r;
END $f$;

-- Permissões das funções internas que a leitura pública usa (as funções públicas são do papel balcao_leitura)
REVOKE ALL ON FUNCTION interno.sem_acento(text), interno.conta_uf(uuid), interno.txt_ok(jsonb, integer), interno.uuid_ou_nulo(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION interno.sem_acento(text), interno.conta_uf(uuid), interno.txt_ok(jsonb, integer), interno.uuid_ou_nulo(text) TO balcao_leitura;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 7. Lista pública: filtros, vendedor, busca FTS, #NUM exato e cursor (aprovado_em, id). Dono: balcao_leitura.
-- ---------------------------------------------------------------------------
SET LOCAL ROLE balcao_leitura;

-- Só anúncios ATIVOS visíveis (RLS: interno.anuncio_publico). Vendido não entra na lista (A04). Tudo parametrizado: nenhum texto do usuário vira SQL.
CREATE OR REPLACE FUNCTION api.anuncios_publicos(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE
  v_lim integer := interno.cfg('anuncio_pagina_padrao'); v_max integer := interno.cfg('anuncio_pagina_max'); k text;
  v_q text; v_num bigint; v_tsq tsquery; v_tipo text; v_pais text; v_per text; v_mat text; v_cons text; v_uf text; v_vend uuid;
  v_pmin bigint; v_pmax bigint; v_cur_em timestamptz; v_cur_id uuid; v_itens jsonb; v_prox text; v_cnt integer;
  v_where text := $q$a.estado = 'ativo'$q$; v_item text := '';
BEGIN
  IF NOT interno.ctx_valido(p_ctx, false) OR NOT interno.dados_validos(p_dados) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  FOR k IN SELECT pg_catalog.jsonb_object_keys(p_dados) LOOP
    IF k <> ALL (ARRAY['q','tipo','pais','periodo','material','conservacao','uf','vendedor','preco_min','preco_max','cursor','limite']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  END LOOP;
  IF p_dados ? 'limite' THEN
    IF NOT interno.num_ok(p_dados -> 'limite', 1, v_max, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_lim := (p_dados ->> 'limite')::integer;
  END IF;
  IF p_dados ? 'q' THEN
    IF NOT interno.txt_ok(p_dados -> 'q', 100) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_q := pg_catalog.btrim(p_dados ->> 'q');
    IF v_q ~* '^#?[[:space:]]*num[[:space:]]*-?[[:space:]]*[0-9]{1,9}[[:space:]]*$' THEN
      v_num := (substring(v_q from '([0-9]{1,9})[[:space:]]*$'))::bigint;
      v_where := v_where || ' AND a.numero = $5';
    ELSE
      v_tsq := pg_catalog.websearch_to_tsquery('pg_catalog.portuguese'::pg_catalog.regconfig, interno.sem_acento(v_q));
      IF v_tsq::text = '' THEN RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', '[]'::jsonb, 'proximo_cursor', NULL)); END IF;
      v_where := v_where || ' AND a.busca @@ $6';
    END IF;
  END IF;
  IF p_dados ? 'tipo' THEN
    v_tipo := p_dados ->> 'tipo';
    IF pg_catalog.jsonb_typeof(p_dados -> 'tipo') IS DISTINCT FROM 'string' OR v_tipo <> ALL (ARRAY['moeda','cedula','selo','medalha','outro']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND a.tipo = $7';
  END IF;
  IF p_dados ? 'vendedor' THEN
    v_vend := interno.uuid_ou_nulo(p_dados ->> 'vendedor');
    IF pg_catalog.jsonb_typeof(p_dados -> 'vendedor') IS DISTINCT FROM 'string' OR v_vend IS NULL THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND a.dono_id = $8';
  END IF;
  IF p_dados ? 'preco_min' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_min', 0, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_pmin := (p_dados ->> 'preco_min')::bigint; v_where := v_where || ' AND a.preco_centavos >= $9';
  END IF;
  IF p_dados ? 'preco_max' THEN
    IF NOT interno.num_ok(p_dados -> 'preco_max', 0, 1000000000, true) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_pmax := (p_dados ->> 'preco_max')::bigint; v_where := v_where || ' AND a.preco_centavos <= $10';
  END IF;
  IF v_pmin IS NOT NULL AND v_pmax IS NOT NULL AND v_pmin > v_pmax THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  IF p_dados ? 'uf' THEN
    v_uf := p_dados ->> 'uf';
    IF pg_catalog.jsonb_typeof(p_dados -> 'uf') IS DISTINCT FROM 'string'
       OR v_uf <> ALL (ARRAY['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_where := v_where || ' AND interno.conta_uf(a.dono_id) = $11';
  END IF;
  IF p_dados ? 'pais' THEN
    IF NOT interno.txt_ok(p_dados -> 'pais', 60) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_pais := interno.sem_acento(pg_catalog.btrim(p_dados ->> 'pais')); v_item := v_item || ' AND interno.sem_acento(i.pais) = $12';
  END IF;
  IF p_dados ? 'periodo' THEN
    IF NOT interno.txt_ok(p_dados -> 'periodo', 60) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_per := interno.sem_acento(pg_catalog.btrim(p_dados ->> 'periodo')); v_item := v_item || ' AND interno.sem_acento(i.periodo) = $13';
  END IF;
  IF p_dados ? 'material' THEN
    IF NOT interno.txt_ok(p_dados -> 'material', 60) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_mat := interno.sem_acento(pg_catalog.btrim(p_dados ->> 'material')); v_item := v_item || ' AND interno.sem_acento(i.material) = $14';
  END IF;
  IF p_dados ? 'conservacao' THEN
    v_cons := p_dados ->> 'conservacao';
    IF pg_catalog.jsonb_typeof(p_dados -> 'conservacao') IS DISTINCT FROM 'string' OR v_cons <> ALL (ARRAY['FDC','SOB','MBC','BC','R']) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    v_item := v_item || ' AND i.conservacao = $15';
  END IF;
  IF v_item <> '' THEN v_where := v_where || ' AND EXISTS (SELECT 1 FROM balcao.item i WHERE i.anuncio_id = a.id' || v_item || ')'; END IF;
  IF p_dados ? 'cursor' THEN
    IF pg_catalog.jsonb_typeof(p_dados -> 'cursor') IS DISTINCT FROM 'string' OR (p_dados ->> 'cursor') !~ '^[0-9T:.\-Z]{20,40}\|[0-9a-f-]{36}$' THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
    BEGIN
      v_cur_em := pg_catalog.split_part(p_dados ->> 'cursor', '|', 1)::timestamptz; v_cur_id := pg_catalog.split_part(p_dados ->> 'cursor', '|', 2)::uuid;
    EXCEPTION WHEN OTHERS THEN RETURN interno.erro(400, 'VALIDACAO'); END;
    v_where := v_where || ' AND (a.aprovado_em, a.id) < ($3, $4)';
  END IF;
  EXECUTE
    $q$WITH pag AS (
      SELECT a.id, a.numero, a.dono_id, a.titulo, a.tipo, a.categoria, a.preco_centavos, a.replica, a.estado, a.aprovado_em
        FROM balcao.anuncio a WHERE $q$ || v_where || $q$
       ORDER BY a.aprovado_em DESC, a.id DESC LIMIT $1
    ), num AS (
      SELECT p.*, pg_catalog.row_number() OVER (ORDER BY p.aprovado_em DESC, p.id DESC) AS rn FROM pag p
    )
    SELECT pg_catalog.count(*),
           COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'codigo', '#NUM-' || n.numero, 'titulo', n.titulo, 'tipo', n.tipo, 'categoria', n.categoria, 'preco_centavos', n.preco_centavos,
             'preco_formatado', interno.preco_fmt(n.preco_centavos), 'replica', n.replica, 'estado', n.estado,
             'foto', (SELECT pg_catalog.jsonb_build_object('id', f.id, 'alt', COALESCE(f.alt, ''), 'largura', f.largura, 'altura', f.altura)
                        FROM balcao.foto f WHERE f.anuncio_id = n.id AND f.estado = 'vinculada' ORDER BY f.ordem LIMIT 1),
             'vendedor', interno.conta_publica(n.dono_id)) ORDER BY n.aprovado_em DESC, n.id DESC) FILTER (WHERE n.rn <= $2), '[]'::jsonb),
           pg_catalog.max(pg_catalog.to_char(n.aprovado_em AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || n.id::text) FILTER (WHERE n.rn = $2)
      FROM num n$q$
    INTO v_cnt, v_itens, v_prox
    USING v_lim + 1, v_lim, v_cur_em, v_cur_id, v_num, v_tsq, v_tipo, v_vend, v_pmin, v_pmax, v_uf, v_pais, v_per, v_mat, v_cons;
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens, 'proximo_cursor', CASE WHEN v_cnt > v_lim THEN v_prox ELSE NULL END));
END $f$;

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 8. Donos, EXECUTE por assinatura e fechamento
-- ---------------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, n.nspname AS esq
             FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('api','interno') AND pg_catalog.pg_get_userbyid(p.proowner) IN ('balcao_app','balcao_leitura')
              AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f.sig);
    IF f.esq = 'api' THEN EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig); END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 9. Remove as permissões TEMPORÁRIAS (como a 0120)
-- ---------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA balcao, interno FROM balcao_app;
REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app, balcao_leitura;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_leitura');
END $$;
