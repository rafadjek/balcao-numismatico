/**
 * Rotas de moderação, denúncia, contestação, sanções, papéis e notificações do M1 (L4B2), exatamente como no contrato v3.
 * Papel, conflito de interesse, JA_DECIDIDO, VERSAO_ALTERADA, moderador único e reautenticação são decididos SÓ pelo banco (RPCs):
 * aqui entram sessão, CSRF, validação pelo contrato, mapeamento da resposta e links de foto. Nenhuma resposta traz e-mail nem telefone;
 * motivo e prazo da sanção só chegam à própria pessoa (/auth/sessao, /decisoes, /notificacoes) e à moderação.
 * L6B2: saúde do admin e liga/desliga de canal (A46/A47).
 * L8: dados de contato pedidos pela moderação (único caminho da moderação que devolve dado pessoal: decifrado só aqui, no-store),
 * auditoria do admin e ajuste de configuração (0190).
 */
import type { Hono } from 'hono';
import {
  Aceito, Auditoria, CanalAtualizado, CODIGOS_ERRO, ConfigAtualizada, DadoContatoPedido, Canal, Contestacao, DecisaoRegistrada, DetalheModeracao, FilaAnuncios, FilaContestacoes, FilaDenuncias, ListaContestacoes, ListaDecisoes,
  ListaNotificacoes, ListaSancoes, PapelConcedido, ROTAS_M1, SancaoRegistrada, SaudeAdmin, type CodigoErro, type EstadoCanal
} from '@balcao/shared/contratos';
import type { z } from 'zod';
import type { Env } from './config.ts';
import { bytes, decifrarAes, sha256Hex } from './cripto.ts';
import { ErroApi, erroFotoRepetida } from './erros.ts';
import { ipHmac } from './ip.ts';
import { montarLink } from './midia.ts';
import type { Banco, FuncaoRpc, RespostaRpc } from './portas.ts';
import { lerCookie } from './rotas-contas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DepsModeracao {
  banco: Banco;
  ipConfiavel: IpConfiavel;
  log: (e: Record<string, unknown>) => void;
  agora: () => number;
}

