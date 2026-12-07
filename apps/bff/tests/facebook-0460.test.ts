import { describe, expect, it } from 'vitest';
import { comentarioGatilho, criarFacebookGraph, textoPost, textoResposta, textoVitrine, type FacebookPort } from '../src/facebook.ts';
import type { Banco, FuncaoRpc, RespostaRpc } from '../src/portas.ts';
import { executarComentarios, executarFacebook, executarVitrine } from '../src/tick.ts';

/** Graph API falsa (igual à de facebook-menu.test.ts). */
function graph(responder: (url: string, init: RequestInit) => Response | 'rede') {
  const chamadas: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    chamadas.push({ url: String(url), init });
    const r = responder(String(url), init);
    if (r === 'rede') throw new TypeError('fetch failed');
    return r;
  }) as typeof fetch;
  return { f, chamadas };
}
const json = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
const CFG = { paginaId: '1234567890', token: 'EAAB'.padEnd(80, 'x') };
const SITE = 'https://balcao.test';
const CHAVE = 'k'.repeat(43);
const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

/** Banco falso: responde por função e guarda o que recebeu. */
function banco(resp: Partial<Record<FuncaoRpc, (dados: Record<string, unknown>) => RespostaRpc>>) {
  const chamadas: Array<{ fn: FuncaoRpc; dados: Record<string, unknown> }> = [];
  const b: Banco = {
    async chamar(fn, _hash, _ctx, dados) {
      chamadas.push({ fn, dados });
      const r = resp[fn];
      return r ? r(dados) : { status: 200, corpo: {} };
    }
  } as Banco;
  return { b, chamadas };
}

