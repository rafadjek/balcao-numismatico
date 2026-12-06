/**
 * Rotas do M1 (plano 10.1). Valem a partir do congelamento do CTO; depois disso, mudança
 * exige subir CONTRATO_VERSAO e rodar os testes dos dois lados.
 */
import { z } from 'zod';
import { Centavos, Cursor, Email, Id, Instante, Senha, Telefone, Uf, VersaoTexto, textoPublico } from './base';
import * as S from './esquemas';
import { rota, type Rota } from './rota';

export const FOTO_MAX_BYTES = 8 * 1024 * 1024;
export const TIPOS_FOTO = ['image/jpeg', 'image/png', 'image/webp'] as const;

const Nome = textoPublico(2, 60);
const Aceites = z.strictObject({ termos: VersaoTexto, privacidade: VersaoTexto });
const IdParam = z.strictObject({ id: Id });
const Inteiro = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const Pag = (max: number) => z.strictObject({ cursor: Cursor.optional(), limite: Inteiro(1, max).optional() });
const IDEM = z.object({ 'idempotency-key': Id.optional() });
const ASSINADO = z.object({
  'x-balcao-versao': z.literal('1'),
  'x-balcao-horario': Instante,
  'x-balcao-nonce': z.string().regex(/^[A-Za-z0-9_-]{22,64}$/),
  'x-balcao-assinatura': z.string().regex(/^[A-Za-z0-9_-]{43,100}$/)
});
const Versao = z.number().int().min(1);
const Motivo = z.enum(['item_proibido', 'fotos_insuficientes', 'informacao_enganosa', 'contato_no_texto', 'replica_sem_marca', 'fora_do_tema', 'abuso', 'fraude', 'outro']);
const Justificativa = z.string().min(10).max(1000);
const Checklist = z.strictObject({ fotos: z.boolean(), texto: z.boolean(), itens_proibidos: z.boolean(), replica: z.boolean(), sem_contato: z.boolean() });
const Sucesso = z.null();

const CorpoAnuncio = {
  titulo: textoPublico(5, 120),
  descricao: textoPublico(10, 2000),
  tipo: S.TipoPeca,
  categoria: S.Categoria,
  preco_centavos: Centavos.nullable(),
  quantidade: z.number().int().min(1).max(9999),
  replica: z.boolean(),
  campos_dominio: S.CamposDominio
};
const Rascunho = z.strictObject({
  tipo: S.TipoPeca,
  categoria: S.Categoria,
  titulo: CorpoAnuncio.titulo.optional(),
  descricao: CorpoAnuncio.descricao.optional(),
  preco_centavos: Centavos.nullable().optional(),
  quantidade: CorpoAnuncio.quantidade.optional(),
  replica: z.boolean().optional(),
  campos_dominio: S.CamposDominio.optional()
});
const AnuncioCompleto = z.strictObject({
  ...CorpoAnuncio,
  fotos: z.array(z.strictObject({ id: Id, papel: S.PapelFoto, ordem: z.number().int().min(0).max(7), alt: textoPublico(1, 200) })).max(8),
  declaracao_itens_proibidos: z.boolean(),
  versao: Versao
});
const ACOES = ['enviar', 'retirar', 'pausar', 'reativar', 'vender', 'desfazer', 'remover', 'descartar', 'confirmar_disponivel', 'corrigir'] as const;
const CorpoAcao = z
  .strictObject({
    acao: z.enum(ACOES),
    versao: Versao,
    motivo: z.string().min(1).max(200).optional(),
    comprador_id: Id.optional(),
    valor: Centavos.optional()
  })
  .superRefine((v, ctx) => {
    if (v.acao !== 'vender' && (v.comprador_id || v.valor !== undefined)) {
      ctx.addIssue({ code: 'custom', message: 'comprador_id e valor só valem em vender', path: ['acao'] });
    }
    if (v.acao === 'pausar' && !v.motivo) ctx.addIssue({ code: 'custom', message: 'pausar exige motivo', path: ['motivo'] });
  });
