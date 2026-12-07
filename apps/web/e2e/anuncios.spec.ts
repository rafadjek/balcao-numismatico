import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/** Vitrine pública (L3F-a) contra o simulador de contrato (127.0.0.1). Listas longas e erros vêm de mocks daqui; nada fora de apps/web. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_L3FA_DIR ?? 'D:/Temp/balcao-l3f-a/capturas';
const RAIZ = resolve(__dirname, '..');
const RAIZ_REPO = resolve(RAIZ, '..', '..');
const VENDEDOR = 'a0000000-0000-4000-8000-000000000002';
const erroApi = (codigo: string, mensagem: string) => ({ erro: { codigo, mensagem }, requisicao_id: 'a0000000-0000-4000-8000-0000000000bb' });
const VISITANTE = { status: 200, body: { visitante: true } };

let sim: ChildProcess;
let urlSim = '';
let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  sim = spawn(process.execPath, ['tests/simuladores/contrato/servidor.ts', '--porta', '0', '--encerrar-ao-fechar-stdin', '--vida-max-s', '900'], { cwd: RAIZ_REPO, stdio: ['pipe', 'pipe', 'inherit'] });
  urlSim = await new Promise<string>((ok, falha) => {
    const t = setTimeout(() => falha(new Error('simulador não subiu')), 20_000);
    sim.stdout?.on('data', (b: Buffer) => {
      const m = /"escutando":"([^"]+)"/.exec(b.toString());
      if (m?.[1]) {
        clearTimeout(t);
        ok(m[1]);
      }
    });
  });
  expect(urlSim.startsWith('http://127.0.0.1:')).toBe(true);
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4177, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
  sim?.stdin?.end();
  sim?.kill();
});

/* ------------------------------------------------------------ Dados de mock */
const TIPOS = ['moeda', 'cedula', 'selo'] as const;
const TITULOS = [
  'Moeda de 1000 réis de 1925, prata',
  'Cédula de 5 cruzeiros, série A, estampa 1',
  'Selo Dom Pedro II, Olho de Boi, usado, com carimbo legível e margens amplas',
  'Moeda 500 réis 1908 Rodrigues Alves, bronze-alumínio',
  'Cédula 1 mil réis, República, circulada',
  'SeloComumaPalavraGigantesemEspacoparatestarquebradelinhaemcartelaestreita1900',
  'Moeda de 2 mil réis, 1938, prata 900',
  'Cédula de 10 mil cruzeiros, Dom Pedro I',
];
function cartao(n: number, extra: Record<string, unknown> = {}) {
  const tipo = TIPOS[n % 3]!;
  const comPreco = n % 5 !== 4;
  const centavos = 1500 + n * 1250;
  const reais = Math.floor(centavos / 100);
  const idFoto = `a0000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
  return {
    codigo: `#NUM-${String(1000 + n).padStart(4, '0')}`,
    titulo: TITULOS[n % TITULOS.length]!,
    tipo,
    categoria: 'peca_avulsa',
    preco_centavos: comPreco ? centavos : null,
    preco_formatado: comPreco ? `R$ ${reais},${String(centavos % 100).padStart(2, '0')}` : 'A combinar',
    replica: n % 7 === 3,
    estado: 'ativo',
    foto: { id: idFoto, url: `/midia/${idFoto}/m`, alt: `Anverso, ${TITULOS[n % TITULOS.length]}`, largura: 800, altura: 800 },
    vendedor: { id: VENDEDOR, nome: 'Colecionador Sul', uf: (['RS', 'SP', 'MG', 'BA'] as const)[n % 4] },
    ...extra,
  };
}
const pagina = (de: number, qtd: number, proximo: string | null): Resp => ({ status: 200, body: { itens: Array.from({ length: qtd }, (_, i) => cartao(de + i)), proximo_cursor: proximo } });

