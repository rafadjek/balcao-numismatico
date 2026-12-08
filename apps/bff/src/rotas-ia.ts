/**
 * Rotas da IA por foto (M2, F7, A51 a A63): POST /api/ia/anuncio, POST /api/ia/busca e PUT /api/meus-anuncios/:id/conferencia-ia.
 * Ordem: contrato → reserva no banco (consentimento, foto própria, canal, limites) → foto 480 do bucket (sem metadados, A53) →
 * IA com 10 s NO TOTAL e até 2 respostas inválidas (A54) → lista branca (A56/A60) → conclusão da reserva.
 * Qualquer falha da IA = 200 {disponivel:false} (A51), nunca 500; a reserva vira "falhou" (chegou à IA: conta no teto global e nas 20 falhas da conta) ou "nao_enviado" (não conta).
 * Nada aqui registra a imagem, a resposta da IA ou a chave: o log só leva o evento e o tipo.
 */
import type { Hono } from 'hono';
import { Aceito, CODIGOS_ERRO, ROTAS_M2_M4, type CodigoErro } from '@balcao/shared/contratos';
import {
  IA_CONSENTIMENTO_VERSAO, IA_MSG_INDISPONIVEL, IA_MSG_LIMITE, IA_NAO_SABE, IA_ROTULO, IA_TEMPO_ROBO_MS, IA_TEMPO_TOTAL_MS, IA_TENTATIVAS, filtrarSugestaoIa, filtrarTermosIa
} from '@balcao/shared/dominio';
import type { z } from 'zod';
import type { Config, Env } from './config.ts';
import { bytes, sha256Hex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import { criarIaGemini, webpSemMetadados } from './ia-gemini.ts';
import { ipHmac } from './ip.ts';
import type { ArmazenamentoPort, Banco, FuncaoRpc, IaPort, PedidoIa, RespostaRpc } from './portas.ts';
import { lerCookie } from './rotas-contas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DepsIa {
  banco: Banco;
  ipConfiavel: IpConfiavel;
  log: (e: Record<string, unknown>) => void;
  armazenamento?: ArmazenamentoPort;
  /** Porta fixa (testes). Sem ela, o adaptador real do Gemini é montado a partir da configuração (GOOGLE_GEMINI_API_KEY). */
  ia?: IaPort;
}