const DecisaoAnuncio = z
  .strictObject({
    acao: z.enum(['aprovar', 'recusar', 'pausar', 'reativar', 'encerrar_pausas', 'remover']),
    motivo: Motivo.optional(),
    nota: z.string().max(500).optional(),
    versao: Versao,
    checklist: Checklist.optional(),
    encerrar_pausas: z.boolean().optional()
  })
  .superRefine((v, ctx) => {
    if (['recusar', 'pausar', 'remover'].includes(v.acao) && !v.motivo) ctx.addIssue({ code: 'custom', message: 'motivo obrigatório', path: ['motivo'] });
    if (v.acao === 'aprovar' && !v.checklist) ctx.addIssue({ code: 'custom', message: 'checklist obrigatório', path: ['checklist'] });
  });
const FiltrosBusca = z
  .strictObject({
    q: textoPublico(1, 100).optional(),
    tipo: S.TipoPeca.optional(),
    pais: z.string().min(2).max(60).optional(),
    periodo: z.string().min(2).max(60).optional(),
    material: z.string().min(2).max(60).optional(),
    conservacao: S.Conservacao.optional(),
    uf: Uf.optional(),
    vendedor: Id.optional(),
    preco_min: Inteiro(0, 1_000_000_000).optional(),
    preco_max: Inteiro(0, 1_000_000_000).optional(),
    ano_min: Inteiro(1, 2100).optional(),
    ano_max: Inteiro(1, 2100).optional(),
    categoria: S.Categoria.optional(),
    cursor: Cursor.optional(),
    limite: Inteiro(1, 24).optional()
  })
  .superRefine((v, ctx) => {
    if (v.preco_min !== undefined && v.preco_max !== undefined && v.preco_min > v.preco_max) {
      ctx.addIssue({ code: 'custom', message: 'faixa de preço inválida', path: ['preco_min'] });
    }
    if (v.ano_min !== undefined && v.ano_max !== undefined && v.ano_min > v.ano_max) {
      ctx.addIssue({ code: 'custom', message: 'faixa de anos inválida', path: ['ano_min'] });
    }
  });
const Ids24 = z.strictObject({
  ids: z.string().refine((s) => {
    const l = s.split(',');
    return l.length >= 1 && l.length <= 24 && l.every((x) => Id.safeParse(x).success);
  }, 'até 24 ids separados por vírgula')
});
const Neutro = { 202: S.Aceito };
const ParamsPapel = z.strictObject({ contaId: Id, papel: S.PapelAdmin });