/** Foto de mentira: tapete com um disco e o lado escrito (a peça aparece de verdade nas capturas). */
function svgPeca(lado: string, cor: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="#d9dce1"/><circle cx="400" cy="400" r="300" fill="${cor}"/><circle cx="400" cy="400" r="262" fill="none" stroke="#12151c" stroke-opacity=".35" stroke-width="10"/><text x="400" y="430" font-family="sans-serif" font-size="120" text-anchor="middle" fill="#12151c">${lado}</text><circle cx="640" cy="160" r="26" fill="#12151c"/></svg>`;
}

const DETALHE = (extra: Record<string, unknown> = {}) => ({
  ...cartao(0, { titulo: 'Moeda de 1000 réis de 1925, prata', codigo: '#NUM-1234' }),
  id: 'a0000000-0000-4000-8000-000000000020', // contrato v2
  descricao: 'Moeda com pátina natural e leves marcas de uso.\nEnvio combinado entre as partes.',
  quantidade: 1,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '1000 réis', ano: 1925, material: 'prata', conservacao: 'MBC', peso: 9, diametro: 28 },
  fotos: [
    { id: 'a0000000-0000-4000-8000-000000000011', url: '/midia/a0000000-0000-4000-8000-000000000011/m', alt: 'Anverso da moeda de 1000 réis, 1925', largura: 800, altura: 800, papel: 'anverso', ordem: 0 },
    { id: 'a0000000-0000-4000-8000-000000000012', url: '/midia/a0000000-0000-4000-8000-000000000012/m', alt: 'Reverso da moeda de 1000 réis, 1925', largura: 800, altura: 800, papel: 'reverso', ordem: 1 },
  ],
  preco_por_peca: null,
  publicado_em: '2026-12-01T15:00:00Z',
  faixa: null,
  ...extra,
});
const PERFIL = (avaliacoes = { quantidade: 5, nota_media: 4.7 as number | null }, extra: Record<string, unknown> = {}) => ({
  id: VENDEDOR, nome: 'Colecionador Sul', uf: 'RS', membro_desde: '2026-03-10', negociacoes_confirmadas: 4, avaliacoes, rotulo_reputacao: `${avaliacoes.quantidade} avaliações`, ...extra,
});

/* --------------------------------------------------------------- Sessão de teste */
type Resp = { status: number; body?: unknown } | 'abortar';
interface Plano {
  custom?: Record<string, Resp | ((req: URL) => Resp)>;
  atraso?: Record<string, number>;
  erros?: Record<string, string>;
}
interface Sessao {
  page: Page;
  chamadas: { chave: string; url: URL }[];
  respostas: string[];
  plano: Plano;
}

async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', plano: Plano = {}): Promise<Sessao> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const sessao: Sessao = { page, chamadas: [], respostas: [], plano };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.route('**/midia/**', (route) => {
    const reverso = route.request().url().endsWith('12/m');
    return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svgPeca(reverso ? 'Reverso' : 'Anverso', reverso ? '#b9a98a' : '#a9b4c9') });
  });
  await ctx.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    // O id do contrato (":codigo", ":id") é o nome da rota, não o valor: normaliza para casar com o plano.
    const caminhoApi = u.pathname.replace(/^\/api/, '');
    const chave = `${req.method()} ${/^\/anuncios\/NUM-/.test(caminhoApi) ? '/anuncios/:codigo' : /^\/perfis\//.test(caminhoApi) ? '/perfis/:id' : caminhoApi}`;
    sessao.chamadas.push({ chave, url: u });
    const espera = sessao.plano.atraso?.[chave];
    if (espera) await new Promise((r) => setTimeout(r, espera));
    let c = sessao.plano.custom?.[chave];
    if (typeof c === 'function') c = c(u);
    if (c === 'abortar') return route.abort('failed');
    if (c) {
      const corpo = c.body === undefined ? '' : JSON.stringify(c.body);
      sessao.respostas.push(corpo);
      return route.fulfill({ status: c.status, contentType: 'application/json', body: corpo });
    }
    const cab = { ...req.headers() };
    const codigo = sessao.plano.erros?.[chave];
    if (codigo) cab['x-simular-erro'] = codigo;
    try {
      const resp = await route.fetch({ url: `${urlSim}${u.pathname}${u.search}`, headers: cab });
      sessao.respostas.push(await resp.text());
      return await route.fulfill({ response: resp });
    } catch {
      return;
    }
  });
  return sessao;
}

async function ir(s: Sessao, caminho: string, esperar = true) {
  await s.page.goto(urlWeb + caminho);
  if (esperar) await s.page.waitForLoadState('networkidle');
  await s.page.evaluate(() => document.fonts.ready);
}

async function limpo(page: Page) {
  const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  const lateral = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const armazenado = await page.evaluate(() => ({ l: localStorage.length, s: sessionStorage.length }));
  expect(csp, 'violações de CSP').toEqual([]);
  expect(lateral, 'rolagem horizontal').toBeLessThanOrEqual(0);
  expect(armazenado, 'nada em localStorage/sessionStorage').toEqual({ l: 0, s: 0 });
}

const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');
async function axe(page: Page): Promise<{ id: string; impacto: string | null; alvos: string[] }[]> {
  await page.evaluate(axeFonte);
  return page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: unknown[] }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    });
    return r.violations.map((v) => ({ id: v.id, impacto: v.impact, alvos: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  });
}
const graves = (v: { impacto: string | null }[]) => v.filter((x) => x.impacto === 'serious' || x.impacto === 'critical');

