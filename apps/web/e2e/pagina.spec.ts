import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build, preview, type PreviewServer } from 'vite';

// Mesma política do BFF (apps/bff/src/app.ts).
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_DIR ?? 'D:/Temp/balcao-l2f/capturas';
const RAIZ = resolve(__dirname, '..');
const CONFIG = resolve(RAIZ, 'vite.config.mts');
const DIST_VITRINE = 'D:/Temp/balcao-l2f/dist-vitrine';

/** axe-core 4.14.1 (MPL-2.0): dependência de desenvolvimento do web. */
function caminhoAxe(): string {
  const req = createRequire(__filename);
  for (const c of ['axe-core/axe.min.js']) {
    try {
      return c.startsWith('axe-core') ? req.resolve(c) : existsSync(c) ? c : '';
    } catch { /* tenta o próximo */ }
  }
  throw new Error('axe-core não encontrado. Instale como devDependency de apps/web (npm i -D axe-core).');
}

let vitrine: PreviewServer;
let producao: PreviewServer;
let urlVitrine: string;
let urlProducao: string;
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  rmSync(DIST_VITRINE, { recursive: true, force: true });
  // Pacote de teste COM a vitrine (modo vitrine), fora do repositório.
  await build({ root: RAIZ, configFile: CONFIG, mode: 'vitrine', logLevel: 'silent', build: { outDir: DIST_VITRINE, emptyOutDir: true } });
  const cabecalhos = { 'Content-Security-Policy': CSP };
  vitrine = await preview({ root: RAIZ, configFile: CONFIG, mode: 'vitrine', build: { outDir: DIST_VITRINE }, preview: { host: '127.0.0.1', port: 4174, strictPort: false, headers: cabecalhos } });
  // Pacote de produção (já compilado por `npm run build`), SEM vitrine.
  producao = await preview({ root: RAIZ, configFile: CONFIG, preview: { host: '127.0.0.1', port: 4175, strictPort: false, headers: cabecalhos } });
  urlVitrine = vitrine.resolvedUrls?.local[0] ?? '';
  urlProducao = producao.resolvedUrls?.local[0] ?? '';
  expect(urlVitrine).toContain('127.0.0.1');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});

test.afterAll(async () => {
  await navegador?.close();
  await vitrine?.close();
  await producao?.close();
});

interface Coleta {
  problemas: string[];
  externas: string[];
}

async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', url: string, caminho: string, extra: { reduzirMovimento?: boolean } = {}) {
  const ctx = await navegador.newContext({
    viewport: { width: largura, height: altura },
    colorScheme: esquema,
    reducedMotion: extra.reduzirMovimento ? 'reduce' : 'no-preference',
    deviceScaleFactor: 1,
  });
  // A casca pergunta a sessão (para o link da moderação); aqui não há servidor, então responde visitante.
  await ctx.route('**/api/sessao', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ visitante: true }) }));
  const page = await ctx.newPage();
  const coleta: Coleta = { problemas: [], externas: [] };
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') coleta.problemas.push(`console ${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => coleta.problemas.push(`pageerror: ${e.message}`));
  // Cancelamento pelo próprio navegador (troca de página no meio do carregamento) não é falha: arquivo ausente
  // aparece como http 404 abaixo. Qualquer outra falha de rede continua sendo problema.
  page.on('requestfailed', (r) => {
    if (/ERR_ABORTED/.test(r.failure()?.errorText ?? '')) return;
    coleta.problemas.push(`rede falhou: ${r.url()} (${r.failure()?.errorText ?? 'sem detalhe'})`);
  });
  page.on('response', (r) => { if (r.status() >= 400) coleta.problemas.push(`http ${r.status()}: ${r.url()}`); });
  page.on('request', (r) => { if (!r.url().startsWith(url) && !r.url().startsWith('data:')) coleta.externas.push(r.url()); });
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const resp = await page.goto(url + caminho.replace(/^\//, ''));
  expect(resp?.headers()['content-security-policy']).toBe(CSP);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  return { ctx, page, coleta };
}

async function conferirLimpo(page: Page, coleta: Coleta) {
  const viol = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  const rolagem = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(viol, 'violações de CSP').toEqual([]);
  expect(coleta.problemas, 'erros de console/rede').toEqual([]);
  expect(coleta.externas, 'requisições a terceiros').toEqual([]);
  expect(rolagem, 'rolagem horizontal').toBeLessThanOrEqual(0);
}

const LARGURAS = [['360', 360, 740], ['390', 390, 844], ['768', 768, 1024], ['1280', 1280, 800]] as const;
const TEMAS = ['light', 'dark'] as const;

for (const esquema of TEMAS) {
  for (const [nome, largura, altura] of LARGURAS) {
    test(`vitrine ${esquema} em ${nome}px: sem rolagem lateral, sem violações, captura`, async () => {
      const { ctx, page, coleta } = await abrir(largura, altura, esquema, urlVitrine, '/vitrine');
      await expect(page.locator('main h1')).toHaveText('Vitrine de componentes');
      await page.screenshot({ path: `${CAPTURAS}/vitrine-${esquema}-${nome}.png`, fullPage: true });
      // As legendas nunca vazam da cartela.
      const vazam = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('.cartela__titulo, .cartela__corpo')].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
      );
      expect(vazam, 'legendas que vazam').toBe(0);
      await conferirLimpo(page, coleta);
      await ctx.close();
    });
  }
}