describe('post com todas as fotos (0460)', () => {
  it('sobe cada foto sem publicar e junta tudo num post; o token nunca vai na URL', async () => {
    let n = 0;
    const g = graph((url) => {
      if (url.endsWith(`/${CFG.paginaId}/photos`)) return json(200, { id: `9${++n}` });
      if (url.endsWith(`/${CFG.paginaId}/feed`)) return json(200, { id: `${CFG.paginaId}_77` });
      return json(404, {});
    });
    const fb = criarFacebookGraph(CFG, { fetch: g.f });
    expect(await fb.publicarFotos('texto', ['https://a/1', 'https://a/2'])).toEqual({ tipo: 'ok', postId: `${CFG.paginaId}_77` });
    expect(g.chamadas.map((c) => c.url.split('/').pop())).toEqual(['photos', 'photos', 'feed']);
    const corpoFoto = new URLSearchParams(String(g.chamadas[0]!.init.body));
    expect(corpoFoto.get('published')).toBe('false');
    expect(corpoFoto.get('url')).toBe('https://a/1');
    const corpoPost = new URLSearchParams(String(g.chamadas[2]!.init.body));
    expect(corpoPost.get('attached_media[0]')).toBe('{"media_fbid":"91"}');
    expect(corpoPost.get('attached_media[1]')).toBe('{"media_fbid":"92"}');
    for (const c of g.chamadas) expect(c.url).not.toContain(CFG.token);
  });

  it('as fotos sobem ao mesmo tempo e o post mantém a ordem da lista, mesmo com a 1ª chegando por último', async () => {
    let abertas = 0; let maxAbertas = 0;
    const f = (async (url: string | URL, init: RequestInit = {}) => {
      const u = String(url);
      if (u.endsWith('/photos')) {
        const foto = new URLSearchParams(String(init.body)).get('url') ?? '';
        abertas++; maxAbertas = Math.max(maxAbertas, abertas);
        await new Promise((ok) => setTimeout(ok, foto.endsWith('/1') ? 40 : 5));
        abertas--;
        return json(200, { id: foto.endsWith('/1') ? '81' : foto.endsWith('/2') ? '82' : '83' });
      }
      const corpo = new URLSearchParams(String(init.body));
      return json(200, { id: `${CFG.paginaId}_${corpo.get('attached_media[0]')?.includes('81') && corpo.get('attached_media[2]')?.includes('83') ? '1' : '0'}` });
    }) as typeof fetch;
    const fb = criarFacebookGraph(CFG, { fetch: f });
    expect(await fb.publicarFotos('t', ['https://a/1', 'https://a/2', 'https://a/3'])).toEqual({ tipo: 'ok', postId: `${CFG.paginaId}_1` });
    expect(maxAbertas).toBe(3);
  });

  it('foto recusada: apaga as que já subiram e devolve a falha; post com 200 sem id = incerto', async () => {
    let n = 0;
    const g = graph((url, init) => {
      if (init.method === 'DELETE') return json(200, { success: true });
      if (url.endsWith('/photos')) return ++n === 1 ? json(200, { id: '91' }) : json(400, { error: { code: 190 } });
      return json(500, {});
    });
    const fb = criarFacebookGraph(CFG, { fetch: g.f });
    expect(await fb.publicarFotos('t', ['u1', 'u2'])).toEqual({ tipo: 'falha', codigo: 'TOKEN_EXPIRADO', degradar: true });
    expect(g.chamadas.some((c) => c.init.method === 'DELETE' && c.url.endsWith('/91'))).toBe(true);
    const incerto = criarFacebookGraph(CFG, { fetch: graph((url) => (url.endsWith('/photos') ? json(200, { id: '91' }) : json(200, {}))).f });
    expect(await incerto.publicarFotos('t', ['u1'])).toEqual({ tipo: 'incerto' });
    expect(await fb.publicarFotos('t', [])).toEqual({ tipo: 'falha', codigo: 'SEM_FOTO', degradar: false });
  });

  it('o tick manda os links públicos das fotos do anúncio (até 10) e cai no post de link sem foto', async () => {
    const usados: Array<{ tipo: string; urls?: string[] }> = [];
    const porta = {
      quemSou: async () => ({ tipo: 'ok' as const, id: CFG.paginaId, nome: 'P' }),
      publicarFotos: async (_t: string, urls: string[]) => { usados.push({ tipo: 'fotos', urls }); return { tipo: 'ok' as const, postId: '1_1' }; },
      publicar: async () => { usados.push({ tipo: 'link' }); return { tipo: 'ok' as const, postId: '1_2' }; }
    } as unknown as FacebookPort;
    const anuncio = (fotos: string[]) => ({ codigo: '#NUM-1001', titulo: 'Moeda', preco_formatado: 'R$ 10,00', uf: 'SP', tipo: 'moeda', categoria: 'peca_avulsa', replica: false, fotos });
    const { b } = banco({
      fb_reservar: () => ({ status: 200, corpo: { jobs: [{ anuncio_id: ID1, numero: 1001, acao: 'publicar', anuncio: anuncio([ID1, ID2]) }] } }),
      fb_resultado: () => ({ status: 200, corpo: { estado: 'publicado' } })
    });
    await executarFacebook({ banco: b, log: () => undefined, midiaHmac: CHAVE, agora: () => 1_800_000_000_000 }, { porta, cfg: CFG }, SITE, 'r1');
    expect(usados[0]!.tipo).toBe('fotos');
    expect(usados[0]!.urls).toHaveLength(2);
    expect(usados[0]!.urls![0]).toMatch(new RegExp(`^${SITE}/midia/${ID1}/1600\\?e=\\d+&a=[A-Za-z0-9_-]+&k=p$`));
    const semFoto = banco({
      fb_reservar: () => ({ status: 200, corpo: { jobs: [{ anuncio_id: ID1, numero: 1001, acao: 'publicar', anuncio: anuncio([]) }] } }),
      fb_resultado: () => ({ status: 200, corpo: {} })
    });
    await executarFacebook({ banco: semFoto.b, log: () => undefined, midiaHmac: CHAVE }, { porta, cfg: CFG }, SITE, 'r2');
    expect(usados[1]!.tipo).toBe('link');
  });

  it('texto do post ganha hashtags pelo tipo e pelo lote; nunca contato', () => {
    const t = textoPost({ titulo: 'Lote 10 moedas', preco_formatado: 'R$ 100,00', uf: 'MG', codigo: '#NUM-9', replica: false, tipo: 'moeda', categoria: 'lote' }, 'l');
    expect(t).toContain('#numismatica #moedas #lote #BalcaoNumismatico');
    expect(t).not.toMatch(/@|whats/i);
  });
});