/** A05 e A10: nenhum telefone, wa.me, curtida, visualização, parcelamento, raridade ou selo de garantia no que a pessoa vê. */
async function semProibidos(s: Sessao) {
  const html = await s.page.content();
  const texto = await s.page.evaluate(() => document.body.innerText);
  const tudo = [html, ...s.respostas].join('\n');
  expect(tudo, 'telefone ou wa.me no HTML e nas respostas').not.toMatch(/wa\.me|whatsapp\.com\/send|href="tel:|(?<![\d#-])(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]\d{4}(?!\d)/i);
  expect(texto, 'texto proibido (A10)').not.toMatch(/curtid|visualiza[çc]|parcel|raridade|selo de garantia|verificado|aut[êe]ntic[oa]|ouro|em até \d+x/i);
}

const LARGURAS = [[360, 740], [390, 844], [768, 1024], [1280, 800]] as const;
const CARTAS_12: Record<string, (u: URL) => Resp> = { 'GET /anuncios': (u) => (u.searchParams.get('cursor') ? pagina(12, 3, null) : pagina(0, 12, 'c2')) };

/* ====================================================================== Início */
test('Início: busca inteira, chips, filtros recolhidos e grade logo abaixo (390)', async () => {
  const s = await abrir(390, 844, 'light', { custom: CARTAS_12 });
  await ir(s, '/');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Explorar peças' })).toBeAttached();
  const campo = s.page.getByRole('searchbox', { name: 'Buscar peças' });
  await expect(campo).toBeVisible();
  const caixa = (await campo.boundingBox())!;
  expect(caixa.height).toBeGreaterThanOrEqual(48);
  expect(caixa.x + caixa.width).toBeLessThanOrEqual(390);
  await expect(s.page.getByText('História em suas mãos')).toBeVisible();
  await expect(s.page.getByRole('link', { name: 'Anunciar grátis' })).toBeVisible();
  for (const nome of ['Tudo', 'Moedas', 'Cédulas', 'Selos']) await expect(s.page.getByRole('button', { name: nome })).toBeVisible();
  const filtros = s.page.getByRole('button', { name: /^Filtros/ });
  await expect(filtros).toHaveAttribute('aria-expanded', 'false');
  await expect(s.page.locator('#painel-filtros')).toHaveCount(0);
  // Anúncios antes dos filtros: a primeira cartela começa logo abaixo do banner, dentro da primeira tela.
  const primeira = (await s.page.locator('.cartela').first().boundingBox())!;
  expect(primeira.y).toBeLessThan(844);
  expect(await s.page.locator('.cartela').count()).toBe(12);
  const alts = await s.page.locator('.cartela img').evaluateAll((l) => l.map((i) => (i as HTMLImageElement).alt));
  expect(alts.every((a) => a.length > 3)).toBe(true);
  await s.page.screenshot({ path: `${CAPTURAS}/inicio-claro-390.png`, fullPage: false });
  await s.page.screenshot({ path: `${CAPTURAS}/inicio-claro-390-inteira.png`, fullPage: true });
  await semProibidos(s);
  await limpo(s.page);
  await s.page.context().close();
});

test('Início: 2 colunas em toda largura (no computador a foto fica à esquerda); legendas não vazam', async () => {
  for (const [largura, colunas] of [[360, 2], [390, 2], [768, 2], [1280, 2]] as const) {
    const s = await abrir(largura, 900, 'light', { custom: CARTAS_12 });
    await ir(s, '/');
    const n = await s.page.locator('.grade-cartelas').evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
    expect(n, `colunas em ${largura}px`).toBe(colunas);
    const vazam = await s.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.cartela__titulo, .cartela__corpo')].filter((e) => e.scrollWidth > e.clientWidth + 1).length);
    expect(vazam).toBe(0);
    await limpo(s.page);
    if (largura === 1280) await s.page.screenshot({ path: `${CAPTURAS}/inicio-claro-1280.png` });
    if (largura === 768) await s.page.screenshot({ path: `${CAPTURAS}/inicio-claro-768.png` });
    await s.page.context().close();
  }
});

test('Sem rolagem lateral em 360, 390, 768 e 1280 (início, detalhe e perfil)', async () => {
  for (const [largura, altura] of LARGURAS) {
    const s = await abrir(largura, altura, 'light', { custom: { ...CARTAS_12, 'GET /anuncios/:codigo': { status: 200, body: DETALHE({ titulo: TITULOS[5] }) }, 'GET /perfis/:id': { status: 200, body: PERFIL() } } });
    for (const c of ['/', '/anuncio/NUM-1234', `/perfil/${VENDEDOR}`]) {
      await ir(s, c);
      await limpo(s.page);
    }
    await s.page.context().close();
  }
});

/* ============================================================ Busca e filtros */
test('Busca e filtros: a interface monta a consulta certa e a URL guarda tudo', async () => {
  const s = await abrir(390, 844, 'light', { custom: CARTAS_12 });
  await ir(s, '/');
  const ultima = () => s.chamadas.filter((c) => c.chave === 'GET /anuncios').at(-1)!.url.searchParams;

  // Busca por texto: acento e caixa são do servidor; a tela só envia o que foi digitado.
  await s.page.getByRole('searchbox', { name: 'Buscar peças' }).fill('Réis PRATA');
  await s.page.getByRole('button', { name: 'Buscar' }).click();
  await expect(s.page).toHaveURL(/\?q=R%C3%A9is\+PRATA$/);
  await expect(s.page.locator('.cartela').first()).toBeVisible();
  await expect.poll(() => ultima().get('q')).toBe('Réis PRATA');
  expect(ultima().get('limite')).toBe('12');
  await expect(s.page.locator('.inicio__resumo')).toContainText('para “Réis PRATA”');

  // Chip de tipo.
  await s.page.getByRole('button', { name: 'Moedas' }).click();
  await expect(s.page.getByRole('button', { name: 'Moedas' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => ultima().get('tipo')).toBe('moeda');
  expect(ultima().get('q')).toBe('Réis PRATA');

  // Painel recolhível no fluxo.
  const filtros = s.page.getByRole('button', { name: /^Filtros/ });
  await filtros.click();
  await expect(filtros).toHaveAttribute('aria-expanded', 'true');
  const painel = s.page.locator('#painel-filtros');
  await expect(painel).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/filtros-abertos-claro-390.png`, fullPage: true });

  // Erros no campo, com foco no primeiro.
  await painel.getByRole('group', { name: 'Preço (R$)' }).getByLabel('Mínimo').fill('abc');
  await painel.getByLabel('País').fill('B');
  await painel.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect(painel.getByText('Digite em reais, como 150 ou 150,50.')).toBeVisible();
  await expect(painel.getByText('Use ao menos 2 letras, ou deixe em branco.')).toBeVisible();
  expect(await s.page.evaluate(() => document.activeElement?.getAttribute('name'))).toBe('preco_min'); // primeiro campo com erro, na ordem da tela
  await s.page.screenshot({ path: `${CAPTURAS}/filtros-erro-claro-390.png`, fullPage: true });
  await painel.getByRole('group', { name: 'Preço (R$)' }).getByLabel('Mínimo').fill('300');
  await painel.getByRole('group', { name: 'Preço (R$)' }).getByLabel('Máximo').fill('100');
  await painel.getByLabel('País').fill('Brasil');
  await painel.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect(painel.getByText('O menor preço passou do maior.')).toBeVisible();

  // Preenche certo: preço vai em centavos, painel fecha, o botão conta os filtros.
  await painel.getByRole('group', { name: 'Preço (R$)' }).getByLabel('Mínimo').fill('10,50');
  await painel.getByRole('group', { name: 'Preço (R$)' }).getByLabel('Máximo').fill('1.500');
  await painel.getByRole('radio', { name: 'MBC, muito bem conservada' }).check();
  await painel.getByLabel('Estado do vendedor').selectOption('RS');
  await painel.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect(s.page.locator('#painel-filtros')).toHaveCount(0);
  await expect(s.page.getByRole('button', { name: 'Filtros (5)' })).toBeVisible();
  await expect.poll(() => ultima().get('preco_min')).toBe('1050');
  const q = ultima();
  expect([q.get('preco_max'), q.get('pais'), q.get('conservacao'), q.get('uf'), q.get('tipo')]).toEqual(['150000', 'Brasil', 'MBC', 'RS', 'moeda']);
  expect(s.page.url()).toContain('preco_min=10%2C50');

  // Voltar do navegador devolve a busca anterior (a URL é a fonte da verdade).
  await s.page.goBack();
  await expect(s.page.getByRole('button', { name: /^Filtros$/ })).toBeVisible();
  await s.page.goForward();
  await expect(s.page.getByRole('button', { name: 'Filtros (5)' })).toBeVisible();

  // Limpar busca volta ao início sem filtros.
  await s.page.getByRole('button', { name: 'Limpar busca' }).click();
  await expect(s.page).toHaveURL(urlWeb + '/');
  await expect(s.page.getByRole('button', { name: /^Filtros$/ })).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();
});

test('Busca: a URL já com filtros abre a lista filtrada e o painel mostra os valores', async () => {
  const s = await abrir(390, 844, 'light', { custom: CARTAS_12 });
  await ir(s, '/?tipo=selo&uf=SP&material=prata');
  await expect(s.page.getByRole('button', { name: 'Selos' })).toHaveAttribute('aria-pressed', 'true');
  await expect(s.page.getByRole('button', { name: 'Filtros (2)' })).toBeVisible();
  await s.page.getByRole('button', { name: 'Filtros (2)' }).click();
  await expect(s.page.getByRole('radio', { name: 'Prata' })).toBeChecked();
  await expect(s.page.getByLabel('Estado do vendedor')).toHaveValue('SP');
  await s.page.context().close();
});

/* ===================================================================== Estados */
test('Carregar mais: segunda página por cursor; erro mantém a lista; fim da lista', async () => {
  let falhar = false;
  const s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios': (u) => (u.searchParams.get('cursor') ? (falhar ? 'abortar' : pagina(12, 3, null)) : pagina(0, 12, 'c2')) } });
  await ir(s, '/');
  expect(await s.page.locator('.cartela').count()).toBe(12);
  falhar = true;
  await s.page.getByRole('button', { name: 'Carregar mais' }).click();
  await expect(s.page.getByRole('alert')).toContainText('Não deu para carregar. Sua busca continua aqui.');
  expect(await s.page.locator('.cartela').count(), 'a lista continua na tela').toBe(12);
  await s.page.screenshot({ path: `${CAPTURAS}/estado-erro-mais-claro-390.png`, fullPage: true });
  falhar = false;
  await s.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(s.page.locator('.cartela')).toHaveCount(15);
  const cursor = s.chamadas.filter((c) => c.chave === 'GET /anuncios').at(-1)!.url.searchParams.get('cursor');
  expect(cursor).toBe('c2');
  await expect(s.page.getByText('Você viu todas as peças desta busca.')).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Carregar mais' })).toHaveCount(0);
  await limpo(s.page);
  await s.page.context().close();
});

test('Estados da lista: carregando, vazio, erro de rede, limite e fora do ar', async () => {
  // Carregando: esqueleto com texto.
  let s = await abrir(390, 844, 'light', { custom: CARTAS_12, atraso: { 'GET /anuncios': 1500 } });
  await ir(s, '/', false);
  await expect(s.page.getByText('Buscando peças…')).toBeVisible();
  await expect(s.page.locator('.esqueleto').first()).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/estado-carregando-claro-390.png` });
  await expect(s.page.locator('.cartela').first()).toBeVisible();
  await s.page.context().close();

  // Vazio com busca: texto e botão para limpar.
  s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios': { status: 200, body: { itens: [], proximo_cursor: null } } } });
  await ir(s, '/?q=nada+aqui&tipo=selo');
  await expect(s.page.getByRole('heading', { name: 'Nenhuma peça com esses filtros.' })).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/estado-vazio-claro-390.png`, fullPage: true });
  await s.page.getByRole('button', { name: 'Limpar filtros' }).click();
  await expect(s.page).toHaveURL(urlWeb + '/');
  await expect(s.page.getByRole('heading', { name: 'O Balcão está sendo montado' })).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();

  // Erro de rede na primeira carga: a busca (campo e chips) continua; tentar de novo recupera.
  let cair = true;
  s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios': () => (cair ? 'abortar' : pagina(0, 4, null)) } });
  await ir(s, '/?q=prata');
  await expect(s.page.getByRole('alert')).toContainText('Não deu para carregar. Sua busca continua aqui.');
  await expect(s.page.getByRole('searchbox', { name: 'Buscar peças' })).toHaveValue('prata');
  await s.page.screenshot({ path: `${CAPTURAS}/estado-erro-rede-claro-390.png`, fullPage: true });
  cair = false;
  await s.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(s.page.locator('.cartela')).toHaveCount(4);
  await s.page.context().close();

  // Limite de buscas (429): diz quando volta.
  s = await abrir(390, 844, 'light', { erros: { 'GET /anuncios': 'LIMITE_ATINGIDO' } });
  await ir(s, '/');
  await expect(s.page.getByText(/Você fez muitas buscas seguidas\./)).toBeVisible();
  await expect(s.page.getByText(/Volta em (0:5\d|1:00)\./)).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/estado-limite-claro-390.png`, fullPage: true });
  await s.page.context().close();

  // Fora do ar (503).
  s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios': { status: 503, body: erroApi('INDISPONIVEL', 'Serviço indisponível.') } } });
  await ir(s, '/');
  await expect(s.page.getByRole('alert')).toContainText('fora do ar');
  await s.page.context().close();
});