const MSG: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.', VALIDACAO: 'Dados inválidos. Confira os campos.', NAO_ENCONTRADO: 'Não encontrado.',
  LIMITE_ATINGIDO: 'Muitas tentativas. Tente novamente mais tarde.', INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.',
  CSRF_INVALIDO: 'Não foi possível confirmar a requisição.', PAPEL_NAO_PERMITIDO: 'Você não tem permissão para esta ação.',
  REAUTENTICACAO_NECESSARIA: 'Confirme sua senha para continuar.', CASO_PROPRIO: 'Você não pode decidir sobre um caso seu.',
  JA_DECIDIDO: 'Este caso já foi decidido.', VERSAO_ALTERADA: 'O caso mudou. Recarregue e tente de novo.',
  DENUNCIA_DUPLICADA: 'Você já denunciou isto.', CONTESTACAO_DUPLICADA: 'Esta decisão já foi contestada.',
  PRAZO_CONTESTACAO_EXPIRADO: 'O prazo para contestar terminou.', ULTIMO_ADMIN: 'Não é possível remover o último administrador.',
  CONFLITO: 'A conta já tem uma sanção em andamento.', CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.',
  CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.', TRANSICAO_INVALIDA: 'Esta ação não vale para o estado atual.',
  CONTA_INATIVA: 'A conta não está ativa.', MODERADOR_DIFERENTE_OBRIGATORIO: 'Outro moderador precisa decidir este caso.',
  ESPERA_24H: 'Ainda não passaram 24 horas para a decisão do moderador único.', JUSTIFICATIVA_OBRIGATORIA: 'Escreva a justificativa.',
  CHECKLIST_PENDENTE: 'Confirme os 5 itens do checklist.', MOTIVO_OBRIGATORIO: 'Escolha o motivo.', LIMITE_ANUNCIOS: 'Limite de anúncios ativos e pendentes atingido.',
  CONFIRMACAO_EXPLICITA_OBRIGATORIA: 'Confirme que quer encerrar as pausas.', PAUSA_BLOQUEIA_APROVACAO: 'Há pausa aberta: encerre-a antes de aprovar.',
  CONTESTACAO_NAO_PROCEDENTE: 'A contestação só restaura quando é procedente.', REMOCAO_NAO_CONTESTAVEL: 'Esta remoção não pode ser contestada.',
  PAUSA_EXCLUSAO_BLOQUEIA: 'A pausa por exclusão da conta não pode ser encerrada.', ORIGEM_PAUSA_INVALIDA: 'Origem de pausa inválida.'
};
const rotaDe = (id: string) => {
  const r = ROTAS_M1.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MOTIVOS: Record<string, string> = {
  item_proibido: 'item proibido', fotos_insuficientes: 'fotos insuficientes', informacao_enganosa: 'informação enganosa', contato_no_texto: 'contato no texto',
  replica_sem_marca: 'réplica sem marca', fora_do_tema: 'fora do tema', abuso: 'abuso', fraude: 'fraude', outro: 'outro motivo'
};
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * Estado do canal no banco → estado do contrato. "Sem dado" nunca vira verde: um canal 'ok' sem nenhuma checagem é 'sem_dado'.
 * Ligado e ainda sem a primeira checagem boa fica 'degradado' (a fila do canal está pausada).
 */
export function estadoCanal(k: { ligado?: unknown; estado?: unknown; ultima_checagem?: unknown }): z.infer<typeof EstadoCanal> {
  if (k.estado === 'aguardando_credencial') return 'aguardando_credencial';
  if (k.ligado !== true || k.estado === 'desligado') return 'desligado';
  if (k.estado === 'ok') return typeof k.ultima_checagem === 'string' ? 'ligado' : 'sem_dado';
  return 'degradado';
}
const percentual = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : null);
/** Inteiro >= 0 de um objeto do banco (ausente ou inválido = 0). */
const inteiro = (o: unknown, k: string): number => {
  const v = o && typeof o === 'object' ? (o as Obj)[k] : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
};
const dataBr = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Título e texto do aviso. Só entram valores conhecidos (motivo da lista, data ISO): nada livre do banco chega à tela. */
export function textoNotificacao(tipo: string, dados: Obj): { titulo: string; texto: string } {
  const mot = typeof dados.motivo === 'string' && dados.motivo in MOTIVOS ? ` Motivo: ${MOTIVOS[dados.motivo]}.` : '';
  switch (tipo) {
    case 'anuncio_aprovado': return { titulo: 'Anúncio aprovado', texto: 'Seu anúncio foi aprovado e já está publicado.' };
    case 'anuncio_recusado': return { titulo: 'Anúncio recusado', texto: `Seu anúncio foi recusado.${mot} Você pode contestar a decisão.` };
    case 'anuncio_removido': return { titulo: 'Anúncio removido', texto: `Seu anúncio foi removido.${mot} Você pode contestar a decisão.` };
    case 'anuncio_pausado': return { titulo: 'Anúncio pausado', texto: `Seu anúncio foi pausado pela moderação.${mot}` };
    case 'anuncio_reativado': return { titulo: 'Anúncio reativado', texto: 'Seu anúncio voltou a ser publicado.' };
    case 'pausa_encerrada': return { titulo: 'Pausa encerrada', texto: 'A moderação encerrou a pausa do seu anúncio.' };
    case 'anuncio_pausado_denuncia': return { titulo: 'Anúncio pausado por denúncias', texto: 'Seu anúncio recebeu denúncias de várias contas e foi pausado até a moderação analisar.' };
    case 'contestacao_decidida': {
      const r = dados.resultado === 'procedente' ? 'procedente' : dados.resultado === 'improcedente' ? 'improcedente' : null;
      return { titulo: 'Contestação decidida', texto: r ? `Sua contestação foi considerada ${r}.` : 'Sua contestação foi decidida.' };
    }
    case 'revisao_sem_segundo_moderador': return { titulo: 'Revisão sem segundo moderador', texto: 'Não havia outro moderador disponível; a revisão foi feita pelo mesmo moderador, depois de 24 horas.' };
    case 'sancao_aplicada': {
      const fim = typeof dados.fim === 'string' && ISO.test(dados.fim) ? ` Termina em ${dataBr(dados.fim)}.` : '';
      return { titulo: dados.tipo === 'banimento' ? 'Conta banida' : 'Conta suspensa', texto: `${dados.tipo === 'banimento' ? 'Sua conta foi banida.' : 'Sua conta foi suspensa.'}${mot}${fim} Você pode contestar a decisão.` };
    }
    case 'sancao_encerrada': return { titulo: 'Sanção encerrada', texto: 'Sua conta voltou ao normal.' };
    case 'papel_concedido': return { titulo: 'Novo papel', texto: 'Você recebeu um papel na moderação do Balcão. Entre de novo para usá-lo.' };
    case 'papel_retirado': return { titulo: 'Papel retirado', texto: 'Seu papel na moderação do Balcão foi retirado.' };
    case 'alerta': {
      // M3: peça nova para um alerta. Título e resumo vêm do anúncio moderado e do próprio alerta, cortados; o código só com formato conhecido.
      const cod = typeof dados.codigo === 'string' && /^#NUM-\d{1,9}$/.test(dados.codigo) ? ` (${dados.codigo})` : '';
      const tit = typeof dados.titulo === 'string' ? dados.titulo.slice(0, 120) : 'Peça nova';
      const preco = typeof dados.preco === 'string' && dados.preco.length <= 30 ? `, ${dados.preco}` : '';
      const al = typeof dados.alerta === 'string' ? dados.alerta.slice(0, 120) : '';
      return { titulo: 'Apareceu uma peça para o seu alerta', texto: `${tit}${preco}${cod}.${al ? ` Alerta: ${al}.` : ''}` };
    }
    default: return { titulo: 'Aviso', texto: 'Você tem um aviso novo.' };
  }
}

