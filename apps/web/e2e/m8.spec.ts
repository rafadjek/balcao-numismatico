/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * 0490 na tela: página /planos (vendas dos planos futuros e lista de espera) e o quadro "Planos e avisos de uso" do /admin.
 * Base copiada do m6 (Edge, CSP do BFF, API simulada pelo contrato).
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const RAIZ = resolve(__dirname, '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');
let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;
test.beforeAll(async () => {
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4188, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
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
const LARGURAS = [360, 390, 1280, 1440];
const CAPTURAS = process.env.CAPTURAS_0490_DIR ?? 'D:/Temp/balcao-0490/capturas';
mkdirSync(CAPTURAS, { recursive: true });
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
  // sem fotos nesta tela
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



const ADMIN = ok({ visitante: false, conta: { id: U(1), nome: 'Rafael Admin', uf: 'SP', email: 'r@exemplo.com', email_confirmado: true, estado: 'ativa' }, suspensao: null, papeis: ['usuario', 'admin'], escopo: 'completo', csrf: 'csrf-de-teste-com-mais-de-20-caracteres', reautenticado_ate: null, ia_disponivel: false });
const CONTA = ok({ ...(ADMIN.body as Json), papeis: ['usuario'] });
const VISITANTE = ok({ visitante: true, ia_disponivel: false });
const SAUDE = { canais: [{ nome: 'whatsapp', estado: 'ligado', versao: 1, ultima_checagem: null, erro_codigo: null }, { nome: 'ia', estado: 'ligado', versao: 1, ultima_checagem: null, erro_codigo: null }, { nome: 'facebook', estado: 'ligado', versao: 1, ultima_checagem: null, erro_codigo: null }, { nome: 'email', estado: 'ligado', versao: 1, ultima_checagem: null, erro_codigo: null }], uso: { banco_percentual: 3.8, arquivos_percentual: 0.4 }, ultimo_backup: { estado: 'ok', em: '2026-12-07T03:00:00Z' }, prazos: [{ nome: 'oauth_drive', alerta: 'ok', vence_em: '2027-03-01T00:00:00Z' }, { nome: 'disparo', alerta: 'ok', vence_em: '2027-04-01T00:00:00Z' }], operacao: { restaurado: false, cadastro_fechado: false }, ia: null };
const PLANOS_ADMIN = (aviso: boolean) => ok({
  lista: { total: 3, vendedor: 2, radar: 2 },
  uso: [
    { recurso: 'arquivos', percentual: 0.4, faixa: 0, medido_em: '2026-12-07T23:00:00Z', avisado_em: null },
    { recurso: 'banco', percentual: 3.8, faixa: 0, medido_em: '2026-12-07T23:00:00Z', avisado_em: null },
    { recurso: 'robo', percentual: 12.4, faixa: 0, medido_em: '2026-12-07T23:00:00Z', avisado_em: null },
    { recurso: 'ia', percentual: 91, faixa: 90, medido_em: '2026-12-07T23:00:00Z', avisado_em: '2026-12-07T23:00:00Z' },
    { recurso: 'contas', percentual: 0.8, faixa: 0, medido_em: '2026-12-07T23:00:00Z', avisado_em: null },
  ],
  aviso_whatsapp: aviso,
});

test('planos para visitante: preços em texto, um botão de ação e lista que pede para entrar, em todas as larguras', async () => {
  for (const w of LARGURAS) {
    const s = await abrir(w, { 'GET /sessao': VISITANTE, 'GET /planos/lista': { status: 401, body: { erro: { codigo: 'NAO_AUTENTICADO', mensagem: 'Entre para continuar.' }, requisicao_id: U(997) } } });
    await ir(s, '/planos');
    await expect(s.page.getByRole('heading', { level: 1 })).toHaveText('Anunciar até 10 peças continua grátis');
    for (const t of ['R$ 0', 'R$ 19,90', 'R$ 4,90']) await expect(s.page.locator('.plano__valor', { hasText: t })).toBeVisible();
    await expect(s.page.getByText('Menos de uma moeda de R$ 1 por dia.')).toBeVisible();
    await expect(s.page.getByRole('link', { name: 'Entrar e ir para a lista' })).toHaveAttribute('href', '/entrar?voltar=%2Fplanos%23lista');
    await expect(s.page.getByRole('link', { name: 'Planos' })).toBeVisible();
    await s.page.screenshot({ path: `${CAPTURAS}/planos-visitante-${w}.png`, fullPage: true });
    if (w === 390 || w === 1440) await s.page.screenshot({ path: `${CAPTURAS}/planos-dobra-${w}.png` });
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
});

test('planos com conta: marca o interesse, salva, mostra a data e permite sair da lista', async () => {
  let salvo = { vendedor: false, radar: false, desde: null as string | null };
  const s = await abrir(390, {
    'GET /sessao': CONTA,
    'GET /planos/lista': () => ok(salvo),
    'PUT /planos/lista': (_u: URL, b: any) => { salvo = { vendedor: b.vendedor, radar: b.radar, desde: b.vendedor || b.radar ? '2026-12-07T23:10:00Z' : null }; return ok(salvo); },
  });
  await ir(s, '/planos');
  await s.page.getByRole('link', { name: 'Quero ser avisado' }).click();
  const botao = s.page.locator('#lista').getByRole('button', { name: 'Quero ser avisado' });
  await expect(botao).toHaveAttribute('aria-disabled', 'true');
  await s.page.getByRole('checkbox', { name: /Plano Vendedor/ }).check();
  await botao.click();
  await expect(s.page.getByText('Pronto, você está na lista. Avisamos quando os planos abrirem.')).toBeVisible();
  expect(s.chamadas.filter((c) => c.chave === 'PUT /planos/lista').at(-1)?.body).toEqual({ vendedor: true, radar: false });
  await expect(s.page.getByText('Você está na lista desde 07/12/2026.', { exact: false })).toBeVisible();
  await s.page.locator('#lista').screenshot({ path: `${CAPTURAS}/planos-lista-conta-390.png` });
  await s.page.getByRole('checkbox', { name: /Plano Vendedor/ }).uncheck();
  await s.page.getByRole('button', { name: 'Salvar minha escolha' }).click();
  await expect(s.page.getByText('Você saiu da lista de espera.')).toBeVisible();
  expect(salvo).toEqual({ vendedor: false, radar: false, desde: null });
  await s.page.locator('summary', { hasText: 'Quando a cobrança começa?' }).click();
  await expect(s.page.getByText('Avisamos 30 dias antes.', { exact: false })).toBeVisible();
  await limpo(s.page);
  expect(await axe(s.page)).toEqual([]);
  await s.page.context().close();
});

test('admin: quadro de planos e uso, com aviso quando falta ligar o WhatsApp', async () => {
  for (const [w, aviso] of [[390, false], [1280, true]] as const) {
    const s = await abrir(w, { 'GET /sessao': ADMIN, 'GET /admin/saude': ok(SAUDE), 'GET /admin/planos': PLANOS_ADMIN(aviso) });
    await ir(s, '/admin');
    const q = s.page.locator('#planos');
    await expect(q.getByText('IA por foto hoje')).toBeVisible();
    await expect(q.getByText('91%')).toBeVisible();
    await expect(q.getByText('no Plano Vendedor')).toBeVisible();
    await expect(q.getByText('ainda não tem um', { exact: false })).toHaveCount(aviso ? 0 : 1);
    await q.screenshot({ path: `${CAPTURAS}/admin-planos-${w}.png` });
    await limpo(s.page);
    await s.page.context().close();
  }
});