/* ===================================================================== Detalhe */
test('Detalhe: foto primeiro, abas anverso/reverso por teclado, lupa por teclado e por toque', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'GET /sessao': VISITANTE, 'GET /anuncios/:codigo': { status: 200, body: DETALHE() } } });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Moeda de 1000 réis de 1925, prata' })).toBeVisible();
  // A foto vem antes do título.
  const foto = (await s.page.locator('.galeria__moldura').boundingBox())!;
  const titulo = (await s.page.locator('h1').boundingBox())!;
  expect(foto.y).toBeLessThan(titulo.y);
  expect(foto.width).toBeGreaterThanOrEqual(340);
  await expect(s.page.getByRole('img', { name: 'Anverso da moeda de 1000 réis, 1925' })).toBeVisible();

  // Miniaturas: as setas do teclado trocam a foto sem arrastar; sem rótulo Anverso/Reverso embaixo da foto.
  const primeira = s.page.getByRole('tab', { name: 'Foto 1 de 2' });
  await expect(primeira).toHaveAttribute('aria-selected', 'true');
  await expect(s.page.locator('.galeria').getByText('Anverso', { exact: true })).toHaveCount(0);
  await primeira.focus();
  await s.page.keyboard.press('ArrowRight');
  await expect(s.page.getByRole('tab', { name: 'Foto 2 de 2' })).toHaveAttribute('aria-selected', 'true');
  await expect(s.page.getByRole('img', { name: 'Reverso da moeda de 1000 réis, 1925' })).toBeVisible();
  await expect(s.page.getByText('2 de 2', { exact: true })).toBeVisible();
  // Setas sobre a foto: dão a volta.
  await s.page.getByRole('button', { name: /^Próxima foto/ }).click();
  await expect(s.page.getByRole('img', { name: 'Anverso da moeda de 1000 réis, 1925' })).toBeVisible();
  await s.page.getByRole('button', { name: /^Foto anterior/ }).click();
  await expect(s.page.getByRole('img', { name: 'Reverso da moeda de 1000 réis, 1925' })).toBeVisible();
  // Deslizar o dedo para a esquerda passa para a próxima.
  const q = (await s.page.locator('.quadro').boundingBox())!;
  await s.page.mouse.move(q.x + q.width * 0.7, q.y + q.height * 0.3);
  await s.page.mouse.down();
  await s.page.mouse.move(q.x + q.width * 0.4, q.y + q.height * 0.32, { steps: 6 });
  await s.page.mouse.up();
  await expect(s.page.getByRole('tab', { name: 'Foto 1 de 2' })).toHaveAttribute('aria-selected', 'true');
  await expect(s.page.getByRole('link', { name: 'Mesa de inspeção' })).toHaveAttribute('href', '/inspecao/NUM-1234');

  // Lupa por teclado.
  const botao = s.page.getByRole('button', { name: 'Ampliar a foto' });
  await botao.focus();
  await s.page.keyboard.press('Enter');
  const grupo = s.page.getByRole('group', { name: /Foto ampliada/ });
  await expect(grupo).toBeFocused();
  await expect(s.page.getByRole('button', { name: 'Reduzir a foto' })).toHaveAttribute('aria-pressed', 'true');
  const escala = () => s.page.locator('.quadro img').evaluate((i) => new DOMMatrixReadOnly(getComputedStyle(i).transform).a);
  await expect.poll(escala).toBeGreaterThan(2.4);
  const origem = () => grupo.evaluate((g) => g.style.getPropertyValue('--ox'));
  const antes = await origem();
  await s.page.keyboard.press('ArrowRight');
  await s.page.keyboard.press('ArrowRight');
  expect(parseFloat(await origem())).toBeGreaterThan(parseFloat(antes));
  await s.page.screenshot({ path: `${CAPTURAS}/detalhe-lupa-claro-390.png` });
  await s.page.keyboard.press('Escape');
  await expect.poll(escala).toBeLessThan(1.05);
  await expect(s.page.getByRole('button', { name: 'Ampliar a foto' })).toBeVisible();

  // Lupa por toque/clique na própria foto, e de novo para voltar.
  await s.page.locator('.quadro').click({ position: { x: 80, y: 80 } });
  await expect.poll(escala).toBeGreaterThan(2.4);
  await s.page.locator('.quadro').click();
  await expect.poll(escala).toBeLessThan(1.05);
  // Trocar de foto desliga a lupa.
  await s.page.getByRole('button', { name: 'Ampliar a foto' }).click();
  await s.page.getByRole('tab', { name: 'Foto 2 de 2' }).click();
  await expect(s.page.getByRole('button', { name: 'Ampliar a foto' })).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();
});

