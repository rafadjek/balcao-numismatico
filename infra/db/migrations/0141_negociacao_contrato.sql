-- 0141: ajustes da negociação para o contrato v3 (L5B2). A 0140 NÃO é alterada: só CREATE OR REPLACE de duas RPCs, que ganham campos (nada sai).
--   1. api.favoritos_listar: devolve também tipo, categoria, replica, foto e vendedor (id, nome, uf) para montar o cartão do anúncio.
--   2. api.negociacoes_minhas: devolve também codigo e titulo do anúncio.
-- Mesmo padrão da 0140: SECURITY DEFINER, search_path vazio, dono balcao_app, EXECUTE só service_role, envelope sem RAISE. Reaplicável.
-- Fora desta migração (pendência): esconder anúncios do bloqueado na busca e no detalhe públicos (rotas anônimas e cacheáveis; exige sessão opcional).

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
GRANT USAGE, CREATE ON SCHEMA api TO balcao_app;

SET LOCAL ROLE balcao_app;

-- Favoritos: cartão completo.
CREATE OR REPLACE FUNCTION api.favoritos_listar(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', a.id, 'codigo', '#NUM-' || a.numero, 'titulo', a.titulo, 'estado', a.estado,
           'preco_centavos', a.preco_centavos, 'favoritado_em', interno.iso(f.em), 'tipo', a.tipo, 'categoria', a.categoria, 'replica', a.replica,
           'foto', (SELECT pg_catalog.jsonb_build_object('id', fo.id, 'alt', COALESCE(fo.alt, ''), 'largura', fo.largura, 'altura', fo.altura)
                      FROM balcao.foto fo WHERE fo.anuncio_id = a.id AND fo.estado = 'vinculada' ORDER BY fo.ordem LIMIT 1),
           'vendedor', pg_catalog.jsonb_build_object('id', v.id, 'nome', v.nome, 'uf', v.uf)) ORDER BY f.em DESC, a.id), '[]'::jsonb)
    INTO v_itens
    FROM balcao.favorito f JOIN balcao.anuncio a ON a.id = f.anuncio_id JOIN balcao.conta v ON v.id = a.dono_id
   WHERE f.conta_id = v_conta AND interno.anuncio_publico(a.id) AND NOT interno.bloqueado_entre(v_conta, a.dono_id);
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

CREATE OR REPLACE FUNCTION api.negociacoes_minhas(p_sessao_hash text, p_ctx jsonb, p_dados jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS
$f$
DECLARE v_conta uuid; v_e jsonb; v_itens jsonb;
BEGIN
  SELECT * INTO v_conta, v_e FROM interno.porta_dono(p_sessao_hash, p_ctx, p_dados, 'ler');
  IF v_e IS NOT NULL THEN RETURN v_e; END IF;
  IF NOT interno.chaves_ok(p_dados, ARRAY[]::text[]) THEN RETURN interno.erro(400, 'VALIDACAO'); END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', n.id, 'anuncio_id', n.anuncio_id, 'codigo', (SELECT '#NUM-' || x.numero FROM balcao.anuncio x WHERE x.id = n.anuncio_id), 'titulo', (SELECT x.titulo FROM balcao.anuncio x WHERE x.id = n.anuncio_id), 'papel', CASE WHEN n.vendedor_id = v_conta THEN 'vendedor' ELSE 'comprador' END,
           'outra_parte', pg_catalog.jsonb_build_object('conta_id', o.id, 'nome', o.nome), 'estado', n.estado, 'valor_declarado', n.valor_declarado,
           'em', interno.iso(n.em), 'confirmada_em', CASE WHEN n.confirmada_em IS NULL THEN NULL ELSE interno.iso(n.confirmada_em) END,
           'avaliada', EXISTS (SELECT 1 FROM balcao.avaliacao av WHERE av.negociacao_id = n.id)) ORDER BY n.em DESC, n.id), '[]'::jsonb)
    INTO v_itens
    FROM balcao.negociacao n LEFT JOIN balcao.conta o ON o.id = CASE WHEN n.vendedor_id = v_conta THEN n.comprador_id ELSE n.vendedor_id END
   WHERE (n.vendedor_id = v_conta OR n.comprador_id = v_conta) AND n.estado <> 'cancelada';
  RETURN interno.resp(200, pg_catalog.jsonb_build_object('itens', v_itens));
END $f$;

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

REVOKE USAGE, CREATE ON SCHEMA api FROM balcao_app;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
END $$;
