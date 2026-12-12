/**
 * Rotas do M4: referência de preços (A94), catálogo do dia (A92) e página do Facebook (consentimento do vendedor, painel e
 * verificação da página, A90). Quem decide o que publicar e retirar é o banco (0400); a Graph API é chamada no tick (tick.ts)
 * e aqui só na verificação pedida pelo admin. O token do Facebook nunca sai do BFF.
 */
import type { Hono } from 'hono';
import { CODIGOS_ERRO, ROTAS_M2_M4, type CodigoErro } from '@balcao/shared/contratos';
import type { z } from 'zod';
import type { Env } from './config.ts';
import { bytes, decifrarAes, sha256Hex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import type { ConfigFacebook, FacebookPort } from './facebook.ts';
import { ipHmac } from './ip.ts';
import { montarLink } from './midia.ts';
import type { ArmazenamentoPort, Banco, FuncaoRpc, RespostaRpc } from './portas.ts';
import { lerCookie } from './rotas-contas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DepsM4 {
  banco: Banco;
  ipConfiavel: IpConfiavel;
  log: (e: Record<string, unknown>) => void;
  armazenamento?: ArmazenamentoPort;
  fabricaFacebook: (cfg: ConfigFacebook) => FacebookPort;
  /** Consultas públicas por IP e minuto (referência e catálogo). */
  porMinuto?: number;
  agora?: () => number;
}

