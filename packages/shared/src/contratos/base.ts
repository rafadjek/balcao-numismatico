/**
 * Contratos v3 (plano seção 10, L1f; v2 = medalha/outro, id no detalhe público, filtro por vendedor, saída da troca de e-mail; v3 = moderação: versão nos detalhes de denúncia e contestação, denuncias_no_alvo, origem, GET /moderacao/sancoes, nota de 500). Zod 4, objetos estritos: campo extra é recusado
 * em entradas e saídas. Código puro: sem módulos do Node, roda no navegador e no Worker.
 * Limites de login, reautenticação e e-mail (A03, seção 9) NÃO entram aqui: o contrato só
 * mostra o 429 genérico com `tentar_em`.
 */
import { z } from 'zod';
import type { CodigoRecusa } from '../dominio';
import { PRECO_MINIMO_CENTAVOS } from '../formatos';
import { validarTextoPublico } from '../texto';

/** v4 = saúde com prazos/operação e backup (L7); v5 = contato por telefone OU e-mail (decisão C1); v6 = canais da saúde com versão, última checagem e código do erro (L8); v7 = senha na troca de e-mail (L2B2, Auth real); v8 = A20: FOTO_REPETIDA e fotos_em_outras_contas na moderação; v9 = IA por foto (M2); v10 = IA na exportação LGPD e contador da IA na saúde do admin. */
export const CONTRATO_VERSAO = 12;

