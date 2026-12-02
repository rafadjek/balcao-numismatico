/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * L5F: telas da negociação (favoritar, interesse, ver contato, bloqueio, favoritos, interessados, vender,
 * confirmar, avaliar, perfil), no Edge, contra a página montada (vite preview com a CSP do BFF).
 * As respostas são simuladas só aqui, em apps/web; o apiClient confere cada uma pelos esquemas congelados
 * (resposta fora do contrato vira erro na tela e o teste falha).
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_L5F_DIR ?? 'D:/Temp/balcao-l5f/capturas';
const RAIZ = resolve(__dirname, '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');

let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4185, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
});

type Json = Record<string, any>;
const U = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AGORA = Date.now();
const iso = (dias: number, horas = 0) => new Date(AGORA - dias * 86_400_000 - horas * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
type Resp = { status: number; body?: unknown } | ((u: URL, corpo: any) => { status: number; body?: unknown }) | 'abortar';
const ok = (body: unknown, status = 200) => ({ status, body });
const vazio204 = { status: 204 };
const erro = (status: number, codigo: string, extra: Json = {}) => ({ status, body: { erro: { codigo, mensagem: 'Erro simulado.', ...extra }, requisicao_id: U(999) } });
const VISITANTE = ok({ visitante: true });
const USUARIO = ok({ visitante: false, conta: { id: U(1), nome: 'Alice Souza', uf: 'SP', email: 'alice@exemplo.com.br', email_confirmado: true, estado: 'ativa' }, suspensao: null, papeis: ['usuario'], escopo: 'completo', csrf: 'csrf-de-teste-com-mais-de-20-caracteres', reautenticado_ate: null });

const VEND = U(60);
const FOTO = { id: U(401), url: `/midia/${U(401)}/g`, alt: 'Anverso da moeda', largura: 800, altura: 800 };
const cartao = (n: number, extra: Json = {}) => ({ codigo: `#NUM-${1200 + n}`, titulo: n === 1 ? 'Moeda de 500 réis, 1908, bronze-alumínio' : `Cédula de ${n} mil réis, circulada`, tipo: n === 1 ? 'moeda' : 'cedula', categoria: 'peca_avulsa', preco_centavos: 4500 * n, preco_formatado: `R$ ${45 * n},00`, replica: false, estado: 'ativo', foto: FOTO, vendedor: { id: VEND, nome: 'Colecionador Sul', uf: 'RS' }, ...extra });
const DET = (extra: Json = {}) => ({
  ...cartao(34), id: U(301), codigo: '#NUM-1234', titulo: 'Moeda de 500 réis, 1908, bronze-alumínio', tipo: 'moeda', preco_centavos: 4500, preco_formatado: 'R$ 45,00', descricao: 'Peça com pátina uniforme, sem limpeza. Anverso e reverso nas fotos.', quantidade: 1,
  campos_dominio: { pais: 'Brasil', ano: 1908, material: 'Bronze-alumínio', peso: 9, diametro: 28 }, fotos: [{ ...FOTO, papel: 'anverso', ordem: 0 }], preco_por_peca: null, publicado_em: iso(3), faixa: null, ...extra,
});
const perfil = (q: number, nota: number | null, neg: number) => ({ id: VEND, nome: 'Colecionador Sul', uf: 'RS', membro_desde: '2026-03-10', negociacoes_confirmadas: neg, avaliacoes: { quantidade: q, nota_media: nota }, rotulo_reputacao: q === 0 ? 'Sem avaliações' : `${q} avaliações` });
const PAG = (itens: unknown[], cursor: string | null = null) => ok({ itens, proximo_cursor: cursor });
const CONTATO = { tipo: 'telefone', telefone: '+5551987654321', link_externo: 'https://wa.me/5551987654321' };
const CONTATO_EMAIL = { tipo: 'email', email: 'colecionador.sul@exemplo.com.br' };

interface Sessao { page: Page; chamadas: { chave: string; url: URL; body: any }[]; custom: Record<string, Resp> }
async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', custom: Record<string, Resp> = {}): Promise<Sessao> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const s: Sessao = { page, chamadas: [], custom: { 'GET /sessao': USUARIO, 'GET /tipos-peca': erro(404, 'NAO_ENCONTRADO'), ...custom } };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.route('**/midia/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="#d9dce1"/><circle cx="400" cy="400" r="260" fill="#b9a98a"/></svg>' }));
  await ctx.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const caminho = u.pathname.replace(/^\/api/, '').replace(/\/NUM-\d+/, '/:codigo').replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}/g, '/:id');
    const chave = `${req.method()} ${caminho}`;
    let body: any;
    try {
      body = req.postData() ? JSON.parse(req.postData() as string) : undefined;
    } catch {
      body = undefined;
    }
    s.chamadas.push({ chave, url: u, body });
    let c = s.custom[chave];
    if (typeof c === 'function') c = c(u, body);
    if (c === 'abortar') return route.abort('failed');
    if (c) return route.fulfill({ status: c.status, contentType: 'application/json', body: c.body === undefined ? '' : JSON.stringify(c.body) });
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'Não encontrado.' }, requisicao_id: U(999) }) });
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
  expect(lateral, 'rolagem horizontal').toBeLessThanOrEqual(0);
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
const chamadasDe = (s: Sessao, chave: string) => s.chamadas.filter((c) => c.chave === chave);
const foto = (s: Sessao, nome: string) => s.page.screenshot({ path: `${CAPTURAS}/${nome}.png`, fullPage: true });

