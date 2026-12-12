/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * 0460 na tela (Edge, CSP do BFF, API simulada pelo contrato): galeria com setas e pino do indício, termômetro de preços,
 * Radar de garimpo, Meu álbum (selo nas cartelas) e Mesa de inspeção (lupa 4x, brilho, contraste, comparação sincronizada).
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const RAIZ = resolve(__dirname, '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');
let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;
test.beforeAll(async () => {
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4187, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
});

type Json = Record<string, any>;
const U = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ok = (body: unknown, status = 200) => ({ status, body });
const nao = { status: 404, body: { erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'Não encontrado.' }, requisicao_id: U(999) } };
const VISITANTE = ok({ visitante: true, ia_disponivel: false });
const LARGURAS = [360, 390, 1200, 1280, 1440];
const CAPTURAS = process.env.CAPTURAS_0460_DIR ?? 'D:/Temp/balcao-0460/capturas';
mkdirSync(CAPTURAS, { recursive: true });
const VENDEDOR = { id: U(2), nome: 'Carlos Numismata', uf: 'MG' };
const USUARIO = ok({ visitante: false, conta: { id: U(1), nome: 'Rafael Teste', uf: 'SP', email: 'r@exemplo.com', email_confirmado: true, estado: 'ativa' }, suspensao: null, papeis: ['usuario'], escopo: 'completo', csrf: 'csrf-de-teste-com-mais-de-20-caracteres', reautenticado_ate: null, ia_disponivel: false });

/** Moeda desenhada: cor e texto mudam com o número da foto (anverso par, reverso ímpar). */
function moeda(n: number): string {
  const cores = ['#c9a45c', '#b7b2a6', '#a8743d', '#d0c3a0'];
  const cor = cores[n % 4];
  const lado = n % 2 ? '2000' : 'BRASIL';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="#1d1913"/><circle cx="400" cy="400" r="320" fill="${cor}"/><circle cx="400" cy="400" r="290" fill="none" stroke="#3b2c14" stroke-opacity=".5" stroke-width="6" stroke-dasharray="4 10"/><circle cx="400" cy="400" r="250" fill="none" stroke="#3b2c14" stroke-opacity=".35" stroke-width="3"/><text x="400" y="380" font-family="Georgia,serif" font-size="96" text-anchor="middle" fill="#3b2c14">${lado}</text><text x="400" y="480" font-family="Georgia,serif" font-size="64" text-anchor="middle" fill="#3b2c14">1935</text><circle cx="560" cy="250" r="14" fill="#3b2c14" fill-opacity=".7"/></svg>`;
}
const foto = (n: number, alt: string, ordem = 0, papel = 'anverso') => ({ id: U(n), url: `/midia/${U(n)}/1600`, alt, largura: 800, altura: 800, papel, ordem });
const cartao = (i: number, titulo: string, preco: number | null, extra: Json = {}) => ({
  codigo: `#NUM-${1050 + i}`, titulo, tipo: 'moeda', categoria: 'peca_avulsa', preco_centavos: preco, preco_formatado: preco === null ? 'A combinar' : `R$ ${(preco / 100).toFixed(2).replace('.', ',')}`,
  replica: false, estado: 'ativo', foto: { id: U(200 + i * 2), url: `/midia/${U(200 + i * 2)}/480`, alt: `Anverso, ${titulo}`, largura: 800, altura: 800 }, vendedor: VENDEDOR, ...extra
});
const TITULOS = ['Moeda 2000 Réis 1935, Santos Dumont, prata', 'Moeda 2000 Réis 1935 Santos Dumont, data dupla?', 'Moeda 1000 Réis 1927, prata, Independência', 'Moeda 400 Réis 1938, Getúlio Vargas'];
const detalhe = (i: number, extra: Json = {}) => ({
  ...cartao(i, TITULOS[i]!, [15000, 9000, 22000, 4500][i]!), id: U(500 + i), descricao: 'Moeda de prata de 1935, comemorativa de Santos Dumont.', quantidade: 1,
  campos_dominio: { pais: 'Brasil', denominacao: '2000 Réis', ano: 1935, material: 'Prata', conservacao: 'SOB' },
  fotos: [foto(200 + i * 2, `Anverso, ${TITULOS[i]}`, 0, 'anverso'), foto(201 + i * 2, `Reverso, ${TITULOS[i]}`, 1, 'reverso')],
  preco_por_peca: null, publicado_em: '2026-12-06T20:00:00Z', faixa: null, ...extra
});
const REFERENCIA = ok({ estimativa: null, suficiente: true, n: 8, minimo: 5, menor_centavos: 11000, maior_centavos: 19000, medio_centavos: 14500, de: '2026-03-10T12:00:00Z', ate: '2026-11-28T12:00:00Z' });
const GARIMPO_1 = ok({ indicio: { texto: 'Possível data repetida no ano (o 5 parece ter um traço por baixo)', foto_id: U(203), ordem: 1, caixa: [420, 520, 520, 640] }, abaixo: { base: 'vendas', medio_centavos: 14500, n: 8, percentual: 37 }, mercado: null });

