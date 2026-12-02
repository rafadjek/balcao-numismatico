/**
 * Rotas da negociação do M1 (L5B2), exatamente como no contrato v3: favoritos, interesse, interessados do dono, contato do anúncio,
 * bloqueios, negociações, avaliação e perfil público com reputação real.
 * Todas as decisões (dono, bloqueio nos dois sentidos, limite de 20 revelações por dia, conta ativa, confirmação das duas partes) são do banco (RPCs).
 * Aqui entram sessão, CSRF, validação pelo contrato e o mapeamento da resposta. O telefone só existe cifrado fora do BFF: ele é decifrado
 * AQUI, só na revelação, devolvido com `Cache-Control: no-store` e nunca vai para log, erro ou HTML.
 */
import type { Hono } from 'hono';
import {
  Avaliacao, CODIGOS_ERRO, ContatoRevelado, Interessados, ListaAnuncios, ListaContasBloqueadas, ListaNegociacoes, Negociacao, PerfilPublico, ROTAS_M1,
  type CodigoErro
} from '@balcao/shared/contratos';
import type { z } from 'zod';
import type { Env } from './config.ts';
import { bytes, decifrarAes, sha256Hex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import { ipHmac } from './ip.ts';
import { montarLink } from './midia.ts';
import type { Banco, FuncaoRpc, RespostaRpc } from './portas.ts';
import { lerCookie } from './rotas-contas.ts';
import { csrfDe, igualConstante } from './sessao.ts';
import type { Contexto, IpConfiavel, Variaveis } from './tipos.ts';
import { corpoValidado } from './validar.ts';

type App = Hono<{ Bindings: Env; Variables: Variaveis }>;
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface DepsNegociacao {
  banco: Banco;
  ipConfiavel: IpConfiavel;
  log: (e: Record<string, unknown>) => void;
  agora: () => number;
}

const MSG: Partial<Record<CodigoErro, string>> = {
  NAO_AUTENTICADO: 'Entre para continuar.', VALIDACAO: 'Dados inválidos. Confira os campos.', NAO_ENCONTRADO: 'Não encontrado.',
  LIMITE_ATINGIDO: 'Muitas tentativas. Tente novamente mais tarde.', INDISPONIVEL: 'Serviço indisponível. Tente mais tarde.',
  CSRF_INVALIDO: 'Não foi possível confirmar a requisição.', CASO_PROPRIO: 'Esta ação não vale para o seu próprio anúncio ou conta.',
  BLOQUEADO: 'Esta ação não está disponível entre estas contas.', SEM_CONTATO: 'O vendedor não disponibilizou contato.',
  AVALIACAO_NAO_PERMITIDA: 'Você não pode avaliar esta negociação.', CONFLITO: 'Esta ação já foi feita.', JA_DECIDIDO: 'Esta negociação já foi confirmada.',
  TRANSICAO_INVALIDA: 'Esta ação não vale para o estado atual.', CONTA_INATIVA: 'A conta não está ativa.', CONTA_SUSPENSA: 'Esta ação não está disponível enquanto a conta estiver suspensa.',
  CONTA_BANIDA: 'Esta ação não está disponível para a sua conta.', PAPEL_NAO_PERMITIDO: 'Você não tem permissão para esta ação.'
};
const rotaDe = (id: string) => {
  const r = ROTAS_M1.find((x) => x.id === id);
  if (!r) throw new Error(`contrato sem rota: ${id}`);
  return r;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIMITE_PADRAO = 20;

/** "R$ 1.234,56" a partir dos centavos (ou "A combinar"). */
export function formatarPreco(centavos: number | null): string {
  if (centavos === null || centavos === undefined) return 'A combinar';
  const reais = Math.floor(centavos / 100);
  return `R$ ${String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${String(centavos % 100).padStart(2, '0')}`;
}
export function rotuloReputacao(confirmadas: number): string {
  if (confirmadas <= 0) return 'Sem negociações confirmadas ainda';
  return confirmadas === 1 ? '1 negociação confirmada' : `${confirmadas} negociações confirmadas`;
}

export function registrarRotasNegociacao(app: App, d: DepsNegociacao): void {
  const rpc = async (fn: FuncaoRpc, hash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown> = {}): Promise<RespostaRpc> => {
    try { return await d.banco.chamar(fn, hash, ctx, dados); } catch { d.log({ evento: 'banco_indisponivel', fn }); throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string); }
  };
  const erroDe = (r: RespostaRpc): ErroApi => {
    const cod = typeof r.corpo.codigo === 'string' ? r.corpo.codigo : '';
    const espera = { ...(typeof r.corpo.tentar_em === 'string' ? { tentarEm: r.corpo.tentar_em } : {}), ...(typeof r.corpo.retry_after === 'number' ? { retryAfter: r.corpo.retry_after } : {}) };
    if (r.status === 429) return new ErroApi('LIMITE_ATINGIDO', MSG.LIMITE_ATINGIDO as string, undefined, espera);
    if (Object.prototype.hasOwnProperty.call(CODIGOS_ERRO, cod)) { const c = cod as CodigoErro; return new ErroApi(c, MSG[c] ?? 'Não foi possível concluir a ação.'); }
    return new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
  };
  const ok = (r: RespostaRpc, ...s: number[]): Obj => { if (!s.includes(r.status)) throw erroDe(r); return r.corpo; };
  const ctxDe = async (c: Contexto): Promise<Record<string, unknown>> => ({ req_id: c.get('reqId'), ip_hmac: await ipHmac(d.ipConfiavel(c) ?? 'desconhecido', c.get('config').limiteHmacChave) });
  const invalido = (campos?: Record<string, string>): ErroApi => new ErroApi('VALIDACAO', MSG.VALIDACAO as string, campos);

  /** Cookie obrigatório; CSRF nas escritas (o Origin é conferido antes, pelo middleware do app). */
  async function entrada(c: Contexto, escrita: boolean) {
    const token = lerCookie(c);
    if (!token) throw new ErroApi('NAO_AUTENTICADO', MSG.NAO_AUTENTICADO as string);
    if (escrita && !igualConstante(await csrfDe(token), c.req.header('x-csrf') ?? '')) throw new ErroApi('CSRF_INVALIDO', MSG.CSRF_INVALIDO as string);
    return { hash: await sha256Hex(bytes(token)), ctx: await ctxDe(c) };
  }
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
  const semConsulta = (c: Contexto): void => { if ([...new URL(c.req.url).searchParams.keys()].length > 0) throw invalido(); };
  /** As RPCs de lista devolvem tudo; a página é fatiada aqui. Cursor = deslocamento numérico (só dígitos). */
  function pagina<T>(todos: T[], q: Obj): { itens: T[]; proximo_cursor: string | null } {
    let ini = 0;
    if (q.cursor !== undefined) {
      if (!/^\d{1,6}$/.test(String(q.cursor))) throw invalido({ cursor: 'Cursor inválido.' });
      ini = Number(q.cursor);
    }
    const lim = typeof q.limite === 'number' ? q.limite : LIMITE_PADRAO;
    const fim = ini + lim;
    return { itens: todos.slice(ini, fim), proximo_cursor: fim < todos.length ? String(fim) : null };
  }
  const idem = (c: Contexto): void => { const k = c.req.header('idempotency-key'); if (k !== undefined && !UUID.test(k)) throw invalido(); };
  /**
   * O corpo já foi lido (e limitado) pelo middleware: aqui só se exige que esteja vazio. O contrato descreve o corpo
   * destas rotas como objeto vazio, e a tela manda `{}`: vale como vazio. Qualquer campo (telefone, e-mail...) é 400.
   */
  const semCorpo = (c: Contexto): void => {
    const b = c.get('corpoBytes') as Uint8Array | undefined;
    if (!b || b.byteLength === 0) return;
    if (b.byteLength > 16 || new TextDecoder().decode(b).replace(/\s/g, '') !== '{}') throw invalido();
  };

  // ---------------------------------------------------------------- favoritos (privados, sem contador)
  app.get('/api/favoritos', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const q = consulta(c, 'GET /favoritos');
    const corpo = ok(await rpc('favoritos_listar', hash, ctx), 200);
    const chave = c.get('config').midiaHmac;
    if (!chave) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    const pg = pagina(corpo.itens as Obj[], q);
    const itens = await Promise.all(pg.itens.map(async (a) => ({
      codigo: a.codigo, titulo: a.titulo, tipo: a.tipo, categoria: a.categoria, preco_centavos: a.preco_centavos ?? null, preco_formatado: formatarPreco(a.preco_centavos ?? null),
      replica: a.replica, estado: a.estado, vendedor: a.vendedor,
      foto: a.foto ? { id: a.foto.id, url: (await montarLink(chave, a.foto.id, '480', 'p', d.agora())).url, alt: a.foto.alt || 'Foto da peça', largura: a.foto.largura, altura: a.foto.altura } : null
    })));
    return c.json(ListaAnuncios.parse({ itens, proximo_cursor: pg.proximo_cursor }));
  });
  for (const [metodo, ativo] of [['PUT', true], ['DELETE', false]] as const) {
    app.on(metodo, '/api/favoritos/:id', async (c) => {
      const { hash, ctx } = await entrada(c, true);
      const p = paramsDe(c, `${metodo} /favoritos/:id`);
      semCorpo(c);
      ok(await rpc('favorito_definir', hash, ctx, { anuncio_id: p.id, ativo }), 200);
      return c.body(null, 204);
    });
  }

  // ---------------------------------------------------------------- interesse (um por anúncio) e interessados do dono
  app.put('/api/anuncios/:id/interesse', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'PUT /anuncios/:id/interesse');
    semCorpo(c);
    const r = await rpc('interesse_registrar', hash, ctx, { anuncio_id: p.id });
    if (!(r.status === 409 && r.corpo.codigo === 'CONFLITO')) ok(r, 201);   // repetir é idempotente: continua um só
    return c.body(null, 204);
  });
  app.delete('/api/anuncios/:id/interesse', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'DELETE /anuncios/:id/interesse');
    semCorpo(c);
    ok(await rpc('interesse_remover', hash, ctx, { anuncio_id: p.id }), 200);
    return c.body(null, 204);
  });
  app.get('/api/meus-anuncios/:id/interessados', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    semConsulta(c);
    const p = paramsDe(c, 'GET /meus-anuncios/:id/interessados');
    const corpo = ok(await rpc('interesses_listar', hash, ctx, { anuncio_id: p.id }), 200);
    // só id e nome de exibição: nada além disso atravessa o BFF
    const itens = (corpo.itens as Obj[]).slice(0, 50).map((i) => ({ conta_id: i.conta_id, nome: i.nome, desde: i.em }));
    return c.json(Interessados.parse({ itens }));
  });

  // ---------------------------------------------------------------- contato do anúncio (revelação)
  app.post('/api/anuncios/:id/contato', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /anuncios/:id/contato');
    semCorpo(c);   // nunca aceita contato no corpo
    c.header('Cache-Control', 'no-store');
    const corpo = ok(await rpc('contato_revelar', hash, ctx, { anuncio_id: p.id }), 200);
    const k = c.get('config').contato;
    const tipo = corpo.tipo === 'email' || corpo.tipo === 'telefone' ? corpo.tipo : null;   // C1: telefone OU e-mail
    const chave = k && typeof corpo.versao === 'number' ? k.cifra[corpo.versao] : undefined;
    const valor = chave && tipo && typeof corpo.cifrado === 'string' && typeof corpo.nonce === 'string' && typeof corpo.conta_id === 'string'
      ? await decifrarAes(chave, corpo.cifrado, corpo.nonce, `${corpo.conta_id}|${tipo}|${corpo.versao}`) : null;
    const tel = valor ?? '';
    const ret = !valor ? null : tipo === 'email'
      ? ContatoRevelado.safeParse({ tipo: 'email', email: valor })
      : ContatoRevelado.safeParse({ tipo: 'telefone', telefone: tel, link_externo: `https://wa.me/${tel.replace(/^\+/, '')}` });
    if (!ret || !ret.success) {
      d.log({ evento: 'contato_ilegivel' });   // sem contato, sem conta
      throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    }
    c.header('Cache-Control', 'no-store');
    return c.json(ret.data);
  });

  // ---------------------------------------------------------------- bloqueios
  app.get('/api/bloqueios', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    semConsulta(c);
    const corpo = ok(await rpc('bloqueios_listar', hash, ctx), 200);
    const itens = (corpo.itens as Obj[]).filter((i) => typeof i.nome === 'string' && i.nome.length >= 2).slice(0, 50).map((i) => ({ conta_id: i.conta_id, nome: i.nome, desde: i.em }));
    return c.json(ListaContasBloqueadas.parse({ itens }));
  });
  for (const [metodo, ativo] of [['PUT', true], ['DELETE', false]] as const) {
    app.on(metodo, '/api/bloqueios/:contaId', async (c) => {
      const { hash, ctx } = await entrada(c, true);
      const p = paramsDe(c, `${metodo} /bloqueios/:contaId`);
      semCorpo(c);
      ok(await rpc('bloqueio_definir', hash, ctx, { conta_id: p.contaId, ativo }), 200);
      return c.body(null, 204);
    });
  }

  // ---------------------------------------------------------------- negociações e avaliação
  const ESTADO: Record<string, 'aguardando_confirmacao' | 'confirmada' | 'desfeita'> = { aguardando: 'aguardando_confirmacao', confirmada: 'confirmada', cancelada: 'desfeita' };
  const negociacaoDe = (n: Obj): z.infer<typeof Negociacao> | null => {
    if (typeof n.codigo !== 'string' || !n.outra_parte || typeof n.outra_parte.nome !== 'string' || n.outra_parte.nome.length < 2) return null;
    const estado = ESTADO[String(n.estado)];
    if (!estado) return null;
    return Negociacao.parse({
      id: n.id, anuncio: { codigo: n.codigo, titulo: n.titulo ?? '' }, papel: n.papel, outra_parte: { id: n.outra_parte.conta_id, nome: n.outra_parte.nome }, estado,
      valor_centavos: n.valor_declarado ?? null, criada_em: n.em, confirmada_em: n.confirmada_em ?? null, avaliada: n.avaliada === true
    });
  };
  app.get('/api/negociacoes', async (c) => {
    const { hash, ctx } = await entrada(c, false);
    const q = consulta(c, 'GET /negociacoes');
    const corpo = ok(await rpc('negociacoes_minhas', hash, ctx), 200);
    const todas = (corpo.itens as Obj[]).map(negociacaoDe).filter((x): x is z.infer<typeof Negociacao> => x !== null);
    return c.json(ListaNegociacoes.parse(pagina(todas, q)));
  });
  app.post('/api/negociacoes/:id/confirmar', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    const p = paramsDe(c, 'POST /negociacoes/:id/confirmar');
    semCorpo(c);
    ok(await rpc('negociacao_confirmar', hash, ctx, { id: p.id }), 200);
    const lista = ok(await rpc('negociacoes_minhas', hash, ctx), 200);
    const n = (lista.itens as Obj[]).find((x) => x.id === p.id);
    const r = n ? negociacaoDe(n) : null;
    if (!r) throw new ErroApi('INDISPONIVEL', MSG.INDISPONIVEL as string);
    return c.json(r);
  });
  app.post('/api/negociacoes/:id/avaliacao', async (c) => {
    const { hash, ctx } = await entrada(c, true);
    idem(c);
    const p = paramsDe(c, 'POST /negociacoes/:id/avaliacao');
    const b = corpoValidado(c, rotaDe('POST /negociacoes/:id/avaliacao').entrada.corpo as z.ZodType) as Obj;
    const r = ok(await rpc('avaliacao_criar', hash, ctx, { negociacao_id: p.id, nota: b.nota, ...(b.comentario !== undefined ? { comentario: b.comentario } : {}) }), 201);
    const em = new Date(d.agora()).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return c.json(Avaliacao.parse({ id: r.id, nota: b.nota, comentario: b.comentario ?? null, em }), 201);
  });

  // ---------------------------------------------------------------- perfil público com reputação real (A33: nota média só com 3+)
  app.get('/api/perfis/:id', async (c) => {
    semConsulta(c);
    const p = paramsDe(c, 'GET /perfis/:id');
    const j = ok(await rpc('perfil_reputacao', null, await ctxDe(c), { conta_id: p.id }), 200);
    const confirmadas = Number(j.negociacoes_confirmadas);
    return c.json(PerfilPublico.parse({
      id: j.conta_id, nome: j.nome, uf: j.uf, membro_desde: String(j.membro_desde).slice(0, 10), negociacoes_confirmadas: confirmadas,
      avaliacoes: { quantidade: Number(j.avaliacoes), nota_media: j.nota_media === null || j.nota_media === undefined ? null : Number(j.nota_media) },
      rotulo_reputacao: rotuloReputacao(confirmadas)
    }));
  });
}