const DETALHE_BASE: Record<string, Resp> = { 'GET /anuncios/:codigo': ok(DET()), 'GET /perfis/:id': ok(perfil(5, 4.7, 4)), 'GET /favoritos': PAG([]) };

/* ------------------------------------------------------------ Favoritar e interesse */
test('detalhe: favoritar (privado, sem contador) e "Tenho interesse" uma vez; visitante é levado a entrar', async () => {
  const s = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'PUT /favoritos/:id': vazio204, 'DELETE /favoritos/:id': vazio204, 'PUT /anuncios/:id/interesse': vazio204, 'DELETE /anuncios/:id/interesse': vazio204 });
  await ir(s, '/anuncio/NUM-1234');
  const coracao = s.page.getByRole('button', { name: /Guardar nos favoritos: Moeda de 500/ });
  await expect(coracao).toHaveAttribute('aria-pressed', 'false');
  const caixa = await coracao.boundingBox();
  expect(caixa?.width).toBeGreaterThanOrEqual(44);
  expect(caixa?.height).toBeGreaterThanOrEqual(44);
  await coracao.click();
  await expect(s.page.getByRole('button', { name: /Remover dos favoritos: Moeda de 500/ })).toHaveAttribute('aria-pressed', 'true');
  expect(chamadasDe(s, 'PUT /favoritos/:id')).toHaveLength(1);
  expect(await s.page.getByText(/\d+ (pessoas|favoritos|curtidas)/i).count()).toBe(0);
  await s.page.getByRole('button', { name: /Remover dos favoritos/ }).click();
  await expect(s.page.getByRole('button', { name: /Guardar nos favoritos/ })).toHaveAttribute('aria-pressed', 'false');
  expect(chamadasDe(s, 'DELETE /favoritos/:id')).toHaveLength(1);

  await s.page.getByRole('button', { name: 'Tenho interesse' }).click();
  await expect(s.page.getByText('Interesse registrado.')).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Tenho interesse' })).toHaveCount(0);
  expect(chamadasDe(s, 'PUT /anuncios/:id/interesse')).toHaveLength(1);
  await s.page.getByRole('button', { name: 'Retirar interesse' }).click();
  await expect(s.page.getByRole('button', { name: 'Tenho interesse' })).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();

  const v = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'GET /sessao': VISITANTE });
  await ir(v, '/anuncio/NUM-1234');
  await expect(v.page.getByRole('link', { name: 'Entrar para guardar nos favoritos' })).toHaveAttribute('href', /\/entrar\?voltar=/);
  await expect(v.page.getByRole('link', { name: 'Tenho interesse' })).toHaveAttribute('href', /\/entrar\?voltar=/);
  await expect(v.page.getByRole('link', { name: 'Ver contato' })).toHaveAttribute('href', /\/entrar\?voltar=/);
  expect(chamadasDe(v, 'GET /favoritos')).toHaveLength(0);
  await v.page.context().close();

  const e = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'PUT /anuncios/:id/interesse': erro(403, 'BLOQUEADO') });
  await ir(e, '/anuncio/NUM-1234');
  await e.page.getByRole('button', { name: 'Tenho interesse' }).click();
  await expect(e.page.getByText('Não foi possível registrar interesse neste anúncio.')).toBeVisible();
  await e.page.context().close();
});

