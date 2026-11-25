import { z } from 'zod';

export const CategoriaOfertaSchema = z.enum(['peca_avulsa', 'lote_colecao', 'lote_revenda']);
export type CategoriaOferta = z.infer<typeof CategoriaOfertaSchema>;

export const TipoOportunidadeSchema = z.enum(['tesouro_oculto', 'abaixo_mercado', 'ambos']);
export type TipoOportunidade = z.infer<typeof TipoOportunidadeSchema>;

export const TipoPecaSchema = z.enum(['moeda', 'cedula', 'medalha', 'outro']);
export type TipoPeca = z.infer<typeof TipoPecaSchema>;

export const EstadoConservacaoSchema = z.enum(['FDC', 'SOB', 'MBC', 'BC', 'R', 'NAO_IDENTIFICADO']);
export type EstadoConservacao = z.infer<typeof EstadoConservacaoSchema>;

export const StatusAnuncioSchema = z.enum([
  'rascunho_ia',
  'aguardando_confirmacao',
  'ativo',
  'pausado',
  'vendido',
  'cancelado'
]);
export type StatusAnuncio = z.infer<typeof StatusAnuncioSchema>;

export const BoundingBoxSchema = z.tuple([
  z.number().int().min(0).max(1000),
  z.number().int().min(0).max(1000),
  z.number().int().min(0).max(1000),
  z.number().int().min(0).max(1000)
]);

export const ItemVisaoIASchema = z.object({
  ordem_pino: z.number().int().min(1),
  tipo: TipoPecaSchema,
  pais: z.string(),
  plano_monetario: z.string().nullable(),
  valor_facial: z.string().nullable(),
  ano: z.number().int().nullable(),
  letra_monetaria: z.string().nullable().optional(),
  periodo_monarca: z.string().nullable().optional(),
  material_estimado: z.string().nullable().optional(),
  conservacao_estimada: EstadoConservacaoSchema,
  possivel_variante: z.boolean(),
  descricao_variante: z.string().nullable().optional(),
  confianca_ia: z.number().min(0).max(1),
  bounding_box: BoundingBoxSchema
});
export type ItemVisaoIA = z.infer<typeof ItemVisaoIASchema>;

export const VisaoIAResponseSchema = z.object({
  categoria_oferta: CategoriaOfertaSchema,
  titulo_sugerido: z.string().max(140),
  preco_total_centavos: z.number().int().nullable(),
  oportunidade_ia: z.boolean(),
  tipo_oportunidade: TipoOportunidadeSchema.nullable().optional(),
  motivo_oportunidade: z.string().nullable().optional(),
  hashtags_sugeridas: z.array(z.string()).default([]),
  itens: z.array(ItemVisaoIASchema).min(1)
});
export type VisaoIAResponse = z.infer<typeof VisaoIAResponseSchema>;

export interface ItemIdentificado extends ItemVisaoIA {
  id: string;
  anuncio_id: string;
  referencia_id?: string | null;
  imagem_recortada_url?: string | null;
  preco_estimado_mercado_centavos?: number | null;
}

export interface VendedorResumo {
  id: string;
  telefone_e164: string;
  nome_exibicao: string;
  uf?: string;
  cidade?: string;
  vendas_concluidas: number;
  avaliacao_media: number;
  grupos_em_comum_count: number;
  selo_reputacao: 'OURO_VERIFICADO' | 'PRATA_CONFIAVEL' | 'BRONZE_ATIVO' | 'NOVO_NO_BALCAO';
}

export interface TermometroMercado {
  min_centavos: number;
  medio_centavos: number;
  max_centavos: number;
  amostras: number;
}

export interface AnuncioCompleto {
  id: string;
  codigo_num: string;
  vendedor: VendedorResumo;
  canal_origem: 'whatsapp_grupo' | 'whatsapp_privado' | 'web_pwa' | 'facebook';
  categoria_oferta: CategoriaOferta;
  status: StatusAnuncio;
  titulo: string;
  descricao_original: string;
  preco_total_centavos: number | null;
  qtd_itens_detectados: number;
  custo_medio_unitario_centavos: number | null;
  potencial_revenda_centavos?: number | null;
  oportunidade_ia: boolean;
  tipo_oportunidade: TipoOportunidade | null;
  motivo_oportunidade: string | null;
  phash_imagem_principal: string;
  imagem_principal_url: string;
  imagem_overview_numerada_url?: string | null;
  visualizacoes: number;
  curtidas: number;
  hashtags: string[];
  publicado_em: string;
  itens: ItemIdentificado[];
  termometro?: TermometroMercado;
}

export interface CatalogoReferencia {
  id: string;
  tipo: TipoPeca;
  pais: string;
  plano_monetario: string;
  valor_facial: string;
  ano_inicio: number;
  ano_fim: number;
  periodo_monarca: string;
  material: string;
  peso_gramas: number;
  diametro_mm: number;
  codigo_bentes?: string;
  codigo_rhm?: string;
  imagem_fdc_anverso_url: string;
}

export interface RadarAlerta {
  id: string;
  usuario_telefone: string;
  tipo_alerta: 'peca_especifica' | 'lote_revenda';
  plano_monetario?: string | null;
  valor_facial?: string | null;
  palavra_chave?: string | null;
  preco_max_centavos?: number | null;
  apenas_oportunidades: boolean;
  ativo: boolean;
  criado_em: string;
}

export const WhatsAppInboundSchema = z.object({
  messageId: z.string(),
  chatId: z.string(),
  senderPhone: z.string(),
  senderName: z.string().optional(),
  isGroup: z.boolean().default(false),
  fromMe: z.boolean().default(false),
  text: z.string().optional(),
  buttonReplyId: z.string().optional(),
  imageUrl: z.string().optional(),
  imageBase64: z.string().optional(),
  audioUrl: z.string().optional(),
  timestamp: z.number().optional()
});
export type WhatsAppInbound = z.infer<typeof WhatsAppInboundSchema>;