const MSG: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.', VALIDACAO: 'Dados inválidos. Confira os campos.', NAO_ENCONTRADO: 'Não encontrado.',
  INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.', VERSAO_ALTERADA: 'O anúncio mudou. Recarregue e tente de novo.',
  CONSENTIMENTO_NECESSARIO: 'Para usar a identificação por foto, leia e aceite o aviso da IA.',
  CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.', CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.',
  TRANSICAO_INVALIDA: 'Esta ação não vale para o estado atual do anúncio.',
  CSRF_INVALIDO: 'Não foi possível confirmar a requisição.'
};
const rotaDe = (id: string) => {
  const r = ROTAS_M2_M4.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Chama a IA dentro do tempo total; resposta inválida (ou que não sobra nada na lista branca) tenta de novo, até IA_TENTATIVAS.
 * `enviado` = alguma tentativa chegou a sair para a IA (0241: só isso conta no teto global e no limite de falhas da conta).
 */
async function perguntar(ia: IaPort, imagem: Uint8Array | Uint8Array[], tipo: PedidoIa): Promise<{ valor: unknown } | { tecnica: boolean; enviado: boolean }> {
  const sinal = AbortSignal.timeout(tipo === 'anuncio_texto' ? IA_TEMPO_ROBO_MS : IA_TEMPO_TOTAL_MS);
  let enviado = false;
  for (let i = 0; i < IA_TENTATIVAS; i++) {
    if (sinal.aborted) return { tecnica: true, enviado };
    const x = await ia.identificar(imagem, tipo, sinal).catch((): { tipo: 'indisponivel'; tecnica: boolean } => ({ tipo: 'indisponivel', tecnica: true }));
    if (x.tipo === 'nao_enviado') return { tecnica: false, enviado };
    enviado = true;
    if (x.tipo === 'indisponivel') return { tecnica: x.tecnica, enviado };
    if (x.tipo === 'ok') {
      const v = tipo === 'busca' ? filtrarTermosIa(x.dados) : filtrarSugestaoIa(x.dados, { texto: tipo === 'anuncio_texto' });
      if (v) return { valor: v };
    }
  }
  return { tecnica: false, enviado };
}

/** Porta da IA: a dos testes, ou a do Gemini montada uma vez por chave. null = sem chave (indisponível). */
export function criarPortaIa(fixa?: IaPort): (cfg: Config) => IaPort | null {
  let real: { chave: string; porta: IaPort } | null = null;
  return (cfg) => {
    if (fixa) return fixa;
    if (!cfg.ia) return null;
    if (real?.chave !== cfg.ia.chave) real = { chave: cfg.ia.chave, porta: criarIaGemini(cfg.ia) };
    return real.porta;
  };
}

export type ResultadoIdentificar =
  | { tipo: 'erro'; resposta: RespostaRpc }
  | { tipo: 'indisponivel' }
  | { tipo: 'ok'; valor: unknown; restantes: number };

/**
 * Identificação por foto (rota do site e robô do WhatsApp): reserva no banco (consentimento, foto própria, canal, limites) → foto 480
 * do bucket (sem metadados, A53) → IA (10 s no total) → lista branca → conclusão. 'erro' = o banco recusou a reserva (consentimento,
 * limite, foto alheia): quem chama decide. Qualquer falha da IA = 'indisponivel' (A51), nunca exceção.
 */
export async function identificarComIa(
  d: { banco: Banco; log: (e: Record<string, unknown>) => void; armazenamento?: ArmazenamentoPort | undefined; portaIa: (cfg: Config) => IaPort | null },
  cfg: Config, hash: string, ctx: Record<string, unknown>, tipo: 'anuncio' | 'busca', fotoId: string, consentimentoVersao: string,
  /**
   * Robô do WhatsApp: as outras fotos do mesmo anúncio (ids que o próprio BFF gravou na conversa da conta; lista vazia = só a 1ª). Com elas, a IA olha todas
   * num pedido só e escreve o texto do anúncio ('anuncio_texto'). A reserva (consentimento, dono, limites) é pela 1ª foto: um uso só.
   */
  outrasFotos?: string[]
): Promise<ResultadoIdentificar> {
  let r: RespostaRpc;
  try { r = await d.banco.chamar('ia_reservar', hash, ctx, { tipo, foto_id: fotoId, consentimento_versao: consentimentoVersao }); } catch {
    d.log({ evento: 'banco_indisponivel', fn: 'ia_reservar' });
    throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
  }
  if (r.status !== 200) return { tipo: 'erro', resposta: r };
  if (r.corpo.disponivel !== true || typeof r.corpo.reserva_id !== 'string') return { tipo: 'indisponivel' };
  const reserva = r.corpo.reserva_id;
  // 0241: 'nao_enviado' (nada saiu para a IA) não conta em limite nenhum; 'falhou' (chegou à IA) conta no teto global e nas falhas da conta.
  const falhou = async (tecnica: boolean, motivo: string, enviado = true): Promise<ResultadoIdentificar> => {
    d.log({ evento: 'ia_indisponivel', tipo, motivo });
    const fim = enviado ? { resultado: 'falhou', falha_tecnica: tecnica } : { resultado: 'nao_enviado' };
    try { await d.banco.chamar('ia_concluir', hash, ctx, { reserva_id: reserva, ...fim }); } catch { /* a reserva aberta segue contando no teto global */ }
    return { tipo: 'indisponivel' };
  };
  try {
    const ia = d.portaIa(cfg);
    if (!ia || !d.armazenamento) return await falhou(false, 'sem_chave', false);
    const arm = d.armazenamento;
    const robo = tipo === 'anuncio' && outrasFotos !== undefined;
    // Todas as fotos ao mesmo tempo (ler uma por vez somaria a espera de cada uma).
    const imgs = await Promise.all([fotoId, ...(outrasFotos ?? []).filter((x) => x !== fotoId)].slice(0, 8).map((id) => arm.ler(`${id}/480.webp`).catch(() => null)));
    // A53: só a imagem recodificada, sem metadados; se não der para garantir, não envia. No robô, foto que não leu fica de fora.
    const img = imgs[0];
    if (!(img instanceof Uint8Array) || !webpSemMetadados(img)) return await falhou(false, 'imagem', false);
    // A conferência de metadados das outras fotos fica no adaptador (uma vez só por foto: CPU do Worker).
    const limpas: Uint8Array[] = [img];
    for (const b of imgs.slice(1)) if (b instanceof Uint8Array) limpas.push(b);
    const p = await perguntar(ia, robo ? limpas : img, robo ? 'anuncio_texto' : tipo);
    if (!('valor' in p)) return await falhou(p.tecnica, !p.enviado ? 'imagem' : p.tecnica ? 'tecnica' : 'resposta_invalida', p.enviado);
    const fim = await d.banco.chamar('ia_concluir', hash, ctx, { reserva_id: reserva, resultado: 'ok', ...(tipo === 'anuncio' ? { sugestao: p.valor } : {}) });
    if (fim.status !== 200) return { tipo: 'indisponivel' };
    return { tipo: 'ok', valor: p.valor, restantes: typeof fim.corpo.usos_restantes === 'number' ? fim.corpo.usos_restantes : 0 };
  } catch {
    return await falhou(true, 'erro');   // A51: qualquer falha da IA vira "indisponível", nunca 500
  }
}

export function registrarRotasIa(app: App, d: DepsIa): void {
  const portaIa = criarPortaIa(d.ia);
  const rpc = async (fn: FuncaoRpc, hash: string, ctx: Record<string, unknown>, dados: Record<string, unknown>): Promise<RespostaRpc> => {
    try { return await d.banco.chamar(fn, hash, ctx, dados); } catch { d.log({ evento: 'banco_indisponivel', fn }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  };
  const erroDe = (r: RespostaRpc): ErroApi => {
    const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
    if (r.status === 429) {
      const espera = { ...(typeof r.corpo.tentar_em === 'string' ? { tentarEm: r.corpo.tentar_em } : {}), ...(typeof r.corpo.retry_after === 'number' ? { retryAfter: r.corpo.retry_after } : {}) };
      return new ErroApi('LIMITE_ATINGIDO', IA_MSG_LIMITE, undefined, espera);
    }
    if (Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) { const c = cod as CodigoErro; return new ErroApi(c, MSG[c] ?? 'Não foi possível concluir a ação.'); }
    return new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
  };
  async function dono(c: Contexto) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MSG.NAO_AUTENTICADO as string);
    if (!igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', MSG.CSRF_INVALIDO as string);
    return { hash: await sha256Hex(bytes(token)), ctx: { req_id: c.get('reqId'), ip_hmac: await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave) } };
  }

  for (const tipo of ['anuncio', 'busca'] as const) {
    const rota = rotaDe(`POST /ia/${tipo}`);
    const Saida = rota.saidas[200] as z.ZodType;
    app.post(`/api/ia/${tipo}`, async (c) => {
      const { hash, ctx } = await dono(c);
      const b = corpoValidado(c, rota.entrada.corpo as z.ZodType) as { foto_id: string; consentimento_versao: string };
      // A52/A59: só a versão vigente do aviso vale; o banco confere se ela é a última aceita (revogou = pede de novo).
      if (b.consentimento_versao !== IA_CONSENTIMENTO_VERSAO) throw new ErroApi('CONSENTIMENTO_NECESSARIO', MSG.CONSENTIMENTO_NECESSARIO as string);
      const indisponivel = () => c.json(Saida.parse({ disponivel: false, motivo: IA_MSG_INDISPONIVEL }));
      const x = await identificarComIa({ ...d, portaIa }, c.get('config'), hash, ctx, tipo, b.foto_id.toLowerCase(), b.consentimento_versao);
      if (x.tipo === 'erro') throw erroDe(x.resposta);
      if (x.tipo === 'indisponivel') return indisponivel();
      const saida = tipo === 'anuncio'
        ? { disponivel: true, sugestao: x.valor, rotulo: IA_ROTULO, nao_sabe: [...IA_NAO_SABE], usos_restantes: x.restantes }
        : { disponivel: true, termos: x.valor, rotulo: IA_ROTULO, nao_sabe: [...IA_NAO_SABE], usos_restantes: x.restantes };
      const ok = Saida.safeParse(saida);
      return ok.success ? c.json(ok.data as Obj) : indisponivel();
    });
  }

  const rotaConf = rotaDe('PUT /meus-anuncios/:id/conferencia-ia');
  app.put('/api/meus-anuncios/:id/conferencia-ia', async (c) => {
    const { hash, ctx } = await dono(c);
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const b = corpoValidado(c, rotaConf.entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('ia_conferir', hash, ctx, { id: id.toLowerCase(), campos: b.campos, conferido: b.conferido, versao: b.versao });
    if (r.status !== 200) throw erroDe(r);
    return c.json(Aceito.parse({ aceito: true }));
  });
}