export const UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'
] as const;
export const Uf = z.enum(UFS);
export const Id = z.uuid();
export const Instante = z.iso.datetime();
export const Dia = z.iso.date();
export const Cursor = z.string().min(1).max(200);
export const Email = z.email().max(254);
export const Senha = z.string().min(12).max(128);
export const Telefone = z.string().regex(/^\+[1-9]\d{9,14}$/);
export const Centavos = z.number().int().min(PRECO_MINIMO_CENTAVOS).max(1_000_000_000);
export const PrecoFormatado = z.string().regex(/^(R\$\s\d{1,3}(\.\d{3})*,\d{2}|A combinar)$/);
export const CodigoAnuncio = z.string().regex(/^#NUM-\d{4,9}$/);
export const VersaoTexto = z.string().min(1).max(40);

/** Texto que o público lê: passa pelo filtro de contato do L1e (A14, R9). */
export const textoPublico = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .superRefine((v, ctx) => {
      const r = validarTextoPublico(v);
      if (!r.ok) ctx.addIssue({ code: 'custom', message: r.mensagem });
    });

/** Códigos do domínio (estados.ts) com o HTTP que ele mesmo devolve. */
export const CODIGOS_DOMINIO = {
  TRANSICAO_INVALIDA: 409,
  PAPEL_NAO_PERMITIDO: 403,
  NAO_E_DONO: 403,
  CASO_PROPRIO: 403,
  CONTA_INATIVA: 409,
  MOTIVO_OBRIGATORIO: 409,
  ORIGEM_PAUSA_INVALIDA: 409,
  VALIDACAO_INCOMPLETA: 422, // plano 10.1: transição inválida 409; validação 422
  CHECKLIST_PENDENTE: 409,
  EDICAO_NAO_SENSIVEL: 409,
  EDICAO_SENSIVEL_PENDENTE: 409,
  PAUSA_BLOQUEIA_VENDA: 409,
  PAUSA_SO_MODERADOR: 409,
  PAUSA_EXCLUSAO_BLOQUEIA: 409,
  PAUSA_BLOQUEIA_APROVACAO: 409,
  CONFIRMACAO_EXPLICITA_OBRIGATORIA: 409,
  CONTESTACAO_NAO_PROCEDENTE: 409,
  REMOCAO_NAO_CONTESTAVEL: 409,
  MODERADOR_DIFERENTE_OBRIGATORIO: 403,
  ESPERA_24H: 409,
  JUSTIFICATIVA_OBRIGATORIA: 409,
  PRAZO_DESFAZER_EXPIRADO: 409,
  COMPRADOR_JA_CONFIRMOU: 409,
  DESTINO_DIFERENTE_DO_ANTERIOR: 409,
  LIMITE_ANUNCIOS: 409
} as const satisfies Record<CodigoRecusa, 403 | 409 | 422>;

/** Códigos próprios da API (estáveis: o frontend decide por eles, nunca pela mensagem). */
export const CODIGOS_API = {
  VALIDACAO: 400,
  LINK_INVALIDO: 400,
  NAO_AUTENTICADO: 401,
  CREDENCIAL_INVALIDA: 401,
  ASSINATURA_INVALIDA: 401,
  CSRF_INVALIDO: 403,
  REAUTENTICACAO_NECESSARIA: 403,
  CONTA_SUSPENSA: 403,
  CONTA_BANIDA: 403,
  BLOQUEADO: 403,
  AVALIACAO_NAO_PERMITIDA: 403,
  NAO_ENCONTRADO: 404,
  VERSAO_ALTERADA: 409,
  JA_DECIDIDO: 409,
  CONFLITO: 409,
  IDEMPOTENCIA_CONFLITO: 409,
  CADASTRO_EXPIRADO: 409,
  SEM_CONTATO: 409,
  DENUNCIA_DUPLICADA: 409,
  CONTESTACAO_DUPLICADA: 409,
  PRAZO_CONTESTACAO_EXPIRADO: 409,
  EXCLUSAO_EXECUTANDO: 409,
  FOTO_EM_USO: 409,
  /** v8 (A20): a mesma foto já está em outro anúncio aberto da conta; `campos.fotos` traz o código dele. */
  FOTO_REPETIDA: 409,
  ULTIMO_ADMIN: 409,
  /** v9 (M2, A52): a IA por foto exige o consentimento "ia" vigente; nada é enviado sem ele. */
  CONSENTIMENTO_NECESSARIO: 409,
  CONTENT_LENGTH_OBRIGATORIO: 411,
  CORPO_GRANDE: 413,
  TIPO_NAO_SUPORTADO: 415,
  IMAGEM_INVALIDA: 422,
  LIMITE_ATINGIDO: 429,
  ERRO_INTERNO: 500,
  INDISPONIVEL: 503,
  EMAIL_INDISPONIVEL: 503,
  PROCESSADOR_INDISPONIVEL: 503,
  REAUTENTICACAO_INCOMPLETA: 503,
  COTA_ARMAZENAMENTO: 507
} as const;

export const CODIGOS_ERRO = { ...CODIGOS_DOMINIO, ...CODIGOS_API } as const;
export type CodigoErro = keyof typeof CODIGOS_ERRO;
export const statusDoCodigo = (c: CodigoErro): number => CODIGOS_ERRO[c];

export const MENSAGEM_REAUTENTICACAO_INCOMPLETA =
  'Não conseguimos confirmar sua identidade agora. Por segurança, sua sessão foi encerrada e nada foi alterado. Tente entrar novamente em alguns minutos.';

const codigoErro = z.custom<CodigoErro>(
  (v) => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, v),
  'código de erro desconhecido'
);

/** Envelope de erro da seção 10. `tentar_em` é obrigatório no 429. */
export const EnvelopeErro = z
  .strictObject({
    erro: z.strictObject({
      codigo: codigoErro,
      mensagem: z.string().min(1).max(500),
      campos: z.record(z.string().max(80), z.string().max(300)).optional(),
      tentar_em: Instante.optional()
    }),
    requisicao_id: Id
  })
  .superRefine((v, ctx) => {
    if (v.erro.codigo === 'LIMITE_ATINGIDO' && !v.erro.tentar_em) {
      ctx.addIssue({ code: 'custom', message: 'tentar_em é obrigatório no 429', path: ['erro', 'tentar_em'] });
    }
  });
export type EnvelopeErroT = z.infer<typeof EnvelopeErro>;

export function montarErro(
  codigo: CodigoErro,
  mensagem: string,
  requisicao_id: string,
  extra: { campos?: Record<string, string>; tentar_em?: string } = {}
): EnvelopeErroT {
  return { erro: { codigo, mensagem, ...extra }, requisicao_id };
}

export const pagina = <T extends z.ZodType>(item: T) =>
  z.strictObject({ itens: z.array(item).max(50), proximo_cursor: Cursor.nullable() });
