/**
 * M2 (IA por foto) definido em 05/12/2026; M3 e M4 ainda ESQUELETOS (plano 10.2). NÃO congelados. Servem para o frontend e os lotes futuros
 * enxergarem o formato provável; podem mudar sem subir CONTRATO_VERSAO. Sem exemplos obrigatórios.
 */
import { z } from 'zod';
import { Id, Instante, VersaoTexto } from './base';
import { Aceito, CampoIa, Canal, EstadoCanal, SugestaoIaS, TipoPeca } from './esquemas';
import { rota, type Rota } from './rota';

const IdParam = z.strictObject({ id: Id });
const Indisponivel = z.strictObject({ disponivel: z.literal(false), motivo: z.string().max(200) });
const Json = z.record(z.string(), z.json());
const Assinado = z.object({ 'x-balcao-assinatura': z.string().min(20).max(200) });
const Nada = z.null();
const Lista = (max: number) => z.strictObject({ itens: z.array(Json).max(max) });
const CorpoIa = z.strictObject({ foto_id: Id, consentimento_versao: VersaoTexto });
const NaoSabe = z.array(z.string().min(1).max(120)).min(1).max(8);
const Restantes = z.number().int().min(0).max(1000);
/** Filtros de um alerta: os mesmos da busca (sem cursor e limite). Pelo menos um preenchido. */
export const FiltrosAlerta = z
  .strictObject({
    q: z.string().trim().min(2).max(100).optional(), tipo: TipoPeca.optional(), pais: z.string().trim().min(2).max(60).optional(),
    material: z.string().trim().min(2).max(60).optional(), conservacao: z.string().max(10).optional(), uf: z.string().regex(/^[A-Z]{2}$/).optional(),
    categoria: z.enum(['peca_avulsa', 'lote_colecao', 'lote']).optional(), preco_min: z.number().int().min(0).optional(), preco_max: z.number().int().min(0).optional(),
    ano_min: z.number().int().min(1).max(2100).optional(), ano_max: z.number().int().min(1).max(2100).optional()
  })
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
    corpo: z.strictObject({ mensagem_id: z.string().min(1).max(128), de: z.string().regex(/^\d{10,15}$/), texto: z.string().max(2000) }),
    saidas: { 200: Aceito }, nota: 'A VM manda cada mensagem recebida; o BFF cifra o número, decide a resposta (menu) e põe na fila.'
  }),
  rota({
    marco: 'M3', m: 'POST', p: '/interno/robo/reservar', papel: 'I', cab: Assinado, corpo: z.strictObject({ executor: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/) }),
    saidas: { 200: z.strictObject({ job: z.strictObject({ id: z.number().int().min(1), para: z.string().regex(/^\d{10,15}$/), texto: z.string().min(1).max(2000) }).nullable(), espera_s: z.number().int().min(0).max(3600) }) }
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
  rota({ marco: 'M4', m: 'GET', p: '/referencias-preco', papel: 'V', publica: true, query: z.strictObject({ tipo: TipoPeca, denominacao: z.string().max(60), ano: z.coerce.number().int().min(1000).max(2100), conservacao: z.string().max(10) }), saidas: { 200: z.strictObject({ suficiente: z.boolean(), n: z.number().int().min(0) }) } }),
  rota({ marco: 'M4', m: 'PATCH', p: '/admin/canais/facebook', papel: 'A', reauth: true, corpo: z.strictObject({ ligado: z.boolean() }), saidas: { 200: z.strictObject({ nome: Canal, estado: EstadoCanal }) } })
];
