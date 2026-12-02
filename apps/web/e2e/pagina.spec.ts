import { test, expect, type Browser } from '@playwright/test';
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

// Mesma política do BFF (apps/bff/src/app.ts).
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_DIR ?? 'D:/Temp/balcao-l1h/capturas';

let servidor: PreviewServer;
let url: string;
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  servidor = await preview({
    root: resolve(__dirname, '..'),
    configFile: resolve(__dirname, '../vite.config.mts'),
    preview: { host: '127.0.0.1', port: 4173, strictPort: false, headers: { 'Content-Security-Policy': CSP } },
  });
  url = servidor.resolvedUrls?.local[0] ?? '';
  expect(url).toContain('127.0.0.1');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});

test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
});

for (const [nome, largura, altura] of [['390', 390, 844], ['1280', 1280, 800]] as const) {
  test(`pagina em ${nome}px`, async () => {
    const ctx = await navegador.newContext({ viewport: { width: largura, height: altura } });
    const page = await ctx.newPage();
    const problemas: string[] = [];
    const externas: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problemas.push(`console ${m.type()}: ${m.text()}`); });
    page.on('pageerror', (e) => problemas.push(`pageerror: ${e.message}`));
    page.on('requestfailed', (r) => problemas.push(`rede falhou: ${r.url()}`));
    page.on('response', (r) => { if (r.status() >= 400) problemas.push(`http ${r.status()}: ${r.url()}`); });
    page.on('request', (r) => { if (!r.url().startsWith(url) && !r.url().startsWith('data:')) externas.push(r.url()); });
    await page.addInitScript(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    const resp = await page.goto(url);
    expect(resp?.headers()['content-security-policy']).toBe(CSP);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('main h1')).toHaveText('Balcão — em construção');
    await expect(page.locator('main')).toContainText(/Versão do contrato: \d+/);
    await page.waitForLoadState('networkidle');
    const viol = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
    const rolagem = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.screenshot({ path: `${CAPTURAS}/pagina-${nome}.png`, fullPage: true });
    await ctx.close();
    expect(viol, 'violações de CSP').toEqual([]);
    expect(problemas, 'erros de console/rede').toEqual([]);
    expect(externas, 'requisições a terceiros').toEqual([]);
    expect(rolagem, 'rolagem horizontal').toBeLessThanOrEqual(0);
  });
}
