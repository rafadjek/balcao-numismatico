/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * L4F-b: sanções, denunciar, avisos, contestar e link da moderação, no Edge, contra a página montada (vite preview com a CSP do BFF).
 * As filas e os detalhes (o backend L4B1 ainda não existe) são simulados só aqui, em apps/web.
 * Cada decisão passa antes pelo simulador de contrato, que confere o pedido pelos esquemas congelados.
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_L4FB_DIR ?? 'D:/Temp/balcao-l4f-b/capturas';
const RAIZ = resolve(__dirname, '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');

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


type Json = Record<string, any>;
const U = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AGORA = Date.now();
const iso = (dias: number, horas = 0) => new Date(AGORA - dias * 86_400_000 - horas * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const conta = (extra: Json = {}) => ({ id: U(1), nome: 'Moderadora Alice', uf: 'SP', email: 'alice@exemplo.com.br', email_confirmado: true, estado: 'ativa', ...extra });
const sessaoDe = (papeis: string[], suspensao: Json | null = null) => ({ visitante: false, conta: conta(), suspensao, papeis, escopo: 'completo', csrf: 'csrf-de-teste-com-mais-de-20-caracteres', reautenticado_ate: null });
type Resp = { status: number; body?: unknown } | ((u: URL) => { status: number; body?: unknown }) | 'abortar';
const ok = (body: unknown, status = 200) => ({ status, body });
const erro = (status: number, codigo: string, extra: Json = {}) => ({ status, body: { erro: { codigo, mensagem: 'Erro simulado.', ...extra }, requisicao_id: U(999) } });
const VISITANTE = ok({ visitante: true });
const USUARIO = ok(sessaoDe(['usuario']));
const MODERADOR = ok(sessaoDe(['usuario', 'moderador']));

const sancao = (n: number, extra: Json = {}) => ({ id: U(500 + n), conta_id: U(600 + n), conta_nome: `Colecionador ${n}`, tipo: 'suspensao', motivo: 'fraude', inicio: iso(3), fim: iso(-4), encerrada_em: null, encerrada_motivo: null, versao: 4, ...extra });
const SANCOES = [
  sancao(1),
  sancao(2, { tipo: 'banimento', motivo: 'abuso', fim: null }),
  sancao(3, { motivo: 'informacao_enganosa', inicio: iso(30), fim: iso(20), encerrada_em: iso(20), encerrada_motivo: 'vencida' }),
];
const aviso = (n: number, lida: boolean) => ({ id: U(700 + n), tipo: 'anuncio_recusado', titulo: n === 1 ? 'Seu anúncio foi recusado' : n === 2 ? 'Denúncia analisada' : 'Bem-vindo ao Balcão', texto: n === 1 ? 'Moeda de 500 réis, 1908: faltou a foto do verso. Você pode contestar em até 30 dias.' : 'A moderação analisou o caso e o resultado já está registrado.', lida, em: iso(n, 2) });
const decisao = (n: number, extra: Json = {}) => ({ id: U(800 + n), alvo_tipo: 'anuncio', alvo_resumo: `Moeda de 500 réis, 1908 (${n})`, tipo: 'recusa', motivo: 'Fotos insuficientes', em: iso(2), contestavel_ate: iso(-28), contestada: false, ...extra });

interface Sessao { page: Page; chamadas: { chave: string; url: URL; body: any }[]; custom: Record<string, Resp> }
async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', custom: Record<string, Resp> = {}): Promise<Sessao> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const s: Sessao = { page, chamadas: [], custom };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.route('**/midia/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="#d9dce1"/></svg>' }));
  await ctx.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const caminho = u.pathname.replace(/^\/api/, '');
    const chave = `${req.method()} ${caminho.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27}/g, '/:id')}`;
    let body: any;
    try {
      body = req.postData() ? JSON.parse(req.postData() as string) : undefined;
    } catch {
      body = undefined;
    }
    s.chamadas.push({ chave, url: u, body });
    let c = s.custom[chave];
    if (typeof c === 'function') c = c(u);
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
const PERFIL = { id: U(60), nome: 'Colecionador Sul', uf: 'RS', membro_desde: '2026-03-10', negociacoes_confirmadas: 4, avaliacoes: { quantidade: 5, nota_media: 4.7 }, rotulo_reputacao: '5 avaliações' };
const listaSancoes: Resp = (u) => {
  const e = u.searchParams.get('estado');
  const itens = SANCOES.filter((i) => (e === 'ativa' ? i.encerrada_em === null : e === 'encerrada' ? i.encerrada_em !== null : true));
  return ok({ itens, proximo_cursor: null });
};

/* ------------------------------------------------------------ Link da moderação na casca */
test('link para /moderacao só aparece para moderador ou admin; suspensa vê a faixa com motivo e prazo', async () => {
  const m = await abrir(1280, 800, 'light', { 'GET /sessao': MODERADOR });
  await ir(m, '/');
  await expect(m.page.getByRole('navigation', { name: 'Principal', exact: true }).getByRole('link', { name: 'Moderação' })).toBeVisible();
  const a = await abrir(1280, 800, 'light', { 'GET /sessao': ok(sessaoDe(['usuario', 'admin'])) });
  await ir(a, '/');
  await expect(a.page.getByRole('navigation', { name: 'Principal', exact: true }).getByRole('link', { name: 'Moderação' })).toBeVisible();
  const u = await abrir(1280, 800, 'light', { 'GET /sessao': USUARIO });
  await ir(u, '/');
  await expect(u.page.getByRole('link', { name: 'Avisos' }).first()).toBeVisible();
  await expect(u.page.getByRole('link', { name: 'Moderação' })).toHaveCount(0);
  const v = await abrir(1280, 800, 'light', { 'GET /sessao': VISITANTE });
  await ir(v, '/');
  await expect(v.page.getByRole('link', { name: 'Moderação' })).toHaveCount(0);
  await expect(v.page.getByRole('link', { name: 'Entrar' }).first()).toBeVisible();
  const sus = await abrir(390, 844, 'light', { 'GET /sessao': ok(sessaoDe(['usuario'], { motivo: 'fraude', fim: iso(-5) })) });
  await ir(sus, '/avisos');
  await expect(sus.page.getByText(/Conta suspensa: Fraude\. Você volta ao normal em/)).toBeVisible();
  for (const x of [m, a, u, v, sus]) await x.page.context().close();
});

/* ------------------------------------------------------------ Sanções */
test('sanções: lista, filtro ativa/encerrada, origem do anúncio e encerrar com confirmação', async () => {
  let cheia = true;
  const s = await abrir(1280, 900, 'light', {
    'GET /sessao': MODERADOR,
    'GET /moderacao/sancoes': (u) => (cheia ? (listaSancoes as (u: URL) => { status: number; body?: unknown })(u) : ok({ itens: [], proximo_cursor: null })),
    'GET /moderacao/anuncios': ok({ itens: [], proximo_cursor: null }),
    'GET /moderacao/denuncias': ok({ itens: [], proximo_cursor: null }),
    'GET /moderacao/contestacoes': ok({ itens: [], proximo_cursor: null }),
    'POST /moderacao/sancoes/:id/encerrar': ok({ sancao_id: U(501), tipo: 'suspensao', fim: null, encerrada: true, versao: 5 }),
  });
  await ir(s, '/moderacao?aba=sancoes');
  await expect(s.page.getByRole('link', { name: /Sanções/ })).toHaveAttribute('aria-current', 'page');
  await expect(s.page.locator('.sancao-linha')).toHaveCount(3);
  await expect(s.page.locator('.sancao-linha').nth(1)).toContainText('Banimento');
  await expect(s.page.locator('.sancao-linha').nth(1)).toContainText('sem prazo');
  await expect(s.page.locator('.sancao-linha').nth(2)).toContainText('Encerrada');
  await limpo(s.page);
  expect(await axe(s.page)).toEqual([]);
  await s.page.screenshot({ path: `${CAPTURAS}/sancoes-1280-light.png` });
  await s.page.getByRole('button', { name: 'Encerradas' }).click();
  await expect(s.page.locator('.sancao-linha')).toHaveCount(1);
  expect(chamadasDe(s, 'GET /moderacao/sancoes').at(-1)?.url.searchParams.get('estado')).toBe('encerrada');
  await s.page.getByRole('button', { name: 'Ativas' }).click();
  await expect(s.page.locator('.sancao-linha')).toHaveCount(2);
  expect(chamadasDe(s, 'GET /moderacao/sancoes').at(-1)?.url.searchParams.get('estado')).toBe('ativa');
  await s.page.getByRole('button', { name: 'Encerrar a sanção de Colecionador 1' }).click();
  await s.page.getByRole('button', { name: 'Confirmar o encerramento' }).click();
  await expect(s.page.getByText('Explique o motivo em pelo menos 5 letras.')).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/sancoes/:id/encerrar')).toHaveLength(0);
  await s.page.getByLabel('Motivo do encerramento').fill('A pessoa se explicou.');
  await s.page.getByRole('button', { name: 'Confirmar o encerramento' }).click();
  await expect(s.page.getByText('Sanção encerrada. A conta volta ao normal.')).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/sancoes/:id/encerrar')[0]?.body).toEqual({ motivo: 'A pessoa se explicou.', versao: 4 });
  await s.page.context().close();

  const v = await abrir(1280, 800, 'light', { 'GET /sessao': MODERADOR, 'GET /moderacao/sancoes': ok({ itens: [], proximo_cursor: null }), 'GET /moderacao/anuncios': ok({ itens: [], proximo_cursor: null }), 'GET /moderacao/denuncias': ok({ itens: [], proximo_cursor: null }), 'GET /moderacao/contestacoes': ok({ itens: [], proximo_cursor: null }) });
  await ir(v, '/moderacao?aba=sancoes');
  await expect(v.page.getByRole('heading', { name: 'Nenhuma sanção registrada' })).toBeVisible();
  cheia = false;
  await v.page.context().close();

  const c = await abrir(1280, 800, 'light', { 'GET /sessao': MODERADOR, 'GET /moderacao/sancoes': ok(sancao(1) && { itens: [sancao(1)], proximo_cursor: null }), 'POST /moderacao/sancoes/:id/encerrar': erro(409, 'JA_DECIDIDO'), 'GET /moderacao/anuncios': ok({ itens: [], proximo_cursor: null }), 'GET /moderacao/denuncias': ok({ itens: [], proximo_cursor: null }), 'GET /moderacao/contestacoes': ok({ itens: [], proximo_cursor: null }) });
  await ir(c, '/moderacao?aba=sancoes');
  await c.page.getByRole('button', { name: /Encerrar a sanção de/ }).click();
  await c.page.getByLabel('Motivo do encerramento').fill('Foi um engano.');
  await c.page.getByRole('button', { name: 'Confirmar o encerramento' }).click();
  await expect(c.page.getByText(/Esta sanção mudou depois que você abriu a lista/).first()).toBeVisible();
  await c.page.context().close();
});

test('análise do anúncio mostra a origem (site, IA ou robô)', async () => {
  const a = { id: U(101), codigo: '#NUM-1101', estado: 'pendente', tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 500 réis', descricao: 'Boa.', preco_centavos: 4500, preco_formatado: 'R$ 45,00', quantidade: 1, replica: false, campos_dominio: { pais: 'Brasil' }, fotos: [{ id: U(201), papel: 'anverso', ordem: 0, alt: 'Frente', url_privada: `/midia/${U(201)}/g`, largura: 800, altura: 800 }], pausas_abertas: [], decisao_recente: null, versao: 3, criado_em: iso(4), atualizado_em: iso(3) };
  const s = await abrir(1280, 900, 'light', {
    'GET /sessao': MODERADOR,
    'GET /moderacao/anuncios': ok({ itens: [{ id: a.id, codigo: a.codigo, titulo: a.titulo, estado: 'pendente', enviado_em: iso(1), pausas_abertas: [] }], proximo_cursor: null }),
    'GET /moderacao/denuncias': ok({ itens: [], proximo_cursor: null }),
    'GET /moderacao/contestacoes': ok({ itens: [], proximo_cursor: null }),
    'GET /moderacao/anuncios/:id': ok({ tipo: 'anuncios', anuncio: a, origem: 'robo', dono: { id: U(51), nome: 'Vendedor 1', uf: 'MG', conta_nova: false }, historico: [], historico_preco: [], fotos_em_outras_contas: [], ia: null }),
  });
  await ir(s, `/moderacao?aba=anuncios&caso=${a.id}`);
  await expect(s.page.getByText('Robô do WhatsApp')).toBeVisible();
  await expect(s.page.getByText('Origem do anúncio')).toBeVisible();
  await s.page.context().close();
});

/* ------------------------------------------------------------ Denunciar */
test('denunciar o perfil: motivo obrigatório, envia o pedido do contrato, feedback e limite 429', async () => {
  const s = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /perfis/:id': ok(PERFIL), 'POST /denuncias': ok({ aceito: true }, 202) });
  await ir(s, `/perfil/${PERFIL.id}`);
  await s.page.getByRole('button', { name: 'Denunciar este perfil' }).click();
  await expect(s.page.getByLabel('Motivo')).toBeFocused();
  await s.page.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(s.page.getByText('Escolha o motivo da denúncia.')).toBeVisible();
  expect(chamadasDe(s, 'POST /denuncias')).toHaveLength(0);
  await s.page.getByLabel('Motivo').selectOption('abuso');
  await s.page.getByLabel(/O que aconteceu/).fill('Mandou mensagens ofensivas.');
  await s.page.screenshot({ path: `${CAPTURAS}/denunciar-390-light.png` });
  expect(await axe(s.page)).toEqual([]);
  await limpo(s.page);
  await s.page.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(s.page.getByText(/Denúncia enviada\. A moderação vai analisar/)).toBeVisible();
  expect(chamadasDe(s, 'POST /denuncias')[0]?.body).toEqual({ alvo_tipo: 'conta', alvo_id: PERFIL.id, motivo: 'abuso', texto: 'Mandou mensagens ofensivas.' });
  await s.page.context().close();

  const l = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /perfis/:id': ok(PERFIL), 'POST /denuncias': erro(429, 'LIMITE_ATINGIDO', { tentar_em: new Date(Date.now() + 120_000).toISOString() }) });
  await ir(l, `/perfil/${PERFIL.id}`);
  await l.page.getByRole('button', { name: 'Denunciar este perfil' }).click();
  await l.page.getByLabel('Motivo').selectOption('fraude');
  await l.page.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(l.page.getByText(/Muitas denúncias em pouco tempo.*Volta em/)).toBeVisible();
  await l.page.context().close();

  const d = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /perfis/:id': ok(PERFIL), 'POST /denuncias': erro(409, 'DENUNCIA_DUPLICADA') });
  await ir(d, `/perfil/${PERFIL.id}`);
  await d.page.getByRole('button', { name: 'Denunciar este perfil' }).click();
  await d.page.getByLabel('Motivo').selectOption('fraude');
  await d.page.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(d.page.getByText('Você já denunciou isto. A moderação vai analisar o caso.')).toBeVisible();
  await d.page.context().close();

  const v = await abrir(390, 844, 'light', { 'GET /sessao': VISITANTE, 'GET /perfis/:id': ok(PERFIL) });
  await ir(v, `/perfil/${PERFIL.id}`);
  await expect(v.page.getByRole('link', { name: 'Denunciar' })).toHaveAttribute('href', /\/entrar\?voltar=/);
  await v.page.context().close();

  const p = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /perfis/:id': ok({ ...PERFIL, id: U(1) }) });
  await ir(p, `/perfil/${U(1)}`);
  await expect(p.page.getByRole('button', { name: /Denunciar/ })).toHaveCount(0);
  await p.page.context().close();
});

/* ------------------------------------------------------------ Avisos */
test('avisos: lista, marcar um e todos como lidos, vazio e erro; 390 escuro sem violação', async () => {
  const s = await abrir(390, 844, 'dark', { 'GET /sessao': USUARIO, 'GET /notificacoes': ok({ itens: [aviso(1, false), aviso(2, false), aviso(3, true)], proximo_cursor: null }), 'POST /notificacoes/lidas': { status: 204 } });
  await ir(s, '/avisos');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Avisos' })).toBeVisible();
  await expect(s.page.getByText('2 avisos novos.')).toBeVisible();
  await s.page.screenshot({ path: `${CAPTURAS}/avisos-390-dark.png`, fullPage: true });
  expect(await axe(s.page)).toEqual([]);
  await limpo(s.page);
  await s.page.getByRole('button', { name: 'Marcar como lido: Seu anúncio foi recusado' }).click();
  await expect(s.page.getByText('1 aviso novo.')).toBeVisible();
  expect(chamadasDe(s, 'POST /notificacoes/lidas')[0]?.body).toEqual({ ids: [U(701)] });
  await s.page.getByRole('button', { name: 'Marcar todos como lidos' }).click();
  await expect(s.page.getByText('Todos os avisos foram lidos.')).toBeVisible();
  expect(chamadasDe(s, 'POST /notificacoes/lidas')[1]?.body).toEqual({ ids: [U(702)] });
  await s.page.context().close();

  const e = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /notificacoes': ok({ itens: [], proximo_cursor: null }) });
  await ir(e, '/avisos');
  await expect(e.page.getByRole('heading', { name: 'Nenhum aviso por enquanto' })).toBeVisible();
  expect(await axe(e.page)).toEqual([]);
  await e.page.context().close();

  const f = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /notificacoes': erro(503, 'INDISPONIVEL') });
  await ir(f, '/avisos');
  await expect(f.page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible();
  await f.page.context().close();

  const v = await abrir(390, 844, 'light', { 'GET /sessao': VISITANTE, 'GET /notificacoes': erro(401, 'NAO_AUTENTICADO') });
  await ir(v, '/avisos');
  await expect(v.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await v.page.context().close();
});

/* ------------------------------------------------------------ Contestar */
test('contestar: uma por decisão, até 30 dias, texto de 10 a 1000; abre direto pela decisão do aviso', async () => {
  const itens = [decisao(1), decisao(2, { contestada: true }), decisao(3, { contestavel_ate: iso(1) })];
  const s = await abrir(390, 844, 'light', { 'GET /sessao': USUARIO, 'GET /decisoes': ok({ itens, proximo_cursor: null }), 'POST /contestacoes': ok({ id: U(900), decisao_id: U(801), texto: 'x', estado: 'aberta', criada_em: iso(0), resultado_em: null }, 201) });
  await ir(s, '/contestacoes');
  await expect(s.page.getByRole('button', { name: /^Contestar:/ })).toHaveCount(1);
  await expect(s.page.getByText('Você já contestou. Aguarde a revisão.')).toBeVisible();
  await expect(s.page.getByText('O prazo para contestar terminou.')).toBeVisible();
  await s.page.getByRole('button', { name: /^Contestar:/ }).click();
  await expect(s.page.getByLabel('Por que a decisão está errada?')).toBeFocused();
  await s.page.getByRole('button', { name: 'Enviar contestação' }).click();
  await expect(s.page.getByText(/pelo menos 10 letras/)).toBeVisible();
  expect(chamadasDe(s, 'POST /contestacoes')).toHaveLength(0);
  await s.page.getByLabel('Por que a decisão está errada?').fill('As duas fotos estão na descrição e a peça é minha.');
  await s.page.screenshot({ path: `${CAPTURAS}/contestar-390-light.png`, fullPage: true });
  expect(await axe(s.page)).toEqual([]);
  await limpo(s.page);
  await s.page.getByRole('button', { name: 'Enviar contestação' }).click();
  await expect(s.page.getByText(/Contestação enviada/)).toBeVisible();
  expect(chamadasDe(s, 'POST /contestacoes')[0]?.body).toEqual({ decisao_id: U(801), texto: 'As duas fotos estão na descrição e a peça é minha.' });
  await expect(s.page.getByRole('button', { name: /^Contestar:/ })).toHaveCount(0);
  await s.page.context().close();

  const d = await abrir(390, 844, 'dark', { 'GET /sessao': USUARIO, 'GET /decisoes': ok({ itens, proximo_cursor: null }), 'POST /contestacoes': erro(409, 'CONTESTACAO_DUPLICADA') });
  await ir(d, `/contestacoes?decisao=${U(801)}`);
  await expect(d.page.getByLabel('Por que a decisão está errada?')).toBeFocused();
  await d.page.getByLabel('Por que a decisão está errada?').fill('Segue o verso nítido, tirado hoje.');
  await d.page.getByRole('button', { name: 'Enviar contestação' }).click();
  await expect(d.page.getByText('Você já contestou esta decisão. Aguarde a revisão.')).toBeVisible();
  expect(await axe(d.page)).toEqual([]);
  await d.page.context().close();
});

/* ------------------------------------------------------------ Larguras e temas */
test('sem rolagem horizontal em 390, 768 e 1280 e sem violação grave nos dois temas', async () => {
  for (const esquema of ['light', 'dark'] as const) {
    for (const [l, a] of [[390, 844], [768, 1024], [1280, 800]] as const) {
      const s = await abrir(l, a, esquema, {
        'GET /sessao': MODERADOR,
        'GET /notificacoes': ok({ itens: [aviso(1, false), aviso(3, true)], proximo_cursor: null }),
        'GET /decisoes': ok({ itens: [decisao(1)], proximo_cursor: null }),
        'GET /moderacao/sancoes': listaSancoes,
        'GET /moderacao/anuncios': ok({ itens: [], proximo_cursor: null }),
        'GET /moderacao/denuncias': ok({ itens: [], proximo_cursor: null }),
        'GET /moderacao/contestacoes': ok({ itens: [], proximo_cursor: null }),
        'GET /perfis/:id': ok(PERFIL),
      });
      for (const c of ['/avisos', '/contestacoes', '/moderacao?aba=sancoes', `/perfil/${PERFIL.id}`]) {
        await ir(s, c);
        await limpo(s.page);
        expect(await axe(s.page), `${c} ${l} ${esquema}`).toEqual([]);
      }
      if (l === 1280) await s.page.screenshot({ path: `${CAPTURAS}/perfil-1280-${esquema}.png` });
      await s.page.context().close();
    }
  }
});