test('Detalhe: dados reais, aviso fixo, Ver contato leva a Entrar, nada de telefone', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'GET /sessao': VISITANTE, 'GET /anuncios/:codigo': { status: 200, body: DETALHE({ replica: true, quantidade: 3, preco_por_peca: { centavos: 5000, formatado: 'R$ 50,00', rotulo: 'por peça' }, preco_centavos: 15000, preco_formatado: 'R$ 150,00' }) }, 'GET /perfis/:id': { status: 200, body: PERFIL() } } });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.getByText('R$ 150,00').first()).toBeVisible();
  await expect(s.page.getByText('R$ 50,00 por peça')).toBeVisible();
  await expect(s.page.locator('.etiqueta--replica')).toHaveText('Réplica');
  await expect(s.page.getByText('Informado pelo vendedor.')).toBeVisible();
  const linhas = await s.page.locator('.medidas tr').evaluateAll((l) => l.map((r) => r.textContent));
  expect(linhas).toContain('PaísBrasil');
  expect(linhas).toContain('Peso9 g');
  expect(linhas).toContain('Diâmetro28 mm');
  expect(linhas).toContain('Ano1925');
  expect(linhas).toContain('ConservaçãoMBC, muito bem conservada');
  expect(linhas).toContain('Quantidade3 peças');
  await expect(s.page.getByText('O Balcão não recebe pagamento nem garante a negociação.').first()).toBeVisible();
  // Vendedor: só dados reais; a nota aparece com 3 ou mais avaliações.
  await expect(s.page.getByText('Membro desde')).toBeVisible();
  await expect(s.page.getByText('10/03/2026')).toBeVisible();
  await expect(s.page.getByText('Nota 4,7 de 5')).toBeVisible();
  await expect(s.page.getByText('em 5 avaliações')).toBeVisible();
  await expect(s.page.getByRole('link', { name: 'Colecionador Sul' })).toHaveAttribute('href', `/perfil/${VENDEDOR}`);
  await expect(s.page.getByText('Entre para ver o contato.')).toBeVisible();
  await expect(s.page.getByRole('link', { name: 'Denunciar' })).toBeVisible();
  await semProibidos(s);
  await s.page.screenshot({ path: `${CAPTURAS}/detalhe-claro-390.png`, fullPage: true });
  await s.page.getByRole('link', { name: 'Ver contato' }).click();
  await expect(s.page).toHaveURL(/\/entrar\?voltar=%2Fanuncio%2FNUM-1234$/);
  await s.page.context().close();

  // Menos de 3 avaliações: sem nota, só a contagem do servidor. Sem negociações: texto próprio.
  const t = await abrir(390, 844, 'light', { custom: { 'GET /sessao': VISITANTE, 'GET /anuncios/:codigo': { status: 200, body: DETALHE() }, 'GET /perfis/:id': { status: 200, body: PERFIL({ quantidade: 2, nota_media: null }, { negociacoes_confirmadas: 0 }) } } });
  await ir(t, '/anuncio/NUM-1234');
  await expect(t.page.getByText('2 avaliações')).toBeVisible();
  await expect(t.page.getByText(/Nota \d/)).toHaveCount(0);
  await expect(t.page.getByText('Sem negociações confirmadas')).toBeVisible();
  await t.page.context().close();
});

