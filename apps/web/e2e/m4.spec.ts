/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * M4 na tela (Edge, CSP do BFF, API simulada pelo contrato): catálogo do dia (A92), referência de preços no anúncio (A94),
 * autorização do Facebook na Conta (F11) e, no admin, o painel da página e o texto do catálogo para colar no grupo.
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const RAIZ = resolve(__dirname, '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');
let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;
test.beforeAll(async () => {
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4186, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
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
const ADMIN = ok({ visitante: false, conta: { id: U(1), nome: 'Rafael Teste', uf: 'SP', email: 'r@exemplo.com', email_confirmado: true, estado: 'ativa' }, suspensao: null, papeis: ['usuario', 'admin'], escopo: 'completo', csrf: 'csrf-de-teste-com-mais-de-20-caracteres', reautenticado_ate: null, ia_disponivel: false });
const VISITANTE = ok({ visitante: true, ia_disponivel: false });
const TIT = ['Moeda do Império 960 Réis 1868, prata', 'Cédula 1 Cruzeiro 1943, série A', 'Moeda 2000 Réis 1935, Santos Dumont'];
const CATALOGO = {
  gerado_em: '2026-12-06T22:10:00Z',
  itens: TIT.map((t, i) => ({ codigo: `#NUM-${1040 + i}`, titulo: t, tipo: i === 1 ? 'cedula' : 'moeda', preco_centavos: [125000, 12000, 15000][i], preco_formatado: ['R$ 1.250,00', 'R$ 120,00', 'R$ 150,00'][i], replica: false, uf: ['SP', 'RJ', 'MG'][i], aprovado_em: '2026-12-06T20:00:00Z', foto: { id: U(100 + i), alt: `Anverso, ${t}`, largura: 600, altura: 600, url: `/midia/${U(100 + i)}/480?e=1&a=x&k=p` } }))
};
const detalhe = (extra: Json = {}) => ({
  codigo: '#NUM-1042', titulo: TIT[2], tipo: 'moeda', categoria: 'peca_avulsa', preco_centavos: 15000, preco_formatado: 'R$ 150,00', replica: false, estado: 'ativo',
  foto: { id: U(102), url: `/midia/${U(102)}/1600`, alt: 'Anverso', largura: 600, altura: 600 }, vendedor: { id: U(2), nome: 'Carlos Numismata', uf: 'MG' },
  id: U(500), descricao: 'Moeda de prata de 1935, comemorativa de Santos Dumont.', quantidade: 1,
  campos_dominio: { pais: 'Brasil', denominacao: '2000 Réis', ano: 1935, material: 'Prata', conservacao: 'SOB' },
  fotos: [{ id: U(102), url: `/midia/${U(102)}/1600`, alt: 'Anverso', largura: 600, altura: 600, papel: 'anverso', ordem: 0 }],
  preco_por_peca: null, publicado_em: '2026-12-06T20:00:00Z', faixa: null, ...extra
});
const SAUDE = { canais: [{ nome: 'whatsapp', estado: 'desligado', versao: 1, ultima_checagem: null, erro_codigo: null }, { nome: 'ia', estado: 'desligado', versao: 1, ultima_checagem: null, erro_codigo: null }, { nome: 'facebook', estado: 'aguardando_credencial', versao: 1, ultima_checagem: null, erro_codigo: 'AGUARDANDO_CREDENCIAL' }, { nome: 'email', estado: 'ligado', versao: 1, ultima_checagem: null, erro_codigo: null }], uso: { banco_percentual: 12, arquivos_percentual: 8 }, ultimo_backup: { estado: 'ok', em: '2026-12-05T03:00:00Z' }, prazos: [{ nome: 'oauth_drive', alerta: 'ok', vence_em: '2027-03-01T00:00:00Z' }, { nome: 'disparo', alerta: 'ok', vence_em: '2027-04-01T00:00:00Z' }], operacao: { restaurado: false, cadastro_fechado: false }, ia: null };
const PAINEL_WA = { conexao: 'desligado', atualizado_em: null, qr: null, qr_expira_em: null, chip_confirmado_em: null, ligado: false, estado: 'desligado', fila: { pendentes: 0, enviados_hora: 0, enviados_dia: 0, falhas_dia: 0, por_hora: 60, por_dia: 250 }, contatos: 0, vinculados: 0 };
const PAINEL_FB = { configurado: true, pagina_url: 'https://www.facebook.com/1234567890', ligado: false, estado: 'desligado', erro_codigo: 'AGUARDANDO_CREDENCIAL', ultima_checagem: null, versao: 1, fila: { publicar: 0, publicados: 0, retirar: 0, retirar_com_falha: 0, descartados_7d: 0, publicados_24h: 0 }, consentimentos: 2, vitrine: null, comentarios: null };
const CONTA = { id: U(1), nome: 'Rafael Teste', uf: 'SP', email: 'r@exemplo.com', email_confirmado: true, estado: 'ativa', cidade: 'Campinas', criada_em: '2026-12-01T15:00:00Z', contato: { tipo: 'telefone', mascarado: '+55 ******* 1234' }, suspensao: null };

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
  await ctx.route('**/midia/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#b08d57"/></svg>' }));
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

