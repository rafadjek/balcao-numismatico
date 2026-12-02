import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

/**
 * L8 (A48, A14, A42): o fluxo inteiro no Edge contra o servidor REAL (banco local, BFF em HTTP; só Auth, Storage e o
 * processador de fotos são simulados). Nada é simulado dentro da página.
 * Cadastro → anúncio → moderação → busca → contato → denúncia → exclusão, em 390 (canais externos fora do ar)
 * e em 1280 (canais externos ausentes). O título leva `<img onerror>` e precisa aparecer como texto em toda parte.
 */
const CAPTURAS = process.env.CAPTURAS_L8_DIR ?? 'D:/Temp/balcao-l8/capturas';
const RAIZ_REPO = resolve(__dirname, '..', '..', '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');
const SENHA = 'uma frase longa e boa';
const XSS = '<img src=x onerror="window.__xss=1">';

let srv: ChildProcess;
let web = '';
let ctl = '';
let navegador: Browser;

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

test.beforeAll(async () => {
  test.setTimeout(240_000);
  mkdirSync(CAPTURAS, { recursive: true });
  srv = spawn(process.execPath, ['tests/integracao/bff/servidor-completo.ts'], { cwd: RAIZ_REPO, stdio: ['pipe', 'pipe', 'inherit'] });
  const end = await new Promise<{ web: string; controle: string }>((ok, falha) => {
    const t = setTimeout(() => falha(new Error('servidor completo não subiu')), 200_000);
    srv.stdout?.on('data', (b: Buffer) => {
      const m = /\{"web":"[^"]+","controle":"[^"]+"\}/.exec(b.toString());
      if (m) {
        clearTimeout(t);
        ok(JSON.parse(m[0]) as { web: string; controle: string });
      }
    });
    srv.on('exit', (c) => falha(new Error(`servidor completo saiu (${c})`)));
  });
  web = end.web;
  ctl = end.controle;
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  if (srv && srv.exitCode === null) {
    const fim = new Promise((ok) => srv.on('exit', ok));
    srv.stdin?.end();
    await Promise.race([fim, new Promise((ok) => setTimeout(ok, 60_000))]);
  }
});

const controle = async <T = Record<string, unknown>>(acao: string, dados: Record<string, string> = {}): Promise<T> => {
  const r = await fetch(`${ctl}/__teste/${acao}`, { method: 'POST', body: JSON.stringify(dados) });
  const j = (await r.json()) as T;
  if (r.status !== 200) throw new Error(`${acao}: ${JSON.stringify(j)}`);
  return j;
};

/* --------------------------------------------------------------------------------------------- apoio */
interface Pessoa { nome: string; email: string; page: Page; ctx: BrowserContext; erros: string[] }
let seq = 0;
async function abrir(largura: number, nome: string, ip: string): Promise<Pessoa> {
  const ctx = await navegador.newContext({
    viewport: { width: largura, height: largura < 600 ? 844 : 900 }, locale: 'pt-BR', colorScheme: 'light', ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'x-ip-teste': ip }
  });
  const page = await ctx.newPage();
  const erros: string[] = [];
  page.on('pageerror', (e) => erros.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') erros.push(m.text()); });
  page.on('dialog', (d) => { erros.push(`diálogo inesperado: ${d.message()}`); void d.dismiss(); });
  return { nome, email: `pessoa-${Date.now().toString(36)}-${++seq}@exemplo.invalid`, page, ctx, erros };
}
const botao = (p: Page, nome: string) => p.getByRole('button', { name: nome, exact: true });