test('o coração já aparece marcado quando a peça está na lista de favoritos', async () => {
  const s = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'GET /favoritos': PAG([cartao(1, { codigo: '#NUM-1234' })]) });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.getByRole('button', { name: /Remover dos favoritos/ })).toHaveAttribute('aria-pressed', 'true');
  await s.page.context().close();
});

/* ------------------------------------------------------------ Ver contato */
test('ver contato: nada de telefone antes, confirma, revela uma vez, mostra o link externo', async () => {
  const s = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'POST /anuncios/:id/contato': ok(CONTATO) });
  await ir(s, '/anuncio/NUM-1234');
  const antes = await s.page.content();
  expect(antes, 'telefone, tel: ou wa.me antes da revelação').not.toMatch(/wa\.me|tel:|\+55|98765/i);
  await s.page.getByRole('button', { name: 'Ver contato' }).click();
  await expect(s.page.getByRole('heading', { name: 'Ver o contato de Colecionador Sul?' })).toBeVisible();
  await expect(s.page.getByText(/até 20 contatos por dia/)).toBeVisible();
  expect(chamadasDe(s, 'POST /anuncios/:id/contato'), 'só revela depois da confirmação').toHaveLength(0);
  expect(await s.page.content()).not.toMatch(/wa\.me|tel:|\+55/i);
  await s.page.getByRole('button', { name: 'Agora não' }).click();
  await expect(s.page.getByRole('button', { name: 'Ver contato' })).toBeFocused();
  await s.page.getByRole('button', { name: 'Ver contato' }).click();
  await s.page.getByRole('button', { name: 'Mostrar o contato' }).click();
  await expect(s.page.getByRole('heading', { name: 'Contato de Colecionador Sul' })).toBeVisible();
  await expect(s.page.getByRole('link', { name: '+55 (51) 98765-4321' })).toBeVisible();
  const ext = s.page.getByRole('link', { name: /Abrir conversa/ });
  await expect(ext).toHaveAttribute('href', 'https://wa.me/5551987654321');
  await expect(ext).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(ext).toHaveAttribute('target', '_blank');
  expect(chamadasDe(s, 'POST /anuncios/:id/contato')).toHaveLength(1);
  expect(chamadasDe(s, 'POST /anuncios/:id/contato')[0]?.body ?? {}, 'corpo vazio: nunca envia telefone').toEqual({});
  await limpo(s.page);
  await foto(s, 'detalhe-contato-revelado-390-claro');
  await s.page.context().close();
});

test('ver contato (C1): vendedor com e-mail mostra o e-mail com mailto, sem WhatsApp, e pede o código na mensagem', async () => {
  const s = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'POST /anuncios/:id/contato': ok(CONTATO_EMAIL) });
  await ir(s, '/anuncio/NUM-1234');
  expect(await s.page.content()).not.toMatch(/colecionador\.sul|mailto:/i);
  await s.page.getByRole('button', { name: 'Ver contato' }).click();
  await s.page.getByRole('button', { name: 'Mostrar o contato' }).click();
  await expect(s.page.getByRole('heading', { name: 'Contato de Colecionador Sul' })).toBeVisible();
  await expect(s.page.getByRole('link', { name: 'colecionador.sul@exemplo.com.br' })).toHaveAttribute('href', `mailto:colecionador.sul@exemplo.com.br?subject=${encodeURIComponent('Anúncio #NUM-1234')}`);
  await expect(s.page.getByText(/citando o código #NUM-1234/)).toBeVisible();
  await expect(s.page.getByRole('link', { name: /Abrir conversa/ })).toHaveCount(0);
  await limpo(s.page);
  await foto(s, 'detalhe-contato-email-390-claro');
  await s.page.context().close();
});

