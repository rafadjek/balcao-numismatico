/**
 * Rotas do M3: alertas (Radar) e WhatsApp no site, painel do admin e as rotas internas do robô.
 * Quem decide tudo (teto de alertas, opt-in, ritmo, tetos de envio, SAIR, vínculo) é o banco (0300). Aqui entram sessão, CSRF,
 * contrato, a cifra do número (CONTATO_CHAVES, TELEFONE_HMAC_CHAVES) e o menu do robô (robo-menu.ts).
 * O número de quem escreve ao robô só existe em claro: na chamada da VM, ao cifrar, e na reserva de um envio (decifrado só para a VM).
 * Nunca vai para log, erro, sino ou tela.
 */
import type { Hono } from 'hono';
import { Aceito, CODIGOS_ERRO, ROTAS_M1, ROTAS_M2_M4, type CodigoErro } from '@balcao/shared/contratos';
import { IA_CONSENTIMENTO_VERSAO, type SugestaoIa } from '@balcao/shared/dominio';
import { formatarFaixa } from '@balcao/shared/formatos';
import type { z } from 'zod';
import type { Config, Env } from './config.ts';
import { bytes, cifrarAes, decifrarAes, hmacHex, sha256Hex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import { verificarAssinatura } from './interno.ts';
import { ipHmac } from './ip.ts';
import type { ArmazenamentoPort, Banco, FuncaoRpc, IaPort, ProcessadorPort, RespostaRpc } from './portas.ts';
import {
  FOTOS_MAX, TEXTO_AGUARDE, TEXTO_ANUNCIAR_CANCELADO, TEXTO_ANUNCIAR_INICIO, TEXTO_FOTO_FORA, TEXTO_FOTOS_DEPOIS,
  TEXTO_MIDIA_FORA, aposIdentificar, avisoFotos, categoriaDe, contarPecas, corpoAnuncio, faltando, lerCtx, passoAnunciar, perguntaTexto, textoFotos, type CtxAnunciar, type Passo
} from './robo-anunciar.ts';
import { receberFoto } from './rotas-anuncios.ts';
import { criarPortaIa, identificarComIa } from './rotas-ia.ts';
import {
  TEXTO_ALERTA_CRIADO, TEXTO_ALERTA_LIMITE, TEXTO_CATALOGO_DESLIGADO, TEXTO_CATALOGO_LIGADO, TEXTO_VERSAO_CATALOGO, TEXTO_BUSCAR, TEXTO_MENU_COMPRADOR, TEXTO_CODIGO_INVALIDO, TEXTO_CODIGO_LIMITE, TEXTO_MENU, TEXTO_NAO_ENTENDI, TEXTO_NAO_VINCULADO,
  TEXTO_VENDIDO, TEXTO_VENDIDO_NAO, TEXTO_VERSAO_ALERTAS, TEXTO_VINCULADO, TEXTO_VINCULAR, ehCancelar, ehSair, emAnuncio, interpretar, linkAnuncio, semMarca, separarOpcoes, textoAlertas, textoBusca,
  textoMeus, type Comando, type ItemBusca
} from './robo-menu.ts';
import { formatarPreco } from './rotas-negociacao.ts';
import { lerCookie } from './rotas-contas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { ArmazemNonces, Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DepsM3 {
  banco: Banco;
  ipConfiavel: IpConfiavel;
  log: (e: Record<string, unknown>) => void;
  agora: () => number;
  nonces: ArmazemNonces | undefined;
  /** Anunciar pelo WhatsApp (opção 6): o mesmo processador, Storage e IA das rotas do site. */
  processador?: ProcessadorPort | undefined;
  armazenamento?: ArmazenamentoPort | undefined;
  ia?: IaPort | undefined;
}

const MSG: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.', VALIDACAO: 'Dados inválidos. Confira os campos.', NAO_ENCONTRADO: 'Não encontrado.',
  INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.', CSRF_INVALIDO: 'Não foi possível confirmar a requisição.',
  CONSENTIMENTO_NECESSARIO: 'Para receber alertas no WhatsApp, ligue o seu número e responda SIM ao robô.',
  CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.', CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.',
  CONTA_INATIVA: 'A conta não está ativa.', PAPEL_NAO_PERMITIDO: 'Você não tem permissão para esta ação.',
  REAUTENTICACAO_NECESSARIA: 'Confirme sua senha para continuar.'
};
const rotaDe = (id: string) => {
  const r = ROTAS_M2_M4.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CorpoAnuncioSite = ROTAS_M1.find((x) => x.id === 'PUT /meus-anuncios/:id')?.entrada.corpo as z.ZodType;
const FOTO_MAX_BYTES = 8 * 1024 * 1024;
/** base64 → bytes (nativo quando o runtime tem Uint8Array.fromBase64; senão atob). null = inválido. */
function deBase64(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const nativo = (Uint8Array as unknown as { fromBase64?: (x: string) => Uint8Array<ArrayBuffer> }).fromBase64;
    if (nativo) return nativo(s);
    const bin = atob(s);
    const o = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i);
    return o;
  } catch {
    return null;
  }
}
/** Motivo curto (para a pessoa) de uma recusa do banco ao criar, editar ou enviar o anúncio. */
function motivoAnuncio(r: RespostaRpc | null): string {
  if (!r) return 'algum dado não passou na conferência do site';
  if (r.status === 429) return 'houve muitas tentativas agora';
  const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
  // Foto repetida: diz qual anúncio está com a foto, para a pessoa achar (e apagar, se for um rascunho esquecido) em Meus anúncios.
  const outro = typeof r.corpo.anuncio === 'string' && /^#NUM-\d{1,9}$/.test(r.corpo.anuncio) ? r.corpo.anuncio : null;
  if (cod === 'FOTO_REPETIDA' && outro) return `uma das fotos já está no seu anúncio ${outro}, que continua aberto (veja em Meus anúncios no site)`;
  const m: Record<string, string> = {
    FOTO_REPETIDA: 'uma das fotos já está em outro anúncio seu que continua aberto', LIMITE_ANUNCIOS: 'você chegou ao limite de anúncios ativos',
    VALIDACAO_INCOMPLETA: 'faltam dados ou fotos', CONTA_SUSPENSA: 'a sua conta não pode publicar agora', CONTA_BANIDA: 'a sua conta não pode publicar',
    CONTA_EM_EXCLUSAO: 'a sua conta está em exclusão', VALIDACAO: 'algum dado não passou na conferência do site'
  };
  return m[cod] ?? 'não consegui publicar agora';
}
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const int = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
const iso = (v: unknown): string | null => (typeof v === 'string' && ISO.test(v) ? v : null);