test('catálogo do dia: peças novas com link, imprimir e compartilhar; sem novidade mostra o caminho do alerta (A92)', async () => {
  for (const w of [390, 1280]) {
    const s = await abrir(w, { 'GET /sessao': VISITANTE, 'GET /catalogos/hoje': ok(CATALOGO) });
    await ir(s, '/catalogo');
    await expect(s.page.getByRole('heading', { level: 1, name: 'Catálogo do dia' })).toBeVisible();
    await expect(s.page.getByText('3 peças novas nas últimas 24 horas')).toBeVisible();
    await expect(s.page.getByRole('link', { name: /Moeda do Império 960 Réis 1868/ })).toHaveAttribute('href', '/anuncio/NUM-1040');
    await expect(s.page.getByRole('button', { name: 'Imprimir ou salvar em PDF' })).toBeVisible();
    await expect(s.page.getByRole('link', { name: 'Catálogo do dia' })).toBeVisible();   // no rodapé
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
  const v = await abrir(390, { 'GET /sessao': VISITANTE });
  await ir(v, '/catalogo');
  await expect(v.page.getByRole('heading', { name: 'Nenhuma peça nova nas últimas 24 horas' })).toBeVisible();
  await expect(v.page.getByRole('link', { name: 'Criar um alerta' })).toHaveAttribute('href', '/alertas');
  await v.page.context().close();
});

test('referência de preços no anúncio: faixa com n e período rotulada; abaixo de 5 só a contagem; réplica nem pergunta (A94)', async () => {
  const s = await abrir(1280, {
    'GET /sessao': VISITANTE, 'GET /anuncios/NUM-1042': ok(detalhe()),
    'GET /referencias-preco': ok({ estimativa: null, suficiente: true, n: 7, minimo: 5, menor_centavos: 11000, maior_centavos: 19000, medio_centavos: 14000, de: '2026-03-10T12:00:00Z', ate: '2026-11-28T12:00:00Z' })
  });
  await ir(s, '/anuncio/NUM-1042');
  const ref = s.page.getByRole('region', { name: 'Termômetro de preços' });
  await expect(ref).toContainText('MínimoR$ 110,00');
  await expect(ref).toContainText('MédioR$ 140,00');
  await expect(ref).toContainText('MáximoR$ 190,00');
  await expect(ref).toContainText('Este anúncio: R$ 150,00');
  await expect(ref).toContainText('Referência desta plataforma');
  await expect(ref).toContainText('7 vendas confirmadas');
  await expect(ref).toContainText('não é avaliação');
  await expect(ref).not.toContainText(/justo|mercado/i);
  const q = s.chamadas.find((c) => c.chave === 'GET /referencias-preco')!.url.searchParams;
  expect(Object.fromEntries(q)).toEqual({ tipo: 'moeda', denominacao: '2000 Réis', ano: '1935', conservacao: 'SOB', pais: 'Brasil', titulo: TIT[2] });
  await limpo(s.page);
  expect(await axe(s.page)).toEqual([]);
  await s.page.context().close();

  const p = await abrir(390, { 'GET /sessao': VISITANTE, 'GET /anuncios/NUM-1042': ok(detalhe()), 'GET /referencias-preco': ok({ estimativa: null, suficiente: false, n: 3, minimo: 5 }) });
  await ir(p, '/anuncio/NUM-1042');
  await expect(p.page.getByText(/Sem amostras suficientes \(3 de 5\)/)).toBeVisible();
  await p.page.context().close();

  const r = await abrir(390, { 'GET /sessao': VISITANTE, 'GET /anuncios/NUM-1042': ok(detalhe({ replica: true })) });
  await ir(r, '/anuncio/NUM-1042');
  await expect(r.page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(r.chamadas.filter((c) => c.chave === 'GET /referencias-preco')).toHaveLength(0);
  await r.page.context().close();
});

test('Conta: autorizar e retirar a divulgação no Facebook, sem pedir contato (F11)', async () => {
  let consentido = false;
  const situacao = () => ({ consentido, consentido_em: consentido ? '2026-12-06T20:00:00Z' : null, canal_ligado: true, publicados: 0, pagina_url: 'https://www.facebook.com/1234567890' });
  const s = await abrir(390, {
    'GET /sessao': ADMIN, 'GET /conta': ok(CONTA), 'GET /conta/whatsapp': ok({ vinculado: false, vinculado_em: null, alertas: false, catalogo: false, canal_ligado: false, robo_numero: null }),
    'GET /conta/facebook': () => ok(situacao()), 'PUT /conta/facebook': (_u, b) => { consentido = b.consentir; return ok(situacao()); }
  });
  await ir(s, '/conta');
  const card = s.page.locator('#facebook');
  await expect(card).toContainText('Nunca o seu telefone ou e-mail');
  await card.getByRole('button', { name: 'Autorizar a divulgação' }).click();
  await expect(card.getByText(/Autorizado desde/)).toBeVisible();
  expect(s.chamadas.find((c) => c.chave === 'PUT /conta/facebook')!.body).toEqual({ consentir: true, versao: 'fb-2026-12-06' });
  await card.getByRole('button', { name: 'Não divulgar mais' }).click();
  await expect(card.getByRole('button', { name: 'Autorizar a divulgação' })).toBeVisible();
  await limpo(s.page);
  expect(await axe(s.page)).toEqual([]);
  await s.page.context().close();
});

test('Admin: painel da página do Facebook e texto do catálogo pronto para colar no grupo', async () => {
  for (const w of [390, 1280]) {
    const s = await abrir(w, {
      'GET /sessao': ADMIN, 'GET /admin/saude': ok(SAUDE), 'GET /admin/whatsapp': ok(PAINEL_WA), 'GET /admin/facebook': ok(PAINEL_FB), 'GET /catalogos/hoje': ok(CATALOGO)
    });
    await ir(s, '/admin');
    const fb = s.page.locator('#facebook');
    await expect(fb).toContainText('Falta conferir a página');
    await expect(fb.getByRole('button', { name: 'Verificar a página' })).toBeVisible();
    await expect(fb.getByRole('link', { name: 'Abrir a página' })).toHaveAttribute('href', 'https://www.facebook.com/1234567890');
    const cat = s.page.locator('#catalogo');
    const texto = await cat.getByRole('textbox', { name: 'Texto para colar no grupo' }).inputValue();
    expect(texto).toContain('3 peças novas nas últimas 24 horas');
    expect(texto).toContain(`${urlWeb}/anuncio/NUM-1040`);
    expect(texto).toContain(`${urlWeb}/catalogo`);
    expect(texto).not.toMatch(/@|telefone/i);
    await expect(cat.getByRole('button', { name: 'Copiar o texto' })).toBeVisible();
    await limpo(s.page);
    expect(await axe(s.page)).toEqual([]);
    await s.page.context().close();
  }
});