test('Detalhe: ficha do Numista (0480) completa o que o vendedor deixou em branco, marcada e sem link', async () => {
  const corpo = DETALHE({ campos_dominio: { pais: 'Brasil', denominacao: '1 real', ano: 1998, material: 'Bimetálica', peso_g: 7.84, diametro_mm: 27 }, ficha_numista: ['diametro_mm', 'material', 'peso_g'] });
  for (const [largura, altura, esquema] of [[390, 844, 'light'], [1280, 900, 'dark']] as const) {
    const s = await abrir(largura, altura, esquema, { custom: { 'GET /sessao': VISITANTE, 'GET /anuncios/:codigo': { status: 200, body: corpo }, 'GET /perfis/:id': { status: 200, body: PERFIL() } } });
    await ir(s, '/anuncio/NUM-1234');
    await expect(s.page.getByText('os dados marcados com "Numista" vêm do catálogo Numista')).toBeVisible();
    const linhas = await s.page.locator('.medidas tr').evaluateAll((l) => l.map((r) => r.textContent));
    expect(linhas).toContain('MaterialBimetálicaNumista');
    expect(linhas).toContain('Peso7,84 gNumista');
    expect(linhas).toContain('Diâmetro27 mmNumista');
    expect(linhas).toContain('PaísBrasil');
    await expect(s.page.locator('a[href*="numista"]')).toHaveCount(0);
    await semProibidos(s);
    await s.page.locator('.medidas').scrollIntoViewIfNeeded();
    await s.page.screenshot({ path: `${CAPTURAS}/detalhe-numista-${esquema}-${largura}.png` });
    await s.page.context().close();
  }
});