/** HMAC do número (busca sem guardar o número) e cifra com a chave do contato; o AAD amarra a cifra ao HMAC e à versão. */
export async function protegerNumero(k: NonNullable<Config['contato']>, digitos: string) {
  const numero_hmac = await hmacHex(k.hmac[k.hmacAtual] as string, `wa-numero-v1:${digitos}`);
  const c = await cifrarAes(k.cifra[k.cifraAtual] as string, digitos, `${numero_hmac}|wa|${k.cifraAtual}`);
  return { numero_hmac, numero_cifra: c.cifrado, numero_nonce: c.nonce, chave_versao: String(k.cifraAtual) };
}

export function registrarRotasM3(app: App, d: DepsM3): void {
  const rpc = async (fn: FuncaoRpc, hash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown> = {}): Promise<RespostaRpc> => {
    try { return await d.banco.chamar(fn, hash, ctx, dados); } catch { d.log({ evento: 'banco_indisponivel', fn }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  };
  const erroDe = (r: RespostaRpc, limite = 'Muitas tentativas. Tente novamente mais tarde.'): ErroApi => {
    const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
    if (r.status === 429) {
      const espera = { ...(typeof r.corpo.tentar_em === 'string' ? { tentarEm: r.corpo.tentar_em } : {}), ...(typeof r.corpo.retry_after === 'number' ? { retryAfter: r.corpo.retry_after } : {}) };
      return new ErroApi('LIMITE_ATINGIDO', limite, undefined, espera);
    }
    if (Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) { const c = cod as CodigoErro; return new ErroApi(c, MSG[c] ?? 'Não foi possível concluir a ação.'); }
    return new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
  };
  async function entrada(c: Contexto, escrita: boolean) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MSG.NAO_AUTENTICADO as string);
    if (escrita && !igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', MSG.CSRF_INVALIDO as string);
    return { hash: await sha256Hex(bytes(token)), ctx: { req_id: c.get('reqId'), ip_hmac: await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave) } };
  }
  const saida = <T>(id: string, status: number, v: unknown): T => (rotaDe(id).saidas[status] as z.ZodType).parse(v) as T;
  const situacao = (c: Contexto, w: Obj) => ({
    vinculado: w.vinculado === true, vinculado_em: iso(w.vinculado_em), alertas: w.alertas === true, catalogo: w.catalogo === true,
    canal_ligado: w.canal_ligado === true, robo_numero: c.get('config').robo?.numero ?? null
  });
  const alerta = (a: Obj) => ({
    id: a.id, filtros: a.filtros ?? {}, resumo: typeof a.resumo === 'string' ? a.resumo.slice(0, 300) : '', canais: Array.isArray(a.canais) ? a.canais : ['site'],
    ativo: a.ativo === true, criado_em: a.criado_em
  });
  const CONEXOES = ['desligado', 'aguardando_qr', 'conectado', 'desconectado', 'banido'];
  const admin = (a: Obj) => ({
    conexao: CONEXOES.includes(a.conexao) ? a.conexao : 'desligado', atualizado_em: iso(a.atualizado_em),
    qr: typeof a.qr === 'string' ? a.qr : null, qr_expira_em: iso(a.qr_expira_em), chip_confirmado_em: iso(a.chip_confirmado_em),
    ligado: a.ligado === true, estado: ['ok', 'degradado'].includes(a.estado) ? a.estado : 'desligado',
    fila: { pendentes: int(a.fila?.pendentes), enviados_hora: int(a.fila?.enviados_hora), enviados_dia: int(a.fila?.enviados_dia), falhas_dia: int(a.fila?.falhas_dia), por_hora: int(a.fila?.por_hora), por_dia: int(a.fila?.por_dia) },
    contatos: int(a.contatos), vinculados: int(a.vinculados)
  });

  // ------------------------------------------------------------------ site: alertas (Radar)
  app.get('/api/alertas', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('alertas_listar', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /alertas', 200, { itens: (r.corpo.itens as Obj[]).map(alerta), maximo: int(r.corpo.maximo) || 20, whatsapp: situacao(c, r.corpo.whatsapp ?? {}) }));
  });
  app.post('/api/alertas', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const b = corpoValidado(c, rotaDe('POST /alertas').entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('alerta_criar', hash, ctx, { filtros: b.filtros, canais: [...new Set(b.canais as string[])] });
    if (r.status !== 201) throw erroDe(r, 'Você chegou ao máximo de alertas. Apague algum para criar outro.');
    return c.json(saida('POST /alertas', 201, alerta(r.corpo)), 201);
  });
  app.delete('/api/alertas/:id', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const r = await rpc('alerta_excluir', hash, ctx, { id: id.toLowerCase() });
    if (r.status !== 204) throw erroDe(r);
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ site: WhatsApp da conta
  app.get('/api/conta/whatsapp', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('whatsapp_situacao', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /conta/whatsapp', 200, situacao(c, r.corpo)));
  });
  app.post('/api/conta/whatsapp/codigo', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    corpoValidado(c, rotaDe('POST /conta/whatsapp/codigo').entrada.corpo as z.ZodType);
    const r = await rpc('whatsapp_codigo', hash, ctx);
    if (r.status !== 200) throw erroDe(r, 'Espere um minuto para gerar outro código.');
    const numero = c.get('config').robo?.numero ?? null;
    const codigo = String(r.corpo.codigo);
    // Link que abre o WhatsApp com "VINCULAR 123456" já escrito para o número do robô (o número do chip é público).
    const link = numero ? `https://wa.me/${numero}?text=${encodeURIComponent(`VINCULAR ${codigo}`)}` : null;
    return c.json(saida('POST /conta/whatsapp/codigo', 200, { codigo, expira_em: r.corpo.expira_em, link }));
  });
  app.delete('/api/conta/whatsapp', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const r = await rpc('whatsapp_desvincular', hash, ctx);
    if (r.status !== 204) throw erroDe(r);
    return c.body(null, 204);
  });

  // ------------------------------------------------------------------ admin: situação, QR (senha confirmada) e chip exclusivo
  app.get('/api/admin/whatsapp', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('whatsapp_admin', hash, ctx, {});
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /admin/whatsapp', 200, admin(r.corpo)));
  });
  app.get('/api/admin/whatsapp/qr', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('whatsapp_admin', hash, ctx, { qr: true });
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /admin/whatsapp/qr', 200, admin(r.corpo)));
  });
  app.post('/api/admin/whatsapp/chip', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const b = corpoValidado(c, rotaDe('POST /admin/whatsapp/chip').entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('whatsapp_chip', hash, ctx, { confirmacao: b.confirmacao });
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('POST /admin/whatsapp/chip', 200, admin(r.corpo)));
  });

  // ------------------------------------------------------------------ robô (VM): assinatura própria (ROBO_HMAC)
  const robo = async (c: Contexto, id: string) => {
    const cfg = c.get('config');
    if (!cfg.robo?.hmac || !cfg.contato) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    await verificarAssinatura(c, cfg.robo.hmac, d.agora(), d.nonces);
    return { cfg, k: cfg.contato, corpo: corpoValidado(c, rotaDe(id).entrada.corpo as z.ZodType) as Obj, ctx: { req_id: c.get('reqId') } };
  };
  const rpcI = (fn: FuncaoRpc, ctx: Record<string, unknown>, dados: Record<string, unknown>) => rpc(fn, null, ctx, dados);
  const aceito = (c: Contexto) => c.json(Aceito.parse({ aceito: true }));

  // ------------------------------------------------------------------ anunciar pelo WhatsApp (opção 6)
  /** Etapas que aceitam fotos: a das fotos e a do texto (fotos a mais depois do anúncio escrito; a IA escreve de novo). */
  const recebeFotos = (estado: string): boolean => estado === 'anunciar_fotos' || estado === 'anunciar_texto';
  const portaIa = criarPortaIa(d.ia);
  /** manter: não cancela a resposta que ainda está na fila (o "aguarde" das fotos, 0500). */
  type Resp = { textos: string[]; estado: string; contexto: Obj; manter?: boolean };
  /** Menu de vendedor (número ligado a uma conta) ou de comprador (sem conta ligada). */
  const menuCom = (pre?: string, vendedor = true): Resp => {
    const m = vendedor ? TEXTO_MENU : TEXTO_MENU_COMPRADOR;
    return { textos: [pre ? `${pre}\n\n${m}` : m], estado: 'menu', contexto: {} };
  };
  /**
   * Sessão curta da conta vinculada ao número (0430): o token nasce aqui, só o hash vai ao banco, e ela é fechada no fim desta
   * requisição (vence sozinha em 15 min). O banco só a aceita nas funções de foto, anúncio e IA do anúncio.
   */
  async function comSessao(num: string, ctx: Record<string, unknown>, fn: (hash: string, marcar: (id: string) => void) => Promise<Resp>, site: string): Promise<Resp> {
    const token = new Uint8Array(32);
    crypto.getRandomValues(token);
    const hash = await sha256Hex(token);
    const r = await rpcI('robo_sessao_abrir', ctx, { numero_hmac: num, token_hash: hash });
    if (r.status === 403 && r.corpo.codigo === 'NAO_VINCULADO') return { textos: [TEXTO_NAO_VINCULADO(site)], estado: 'vincular', contexto: {} };
    if (r.status === 403) return menuCom('A sua conta não pode anunciar agora. Veja os avisos no site.');
    if (r.status !== 201) return menuCom('Não consegui falar com o site agora. Tente de novo em alguns minutos.');
    let anuncio: string | undefined;
    try {
      return await fn(hash, (id) => { anuncio = id; });
    } finally {
      try { await d.banco.chamar('robo_sessao_fechar', null, ctx, { token_hash: hash, ...(anuncio ? { anuncio_id: anuncio } : {}) }); } catch { /* vence em 15 min */ }
    }
  }
  const rpcS = (fn: FuncaoRpc, hash: string, ctx: Record<string, unknown>, dados: Record<string, unknown>) => rpc(fn, hash, ctx, dados);
  const doPasso = (p: Extract<Passo, { acao: 'responder' }>): Resp => ({ textos: p.textos, estado: p.estado, contexto: p.contexto });

  /**
   * Fim do lote de fotos (ou Continuar): a IA olha TODAS as fotos num pedido só e escreve o texto do anúncio, quando a conta aceitou o
   * aviso e o canal está ligado; senão (ou se falhar) a pessoa escreve. A resposta não cancela o "aguarde" que ainda não saiu.
   */
  /** 0510: faixa de mercado da peça que a IA reconheceu (uma peça só, do Brasil). Sem referência ou banco fora: nada. */
  async function faixaDaPeca(s: SugestaoIa | null, ctx: Record<string, unknown>): Promise<string | undefined> {
    const k = s?.campos;
    if (!s || !k?.denominacao || !k.ano || !s.conservacao || contarPecas(s) || k.denominacao.length > 60 || (s.tipo !== 'moeda' && s.tipo !== 'cedula')) return undefined;
    const titulo = [(s.texto ?? s.titulo ?? '').split('\n').slice(0, 4).join(' '), s.variante?.texto ?? ''].join(' ').trim().slice(0, 160);
    try {
      const r = await d.banco.chamar('referencia_preco', null, ctx, { tipo: s.tipo, denominacao: k.denominacao, ano: k.ano, conservacao: s.conservacao,
        ...(k.pais ? { pais: k.pais } : {}), ...(titulo ? { titulo } : {}) });
      const e = r.status === 200 ? (r.corpo.estimativa as { baixo_centavos: number; alto_centavos: number | null } | null) : null;
      return e ? formatarFaixa(e.baixo_centavos, e.alto_centavos) : undefined;
    } catch { return undefined; }
  }

  async function identificar(x: CtxAnunciar, num: string, cfg: Config, ctx: Record<string, unknown>, pre: string[] = []): Promise<Resp> {
    const r = await comSessao(num, ctx, async (hash) => {
      let s: SugestaoIa | null = null;
      let rodou = false;
      try {
        const r = await identificarComIa({ banco: d.banco, log: d.log, armazenamento: d.armazenamento, portaIa }, cfg, hash, ctx, 'anuncio', x.f[0] as string, IA_CONSENTIMENTO_VERSAO, x.f.slice(1));
        if (r.tipo === 'ok') { s = r.valor as SugestaoIa; rodou = true; }
      } catch { /* banco fora na IA: segue à mão */ }
      const v = rodou ? await faixaDaPeca(s, ctx) : undefined;
      return doPasso(aposIdentificar(x, s, rodou, pre, v) as Extract<Passo, { acao: 'responder' }>);
    }, cfg.siteOrigin);
    return { ...r, manter: true };
  }

  /** CANCELAR: as fotos da conversa vão para a limpeza (o tick apaga os arquivos e as linhas). */
  async function cancelar(x: CtxAnunciar, num: string, site: string, ctx: Record<string, unknown>): Promise<Resp> {
    if (x.f.length === 0) return menuCom(TEXTO_ANUNCIAR_CANCELADO);
    const r = await comSessao(num, ctx, async (hash) => {
      for (const id of x.f) { try { await d.banco.chamar('foto_apagar', hash, ctx, { id }); } catch { /* fica órfã: a limpeza apaga em 24 h */ } }
      return menuCom(TEXTO_ANUNCIAR_CANCELADO);
    }, site);
    return r.estado === 'vincular' ? r : menuCom(TEXTO_ANUNCIAR_CANCELADO);
  }

  /** Refazer as fotos: apaga as que vieram (a limpeza cuida das que falharem) e pede de novo, sem sair do anúncio. */
  async function refazer(x: CtxAnunciar, num: string, site: string, ctx: Record<string, unknown>): Promise<Resp> {
    const novo: Resp = { textos: [TEXTO_ANUNCIAR_INICIO], estado: 'anunciar_fotos', contexto: { f: [], ...(x.r ? { r: true } : {}) } };
    if (x.f.length === 0) return novo;
    const r = await comSessao(num, ctx, async (hash) => {
      for (const id of x.f) { try { await d.banco.chamar('foto_apagar', hash, ctx, { id }); } catch { /* órfã: a limpeza apaga em 24 h */ } }
      return novo;
    }, site);
    return r.estado === 'vincular' ? r : novo;
  }

  /**
   * PUBLICAR: cria o rascunho, grava fotos, campos e a declaração (corpo conferido pelo mesmo contrato do site), registra a conferência
   * da IA quando ela sugeriu (A55) e envia (0420: vai direto para 'ativo'). Faltou algo ou o envio foi recusado: o rascunho é descartado
   * (0450; pedido do Rafael, 07/12/2026: nada fica guardado pela metade nem trava a mesma peça num anúncio novo) e a pessoa sabe o motivo.
   */
  async function publicar(x: CtxAnunciar, num: string, site: string, ctx: Record<string, unknown>): Promise<Resp> {
    return comSessao(num, ctx, async (hash, marcar) => {
      const cr = await rpcS('anuncio_criar', hash, ctx, { tipo: x.t ?? 'outro', categoria: categoriaDe(x) });
      if (cr.status === 429) return { textos: ['Você chegou ao limite de anúncios novos por agora. Tente de novo mais tarde respondendo *PUBLICAR*.'], estado: 'anunciar_confirmar', contexto: x as unknown as Obj };
      if (cr.status !== 201) return menuCom(`Não consegui criar o anúncio: ${motivoAnuncio(cr)}.`);
      const id = String(cr.corpo.id);
      marcar(id);
      let versao = int(cr.corpo.versao);
      const rascunho = async (motivo: string): Promise<Resp> => {
        let descartou = false;
        try {
          const at = await rpcS('anuncio_dono', hash, ctx, { id });
          const ds = await rpcS('anuncio_acao', hash, ctx, { id, acao: 'descartar', versao: at.status === 200 ? int(at.corpo.versao) : versao });
          descartou = ds.status === 200;
          if (!descartou) d.log({ evento: 'robo_descartar_falhou', status: ds.status });
        } catch { d.log({ evento: 'robo_descartar_falhou', status: 0 }); }
        return menuCom(descartou
          ? `Não consegui publicar porque ${motivo}. Não guardei nada pela metade: quando quiser, comece de novo em *Anunciar uma peça*.`
          : `Não consegui publicar porque ${motivo}. O anúncio ficou guardado como rascunho em ${site}/meus-anuncios: dá para terminar ou apagar por lá.`);
      };
      const editar = async (comFotos: boolean): Promise<RespostaRpc | null> => {
        const corpo = corpoAnuncio(x, versao, comFotos);
        if (!CorpoAnuncioSite.safeParse(corpo).success) return null;
        return rpcS('anuncio_editar', hash, ctx, { ...corpo, id });
      };
      const ed = await editar(true);
      if (!ed || ed.status !== 200) {
        const motivo = motivoAnuncio(ed);
        return rascunho(motivo);
      }
      versao = int(ed.corpo.versao);
      const falta = faltando(x);
      if (falta.length) return rascunho('faltam dados obrigatórios da peça');
      if (x.g) {
        const cf = await rpcS('ia_conferir', hash, ctx, { id, campos: x.ia ?? [], conferido: true, versao });
        if (cf.status !== 200) return rascunho('não consegui registrar a conferência dos dados sugeridos pela IA');
        const at = await rpcS('anuncio_dono', hash, ctx, { id });
        if (at.status === 200) versao = int(at.corpo.versao);
      }
      const en = await rpcS('anuncio_acao', hash, ctx, { id, acao: 'enviar', versao });
      if (en.status !== 200) return rascunho(motivoAnuncio(en));
      if (en.corpo.estado === 'ativo') {
        return { textos: [`Pronto! O seu anúncio está no ar:\n${linkAnuncio(site, String(cr.corpo.codigo))}\n\nPara mudar ou marcar como vendido, entre em ${site}/meus-anuncios`], estado: 'menu', contexto: {} };
      }
      return { textos: [`Recebi o seu anúncio. Ele aparece no site depois da conferência da moderação. Acompanhe em ${site}/meus-anuncios`], estado: 'menu', contexto: {} };
    }, site);
  }

  /** Executa o pedido da pessoa e devolve as respostas (até 3) e o novo ponto da conversa. */
  async function executar(cmd: Comando, num: string, cfg: Config, ctx: Record<string, unknown>, conv: { estado: string; contexto: Obj; vinculado: boolean }): Promise<Resp> {
    const site = cfg.siteOrigin;
    const menu = (pre?: string): Resp => menuCom(pre, conv.vinculado);
    switch (cmd.tipo) {
      case 'anunciar':
        if (!conv.vinculado) return { textos: [TEXTO_NAO_VINCULADO(site)], estado: 'vincular', contexto: {} };
        return { textos: [TEXTO_ANUNCIAR_INICIO], estado: 'anunciar_fotos', contexto: { f: [] } };
      case 'anunciar_cancelar': return cancelar(lerCtx(conv.contexto), num, site, ctx);
      case 'anunciar_passo': {
        const p = passoAnunciar(conv.estado, lerCtx(conv.contexto), cmd.texto);
        if (p.acao === 'responder') return doPasso(p);
        if (p.acao === 'identificar') return identificar(p.contexto, num, cfg, ctx);
        if (p.acao === 'publicar') return publicar(p.contexto, num, site, ctx);
        if (p.acao === 'refazer') return refazer(p.contexto, num, site, ctx);
        return cancelar(p.contexto, num, site, ctx);
      }
      case 'midia': {
        // Começo de um lote (a VM avisa na 1ª foto, antes de baixar): o "aguarde" sai já. Fora da etapa das fotos, nada (a foto responde).
        if (cmd.midia === 'fotos_inicio') {
          const x = lerCtx(conv.contexto);
          if (!recebeFotos(conv.estado) || x.b) return { textos: [], estado: conv.estado, contexto: conv.contexto };
          return { textos: [TEXTO_AGUARDE], estado: conv.estado, contexto: { ...x, b: 1 } as unknown as Obj, manter: true };
        }
        // Fim de um lote de fotos (a VM avisa quando as fotos param de chegar): a IA escreve o anúncio na hora (sem Continuar).
        if (cmd.midia === 'fotos_fim') {
          if (!recebeFotos(conv.estado)) return { textos: [], estado: conv.estado, contexto: conv.contexto };
          const x = lerCtx(conv.contexto);
          const y = { ...x }; delete y.e; delete y.b;
          const aviso = avisoFotos(x);
          // Nenhuma foto chegou: pede de novo, sem gastar a IA.
          if (y.f.length === 0) return { textos: [textoFotos(x)], estado: 'anunciar_fotos', contexto: y as unknown as Obj, manter: true };
          // Fotos a mais depois que a pessoa escreveu o texto dela: só junta (a IA não troca o texto escrito à mão).
          if (y.m) return { ...doPasso(perguntaTexto(y, [`Juntei as fotos: agora são ${y.f.length}.${aviso ? ` ${aviso}` : ''}`]) as Extract<Passo, { acao: 'responder' }>), manter: true };
          return identificar(y, num, cfg, ctx, aviso ? [aviso] : []);
        }
        if (!emAnuncio(conv.estado)) return menu(cmd.midia.startsWith('imagem') ? TEXTO_FOTO_FORA : TEXTO_MIDIA_FORA);
        if (!recebeFotos(conv.estado)) return { textos: [TEXTO_FOTOS_DEPOIS], estado: conv.estado, contexto: conv.contexto };
        // Foto que não chegou ou grande demais: marca e avisa no resumo do lote (fotos_fim), sem uma mensagem por foto.
        if (cmd.midia === 'imagem_falhou' || cmd.midia === 'imagem_grande') {
          const x = lerCtx(conv.contexto);
          return { textos: x.b ? [] : [TEXTO_AGUARDE], estado: conv.estado, contexto: { ...x, b: 1, e: x.e === 2 ? 2 : 1 } as unknown as Obj, manter: true };
        }
        return { textos: [textoFotos(lerCtx(conv.contexto))], estado: conv.estado, contexto: conv.contexto };
      }
      case 'menu': return menu(cmd.naoEntendi ? TEXTO_NAO_ENTENDI : undefined);
      case 'nao': return menu('Tudo bem.');
      case 'buscar_pedir': return { textos: [TEXTO_BUSCAR], estado: 'buscar', contexto: {} };
      case 'vincular_ajuda':
        // Já ligado: "Quero vender" vai direto para o anúncio.
        if (conv.vinculado) return { textos: [TEXTO_ANUNCIAR_INICIO], estado: 'anunciar_fotos', contexto: { f: [] } };
        return { textos: [TEXTO_VINCULAR(site)], estado: 'vincular', contexto: {} };
      case 'buscar': {
        const r = await rpc('anuncios_publicos', null, ctx, { q: cmd.q, limite: 5 });
        if (r.status !== 200) return { textos: ['Não consegui buscar agora. Tente de novo em alguns minutos.'], estado: 'buscar', contexto: {} };
        const itens: ItemBusca[] = (r.corpo.itens as Obj[]).map((a) => ({
          codigo: String(a.codigo), titulo: String(a.titulo).slice(0, 80), preco_formatado: typeof a.preco_formatado === 'string' ? a.preco_formatado : formatarPreco(a.preco_centavos ?? null)
        }));
        return { textos: [textoBusca(site, cmd.q, itens, Boolean(r.corpo.proximo_cursor))], estado: 'alerta_oferta', contexto: { q: cmd.q } };
      }
      case 'sim': {
        const r = await rpcI('robo_alerta', ctx, { numero_hmac: num, filtros: { q: cmd.q }, texto_versao: TEXTO_VERSAO_ALERTAS });
        if (r.status === 201) return { textos: [TEXTO_ALERTA_CRIADO(String(r.corpo.resumo ?? `“${cmd.q}”`))], estado: 'menu', contexto: {} };
        return menu(r.status === 429 ? TEXTO_ALERTA_LIMITE : 'Não consegui criar o alerta agora. Tente de novo em alguns minutos.');
      }
      case 'meus': {
        const r = await rpcI('robo_meus', ctx, { numero_hmac: num });
        if (r.status === 403) return { textos: [TEXTO_NAO_VINCULADO(site)], estado: 'vincular', contexto: {} };
        if (r.status !== 200) return menu('Não consegui buscar seus anúncios agora.');
        // Rascunho não aparece no WhatsApp (pedido do Rafael, 07/12/2026): o banco já tira (0451).
        return { textos: [textoMeus(site, r.corpo.itens as { codigo: string; titulo: string; estado: string; preco: string }[])], estado: 'menu', contexto: {} };
      }
      case 'alertas': {
        const r = await rpcI('robo_alertas', ctx, { numero_hmac: num });
        if (r.status !== 200) return menu('Não consegui buscar seus alertas agora.');
        return { textos: [textoAlertas(site, r.corpo.itens as { resumo: string; whatsapp: boolean }[])], estado: 'menu', contexto: {} };
      }
      case 'vincular': {
        const r = await rpcI('robo_vincular', ctx, { numero_hmac: num, codigo: cmd.codigo });
        if (r.status === 429) return { textos: [TEXTO_CODIGO_LIMITE], estado: 'menu', contexto: {} };
        if (r.status === 200 && r.corpo.situacao === 'vinculado') return { textos: [TEXTO_VINCULADO(typeof r.corpo.nome === 'string' ? r.corpo.nome : null)], estado: 'menu', contexto: {} };
        return { textos: [TEXTO_CODIGO_INVALIDO], estado: 'vincular', contexto: {} };
      }
      case 'catalogo': {
        const r = await rpcI('robo_catalogo', ctx, { numero_hmac: num, ligar: cmd.ligar, texto_versao: TEXTO_VERSAO_CATALOGO });
        if (r.status !== 200) return menu('Não consegui mudar o catálogo agora. Tente de novo em alguns minutos.');
        return { textos: [cmd.ligar ? TEXTO_CATALOGO_LIGADO(site) : TEXTO_CATALOGO_DESLIGADO], estado: 'menu', contexto: {} };
      }
      case 'vendido': {
        const r = await rpcI('robo_vendido', ctx, { numero_hmac: num, numero: cmd.numero });
        if (r.status === 403) return { textos: [TEXTO_NAO_VINCULADO(site)], estado: 'vincular', contexto: {} };
        if (r.status === 200) return { textos: [TEXTO_VENDIDO(String(r.corpo.codigo), String(r.corpo.titulo))], estado: 'menu', contexto: {} };
        return { textos: [TEXTO_VENDIDO_NAO], estado: 'menu', contexto: {} };
      }
    }
  }

  const responder = async (ctx: Record<string, unknown>, num: string, resp: Resp): Promise<void> => {
    const textos = resp.textos.map((t) => t.slice(0, 2000));
    const f = await rpcI('robo_responder', ctx, { numero_hmac: num, estado: resp.estado, contexto: resp.contexto, textos, ...(resp.manter ? { manter: true } : {}) });
    if (f.status !== 200) d.log({ evento: 'robo_responder_falhou', status: f.status });
  };

  app.post('/api/interno/robo/mensagem', async (c) => {
    const { cfg, k, corpo, ctx } = await robo(c, 'POST /interno/robo/mensagem');
    const prot = await protegerNumero(k, corpo.de);
    // CANCELAR é palavra de SAIR (A70); dentro do anúncio (opção 6) só desiste do anúncio.
    let sair = ehSair(corpo.texto);
    if (sair && ehCancelar(corpo.texto)) {
      const e = await rpcI('robo_conversa', ctx, { numero_hmac: prot.numero_hmac });
      if (e.status === 200 && emAnuncio(String(e.corpo.estado ?? ''))) sair = false;
    }
    const r = await rpcI('robo_receber', ctx, { mensagem_id: corpo.mensagem_id, ...prot, sair });
    if (r.status >= 400) throw erroDe(r);
    if (r.corpo.situacao !== 'nova') return aceito(c);   // repetida, descartada pelo ritmo ou SAIR (a confirmação já está na fila)
    const conv = { estado: String(r.corpo.estado ?? 'inicio'), contexto: (r.corpo.contexto ?? {}) as Obj, vinculado: r.corpo.conta !== null && r.corpo.conta !== undefined };
    const cmd = interpretar(semMarca(corpo.texto), conv.estado, conv.contexto, r.corpo.primeira === true, corpo.midia);
    const resp = await executar(cmd, prot.numero_hmac, cfg, ctx, conv);
    // Nada a dizer e nada mudou (fim de lote fora do anúncio): não grava, para não cancelar a resposta que ainda está na fila.
    const igual = resp.textos.length === 0 && resp.estado === conv.estado && JSON.stringify(resp.contexto) === JSON.stringify(conv.contexto);
    if (!igual) await responder(ctx, prot.numero_hmac, resp);
    return aceito(c);
  });

  /**
   * Foto do anúncio (opção 6). Mesmo filtro de entrada da mensagem (repetida, ritmo, SAIR); fora da etapa das fotos, só responde.
   * A foto segue o caminho do POST /api/fotos (reserva, processador, conclusão; limites da conta) com a sessão curta do robô.
   * Nada da imagem vai para o log.
   */
  app.post('/api/interno/robo/foto', async (c) => {
    const { cfg, k, corpo, ctx } = await robo(c, 'POST /interno/robo/foto');
    const prot = await protegerNumero(k, corpo.de);
    const r = await rpcI('robo_receber', ctx, { mensagem_id: corpo.mensagem_id, ...prot, sair: false });
    if (r.status >= 400) throw erroDe(r);
    if (r.corpo.situacao !== 'nova') return aceito(c);
    const estado = String(r.corpo.estado ?? 'inicio');
    const contexto = (r.corpo.contexto ?? {}) as Obj;
    let resp: Resp;
    if (!recebeFotos(estado)) {
      resp = emAnuncio(estado) ? { textos: [TEXTO_FOTOS_DEPOIS], estado, contexto } : menuCom(TEXTO_FOTO_FORA, r.corpo.conta !== null && r.corpo.conta !== undefined);
    } else {
      // Fotos chegam em lote (várias de uma vez): a 1ª do lote leva o "aguarde" (pedido do Rafael, 08/12/2026), as outras são guardadas
      // em silêncio e o anúncio sai no fim do lote (midia 'fotos_fim'). Nada aqui cancela o "aguarde" que ainda não saiu (manter).
      const x = lerCtx(contexto);
      const aguarde = x.b ? [] : [TEXTO_AGUARDE];
      const img = x.f.length >= FOTOS_MAX ? null : deBase64(corpo.imagem_b64);
      const marcar = (e: 1 | 2 = 1): Resp => ({ textos: aguarde, estado, contexto: { ...x, b: 1, e: x.e === 2 ? 2 : e } as unknown as Obj, manter: true });
      if (x.f.length >= FOTOS_MAX) resp = { textos: aguarde, estado, contexto: { ...x, b: 1 } as unknown as Obj, manter: true };
      else if (!img || img.length === 0 || img.length > FOTO_MAX_BYTES) resp = marcar();
      else {
        resp = await comSessao(prot.numero_hmac, ctx, async (hash) => {
          const fluxo = new Response(img).body as ReadableStream<Uint8Array<ArrayBuffer>>;
          try {
            const f = await receberFoto({ banco: d.banco, log: d.log, processador: d.processador, armazenamento: d.armazenamento }, hash, ctx, { fluxo, tamanho: img.length, falha: () => null }, corpo.tipo);
            const y: CtxAnunciar = { ...x, f: [...x.f, f.id], b: 1 };
            return { textos: aguarde, estado, contexto: y as unknown as Obj, manter: true };
          } catch (e) {
            if (!(e instanceof ErroApi)) throw e;
            if (e.codigo === 'CONTA_SUSPENSA' || e.codigo === 'CONTA_BANIDA') return menuCom('A sua conta não pode anunciar agora. Veja os avisos no site.');
            if (e.codigo === 'LIMITE_ATINGIDO') return { textos: ['Você chegou ao limite de fotos por agora. Tente mais tarde.'], estado, contexto: { ...x, b: 1 } as unknown as Obj, manter: true };
            return marcar(e.codigo === 'COTA_ARMAZENAMENTO' ? 2 : 1);
          }
        }, cfg.siteOrigin);
      }
    }
    await responder(ctx, prot.numero_hmac, resp);
    return aceito(c);
  });

  app.post('/api/interno/robo/reservar', async (c) => {
    const { cfg, k, corpo, ctx } = await robo(c, 'POST /interno/robo/reservar');
    const r = await rpcI('robo_reservar', ctx, { executor: corpo.executor });
    if (r.status !== 200) throw erroDe(r);
    const espera = Math.min(3600, int(r.corpo.espera_s));
    const job = r.corpo.job as Obj | null;
    if (!job) return c.json(saida('POST /interno/robo/reservar', 200, { job: null, espera_s: espera }));
    const versao = Number(job.chave_versao);
    const chave = k.cifra[versao];
    const para = chave ? await decifrarAes(chave, String(job.numero_cifra), String(job.numero_nonce), `${job.numero_hmac}|wa|${versao}`) : null;
    if (!para || !/^\d{10,15}$/.test(para)) {
      // Sem como ler o número (chave trocada): encerra sem repetir; o admin vê a falha na fila.
      await rpcI('robo_resultado', ctx, { id: job.id, executor: corpo.executor, resultado: 'incerto', codigo: 'NUMERO_ILEGIVEL' });
      d.log({ evento: 'robo_numero_ilegivel' });
      return c.json(saida('POST /interno/robo/reservar', 200, { job: null, espera_s: 1 }));
    }
    // Opções no fim do texto ("⟦A|B⟧", robo-menu.ts) seguem à parte: a VM as manda como enquete.
    const { texto, opcoes } = separarOpcoes(String(job.texto).replaceAll('{site}', cfg.siteOrigin));
    return c.json(saida('POST /interno/robo/reservar', 200, { job: { id: job.id, para, texto: texto.slice(0, 2000), ...(opcoes ? { opcoes } : {}) }, espera_s: 0 }));
  });

  app.post('/api/interno/robo/resultado', async (c) => {
    const { corpo, ctx } = await robo(c, 'POST /interno/robo/resultado');
    const r = await rpcI('robo_resultado', ctx, { id: corpo.id, executor: corpo.executor, resultado: corpo.resultado, ...(corpo.codigo ? { codigo: corpo.codigo } : {}) });
    // 404/409: envio que já não é deste executor (reserva vencida). A VM não tem o que fazer: segue.
    if (r.status >= 500 || r.status === 400) throw erroDe(r);
    return aceito(c);
  });

  app.post('/api/interno/robo/estado', async (c) => {
    const { corpo, ctx } = await robo(c, 'POST /interno/robo/estado');
    const r = await rpcI('robo_estado', ctx, { estado: corpo.estado, ...(corpo.qr ? { qr: corpo.qr } : {}) });
    if (r.status !== 200) throw erroDe(r);
    return aceito(c);
  });
}