for (const esquema of TEMAS) {
  test(`axe sem violação séria ou crítica na vitrine (${esquema}) em 390 e 1280`, async () => {
    const axe = readFileSync(caminhoAxe(), 'utf8');
    for (const [largura, altura] of [[390, 844], [1280, 800]]) {
      const { ctx, page } = await abrir(largura!, altura!, esquema, urlVitrine, '/vitrine');
      await page.evaluate(axe);
      const resultado = await page.evaluate(async () => {
        const r = await (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: unknown[] }[] }[] }> } }).axe.run(document, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
        });
        return r.violations.map((v) => ({ id: v.id, impacto: v.impact, alvos: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
      });
      const graves = resultado.filter((v) => v.impacto === 'serious' || v.impacto === 'critical');
      expect(graves, `axe ${esquema} ${largura}px: ${JSON.stringify(resultado)}`).toEqual([]);
      await ctx.close();
    }
  });
}

test('casca de rotas: início, 404, manutenção e tela pendente, com teclado e foco', async () => {
  for (const esquema of TEMAS) {
    for (const [nome, largura, altura] of [['390', 390, 844], ['1280', 1280, 800]] as const) {
      const { ctx, page, coleta } = await abrir(largura, altura, esquema, urlProducao, '/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
      await expect(page.locator('main')).toBeVisible();
      // Sem API por trás do pacote de produção, a página inicial mostra o erro de rede e mantém a busca.
      await expect(page.locator('main [role="alert"]')).toContainText('Não deu para carregar. Sua busca continua aqui.');
      // O 404 da API é esperado aqui (o pacote de produção está sem BFF): só ele sai da lista de problemas.
      coleta.problemas = coleta.problemas.filter((p) => !p.includes('/api/anuncios') && !p.includes('status of 404'));
      await page.screenshot({ path: `${CAPTURAS}/inicio-${esquema}-${nome}.png`, fullPage: true });
      await conferirLimpo(page, coleta);
      await ctx.close();
    }
  }
  const { ctx, page, coleta } = await abrir(390, 844, 'light', urlProducao, '/nao-existe');
  await expect(page.locator('main h1')).toHaveText('Página não encontrada');
  await expect(page.locator('main')).toContainText('Esta página não existe ou não está disponível.');
  await page.screenshot({ path: `${CAPTURAS}/pagina-404-390.png`, fullPage: true });
  await page.goto(urlProducao + 'manutencao');
  await expect(page.locator('main')).toContainText('Estamos em manutenção rápida. Voltamos já.');
  await page.goto(urlProducao + 'seguranca');
  await expect(page.locator('main h1')).toHaveText('Segurança');
  // Teclado: o primeiro Tab abre "Pular para o conteúdo" e o foco fica visível.
  await page.keyboard.press('Tab');
  const pular = page.getByRole('link', { name: 'Pular para o conteúdo' });
  await expect(pular).toBeFocused();
  const anel = await pular.evaluate((e) => getComputedStyle(e).outlineStyle);
  expect(anel).not.toBe('none');
  // Link interno navega sem recarregar e leva o foco ao conteúdo.
  await page.getByRole('link', { name: 'Ir para o início' }).click();
  await expect(page).toHaveURL(urlProducao);
  await expect(page.locator('#conteudo')).toBeFocused();
  await conferirLimpo(page, coleta);
  await ctx.close();
});

test('produção não contém a vitrine nem dados de demonstração', async () => {
  const dist = resolve(RAIZ, 'dist');
  const arquivos = readdirSync(resolve(dist, 'assets'));
  expect(arquivos.filter((a) => /\.svg$/.test(a)), 'imagens de demonstração').toEqual([]);
  for (const a of arquivos.filter((x) => x.endsWith('.js'))) {
    const js = readFileSync(resolve(dist, 'assets', a), 'utf8');
    expect(js).not.toContain('Vitrine de componentes');
    expect(js).not.toContain('Demonstração');
  }
  const { ctx, page } = await abrir(390, 844, 'light', urlProducao, '/vitrine');
  await expect(page.locator('main h1')).toHaveText('Página não encontrada');
  await ctx.close();
});

test('fontes próprias e movimento reduzido', async () => {
  const { ctx, page, coleta } = await abrir(390, 844, 'light', urlVitrine, '/vitrine', { reduzirMovimento: true });
  const fontes = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight}`));
  expect(fontes.join('|')).toContain('Bricolage Grotesque');
  expect(fontes.join('|')).toContain('Atkinson Hyperlegible Next');
  const duracao = await page.evaluate(() => getComputedStyle(document.querySelector('.esqueleto')!).animationDuration);
  expect(parseFloat(duracao)).toBeLessThan(0.01);
  await conferirLimpo(page, coleta);
  await ctx.close();
});