describe('vitrine semanal (0460)', () => {
  it('publica a lista com uma foto por anúncio, retira a anterior e devolve o resultado ao banco', async () => {
    const porta = {
      publicarFotos: async () => ({ tipo: 'ok' as const, postId: '1_50' }),
      retirar: async (id: string) => (id === '1_40' ? { tipo: 'ok' as const } : { tipo: 'falha' as const, codigo: 'REDE', degradar: false })
    } as unknown as FacebookPort;
    const itens = [
      { codigo: '#NUM-1001', titulo: 'Lote de moedas', preco_formatado: 'R$ 50,00', categoria: 'lote', quantidade: 12, foto_id: ID1 },
      { codigo: '#NUM-1002', titulo: '1 Cruzeiro 1945', preco_formatado: 'R$ 8,00', categoria: 'peca_avulsa', quantidade: 1, foto_id: ID2 }
    ];
    const { b, chamadas } = banco({
      fb_vitrine_reservar: () => ({ status: 200, corpo: { job: { semana: '2030-01-07', itens, anteriores: ['1_40', '1_41'] } } }),
      fb_vitrine_resultado: () => ({ status: 200, corpo: { estado: 'publicado' } })
    });
    expect(await executarVitrine({ banco: b, log: () => undefined, midiaHmac: CHAVE }, { porta, cfg: CFG }, SITE, 'r1')).toBe(1);
    expect(chamadas.find((c) => c.fn === 'fb_vitrine_resultado')!.dados).toMatchObject({ semana: '2030-01-07', resultado: 'ok', post_id: '1_50', retirados: ['1_40'] });
    const texto = textoVitrine(itens, SITE, new Date('2030-01-13T15:00:00Z'));
    expect(texto).toContain('1. Lote de moedas (lote, 12 peças) · R$ 50,00 · https://balcao.test/anuncio/NUM-1001');
    expect(texto).toContain('Lista de 13/01.');
    expect(texto).not.toMatch(/@|whats/i);
  });
  it('retirada (A89): peça da vitrine saiu -> apaga o post e avisa o banco; falha volta a tentar', async () => {
    const apagados: string[] = [];
    const porta = { retirar: async (id: string) => (apagados.push(id), { tipo: 'ok' as const }), publicarFotos: async () => { throw new Error('não devia'); } } as unknown as FacebookPort;
    const { b, chamadas } = banco({
      fb_vitrine_reservar: () => ({ status: 200, corpo: { job: { semana: '2030-01-07', retirar: '1_40' }, situacao: 'retirar' } }),
      fb_vitrine_resultado: () => ({ status: 200, corpo: { estado: 'retirado' } })
    });
    expect(await executarVitrine({ banco: b, log: () => undefined, midiaHmac: CHAVE }, { porta, cfg: CFG }, SITE, 'r1')).toBe(0);
    expect(apagados).toEqual(['1_40']);
    expect(chamadas.at(-1)).toMatchObject({ fn: 'fb_vitrine_resultado', dados: { semana: '2030-01-07', resultado: 'ok' } });
    const falha = { retirar: async () => ({ tipo: 'falha' as const, codigo: 'REDE', degradar: false }) } as unknown as FacebookPort;
    const x = banco({ fb_vitrine_reservar: () => ({ status: 200, corpo: { job: { semana: '2030-01-07', retirar: '1_40' } } }), fb_vitrine_resultado: () => ({ status: 200, corpo: { estado: 'publicado' } }) });
    await executarVitrine({ banco: x.b, log: () => undefined, midiaHmac: CHAVE }, { porta: falha, cfg: CFG }, SITE, 'r2');
    expect(x.chamadas.at(-1)).toMatchObject({ fn: 'fb_vitrine_resultado', dados: { resultado: 'falha', codigo: 'REDE' } });
  });
  it('sem job, não chama a Meta', async () => {
    const porta = { publicarFotos: async () => { throw new Error('não devia'); } } as unknown as FacebookPort;
    const { b } = banco({ fb_vitrine_reservar: () => ({ status: 200, corpo: { job: null, situacao: 'fora_do_horario' } }) });
    expect(await executarVitrine({ banco: b, log: () => undefined, midiaHmac: CHAVE }, { porta, cfg: CFG }, SITE, 'r1')).toBe(0);
  });
});

