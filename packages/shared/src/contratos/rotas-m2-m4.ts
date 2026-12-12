/**
 * M2 (IA por foto) definido em 05/12/2026; M3 e M4 ainda ESQUELETOS (plano 10.2). NÃO congelados. Servem para o frontend e os lotes futuros
 * enxergarem o formato provável; podem mudar sem subir CONTRATO_VERSAO. Sem exemplos obrigatórios.
 */
import { z } from 'zod';
import { Id, Instante, VersaoTexto } from './base';
import { Aceito, CampoIa, CartaoAnuncio, FiltrosAlertaBase, SugestaoIaS, TipoPeca } from './esquemas';
import { rota, type Rota } from './rota';
import { FOTO_MAX_BYTES, TIPOS_FOTO } from './rotas-m1';

/** O que a VM manda no lugar de texto (o BFF responde com educação; nada disso é guardado). */
export const MIDIAS_ROBO = ['video', 'audio', 'documento', 'outro', 'imagem_grande', 'imagem_falhou', 'fotos_inicio', 'fotos_fim'] as const;
/** Foto do robô em base64: 8 MiB decodificados (o mesmo teto do POST /fotos) = 4 * ceil(8 MiB / 3) caracteres. */
export const FOTO_ROBO_B64_MAX = 4 * Math.ceil(FOTO_MAX_BYTES / 3);

const IdParam = z.strictObject({ id: Id });
const Indisponivel = z.strictObject({ disponivel: z.literal(false), motivo: z.string().max(200) });
const Assinado = z.object({ 'x-balcao-assinatura': z.string().min(20).max(200) });
const Nada = z.null();
const CorpoIa = z.strictObject({ foto_id: Id, consentimento_versao: VersaoTexto });
const NaoSabe = z.array(z.string().min(1).max(120)).min(1).max(8);
const Restantes = z.number().int().min(0).max(1000);
/** Filtros de um alerta: os mesmos da busca (sem cursor e limite). Pelo menos um preenchido. */
export const FiltrosAlerta = FiltrosAlertaBase
  .refine((f) => Object.keys(f).length > 0, 'Escolha ao menos um filtro.');
