/**
 * Rotas de anúncio do M1 (L3B1b), exatamente como no contrato v2: busca e detalhe públicos, meus anúncios, fotos (processador e Storage
 * SIMULADOS), links de mídia assinados, /midia/:id/:tam e o HTML de /anuncio/:codigo. Nenhuma rota recebe telefone; nenhuma resposta pública traz contato.
 * Papel, dono e visibilidade vêm só do banco (RPCs); aqui só validação, mapeamento ao contrato e links.
 */
import type { Hono } from 'hono';
import {
  AnuncioDono, CODIGOS_ERRO, DetalheAnuncioPublico, FotoUpload, ListaAnuncios, ListaAnunciosDono, ResultadoAcao, ROTAS_M1, TiposPeca, UrlsMidia,
  type CodigoErro
} from '@balcao/shared/contratos';
import type { z } from 'zod';
import type { Env } from './config.ts';
import { bytes, sha256Hex } from './cripto.ts';
import { ErroApi, erroFotoRepetida } from './erros.ts';
import { MODELO_PADRAO, paginaAnuncio, paginaNaoEncontrada } from './html-anuncio.ts';
import { ipHmac } from './ip.ts';
import { conferirLink, montarLink } from './midia.ts';
import type { ArmazenamentoPort, Banco, FuncaoRpc, ProcessadorPort, RespostaRpc } from './portas.ts';
import { COOKIE_SESSAO, lerCookie } from './rotas-contas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, CorpoFluxo, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DepsAnuncios {
  banco: Banco;
  ipConfiavel: IpConfiavel;
  log: (e: Record<string, unknown>) => void;
  processador?: ProcessadorPort;
  armazenamento?: ArmazenamentoPort;
  /** index.html do build da SPA (no Pages vem do binding de arquivos). Sem ele, um modelo mínimo. */
  modeloHtml?: () => Promise<string | null>;
  agora: () => number;
  /** Buscas públicas por minuto e por IP (por instância; o limite entre instâncias é do Cloudflare, L9). */
  buscaPorMinuto?: number;
}

const MSG: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.', VALIDACAO: 'Dados inválidos. Confira os campos.', NAO_ENCONTRADO: 'Não encontrado.',
  LIMITE_ATINGIDO: 'Muitas tentativas. Tente novamente mais tarde.', INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.',
  VERSAO_ALTERADA: 'O anúncio mudou. Recarregue e tente de novo.', FOTO_EM_USO: 'A foto está em uso em um anúncio.',
  VALIDACAO_INCOMPLETA: 'Faltam campos, fotos ou declarações para enviar.', LIMITE_ANUNCIOS: 'Limite de anúncios ativos e pendentes atingido.',
  CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.', CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.',
  IDEMPOTENCIA_CONFLITO: 'A mesma chave foi usada com outro conteúdo.', IMAGEM_INVALIDA: 'A imagem não pôde ser lida. Use JPEG, PNG ou WebP.',
  PROCESSADOR_INDISPONIVEL: 'O processamento de fotos está indisponível. Tente mais tarde.',
  COTA_ARMAZENAMENTO: 'O espaço para fotos do Balcão está cheio por agora. Tente mais tarde.', CSRF_INVALIDO: 'Não foi possível confirmar a requisição.'
};
const rotaDe = (id: string) => {
  const r = ROTAS_M1.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const corpoDe = (id: string): z.ZodType => rotaDe(id).entrada.corpo as z.ZodType;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** M2 (A55): o 422 do envio pode trazer `campos` do banco (hoje só `conferencia_ia`). Só chave a-z_ e texto curto passam. */
function camposDoBanco(c: CodigoErro, v: unknown): Record<string, string> | undefined {
  if (c !== 'VALIDACAO_INCOMPLETA' || !v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, x]) => /^[a-z_]{1,40}$/.test(k) && typeof x === 'string' && x.length <= 300).slice(0, 10)) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
}

