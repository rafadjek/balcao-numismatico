import {
  AnuncioCompleto,
  CatalogoReferencia,
  RadarAlerta
} from '@balcao/shared';
import { Pool } from 'pg';
import { databasePool } from '../db/pool';
import { EstadoPersistido, MutacaoPersistivel, SessaoWhatsApp, store } from './memory-store';

function jsonValue<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

function numeroOuNulo(value: string | number | null): number | null {
  return value === null ? null : Number(value);
}

async function gravarAnuncio(pool: Pool, anuncio: AnuncioCompleto): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const vendedor = await client.query<{ id: string }>(
      `INSERT INTO vendedores (
        telefone_e164, nome_exibicao, uf, cidade, vendas_concluidas,
        avaliacao_media, grupos_em_comum_count
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (telefone_e164) DO UPDATE SET
        nome_exibicao = EXCLUDED.nome_exibicao,
        uf = EXCLUDED.uf,
        cidade = EXCLUDED.cidade,
        vendas_concluidas = GREATEST(vendedores.vendas_concluidas, EXCLUDED.vendas_concluidas),
        avaliacao_media = EXCLUDED.avaliacao_media,
        grupos_em_comum_count = EXCLUDED.grupos_em_comum_count,
        atualizado_em = NOW()
      RETURNING id`,
      [
        anuncio.vendedor.telefone_e164,
        anuncio.vendedor.nome_exibicao,
        anuncio.vendedor.uf ?? null,
        anuncio.vendedor.cidade ?? null,
        anuncio.vendedor.vendas_concluidas,
        anuncio.vendedor.avaliacao_media,
        anuncio.vendedor.grupos_em_comum_count
      ]
    );

    const imagens = [anuncio.imagem_principal_url].filter(Boolean);
    const row = await client.query<{ id: string }>(
      `INSERT INTO anuncios (
        codigo_num, vendedor_id, canal_origem, categoria_oferta, status, titulo,
        descricao_original, preco_total_centavos, qtd_itens_detectados, oportunidade_ia,
        tipo_oportunidade, motivo_oportunidade, phash_imagem_principal,
        imagens_originais_urls, imagem_overview_numerada_url, publicado_em, vendido_em, payload
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
        $14::jsonb, $15, $16, CASE WHEN $5 = 'vendido' THEN NOW() ELSE NULL END, $17::jsonb
      )
      ON CONFLICT (codigo_num) DO UPDATE SET
        vendedor_id = EXCLUDED.vendedor_id,
        canal_origem = EXCLUDED.canal_origem,
        categoria_oferta = EXCLUDED.categoria_oferta,
        status = EXCLUDED.status,
        titulo = EXCLUDED.titulo,
        descricao_original = EXCLUDED.descricao_original,
        preco_total_centavos = EXCLUDED.preco_total_centavos,
        qtd_itens_detectados = EXCLUDED.qtd_itens_detectados,
        oportunidade_ia = EXCLUDED.oportunidade_ia,
        tipo_oportunidade = EXCLUDED.tipo_oportunidade,
        motivo_oportunidade = EXCLUDED.motivo_oportunidade,
        phash_imagem_principal = EXCLUDED.phash_imagem_principal,
        imagens_originais_urls = EXCLUDED.imagens_originais_urls,
        imagem_overview_numerada_url = EXCLUDED.imagem_overview_numerada_url,
        publicado_em = EXCLUDED.publicado_em,
        vendido_em = CASE WHEN EXCLUDED.status = 'vendido' THEN COALESCE(anuncios.vendido_em, NOW()) ELSE NULL END,
        payload = EXCLUDED.payload,
        atualizado_em = NOW()
      RETURNING id`,
      [
        anuncio.codigo_num,
        vendedor.rows[0].id,
        anuncio.canal_origem,
        anuncio.categoria_oferta,
        anuncio.status,
        anuncio.titulo,
        anuncio.descricao_original,
        anuncio.preco_total_centavos,
        anuncio.qtd_itens_detectados,
        anuncio.oportunidade_ia,
        anuncio.tipo_oportunidade,
        anuncio.motivo_oportunidade,
        anuncio.phash_imagem_principal,
        JSON.stringify(imagens),
        anuncio.imagem_overview_numerada_url ?? null,
        anuncio.publicado_em ? new Date(anuncio.publicado_em) : null,
        JSON.stringify(anuncio)
      ]
    );
    const anuncioId = row.rows[0].id;

    await client.query('DELETE FROM itens_identificados WHERE anuncio_id = $1', [anuncioId]);
    for (const item of anuncio.itens) {
      await client.query(
        `INSERT INTO itens_identificados (
          anuncio_id, ordem_pino, tipo, pais, plano_monetario, valor_facial, ano,
          letra_monetaria, periodo_monarca, material_estimado, conservacao_estimada,
          possivel_variante, descricao_variante, confianca_ia, bounding_box,
          imagem_recortada_url, preco_estimado_mercado_centavos
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
          $15::jsonb, $16, $17
        )`,
        [
          anuncioId,
          item.ordem_pino,
          item.tipo,
          item.pais,
          item.plano_monetario ?? null,
          item.valor_facial ?? null,
          item.ano ?? null,
          item.letra_monetaria ?? null,
          item.periodo_monarca ?? null,
          item.material_estimado ?? null,
          item.conservacao_estimada,
          item.possivel_variante,
          item.descricao_variante ?? null,
          item.confianca_ia,
          JSON.stringify(item.bounding_box),
          item.imagem_recortada_url ?? null,
          item.preco_estimado_mercado_centavos ?? null
        ]
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function gravarRadar(pool: Pool, radar: RadarAlerta): Promise<void> {
  await pool.query(
    `INSERT INTO radar_alertas (
      usuario_telefone, tipo_alerta, plano_monetario, valor_facial,
      palavra_chave, preco_max_centavos, apenas_oportunidades, ativo, criado_em
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      radar.usuario_telefone,
      radar.tipo_alerta,
      radar.plano_monetario ?? null,
      radar.valor_facial ?? null,
      radar.palavra_chave ?? null,
      radar.preco_max_centavos ?? null,
      radar.apenas_oportunidades,
      radar.ativo,
      new Date(radar.criado_em)
    ]
  );
}

async function gravarSessao(pool: Pool, sessao: SessaoWhatsApp): Promise<void> {
  let anuncioRascunhoUuid: string | null = null;
  if (sessao.anuncio_rascunho_id) {
    const rascunho = store.buscarPorId(sessao.anuncio_rascunho_id);
    if (rascunho) {
      const result = await pool.query<{ id: string }>('SELECT id FROM anuncios WHERE codigo_num = $1', [rascunho.codigo_num]);
      anuncioRascunhoUuid = result.rows[0]?.id ?? null;
    }
  }
  await pool.query(
    `INSERT INTO sessoes_whatsapp (
      telefone_e164, estado_atual, anuncio_rascunho_id, contexto, ultima_interacao_em, expira_em
    ) VALUES ($1, $2, $3, $4::jsonb, $5, NOW() + INTERVAL '2 hours')
    ON CONFLICT (telefone_e164) DO UPDATE SET
      estado_atual = EXCLUDED.estado_atual,
      anuncio_rascunho_id = EXCLUDED.anuncio_rascunho_id,
      contexto = EXCLUDED.contexto,
      ultima_interacao_em = EXCLUDED.ultima_interacao_em,
      expira_em = EXCLUDED.expira_em`,
    [sessao.telefone_e164, sessao.estado_atual, anuncioRascunhoUuid, JSON.stringify(sessao.contexto), new Date(sessao.ultima_interacao_em)]
  );
}

async function persistir(pool: Pool, mutacao: MutacaoPersistivel): Promise<void> {
  if (mutacao.tipo === 'anuncio') return gravarAnuncio(pool, mutacao.valor);
  if (mutacao.tipo === 'radar') return gravarRadar(pool, mutacao.valor);
  return gravarSessao(pool, mutacao.valor);
}

export async function inicializarPersistenciaPostgres(): Promise<void> {
  const pool = databasePool;
  if (!pool) return;

  const [anunciosResult, radaresResult, sessoesResult, gruposResult, catalogoResult] = await Promise.all([
    pool.query<{ payload: unknown }>('SELECT payload FROM anuncios WHERE payload IS NOT NULL ORDER BY criado_em'),
    pool.query('SELECT * FROM radar_alertas ORDER BY criado_em'),
    pool.query(
      `SELECT s.telefone_e164, s.estado_atual, s.contexto, s.ultima_interacao_em,
        a.payload->>'id' AS anuncio_rascunho_id
       FROM sessoes_whatsapp s LEFT JOIN anuncios a ON a.id = s.anuncio_rascunho_id
       WHERE s.expira_em > NOW()`
    ),
    pool.query<{ whatsapp_group_jid: string }>(
      'SELECT whatsapp_group_jid FROM grupos_parceiros WHERE captacao_passiva_ativa = TRUE'
    ),
    pool.query('SELECT * FROM catalogo_referencia ORDER BY criado_em')
  ]);

  const anuncios = anunciosResult.rows.map((row) => jsonValue<AnuncioCompleto>(row.payload));
  const radares: RadarAlerta[] = radaresResult.rows.map((row) => ({
    id: String(row.id),
    usuario_telefone: String(row.usuario_telefone),
    tipo_alerta: row.tipo_alerta as RadarAlerta['tipo_alerta'],
    plano_monetario: row.plano_monetario == null ? null : String(row.plano_monetario),
    valor_facial: row.valor_facial == null ? null : String(row.valor_facial),
    palavra_chave: row.palavra_chave == null ? null : String(row.palavra_chave),
    preco_max_centavos: numeroOuNulo(row.preco_max_centavos),
    apenas_oportunidades: Boolean(row.apenas_oportunidades),
    ativo: Boolean(row.ativo),
    criado_em: new Date(row.criado_em).toISOString()
  }));
  const sessoes: SessaoWhatsApp[] = sessoesResult.rows.map((row) => ({
    telefone_e164: String(row.telefone_e164),
    estado_atual: row.estado_atual as SessaoWhatsApp['estado_atual'],
    anuncio_rascunho_id: row.anuncio_rascunho_id == null ? null : String(row.anuncio_rascunho_id),
    contexto: jsonValue<Record<string, unknown>>(row.contexto),
    ultima_interacao_em: new Date(row.ultima_interacao_em).toISOString()
  }));
  const catalogo: CatalogoReferencia[] = catalogoResult.rows.map((row) => ({
    id: String(row.id),
    tipo: row.tipo as CatalogoReferencia['tipo'],
    pais: String(row.pais),
    plano_monetario: String(row.plano_monetario),
    valor_facial: String(row.valor_facial),
    ano_inicio: Number(row.ano_inicio ?? 0),
    ano_fim: Number(row.ano_fim ?? 0),
    periodo_monarca: String(row.periodo_monarca ?? ''),
    material: String(row.material ?? ''),
    peso_gramas: Number(row.peso_gramas ?? 0),
    diametro_mm: Number(row.diametro_mm ?? 0),
    codigo_bentes: row.codigo_bentes == null ? undefined : String(row.codigo_bentes),
    codigo_rhm: row.codigo_rhm == null ? undefined : String(row.codigo_rhm),
    imagem_fdc_anverso_url: String(row.imagem_fdc_anverso_url)
  }));

  const estado: EstadoPersistido = {
    anuncios,
    catalogo: catalogo.length ? catalogo : undefined,
    radares,
    sessoes,
    gruposParceiros: gruposResult.rows.map((row) => row.whatsapp_group_jid)
  };
  store.hidratar(estado);
  store.configurarPersistencia((mutacao) => persistir(pool, mutacao));
}