const SituacaoWhatsapp = z.strictObject({
  vinculado: z.boolean(), vinculado_em: Instante.nullable(), alertas: z.boolean(), catalogo: z.boolean(), canal_ligado: z.boolean(),
  robo_numero: z.string().regex(/^\d{10,15}$/).nullable()
});
export const AlertaS = z.strictObject({ id: Id, filtros: z.record(z.string(), z.json()), resumo: z.string().max(300), canais: z.array(z.enum(['site', 'whatsapp'])).min(1).max(2), ativo: z.boolean(), criado_em: Instante });
const ListaAlertas = z.strictObject({ itens: z.array(AlertaS).max(50), maximo: z.number().int().min(1).max(100), whatsapp: SituacaoWhatsapp });
const AdminWhatsapp = z.strictObject({
  conexao: z.enum(['desligado', 'aguardando_qr', 'conectado', 'desconectado', 'banido']), atualizado_em: Instante.nullable(), qr: z.string().max(4000).nullable(), qr_expira_em: Instante.nullable(),
  chip_confirmado_em: Instante.nullable(), ligado: z.boolean(), estado: z.enum(['desligado', 'ok', 'degradado']),
  fila: z.strictObject({ pendentes: z.number().int().min(0), enviados_hora: z.number().int().min(0), enviados_dia: z.number().int().min(0), falhas_dia: z.number().int().min(0), por_hora: z.number().int().min(0), por_dia: z.number().int().min(0) }),
  contatos: z.number().int().min(0), vinculados: z.number().int().min(0)
});
/** 0510: faixa de mercado estimada (leilões de 2026 e o metal do dia). `alto` nulo = só o piso do metal. Nunca avaliação. */
export const EstimativaMercado = z.strictObject({
  baixo_centavos: z.number().int().min(1), alto_centavos: z.number().int().min(1).nullable(),
  metal_centavos: z.number().int().min(1).nullable(), metal: z.enum(['prata', 'ouro']).nullable()
});
const ReferenciaPreco = z.strictObject({
  estimativa: EstimativaMercado.nullable(),
  suficiente: z.boolean(), n: z.number().int().min(0), minimo: z.number().int().min(1),
  menor_centavos: z.number().int().min(0).optional(), maior_centavos: z.number().int().min(0).optional(), medio_centavos: z.number().int().min(0).optional(),
  de: Instante.optional(), ate: Instante.optional()
});
const ItemCatalogo = z.strictObject({
  codigo: z.string().regex(/^#NUM-\d+$/), titulo: z.string().max(120), tipo: TipoPeca, preco_centavos: z.number().int().nullable(), preco_formatado: z.string().max(40),
  replica: z.boolean(), uf: z.string().regex(/^[A-Z]{2}$/), aprovado_em: Instante,
  foto: z.strictObject({ id: Id, alt: z.string().max(180), largura: z.number().int().min(1), altura: z.number().int().min(1), url: z.string().max(600) }).nullable()
});
const CatalogoHoje = z.strictObject({ gerado_em: Instante, itens: z.array(ItemCatalogo).min(1).max(60) });
const SituacaoFacebook = z.strictObject({ consentido: z.boolean(), consentido_em: Instante.nullable(), canal_ligado: z.boolean(), publicados: z.number().int().min(0), pagina_url: z.string().max(200).nullable() });
const AdminFacebook = z.strictObject({
  configurado: z.boolean(), pagina_url: z.string().max(200).nullable(), ligado: z.boolean(), estado: z.enum(['desligado', 'ok', 'degradado']), erro_codigo: z.string().max(40).nullable(),
  ultima_checagem: Instante.nullable(), versao: z.number().int().min(1),
  fila: z.strictObject({ publicar: z.number().int().min(0), publicados: z.number().int().min(0), retirar: z.number().int().min(0), retirar_com_falha: z.number().int().min(0), descartados_7d: z.number().int().min(0), publicados_24h: z.number().int().min(0) }),
  consentimentos: z.number().int().min(0),
  vitrine: z.strictObject({ semana: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), estado: z.enum(['publicar', 'publicado', 'retirado', 'falhou']), itens: z.number().int().min(0), publicado_em: Instante.nullable(), erro_codigo: z.string().max(40).nullable() }).nullable(),
  comentarios: z.strictObject({ erro_codigo: z.string().max(40).nullable(), ok_em: Instante.nullable(), respondidos_7d: z.number().int().min(0) }).nullable(),
  verificacao: z.strictObject({ ok: z.boolean(), codigo: z.string().max(40).nullable(), pagina_nome: z.string().max(120).nullable() }).optional()
});
/** Radar de Garimpo (0460): o que fez o anúncio entrar. Sempre "indício, confira". */
/** Com o que o preço foi comparado: 5 ou mais vendas daqui, a faixa de mercado estimada ou o valor do metal (0510). */
const BaseGarimpo = z.enum(['vendas', 'estimativa', 'metal']);
const SinalGarimpo = z.strictObject({ variante: z.string().min(3).max(160).nullable(), abaixo_percentual: z.number().int().min(10).max(100).nullable(), base: BaseGarimpo.nullable() });
export const CartaoGarimpo = CartaoAnuncio.extend({ garimpo: SinalGarimpo });
const Caixa = z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000)]).nullable();
export const GarimpoAnuncio = z.strictObject({
  indicio: z.strictObject({ texto: z.string().min(3).max(160), foto_id: Id, ordem: z.number().int().min(0).max(19), caixa: Caixa }).nullable(),
  abaixo: z.strictObject({ base: BaseGarimpo, medio_centavos: z.number().int().min(1), n: z.number().int().min(0), percentual: z.number().int().min(10).max(100) }).nullable(),
  mercado: EstimativaMercado.nullable()
});
/** Indício da IA no anúncio do próprio vendedor: ele decide se mostra aos compradores (F7). */
export const IndicioDono = z.strictObject({ indicio: GarimpoAnuncio.shape.indicio, mostrar: z.boolean() });
/** Meu Álbum (0460): peças que faltam na coleção. */
export const ItemAlbum = z.strictObject({ id: Id, texto: z.string().min(2).max(80), criado_em: Instante });
export const ListaAlbum = z.strictObject({ itens: z.array(ItemAlbum).max(200), maximo: z.number().int().min(1).max(1000) });
/** 0470 (07/12/2026): pessoas cadastradas, só para o admin. Sem e-mail nem telefone (saem um por vez, com motivo e registro). */
const Contagem = z.number().int().min(0);
export const PessoaAdmin = z.strictObject({
  id: Id, nome: z.string().min(1).max(60), uf: z.string().length(2), cidade: z.string().max(80).nullable(),
  estado: z.enum(['ativa', 'suspensa', 'banida', 'carencia']), versao: z.number().int().min(1), criada_em: Instante,
  email_confirmado: z.boolean(), papeis: z.array(z.enum(['moderador', 'admin'])).max(2),
  anuncios_ativos: Contagem, anuncios_total: Contagem, vendas_confirmadas: Contagem, denuncias_abertas: Contagem, denuncias_procedentes: Contagem,
  sancao: z.strictObject({ id: Id, tipo: z.enum(['suspensao', 'banimento']), motivo: z.string().max(200), fim: Instante.nullable() }).nullable(),
  whatsapp: z.boolean(), facebook: z.boolean(), tem_email: z.boolean(), tem_telefone: z.boolean(), ultimo_acesso: Instante.nullable()
});
/** 0490 (07/12/2026): lista de espera dos planos (ainda não cobrados) e o uso medido de hora em hora, para o admin. */
export const ListaEspera = z.strictObject({ vendedor: z.boolean(), radar: z.boolean(), desde: Instante.nullable() });
export const AdminPlanos = z.strictObject({
  lista: z.strictObject({ total: z.number().int().min(0), vendedor: z.number().int().min(0), radar: z.number().int().min(0) }),
  uso: z.array(z.strictObject({
    recurso: z.enum(['arquivos', 'banco', 'robo', 'ia', 'contas']), percentual: z.number().min(0).nullable(), faixa: z.union([z.literal(0), z.literal(50), z.literal(70), z.literal(90)]),
    medido_em: Instante.nullable(), avisado_em: Instante.nullable()
  })).max(5),
  aviso_whatsapp: z.boolean()
});
export const ListaPessoasAdmin = z.strictObject({
  itens: z.array(PessoaAdmin).max(100),
  totais: z.strictObject({ ativa: Contagem, suspensa: Contagem, banida: Contagem, novas_7d: Contagem })
});
export const DadoPessoaAdmin = z.strictObject({ dado: z.enum(['email', 'telefone']), valor: z.string().min(3).max(254), restantes_hoje: Contagem });
export const ROTAS_M2_M4: Rota[] = [
  rota({
    marco: 'M2', m: 'POST', p: '/ia/anuncio', papel: 'U', ativo: true, corpo: CorpoIa, erros: ['LIMITE_ATINGIDO', 'NAO_ENCONTRADO', 'CONSENTIMENTO_NECESSARIO'],
    saidas: { 200: z.union([Indisponivel, z.strictObject({ disponivel: z.literal(true), sugestao: SugestaoIaS, rotulo: z.string().max(80), nao_sabe: NaoSabe, usos_restantes: Restantes })]) },
    nota: 'A51: qualquer falha da IA (sem chave, canal desligado, cota, timeout, JSON inválido) = 200 {disponivel:false}; nunca 500.'
  }),
  rota({
    marco: 'M2', m: 'POST', p: '/ia/busca', papel: 'U', corpo: CorpoIa, erros: ['LIMITE_ATINGIDO', 'NAO_ENCONTRADO', 'CONSENTIMENTO_NECESSARIO'],
    saidas: { 200: z.union([Indisponivel, z.strictObject({ disponivel: z.literal(true), termos: z.array(z.string().min(1).max(60)).min(1).max(10), rotulo: z.string().max(80), nao_sabe: NaoSabe, usos_restantes: Restantes })]) }
  }),
  rota({
    marco: 'M2', m: 'PUT', p: '/meus-anuncios/:id/conferencia-ia', papel: 'D', ativo: true, params: IdParam,
    corpo: z.strictObject({ campos: z.array(CampoIa).max(8), conferido: z.literal(true), versao: z.number().int().min(1) }),
    saidas: { 200: Aceito }, erros: ['VERSAO_ALTERADA'],
    nota: 'A55: com sugestão da IA guardada para alguma foto do anúncio, enviar à moderação sem esta conferência dá 422 VALIDACAO_INCOMPLETA (campos.conferencia_ia).'
  }),
  // M3 (alertas e robô do WhatsApp), definido em 06/12/2026.
  rota({ marco: 'M3', m: 'GET', p: '/alertas', papel: 'U', saidas: { 200: ListaAlertas } }),
  rota({ marco: 'M3', m: 'POST', p: '/alertas', papel: 'U', corpo: z.strictObject({ filtros: FiltrosAlerta, canais: z.array(z.enum(['site', 'whatsapp'])).min(1).max(2) }), saidas: { 201: AlertaS }, erros: ['LIMITE_ATINGIDO', 'CONSENTIMENTO_NECESSARIO'] }),
  rota({ marco: 'M3', m: 'DELETE', p: '/alertas/:id', papel: 'U', params: IdParam, saidas: { 204: Nada }, erros: ['NAO_ENCONTRADO'] }),
  rota({ marco: 'M3', m: 'GET', p: '/conta/whatsapp', papel: 'U', saidas: { 200: SituacaoWhatsapp } }),
  rota({ marco: 'M3', m: 'POST', p: '/conta/whatsapp/codigo', papel: 'U', ativo: true, saidas: { 200: z.strictObject({ codigo: z.string().regex(/^\d{6}$/), expira_em: Instante, link: z.string().url().max(300).nullable() }) }, erros: ['LIMITE_ATINGIDO'] }),
  rota({ marco: 'M3', m: 'DELETE', p: '/conta/whatsapp', papel: 'U', saidas: { 204: Nada } }),
  rota({ marco: 'M3', m: 'GET', p: '/admin/whatsapp', papel: 'A', saidas: { 200: AdminWhatsapp } }),
  rota({ marco: 'M3', m: 'GET', p: '/admin/whatsapp/qr', papel: 'A', reauth: true, saidas: { 200: AdminWhatsapp } }),
  rota({ marco: 'M3', m: 'POST', p: '/admin/whatsapp/chip', papel: 'A', reauth: true, corpo: z.strictObject({ confirmacao: z.literal(true) }), saidas: { 200: AdminWhatsapp } }),
  rota({
    marco: 'M3', m: 'POST', p: '/interno/robo/mensagem', papel: 'I', cab: Assinado,
    corpo: z.strictObject({
      mensagem_id: z.string().min(1).max(128), de: z.string().regex(/^\d{10,15}$/), texto: z.string().max(2000),
      midia: z.enum(MIDIAS_ROBO).optional()
    }),
    saidas: { 200: Aceito }, nota: 'A VM manda cada mensagem recebida; o BFF cifra o número, decide a resposta (menu) e põe na fila. `midia`: o que veio no lugar de texto (vídeo, áudio, documento, imagem grande demais ou que não baixou).'
  }),
  rota({
    marco: 'M3', m: 'POST', p: '/interno/robo/foto', papel: 'I', cab: Assinado,
    corpo: z.strictObject({
      mensagem_id: z.string().min(1).max(128), de: z.string().regex(/^\d{10,15}$/), tipo: z.enum(TIPOS_FOTO),
      imagem_b64: z.string().min(4).max(FOTO_ROBO_B64_MAX).regex(/^[A-Za-z0-9+/]+={0,2}$/)
    }),
    saidas: { 200: Aceito }, nota: 'Foto do "anunciar pelo WhatsApp" (opção 6). Até 8 MiB depois de decodificada; segue o mesmo caminho do POST /fotos com uma sessão curta da conta vinculada (0430).'
  }),
  rota({
    marco: 'M3', m: 'POST', p: '/interno/robo/reservar', papel: 'I', cab: Assinado, corpo: z.strictObject({ executor: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/) }),
    saidas: { 200: z.strictObject({ job: z.strictObject({ id: z.number().int().min(1), para: z.string().regex(/^\d{10,15}$/), texto: z.string().min(1).max(2000), opcoes: z.array(z.string().min(1).max(100)).min(2).max(12).optional() }).nullable(), espera_s: z.number().int().min(0).max(3600) }) }
  }),
  rota({
    marco: 'M3', m: 'POST', p: '/interno/robo/resultado', papel: 'I', cab: Assinado,
    corpo: z.strictObject({ id: z.number().int().min(1), executor: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/), resultado: z.enum(['enviado', 'falhou', 'incerto']), codigo: z.string().regex(/^[A-Z0-9_]{1,40}$/).optional() }),
    saidas: { 200: Aceito }
  }),
  rota({
    marco: 'M3', m: 'POST', p: '/interno/robo/estado', papel: 'I', cab: Assinado,
    corpo: z.strictObject({ estado: z.enum(['aguardando_qr', 'conectado', 'desconectado', 'banido']), qr: z.string().min(10).max(4000).optional() }),
    saidas: { 200: Aceito }
  }),
  // M4: referência de preços (6.6, A94). Abaixo de 5 amostras só a contagem; nunca "preço justo".
  rota({
    marco: 'M4', m: 'GET', p: '/referencias-preco', papel: 'V', publica: true,
    query: z.strictObject({ tipo: TipoPeca, denominacao: z.string().trim().min(1).max(60), ano: z.coerce.number().int().min(1).max(2100), conservacao: z.enum(['FDC', 'SOB', 'MBC', 'BC', 'R']),
      pais: z.string().trim().min(1).max(60).optional(), titulo: z.string().trim().min(1).max(160).optional() }),
    saidas: { 200: ReferenciaPreco }
  }),
  // M4: catálogo do dia (A92): anúncios aprovados nas últimas 24 h, sem contato; 404 sem novidade.
  rota({ marco: 'M4', m: 'GET', p: '/catalogos/hoje', papel: 'V', publica: true, saidas: { 200: CatalogoHoje }, erros: ['NAO_ENCONTRADO'] }),
  // M4: página do Facebook (F11): consentimento do vendedor, painel e verificação da página (A90).
  rota({ marco: 'M4', m: 'GET', p: '/conta/facebook', papel: 'U', saidas: { 200: SituacaoFacebook } }),
  rota({ marco: 'M4', m: 'PUT', p: '/conta/facebook', papel: 'U', corpo: z.strictObject({ consentir: z.boolean(), versao: z.string().regex(/^fb-\d{4}-\d{2}-\d{2}$/).optional() }).refine((c) => !c.consentir || c.versao !== undefined, 'Falta a versão do texto.'), saidas: { 200: SituacaoFacebook } }),
  rota({ marco: 'M4', m: 'GET', p: '/admin/facebook', papel: 'A', saidas: { 200: AdminFacebook } }),
  rota({ marco: 'M4', m: 'POST', p: '/admin/facebook/verificar', papel: 'A', reauth: true, corpo: z.strictObject({}), saidas: { 200: AdminFacebook } }),
  // 0460 (07/12/2026): Radar de Garimpo e Meu Álbum.
  rota({
    marco: 'M4', m: 'GET', p: '/garimpo', papel: 'V', publica: true, query: z.strictObject({ limite: z.coerce.number().int().min(1).max(60).optional() }),
    saidas: { 200: z.strictObject({ itens: z.array(CartaoGarimpo).max(60) }) }, nota: 'Indício de variante da IA ou preço bem abaixo das vendas, da estimativa ou do metal. Sempre "indício, confira".'
  }),
  rota({ marco: 'M4', m: 'GET', p: '/anuncios/:codigo/garimpo', papel: 'V', publica: true, params: z.strictObject({ codigo: z.string().regex(/^NUM-\d{4,9}$/) }), saidas: { 200: GarimpoAnuncio } }),
  rota({ marco: 'M4', m: 'GET', p: '/meus-anuncios/:id/indicio', papel: 'D', params: IdParam, saidas: { 200: IndicioDono }, erros: ['NAO_ENCONTRADO'] }),
  rota({ marco: 'M4', m: 'PUT', p: '/meus-anuncios/:id/indicio', papel: 'D', params: IdParam, corpo: z.strictObject({ mostrar: z.boolean() }), saidas: { 200: IndicioDono }, erros: ['NAO_ENCONTRADO'] }),
  rota({ marco: 'M4', m: 'GET', p: '/album', papel: 'U', saidas: { 200: ListaAlbum } }),
  rota({ marco: 'M4', m: 'POST', p: '/album', papel: 'U', corpo: z.strictObject({ texto: z.string().trim().min(2).max(80) }), saidas: { 201: ListaAlbum }, erros: ['LIMITE_ATINGIDO'] }),
  rota({ marco: 'M4', m: 'DELETE', p: '/album/:id', papel: 'U', params: IdParam, saidas: { 200: ListaAlbum }, erros: ['NAO_ENCONTRADO'] }),
  // 0470 (07/12/2026): pessoas cadastradas (admin). Remover = sanção que já existe (POST /moderacao/contas/:id/sancoes).
  rota({
    marco: 'M4', m: 'GET', p: '/admin/contas', papel: 'A',
    query: z.strictObject({ busca: z.string().trim().min(2).max(60).optional(), estado: z.enum(['ativa', 'suspensa', 'banida']).optional(), limite: z.coerce.number().int().min(1).max(100).optional() }),
    saidas: { 200: ListaPessoasAdmin }
  }),
  rota({
    marco: 'M4', m: 'POST', p: '/admin/contas/:id/dado', papel: 'A', reauth: true, params: IdParam,
    corpo: z.strictObject({ dado: z.enum(['email', 'telefone']), motivo: z.string().trim().min(5).max(500) }),
    saidas: { 200: DadoPessoaAdmin }, erros: ['NAO_ENCONTRADO', 'LIMITE_ATINGIDO', 'REAUTENTICACAO_INCOMPLETA'],
    nota: 'Um dado de uma conta por vez; no-store, auditado e no mesmo limite diário do pedido da moderação'
  }),
  // 0490 (07/12/2026): página /planos (lista de espera) e o quadro "Planos e uso" do /admin.
  rota({ marco: 'M4', m: 'GET', p: '/planos/lista', papel: 'U', saidas: { 200: ListaEspera } }),
  rota({ marco: 'M4', m: 'PUT', p: '/planos/lista', papel: 'U', corpo: z.strictObject({ vendedor: z.boolean(), radar: z.boolean() }), saidas: { 200: ListaEspera } }),
  rota({ marco: 'M4', m: 'GET', p: '/admin/planos', papel: 'A', saidas: { 200: AdminPlanos } })
];