function canonico(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonico).join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonico((v as Obj)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** Tipos de peça e campos (GET /api/tipos-peca). O robô do WhatsApp usa os mesmos campos obrigatórios. */
export const TIPOS_PECA = TiposPeca.parse({
  tipos: [
    { tipo: 'moeda', rotulo: 'Moeda', fotos_minimas: 2, campos: [{ chave: 'pais', rotulo: 'País', tipo: 'texto', obrigatorio: false }, { chave: 'denominacao', rotulo: 'Denominação', tipo: 'texto', obrigatorio: false }, { chave: 'periodo', rotulo: 'Período', tipo: 'lista', obrigatorio: false, opcoes: ['Brasil Colônia', 'Império', 'República', 'Plano Real', 'Mundial'] }, { chave: 'ano', rotulo: 'Ano', tipo: 'numero', obrigatorio: false }, { chave: 'material', rotulo: 'Material', tipo: 'texto', obrigatorio: false }, { chave: 'peso_g', rotulo: 'Peso', tipo: 'numero', obrigatorio: false, unidade: 'g' }, { chave: 'diametro_mm', rotulo: 'Diâmetro', tipo: 'numero', obrigatorio: false, unidade: 'mm' }] },
    { tipo: 'cedula', rotulo: 'Cédula', fotos_minimas: 2, campos: [{ chave: 'pais', rotulo: 'País', tipo: 'texto', obrigatorio: false }, { chave: 'denominacao', rotulo: 'Denominação', tipo: 'texto', obrigatorio: false }, { chave: 'ano', rotulo: 'Ano', tipo: 'numero', obrigatorio: false }, { chave: 'serie', rotulo: 'Série', tipo: 'texto', obrigatorio: false }] },
    { tipo: 'selo', rotulo: 'Selo', fotos_minimas: 2, campos: [{ chave: 'pais', rotulo: 'País', tipo: 'texto', obrigatorio: false }, { chave: 'denominacao', rotulo: 'Valor facial', tipo: 'texto', obrigatorio: false }, { chave: 'ano', rotulo: 'Ano', tipo: 'numero', obrigatorio: false }] },
    { tipo: 'medalha', rotulo: 'Medalha', fotos_minimas: 2, campos: [{ chave: 'material', rotulo: 'Material', tipo: 'texto', obrigatorio: false }] },
    { tipo: 'outro', rotulo: 'Outros', fotos_minimas: 2, campos: [] }
  ]
});

/** Resposta de erro do banco no envelope da API (mesmas mensagens em todas as rotas de anúncio e foto). */
export const erroDe = (r: RespostaRpc): ErroApi => {
  const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
  const espera = { ...(typeof r.corpo.tentar_em === 'string' ? { tentarEm: r.corpo.tentar_em } : {}), ...(typeof r.corpo.retry_after === 'number' ? { retryAfter: r.corpo.retry_after } : {}) };
  if (r.status === 429) return new ErroApi('LIMITE_ATINGIDO', MSG.LIMITE_ATINGIDO as string, undefined, espera);
  if (cod === 'FOTO_REPETIDA') return erroFotoRepetida(r.corpo);
  if (Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) { const c = cod as CodigoErro; return new ErroApi(c, MSG[c] ?? 'Não foi possível concluir a ação.', camposDoBanco(c, r.corpo.campos)); }
  return new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
};

/** O que o caminho da foto precisa (rota do site e robô do WhatsApp). */
export interface DepsFoto {
  banco: Banco;
  log: (e: Record<string, unknown>) => void;
  processador?: ProcessadorPort | undefined;
  armazenamento?: ArmazenamentoPort | undefined;
}

/**
 * Trava de 95% (A46, 0160): banco ou fotos em 'bloqueio' (medidos de hora em hora pelo tick, 0490) recusam foto nova com 507
 * COTA_ARMAZENAMENTO. Falha ao consultar não trava: sem medida não se bloqueia ('sem_dado'), e a reserva logo depois já falharia.
 */
export async function cotaBloqueia(banco: Banco, ctx: Record<string, unknown>, log: (e: Record<string, unknown>) => void): Promise<boolean> {
  try {
    const r = await banco.chamar('cota_verificar', null, ctx, {});
    if (r.status !== 200) { log({ evento: 'cota_verificar_falhou', status: r.status }); return false; }
    if (r.corpo.bloqueia === true) { log({ evento: 'cota_bloqueio', banco: r.corpo.banco, arquivos: r.corpo.arquivos }); return true; }
    return false;
  } catch { log({ evento: 'banco_indisponivel', fn: 'cota_verificar' }); return false; }
}

/**
 * Caminho único de uma foto nova (POST /api/fotos e o robô do WhatsApp): reserva no banco (limites da conta), processador
 * (assinatura, tamanho real e conteúdo; grava os dois WebP), conclusão. Falhas liberam a vaga como na rota do site e viram ErroApi.
 * `hash` = sessão da conta (cookie no site; sessão curta do robô, 0430). `tipo` declarado é só informativo.
 */
export async function receberFoto(d: DepsFoto, hash: string, ctx: Record<string, unknown>, f: CorpoFluxo, tipo: string): Promise<{ id: string; largura: number; altura: number }> {
  if (await cotaBloqueia(d.banco, ctx, d.log)) throw new ErroApi('COTA_ARMAZENAMENTO', MSG.COTA_ARMAZENAMENTO as string);
  let res: RespostaRpc;
  try { res = await d.banco.chamar('foto_reservar', hash, ctx, {}); } catch { d.log({ evento: 'banco_indisponivel', fn: 'foto_reservar' }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  if (res.status !== 201) throw erroDe(res);
  const fotoId = String(res.corpo.foto_id);
  const liberar = async (): Promise<void> => { try { await d.banco.chamar('foto_apagar', hash, ctx, { id: fotoId }); } catch { /* a reserva vence sozinha */ } };
  if (!d.processador || !d.armazenamento) { await liberar(); throw new ErroApi('PROCESSADOR_INDISPONIVEL', MSG.PROCESSADOR_INDISPONIVEL as string); }
  // Erro lançado pelo processador (fluxo cortado etc.) vale como indisponível: libera a vaga na hora, sem esperar vencer.
  const p = await d.processador.processar(f.fluxo, f.tamanho, fotoId, tipo).catch(() => ({ tipo: 'indisponivel' as const }));
  const chaves = [`${fotoId}/1600.webp`, `${fotoId}/480.webp`];
  // Indisponível pode ter deixado um dos arquivos (a função grava os dois): apaga e só então libera a vaga.
  const apagarArquivos = async (): Promise<boolean> => (await Promise.all(chaves.map((k) => d.armazenamento?.apagar(k)))).every(Boolean);
  const errado = f.falha();
  if (errado) {
    if (p.tipo === 'invalida' || (await apagarArquivos())) await liberar();
    if (errado === 'grande') throw new ErroApi('CORPO_GRANDE', 'Corpo acima do limite permitido.');
    throw new ErroApi('VALIDACAO', 'O tamanho do corpo difere do Content-Length.');
  }
  if (p.tipo === 'invalida') {
    // a vaga de processamento sai na hora; a linha fica e conta no limite diário (0200)
    try { await d.banco.chamar('foto_recusar', hash, ctx, { id: fotoId }); } catch { /* a reserva vence sozinha */ }
    throw new ErroApi('IMAGEM_INVALIDA', MSG.IMAGEM_INVALIDA as string);
  }
  if (p.tipo === 'indisponivel') {
    if (await apagarArquivos()) await liberar();
    throw new ErroApi('PROCESSADOR_INDISPONIVEL', MSG.PROCESSADOR_INDISPONIVEL as string);
  }
  let fim: RespostaRpc;
  try {
    fim = await d.banco.chamar('foto_concluir', hash, ctx, { foto_id: fotoId, bytes: p.bytes, largura: p.largura, altura: p.altura, sha256: p.shaPixels, assinatura: p.assinatura });
  } catch { d.log({ evento: 'banco_indisponivel', fn: 'foto_concluir' }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  if (fim.status !== 201) { await apagarArquivos(); throw erroDe(fim); }
  return { id: fotoId, largura: p.largura, altura: p.altura };
}

export function registrarRotasAnuncios(app: App, d: DepsAnuncios): void {
  const cache = new Map<string, { bytes: Uint8Array<ArrayBuffer>; ate: number }>();
  const janelas = new Map<string, { inicio: number; n: number }>();
  const limiteBusca = d.buscaPorMinuto ?? 60;

  const rpc = async (fn: FuncaoRpc, hash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown> = {}): Promise<RespostaRpc> => {
    try { return await d.banco.chamar(fn, hash, ctx, dados); } catch { d.log({ evento: 'banco_indisponivel', fn }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  };
  const ok = (r: RespostaRpc, ...s: number[]): Obj => { if (!s.includes(r.status)) throw erroDe(r); return r.corpo; };
  const ctxDe = async (c: Contexto): Promise<Record<string, unknown>> => ({ req_id: c.get('reqId'), ip_hmac: await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave) });
  const chave = (c: Contexto): string => { const k = c.get('config').midiaHmac; if (!k) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); return k; };

  /** Dono: cookie obrigatório; CSRF nas escritas. Quem decide o resto (ativo, dono, estado) é o banco. */
  async function dono(c: Contexto, escrita: boolean) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MSG.NAO_AUTENTICADO as string);
    if (escrita && !igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', MSG.CSRF_INVALIDO as string);
    return { token, hash: await sha256Hex(bytes(token)), ctx: await ctxDe(c) };
  }
  const paramId = (c: Contexto): string => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    return id.toLowerCase();
  };
  const linkPublico = async (c: Contexto, id: string, tam: string): Promise<string> => (await montarLink(chave(c), id, tam, 'p', d.agora())).url;
  async function foto(c: Contexto, f: Obj, tam: string) {
    return { id: f.id, url: await linkPublico(c, f.id, tam), alt: f.alt || 'Foto da peça', largura: f.largura, altura: f.altura };
  }
  async function anuncioDono(c: Contexto, a: Obj, sessaoHash: string) {
    const { procedencia: _p, ...resto } = a; void _p;
    const fotos = await Promise.all((a.fotos as Obj[]).map(async (f) => ({ ...f, url_privada: (await montarLink(chave(c), f.id, '1600', 'd', d.agora(), sessaoHash)).url })));
    return AnuncioDono.parse({ ...resto, fotos });
  }

  // ---------------------------------------------------------------- GET /api/tipos-peca
  app.get('/api/tipos-peca', (c) => c.json(TIPOS_PECA));

  // ---------------------------------------------------------------- busca e detalhe públicos
  app.get('/api/anuncios', async (c) => {
    const ip = await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave);
    const t = d.agora();
    if (janelas.size > 5000) for (const [k, v] of janelas) if (t - v.inicio > 60_000) janelas.delete(k);
    const j = janelas.get(ip);
    if (!j || t - j.inicio >= 60_000) janelas.set(ip, { inicio: t, n: 1 });
    else if (++j.n > limiteBusca) {
      const quando = j.inicio + 60_000;
      throw new ErroApi('LIMITE_ATINGIDO', MSG.LIMITE_ATINGIDO as string, undefined, { tentarEm: new Date(quando).toISOString().replace(/\.\d{3}Z$/, 'Z'), retryAfter: Math.max(1, Math.ceil((quando - t) / 1000)) });
    }
    const url = new URL(c.req.url);
    const chaves = [...url.searchParams.keys()];
    if (new Set(chaves).size !== chaves.length) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const r = (rotaDe('GET /anuncios').entrada.query as z.ZodType).safeParse(Object.fromEntries(url.searchParams));
    if (!r.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string, Object.fromEntries(r.error.issues.slice(0, 10).map((i) => [i.path.join('.') || '_', i.message.slice(0, 200)])));
    const corpo = ok(await rpc('anuncios_publicos', null, await ctxDe(c), r.data as Record<string, unknown>), 200);
    const itens = await Promise.all((corpo.itens as Obj[]).map(async (a) => ({ ...a, foto: a.foto ? await foto(c, a.foto, '480') : null })));
    return c.json(ListaAnuncios.parse({ itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });

  async function detalhe(c: Contexto, codigo: string): Promise<Obj | null> {
    const m = /^NUM-(\d{4,9})$/.exec(codigo);
    if (!m) return null;
    const r = await rpc('anuncio_publico', null, await ctxDe(c), { numero: Number(m[1]) });
    if (r.status === 404) return null;
    return ok(r, 200);
  }
  app.get('/api/anuncios/:codigo', async (c) => {
    const a = await detalhe(c, c.req.param('codigo') ?? '');
    if (!a) throw new ErroApi('NAO_ENCONTRADO', MSG.NAO_ENCONTRADO as string); // uniforme: inexistente, malformado, pausado, removido, conta suspensa
    const fotos = await Promise.all((a.fotos as Obj[]).map(async (f) => ({ ...(await foto(c, f, '1600')), papel: f.papel, ordem: f.ordem })));
    const principal = a.fotos[0] ? await foto(c, a.fotos[0], '480') : null;
    return c.json(DetalheAnuncioPublico.parse({
      codigo: a.codigo, titulo: a.titulo, tipo: a.tipo, categoria: a.categoria, preco_centavos: a.preco_centavos, preco_formatado: a.preco_formatado, replica: a.replica,
      estado: a.estado, foto: principal, vendedor: a.vendedor, id: a.id, descricao: a.descricao, quantidade: a.quantidade, campos_dominio: a.campos_dominio, fotos,
      preco_por_peca: a.preco_por_peca, publicado_em: a.publicado_em, faixa: a.faixa, ficha_numista: a.ficha_numista ?? null
    }));
  });

  // ---------------------------------------------------------------- HTML de /anuncio/:codigo (fora de /api)
  app.get('/anuncio/:codigo', async (c) => {
    const modelo = (await d.modeloHtml?.()) ?? MODELO_PADRAO;
    const cab = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    const a = await detalhe(c, c.req.param('codigo') ?? '');
    if (!a) return c.body(paginaNaoEncontrada(modelo), 404, cab);
    // Endereço fixo (não vence): o Facebook e o WhatsApp guardam o og:image e buscam a imagem de novo mais tarde; o link
    // temporário de 5 a 10 min virava "link indisponível" no post (07/12/2026).
    const img = a.fotos[0] ? `${c.get('config').siteOrigin}/anuncio/${String(a.codigo).slice(1)}/foto` : null;
    return c.body(paginaAnuncio(modelo, { titulo: a.titulo, descricao: a.descricao, url: `${c.get('config').siteOrigin}/anuncio/${String(a.codigo).slice(1)}`, imagem: img, preco: a.preco_formatado }), 200, cab);
  });

  /** Foto 1600 do cache (1 h) ou do Storage; só para foto pública. */
  async function lerPublica(id: string, tam: string): Promise<Uint8Array<ArrayBuffer> | null | 'erro'> {
    const chaveObj = `${id}/${tam}.webp`;
    const hit = cache.get(chaveObj);
    if (hit && hit.ate > d.agora()) return hit.bytes;
    if (!d.armazenamento) return 'erro';
    const dados = await d.armazenamento.ler(chaveObj);
    if (dados && dados !== 'erro') { if (cache.size >= 200) cache.delete(cache.keys().next().value as string); cache.set(chaveObj, { bytes: dados, ate: d.agora() + 3_600_000 }); }
    return dados;
  }

  // Primeira foto do anúncio por um endereço fixo (og:image). Mesma regra da página do anúncio: pausado, removido ou de conta
  // suspensa dá 404; vendido sem pausa bloqueadora continua mostrando a foto, como a página. Cache curto para a retirada valer logo.
  app.get('/anuncio/:codigo/foto', async (c) => {
    const nao = (status: 404 | 503) => c.body(null, status, { 'cache-control': 'no-store' });
    let a: Obj | null;
    try { a = await detalhe(c, c.req.param('codigo') ?? ''); } catch { return nao(503); }
    const id = a?.fotos?.[0]?.id;
    if (typeof id !== 'string' || !UUID.test(id)) return nao(404);
    const dados = await lerPublica(id.toLowerCase(), '1600');
    if (dados === 'erro') return nao(503);
    if (!dados) return nao(404);
    return c.body(dados, 200, { 'content-type': 'image/webp', 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=600' });
  });

  // ---------------------------------------------------------------- mídia
  app.get('/api/midia/urls', async (c) => {
    const r = (rotaDe('GET /midia/urls').entrada.query as z.ZodType).safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!r.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const ids = String((r.data as { ids: string }).ids).split(',').map((x) => x.toLowerCase());
    const token = lerCookie(c);
    const hash = token ? await sha256Hex(bytes(token)) : null;
    const corpo = ok(await rpc('midia_conferir', hash, await ctxDe(c), { ids }), 200);
    const urls = await Promise.all((corpo.itens as Obj[]).map(async (f) => {
      const l = f.publica ? await montarLink(chave(c), f.id, '1600', 'p', d.agora()) : await montarLink(chave(c), f.id, '1600', 'd', d.agora(), hash ?? '');
      return { id: f.id, url: l.url, expira_em: l.expiraEm };
    }));
    return c.json(UrlsMidia.parse({ urls }));
  });

  app.get('/midia/:id/:tam', async (c) => {
    const nao = (status: 403 | 404 | 503) => c.body(null, status, { 'cache-control': 'no-store' });
    const id = (c.req.param('id') ?? '').toLowerCase(); const tam = c.req.param('tam') ?? '';
    const q = (n: string) => c.req.query(n) ?? '';
    if (!UUID.test(id) || (tam !== '480' && tam !== '1600')) return nao(404);
    const k = chave(c);
    const token = lerCookie(c);
    const sessao = token ? await sha256Hex(bytes(token)) : '';
    const v = await conferirLink(k, { id, tam, e: q('e'), a: q('a'), k: q('k'), sessao }, d.agora());
    if (!v.ok) return nao(403); // assinatura inválida, vencida, ou link de rascunho sem a mesma sessão
    // 1) assinatura conferida; 2) visibilidade no banco (sem resposta do banco: 503); só depois o cache
    let r: RespostaRpc;
    if (v.k === 'b') {
      // Backup (L7): só o tamanho 1600, só foto ativa e só enquanto há backup completo em andamento. Nunca vai para o cache.
      if (tam !== '1600' || !c.get('config').backup) return nao(404);
      try { r = await d.banco.chamar('backup_foto_conferir', null, await ctxDe(c), { id }); } catch { return nao(503); }
      if (r.status !== 200) return nao(503);
      if (r.corpo.ativa !== true || r.corpo.em_andamento !== true) return nao(404);
    } else {
      try { r = await d.banco.chamar('midia_conferir', v.k === 'd' ? sessao : null, await ctxDe(c), { ids: [id] }); } catch { return nao(503); }
      if (r.status !== 200) return nao(r.status === 429 ? 503 : 503);
      const item = (r.corpo.itens as Obj[]).find((x) => x.id === id);
      if (!item || (v.k === 'p' ? !item.publica : !item.dono)) return nao(404);
    }
    if (!d.armazenamento) return nao(503);
    const chaveObj = `${id}/${tam}.webp`;
    let dados: Uint8Array<ArrayBuffer> | null | 'erro';
    const hit = v.k === 'p' ? cache.get(chaveObj) : undefined;
    if (hit && hit.ate > d.agora()) dados = hit.bytes;
    else {
      dados = await d.armazenamento.ler(chaveObj);
      if (dados === 'erro') return nao(503);
      if (dados && v.k === 'p') { if (cache.size >= 200) cache.delete(cache.keys().next().value as string); cache.set(chaveObj, { bytes: dados, ate: d.agora() + 3_600_000 }); }
    }
    if (!dados) return nao(404);
    return c.body(dados, 200, {
      'content-type': 'image/webp', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
      'cache-control': v.k === 'p' ? `public, max-age=${Math.min(v.restanteS, 600)}` : 'private, no-store'
    });
  });

  // ---------------------------------------------------------------- fotos
  app.post('/api/fotos', async (c) => {
    const { hash, ctx } = await dono(c, true);
    // Plano B de D1 (prova R4): o BFF confere sessão, CSRF, Content-Length (≤ 8 MiB, no middleware) e a reserva, e repassa
    // o corpo em fluxo, sem ler. A assinatura (magic bytes), o tamanho real e o conteúdo são conferidos pelo processador.
    const f = c.get('corpoFluxo');
    if (!f || f.tamanho === 0) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const r = await receberFoto(d, hash, ctx, f, c.req.header('content-type') ?? '');
    const fotoId = r.id;
    return c.json(FotoUpload.parse({ id: fotoId, largura: r.largura, altura: r.altura, url_privada: (await montarLink(chave(c), fotoId, '1600', 'd', d.agora(), hash)).url }), 201);
  });

  /** Apaga os arquivos e só então a linha (a linha só sai depois do Storage). Falha do Storage deixa a foto em 'apagar' para a limpeza. */
  async function removerArquivos(ids: string[], ctx: Record<string, unknown>): Promise<number> {
    let n = 0;
    for (const id of ids) {
      if (!d.armazenamento) break;
      const a = await d.armazenamento.apagar(`${id}/1600.webp`); const b = await d.armazenamento.apagar(`${id}/480.webp`);
      if (a && b) { try { if ((await d.banco.chamar('fotos_apagar_concluir', null, ctx, { id })).status === 200) n++; } catch { /* tenta na próxima */ } }
    }
    return n;
  }
  app.delete('/api/fotos/:id', async (c) => {
    const { hash, ctx } = await dono(c, true);
    const id = paramId(c);
    const r = ok(await rpc('foto_apagar', hash, ctx, { id }), 200);
    if (r.estado === 'apagar') await removerArquivos([id], ctx);
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------- meus anúncios
  app.get('/api/meus-anuncios', async (c) => {
    const { hash, ctx } = await dono(c, false);
    const r = (rotaDe('GET /meus-anuncios').entrada.query as z.ZodType).safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!r.success) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
    const corpo = ok(await rpc('anuncios_dono', hash, ctx, r.data as Record<string, unknown>), 200);
    const itens = (corpo.itens as Obj[]).map((a) => ({ id: a.id, codigo: a.codigo, estado: a.estado, titulo: a.titulo, preco_formatado: a.preco_formatado, versao: a.versao, atualizado_em: a.atualizado_em, pausas_abertas: a.pausas_abertas, decisao_recente: a.decisao_recente }));
    return c.json(ListaAnunciosDono.parse({ itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });
  app.post('/api/meus-anuncios', async (c) => {
    const { hash, ctx } = await dono(c, true);
    const b = corpoValidado(c, corpoDe('POST /meus-anuncios')) as Obj;
    const idem = c.req.header('idempotency-key');
    const extra: Obj = {};
    if (idem !== undefined) {
      if (!UUID.test(idem)) throw new ErroApi('VALIDACAO', MSG.VALIDACAO as string);
      extra.idem_chave = idem.toLowerCase(); extra.idem_hash = await sha256Hex(bytes(canonico(b)));
    }
    const a = ok(await rpc('anuncio_criar', hash, ctx, { ...b, ...extra }), 201);
    return c.json(await anuncioDono(c, a, hash), 201);
  });
  app.get('/api/meus-anuncios/:id', async (c) => {
    const { hash, ctx } = await dono(c, false);
    return c.json(await anuncioDono(c, ok(await rpc('anuncio_dono', hash, ctx, { id: paramId(c) }), 200), hash));
  });
  app.put('/api/meus-anuncios/:id', async (c) => {
    const { hash, ctx } = await dono(c, true);
    const id = paramId(c);
    const b = corpoValidado(c, corpoDe('PUT /meus-anuncios/:id')) as Obj;
    return c.json(await anuncioDono(c, ok(await rpc('anuncio_editar', hash, ctx, { ...b, id }), 200), hash));
  });
  app.patch('/api/meus-anuncios/:id/preco', async (c) => {
    const { hash, ctx } = await dono(c, true);
    const id = paramId(c);
    const b = corpoValidado(c, corpoDe('PATCH /meus-anuncios/:id/preco')) as Obj;
    return c.json(await anuncioDono(c, ok(await rpc('anuncio_preco', hash, ctx, { ...b, id }), 200), hash));
  });
  app.post('/api/meus-anuncios/:id/acoes', async (c) => {
    const { hash, ctx } = await dono(c, true);
    const id = paramId(c);
    const b = corpoValidado(c, corpoDe('POST /meus-anuncios/:id/acoes')) as Obj;
    const r = ok(await rpc('anuncio_acao', hash, ctx, { ...b, id }), 200);
    return c.json(ResultadoAcao.parse({ id: r.id, estado: r.estado, versao: r.versao }));
  });
}

/** Limpeza de fotos (plano 11): marca vencidas, apaga os arquivos e só então as linhas. Chamada pelo tick. Devolve quantas linhas saíram. */
export async function limparFotos(banco: Banco, armazenamento: ArmazenamentoPort, log: (e: Record<string, unknown>) => void): Promise<number> {
  const ctx = { req_id: `limpeza-${crypto.randomUUID()}` };
  let n = 0;
  try {
    const r = await banco.chamar('fotos_apagar_listar', null, ctx, { limite: 50 });
    if (r.status !== 200) return 0;
    for (const id of r.corpo.ids as string[]) {
      const a = await armazenamento.apagar(`${id}/1600.webp`); const b = await armazenamento.apagar(`${id}/480.webp`);
      if (a && b && (await banco.chamar('fotos_apagar_concluir', null, ctx, { id })).corpo.removida === true) n++;
    }
  } catch { log({ evento: 'limpeza_fotos_falhou' }); }
  return n;
}
export { COOKIE_SESSAO };
