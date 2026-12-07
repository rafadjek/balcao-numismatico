import { describe, expect, it } from 'vitest';
import { classificar, criarFacebookGraph, textoPost } from '../src/facebook.ts';
import { TEXTO_MENU, ehSair, interpretar, normalizar } from '../src/robo-menu.ts';

/** Graph API falsa: guarda as chamadas e responde conforme o caso (A95: sucesso, token vencido, limite, post inexistente, página errada). */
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

describe('Facebook (Graph API)', () => {
  it('classifica os erros da Meta: token, permissão, limite, inexistente', () => {
    expect(classificar(400, { error: { code: 190 } })).toMatchObject({ codigo: 'TOKEN_EXPIRADO', degradar: true });
    expect(classificar(403, { error: { code: 200 } })).toMatchObject({ codigo: 'SEM_PERMISSAO', degradar: true });
    expect(classificar(400, { error: { code: 32 } })).toMatchObject({ codigo: 'LIMITE_META', degradar: true });
    expect(classificar(400, { error: { code: 100, error_subcode: 33 } })).toMatchObject({ codigo: 'NAO_EXISTE', inexistente: true, degradar: false });
    expect(classificar(502, null)).toMatchObject({ codigo: 'META_INDISPONIVEL', degradar: false });
  });

  it('texto do post: título, preço, UF, código e link; nunca contato (A88)', () => {
    const t = textoPost({ titulo: '960 Réis 1868', preco_formatado: 'R$ 1.250,00', uf: 'SP', codigo: '#NUM-1001', replica: false }, 'https://site/anuncio/NUM-1001');
    expect(t).toContain('R$ 1.250,00 · SP');
    expect(t).toContain('Código #NUM-1001');
    expect(t).toContain('https://site/anuncio/NUM-1001');
    expect(t).not.toMatch(/@|\(\d\d\)|whats/i);
    expect(textoPost({ titulo: 'x', preco_formatado: 'R$ 1,00', uf: 'MG', codigo: '#NUM-2', replica: true }, 'l')).toContain('réplica');
  });

  it('publica na página configurada com o token no corpo (nunca na URL); queda de rede = incerto', async () => {
    const g = graph((url) => (url.endsWith(`/${CFG.paginaId}/feed`) ? json(200, { id: '1234567890_555' }) : json(404, {})));
    const fb = criarFacebookGraph(CFG, { fetch: g.f });
    expect(await fb.publicar('oi', 'https://site/x')).toEqual({ tipo: 'ok', postId: '1234567890_555' });
    expect(g.chamadas[0]!.url).not.toContain(CFG.token);
    expect(String(g.chamadas[0]!.init.body)).toContain('access_token=');
    const caiu = criarFacebookGraph(CFG, { fetch: graph(() => 'rede').f });
    expect(await caiu.publicar('oi', 'l')).toEqual({ tipo: 'incerto' });
    const vencido = criarFacebookGraph(CFG, { fetch: graph(() => json(400, { error: { code: 190 } })).f });
    expect(await vencido.publicar('oi', 'l')).toEqual({ tipo: 'falha', codigo: 'TOKEN_EXPIRADO', degradar: true });
    const limite = criarFacebookGraph(CFG, { fetch: graph(() => json(400, { error: { code: 4 } })).f });
    expect(await limite.publicar('oi', 'l')).toEqual({ tipo: 'falha', codigo: 'LIMITE_META', degradar: true });
  });

  it('retirar: apagado = ok; post que já não existe = concluído; token só no cabeçalho', async () => {
    const g = graph((_u, init) => (init.method === 'DELETE' ? json(200, { success: true }) : json(500, {})));
    const fb = criarFacebookGraph(CFG, { fetch: g.f });
    expect(await fb.retirar('1_2')).toEqual({ tipo: 'ok' });
    expect(g.chamadas[0]!.url).not.toContain(CFG.token);
    expect((g.chamadas[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${CFG.token}`);
    const sumiu = criarFacebookGraph(CFG, { fetch: graph(() => json(400, { error: { code: 100, error_subcode: 33 } })).f });
    expect(await sumiu.retirar('1_2')).toEqual({ tipo: 'nao_existe' });
    const caiu = criarFacebookGraph(CFG, { fetch: graph(() => 'rede').f });
    expect(await caiu.retirar('1_2')).toEqual({ tipo: 'falha', codigo: 'REDE', degradar: false });
  });

  it('quem sou: id e nome; procurar acha só o código exato (#NUM-12 não casa com #NUM-123)', async () => {
    const fb = criarFacebookGraph(CFG, {
      fetch: graph((url) => url.includes('/me?')
        ? json(200, { id: CFG.paginaId, name: 'Balcão Numismático' })
        : url.includes(`/${CFG.paginaId}/published_posts?`)
          ? json(200, { data: [{ id: '9_1', message: 'x\nCódigo #NUM-123\n' }, { id: '9_2', message: 'y\nCódigo #NUM-12\n\nVeja' }] })
          : json(400, { error: { code: 10 } })).f
    });
    expect(await fb.quemSou()).toEqual({ tipo: 'ok', id: CFG.paginaId, nome: 'Balcão Numismático' });
    expect(await fb.procurar('#NUM-12')).toEqual({ tipo: 'achado', postId: '9_2' });
    expect(await fb.procurar('#NUM-7')).toEqual({ tipo: 'nao_achado' });
  });
});

describe('menu do robô', () => {
  it('normaliza e reconhece SAIR em qualquer forma', () => {
    expect(normalizar('  sáir! ')).toBe('SAIR');
    expect(ehSair('Parar')).toBe(true);
    expect(ehSair('catalogo parar')).toBe(false);
  });
  it('opção 5 liga o catálogo; CATALOGO PARAR desliga; o menu mostra a opção', () => {
    expect(interpretar('5', 'menu', {})).toEqual({ tipo: 'catalogo', ligar: true });
    expect(interpretar('Catálogo', 'menu', {})).toEqual({ tipo: 'catalogo', ligar: true });
    expect(interpretar('catálogo parar', 'menu', {})).toEqual({ tipo: 'catalogo', ligar: false });
    expect(TEXTO_MENU).toContain('Catálogo do dia');
  });
  it('vincular, vendido, busca e não entendi', () => {
    expect(interpretar('VINCULAR 123456', 'menu', {})).toEqual({ tipo: 'vincular', codigo: '123456' });
    expect(interpretar('vendido #NUM-1001', 'menu', {})).toEqual({ tipo: 'vendido', numero: 1001 });
    expect(interpretar('960 réis', 'buscar', {})).toEqual({ tipo: 'buscar', q: '960 réis' });
    expect(interpretar('sim', 'alerta_oferta', { q: '960' })).toEqual({ tipo: 'sim', q: '960' });
    expect(interpretar('qualquer coisa', 'menu', {})).toEqual({ tipo: 'menu', naoEntendi: true });
  });
});