type Resp = { status: number; body?: unknown } | ((u: URL, body: any) => { status: number; body?: unknown });
interface Sessao { page: Page; chamadas: { chave: string; url: URL; body: any }[] }
async function abrir(largura: number, custom: Record<string, Resp>): Promise<Sessao> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: largura < 768 ? 844 : 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const s: Sessao = { page, chamadas: [] };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.route('**/midia/**', (route) => {
    const n = Number(/-(\d{12})\//.exec(route.request().url())?.[1] ?? 0);
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: moeda(n) });
  });
  await ctx.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const chave = `${req.method()} ${u.pathname.replace(/^\/api/, '')}`;
    let body: any;
    try { body = req.postData() ? JSON.parse(req.postData() as string) : undefined; } catch { body = undefined; }
    s.chamadas.push({ chave, url: u, body });
    let c = custom[chave];
    if (typeof c === 'function') c = c(u, body);
    const r = c ?? nao;
    return route.fulfill({ status: r.status, contentType: 'application/json', body: r.body === undefined ? '' : JSON.stringify(r.body) });
  });
  return s;
}
async function ir(s: Sessao, caminho: string) {
  await s.page.goto(urlWeb + caminho);
  await s.page.waitForLoadState('networkidle');
  await s.page.evaluate(() => document.fonts.ready);
}
async function limpo(page: Page) {
  const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  const lateral = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(csp, 'violações de CSP').toEqual([]);
  expect(lateral, `rolagem horizontal em ${page.url()}`).toBeLessThanOrEqual(0);
}
async function axe(page: Page) {
  await page.evaluate(axeFonte);
  const v = await page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: unknown[] }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    });
    return r.violations.map((x) => ({ id: x.id, impacto: x.impact, alvos: x.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  });
  return v.filter((x) => x.impacto === 'serious' || x.impacto === 'critical');
}