/** Último backup completo (0170): "ok" só se o banco disser ok com data; qualquer outra coisa vira "falhou" ou "sem_dado". */
function ultimoBackup(b: unknown): { estado: 'ok' | 'falhou' | 'sem_dado'; em: string | null } {
  const o = (b ?? {}) as Record<string, unknown>;
  const em = typeof o.em === 'string' ? o.em : null;
  if (o.estado === 'ok' && em) return { estado: 'ok', em };
  if (o.estado === 'falhou') return { estado: 'falhou', em };
  return { estado: 'sem_dado', em: null };
}

export function registrarRotasModeracao(app: App, d: DepsModeracao): void {
  const rpc = async (fn: FuncaoRpc, hash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown> = {}): Promise<RespostaRpc> => {
    try { return await d.banco.chamar(fn, hash, ctx, dados); } catch { d.log({ evento: 'banco_indisponivel', fn }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  };
  const erroDe = (r: RespostaRpc): ErroApi => {
    const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
    const espera = { ...(typeof r.corpo.tentar_em === 'string' ? { tentarEm: r.corpo.tentar_em } : {}), ...(typeof r.corpo.retry_after === 'number' ? { retryAfter: r.corpo.retry_after } : {}) };
    if (r.status === 429) return new ErroApi('LIMITE_ATINGIDO', MSG.LIMITE_ATINGIDO as string, undefined, espera);
    if (cod === 'FOTO_REPETIDA') return erroFotoRepetida(r.corpo);
    if (Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) { const c = cod as CodigoErro; return new ErroApi(c, MSG[c] ?? 'Não foi possível concluir a ação.'); }
    return new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
  };
  const ok = (r: RespostaRpc, ...s: number[]): Obj => { if (!s.includes(r.status)) throw erroDe(r); return r.corpo; };
  const ctxDe = async (c: Contexto): Promise<Record<string, unknown>> => ({ req_id: c.get('reqId'), ip_hmac: await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave) });
  const chave = (c: Contexto): string => { const k = c.get('config').midiaHmac; if (!k) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); return k; };

  /** Cookie obrigatório; CSRF nas escritas. O papel NÃO é lido aqui: cada RPC confere na tabela do banco. */
  async function entrada(c: Contexto, escrita: boolean) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MSG.NAO_AUTENTICADO as string);
    if (escrita && !igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', MSG.CSRF_INVALIDO as string);
    return { hash: await sha256Hex(bytes(token)), ctx: await ctxDe(c) };
  }
  const invalido = (campos?: Record<string, string>): ErroApi => new ErroApi('VALIDACAO', MSG.VALIDACAO as string, campos);
  const paramsDe = (c: Contexto, id: string): Obj => {
    const r = (rotaDe(id).entrada.params as z.ZodType).safeParse(c.req.param());
    if (!r.success) throw invalido();
    return r.data as Obj;
  };
  const consulta = (c: Contexto, id: string): Obj => {
    const url = new URL(c.req.url);
    const chaves = [...url.searchParams.keys()];
    if (new Set(chaves).size !== chaves.length) throw invalido();
    const r = (rotaDe(id).entrada.query as z.ZodType).safeParse(Object.fromEntries(url.searchParams));
    if (!r.success) throw invalido(Object.fromEntries(r.error.issues.slice(0, 10).map((i) => [i.path.join('.') || '_', i.message.slice(0, 200)])));
    return r.data as Obj;
  };
  const corpoDe = (c: Contexto, id: string): Obj => corpoValidado(c, rotaDe(id).entrada.corpo as z.ZodType) as Obj;
  /** Idempotency-Key opcional: só o formato é conferido (denúncia e contestação já são únicas por alvo/decisão). */
  const conferirIdem = (c: Contexto): void => { const k = c.req.header('idempotency-key'); if (k !== undefined && !UUID.test(k)) throw invalido(); };

  // ---------------------------------------------------------------- usuário: denunciar, decisões, contestações, avisos
  app.post('/api/denuncias', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    conferirIdem(c);
    const b = corpoDe(c, 'POST /denuncias');
    ok(await rpc('denuncia_criar', hash, ctx, b), 202);   // alvo 'avaliacao': o banco responde 404 até o L5
    return c.json(Aceito.parse({ aceito: true }), 202);
  });
  app.get('/api/decisoes', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const corpo = ok(await rpc('decisoes_minhas', hash, ctx, consulta(c, 'GET /decisoes')), 200);
    return c.json(ListaDecisoes.parse({ itens: corpo.itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });
  app.get('/api/contestacoes', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const corpo = ok(await rpc('contestacoes_minhas', hash, ctx, consulta(c, 'GET /contestacoes')), 200);
    return c.json(ListaContestacoes.parse({ itens: corpo.itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });
  app.post('/api/contestacoes', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    conferirIdem(c);
    const b = corpoDe(c, 'POST /contestacoes');
    return c.json(Contestacao.parse(ok(await rpc('contestacao_criar', hash, ctx, b), 201)), 201);
  });
  app.get('/api/notificacoes', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const corpo = ok(await rpc('notificacoes_listar', hash, ctx, consulta(c, 'GET /notificacoes')), 200);
    const itens = (corpo.itens as Obj[]).map((n) => ({ id: n.id, tipo: n.tipo, ...textoNotificacao(String(n.tipo), (n.dados ?? {}) as Obj), lida: n.lida, em: n.em }));
    return c.json(ListaNotificacoes.parse({ itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });
  app.post('/api/notificacoes/lidas', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const b = corpoDe(c, 'POST /notificacoes/lidas');
    ok(await rpc('notificacoes_lidas', hash, ctx, b), 200);
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------- moderação: filas, detalhe, decisões
  const filas: Array<[string, string, z.ZodType]> = [['anuncios', 'GET /moderacao/anuncios', FilaAnuncios], ['denuncias', 'GET /moderacao/denuncias', FilaDenuncias], ['contestacoes', 'GET /moderacao/contestacoes', FilaContestacoes]];
  for (const [tipo, id, esquema] of filas) {
    app.get(`/api/moderacao/${tipo}`, async (c) => {
      const { hash, ctx } = await entrada(c, false);
      const corpo = ok(await rpc('moderacao_fila', hash, ctx, { tipo, ...consulta(c, id) }), 200);
      return c.json(esquema.parse({ itens: corpo.itens, proximo_cursor: corpo.proximo_cursor ?? null }));
    });
  }
  app.get('/api/moderacao/sancoes', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const corpo = ok(await rpc('sancoes_listar', hash, ctx, consulta(c, 'GET /moderacao/sancoes')), 200);
    return c.json(ListaSancoes.parse({ itens: corpo.itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });
  app.get('/api/moderacao/:tipo/:id', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const p = paramsDe(c, 'GET /moderacao/:tipo/:id');
    const corpo = ok(await rpc('moderacao_detalhe', hash, ctx, { tipo: p.tipo, id: p.id }), 200);
    if (corpo.tipo === 'anuncios') {
      const fotos = await Promise.all((corpo.anuncio.fotos as Obj[]).map(async (f) => ({ ...f, url_privada: (await montarLink(chave(c), f.id, '1600', 'd', d.agora(), hash)).url })));
      corpo.anuncio = { ...corpo.anuncio, fotos };
    }
    return c.json(DetalheModeracao.parse(corpo));
  });
  app.post('/api/moderacao/anuncios/:id/decisao', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /moderacao/anuncios/:id/decisao');
    const b = corpoDe(c, 'POST /moderacao/anuncios/:id/decisao');
    return c.json(DecisaoRegistrada.parse(ok(await rpc('moderacao_decidir', hash, ctx, { ...b, id: p.id }), 200)));
  });
  app.post('/api/moderacao/denuncias/:id/decisao', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /moderacao/denuncias/:id/decisao');
    const b = corpoDe(c, 'POST /moderacao/denuncias/:id/decisao');
    // O contrato lista 'suspender_conta', mas sem prazo (A28) ela não pode existir aqui: a suspensão tem rota própria, com `fim`.
    if (b.acao === 'suspender_conta') throw invalido({ acao: 'Para suspender a conta use a rota de sanções (exige motivo e prazo).' });
    return c.json(DecisaoRegistrada.parse(ok(await rpc('denuncia_decidir', hash, ctx, { ...b, id: p.id }), 200)));
  });
  app.post('/api/moderacao/contestacoes/:id/decisao', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /moderacao/contestacoes/:id/decisao');
    const b = corpoDe(c, 'POST /moderacao/contestacoes/:id/decisao');
    return c.json(DecisaoRegistrada.parse(ok(await rpc('contestacao_decidir', hash, ctx, { ...b, id: p.id }), 200)));
  });
  app.post('/api/moderacao/contas/:id/sancoes', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /moderacao/contas/:id/sancoes');
    const b = corpoDe(c, 'POST /moderacao/contas/:id/sancoes');
    return c.json(SancaoRegistrada.parse(ok(await rpc('sancao_aplicar', hash, ctx, { ...b, conta_id: p.id }), 201)), 201);
  });
  app.post('/api/moderacao/contas/:id/dados-contato', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /moderacao/contas/:id/dados-contato');
    const b = corpoDe(c, 'POST /moderacao/contas/:id/dados-contato');
    c.header('Cache-Control', 'no-store');
    const r = await rpc('dados_contato_pedir', hash, ctx, { conta_id: p.id, caso_id: b.caso_id, motivo: b.motivo, dado: b.dado });
    // Reautenticação ausente: mesmo código das outras rotas de moderação (o contrato também lista INCOMPLETA, que aqui é o 503 de sessão).
    const k = ok(r, 200);
    const cfg = c.get('config');
    const chaves = b.dado === 'email' ? cfg.contas?.cifra : cfg.contato?.cifra;
    const chave = chaves && typeof k.versao === 'number' ? chaves[k.versao] : undefined;
    // o banco devolve o id em minúsculas; o parâmetro pode vir em maiúsculas (o UUID aceita as duas)
    const conta = typeof k.conta_id === 'string' && k.conta_id.toLowerCase() === String(p.id).toLowerCase() ? k.conta_id : null;
    const valor = chave && conta && typeof k.cifrado === 'string' && typeof k.nonce === 'string'
      ? await decifrarAes(chave, k.cifrado, k.nonce, `${conta}|${b.dado === 'email' ? 'email' : 'telefone'}|${k.versao}`) : null;
    const ret = valor ? DadoContatoPedido.safeParse({ dado: b.dado, valor, restantes_hoje: k.restantes_hoje }) : null;
    if (!ret?.success) {
      d.log({ evento: 'dado_contato_ilegivel' });   // sem o dado nem a conta no log
      throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    }
    c.header('Cache-Control', 'no-store');
    return c.json(ret.data);
  });
  app.post('/api/moderacao/sancoes/:id/encerrar', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /moderacao/sancoes/:id/encerrar');
    const b = corpoDe(c, 'POST /moderacao/sancoes/:id/encerrar');
    return c.json(SancaoRegistrada.parse(ok(await rpc('sancao_encerrar', hash, ctx, { ...b, id: p.id }), 200)));
  });

  // ---------------------------------------------------------------- admin: papéis (só admin; PUT e DELETE exigem reautenticação, conferida no banco)
  app.get('/api/admin/papeis/:contaId/:papel', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const p = paramsDe(c, 'GET /admin/papeis/:contaId/:papel');
    const corpo = ok(await rpc('papeis_listar', hash, ctx, { conta_id: p.contaId }), 200);
    const achado = (corpo.itens as Obj[]).find((x) => x.papel === p.papel);
    return c.json(PapelConcedido.parse({ conta_id: p.contaId, papel: p.papel, concedido: achado !== undefined, concedido_em: achado?.concedido_em ?? null }));
  });
  app.put('/api/admin/papeis/:contaId/:papel', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'PUT /admin/papeis/:contaId/:papel');
    const b = corpoDe(c, 'PUT /admin/papeis/:contaId/:papel');
    const r = ok(await rpc('papel_conceder', hash, ctx, { conta_id: p.contaId, papel: p.papel, motivo: b.motivo }), 200);
    return c.json(PapelConcedido.parse({ conta_id: r.conta_id, papel: r.papel, concedido: r.concedido, concedido_em: r.concedido_em ?? null }));
  });
  // ---------------------------------------------------------------- admin: saúde e canais (L6B2). Ligar/desligar exige reautenticação (banco) e fica na auditoria.
  app.get('/api/admin/saude', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const r = ok(await rpc('admin_saude', hash, ctx), 200);
    const nomes = new Set<string>(Canal.options);
    const ERRO = /^[A-Z0-9_]{1,40}$/;
    const canais = (r.canais as Obj[]).filter((k) => nomes.has(k.nome)).map((k) => ({
      nome: k.nome, estado: estadoCanal(k), versao: k.versao,
      ultima_checagem: typeof k.ultima_checagem === 'string' ? k.ultima_checagem : null,
      erro_codigo: typeof k.erro_codigo === 'string' && ERRO.test(k.erro_codigo) ? k.erro_codigo : null
    }));
    const cota = (rec: string): number | null => percentual((r.cotas as Obj[]).find((x) => x.recurso === rec)?.percentual);
    return c.json(SaudeAdmin.parse({
      canais, uso: { banco_percentual: cota('banco'), arquivos_percentual: cota('arquivos') },
      ultimo_backup: ultimoBackup(r.backup),
      prazos: ['oauth_drive', 'disparo'].map((nome) => {
        const p = (Array.isArray(r.prazos) ? (r.prazos as Obj[]) : []).find((x) => x.nome === nome);
        const alerta = typeof p?.alerta === 'string' && ['ok', '30', '14', '7', '1', 'vencido', 'sem_dado'].includes(p.alerta) ? p.alerta : 'sem_dado';
        return { nome, alerta, vence_em: alerta !== 'sem_dado' && typeof p?.vence_em === 'string' ? p.vence_em : null };
      }),
      operacao: { restaurado: r.restaurado === true, cadastro_fechado: r.cadastro_fechado === true },
      // banco sem a 0242 (site publicado antes do banco): sem dado, nunca "0 de 0"
      ia: r.ia && typeof r.ia === 'object' ? { chamadas_hoje: inteiro(r.ia, 'chamadas_hoje'), teto_dia: inteiro(r.ia, 'teto_dia') } : null
    }));
  });
  app.patch('/api/admin/canais/:nome', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'PATCH /admin/canais/:nome');
    const b = corpoDe(c, 'PATCH /admin/canais/:nome');
    const r = await rpc('canal_definir', hash, ctx, { nome: p.nome, ligado: b.ligado, versao: b.versao });
    // CANAL_SEM_CREDENCIAL não existe no contrato v3: VALIDACAO (está na lista da rota), sem `campos`, para a tela mostrar como aviso.
    if (r.status === 409 && r.corpo.codigo === 'CANAL_SEM_CREDENCIAL') throw new ErroApi('VALIDACAO', 'Falta cadastrar a credencial deste canal no servidor.');
    const k = ok(r, 200);
    return c.json(CanalAtualizado.parse({ nome: k.nome, estado: estadoCanal(k), versao: k.versao }));
  });

  app.get('/api/admin/auditoria', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const corpo = ok(await rpc('auditoria_listar', hash, ctx, consulta(c, 'GET /admin/auditoria')), 200);
    // ator_tipo fica de fora (não está no contrato); ator nulo (sistema) não entra na lista do contrato, que exige id.
    const itens = (corpo.itens as Obj[]).filter((i) => typeof i.ator_id === 'string')
      .map((i) => ({ id: i.id, em: i.em, ator_id: i.ator_id, acao: i.acao, alvo_tipo: i.alvo_tipo, alvo_id: i.alvo_id ?? '', antes: i.antes ?? null, depois: i.depois ?? null }));
    return c.json(Auditoria.parse({ itens, proximo_cursor: corpo.proximo_cursor ?? null }));
  });
  app.patch('/api/admin/config/:nome', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'PATCH /admin/config/:nome');
    const b = corpoDe(c, 'PATCH /admin/config/:nome');
    const k = ok(await rpc('config_definir', hash, ctx, { nome: p.nome, valor: b.valor, versao: b.versao }), 200);
    return c.json(ConfigAtualizada.parse({ nome: k.nome, valor: k.valor, versao: k.versao }));
  });

  app.delete('/api/admin/papeis/:contaId/:papel', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'DELETE /admin/papeis/:contaId/:papel');
    ok(await rpc('papel_retirar', hash, ctx, { conta_id: p.contaId, papel: p.papel }), 200);
    return c.body(null, 204);
  });
}