describe('comentário-gatilho (0460)', () => {
  it('reconhece quem pede informação', () => {
    for (const t of ['Quero!', 'tenho interesse', 'Valor?', 'qual o preço', 'Ainda tem?', 'Está disponível?', 'Interessado']) expect(comentarioGatilho(t), t).toBe(true);
    for (const t of ['Quanto custa?', 'eu quero essa', 'Como compro?', 'Qual o valor']) expect(comentarioGatilho(t), t).toBe(true);
    for (const t of ['Quanto?', 'preço', 'Valor??']) expect(comentarioGatilho(t), t).toBe(true);
    for (const t of ['Não quero', 'nao tenho interesse', 'Eu não quero essa', 'Quanto tempo leva o correio para MG']) expect(comentarioGatilho(t), t).toBe(false);
    // elogio e conversa não recebem resposta (antes "vende", "info" e "link" disparavam)
    for (const t of ['Linda peça', 'Parabéns', '👏👏', 'Ótimo vendedor, recomendo', 'vi o link ontem', 'mais info sobre a casa da moeda', 'Querosene']) expect(comentarioGatilho(t), t).toBe(false);
  });
  it('responde em particular e, se a Meta recusar, no próprio comentário; ignora a página, o velho e o que não pede nada', async () => {
    const respondidos: Array<{ modo: string; id: string; texto: string }> = [];
    const agora = Date.parse('2030-01-13T15:00:00Z');
    const porta = {
      comentarios: async () => ({ tipo: 'ok' as const, itens: [
        { id: '9_1', postId: '1_50', texto: 'Quero', deId: '555', em: '2030-01-13T14:00:00+0000' },
        { id: '9_2', postId: '1_51', texto: 'Valor?', deId: null, em: '2030-01-13T14:00:00+0000' },
        { id: '9_3', postId: '1_50', texto: 'Quero', deId: CFG.paginaId, em: '2030-01-13T14:00:00+0000' },   // a própria página
        { id: '9_4', postId: '1_50', texto: 'Linda!', deId: '556', em: '2030-01-13T14:00:00+0000' },         // não pede nada
        { id: '9_5', postId: '1_50', texto: 'Quero', deId: '557', em: '2029-12-01T14:00:00+0000' },          // velho
        { id: '9_6', postId: '8_88', texto: 'Quero', deId: '558', em: '2030-01-13T14:00:00+0000' }           // post que não olhamos
      ] }),
      responderPrivado: async (id: string, texto: string) => (id === '9_1' ? (respondidos.push({ modo: 'privada', id, texto }), { tipo: 'ok' as const }) : { tipo: 'falha' as const, codigo: 'SEM_PERMISSAO', degradar: true }),
      responderComentario: async (id: string, texto: string) => { respondidos.push({ modo: 'comentario', id, texto }); return { tipo: 'ok' as const }; }
    } as unknown as FacebookPort;
    const { b, chamadas } = banco({
      fb_comentarios_reservar: () => ({ status: 200, corpo: { checar: true, posts: { '1_50': '#NUM-1001', '1_51': 'vitrine' }, cota: 30 } }),
      fb_comentario_marcar: () => ({ status: 200, corpo: { novo: true } }),
      fb_comentario_resultado: () => ({ status: 200, corpo: { ok: true } }),
      fb_rotina_fim: () => ({ status: 200, corpo: { ok: true } })
    });
    expect(await executarComentarios({ banco: b, log: () => undefined, midiaHmac: CHAVE, agora: () => agora }, { porta, cfg: CFG }, SITE, 'r1')).toBe(2);
    // o banco recebe só um HMAC de quem comentou (uma resposta por pessoa e post a cada 24 h), nunca o id
    const marcas = chamadas.filter((c) => c.fn === 'fb_comentario_marcar').map((c) => c.dados);
    expect(marcas[0]!.autor_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(marcas)).not.toContain('"555"');
    // sem autor (9_2), o código vem do próprio comentário: comentários anônimos não se bloqueiam uns aos outros
    expect(marcas[1]!.autor_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(marcas[1]!.autor_hash).not.toBe(marcas[0]!.autor_hash);
    expect(respondidos.map((r) => `${r.modo}:${r.id}`)).toEqual(['privada:9_1', 'comentario:9_2']);
    expect(respondidos[0]!.texto).toContain(`${SITE}/anuncio/NUM-1001`);
    expect(respondidos[1]!.texto).toContain(SITE);
    expect(chamadas.filter((c) => c.fn === 'fb_comentario_resultado').map((c) => c.dados.resultado)).toEqual(['privada', 'comentario']);
    expect(chamadas.at(-1)).toMatchObject({ fn: 'fb_rotina_fim', dados: { nome: 'comentarios', ok: true } });
  });
  it('sem a chave de HMAC não lê nem responde', async () => {
    const porta = { comentarios: async () => { throw new Error('não devia'); } } as unknown as FacebookPort;
    const { b, chamadas } = banco({});
    expect(await executarComentarios({ banco: b, log: () => undefined }, { porta, cfg: CFG }, SITE, 'r1')).toBe(0);
    expect(chamadas).toHaveLength(0);
  });
  it('token sem permissão de leitura: pausa 6 h e não responde nada', async () => {
    const porta = { comentarios: async () => ({ tipo: 'falha' as const, codigo: 'SEM_PERMISSAO', degradar: true }) } as unknown as FacebookPort;
    const { b, chamadas } = banco({ fb_comentarios_reservar: () => ({ status: 200, corpo: { checar: true, posts: { '1_50': '#NUM-1001' }, cota: 30 } }) });
    expect(await executarComentarios({ banco: b, log: () => undefined, midiaHmac: CHAVE }, { porta, cfg: CFG }, SITE, 'r1')).toBe(0);
    expect(chamadas.at(-1)).toMatchObject({ fn: 'fb_rotina_fim', dados: { ok: false, codigo: 'SEM_PERMISSAO', pausa_min: 360 } });
  });
  it('resposta sem contato de ninguém', () => {
    expect(textoResposta('#NUM-1001', SITE)).not.toMatch(/@|whats|\(\d\d\)/i);
    expect(textoResposta('vitrine', SITE)).toContain('#NUM-');
  });
  it('lê os comentários de primeiro nível com o token no cabeçalho', async () => {
    const g = graph(() => json(200, { data: [{ id: '1_50', comments: { data: [{ id: '9_1', message: 'Quero', from: { id: '5' }, created_time: '2030-01-13T14:00:00+0000' }] } }] }));
    const fb = criarFacebookGraph(CFG, { fetch: g.f });
    expect(await fb.comentarios()).toEqual({ tipo: 'ok', itens: [{ id: '9_1', postId: '1_50', texto: 'Quero', deId: '5', em: '2030-01-13T14:00:00+0000' }] });
    expect(decodeURIComponent(g.chamadas[0]!.url)).toContain('comments.filter(toplevel)');
    expect(g.chamadas[0]!.url).not.toContain(CFG.token);
    const sem = criarFacebookGraph(CFG, { fetch: graph(() => json(400, { error: { code: 10 } })).f });
    expect(await sem.comentarios()).toEqual({ tipo: 'falha', codigo: 'SEM_PERMISSAO', degradar: true });
  });
});
