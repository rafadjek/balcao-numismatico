/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * 0470 na tela: pessoas cadastradas no /admin (lista, busca, filtro, e-mail com senha confirmada, painel de sanção).
 * Base copiada do m5 (0460 na tela (Edge, CSP do BFF, API simulada pelo contrato): galeria com setas e pino do indício, termômetro de preços,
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
const LARGURAS = [360, 390, 1200, 1280, 1440];
const CAPTURAS = process.env.CAPTURAS_0470_DIR ?? 'D:/Temp/balcao-0470/capturas';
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
const pessoa = (n: number, extra: Json = {}) => ({
  id: U(n), nome: 'Maria Aparecida dos Santos Colecionadora', uf: 'MG', cidade: 'São João del-Rei', estado: 'ativa', versao: 3, criada_em: '2026-12-05T14:00:00Z',
  email_confirmado: true, papeis: [], anuncios_ativos: 4, anuncios_total: 6, vendas_confirmadas: 2, denuncias_abertas: 0, denuncias_procedentes: 0, sancao: null,
  whatsapp: true, facebook: true, tem_email: true, tem_telefone: true, ultimo_acesso: '2026-12-07T18:10:00Z', ...extra
});
const LISTA = ok({
  itens: [
    pessoa(1, { nome: 'Rafael Admin', uf: 'SP', cidade: 'Campinas', papeis: ['admin'], anuncios_ativos: 1, anuncios_total: 1, vendas_confirmadas: 0, whatsapp: false, facebook: false, tem_telefone: false }),
    pessoa(2, { denuncias_abertas: 2, denuncias_procedentes: 1 }),
    pessoa(3, { nome: 'Zé', uf: 'RJ', cidade: null, email_confirmado: false, anuncios_ativos: 0, anuncios_total: 0, vendas_confirmadas: 0, whatsapp: false, facebook: false, tem_telefone: false, ultimo_acesso: null }),
    pessoa(4, { nome: 'João Pereira', uf: 'PR', cidade: 'Curitiba', estado: 'suspensa', sancao: { id: U(40), tipo: 'suspensao', motivo: 'fraude', fim: '2026-12-20T02:59:59Z' }, anuncios_ativos: 0 }),
    pessoa(5, { nome: 'Conta Banida Teste', uf: 'BA', cidade: 'Salvador', estado: 'banida', sancao: { id: U(41), tipo: 'banimento', motivo: 'abuso', fim: null }, anuncios_ativos: 0 }),
  ],
  totais: { ativa: 3, suspensa: 1, banida: 1, novas_7d: 4 },
});

test('pessoas cadastradas: lista legível em todas as larguras, sem dado pessoal à vista, sem CSP nem rolagem lateral', async () => {
  for (const w of LARGURAS) {
    const s = await abrir(w, { 'GET /sessao': ADMIN, 'GET /admin/contas': LISTA });
    await ir(s, '/admin/pessoas');
    await expect(s.page.getByRole('heading', { level: 1 })).toHaveText('Pessoas cadastradas');
    await expect(s.page.getByText('3 contas ativas, 1 suspensa e 1 banida.')).toBeVisible();
    await expect(s.page.getByText('2 denúncias abertas')).toBeVisible();
    await expect(s.page.getByText('E-mail não confirmado')).toBeVisible();
    await expect(s.page.getByText('Suspensa até 19/12/2026 · Fraude')).toBeVisible();
    // a própria conta não tem botão de sanção; contas sancionadas levam ao encerramento
    const eu = s.page.locator('li.pessoa').filter({ hasText: 'Rafael Admin' });
    await expect(eu.getByRole('button', { name: /Sancionar/ })).toHaveCount(0);
    await expect(s.page.getByRole('link', { name: 'Encerrar a sanção…' })).toHaveCount(2);
    await expect(s.page.locator('body')).not.toContainText('@');
    await s.page.screenshot({ path: `${CAPTURAS}/pessoas-${w}.png`, fullPage: true });
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
});

test('pessoas: busca e filtro vão para a API; ver e-mail pede a senha, mostra o dado e o registro', async () => {
  let reaut = false;
  const s = await abrir(390, {
    'GET /sessao': ADMIN, 'GET /admin/contas': LISTA,
    'POST /auth/reautenticar': () => { reaut = true; return ok({ reautenticado_ate: '2026-12-07T21:00:00Z', csrf: 'csrf-novo-de-teste-com-mais-de-20-caracteres' }); },
    [`POST /admin/contas/${U(2)}/dado`]: (_u: URL, b: any) => (reaut
      ? ok({ dado: b.dado, valor: 'maria.colecionadora@exemplo.com.br', restantes_hoje: 9 })
      : { status: 403, body: { erro: { codigo: 'REAUTENTICACAO_NECESSARIA', mensagem: 'Confirme sua senha para continuar.' }, requisicao_id: U(998) } }),
  });
  await ir(s, '/admin/pessoas');
  await s.page.getByLabel('Procurar por nome ou cidade').fill('maria');
  await s.page.getByRole('button', { name: 'Procurar' }).click();
  await expect.poll(() => s.chamadas.filter((c) => c.chave === 'GET /admin/contas').map((c) => c.url.searchParams.get('busca'))).toContain('maria');
  await s.page.getByRole('button', { name: 'Suspensas' }).click();
  await expect.poll(() => s.chamadas.filter((c) => c.chave === 'GET /admin/contas').map((c) => c.url.searchParams.get('estado'))).toContain('suspensa');
  await s.page.getByRole('button', { name: 'Todas' }).click();
  const maria = s.page.locator('li.pessoa').nth(1);
  await maria.getByRole('button', { name: /Ver e-mail de Maria/ }).click();
  await maria.getByRole('button', { name: 'Mostrar o e-mail' }).click();
  const modal = s.page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await modal.getByRole('textbox', { name: 'Senha' }).fill('senha-de-teste');
  await modal.getByRole('button', { name: 'Confirmar e mostrar' }).click();
  await expect(maria.getByText('maria.colecionadora@exemplo.com.br')).toBeVisible();
  await expect(maria.getByText('Registrado na auditoria. Restam 9 consultas hoje.')).toBeVisible();
  const pedido = s.chamadas.filter((c) => c.chave.endsWith('/dado')).at(-1);
  expect(pedido?.body).toEqual({ dado: 'email', motivo: 'Conferir cadastro suspeito' });
  await maria.getByRole('button', { name: 'Sancionar a conta…' }).click();
  await expect(maria.getByRole('radio', { name: 'Banir, sem prazo' })).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/pessoas-acoes-390.png`, fullPage: true });
  await limpo(s.page);
  expect(await axe(s.page)).toEqual([]);
  await s.page.context().close();
});

test('pessoas: quem não é admin não vê a página', async () => {
  const s = await abrir(390, { 'GET /sessao': ok({ ...(ADMIN.body as Json), papeis: ['usuario', 'moderador'] }) });
  await ir(s, '/admin/pessoas');
  await expect(s.page.getByRole('heading', { level: 1 })).toHaveText('Página não encontrada');
  expect(s.chamadas.some((c) => c.chave === 'GET /admin/contas')).toBe(false);
  await s.page.context().close();
});