const MSG: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.', VALIDACAO: 'Dados inválidos. Confira os campos.', NAO_ENCONTRADO: 'Nenhuma peça nova nas últimas 24 horas.',
  INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.', CSRF_INVALIDO: 'Não foi possível confirmar a requisição.',
  CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.', CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.',
  CONTA_INATIVA: 'A conta não está ativa.', PAPEL_NAO_PERMITIDO: 'Você não tem permissão para esta ação.',
  REAUTENTICACAO_NECESSARIA: 'Confirme sua senha para continuar.', LIMITE_ATINGIDO: 'Muitas consultas seguidas. Espere um minuto.'
};
const rotaDe = (id: string) => {
  const r = ROTAS_M2_M4.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const int = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
const iso = (v: unknown): string | null => (typeof v === 'string' && ISO.test(v) ? v : null);
const ERRO = /^[A-Z0-9_]{1,40}$/;

export function registrarRotasM4(app: App, d: DepsM4): void {
  const agora = d.agora ?? Date.now;
  const limite = d.porMinuto ?? 30;
  const janelas = new Map<string, { inicio: number; n: number }>();
  let cacheCatalogo: { ate: number; corpo: Obj | null } | null = null;
  // Radar de garimpo: a consulta olha até 500 anúncios; a resposta do banco vale 5 min (por limite pedido)
  const cacheGarimpo = new Map<number, { ate: number; corpo: Obj }>();

  const rpc = async (fn: FuncaoRpc, hash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown> = {}): Promise<RespostaRpc> => {
    try { return await d.banco.chamar(fn, hash, ctx, dados); } catch { d.log({ evento: 'banco_indisponivel', fn }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  };
  const erroDe = (r: RespostaRpc): ErroApi => {
    const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
    if (r.status === 429) return new ErroApi('LIMITE_ATINGIDO', MSG.LIMITE_ATINGIDO as string);
    if (Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) { const c = cod as CodigoErro; return new ErroApi(c, MSG[c] ?? 'Não foi possível concluir a ação.'); }
    return new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
  };
  const ipDe = async (c: Contexto) => ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave);
  async function entrada(c: Contexto, escrita: boolean) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MSG.NAO_AUTENTICADO as string);
    if (escrita && !igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', MSG.CSRF_INVALIDO as string);
    return { hash: await sha256Hex(bytes(token)), ctx: { req_id: c.get('reqId'), ip_hmac: await ipDe(c) } };
  }
  /** Consultas públicas: teto por IP e minuto (raspagem e abuso), igual à busca. */
  async function limitar(c: Contexto): Promise<string> {
    const ip = await ipDe(c);
    const t = agora();
    if (janelas.size > 5000) for (const [k, v] of janelas) if (t - v.inicio > 60_000) janelas.delete(k);
    const j = janelas.get(ip);
    if (!j || t - j.inicio >= 60_000) janelas.set(ip, { inicio: t, n: 1 });
    else if (++j.n > limite) {
      const quando = j.inicio + 60_000;
      throw new ErroApi('LIMITE_ATINGIDO', MSG.LIMITE_ATINGIDO as string, undefined, { tentarEm: new Date(quando).toISOString().replace(/\.\d{3}Z$/, 'Z'), retryAfter: Math.max(1, Math.ceil((quando - t) / 1000)) });
    }
    return ip;
  }
  const saida = <T>(id: string, status: number, v: unknown): T => (rotaDe(id).saidas[status] as z.ZodType).parse(v) as T;
  const paginaUrl = (c: Contexto): string | null => { const f = c.get('config').facebook; return f ? `https://www.facebook.com/${f.paginaId}` : null; };

  // ------------------------------------------------------------------ referência de preços (pública)
  app.get('/api/referencias-preco', async (c) => {
    const ip = await limitar(c);
    const r0 = (rotaDe('GET /referencias-preco').entrada.query as z.ZodType).safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!r0.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const qy = r0.data as Obj;
    const r = await rpc('referencia_preco', null, { req_id: c.get('reqId'), ip_hmac: ip }, { tipo: qy.tipo, denominacao: qy.denominacao, ano: qy.ano, conservacao: qy.conservacao,
      ...(qy.pais ? { pais: qy.pais } : {}), ...(qy.titulo ? { titulo: qy.titulo } : {}) });
    if (r.status !== 200) throw erroDe(r);
    const b = r.corpo;
    return c.json(saida('GET /referencias-preco', 200, {
      suficiente: b.suficiente === true, n: int(b.n), minimo: int(b.minimo) || 5, estimativa: b.estimativa ?? null,
      ...(b.suficiente === true ? { menor_centavos: int(b.menor_centavos), maior_centavos: int(b.maior_centavos), medio_centavos: int(b.medio_centavos), de: b.de, ate: b.ate } : {})
    }));
  });

  // ------------------------------------------------------------------ catálogo do dia (público; 1 min de cache por instância)
  app.get('/api/catalogos/hoje', async (c) => {
    const ip = await limitar(c);
    const k = c.get('config').midiaHmac;
    if (!k) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    if (!cacheCatalogo || cacheCatalogo.ate <= agora()) {
      const r = await rpc('catalogo_hoje', null, { req_id: c.get('reqId'), ip_hmac: ip }, {});
      if (r.status !== 200 && r.status !== 404) throw erroDe(r);
      cacheCatalogo = { ate: agora() + 60_000, corpo: r.status === 200 ? r.corpo : null };
    }
    const corpo = cacheCatalogo.corpo;
    if (!corpo) throw new ErroApi('NAO_ENCONTRADO', MSG.NAO_ENCONTRADO as string);
    const itens = await Promise.all((corpo.itens as Obj[]).map(async (i) => ({
      codigo: i.codigo, titulo: String(i.titulo ?? '').slice(0, 120), tipo: i.tipo, preco_centavos: typeof i.preco_centavos === 'number' ? i.preco_centavos : null,
      preco_formatado: String(i.preco_formatado ?? ''), replica: i.replica === true, uf: i.uf, aprovado_em: i.aprovado_em,
      foto: i.foto ? { id: i.foto.id, alt: String(i.foto.alt || 'Foto da peça').slice(0, 180), largura: i.foto.largura, altura: i.foto.altura, url: (await montarLink(k, i.foto.id, '480', 'p', agora())).url } : null
    })));
    return c.json(saida('GET /catalogos/hoje', 200, { gerado_em: corpo.gerado_em, itens }));
  });

  // ------------------------------------------------------------------ Radar de Garimpo (público, 0460)
  const fotoCard = async (f: Obj | null | undefined, k: string): Promise<Obj | null> => (f ? {
    id: f.id, url: (await montarLink(k, f.id, '480', 'p', agora())).url, alt: String(f.alt || 'Foto da peça').slice(0, 200), largura: f.largura, altura: f.altura
  } : null);
  app.get('/api/garimpo', async (c) => {
    const ip = await limitar(c);
    const k = c.get('config').midiaHmac;
    if (!k) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    const r0 = (rotaDe('GET /garimpo').entrada.query as z.ZodType).safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!r0.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const qy = r0.data as Obj;
    const lim = typeof qy.limite === 'number' ? qy.limite : 24;
    let guardado = cacheGarimpo.get(lim);
    if (!guardado || guardado.ate <= agora()) {
      const r = await rpc('garimpo_publicos', null, { req_id: c.get('reqId'), ip_hmac: ip }, { limite: lim });
      if (r.status !== 200) throw erroDe(r);
      guardado = { ate: agora() + 5 * 60_000, corpo: r.corpo };
      cacheGarimpo.set(lim, guardado);
    }
    const itens = await Promise.all((guardado.corpo.itens as Obj[]).map(async (a) => ({ ...a, foto: await fotoCard(a.foto, k) })));
    return c.json(saida('GET /garimpo', 200, { itens }));
  });
  app.get('/api/anuncios/:codigo/garimpo', async (c) => {
    const ip = await limitar(c);
    const m = /^NUM-(\d{4,9})$/.exec(c.req.param('codigo') ?? '');
    if (!m) throw new ErroApi('NAO_ENCONTRADO', 'Anúncio não encontrado.');
    const r = await rpc('anuncio_garimpo', null, { req_id: c.get('reqId'), ip_hmac: ip }, { numero: Number(m[1]) });
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', 'Anúncio não encontrado.');
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /anuncios/:codigo/garimpo', 200, { indicio: r.corpo.indicio ?? null, abaixo: r.corpo.abaixo ?? null, mercado: r.corpo.mercado ?? null }));
  });

  // ------------------------------------------------------------------ Indício da IA no anúncio do vendedor (F7)
  const idOk = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  app.get('/api/meus-anuncios/:id/indicio', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const id = c.req.param('id') ?? '';
    if (!idOk(id)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const r = await rpc('anuncio_indicio_ler', hash, ctx, { anuncio_id: id.toLowerCase() });
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', 'Anúncio não encontrado.');
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /meus-anuncios/:id/indicio', 200, { indicio: r.corpo.indicio ?? null, mostrar: r.corpo.mostrar === true }));
  });
  app.put('/api/meus-anuncios/:id/indicio', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const id = c.req.param('id') ?? '';
    if (!idOk(id)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const b = corpoValidado(c, rotaDe('PUT /meus-anuncios/:id/indicio').entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('anuncio_indicio_mostrar', hash, ctx, { anuncio_id: id.toLowerCase(), mostrar: b.mostrar });
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', 'Anúncio ou indício não encontrado.');
    if (r.status !== 200) throw erroDe(r);
    cacheGarimpo.clear();
    return c.json(saida('PUT /meus-anuncios/:id/indicio', 200, { indicio: r.corpo.indicio ?? null, mostrar: r.corpo.mostrar === true }));
  });

  // ------------------------------------------------------------------ Meu Álbum (0460)
  app.get('/api/album', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('album_listar', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /album', 200, r.corpo));
  });
  app.post('/api/album', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const b = corpoValidado(c, rotaDe('POST /album').entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('album_adicionar', hash, ctx, { texto: b.texto });
    if (r.status !== 201) throw r.status === 429 ? new ErroApi('LIMITE_ATINGIDO', 'O álbum já tem 200 peças. Apague alguma para incluir outra.') : erroDe(r);
    return c.json(saida('POST /album', 201, r.corpo), 201);
  });
  app.delete('/api/album/:id', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const id = c.req.param('id') ?? '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const r = await rpc('album_remover', hash, ctx, { id: id.toLowerCase() });
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', 'Essa peça já saiu do álbum.');
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('DELETE /album/:id', 200, r.corpo));
  });

  // ------------------------------------------------------------------ Facebook: consentimento do vendedor
  const situacao = (c: Contexto, s: Obj) => ({
    consentido: s.consentido === true, consentido_em: iso(s.consentido_em), canal_ligado: s.canal_ligado === true, publicados: int(s.publicados), pagina_url: paginaUrl(c)
  });
  app.get('/api/conta/facebook', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('facebook_situacao', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /conta/facebook', 200, situacao(c, r.corpo)));
  });
  app.put('/api/conta/facebook', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const b = corpoValidado(c, rotaDe('PUT /conta/facebook').entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('facebook_consentir', hash, ctx, { consentir: b.consentir, ...(b.versao !== undefined ? { versao: b.versao } : {}) });
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('PUT /conta/facebook', 200, situacao(c, r.corpo)));
  });

  // ------------------------------------------------------------------ Facebook: painel do admin e verificação da página
  const painel = (c: Contexto, a: Obj, verificacao?: Obj) => ({
    configurado: Boolean(c.get('config').facebook), pagina_url: paginaUrl(c), ligado: a.ligado === true,
    estado: ['ok', 'degradado'].includes(a.estado) ? a.estado : 'desligado',
    erro_codigo: typeof a.erro_codigo === 'string' && ERRO.test(a.erro_codigo) ? a.erro_codigo : null,
    ultima_checagem: iso(a.ultima_checagem), versao: int(a.versao) || 1,
    fila: { publicar: int(a.fila?.publicar), publicados: int(a.fila?.publicados), retirar: int(a.fila?.retirar), retirar_com_falha: int(a.fila?.retirar_com_falha), descartados_7d: int(a.fila?.descartados_7d), publicados_24h: int(a.fila?.publicados_24h) },
    consentimentos: int(a.consentimentos),
    vitrine: a.vitrine && typeof a.vitrine === 'object' ? {
      semana: String(a.vitrine.semana), estado: a.vitrine.estado, itens: int(a.vitrine.itens), publicado_em: iso(a.vitrine.publicado_em),
      erro_codigo: typeof a.vitrine.erro_codigo === 'string' && ERRO.test(a.vitrine.erro_codigo) ? a.vitrine.erro_codigo : null
    } : null,
    comentarios: a.comentarios && typeof a.comentarios === 'object' ? {
      erro_codigo: typeof a.comentarios.erro_codigo === 'string' && ERRO.test(a.comentarios.erro_codigo) ? a.comentarios.erro_codigo : null,
      ok_em: iso(a.comentarios.ok_em), respondidos_7d: int(a.comentarios.respondidos_7d)
    } : null,
    ...(verificacao ? { verificacao } : {})
  });
  // ------------------------------------------------------------------ pessoas cadastradas (0470, só admin)
  // 0490: lista de espera dos planos (página /planos) e o quadro "Planos e uso" do /admin.
  app.get('/api/planos/lista', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('lista_espera_ler', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    c.header('Cache-Control', 'no-store');
    return c.json(saida('GET /planos/lista', 200, r.corpo));
  });
  app.put('/api/planos/lista', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const b = corpoValidado(c, rotaDe('PUT /planos/lista').entrada.corpo as z.ZodType) as Obj;
    const r = await rpc('lista_espera_marcar', hash, ctx, { vendedor: b.vendedor, radar: b.radar });
    if (r.status !== 200) throw erroDe(r);
    c.header('Cache-Control', 'no-store');
    return c.json(saida('PUT /planos/lista', 200, r.corpo));
  });
  app.get('/api/admin/planos', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('admin_planos', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    c.header('Cache-Control', 'no-store');
    return c.json(saida('GET /admin/planos', 200, r.corpo));
  });
  app.get('/api/admin/contas', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r0 = (rotaDe('GET /admin/contas').entrada.query as z.ZodType).safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!r0.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const qy = r0.data as Obj;
    const r = await rpc('admin_contas', hash, ctx, { ...(qy.busca ? { busca: qy.busca } : {}), ...(qy.estado ? { estado: qy.estado } : {}), ...(qy.limite ? { limite: qy.limite } : {}) });
    if (r.status !== 200) throw erroDe(r);
    c.header('Cache-Control', 'no-store');
    return c.json(saida('GET /admin/contas', 200, r.corpo));
  });
  app.post('/api/admin/contas/:id/dado', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = (rotaDe('POST /admin/contas/:id/dado').entrada.params as z.ZodType).safeParse({ id: c.req.param('id') });
    if (!p.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const id = String((p.data as Obj).id).toLowerCase();
    const b = corpoValidado(c, rotaDe('POST /admin/contas/:id/dado').entrada.corpo as z.ZodType) as Obj;
    c.header('Cache-Control', 'no-store');
    const r = await rpc('admin_conta_dado', hash, ctx, { conta_id: id, dado: b.dado, motivo: b.motivo });
    if (r.status === 429) throw new ErroApi('LIMITE_ATINGIDO', 'Você já viu o limite de dados pessoais de hoje. Amanhã libera de novo.');
    if (r.status === 404) throw new ErroApi('NAO_ENCONTRADO', b.dado === 'email' ? 'Esta conta não tem e-mail guardado.' : 'Esta conta não cadastrou telefone de contato.');
    if (r.status !== 200) throw erroDe(r);
    const k = r.corpo;
    const cfg = c.get('config');
    const chaves = b.dado === 'email' ? cfg.contas?.cifra : cfg.contato?.cifra;
    const chave = chaves && typeof k.versao === 'number' ? chaves[k.versao] : undefined;
    const conta = typeof k.conta_id === 'string' && k.conta_id.toLowerCase() === id ? k.conta_id : null;
    const valor = chave && conta && typeof k.cifrado === 'string' && typeof k.nonce === 'string'
      ? await decifrarAes(chave, k.cifrado, k.nonce, `${conta}|${b.dado === 'email' ? 'email' : 'telefone'}|${k.versao}`) : null;
    if (!valor) {
      d.log({ evento: 'dado_contato_ilegivel' });   // sem o dado nem a conta no log
      throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    }
    return c.json(saida('POST /admin/contas/:id/dado', 200, { dado: b.dado, valor, restantes_hoje: int(k.restantes_hoje) }));
  });

  app.get('/api/admin/facebook', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = await rpc('facebook_admin', hash, ctx);
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('GET /admin/facebook', 200, painel(c, r.corpo)));
  });
  app.post('/api/admin/facebook/verificar', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    corpoValidado(c, rotaDe('POST /admin/facebook/verificar').entrada.corpo as z.ZodType);
    // papel de admin antes de qualquer chamada à Meta; a senha confirmada é conferida pelo banco ao gravar
    const a = await rpc('facebook_admin', hash, ctx);
    if (a.status !== 200) throw erroDe(a);
    const cfg = c.get('config').facebook;
    let ok = false; let codigo: string | null = 'SEM_CREDENCIAL'; let nome: string | null = null;
    if (cfg) {
      const q = await d.fabricaFacebook(cfg).quemSou();
      if (q.tipo === 'ok' && q.id === cfg.paginaId) { ok = true; codigo = null; nome = q.nome || null; }
      else codigo = q.tipo === 'ok' ? 'PAGINA_ERRADA' : q.codigo;   // token de outra página ou de perfil pessoal: recusa (A90)
    }
    const r = await rpc('facebook_verificado', hash, ctx, ok ? { ok: true } : { ok: false, codigo });
    if (r.status !== 200) throw erroDe(r);
    return c.json(saida('POST /admin/facebook/verificar', 200, painel(c, r.corpo, { ok, codigo, pagina_nome: nome })));
  });
}
