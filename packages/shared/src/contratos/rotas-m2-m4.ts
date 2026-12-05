/**
 * M2 (IA por foto) definido em 05/12/2026; M3 e M4 ainda ESQUELETOS (plano 10.2). NÃO congelados. Servem para o frontend e os lotes futuros
 * enxergarem o formato provável; podem mudar sem subir CONTRATO_VERSAO. Sem exemplos obrigatórios.
 */
import { z } from 'zod';
import { Id, Instante, VersaoTexto } from './base';
import { Aceito, CampoIa, Canal, Conservacao, EstadoCanal, TipoPeca } from './esquemas';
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
/** Sugestão já filtrada (A56: lista branca de `@balcao/shared/dominio` filtrarSugestaoIa). Caixa [ymin,xmin,ymax,xmax] de 0 a 1000 (A61). */
export const SugestaoIaS = z.strictObject({
  tipo: TipoPeca.optional(),
  titulo: z.string().min(1).max(120).optional(),
  campos: z.strictObject({
    pais: z.string().min(1).max(60).optional(), periodo: z.string().min(1).max(60).optional(), denominacao: z.string().min(1).max(80).optional(),
    ano: z.number().int().min(1).max(2100).optional(), material: z.string().min(1).max(60).optional()
  }),
  conservacao: Conservacao.optional(),
  pecas: z.array(z.strictObject({
    n: z.number().int().min(1).max(20), descricao: z.string().min(1).max(120),
    caixa: z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000)]).nullable()
  })).max(20)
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
  rota({ marco: 'M3', m: 'GET', p: '/alertas', papel: 'U', saidas: { 200: Lista(20) } }),
  rota({ marco: 'M3', m: 'POST', p: '/alertas', papel: 'U', corpo: z.strictObject({ filtros: Json, canais: z.array(z.enum(['site', 'whatsapp'])).min(1).max(2) }), saidas: { 201: Json }, erros: ['LIMITE_ATINGIDO'] }),
  rota({ marco: 'M3', m: 'DELETE', p: '/alertas/:id', papel: 'U', params: IdParam, saidas: { 204: Nada } }),
  rota({ marco: 'M3', m: 'POST', p: '/conta/whatsapp/codigo', papel: 'U', saidas: { 200: z.strictObject({ codigo: z.string().regex(/^\d{6}$/), expira_em: Instante }) }, erros: ['LIMITE_ATINGIDO'] }),
  rota({ marco: 'M3', m: 'DELETE', p: '/conta/whatsapp', papel: 'U', saidas: { 204: Nada } }),
  rota({ marco: 'M3', m: 'GET', p: '/admin/grupos', papel: 'A', saidas: { 200: Lista(100) } }),
  rota({ marco: 'M3', m: 'POST', p: '/admin/grupos', papel: 'A', corpo: z.strictObject({ texto_versao: VersaoTexto, prova_autorizacao: z.string().min(5).max(500) }), saidas: { 201: Json } }),
  rota({ marco: 'M3', m: 'DELETE', p: '/admin/grupos/:id', papel: 'A', params: IdParam, saidas: { 204: Nada } }),
  rota({ marco: 'M3', m: 'POST', p: '/admin/whatsapp/chip', papel: 'A', reauth: true, corpo: z.strictObject({ confirmacao: z.literal(true) }), saidas: { 200: Aceito } }),
  rota({ marco: 'M3', m: 'GET', p: '/admin/whatsapp/qr', papel: 'A', reauth: true, saidas: { 200: z.strictObject({ qr: z.string().max(4000), expira_em: Instante }) } }),
  rota({ marco: 'M3', m: 'POST', p: '/interno/robo/eventos', papel: 'I', cab: Assinado, corpo: Json, saidas: { 200: Aceito, 202: Aceito } }),
  rota({ marco: 'M3', m: 'POST', p: '/interno/robo/jobs/reservar', papel: 'I', cab: Assinado, saidas: { 200: z.strictObject({ job: z.string().max(40).nullable() }) } }),
  rota({ marco: 'M4', m: 'GET', p: '/referencias-preco', papel: 'V', publica: true, query: z.strictObject({ tipo: TipoPeca, denominacao: z.string().max(60), ano: z.coerce.number().int().min(1000).max(2100), conservacao: z.string().max(10) }), saidas: { 200: z.strictObject({ suficiente: z.boolean(), n: z.number().int().min(0) }) } }),
  rota({ marco: 'M4', m: 'PATCH', p: '/admin/canais/facebook', papel: 'A', reauth: true, corpo: z.strictObject({ ligado: z.boolean() }), saidas: { 200: z.strictObject({ nome: Canal, estado: EstadoCanal }) } })
];