test('ver contato: 429 com "volta em", sem contato, bloqueado e serviço fora do ar', async () => {
  const s = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'POST /anuncios/:id/contato': erro(429, 'LIMITE_ATINGIDO', { tentar_em: iso(0, -3) }) });
  await ir(s, '/anuncio/NUM-1234');
  await s.page.getByRole('button', { name: 'Ver contato' }).click();
  await s.page.getByRole('button', { name: 'Mostrar o contato' }).click();
  await expect(s.page.getByText(/limite de 20 contatos por dia\. Volta em 3 h/)).toBeVisible();
  expect(await s.page.content()).not.toMatch(/wa\.me|tel:/);
  await foto(s, 'detalhe-contato-429-390-claro');
  await s.page.context().close();

  const sem = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'POST /anuncios/:id/contato': erro(409, 'SEM_CONTATO') });
  await ir(sem, '/anuncio/NUM-1234');
  await sem.page.getByRole('button', { name: 'Ver contato' }).click();
  await sem.page.getByRole('button', { name: 'Mostrar o contato' }).click();
  await expect(sem.page.getByText('Sem contato disponível.')).toBeVisible();
  expect(await sem.page.content()).not.toMatch(/wa\.me|tel:/);
  await foto(sem, 'detalhe-sem-contato-390-claro');
  await sem.page.context().close();

  const b = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'POST /anuncios/:id/contato': erro(403, 'BLOQUEADO') });
  await ir(b, '/anuncio/NUM-1234');
  await b.page.getByRole('button', { name: 'Ver contato' }).click();
  await b.page.getByRole('button', { name: 'Mostrar o contato' }).click();
  await expect(b.page.getByText('Você não pode ver o contato deste vendedor.')).toBeVisible();
  await b.page.context().close();

  const f = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'POST /anuncios/:id/contato': erro(503, 'INDISPONIVEL') });
  await ir(f, '/anuncio/NUM-1234');
  await f.page.getByRole('button', { name: 'Ver contato' }).click();
  await f.page.getByRole('button', { name: 'Mostrar o contato' }).click();
  await expect(f.page.getByText(/fora do ar agora/)).toBeVisible();
  await expect(f.page.getByRole('button', { name: 'Mostrar o contato' })).toBeVisible();
  await f.page.context().close();
});

test('no próprio anúncio não há contato, interesse nem favorito', async () => {
  const s = await abrir(390, 844, 'light', { ...DETALHE_BASE, 'GET /anuncios/:codigo': ok(DET({ vendedor: { id: U(1), nome: 'Alice Souza', uf: 'SP' } })) });
  await ir(s, '/anuncio/NUM-1234');
  await expect(s.page.getByText('Este anúncio é seu.')).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Ver contato' })).toHaveCount(0);
  await expect(s.page.getByRole('button', { name: /favoritos/ })).toHaveCount(0);
  await s.page.context().close();
});

/* ------------------------------------------------------------ Perfil e bloqueio */
test('perfil: 2 avaliações só mostram a contagem; 3 mostram a nota; sem negociação diz o que é', async () => {
  const lista = PAG([cartao(1), cartao(2)]);
  const dois = await abrir(1280, 800, 'light', { 'GET /perfis/:id': ok(perfil(2, 4.5, 1)), 'GET /anuncios': lista, 'GET /bloqueios': ok({ itens: [] }) });
  await ir(dois, `/perfil/${VEND}`);
  await expect(dois.page.getByText('2 avaliações', { exact: true })).toBeVisible();
  await expect(dois.page.getByText(/Nota \d/)).toHaveCount(0);
  await expect(dois.page.getByText('A nota aparece a partir de 3 avaliações.')).toBeVisible();
  await dois.page.context().close();

  const tres = await abrir(1280, 800, 'light', { 'GET /perfis/:id': ok(perfil(3, 4.667, 2)), 'GET /anuncios': lista, 'GET /bloqueios': ok({ itens: [] }) });
  await ir(tres, `/perfil/${VEND}`);
  await expect(tres.page.getByText('Nota 4,7 de 5')).toBeVisible();
  await expect(tres.page.getByText('em 3 avaliações')).toBeVisible();
  await expect(tres.page.getByText('Membro desde')).toBeVisible();
  await limpo(tres.page);
  await foto(tres, 'perfil-1280-claro');
  expect(await axe(tres.page)).toEqual([]);
  await tres.page.context().close();

  const zero = await abrir(390, 844, 'light', { 'GET /perfis/:id': ok(perfil(0, null, 0)), 'GET /anuncios': PAG([]), 'GET /bloqueios': ok({ itens: [] }) });
  await ir(zero, `/perfil/${VEND}`);
  await expect(zero.page.getByText('Sem negociações confirmadas')).toBeVisible();
  await expect(zero.page.getByText('Sem avaliações ainda')).toBeVisible();
  await expect(zero.page.getByRole('heading', { name: 'Nenhuma peça à venda agora' })).toBeVisible();
  await foto(zero, 'perfil-vazio-390-claro');
  await zero.page.context().close();
});