export const ROTAS_M1: Rota[] = [
  rota({ m: 'GET', p: '/saude', papel: 'V', publica: true, saidas: { 200: S.Saude }, nota: '503 sem detalhes' }),
  rota({ m: 'GET', p: '/sessao', papel: 'V', saidas: { 200: S.Sessao }, nota: 'Nunca retorna token; o csrf só existe com sessão' }),
  rota({
    m: 'POST', p: '/auth/cadastro', papel: 'V', saidas: Neutro, erros: ['LIMITE_ATINGIDO', 'EMAIL_INDISPONIVEL'],
    corpo: z.strictObject({ email: Email, nome: Nome, uf: Uf, aceites: Aceites, maioridade: z.literal(true), site: z.string().max(200).optional() }),
    nota: 'Resposta neutra 202 para qualquer e-mail'
  }),
  rota({
    m: 'POST', p: '/auth/confirmar', papel: 'V', saidas: { 200: S.ConfirmacaoLink }, erros: ['LINK_INVALIDO', 'LIMITE_ATINGIDO'],
    corpo: z.strictObject({ token_hash: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/), tipo: z.enum(['convite', 'recuperacao', 'troca_email']) })
  }),
  rota({
    m: 'POST', p: '/auth/concluir', papel: 'U', escopo: 'cadastro', csrf: 'origem', saidas: { 201: z.strictObject({ conta: S.ContaResumo }) },
    erros: ['CADASTRO_EXPIRADO'],
    corpo: z.strictObject({ nome: Nome, uf: Uf, senha: Senha, aceites: Aceites, maioridade: z.literal(true) })
  }),
  rota({
    m: 'POST', p: '/auth/login', papel: 'V', saidas: { 200: S.Sessao }, erros: ['CREDENCIAL_INVALIDA', 'LIMITE_ATINGIDO'],
    corpo: z.strictObject({ email: Email, senha: z.string().min(1).max(128) }),
    nota: 'Mesmo erro de credencial para todos; sem valores de limite (A03)'
  }),
  rota({ m: 'POST', p: '/auth/logout', papel: 'U', saidas: { 204: Sucesso } }),
  rota({ m: 'POST', p: '/auth/logout-todas', papel: 'U', saidas: { 204: Sucesso } }),
  rota({ m: 'POST', p: '/auth/recuperar', papel: 'V', saidas: Neutro, erros: ['LIMITE_ATINGIDO', 'EMAIL_INDISPONIVEL'], corpo: z.strictObject({ email: Email }) }),
  rota({ m: 'POST', p: '/auth/nova-senha', papel: 'U', escopo: 'recuperacao', csrf: 'origem', saidas: { 204: Sucesso }, corpo: z.strictObject({ senha: Senha }), nota: 'A troca revoga todas as sessões' }),
  rota({
    m: 'POST', p: '/auth/reautenticar', papel: 'U', saidas: { 200: S.ReautenticacaoOk }, erros: ['CREDENCIAL_INVALIDA', 'LIMITE_ATINGIDO', 'REAUTENTICACAO_INCOMPLETA'],
    corpo: z.strictObject({ senha: z.string().min(1).max(128) }),
    nota: 'REAUTENTICACAO_INCOMPLETA: nenhum cookie, sessão anterior revogada, nada alterado (seção 4)'
  }),
  rota({
    m: 'POST', p: '/conta/email', papel: 'U', reauth: true, saidas: Neutro, erros: ['CREDENCIAL_INVALIDA', 'LIMITE_ATINGIDO', 'EMAIL_INDISPONIVEL', 'REAUTENTICACAO_INCOMPLETA'],
    corpo: z.strictObject({ novo_email: Email, senha: Senha }),
    nota: 'v7: a senha vai junto porque o Auth só envia a confirmação a partir da sessão da própria pessoa (L2B2)'
  }),
  rota({ m: 'GET', p: '/conta', papel: 'U', saidas: { 200: S.ContaPropria } }),
  rota({
    m: 'PATCH', p: '/conta', papel: 'U', saidas: { 200: S.ContaPropria },
    corpo: z
      .strictObject({ nome: Nome.optional(), uf: Uf.optional(), cidade: textoPublico(2, 80).nullable().optional() })
      .refine((v) => Object.keys(v).length > 0, 'informe ao menos um campo')
  }),
  rota({
    m: 'PUT', p: '/conta/contato', papel: 'U', reauth: true, saidas: { 200: S.ContatoProprio },
    corpo: z.discriminatedUnion('tipo', [
      z.strictObject({ tipo: z.literal('telefone'), telefone: Telefone, consentimento_versao: VersaoTexto }),
      z.strictObject({ tipo: z.literal('email'), email: Email, consentimento_versao: VersaoTexto })
    ]),
    nota: 'v5 (C1): telefone OU e-mail; trocar o tipo substitui o contato anterior'
  }),
  rota({ m: 'DELETE', p: '/conta/contato', papel: 'U', reauth: true, saidas: { 204: Sucesso } }),
  rota({ m: 'GET', p: '/conta/consentimentos', papel: 'U', saidas: { 200: S.Consentimentos } }),
  rota({
    m: 'POST', p: '/conta/consentimentos', papel: 'U', saidas: { 201: S.Consentimentos }, cab: IDEM,
    corpo: z.strictObject({ tipo: z.enum(['termos', 'privacidade', 'contato', 'ia']), versao: VersaoTexto, acao: z.enum(['aceitou', 'revogou']) })
  }),
  rota({ m: 'GET', p: '/anuncios', papel: 'V', publica: true, query: FiltrosBusca, saidas: { 200: S.ListaAnuncios }, erros: ['LIMITE_ATINGIDO'] }),
  rota({ m: 'GET', p: '/anuncios/:codigo', papel: 'V', publica: true, params: z.strictObject({ codigo: z.string().regex(/^NUM-\d{4,9}$/) }), saidas: { 200: S.DetalheAnuncioPublico }, nota: '404 uniforme; o código na rota vai sem o #' }),
  rota({ m: 'GET', p: '/perfis/:id', papel: 'V', publica: true, params: IdParam, saidas: { 200: S.PerfilPublico } }),
  rota({ m: 'GET', p: '/midia/urls', papel: 'V', publica: true, query: Ids24, saidas: { 200: S.UrlsMidia } }),
  rota({ m: 'GET', p: '/tipos-peca', papel: 'V', publica: true, saidas: { 200: S.TiposPeca } }),
  rota({ m: 'GET', p: '/textos/:tipo', papel: 'V', publica: true, params: z.strictObject({ tipo: S.TipoTexto }), saidas: { 200: S.TextoVigente } }),
  rota({
    m: 'POST', p: '/fotos', papel: 'U', ativo: true, binario: true, saidas: { 201: S.FotoUpload }, erros: ['CONTENT_LENGTH_OBRIGATORIO', 'CORPO_GRANDE', 'TIPO_NAO_SUPORTADO', 'IMAGEM_INVALIDA', 'COTA_ARMAZENAMENTO', 'PROCESSADOR_INDISPONIVEL', 'LIMITE_ATINGIDO'],
    cab: z.object({ 'content-type': z.enum(TIPOS_FOTO), 'content-length': Inteiro(1, FOTO_MAX_BYTES) }),
    nota: 'Corpo binário até 8 MiB; só os cabeçalhos são validados pelo contrato; 60/dia'
  }),
  rota({ m: 'DELETE', p: '/fotos/:id', papel: 'D', params: IdParam, saidas: { 204: Sucesso }, erros: ['FOTO_EM_USO'] }),
  rota({
    m: 'GET', p: '/meus-anuncios', papel: 'U', query: z.strictObject({ cursor: Cursor.optional(), limite: Inteiro(1, 50).optional(), estado: S.Estado.optional() }),
    saidas: { 200: S.ListaAnunciosDono }
  }),
  rota({ m: 'POST', p: '/meus-anuncios', papel: 'U', ativo: true, corpo: Rascunho, cab: IDEM, saidas: { 201: S.AnuncioDono }, erros: ['LIMITE_ATINGIDO', 'LIMITE_ANUNCIOS', 'CONTA_INATIVA', 'IDEMPOTENCIA_CONFLITO'] }),
  rota({ m: 'GET', p: '/meus-anuncios/:id', papel: 'D', params: IdParam, saidas: { 200: S.AnuncioDono } }),
  rota({
    m: 'PUT', p: '/meus-anuncios/:id', papel: 'D', params: IdParam, corpo: AnuncioCompleto, saidas: { 200: S.AnuncioDono },
    erros: ['VERSAO_ALTERADA', 'VALIDACAO_INCOMPLETA', 'TRANSICAO_INVALIDA', 'FOTO_REPETIDA'], nota: 'Edição sensível volta a pendente; A20 ao vincular fotos'
  }),
  rota({
    m: 'PATCH', p: '/meus-anuncios/:id/preco', papel: 'D', params: IdParam, corpo: z.strictObject({ preco_centavos: Centavos.nullable(), versao: Versao }),
    saidas: { 200: S.AnuncioDono }, erros: ['VERSAO_ALTERADA']
  }),
  rota({
    m: 'POST', p: '/meus-anuncios/:id/acoes', papel: 'D', params: IdParam, corpo: CorpoAcao, saidas: { 200: S.ResultadoAcao },
    erros: ['TRANSICAO_INVALIDA', 'VERSAO_ALTERADA', 'PAUSA_BLOQUEIA_VENDA', 'LIMITE_ANUNCIOS', 'VALIDACAO_INCOMPLETA', 'CONTA_INATIVA', 'PRAZO_DESFAZER_EXPIRADO', 'COMPRADOR_JA_CONFIRMOU', 'DESTINO_DIFERENTE_DO_ANTERIOR', 'EDICAO_SENSIVEL_PENDENTE', 'PAUSA_SO_MODERADOR', 'PAUSA_EXCLUSAO_BLOQUEIA', 'MOTIVO_OBRIGATORIO', 'FOTO_REPETIDA'],
    nota: 'Mesmos códigos de dominio/estados.ts; FOTO_REPETIDA ao desfazer a venda (A20)'
  }),
  rota({ m: 'GET', p: '/favoritos', papel: 'U', query: Pag(50), saidas: { 200: S.ListaAnuncios }, nota: 'Sem contador' }),
  rota({ m: 'PUT', p: '/favoritos/:id', papel: 'U', params: IdParam, saidas: { 204: Sucesso } }),
  rota({ m: 'DELETE', p: '/favoritos/:id', papel: 'U', params: IdParam, saidas: { 204: Sucesso } }),
  rota({ m: 'PUT', p: '/anuncios/:id/interesse', papel: 'U', ativo: true, params: IdParam, saidas: { 204: Sucesso }, erros: ['BLOQUEADO'] }),
  rota({ m: 'DELETE', p: '/anuncios/:id/interesse', papel: 'U', params: IdParam, saidas: { 204: Sucesso } }),
  rota({ m: 'GET', p: '/meus-anuncios/:id/interessados', papel: 'D', params: IdParam, saidas: { 200: S.Interessados }, nota: 'Só id e nome; bloqueados omitidos' }),
  rota({
    m: 'POST', p: '/anuncios/:id/contato', papel: 'U', ativo: true, params: IdParam, saidas: { 200: S.ContatoRevelado },
    erros: ['LIMITE_ATINGIDO', 'SEM_CONTATO', 'BLOQUEADO'], nota: 'Nunca aceita contato no corpo (corpo vazio); resposta no-store; devolve telefone ou e-mail conforme o vendedor escolheu; o 21º do dia recebe 429'
  }),
  rota({ m: 'GET', p: '/bloqueios', papel: 'U', saidas: { 200: S.ListaContasBloqueadas } }),
  rota({ m: 'PUT', p: '/bloqueios/:contaId', papel: 'U', params: z.strictObject({ contaId: Id }), saidas: { 204: Sucesso }, nota: 'Sem autobloqueio' }),
  rota({ m: 'DELETE', p: '/bloqueios/:contaId', papel: 'U', params: z.strictObject({ contaId: Id }), saidas: { 204: Sucesso } }),
  rota({ m: 'GET', p: '/negociacoes', papel: 'U', query: Pag(50), saidas: { 200: S.ListaNegociacoes } }),
  rota({ m: 'POST', p: '/negociacoes/:id/confirmar', papel: 'U', params: IdParam, saidas: { 200: S.Negociacao }, erros: ['CONFLITO'] }),
  rota({
    m: 'POST', p: '/negociacoes/:id/avaliacao', papel: 'U', params: IdParam, cab: IDEM, saidas: { 201: S.Avaliacao }, erros: ['AVALIACAO_NAO_PERMITIDA', 'CONFLITO'],
    corpo: z.strictObject({ nota: z.number().int().min(1).max(5), comentario: textoPublico(1, 300).optional() })
  }),
  rota({
    m: 'POST', p: '/denuncias', papel: 'U', cab: IDEM, saidas: { 202: S.Aceito }, erros: ['DENUNCIA_DUPLICADA', 'LIMITE_ATINGIDO', 'NAO_ENCONTRADO'],
    corpo: z.strictObject({ alvo_tipo: z.enum(['anuncio', 'conta', 'avaliacao']), alvo_id: Id, motivo: Motivo, texto: z.string().min(1).max(1000).optional() }),
    nota: 'Sem autor para o alvo. Alvos da spec F6: anuncio, conta (perfil) e avaliacao. avaliacao só existe a partir do L5: até lá o BFF responde 404 (NAO_ENCONTRADO). conta exige suporte no banco (denuncia.alvo_tipo da 0130 só aceita anuncio): pendência do L4B2'
  }),
  rota({ m: 'GET', p: '/decisoes', papel: 'U', query: Pag(50), saidas: { 200: S.ListaDecisoes }, nota: 'Também para conta suspensa ou banida; nunca revela quem decidiu' }),
  rota({ m: 'GET', p: '/contestacoes', papel: 'U', query: Pag(50), saidas: { 200: S.ListaContestacoes } }),
  rota({
    m: 'POST', p: '/contestacoes', papel: 'U', cab: IDEM, saidas: { 201: S.Contestacao }, erros: ['CONTESTACAO_DUPLICADA', 'PRAZO_CONTESTACAO_EXPIRADO'],
    corpo: z.strictObject({ decisao_id: Id, texto: z.string().min(10).max(1000) })
  }),
  rota({ m: 'GET', p: '/notificacoes', papel: 'U', query: Pag(50), saidas: { 200: S.ListaNotificacoes } }),
  rota({ m: 'POST', p: '/notificacoes/lidas', papel: 'U', corpo: z.strictObject({ ids: z.array(Id).min(1).max(50) }), saidas: { 204: Sucesso } }),
  rota({ m: 'POST', p: '/conta/exportacoes', papel: 'D', saidas: { 201: S.LinkExportacao }, erros: ['LIMITE_ATINGIDO'], nota: '1 por dia de Brasília' }),
  rota({
    m: 'GET', p: '/conta/exportacoes/:token', papel: 'D', params: z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/) }), saidas: { 200: S.Exportacao },
    nota: 'Link de 24 h que exige também a sessão do dono'
  }),
  rota({ m: 'POST', p: '/conta/exclusao', papel: 'U', reauth: true, saidas: { 200: S.Exclusao }, erros: ['REAUTENTICACAO_INCOMPLETA'] }),
  rota({ m: 'DELETE', p: '/conta/exclusao', papel: 'U', saidas: { 204: Sucesso }, erros: ['EXCLUSAO_EXECUTANDO'] }),
  rota({ m: 'GET', p: '/moderacao/anuncios', papel: 'M', query: Pag(50), saidas: { 200: S.FilaAnuncios }, nota: 'Mais antigo primeiro' }),
  rota({ m: 'GET', p: '/moderacao/denuncias', papel: 'M', query: Pag(50), saidas: { 200: S.FilaDenuncias } }),
  rota({ m: 'GET', p: '/moderacao/contestacoes', papel: 'M', query: Pag(50), saidas: { 200: S.FilaContestacoes } }),
  rota({
    m: 'GET', p: '/moderacao/:tipo/:id', papel: 'M', params: z.strictObject({ tipo: z.enum(['anuncios', 'denuncias', 'contestacoes']), id: Id }),
    saidas: { 200: S.DetalheModeracao }, nota: 'Sem e-mail nem telefone'
  }),
  rota({
    m: 'POST', p: '/moderacao/anuncios/:id/decisao', papel: 'M', params: IdParam, corpo: DecisaoAnuncio, saidas: { 200: S.DecisaoRegistrada },
    erros: ['CASO_PROPRIO', 'JA_DECIDIDO', 'VERSAO_ALTERADA', 'TRANSICAO_INVALIDA', 'CHECKLIST_PENDENTE', 'MOTIVO_OBRIGATORIO', 'PAUSA_BLOQUEIA_APROVACAO', 'CONFIRMACAO_EXPLICITA_OBRIGATORIA', 'CONTA_INATIVA', 'LIMITE_ANUNCIOS', 'CONTESTACAO_NAO_PROCEDENTE', 'REMOCAO_NAO_CONTESTAVEL', 'MODERADOR_DIFERENTE_OBRIGATORIO', 'ESPERA_24H', 'JUSTIFICATIVA_OBRIGATORIA', 'PAUSA_EXCLUSAO_BLOQUEIA', 'ORIGEM_PAUSA_INVALIDA', 'FOTO_REPETIDA']
  }),
  rota({
    m: 'POST', p: '/moderacao/denuncias/:id/decisao', papel: 'M', params: IdParam, saidas: { 200: S.DecisaoRegistrada },
    erros: ['CASO_PROPRIO', 'JA_DECIDIDO', 'VERSAO_ALTERADA', 'MODERADOR_DIFERENTE_OBRIGATORIO', 'ESPERA_24H', 'JUSTIFICATIVA_OBRIGATORIA'],
    corpo: z.strictObject({ resultado: z.enum(['procedente', 'improcedente']), acao: z.enum(['nenhuma', 'pausar_anuncio', 'remover_anuncio', 'suspender_conta']).optional(), motivo: Motivo, justificativa: Justificativa, versao: Versao })
  }),
  rota({
    m: 'POST', p: '/moderacao/contestacoes/:id/decisao', papel: 'M', params: IdParam, saidas: { 200: S.DecisaoRegistrada },
    erros: ['CASO_PROPRIO', 'JA_DECIDIDO', 'VERSAO_ALTERADA', 'MODERADOR_DIFERENTE_OBRIGATORIO', 'ESPERA_24H', 'JUSTIFICATIVA_OBRIGATORIA', 'CONTESTACAO_NAO_PROCEDENTE', 'FOTO_REPETIDA'],
    corpo: z.strictObject({ resultado: z.enum(['procedente', 'improcedente']), acao: z.enum(['restaurar', 'manter']).optional(), motivo: Motivo, justificativa: Justificativa, versao: Versao })
  }),
  rota({
    m: 'POST', p: '/moderacao/contas/:id/sancoes', papel: 'M', params: IdParam, saidas: { 201: S.SancaoRegistrada }, erros: ['CASO_PROPRIO', 'CONFLITO'],
    corpo: z
      .strictObject({ tipo: z.enum(['suspensao', 'banimento']), motivo: Motivo, fim: Instante.optional() })
      .superRefine((v, ctx) => {
        if (v.tipo === 'suspensao' && !v.fim) ctx.addIssue({ code: 'custom', message: 'suspensão exige fim', path: ['fim'] });
        if (v.tipo === 'banimento' && v.fim) ctx.addIssue({ code: 'custom', message: 'banimento não tem fim', path: ['fim'] });
      }),
    nota: 'Banimento só admin; moderador não pune admin nem a si'
  }),
  rota({
    m: 'GET', p: '/moderacao/sancoes', papel: 'M',
    query: z.strictObject({ cursor: Cursor.optional(), limite: Inteiro(1, 50).optional(), estado: z.enum(['ativa', 'encerrada']).optional() }),
    saidas: { 200: S.ListaSancoes }, nota: 'Sem filtro, ativas e encerradas (mais recente primeiro). Nunca revela quem decidiu'
  }),
  rota({
    m: 'POST', p: '/moderacao/sancoes/:id/encerrar', papel: 'M', params: IdParam, saidas: { 200: S.SancaoRegistrada }, erros: ['CASO_PROPRIO', 'VERSAO_ALTERADA', 'JA_DECIDIDO'],
    corpo: z.strictObject({ motivo: z.string().min(5).max(500), versao: Versao })
  }),
  rota({
    m: 'POST', p: '/moderacao/contas/:id/dados-contato', papel: 'M', reauth: true, params: IdParam, saidas: { 200: S.DadoContatoPedido },
    erros: ['CASO_PROPRIO', 'LIMITE_ATINGIDO', 'REAUTENTICACAO_INCOMPLETA'],
    corpo: z.strictObject({ caso_id: Id, motivo: z.string().min(5).max(500), dado: z.enum(['email', 'telefone']) }),
    nota: 'Única rota de moderação que devolve dado pessoal; no-store e auditada'
  }),
  rota({
    m: 'GET', p: '/admin/auditoria', papel: 'A', saidas: { 200: S.Auditoria },
    query: z.strictObject({ cursor: Cursor.optional(), limite: Inteiro(1, 50).optional(), ator_id: Id.optional(), acao: z.string().regex(/^[a-z_.]{2,80}$/).optional(), alvo_tipo: z.string().regex(/^[a-z_]{2,40}$/).optional(), de: Instante.optional(), ate: Instante.optional() })
  }),
  rota({ m: 'GET', p: '/admin/saude', papel: 'A', saidas: { 200: S.SaudeAdmin }, nota: '"Sem dado" nunca vira verde' }),
  rota({ m: 'GET', p: '/admin/papeis/:contaId/:papel', papel: 'A', params: ParamsPapel, saidas: { 200: S.PapelConcedido } }),
  rota({ m: 'PUT', p: '/admin/papeis/:contaId/:papel', papel: 'A', reauth: true, params: ParamsPapel, saidas: { 200: S.PapelConcedido }, corpo: z.strictObject({ motivo: z.string().min(5).max(500) }) }),
  rota({ m: 'DELETE', p: '/admin/papeis/:contaId/:papel', papel: 'A', reauth: true, params: ParamsPapel, saidas: { 204: Sucesso }, erros: ['ULTIMO_ADMIN'] }),
  rota({
    m: 'PATCH', p: '/admin/canais/:nome', papel: 'A', reauth: true, params: z.strictObject({ nome: S.Canal }), saidas: { 200: S.CanalAtualizado }, erros: ['VERSAO_ALTERADA'],
    corpo: z.strictObject({ ligado: z.boolean(), versao: Versao })
  }),
  rota({
    m: 'PATCH', p: '/admin/config/:nome', papel: 'A', reauth: true, params: z.strictObject({ nome: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/) }), saidas: { 200: S.ConfigAtualizada }, erros: ['VERSAO_ALTERADA'],
    corpo: z.strictObject({ valor: z.json(), versao: Versao }),
    nota: 'Nomes e valores de configuração (inclusive limites) ficam fora do contrato'
  }),
  rota({ m: 'POST', p: '/interno/tick', papel: 'I', cab: ASSINADO, corpo: z.strictObject({ lote: z.number().int().min(1).max(5) }), saidas: { 200: S.ContagensTick } }),
  rota({ m: 'POST', p: '/interno/backup/iniciar', papel: 'I', cab: ASSINADO, corpo: z.strictObject({ modo: z.enum(['completo', 'diario', 'limpeza']) }), saidas: { 200: S.PlanoBackup }, erros: ['CONFLITO', 'LIMITE_ATINGIDO'] }),
  rota({ m: 'POST', p: '/interno/backup/diario', papel: 'I', cab: ASSINADO, corpo: z.strictObject({ execucao_id: Id, cursor: Cursor.optional() }), saidas: { 200: S.LinhasDiario }, erros: ['CONFLITO', 'NAO_ENCONTRADO'] }),
  rota({ m: 'POST', p: '/interno/backup/objetos', papel: 'I', cab: ASSINADO, corpo: z.strictObject({ execucao_id: Id, ids: z.array(Id).min(1).max(100) }), saidas: { 200: S.ObjetosBackup }, erros: ['CONFLITO', 'NAO_ENCONTRADO'] }),
  rota({ m: 'POST', p: '/interno/backup/concluir', papel: 'I', cab: ASSINADO, corpo: z.strictObject({ execucao_id: Id, hash_remoto: z.string().regex(/^[0-9a-f]{64}$/) }), saidas: { 200: S.BackupConcluido }, erros: ['CONFLITO', 'NAO_ENCONTRADO'] })
];