async function semXss(p: Page): Promise<void> {
  expect(await p.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(await p.locator('img[src="x"]').count()).toBe(0);
}
async function semRolagemLateral(p: Page): Promise<void> {
  expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
async function axe(p: Page): Promise<string[]> {
  // mede com as transições de cor já terminadas (um botão no meio da transição não é o estado real)
  await p.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await p.evaluate(axeFonte);
  const v = await p.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: unknown[]; failureSummary?: string }> }> }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    });
    return r.violations.map((x) => ({ id: x.id, impacto: x.impact, alvos: x.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.failureSummary?.split(String.fromCharCode(10)).slice(1).join(' ') ?? ''}`) }));
  });
  return v.filter((x) => x.impacto === 'serious' || x.impacto === 'critical').map((x) => `${x.id}: ${x.alvos.join(' | ')}`);
}
async function captura(p: Pessoa, nome: string, largura: number): Promise<void> {
  await p.page.screenshot({ path: `${CAPTURAS}/${nome}-${largura}.png`, fullPage: true });
}

/** Cadastro inteiro pela tela: formulário → link do e-mail → concluir com senha. */
async function cadastrar(pp: Pessoa, largura: number, capturar = false): Promise<void> {
  const p = pp.page;
  await p.goto(`${web}/cadastro`);
  await p.getByLabel('E-mail').fill(pp.email);
  await p.getByLabel('Nome de exibição').fill(pp.nome);
  await p.getByLabel('Estado (UF)').selectOption('SP');
  await p.getByLabel(/Li e aceito/).check();
  await p.getByLabel(/18 anos/).check();
  await botao(p, 'Criar conta').click();
  await expect(p.getByRole('heading', { name: 'Veja o seu e-mail' })).toBeVisible();
  if (capturar) await captura(pp, '01-cadastro-enviado', largura);
  const { link } = await controle<{ link: string }>('caixa', { email: pp.email });
  expect(link).toContain('/confirmar#th=');
  await p.goto(link);
  await botao(p, 'Confirmar e continuar').click();
  await expect(p.getByRole('heading', { name: 'Concluir o cadastro' })).toBeVisible();
  await p.getByLabel('Senha nova', { exact: true }).fill(SENHA);
  await p.getByLabel(/Li e aceito/).check();
  await p.getByLabel(/18 anos/).check();
  await botao(p, 'Criar minha conta').click();
  await expect(p).toHaveURL(/\/conta$/);
  await expect(p.getByRole('heading', { level: 1, name: 'Sua conta' })).toBeVisible();
}

const continuar = (p: Page) => p.getByRole('button', { name: 'Continuar' }).click();
const etapa = (p: Page, n: number, nome: string) => expect(p.getByText(`Etapa ${n} de 4: ${nome}`)).toBeVisible();
const marcarTudo = async (p: Page) => {
  for (const t of ['Fotos da peça', 'Título e descrição', 'Não é item proibido', 'Réplica está', 'Sem telefone']) await p.getByLabel(new RegExp(`^${t}`)).check();
};
async function entrarComo(pp: Pessoa, papel: 'moderador' | 'admin'): Promise<void> {
  await controle('papel', { nome: pp.nome, papel });
}
/** Confere a página: sem XSS, sem rolagem lateral, axe sem violação séria; captura opcional. */
async function conferir(pp: Pessoa, nome: string, largura: number, achados: string[]): Promise<void> {
  await semXss(pp.page);
  await semRolagemLateral(pp.page);
  const v = await axe(pp.page);
  if (v.length) achados.push(`${nome}: ${v.join(', ')}`);
  await captura(pp, nome, largura);
}

for (const [largura, canais, cor] of [[390, 'fora_do_ar', [185, 140, 60]], [1280, 'ausentes', [120, 150, 190]]] as const) {
  test(`fluxo completo em ${largura} com canais externos ${canais.replace(/_/g, ' ')}`, async () => {
    const axeAchados: string[] = [];
    const titulo = `Moeda 1000 réis prata L${largura} ${XSS}`;
    await controle('canais', { modo: canais });

    // 1. Cadastro da vendedora e o contato para compradores (C1: e-mail)
    const vend = await abrir(largura, `Vendedora ${largura}`, `198.51.100.${largura % 250}`);
    await cadastrar(vend, largura, true);
    await conferir(vend, '02-conta', largura, axeAchados);
    let p = vend.page;
    await botao(p, 'Cadastrar contato').click();
    await p.getByRole('radio', { name: 'E-mail' }).check();
    await p.getByLabel('E-mail de contato').fill(`vendas-${largura}@exemplo.invalid`);
    await p.getByText(/Autorizo mostrar este contato/).click();
    await botao(p, 'Salvar contato').click();
    const dlgContato = p.getByRole('dialog');
    await dlgContato.getByLabel('Senha', { exact: true }).fill(SENHA);
    await dlgContato.getByRole('button', { name: 'Salvar contato' }).click();
    await expect(p.getByText(/Contato salvo/)).toBeVisible();

    // 2. Anúncio com <img onerror> no título
    await p.goto(`${web}/anunciar`);
    await etapa(p, 1, 'Fotos');
    await p.locator('input[data-slot="anverso-arquivo"]').setInputFiles({ name: 'frente.png', mimeType: 'image/png', buffer: png(900, 900, [...cor]) });
    await p.locator('input[data-slot="reverso-arquivo"]').setInputFiles({ name: 'verso.png', mimeType: 'image/png', buffer: png(700, 700, [cor[2], cor[1], cor[0]]) });
    await expect(p.locator('.slot__pronta')).toHaveCount(2, { timeout: 20_000 });
    await continuar(p);
    await etapa(p, 2, 'Peça');
    await p.getByRole('radio', { name: 'Moeda', exact: true }).check();
    await p.getByLabel('Título').fill(titulo);
    await p.getByLabel('Descrição').fill(`Pátina natural e leves marcas de uso. ${XSS} Sem limpeza.`);
    await p.getByLabel('País').fill('Brasil');
    await p.getByLabel(/^Denominação/).fill('1000 Réis');
    await p.getByLabel('Material').fill('Prata');
    await p.getByRole('radio', { name: 'Não, é original' }).check();
    await continuar(p);
    await etapa(p, 3, 'Preço');
    await p.getByRole('radio', { name: 'Informar o valor' }).check();
    await p.getByLabel(/^Valor/).fill('125,00');
    await continuar(p);
    await etapa(p, 4, 'Revisar');
    await p.getByRole('checkbox', { name: /Declaro/ }).check();
    await conferir(vend, '03-anunciar-revisar', largura, axeAchados);
    await p.getByRole('button', { name: 'Enviar para análise' }).click();
    await expect(p.getByRole('heading', { name: 'Enviado para análise' })).toBeVisible();
    expect((await controle<{ estado: string }>('anuncio', { titulo })).estado).toBe('pendente');

    // 3. Moderação aprova (o título aparece como texto na fila e no caso)
    const mod = await abrir(largura, `Moderadora ${largura}`, `198.51.101.${largura % 250}`);
    await cadastrar(mod, largura);
    await entrarComo(mod, 'moderador');
    await entrarComo(mod, 'admin');
    p = mod.page;
    await p.goto(`${web}/moderacao`);
    const caso = p.getByRole('button', { name: new RegExp(`L${largura}`) });
    await expect(caso).toBeVisible();
    await expect(caso).toContainText(XSS);
    await conferir(mod, '04-moderacao-fila', largura, axeAchados);
    await caso.click();
    await expect(p.getByRole('heading', { name: titulo }).first()).toBeVisible();
    for (const r of ['País', 'Denominação', 'Material']) await expect(p.locator('.mod-detalhe dt', { hasText: r }).first()).toBeVisible();
    // fotos reais (medidas do servidor): principal e miniaturas quadradas, nada esticado
    for (const img of await p.locator('.mod-foto img, .mod-miniatura img').all()) {
      const c = await img.boundingBox();
      expect(c && Math.abs(c.width - c.height) <= 2, `foto ${JSON.stringify(c)}`).toBe(true);
    }
    await marcarTudo(p);
    await conferir(mod, '05-moderacao-caso', largura, axeAchados);
    await p.getByRole('button', { name: 'Aprovar' }).click();
    await expect(p.getByText(/aprovado/).first()).toBeVisible();
    expect((await controle<{ estado: string }>('anuncio', { titulo })).estado).toBe('ativo');

    // 4. Compradora: busca, detalhe, contato e denúncia
    const comp = await abrir(largura, `Compradora ${largura}`, `198.51.102.${largura % 250}`);
    await cadastrar(comp, largura);
    p = comp.page;
    await p.goto(`${web}/`);
    await p.getByRole('searchbox', { name: 'Buscar peças' }).fill(`prata L${largura}`);
    await p.getByRole('button', { name: 'Buscar', exact: true }).click();
    const cartela = p.locator('.cartela', { hasText: `L${largura}` });
    await expect(cartela).toHaveCount(1);
    await expect(cartela).toContainText(XSS);
    await conferir(comp, '06-busca', largura, axeAchados);
    await cartela.getByRole('link').first().click();
    await expect(p.getByRole('heading', { level: 1, name: titulo })).toBeVisible();
    await expect(p.getByText(XSS).first()).toBeVisible();
    await conferir(comp, '07-detalhe', largura, axeAchados);
    await p.getByRole('button', { name: 'Ver contato' }).click();
    await p.getByRole('button', { name: 'Mostrar o contato' }).click();
    await expect(p.getByRole('heading', { name: `Contato de Vendedora ${largura}` })).toBeVisible();
    await expect(p.getByText(`vendas-${largura}@exemplo.invalid`).first()).toBeVisible();
    await conferir(comp, '08-contato', largura, axeAchados);
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Denunciar este anúncio' }).click();
    await p.getByLabel('Motivo').selectOption({ index: 1 });
    await p.getByLabel(/O que aconteceu/).fill(`A foto parece tirada de um catálogo. ${XSS}`);
    await p.getByRole('button', { name: 'Enviar denúncia' }).click();
    await expect(p.getByText(/Denúncia enviada/)).toBeVisible();

    // 5. Moderação decide a denúncia
    p = mod.page;
    await p.goto(`${web}/moderacao?aba=denuncias`);
    // a fila de denúncias mostra só motivo e data (contrato); a anterior já foi decidida
    const den = p.locator('.mod-item');
    await expect(den).toHaveCount(1);
    await den.click();
    await expect(p.locator('.mod-texto')).toHaveText(`A foto parece tirada de um catálogo. ${XSS}`);
    await conferir(mod, '09-moderacao-denuncia', largura, axeAchados);
    await p.getByLabel('Não procede', { exact: true }).check();
    await p.getByLabel('Motivo', { exact: true }).selectOption({ index: 1 });
    await p.getByLabel('Justificativa').fill('Foto conferida: é da própria peça.');
    await p.getByRole('button', { name: 'Registrar decisão' }).click();
    await expect(p.getByText('Denúncia decidida.')).toBeVisible();

    // 6. Painel do admin: canais externos sem quebrar a tela (A47)
    await p.goto(`${web}/admin`);
    await expect(p.locator('.selo-canal').first()).toBeVisible();
    const selos = await p.locator('.selo-canal').allInnerTexts();
    // A47: fora do ar = degradado; sem credencial = "Aguardando credencial". Nunca verde.
    for (const nome of ['WhatsApp', 'Identificação por foto (IA)', 'Facebook']) {
      expect(selos, nome).toContain(`${nome}: ${canais === 'fora_do_ar' ? 'Degradado' : 'Aguardando credencial'}`);
    }
    await conferir(mod, '10-admin', largura, axeAchados);

    // 7. A vendedora exclui a conta; o tick termina o serviço e o anúncio some
    p = vend.page;
    await p.goto(`${web}/privacidade`);
    await p.getByRole('button', { name: 'Excluir minha conta' }).first().click();
    const dlg = p.getByRole('dialog');
    await dlg.getByLabel('Senha', { exact: true }).fill(SENHA);
    await dlg.getByRole('button', { name: 'Excluir minha conta' }).click();
    await expect(p.getByText(/Exclusão agendada para \d{2}\/\d{2}\/\d{4}\./)).toBeVisible();
    await conferir(vend, '11-exclusao-agendada', largura, axeAchados);
    expect(await controle('excluir', { nome: vend.nome })).toEqual({ pedido: 'concluido', conta: 'excluida' });
    await p.goto(`${web}/conta`);
    await expect(p.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
    await p.goto(`${web}/entrar`);
    await p.getByLabel('E-mail').fill(vend.email);
    await p.getByLabel('Senha', { exact: true }).fill(SENHA);
    await botao(p, 'Entrar').click();
    await expect(p.getByRole('alert')).toBeVisible();
    await comp.page.reload();
    await expect(comp.page.getByRole('heading', { level: 1, name: 'Este anúncio não está disponível' })).toBeVisible();

    for (const pp of [vend, mod, comp]) {
      expect(pp.erros.filter((e) => !/status of 4\d\d/.test(e)), pp.nome).toEqual([]);
      await pp.ctx.close();
    }
    expect(axeAchados).toEqual([]);
  });
}

async function entrarPelaTela(pp: Pessoa): Promise<void> {
  const p = pp.page;
  await p.goto(`${web}/entrar`);
  await p.getByLabel('E-mail').fill(pp.email);
  await p.getByLabel('Senha', { exact: true }).fill(SENHA);
  await botao(p, 'Entrar').click();
  await expect(p).toHaveURL(/\/conta$/);
}
/** Anúncio enviado pela tela, já na fila da moderação. */
async function anuncioPendente(vend: Pessoa, titulo: string, cor: [number, number, number]): Promise<void> {
  const p = vend.page;
  await p.goto(`${web}/anunciar`);
  await p.locator('input[data-slot="anverso-arquivo"]').setInputFiles({ name: 'frente.png', mimeType: 'image/png', buffer: png(800, 800, cor) });
  await p.locator('input[data-slot="reverso-arquivo"]').setInputFiles({ name: 'verso.png', mimeType: 'image/png', buffer: png(640, 640, [cor[2], cor[0], cor[1]]) });
  await expect(p.locator('.slot__pronta')).toHaveCount(2, { timeout: 20_000 });
  await continuar(p);
  await p.getByRole('radio', { name: 'Moeda', exact: true }).check();
  await p.getByLabel('Título').fill(titulo);
  await p.getByLabel('Descrição').fill('Peça com pátina escura e marcas de circulação leves.');
  await p.getByLabel('País').fill('Brasil');
  await p.getByLabel(/^Denominação/).fill('500 Réis');
  await p.getByRole('radio', { name: 'Não, é original' }).check();
  await continuar(p);
  await p.getByRole('radio', { name: 'Informar o valor' }).check();
  await p.getByLabel(/^Valor/).fill('80,00');
  await continuar(p);
  await p.getByRole('checkbox', { name: /Declaro/ }).check();
  await p.getByRole('button', { name: 'Enviar para análise' }).click();
  await expect(p.getByRole('heading', { name: 'Enviado para análise' })).toBeVisible();
}
/** O elemento está visível e não fica por baixo de uma barra fixa (o ponto central é dele). */
async function naoEscondido(p: Page, l: ReturnType<Page['getByRole']>): Promise<void> {
  await l.focus();
  const r = await l.evaluate((el) => {
    const c = el.getBoundingClientRect();
    const alvo = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
    const ok = c.height > 0 && c.top >= 0 && c.bottom <= window.innerHeight && (alvo === el || el.contains(alvo));
    return ok ? 'ok' : `topo ${Math.round(c.top)} base ${Math.round(c.bottom)} janela ${window.innerHeight} coberto por ${alvo?.tagName}.${alvo?.className}`;
  });
  expect(r, await l.getAttribute('aria-label') ?? '').toBe('ok');
}

test('moderação em 360, 390 e 768 e as telas do M1 com zoom de 200% (A08, A42)', async () => {
  const achados: string[] = [];
  const vend = await abrir(1280, 'Vendedora Zoom', '198.51.103.10');
  await cadastrar(vend, 1280);
  await anuncioPendente(vend, 'Moeda 500 réis 1936 para conferir a moderação', [150, 110, 70]);
  const mod = await abrir(1280, 'Moderadora Zoom', '198.51.103.11');
  await cadastrar(mod, 1280);
  await entrarComo(mod, 'moderador');
  await mod.ctx.close();

  // Moderação nas larguras do celular e do tablet
  for (const largura of [360, 390, 768]) {
    const m = await abrir(largura, mod.nome, '198.51.103.11');
    m.email = mod.email;
    await entrarPelaTela(m);
    const p = m.page;
    await p.goto(`${web}/moderacao`);
    await expect(p.locator('.mod-item').first()).toBeVisible();
    await conferir(m, '20-moderacao-fila', largura, achados);
    await p.screenshot({ path: `${CAPTURAS}/20-moderacao-fila-tela-${largura}.png` });
    await p.locator('.mod-item').first().click();
    await expect(p.getByRole('heading', { name: /Moeda 500 réis 1936/ }).first()).toBeVisible();
    await conferir(m, '21-moderacao-caso', largura, achados);
    await p.screenshot({ path: `${CAPTURAS}/21-moderacao-caso-tela-${largura}.png` });
    await naoEscondido(p, p.getByRole('button', { name: /^Verso, foto 2/ }));
    await naoEscondido(p, p.getByRole('button', { name: 'Aprovar' }));
    await naoEscondido(p, p.getByRole('button', { name: 'Recusar…' }));
    await p.goto(`${web}/moderacao?aba=denuncias`);
    await conferir(m, '22-moderacao-denuncias', largura, achados);
    expect(m.erros.filter((e) => !/status of 4\d\d/.test(e))).toEqual([]);
    await m.ctx.close();
  }

  // Barra fixa no desktop: a reserva de rolamento vale também quando a aba Sanções vem antes (a seção do caso remonta)
  {
    const m = await abrir(1280, mod.nome, '198.51.103.11');
    m.email = mod.email;
    await entrarPelaTela(m);
    const p = m.page;
    const reserva = () => p.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--reserva-mod-barra')) || 0);
    await p.goto(`${web}/moderacao?aba=sancoes`);
    await p.getByRole('link', { name: /^Anúncios/ }).or(p.getByRole('tab', { name: /^Anúncios/ })).first().click();
    await p.locator('.mod-item').first().click();
    await expect(p.locator('.mod-barra')).toBeVisible();
    await expect.poll(reserva).toBeGreaterThan(100);
    await naoEscondido(p, p.getByRole('button', { name: /^Verso, foto 2/ }));
    await p.getByRole('link', { name: /^Sanções/ }).or(p.getByRole('tab', { name: /^Sanções/ })).first().click();
    await p.getByRole('link', { name: /^Anúncios/ }).or(p.getByRole('tab', { name: /^Anúncios/ })).first().click();
    await p.locator('.mod-item').first().click();
    await expect.poll(reserva).toBeGreaterThan(100);
    await m.ctx.close();
  }

  // Zoom de 200% num monitor de 1280 x 900 = 640 x 450 px de CSS com densidade 2
  const ctx = await navegador.newContext({ viewport: { width: 640, height: 450 }, deviceScaleFactor: 2, locale: 'pt-BR', ignoreHTTPSErrors: true, extraHTTPHeaders: { 'x-ip-teste': '198.51.103.12' } });
  const z: Pessoa = { nome: 'Compradora Zoom', email: `zoom-${Date.now().toString(36)}@exemplo.invalid`, page: await ctx.newPage(), ctx, erros: [] };
  z.page.on('pageerror', (e) => z.erros.push(String(e)));
  await cadastrar(z, 640);
  const p = z.page;
  for (const [nome, caminho] of [['30-zoom-inicio', '/'], ['31-zoom-conta', '/conta'], ['32-zoom-anunciar', '/anunciar'], ['33-zoom-privacidade', '/privacidade'], ['34-zoom-entrar', '/termos']] as const) {
    await p.goto(`${web}${caminho}`);
    await expect(p.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await conferir(z, nome, 640, achados);
    await p.screenshot({ path: `${CAPTURAS}/${nome}-tela-640x2.png` });
  }
  // a busca continua inteira e o botão principal da página de anúncio não some atrás da barra
  await p.goto(`${web}/`);
  const busca = p.getByRole('searchbox', { name: 'Buscar peças' });
  const caixa = await busca.boundingBox();
  expect(caixa && caixa.x >= 0 && caixa.x + caixa.width <= 640).toBe(true);
  await p.goto(`${web}/anunciar`);
  await naoEscondido(p, p.getByRole('button', { name: 'Continuar' }));
  // moderação com zoom de 200%: a decisão fica no fim do caso, sem cobrir o conteúdo
  const zm = await ctx.newPage();
  const ctxMod = await navegador.newContext({ viewport: { width: 640, height: 450 }, deviceScaleFactor: 2, locale: 'pt-BR', ignoreHTTPSErrors: true, extraHTTPHeaders: { 'x-ip-teste': '198.51.103.11' } });
  await zm.close();
  const m: Pessoa = { nome: mod.nome, email: mod.email, page: await ctxMod.newPage(), ctx: ctxMod, erros: [] };
  await entrarPelaTela(m);
  await m.page.goto(`${web}/moderacao`);
  await m.page.locator('.mod-item').first().click();
  await expect(m.page.getByRole('heading', { name: /Moeda 500 réis 1936/ }).first()).toBeVisible();
  await conferir(m, '35-zoom-moderacao-caso', 640, achados);
  await m.page.screenshot({ path: `${CAPTURAS}/35-zoom-moderacao-caso-tela-640x2.png` });
  await naoEscondido(m.page, m.page.getByRole('button', { name: /^Verso, foto 2/ }));
  await naoEscondido(m.page, m.page.getByRole('button', { name: 'Aprovar' }));
  await ctxMod.close();
  expect(z.erros).toEqual([]);
  await ctx.close();
  expect(achados).toEqual([]);
});

/* PNG de verdade (um disco colorido sobre fundo cinza); a cor muda por anúncio para o pHash não juntar fotos. */
function bloco(tipo: string, dados: Buffer): Buffer {
  const t = Buffer.from(tipo, 'latin1');
  const tam = Buffer.alloc(4);
  tam.writeUInt32BE(dados.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, dados])));
  return Buffer.concat([tam, t, dados, crc]);
}
function crc32(b: Buffer): number {
  let c = ~0;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function png(w: number, h: number, cor: [number, number, number]): Buffer {
  const linha = 1 + w * 3;
  const cru = Buffer.alloc(linha * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const dentro = dx * dx + dy * dy < (Math.min(w, h) * 0.38) ** 2;
      const o = y * linha + 1 + x * 3;
      cru[o] = dentro ? cor[0] : 217;
      cru[o + 1] = dentro ? cor[1] : 220;
      cru[o + 2] = dentro ? cor[2] : 225;
    }
  }
  const cab = Buffer.alloc(13);
  cab.writeUInt32BE(w, 0);
  cab.writeUInt32BE(h, 4);
  cab[8] = 8;
  cab[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', cab), bloco('IDAT', deflateSync(cru)), bloco('IEND', Buffer.alloc(0))]);
}