test('anúncio: setas e contador, pino dourado do indício com o motivo, termômetro de preços e radar de garimpo', async () => {
  for (const w of LARGURAS) {
    const s = await abrir(w, { 'GET /sessao': VISITANTE, 'GET /anuncios/NUM-1051': ok(detalhe(1)), 'GET /anuncios/NUM-1051/garimpo': GARIMPO_1, 'GET /referencias-preco': REFERENCIA, 'GET /tipos-peca': nao });
    await ir(s, '/anuncio/NUM-1051');
    await expect(s.page.getByRole('heading', { level: 1 })).toContainText('data dupla');
    await expect(s.page.getByText('1 de 2', { exact: true })).toBeVisible();
    // O indício está na foto 2: a miniatura avisa e o pino só aparece nela.
    await expect(s.page.getByRole('tab', { name: 'Foto 2 de 2, com indício da IA' })).toBeVisible();
    await expect(s.page.locator('.pino-indicio')).toHaveCount(0);
    await s.page.getByRole('button', { name: /^Próxima foto/ }).click();
    const pino = s.page.getByRole('button', { name: /^Indício da IA nesta foto/ });
    await expect(pino).toBeVisible();
    await pino.click();
    await expect(s.page.getByRole('status').filter({ hasText: 'Confira com o vendedor' })).toBeVisible();
    const radar = s.page.getByRole('region', { name: 'Radar de garimpo' });
    await expect(radar).toContainText('37% abaixo');
    await expect(radar).toContainText('É um indício, confira');
    await expect(radar).not.toContainText(/raro|autêntic|mercado/i);
    const termo = s.page.getByRole('region', { name: 'Termômetro de preços' });
    await expect(termo).toContainText('MédioR$ 145,00');
    await expect(termo).toContainText('abaixo de todas as vendas');
    await expect(termo).not.toContainText(/justo|mercado/i);
    await s.page.screenshot({ path: `${CAPTURAS}/anuncio-${w}.png`, fullPage: true });
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
});

test('0510: faixa de mercado no termômetro (dentro, abaixo e só o metal), sem "preço justo" nem rolagem lateral', async () => {
  const semVendas = (estimativa: Json) => ok({ estimativa, suficiente: false, n: 2, minimo: 5 });
  const casos: { nome: string; est: Json; preco: number; abaixo: Json | null; tem: string[]; naoTem: RegExp }[] = [
    { nome: 'dentro', est: { baixo_centavos: 11000, alto_centavos: 18000, metal_centavos: 3200, metal: 'prata' }, preco: 15000, abaixo: null, tem: ['MercadoR$ 110 a R$ 180', 'Só a prataR$ 32', 'dentro da faixa', 'Estimativa para 2000 Réis 1935', 'Não é avaliação'], naoTem: /justo|Sem amostras/i },
    { nome: 'abaixo', est: { baixo_centavos: 1250000, alto_centavos: 1890000, metal_centavos: 1184900, metal: 'ouro' }, preco: 900000, abaixo: { base: 'metal', medio_centavos: 1184900, n: 0, percentual: 24 }, tem: ['R$ 12.500 a R$ 18.900', 'Só o ouroR$ 11.849', 'abaixo da faixa'], naoTem: /justo/i },
    { nome: 'so-metal', est: { baixo_centavos: 560000, alto_centavos: null, metal_centavos: 560000, metal: 'ouro' }, preco: 800000, abaixo: null, tem: ['Só o ouroR$ 5.600'], naoTem: /justo|faixa|MercadoR/i }
  ];
  for (const w of [360, 1280]) {
    for (const c of casos) {
      const s = await abrir(w, {
        'GET /sessao': VISITANTE, 'GET /referencias-preco': semVendas(c.est), 'GET /anuncios/NUM-1051/garimpo': ok({ indicio: null, abaixo: c.abaixo, mercado: c.est }),
        'GET /anuncios/NUM-1051': ok(detalhe(1, { preco_centavos: c.preco, preco_formatado: `R$ ${(c.preco / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` }))
      });
      await ir(s, '/anuncio/NUM-1051');
      const termo = s.page.getByRole('region', { name: 'Termômetro de preços' });
      for (const t of c.tem) await expect(termo).toContainText(t);
      await expect(termo).not.toContainText(c.naoTem);
      if (c.abaixo) await expect(s.page.getByRole('region', { name: 'Radar de garimpo' })).toContainText('24% abaixo do valor do metal, R$ 11.849,00.');
      await s.page.screenshot({ path: `${CAPTURAS}/mercado-${c.nome}-${w}.png`, fullPage: true });
      await limpo(s.page);
      expect(await axe(s.page)).toEqual([]);
      await s.page.context().close();
    }
  }
});

test('vendedor: vê o indício da IA só para ele e decide mostrar aos compradores (F7)', async () => {
  let mostrar = false;
  const IND = { texto: 'Possível data repetida no ano', foto_id: U(203), ordem: 1, caixa: [420, 520, 520, 640] };
  const s = await abrir(390, {
    'GET /sessao': USUARIO, 'GET /anuncios/NUM-1051': ok(detalhe(1, { vendedor: { id: U(1), nome: 'Rafael Teste', uf: 'SP' } })),
    'GET /anuncios/NUM-1051/garimpo': () => ok({ indicio: mostrar ? IND : null, abaixo: null, mercado: null }), 'GET /referencias-preco': REFERENCIA,
    [`GET /meus-anuncios/${U(501)}/indicio`]: () => ok({ indicio: IND, mostrar }),
    [`PUT /meus-anuncios/${U(501)}/indicio`]: (_u, b) => { mostrar = b.mostrar; return ok({ indicio: IND, mostrar }); }
  });
  await ir(s, '/anuncio/NUM-1051');
  const caixa = s.page.getByRole('region', { name: 'Indício da IA nas suas fotos' });
  await expect(caixa).toContainText('Possível data repetida no ano');
  await expect(caixa).toContainText('Só você vê');
  await expect(s.page.getByRole('region', { name: 'Radar de garimpo' })).toHaveCount(0);
  await caixa.getByRole('button', { name: 'Mostrar no anúncio' }).click();
  await expect(caixa.getByRole('button', { name: 'Não mostrar mais' })).toBeVisible();
  expect(s.chamadas.find((c) => c.chave.startsWith('PUT /meus-anuncios'))!.body).toEqual({ mostrar: true });
  await expect(s.page.getByRole('region', { name: 'Radar de garimpo' })).toContainText('Indício da IA');
  await s.page.screenshot({ path: `${CAPTURAS}/indicio-vendedor-390.png`, fullPage: true });
  await limpo(s.page);
  expect(await axe(s.page)).toEqual([]);
  await s.page.context().close();
});

test('Radar de garimpo: cartelas com o motivo, aviso fixo de indício; vazio explica', async () => {
  const itens = [
    { ...cartao(1, TITULOS[1]!, 9000), garimpo: { variante: 'Possível data repetida no ano', abaixo_percentual: 37, base: 'vendas' } },
    { ...cartao(2, TITULOS[2]!, 22000), garimpo: { variante: 'Possível reverso invertido (eixo girado)', abaixo_percentual: null, base: null } },
    { ...cartao(3, TITULOS[3]!, 4500), garimpo: { variante: null, abaixo_percentual: 25, base: 'metal' } }
  ];
  for (const w of LARGURAS) {
    const s = await abrir(w, { 'GET /sessao': VISITANTE, 'GET /garimpo': ok({ itens }) });
    await ir(s, '/garimpo');
    await expect(s.page.getByRole('heading', { level: 1, name: 'Garimpo' })).toBeVisible();
    await expect(s.page.getByText('São indícios, não certezas.')).toBeVisible();
    await expect(s.page.locator('.cartela')).toHaveCount(3);
    await expect(s.page.locator('.cartela').first()).toContainText('37% abaixo');
    await expect(s.page.locator('.cartela').nth(2)).toContainText('25% abaixo do valor do metal');
    await expect(s.page.locator('body')).not.toContainText(/raro|autêntic/i);
    expect(s.chamadas.find((c) => c.chave === 'GET /garimpo')!.url.searchParams.get('limite')).toBe('60');
    await s.page.screenshot({ path: `${CAPTURAS}/garimpo-${w}.png`, fullPage: true });
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
  const v = await abrir(390, { 'GET /sessao': VISITANTE, 'GET /garimpo': ok({ itens: [] }) });
  await ir(v, '/garimpo');
  await expect(v.page.getByRole('heading', { name: 'Nenhum indício agora' })).toBeVisible();
  await v.page.context().close();
});

test('Meu álbum: incluir, à venda agora, selo "Falta na sua coleção" nas cartelas, já tenho; visitante vê o convite', async () => {
  let itens = [{ id: U(700), texto: '2000 réis 1935', criado_em: '2026-12-06T20:00:00Z' }];
  const lista = () => ok({ itens, maximo: 200 });
  const busca = ok({ itens: [cartao(0, TITULOS[0]!, 15000), cartao(2, TITULOS[2]!, 22000)], proximo_cursor: null });
  for (const w of LARGURAS) {
    itens = [{ id: U(700), texto: '2000 réis 1935', criado_em: '2026-12-06T20:00:00Z' }];
    const s = await abrir(w, {
      'GET /sessao': USUARIO, 'GET /album': () => lista(), 'GET /anuncios': busca,
      'POST /album': (_u, b) => { itens = [{ id: U(701), texto: b.texto, criado_em: '2026-12-07T10:00:00Z' }, ...itens]; return ok({ itens, maximo: 200 }, 201); },
      'DELETE /album/d0000000-0000-4000-8000-000000000701': () => { itens = itens.filter((i) => i.id !== U(701)); return lista(); }
    });
    await ir(s, '/album');
    await expect(s.page.getByRole('heading', { level: 1, name: 'Meu álbum' })).toBeVisible();
    // À venda agora: só o que casa com o item (o 1000 réis 1927 fica de fora), com o selo.
    const venda = s.page.getByRole('region', { name: 'À venda agora' });
    await expect(venda.locator('.cartela')).toHaveCount(1);
    await expect(venda.locator('.cartela__falta')).toContainText('Falta na sua coleção');
    await s.page.getByRole('textbox', { name: 'Peça que falta' }).fill('400 réis 1938');
    await s.page.getByRole('button', { name: 'Incluir no álbum' }).click();
    await expect(s.page.getByText('400 réis 1938', { exact: true })).toBeVisible();
    expect(s.chamadas.find((c) => c.chave === 'POST /album')!.body).toEqual({ texto: '400 réis 1938' });
    await s.page.screenshot({ path: `${CAPTURAS}/album-${w}.png`, fullPage: true });
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.getByRole('button', { name: 'Já tenho, tirar do álbum: 400 réis 1938' }).click();
    await expect(s.page.getByText('400 réis 1938', { exact: true })).toHaveCount(0);
    // Na busca, a cartela da peça que falta ganha o selo.
    await ir(s, '/');
    await expect(s.page.locator('.cartela', { hasText: 'Santos Dumont' }).locator('.cartela__falta')).toBeVisible();
    await expect(s.page.locator('.cartela', { hasText: '1000 Réis 1927' }).locator('.cartela__falta')).toHaveCount(0);
    if (w === 390) await s.page.screenshot({ path: `${CAPTURAS}/inicio-selo-${w}.png` });
    await s.page.context().close();
  }
  const v = await abrir(390, { 'GET /sessao': VISITANTE, 'GET /album': { status: 401, body: { erro: { codigo: 'NAO_AUTENTICADO', mensagem: 'Entre.' }, requisicao_id: U(998) } } });
  await ir(v, '/album');
  await expect(v.page.getByText(/Entre para montar o seu álbum/)).toBeVisible();
  await v.page.context().close();
});

test('Mesa de inspeção: lupa 4x, zoom, brilho e contraste, comparar com outro anúncio e mover juntos', async () => {
  for (const w of LARGURAS) {
    const s = await abrir(w, {
      'GET /sessao': VISITANTE, 'GET /anuncios/NUM-1050': ok(detalhe(0)), 'GET /anuncios/NUM-1051': ok(detalhe(1)),
      'GET /anuncios': ok({ itens: [cartao(0, TITULOS[0]!, 15000), cartao(1, TITULOS[1]!, 9000)], proximo_cursor: null })
    });
    await ir(s, '/inspecao/NUM-1050?foto=2');
    await expect(s.page.getByRole('heading', { level: 1, name: 'Mesa de inspeção' })).toBeVisible();
    await expect(s.page.getByRole('button', { name: 'Foto 2 de 2' }).first()).toHaveAttribute('aria-pressed', 'true');
    // A procura começa com denominação e ano e não lista o próprio anúncio.
    await expect(s.page.getByRole('searchbox', { name: /Comparar com outro anúncio/ })).toHaveValue('2000 Réis 1935');
    const achados = s.page.getByRole('list', { name: 'Anúncios para comparar' }).getByRole('button');
    await expect(achados).toHaveCount(1);
    // Brilho e contraste viram filtro na foto.
    await s.page.getByRole('slider', { name: /Brilho/ }).fill('140');
    await s.page.getByRole('slider', { name: /Contraste/ }).fill('180');
    const filtro = () => s.page.locator('.mesa__palco img').first().evaluate((i) => getComputedStyle(i).filter);
    await expect.poll(filtro).toContain('brightness(1.4)');
    await expect.poll(filtro).toContain('contrast(1.8)');
    // Lupa 4x: aparece onde o mouse passa.
    const palco = s.page.locator('.mesa__palco').first();
    await palco.scrollIntoViewIfNeeded();
    const r = (await palco.boundingBox())!;
    await s.page.mouse.move(r.x + r.width * 0.6, r.y + r.height * 0.4);
    await expect(s.page.locator('.mesa__lupa')).toHaveCount(1);
    const escalaLupa = await s.page.locator('.mesa__lupa-palco').evaluate((e) => new DOMMatrixReadOnly(getComputedStyle(e).transform).a);
    expect(escalaLupa).toBe(4);
    await s.page.locator('.mesa__quadro').first().screenshot({ path: `${CAPTURAS}/mesa-lupa-texto-${w}.png` });
    // Comparar: escolhe o outro; zoom e lupa andam juntos.
    await achados.first().click();
    await expect(s.page.locator('.mesa__palco')).toHaveCount(2);
    await s.page.getByRole('button', { name: 'Aumentar o zoom' }).click();
    await s.page.getByRole('button', { name: 'Aumentar o zoom' }).click();
    await expect(s.page.getByText('Zoom 2x')).toBeVisible();
    const escalas = () => s.page.locator('.mesa__palco .mesa__imagem').evaluateAll((l) => l.map((e) => new DOMMatrixReadOnly(getComputedStyle(e).transform).a));
    await expect.poll(escalas).toEqual([2, 2]);
    await s.page.locator('.mesa__palco').nth(1).scrollIntoViewIfNeeded();
    const p2 = (await s.page.locator('.mesa__palco').nth(1).boundingBox())!;
    await s.page.mouse.move(p2.x + p2.width * 0.3, p2.y + p2.height * 0.5);
    await expect(s.page.locator('.mesa__lupa')).toHaveCount(2);
    await s.page.locator('.mesa__lados').screenshot({ path: `${CAPTURAS}/mesa-lupa-${w}.png` });
    await s.page.screenshot({ path: `${CAPTURAS}/mesa-${w}.png`, fullPage: true });
    // Arrastar com "Mover juntos": as duas fotos andam.
    await s.page.getByRole('radio', { name: 'Arrastar' }).click();
    const ox = () => s.page.locator('.mesa__quadro').evaluateAll((l) => l.map((e) => (e as HTMLElement).style.getPropertyValue('--ox')));
    const antes = await ox();
    await s.page.locator('.mesa__palco').nth(1).scrollIntoViewIfNeeded();
    const p3 = (await s.page.locator('.mesa__palco').nth(1).boundingBox())!;
    await s.page.mouse.move(p3.x + p3.width * 0.5, p3.y + p3.height * 0.5);
    await s.page.mouse.down();
    await s.page.mouse.move(p3.x + p3.width * 0.3, p3.y + p3.height * 0.5, { steps: 5 });
    await s.page.mouse.up();
    const depois = await ox();
    expect(depois[0]).toBe(depois[1]);
    expect(parseFloat(depois[0]!)).toBeGreaterThan(parseFloat(antes[0]!));
    await expect(s.page.locator('body')).not.toContainText(/FDC de catálogo/i);
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
});

test('menu de períodos: Garimpo e Meu álbum na barra, 8 botões sem estourar a tela', async () => {
  for (const w of LARGURAS) {
    const s = await abrir(w, { 'GET /sessao': VISITANTE, 'GET /anuncios': ok({ itens: [cartao(0, TITULOS[0]!, 15000)], proximo_cursor: null }) });
    await ir(s, '/');
    await expect(s.page.getByRole('link', { name: /Garimpo/ }).first()).toHaveAttribute('href', '/garimpo');
    await expect(s.page.getByRole('link', { name: /Meu álbum/ }).first()).toHaveAttribute('href', '/album');
    await s.page.screenshot({ path: `${CAPTURAS}/inicio-${w}.png` });
    await limpo(s.page);
    await s.page.context().close();
  }
});

test('Como funciona: os vídeos de comprar e de vender abrem com um toque', async () => {
  const s = await abrir(390, { 'GET /sessao': VISITANTE });
  await ir(s, '/como-funciona');
  await expect(s.page.getByRole('link', { name: /como-comprar\.mp4$/ })).toHaveAttribute('href', '/video/como-comprar.mp4');
  await expect(s.page.getByRole('link', { name: /como-vender\.mp4$/ })).toHaveAttribute('href', '/video/como-vender.mp4');
  await expect(s.page.getByRole('link', { name: /como-anunciar\.mp4$/ })).toHaveAttribute('href', '/video/como-anunciar.mp4');
  const r = await s.page.request.get(`${urlWeb}/video/como-vender.mp4`);
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toContain('video/mp4');
  await s.page.screenshot({ path: `${CAPTURAS}/como-funciona-390.png`, fullPage: true });
  await limpo(s.page);
  await s.page.context().close();
});
