/**
 * O que POST /api/interno/tick faz depois de a assinatura valer (L6B2, plano 11 e 12). Cada passo é independente:
 * a falha de um não impede os outros, e nada aqui devolve dado pessoal (só contagens).
 *   1. api.tick_interno: fila vencida, sanções que terminaram, exclusões (fase 1 e etapas da fase 2), retenções e atividade diária.
 *   2. Jobs internos da fila: hoje só `apagar_auth` (etapa 4 da exclusão: apagar o usuário no Auth). Tipo desconhecido falha com código.
 *   3. Fotos na fila do Storage (L3B1b).
 */
import { hmacHex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import { comentarioGatilho, textoPost, textoResposta, textoVitrine, type ConfigFacebook, type FacebookPort } from './facebook.ts';
import { montarLink } from './midia.ts';
import { buscarMetal, type OpcoesMetal } from './metal.ts';
import { procurarFicha, type OpcoesNumista } from './numista.ts';
import { limparFotos } from './rotas-anuncios.ts';
import type { ArmazenamentoPort, AuthPort, Banco } from './portas.ts';

export interface DepsTick {
  banco: Banco;
  auth?: AuthPort;
  armazenamento?: ArmazenamentoPort;
  log: (e: Record<string, unknown>) => void;
  /** M4: página do Facebook (só com FACEBOOK_PAGINA_ID e FACEBOOK_TOKEN) e endereço do site para os links. */
  facebook?: { porta: FacebookPort; cfg: ConfigFacebook };
  site?: string;
  /** Chave dos links de mídia: o Facebook baixa as fotos pelo link público e temporário do site (0460). */
  midiaHmac?: string;
  /** 0480: ficha técnica pelo Numista (só com NUMISTA_API_KEY). */
  numista?: OpcoesNumista;
  /** 0510: cotação da prata e do ouro, 2 vezes por dia. */
  metal?: OpcoesMetal;
  agora?: () => number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAVE = /^[a-z_]{2,40}$/;
const inteiro = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** Achata a resposta do banco em contagens (o contrato ContagensTick só aceita inteiros >= 0 com chave a-z_). */
export function contagensDoBanco(corpo: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  const por = (chave: string, v: unknown): void => {
    const n = inteiro(v);
    if (n !== null && CHAVE.test(chave)) out[chave] = n;
  };
  for (const k of ['outbox_liberadas', 'sancoes_expiradas', 'exclusoes_processadas', 'exclusoes_concluidas', 'canais_a_verificar', 'cadastros_a_limpar', 'aguardando_diario']) por(k, corpo[k]);
  const fila = corpo.fila as Record<string, unknown> | undefined;
  if (fila && typeof fila === 'object') for (const k of ['pendentes', 'falhou', 'incertas']) por(`fila_${k}`, fila[k]);
  const ret = corpo.retencao as Record<string, unknown> | undefined;
  if (ret && typeof ret === 'object') for (const [k, v] of Object.entries(ret)) por(`retencao_${k}`.slice(0, 40), v);
  out.erros = Array.isArray(corpo.erros) ? corpo.erros.length : 0;
  return out;
}

async function jobsInternos(d: DepsTick & { auth: AuthPort }, reqId: string, lote: number): Promise<{ feitos: number; falhos: number }> {
  const ctx = { req_id: reqId };
  const executor = `bff-${reqId}`.slice(0, 64);
  const r = await d.banco.chamar('outbox_reservar', null, ctx, { executor, limite: lote, canais: ['interno'] });
  if (r.status !== 200 || !Array.isArray(r.corpo.itens)) throw new Error('reserva sem resposta válida');
  let feitos = 0;
  let falhos = 0;
  for (const j of r.corpo.itens as Array<{ id: number; tipo: string; alvo_id: string | null }>) {
    let codigo: string | null = null;
    if (j.tipo === 'apagar_auth' && typeof j.alvo_id === 'string' && UUID.test(j.alvo_id)) {
      if (!(await d.auth.apagarUsuario(j.alvo_id))) codigo = 'AUTH_INDISPONIVEL';
    } else {
      codigo = 'TIPO_DESCONHECIDO';
    }
    const fim = codigo === null
      ? await d.banco.chamar('outbox_concluir', null, ctx, { id: j.id, executor })
      : await d.banco.chamar('outbox_falhar', null, ctx, { id: j.id, executor, codigo });
    if (codigo === null && fim.status === 200) feitos++;
    else falhos++;
  }
  return { feitos, falhos };
}

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** O token é da página configurada (A90)? Outra página ou perfil pessoal = recusa e pausa. */
async function conferirPagina(fb: NonNullable<DepsTick['facebook']>): Promise<{ ok: true } | { ok: false; codigo: string; degradar: boolean }> {
  const q = await fb.porta.quemSou();
  if (q.tipo !== 'ok') return { ok: false, codigo: q.codigo, degradar: q.degradar };
  return q.id === fb.cfg.paginaId ? { ok: true } : { ok: false, codigo: 'PAGINA_ERRADA', degradar: true };
}

/**
 * Fila da página do Facebook (M4): o banco concilia e entrega os jobs (retiradas primeiro); aqui só a Graph API.
 * Antes da primeira publicação do lote, confere de quem é o token (A90): outra página ou perfil pessoal = recusa e pausa.
 */
/** Link público (5 a 10 min) de uma foto, que o Facebook baixa na hora. Sem chave de mídia: nenhum. */
async function linksFotos(ids: unknown, site: string, chave: string | undefined, agora: number): Promise<string[]> {
  if (!chave || !Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids.slice(0, 10)) if (typeof id === 'string' && UUID.test(id)) out.push(`${site}${(await montarLink(chave, id, '1600', 'p', agora)).url}`);
  return out;
}

export async function executarFacebook(d: { banco: Banco; log: DepsTick['log']; midiaHmac?: string; agora?: () => number }, fb: NonNullable<DepsTick['facebook']>, site: string, reqId: string): Promise<{ feitos: number; falhos: number }> {
  const ctx = { req_id: reqId };
  const executor = `bff-${reqId}`.slice(0, 64);
  const r = await d.banco.chamar('fb_reservar', null, ctx, { executor });
  if (r.status !== 200 || !Array.isArray(r.corpo.jobs)) throw new Error('reserva do facebook sem resposta válida');
  let pagina: { ok: true } | { ok: false; codigo: string; degradar: boolean } | null = null;
  // Canal recém-ligado ou saindo da pausa: confere de quem é o token e grava como checagem (ok tira o "SEM_CHECAGEM" do painel).
  if (r.corpo.checar === true) {
    pagina = await conferirPagina(fb);
    const ck = await d.banco.chamar('canal_checagem', null, ctx, { nome: 'facebook', ok: pagina.ok, ...(pagina.ok ? {} : { codigo: pagina.codigo }) });
    if (ck.status !== 200) d.log({ evento: 'facebook_checagem_sem_resposta', status: ck.status });
  }
  let feitos = 0; let falhos = 0;
  for (const j of r.corpo.jobs as Obj[]) {
    let res: Obj;
    if (j.acao === 'retirar') {
      const x = await fb.porta.retirar(String(j.post_id));
      res = x.tipo === 'falha' ? { resultado: 'falha', codigo: x.codigo, degradar: x.degradar } : { resultado: x.tipo };
    } else {
      if (!pagina) pagina = await conferirPagina(fb);
      if (!pagina.ok) d.log({ evento: 'facebook_pagina_recusada', codigo: pagina.codigo });
      const a = (j.anuncio ?? {}) as Obj;
      const codigo = String(a.codigo ?? `#NUM-${j.numero}`);
      if (!pagina.ok) res = { resultado: 'falha', codigo: pagina.codigo, degradar: pagina.degradar };
      else if (j.acao === 'conferir') {
        const x = await fb.porta.procurar(codigo);
        res = x.tipo === 'achado' ? { resultado: 'achado', post_id: x.postId } : x.tipo === 'nao_achado' ? { resultado: 'nao_achado' } : { resultado: 'falha', codigo: x.codigo, degradar: x.degradar };
      } else {
        const link = `${site}/anuncio/${codigo.replace(/^#/, '')}`;
        const texto = textoPost({ titulo: String(a.titulo ?? ''), preco_formatado: String(a.preco_formatado ?? ''), uf: String(a.uf ?? ''), codigo, replica: a.replica === true,
          tipo: String(a.tipo ?? ''), categoria: String(a.categoria ?? '') }, link);
        // 0460: post com todas as fotos; sem foto (ou sem chave de mídia), o post de link de antes
        const urls = await linksFotos(a.fotos, site, d.midiaHmac, (d.agora ?? Date.now)());
        const x = urls.length ? await fb.porta.publicarFotos(texto, urls) : await fb.porta.publicar(texto, link);
        res = x.tipo === 'ok' ? { resultado: 'ok', post_id: x.postId } : x.tipo === 'incerto' ? { resultado: 'incerto' } : { resultado: 'falha', codigo: x.codigo, degradar: x.degradar };
      }
    }
    const fim = await d.banco.chamar('fb_resultado', null, ctx, { anuncio_id: j.anuncio_id, executor, ...res });
    if (fim.status === 200 && res.resultado !== 'falha') feitos++;
    else falhos++;
  }
  return { feitos, falhos };
}

/** Vitrine semanal (0460): o banco decide quando (domingo, 10 h às 21 h) e o quê; aqui o post e a retirada da anterior. */
export async function executarVitrine(d: { banco: Banco; log: DepsTick['log']; midiaHmac?: string; agora?: () => number }, fb: NonNullable<DepsTick['facebook']>, site: string, reqId: string): Promise<number> {
  const ctx = { req_id: reqId };
  const executor = `bff-${reqId}`.slice(0, 64);
  const r = await d.banco.chamar('fb_vitrine_reservar', null, ctx, { executor });
  if (r.status !== 200) throw new Error('reserva da vitrine sem resposta válida');
  const job = r.corpo.job as Obj | null;
  if (!job) return 0;
  // A89: vitrine com peça que saiu (vendida, pausada, sem autorização) ou com mais de 7 dias é retirada da página
  if (typeof job.retirar === 'string') {
    const y = await fb.porta.retirar(job.retirar);
    const res = y.tipo === 'falha' ? { resultado: 'falha', codigo: y.codigo, degradar: y.degradar } : { resultado: 'ok' };
    const fim = await d.banco.chamar('fb_vitrine_resultado', null, ctx, { semana: job.semana, executor, ...res });
    if (fim.status !== 200) d.log({ evento: 'vitrine_resultado_sem_resposta', status: fim.status });
    return 0;
  }
  const itens = (Array.isArray(job.itens) ? job.itens : []) as Obj[];
  const agora = (d.agora ?? Date.now)();
  const urls = await linksFotos(itens.map((i) => i.foto_id), site, d.midiaHmac, agora);
  const texto = textoVitrine(itens.map((i) => ({ codigo: String(i.codigo), titulo: String(i.titulo), preco_formatado: String(i.preco_formatado), categoria: String(i.categoria), quantidade: Number(i.quantidade) })), site, new Date(agora));
  const x = urls.length ? await fb.porta.publicarFotos(texto, urls) : { tipo: 'falha' as const, codigo: 'SEM_FOTO', degradar: false };
  const retirados: string[] = [];
  if (x.tipo === 'ok') {
    for (const id of (Array.isArray(job.anteriores) ? job.anteriores : []) as unknown[]) {
      if (typeof id !== 'string') continue;
      const y = await fb.porta.retirar(id);
      if (y.tipo !== 'falha') retirados.push(id);
    }
  }
  const res = x.tipo === 'ok' ? { resultado: 'ok', post_id: x.postId } : x.tipo === 'incerto' ? { resultado: 'incerto' } : { resultado: 'falha', codigo: x.codigo, degradar: x.degradar };
  const fim = await d.banco.chamar('fb_vitrine_resultado', null, ctx, { semana: job.semana, executor, ...res, ...(retirados.length ? { retirados } : {}) });
  if (fim.status !== 200) d.log({ evento: 'vitrine_resultado_sem_resposta', status: fim.status });
  return x.tipo === 'ok' ? 1 : 0;
}

/**
 * Comentário-gatilho (0460): a cada 5 min o banco libera uma leitura; cada comentário que pede informação recebe o link uma vez
 * só (teto de 30 por hora). Sem permissão de leitura no token: pausa de 6 h, sem mexer no canal (a publicação segue).
 */
export async function executarComentarios(d: { banco: Banco; log: DepsTick['log']; midiaHmac?: string; agora?: () => number }, fb: NonNullable<DepsTick['facebook']>, site: string, reqId: string): Promise<number> {
  const ctx = { req_id: reqId };
  if (!d.midiaHmac) return 0;   // sem a chave não dá para embaralhar o id de quem comentou: não responde
  const r = await d.banco.chamar('fb_comentarios_reservar', null, ctx, { executor: `bff-${reqId}`.slice(0, 64) });
  if (r.status !== 200) throw new Error('reserva dos comentários sem resposta válida');
  if (r.corpo.checar !== true) return 0;
  const posts = (r.corpo.posts ?? {}) as Record<string, string>;
  let cota = typeof r.corpo.cota === 'number' ? r.corpo.cota : 0;
  const lista = await fb.porta.comentarios();
  if (lista.tipo !== 'ok') {
    await d.banco.chamar('fb_rotina_fim', null, ctx, { nome: 'comentarios', ok: false, codigo: lista.codigo, pausa_min: lista.codigo === 'SEM_PERMISSAO' ? 360 : 30 });
    return 0;
  }
  const limite = (d.agora ?? Date.now)() - 7 * 24 * 3600 * 1000;
  let respondidos = 0;
  for (const c of lista.itens) {
    if (cota <= 0) break;
    const alvo = posts[c.postId];
    if (!alvo || c.deId === fb.cfg.paginaId || !comentarioGatilho(c.texto)) continue;
    const em = Date.parse(c.em);
    if (Number.isFinite(em) && em < limite) continue;
    // uma resposta por pessoa e por post a cada 24 h: o banco recebe só um HMAC do id de quem comentou.
    // Sem o autor (a Meta às vezes omite), cada comentário conta por si; o teto de 30 por hora continua valendo.
    const autor_hash = await hmacHex(d.midiaHmac, c.deId ? `fb-autor:${c.deId}` : `fb-comentario:${c.id}`);
    const m = await d.banco.chamar('fb_comentario_marcar', null, ctx, { comentario_id: c.id, post_id: c.postId, autor_hash });
    if (m.status !== 200 || m.corpo.novo !== true) continue;
    cota--;
    const texto = textoResposta(alvo, site);
    let resultado: 'privada' | 'comentario' | 'falhou' = 'falhou';
    let codigo: string | undefined;
    const p = await fb.porta.responderPrivado(c.id, texto);
    if (p.tipo === 'ok') resultado = 'privada';
    else {
      const q = await fb.porta.responderComentario(c.id, texto);
      if (q.tipo === 'ok') resultado = 'comentario';
      else codigo = q.codigo;
    }
    await d.banco.chamar('fb_comentario_resultado', null, ctx, { comentario_id: c.id, resultado, ...(codigo ? { codigo } : {}) });
    if (resultado !== 'falhou') respondidos++;
  }
  await d.banco.chamar('fb_rotina_fim', null, ctx, { nome: 'comentarios', ok: true });
  return respondidos;
}

/** 0480: 1 moeda por tick, com prazo total curto (roda depois do Facebook, que tem o limite de 50 s do tick). O banco reserva a cota
 * do dia e devolve o que não foi usado. Devolve quantas fichas foram achadas (0 ou 1). */
export async function executarNumista(d: { banco: Banco; log: DepsTick['log']; numista: OpcoesNumista }, reqId: string): Promise<number> {
  const ctx = { req_id: reqId };
  const r = await d.banco.chamar('numista_pendentes', null, ctx, { limite: 1 });
  if (r.status !== 200 || !Array.isArray(r.corpo.itens)) return 0;
  let achadas = 0;
  for (const it of r.corpo.itens as Record<string, unknown>[]) {
    if (typeof it.chave !== 'string' || typeof it.pais !== 'string' || typeof it.denominacao !== 'string' || typeof it.ano !== 'number') continue;
    const res = await procurarFicha(d.numista, { pais: it.pais, denominacao: it.denominacao, ano: it.ano });
    await d.banco.chamar('numista_gravar', null, ctx, { chave: it.chave, situacao: res.situacao, consultas: res.consultas, ...(res.situacao === 'achado' ? res.ficha : {}) });
    if (res.situacao === 'achado') achadas++;
    if (res.situacao === 'erro' || res.situacao === 'cota') d.log({ evento: 'numista_' + res.situacao });
  }
  return achadas;
}

/** 0510: se a cotação do metal passou de 12 h, busca outra. Falhou: tenta no próximo tick; a guardada vale até 7 dias. */
export async function executarMetal(d: { banco: Banco; log: DepsTick['log']; metal: OpcoesMetal }, reqId: string): Promise<number> {
  const ctx = { req_id: reqId };
  const p = await d.banco.chamar('metal_pendente', null, ctx, {});
  if (p.status !== 200 || p.corpo.pendente !== true) return 0;
  const q = await buscarMetal(d.metal);
  if (!q) { d.log({ evento: 'metal_sem_cotacao' }); return 0; }
  const r = await d.banco.chamar('metal_gravar', null, ctx, { ...q });
  if (r.status !== 200) { d.log({ evento: 'metal_recusado' }); return 0; }
  return 1;
}

export async function executarTick(d: DepsTick, reqId: string, lote: number): Promise<Record<string, number>> {
  let r;
  try {
    r = await d.banco.chamar('tick_interno', null, { req_id: reqId }, { lote });
  } catch {
    d.log({ evento: 'banco_indisponivel', fn: 'tick_interno' });
    throw new ErroApi('INDISPONIVEL', 'Serviço indisponível. Tente mais tarde.');
  }
  if (r.status !== 200) throw new ErroApi('INDISPONIVEL', 'Serviço indisponível. Tente mais tarde.');
  // Outro tick está rodando (trava consultiva): este volta sem fazer nada, nem os passos de fora do banco.
  if (r.corpo.ocupado === true) return { ocupado: 1 };
  // Banco restaurado (L7): nenhum job roda, nem os de fora do banco (Auth, Storage), até o CTO conferir e liberar.
  if (r.corpo.restaurado === true) return { ocupado: 0, restaurado: 1 };
  const contagens: Record<string, number> = { ocupado: 0, ...contagensDoBanco(r.corpo) };
  if (d.auth) {
    try {
      const j = await jobsInternos({ ...d, auth: d.auth }, reqId, lote);
      contagens.auth_apagados = j.feitos;
      contagens.jobs_falhos = j.falhos;
    } catch {
      d.log({ evento: 'jobs_internos_falharam' });
      contagens.erros = (contagens.erros ?? 0) + 1;
    }
  }
  if (d.armazenamento) contagens.fotos_apagadas = await limparFotos(d.banco, d.armazenamento, d.log);
  // M4: catálogo do dia pelo WhatsApp (o banco decide a hora e faz uma vez por dia) e fila do Facebook. Falha de um não para o resto.
  try {
    const c = await d.banco.chamar('catalogo_enfileirar', null, { req_id: reqId }, {});
    if (c.status === 200 && c.corpo.situacao === 'gerado') contagens.catalogo_envios = typeof c.corpo.envios === 'number' ? c.corpo.envios : 0;
  } catch {
    contagens.erros = (contagens.erros ?? 0) + 1;
  }
  // 0490: uso do plano gratuito (o banco mede de hora em hora e põe o aviso ao admin na fila do robô quando sobe de faixa).
  try {
    const u = await d.banco.chamar('uso_medir', null, { req_id: reqId }, {});
    if (u.status === 200 && typeof u.corpo.avisos === 'number' && u.corpo.avisos > 0) contagens.uso_avisos = u.corpo.avisos;
  } catch {
    d.log({ evento: 'uso_medir_falhou' });
    contagens.erros = (contagens.erros ?? 0) + 1;
  }
  if (d.facebook && d.site) {
    try {
      const f = await executarFacebook(d, d.facebook, d.site, reqId);
      contagens.facebook_feitos = f.feitos;
      contagens.facebook_falhos = f.falhos;
    } catch {
      d.log({ evento: 'facebook_falhou' });
      contagens.erros = (contagens.erros ?? 0) + 1;
    }
    try {
      contagens.facebook_vitrine = await executarVitrine(d, d.facebook, d.site, reqId);
    } catch {
      d.log({ evento: 'facebook_vitrine_falhou' });
      contagens.erros = (contagens.erros ?? 0) + 1;
    }
    try {
      contagens.facebook_respostas = await executarComentarios(d, d.facebook, d.site, reqId);
    } catch {
      d.log({ evento: 'facebook_comentarios_falharam' });
      contagens.erros = (contagens.erros ?? 0) + 1;
    }
  }
  // 0480: por último, para nunca atrasar o post do Facebook.
  if (d.numista) {
    try {
      contagens.numista_fichas = await executarNumista({ ...d, numista: d.numista }, reqId);
    } catch {
      d.log({ evento: 'numista_falhou' });
      contagens.erros = (contagens.erros ?? 0) + 1;
    }
  }
  // Sem somar em "erros": cotação fora do ar não é falha do site.
  // Só nos minutos 0, 10, 20...: com a fonte fora do ar, não insiste a cada minuto.
  if (d.metal && new Date((d.agora ?? Date.now)()).getUTCMinutes() % 10 === 0) {
    try { contagens.metal_cotacao = await executarMetal({ ...d, metal: d.metal }, reqId); } catch { d.log({ evento: 'metal_falhou' }); }
  }
  return contagens;
}