test('bloquear e desbloquear o vendedor no perfil, com confirmação', async () => {
  let bloqueado = false;
  const s = await abrir(390, 844, 'light', {
    'GET /perfis/:id': ok(perfil(5, 4.7, 4)), 'GET /anuncios': PAG([cartao(1)]),
    'GET /bloqueios': () => ok({ itens: bloqueado ? [{ conta_id: VEND, nome: 'Colecionador Sul', desde: iso(0) }] : [] }),
    'PUT /bloqueios/:id': () => { bloqueado = true; return vazio204; },
    'DELETE /bloqueios/:id': () => { bloqueado = false; return vazio204; },
  });
  await ir(s, `/perfil/${VEND}`);
  await s.page.getByRole('button', { name: 'Bloquear Colecionador Sul' }).click();
  await expect(s.page.getByRole('heading', { name: 'Bloquear Colecionador Sul?' })).toBeVisible();
  expect(chamadasDe(s, 'PUT /bloqueios/:id')).toHaveLength(0);
  await s.page.getByRole('button', { name: 'Sim, bloquear' }).click();
  await expect(s.page.getByText('Você bloqueou Colecionador Sul.')).toBeVisible();
  expect(chamadasDe(s, 'PUT /bloqueios/:id')).toHaveLength(1);
  await s.page.getByRole('button', { name: 'Desbloquear' }).click();
  await expect(s.page.getByRole('button', { name: 'Bloquear Colecionador Sul' })).toBeVisible();
  expect(chamadasDe(s, 'DELETE /bloqueios/:id')).toHaveLength(1);
  await limpo(s.page);
  await s.page.context().close();

  const eu = await abrir(390, 844, 'light', { 'GET /perfis/:id': ok({ ...perfil(5, 4.7, 4), id: U(1) }), 'GET /anuncios': PAG([]), 'GET /bloqueios': ok({ itens: [] }) });
  await ir(eu, `/perfil/${U(1)}`);
  await expect(eu.page.getByRole('button', { name: /Bloquear/ })).toHaveCount(0);
  await eu.page.context().close();
});

