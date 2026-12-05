import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';
import { TEXTOS } from '../../bff/src/textos-legais';

/** Páginas de leitura (Termos, Política, Regras, Como funciona) sobre o pacote de produção, com /api simulada na própria página. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_LEITURA_DIR ?? 'D:/Temp/balcao-leitura/capturas';
const RAIZ = resolve(__dirname, '..');
const VERSAO = '2026-12-05';

let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4181, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
});

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(body) });
const erro = (codigo: string) => ({ erro: { codigo, mensagem: 'x' }, requisicao_id: 'a0000000-0000-4000-8000-0000000000bb' });

async function abrir(largura: number, esquema: 'light' | 'dark', falharTextos = false): Promise<{ page: Page; erros: string[] }> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: 900 }, colorScheme: esquema, locale: 'pt-BR' });
  const page = await ctx.newPage();
  const erros: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 401/.test(m.text())) erros.push(m.text()); }); // 401 = visitante sem sessão (esperado)
  page.on('pageerror', (e) => erros.push(e.message));
  await page.route('**/api/**', (rota) => {
    const u = new URL(rota.request().url());
    const m = /^\/api\/textos\/(termos|privacidade)$/.exec(u.pathname);
    if (m?.[1]) {
      if (falharTextos) return rota.fulfill(json(503, erro('INDISPONIVEL')));
      const t = TEXTOS[m[1]]?.[VERSAO];
      return rota.fulfill(json(200, { tipo: m[1], versao: VERSAO, vigente_desde: VERSAO, titulo: t?.titulo, conteudo: t?.conteudo }));
    }
    return rota.fulfill(json(401, erro('NAO_AUTENTICADO')));
  });
  return { page, erros };
}

const PAGINAS = [
  { caminho: '/termos', h1: 'Termos de uso', secao: '4. Proibido no Balcão', indice: true },
  { caminho: '/politica-de-privacidade', h1: 'Política de privacidade', secao: '7. Por quanto tempo', indice: true },
  { caminho: '/regras', h1: 'Regras de anúncio', secao: 'O que é proibido', indice: false },
  { caminho: '/como-funciona', h1: 'Como funciona', secao: 'O que o Balcão não faz', indice: false },
] as const;

for (const p of PAGINAS) {
  test(`${p.caminho}: texto completo, sem "tela não pronta", sem rolagem lateral em 360, claro e escuro`, async () => {
    for (const [largura, esquema] of [[360, 'light'], [390, 'dark'], [1280, 'light']] as const) {
      const { page, erros } = await abrir(largura, esquema);
      await page.goto(`${urlWeb}${p.caminho}`);
      await expect(page.getByRole('heading', { level: 1, name: p.h1 })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: p.secao })).toBeVisible();
      await expect(page.getByText('Esta tela ainda não está pronta')).toHaveCount(0);
      await expect(page.locator('.leitura')).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      if (p.indice) {
        const indice = page.getByRole('navigation', { name: 'Nesta página' });
        await expect(indice).toBeVisible();
        expect(await indice.getByRole('link').count()).toBeGreaterThanOrEqual(10);
      }
      if (p.caminho !== '/regras' && p.caminho !== '/como-funciona') await expect(page.getByText('Versão em vigor desde 05/12/2026.')).toBeVisible();
      await expect(page).toHaveTitle(new RegExp(`${p.h1} · Balcão`));
      const nome = `${p.caminho.slice(1)}-${largura}-${esquema === 'light' ? 'claro' : 'escuro'}`;
      await page.screenshot({ path: `${CAPTURAS}/${nome}.png`, fullPage: largura !== 1280 });
      expect(erros).toEqual([]);
      await page.context().close();
    }
  });
}

test('índice leva à seção; o rodapé abre as quatro páginas certas', async () => {
  const { page } = await abrir(390, 'light');
  await page.goto(`${urlWeb}/termos`);
  await page.getByRole('navigation', { name: 'Nesta página' }).getByRole('link', { name: 'Moderação, denúncias e bloqueios' }).click();
  await expect(page).toHaveURL(/\/termos#moderacao-denuncias-e-bloqueios$/);
  await expect(page.getByRole('heading', { level: 2, name: '6. Moderação, denúncias e bloqueios' })).toBeInViewport();
  const rodape = page.locator('footer');
  for (const [rotulo, caminho, h1] of [['Privacidade', '/politica-de-privacidade', 'Política de privacidade'], ['Regras de anúncio', '/regras', 'Regras de anúncio'], ['Como funciona', '/como-funciona', 'Como funciona'], ['Termos', '/termos', 'Termos de uso']] as const) {
    await rodape.getByRole('link', { name: rotulo, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${caminho}$`));
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible();
  }
  await page.context().close();
});

test('Política: e-mail de contato vira link e há atalho para a central de privacidade', async () => {
  const { page } = await abrir(390, 'light');
  await page.goto(`${urlWeb}/politica-de-privacidade`);
  await expect(page.getByRole('link', { name: 'central de privacidade da sua conta' })).toHaveAttribute('href', '/privacidade');
  await expect(page.getByText('cerca de 1 dia')).toBeVisible(); // C11 declarado
  await page.context().close();
});

test('texto fora do ar: diz o problema e oferece tentar de novo (sem tela em branco)', async () => {
  const { page } = await abrir(390, 'light', true);
  await page.goto(`${urlWeb}/termos`);
  await expect(page.getByRole('heading', { level: 1, name: 'Termos de uso' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible();
  await page.screenshot({ path: `${CAPTURAS}/termos-erro-390-claro.png` });
  await page.context().close();
});