test('Detalhe: conta logada vê "Ver contato" e "Tenho interesse"; Vendida mostra a faixa e esconde as ações', async () => {
  let s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios/:codigo': { status: 200, body: DETALHE() } } });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.getByRole('button', { name: 'Ver contato' })).toBeEnabled();
  await expect(s.page.getByRole('button', { name: 'Tenho interesse' })).toBeVisible();
  await s.page.context().close();

  s = await abrir(390, 844, 'light', { custom: { 'GET /sessao': VISITANTE, 'GET /anuncios/:codigo': { status: 200, body: DETALHE({ estado: 'vendido', faixa: 'vendida' }) } } });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.locator('.faixa--vendida')).toContainText('Vendida. Esta peça não está mais à venda.');
  await expect(s.page.getByRole('link', { name: 'Ver contato' })).toHaveCount(0);
  await s.page.screenshot({ path: `${CAPTURAS}/estado-vendida-claro-390.png`, fullPage: false });
  await s.page.context().close();
});

test('Detalhe e perfil: 404, erro de rede com nova tentativa e endereço fora do formato', async () => {
  let s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios/:codigo': { status: 404, body: erroApi('NAO_ENCONTRADO', 'Não encontramos o que você procura.') } } });
  await ir(s, '/anuncio/NUM-9999');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Este anúncio não está disponível' })).toBeVisible();
  await expect(s.page.getByText('Esta página não existe ou não está disponível.')).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/estado-404-claro-390.png` });
  await s.page.getByRole('link', { name: 'Ver outras peças' }).click();
  await expect(s.page).toHaveURL(urlWeb + '/');
  await s.page.context().close();

  // Código fora do formato: nem chama a API de anúncio.
  s = await abrir(390, 844, 'light');
  await ir(s, '/anuncio/abc');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Este anúncio não está disponível' })).toBeVisible();
  expect(s.chamadas.filter((c) => c.chave === 'GET /anuncios/:codigo')).toHaveLength(0);
  await s.page.context().close();

  let cair = true;
  s = await abrir(390, 844, 'light', { custom: { 'GET /anuncios/:codigo': () => (cair ? 'abortar' : { status: 200, body: DETALHE() }) } });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.getByRole('alert')).toContainText('Não deu para abrir o anúncio.');
  cair = false;
  await s.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(s.page.getByRole('heading', { level: 1, name: 'Moeda de 1000 réis de 1925, prata' })).toBeVisible();
  await s.page.context().close();

  s = await abrir(390, 844, 'light', { custom: { 'GET /perfis/:id': { status: 404, body: erroApi('NAO_ENCONTRADO', 'Não encontramos o que você procura.') } } });
  await ir(s, `/perfil/${VENDEDOR}`);
  await expect(s.page.getByRole('heading', { level: 1, name: 'Perfil não encontrado' })).toBeVisible();
  await s.page.context().close();
});

test('Cartela leva ao detalhe sem recarregar a página', async () => {
  const s = await abrir(390, 844, 'light', { custom: { ...CARTAS_12, 'GET /anuncios/:codigo': { status: 200, body: DETALHE() }, 'GET /sessao': VISITANTE } });
  await ir(s, '/');
  await s.page.evaluate(() => ((window as unknown as { __marca: number }).__marca = 1));
  await s.page.locator('.cartela__titulo').first().getByRole('link').click();
  await expect(s.page).toHaveURL(/\/anuncio\/NUM-1000$/);
  await expect(s.page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await s.page.evaluate(() => (window as unknown as { __marca?: number }).__marca)).toBe(1);
  await s.page.context().close();
});

/* ======================================================================= Perfil */
test('Perfil público: só dados reais', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'GET /perfis/:id': { status: 200, body: PERFIL({ quantidade: 5, nota_media: 4.7 }) } } });
  await ir(s, `/perfil/${VENDEDOR}`);
  await expect(s.page.getByRole('heading', { level: 1, name: 'Colecionador Sul' })).toBeVisible();
  await expect(s.page.getByText('Vendedor em RS')).toBeVisible();
  await expect(s.page.getByText('10/03/2026')).toBeVisible();
  await expect(s.page.getByText('Nota 4,7 de 5')).toBeVisible();
  await expect(s.page.getByText('em 5 avaliações')).toBeVisible();
  await semProibidos(s);
  await s.page.screenshot({ path: `${CAPTURAS}/perfil-claro-390.png` });
  await limpo(s.page);
  await s.page.context().close();
});

/* ============================================ Simulador de contrato, ponta a ponta */
test('Contra o simulador, sem mock de dados: lista, detalhe e perfil do contrato congelado', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/');
  await expect(s.page.locator('.cartela')).toHaveCount(1);
  await expect(s.page.locator('.cartela__titulo')).toContainText('1000');
  await s.page.locator('.cartela__titulo').first().getByRole('link').click();
  await expect(s.page.getByRole('heading', { level: 1 })).toContainText('1000');
  await expect(s.page.getByText('Informado pelo vendedor.')).toBeVisible();
  await expect(s.page.getByRole('tab', { name: 'Foto 2 de 2' })).toBeVisible();
  await s.page.getByRole('link', { name: 'Colecionador Sul' }).click();
  await expect(s.page.getByRole('heading', { level: 1, name: 'Colecionador Sul' })).toBeVisible();
  expect(s.chamadas.map((c) => c.chave)).toEqual(expect.arrayContaining(['GET /anuncios', 'GET /anuncios/:codigo', 'GET /perfis/:id']));
  await semProibidos(s);
  await s.page.context().close();
});

/* ========================================================================== axe */
for (const esquema of ['light', 'dark'] as const) {
  test(`axe sem violação séria ou crítica (${esquema}): início, filtros abertos, detalhe, lupa, perfil e estados`, async () => {
    for (const [largura, altura] of [[390, 844], [1280, 800]] as const) {
      const s = await abrir(largura, altura, esquema, { custom: { ...CARTAS_12, 'GET /sessao': VISITANTE, 'GET /anuncios/:codigo': { status: 200, body: DETALHE({ replica: true, faixa: 'vendida', estado: 'vendido' }) }, 'GET /perfis/:id': { status: 200, body: PERFIL() } } });
      const conferir = async (nome: string) => {
        const v = await axe(s.page);
        expect(graves(v), `axe ${esquema} ${largura}px ${nome}: ${JSON.stringify(v)}`).toEqual([]);
      };
      const tema = esquema === 'dark' ? 'escuro' : 'claro';
      await ir(s, '/');
      await conferir('início');
      await s.page.screenshot({ path: `${CAPTURAS}/inicio-${tema}-${largura}.png`, fullPage: largura === 390 });
      // No computador (>= 1100 px) os filtros já ficam abertos na coluna da esquerda.
      if (largura < 1100) await s.page.getByRole('button', { name: /^Filtros/ }).click();
      await conferir('filtros abertos');
      await s.page.screenshot({ path: `${CAPTURAS}/filtros-${tema}-${largura}.png`, fullPage: largura === 390 });
      await ir(s, '/anuncio/NUM-1234');
      await conferir('detalhe');
      await s.page.screenshot({ path: `${CAPTURAS}/detalhe-${tema}-${largura}.png`, fullPage: largura === 390 });
      await s.page.getByRole('button', { name: 'Ampliar a foto' }).click();
      await conferir('lupa');
      await ir(s, `/perfil/${VENDEDOR}`);
      await conferir('perfil');
      await s.page.context().close();
    }
    // Estados: vazio e erro.
    const v = await abrir(390, 844, esquema, { custom: { 'GET /anuncios': { status: 200, body: { itens: [], proximo_cursor: null } } } });
    await ir(v, '/?q=zzz');
    expect(graves(await axe(v.page)), 'axe vazio').toEqual([]);
    await v.page.context().close();
    const e = await abrir(390, 844, esquema, { custom: { 'GET /anuncios': 'abortar' } });
    await ir(e, '/');
    expect(graves(await axe(e.page)), 'axe erro').toEqual([]);
    await e.page.context().close();
  });
}