/* ------------------------------------------------------------ Favoritos */
test('/favoritos: lista privada, remover, vazio, erro e 503', async () => {
  const itens = [cartao(1), cartao(2), cartao(3)];
  let restam = [...itens];
  const s = await abrir(390, 844, 'light', {
    'GET /favoritos': () => ok({ itens: restam, proximo_cursor: null }),
    'GET /anuncios/:codigo': () => ok(DET()),
    'DELETE /favoritos/:id': () => { restam = restam.slice(1); return vazio204; },
  });
  await ir(s, '/favoritos');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Favoritos' })).toBeVisible();
  await expect(s.page.getByText('Só você vê esta lista.')).toBeVisible();
  await expect(s.page.locator('.cartela')).toHaveCount(3);
  await limpo(s.page);
  await foto(s, 'favoritos-390-claro');
  await s.page.getByRole('button', { name: /Remover dos favoritos: Moeda de 500/ }).click();
  await expect(s.page.locator('.cartela')).toHaveCount(2);
  expect(chamadasDe(s, 'DELETE /favoritos/:id')).toHaveLength(1);
  await s.page.context().close();

  const v = await abrir(390, 844, 'light', { 'GET /favoritos': PAG([]) });
  await ir(v, '/favoritos');
  await expect(v.page.getByRole('heading', { name: 'Você ainda não guardou nenhuma peça' })).toBeVisible();
  await v.page.context().close();
  const e = await abrir(390, 844, 'light', { 'GET /favoritos': erro(503, 'INDISPONIVEL') });
  await ir(e, '/favoritos');
  await expect(e.page.getByText(/fora do ar agora/)).toBeVisible();
  await e.page.context().close();
  const r = await abrir(390, 844, 'light', { 'GET /favoritos': 'abortar' });
  await ir(r, '/favoritos');
  await expect(r.page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible();
  await r.page.context().close();
  const vis = await abrir(390, 844, 'light', { 'GET /sessao': VISITANTE, 'GET /favoritos': erro(401, 'NAO_AUTENTICADO') });
  await ir(vis, '/favoritos');
  await expect(vis.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await vis.page.context().close();
});

/* ------------------------------------------------------------ Vendedor: interessados e venda */
const MEU = { id: U(701), codigo: '#NUM-1234', estado: 'ativo', titulo: 'Moeda de 500 réis, 1908', preco_formatado: 'R$ 45,00', versao: 3, atualizado_em: iso(1), pausas_abertas: [], decisao_recente: null };
const INTERESSADOS = ok({ itens: [{ conta_id: U(81), nome: 'Bruno Lima', desde: iso(2) }, { conta_id: U(82), nome: '<img src=x onerror=alert(1)>Ana', desde: iso(1) }] });

test('meus anúncios: ver interessados (só o nome, texto escapado) e marcar como vendida com comprador e valor', async () => {
  let vendido = false;
  const s = await abrir(390, 844, 'light', {
    'GET /meus-anuncios': () => ok({ itens: [vendido ? { ...MEU, estado: 'vendido', versao: 4 } : MEU], proximo_cursor: null }),
    'GET /meus-anuncios/:id/interessados': INTERESSADOS,
    'POST /meus-anuncios/:id/acoes': () => { vendido = true; return ok({ id: MEU.id, estado: 'vendido', versao: 4 }); },
  });
  await ir(s, '/meus-anuncios');
  await s.page.getByRole('button', { name: /^Ver interessados/ }).click();
  await expect(s.page.getByText('Bruno Lima')).toBeVisible();
  await expect(s.page.locator('.interessados__lista')).toContainText('<img src=x onerror=alert(1)>Ana');
  expect(await s.page.locator('.interessados__lista img').count(), 'nome do interessado é texto, nunca HTML').toBe(0);
  await expect(s.page.locator('.interessados__lista')).not.toContainText(/@|\+55|\d{4}-\d{4}/);
  await foto(s, 'meus-interessados-390-claro');
  await s.page.getByRole('button', { name: 'Fechar' }).click();
  await s.page.getByRole('button', { name: /^Marcar como vendida/ }).click();
  await expect(s.page.getByRole('radio', { name: 'Não indicar comprador' })).toBeChecked();
  await s.page.getByRole('radio', { name: 'Bruno Lima' }).check();
  await s.page.getByLabel(/Valor da venda/).fill('abc');
  await s.page.getByRole('button', { name: 'Sim, marcar como vendida' }).click();
  await expect(s.page.getByText('Digite o valor em reais, por exemplo 120,50.')).toBeVisible();
  expect(chamadasDe(s, 'POST /meus-anuncios/:id/acoes')).toHaveLength(0);
  await foto(s, 'meus-vender-390-claro');
  await s.page.getByLabel(/Valor da venda/).fill('120,50');
  await s.page.getByRole('button', { name: 'Sim, marcar como vendida' }).click();
  await expect(s.page.getByText(/Bruno Lima vai receber um aviso para confirmar a compra/)).toBeVisible();
  expect(chamadasDe(s, 'POST /meus-anuncios/:id/acoes')[0]?.body).toEqual({ acao: 'vender', versao: 3, comprador_id: U(81), valor: 12050 });
  await limpo(s.page);
  await s.page.context().close();

  const sem = await abrir(390, 844, 'light', { 'GET /meus-anuncios': PAG([MEU]), 'GET /meus-anuncios/:id/interessados': ok({ itens: [] }), 'POST /meus-anuncios/:id/acoes': ok({ id: MEU.id, estado: 'vendido', versao: 4 }) });
  await ir(sem, '/meus-anuncios');
  await sem.page.getByRole('button', { name: /^Ver interessados/ }).click();
  await expect(sem.page.getByText(/Ninguém registrou interesse ainda/)).toBeVisible();
  await sem.page.getByRole('button', { name: 'Fechar' }).click();
  await sem.page.getByRole('button', { name: /^Marcar como vendida/ }).click();
  await sem.page.getByRole('button', { name: 'Sim, marcar como vendida' }).click();
  await expect(sem.page.getByText('Anúncio marcado como vendido. Você pode desfazer por 7 dias.')).toBeVisible();
  expect(chamadasDe(sem, 'POST /meus-anuncios/:id/acoes')[0]?.body).toEqual({ acao: 'vender', versao: 3 });
  await sem.page.context().close();

  const f = await abrir(390, 844, 'light', { 'GET /meus-anuncios': PAG([MEU]), 'GET /meus-anuncios/:id/interessados': erro(503, 'INDISPONIVEL') });
  await ir(f, '/meus-anuncios');
  await f.page.getByRole('button', { name: /^Ver interessados/ }).click();
  await expect(f.page.getByText(/fora do ar agora/)).toBeVisible();
  await f.page.context().close();
});

/* ------------------------------------------------------------ Negociações: confirmar e avaliar */
const NEG = (extra: Json = {}) => ({ id: U(901), anuncio: { codigo: '#NUM-1234', titulo: 'Moeda de 500 réis, 1908' }, papel: 'comprador', outra_parte: { id: VEND, nome: 'Colecionador Sul' }, estado: 'aguardando_confirmacao', valor_centavos: 12050, criada_em: iso(1), confirmada_em: null, avaliada: false, ...extra });

test('negociações: "Sim, comprei" e depois avaliar pelo teclado (nota 1 a 5, comentário até 300)', async () => {
  let estado: Json = NEG();
  const s = await abrir(390, 844, 'dark', {
    'GET /negociacoes': () => ok({ itens: [estado], proximo_cursor: null }),
    'POST /negociacoes/:id/confirmar': () => { estado = NEG({ estado: 'confirmada', confirmada_em: iso(0) }); return ok(estado); },
    'POST /negociacoes/:id/avaliacao': (_u, corpo) => ok({ id: U(950), nota: corpo.nota, comentario: corpo.comentario ?? null, em: iso(0) }, 201),
  });
  await ir(s, '/negociacoes');
  await expect(s.page.getByText(/Colecionador Sul.*marcou esta peça como vendida para você/)).toBeVisible();
  await s.page.getByRole('button', { name: 'Sim, comprei' }).click();
  await expect(s.page.getByText('Compra confirmada. Agora você pode avaliar o vendedor.')).toBeVisible();
  expect(chamadasDe(s, 'POST /negociacoes/:id/confirmar')).toHaveLength(1);
  await s.page.getByRole('button', { name: 'Avaliar Colecionador Sul' }).click();
  await expect(s.page.getByRole('heading', { name: 'Avaliar Colecionador Sul' })).toBeVisible();
  await s.page.getByRole('button', { name: 'Enviar avaliação' }).click();
  await expect(s.page.getByText('Escolha uma nota de 1 a 5.')).toBeVisible();
  expect(chamadasDe(s, 'POST /negociacoes/:id/avaliacao')).toHaveLength(0);
  await s.page.getByRole('radio', { name: /^1 de 5/ }).focus();
  await s.page.keyboard.press('ArrowRight');
  await s.page.keyboard.press('ArrowRight');
  await s.page.keyboard.press('ArrowRight');
  await expect(s.page.getByRole('radio', { name: /^4 de 5/ })).toBeChecked();
  await s.page.keyboard.press('Tab');
  await expect(s.page.getByLabel(/Comentário/)).toBeFocused();
  await s.page.keyboard.type('Peça igual às fotos, envio rápido.');
  await expect(s.page.getByLabel(/Comentário/)).toHaveAttribute('maxlength', '300');
  await s.page.getByRole('radio', { name: /^4 de 5/ }).focus();
  await foto(s, 'avaliar-390-escuro');
  expect(await axe(s.page)).toEqual([]);
  await s.page.getByRole('button', { name: 'Enviar avaliação' }).click();
  await expect(s.page.getByText('Avaliação enviada. Obrigado por contar como foi.')).toBeVisible();
  expect(chamadasDe(s, 'POST /negociacoes/:id/avaliacao')[0]?.body).toEqual({ nota: 4, comentario: 'Peça igual às fotos, envio rápido.' });
  await expect(s.page.getByText('Você já avaliou Colecionador Sul.')).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();
});

test('negociações: avaliação recusada, vendedor aguardando, vazio e limite', async () => {
  const s = await abrir(390, 844, 'light', {
    'GET /negociacoes': ok({ itens: [NEG({ estado: 'confirmada', confirmada_em: iso(0) }), NEG({ id: U(902), papel: 'vendedor', outra_parte: { id: U(5), nome: 'Bruno Lima' } })], proximo_cursor: null }),
    'POST /negociacoes/:id/avaliacao': erro(409, 'CONFLITO'),
  });
  await ir(s, '/negociacoes');
  await expect(s.page.getByText('Aguardando Bruno Lima confirmar a compra.')).toBeVisible();
  await s.page.getByRole('button', { name: 'Avaliar Colecionador Sul' }).click();
  await s.page.getByRole('radio', { name: /^5 de 5/ }).check({ force: true });
  await s.page.getByRole('button', { name: 'Enviar avaliação' }).click();
  await expect(s.page.getByText('Você já avaliou esta negociação. Cada parte avalia uma vez.')).toBeVisible();
  await foto(s, 'negociacoes-390-claro');
  await s.page.context().close();
  const v = await abrir(390, 844, 'light', { 'GET /negociacoes': PAG([]) });
  await ir(v, '/negociacoes');
  await expect(v.page.getByRole('heading', { name: 'Nenhuma negociação ainda' })).toBeVisible();
  await v.page.context().close();
  const e = await abrir(390, 844, 'light', { 'GET /negociacoes': erro(429, 'LIMITE_ATINGIDO', { tentar_em: iso(0, -1) }) });
  await ir(e, '/negociacoes');
  await expect(e.page.getByRole('alert')).toBeVisible();
  await e.page.context().close();
});

/* ------------------------------------------------------------ axe nos dois temas e larguras */
for (const esquema of ['light', 'dark'] as const) {
  test(`axe sem violação séria ou crítica (${esquema}) e sem rolagem horizontal em 390, 768 e 1280`, async () => {
    for (const [largura, altura] of [[390, 844], [768, 1024], [1280, 800]] as const) {
      const tema = esquema === 'dark' ? 'escuro' : 'claro';
      const conferir = async (s: Sessao, nome: string) => {
        const v = await axe(s.page);
        expect(v, `axe ${esquema} ${largura}px ${nome}: ${JSON.stringify(v)}`).toEqual([]);
        await limpo(s.page);
      };
      const d = await abrir(largura, altura, esquema, { ...DETALHE_BASE, 'POST /anuncios/:id/contato': ok(CONTATO), 'PUT /anuncios/:id/interesse': vazio204, 'GET /anuncios': PAG([cartao(1)]), 'GET /bloqueios': ok({ itens: [] }) });
      await ir(d, '/anuncio/NUM-1234');
      await conferir(d, 'detalhe');
      await d.page.getByRole('button', { name: 'Tenho interesse' }).click();
      await d.page.getByRole('button', { name: 'Ver contato' }).click();
      await conferir(d, 'confirmação do contato');
      await d.page.getByRole('button', { name: 'Mostrar o contato' }).click();
      await expect(d.page.getByRole('heading', { name: /Contato de/ })).toBeVisible();
      await conferir(d, 'contato revelado');
      if (largura === 390 || largura === 1280) await foto(d, `detalhe-contato-${largura}-${tema}`);
      await ir(d, `/perfil/${VEND}`);
      await d.page.getByRole('button', { name: /^Bloquear/ }).click();
      await conferir(d, 'perfil com bloqueio');
      await foto(d, `perfil-bloqueio-${largura}-${tema}`);
      await d.page.context().close();

      const f = await abrir(largura, altura, esquema, { 'GET /favoritos': PAG([cartao(1), cartao(2)]) });
      await ir(f, '/favoritos');
      await conferir(f, 'favoritos');
      await f.page.context().close();

      const n = await abrir(largura, altura, esquema, { 'GET /negociacoes': ok({ itens: [NEG(), NEG({ id: U(903), estado: 'confirmada', confirmada_em: iso(0) })], proximo_cursor: null }) });
      await ir(n, '/negociacoes');
      await n.page.getByRole('button', { name: 'Avaliar Colecionador Sul' }).click();
      await n.page.getByRole('radio', { name: /^3 de 5/ }).check({ force: true });
      await conferir(n, 'negociações com avaliação aberta');
      await foto(n, `negociacoes-${largura}-${tema}`);
      await n.page.context().close();

      const m = await abrir(largura, altura, esquema, { 'GET /meus-anuncios': PAG([MEU]), 'GET /meus-anuncios/:id/interessados': INTERESSADOS });
      await ir(m, '/meus-anuncios');
      await m.page.getByRole('button', { name: /^Marcar como vendida/ }).click();
      await expect(m.page.getByRole('radio', { name: 'Bruno Lima' })).toBeVisible();
      await conferir(m, 'marcar como vendida');
      await m.page.context().close();
    }
  });
}
