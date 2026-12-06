import { test, expect, chromium, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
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
  // banco efêmero próprio (parado e apagado no fim, mesmo em falha), como test:db e test:integracao
  srv = spawn(process.execPath, ['scripts/pg-efemero.ts', 'tela'], { cwd: RAIZ_REPO, stdio: ['pipe', 'pipe', 'inherit'] });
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

/* ------------------------------------------------------------------------------------------ teclado (A42) */
/**
 * Só teclado: Tab, Shift+Tab, Enter, Espaço, setas, Escape e digitação. Nenhum clique nem `fill`.
 * Em cada parada do Tab confere: foco com contorno visível (no próprio elemento ou no rótulo/opção que o envolve),
 * dentro da janela e sem nada por cima (A42: "foco visível e nunca escondido por barra fixa").
 */
interface Teclado { p: Page; nome: string; achados: string[]; paradas: number }
const emCurso = new WeakMap<Page, { n: number; ultimo: number }>();
function teclado(pp: Pessoa, achados: string[]): Teclado {
  if (!emCurso.has(pp.page)) {
    const c = { n: 0, ultimo: Date.now() };
    emCurso.set(pp.page, c);
    pp.page.on('request', () => { c.n++; c.ultimo = Date.now(); });
    const fim = () => { c.n = Math.max(0, c.n - 1); c.ultimo = Date.now(); };
    pp.page.on('requestfinished', fim);
    pp.page.on('requestfailed', fim);
  }
  return { p: pp.page, nome: pp.nome, achados, paradas: 0 };
}
/** Uma pessoa não percorre a página com Tab no meio do carregamento: espera a rede ficar quieta por 300 ms (até 5 s). */
async function quieta(p: Page): Promise<void> {
  const c = emCurso.get(p);
  for (const fim = Date.now() + 5000; c && Date.now() < fim && (c.n > 0 || Date.now() - c.ultimo < 300);) await p.waitForTimeout(50);
}

async function conferirFoco(t: Teclado): Promise<void> {
  const r = await t.p.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const desc = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`;
    // cores de foco do projeto, resolvidas no lugar do elemento (a faixa azul usa outra)
    const sonda = document.createElement('i');
    el.parentElement?.append(sonda);
    const cores = ['--foco', '--foco-na-faixa'].map((v) => { sonda.style.color = `var(${v}, transparent)`; return getComputedStyle(sonda).color; }).filter((c) => !/rgba\(.*, 0\)$|transparent/.test(c));
    sonda.remove();
    const contorno = (x: Element) => {
      const s = getComputedStyle(x);
      return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2 && cores.includes(s.outlineColor);
    };
    // só vale o contorno que vem do foco: existe com foco e some sem ele (no elemento ou num dos 3 pais).
    // Sem isso, contornos de estado (ex.: item atual da fila, 2 px na mesma cor) passariam por foco visível.
    const alvos: Element[] = [el];
    for (let a = el.parentElement, i = 0; a && i < 3; a = a.parentElement, i++) alvos.push(a);
    const assinatura = (x: Element) => { const s = getComputedStyle(x); return contorno(x) ? `${s.outlineWidth} ${s.outlineColor}` : ''; };
    const comFoco = alvos.map(assinatura);
    el.blur();
    const semFoco = alvos.map(assinatura);
    el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    if (document.activeElement !== el) return `o foco não voltou ao elemento: ${desc}`;
    const visivel = comFoco.some((c, i) => c !== '' && c !== semFoco[i]);
    if (!visivel) return `sem contorno de foco: ${desc}`;
    const c = el.getBoundingClientRect();
    if (c.width === 0 || c.height === 0) return `foco em elemento sem tamanho: ${desc}`;
    if (c.bottom <= 0 || c.top >= window.innerHeight) return `foco fora da janela (topo ${Math.round(c.top)}): ${desc}`;
    const cx = Math.min(Math.max(c.left + c.width / 2, 0), window.innerWidth - 1);
    const cy = Math.min(Math.max(c.top + Math.min(c.height, 40) / 2, 0), window.innerHeight - 1);
    const alvo = document.elementFromPoint(cx, cy);
    const dele = alvo && (alvo === el || el.contains(alvo) || (alvo instanceof HTMLLabelElement && alvo.control === el) || alvo.contains(el));
    if (!dele) return `foco coberto por ${alvo?.tagName.toLowerCase()}.${alvo?.className}: ${desc}`;
    return null;
  });
  t.paradas++;
  if (r && !t.achados.includes(`${t.nome}: ${r}`)) t.achados.push(`${t.nome}: ${r}`);
}
/** Depois de uma ação que troca a tela no lugar: o foco não pode cair no corpo da página (o Tab recomeçaria do topo). */
async function focoNaoPerdido(t: Teclado, onde: string): Promise<void> {
  await quieta(t.p);
  const r = await t.p.evaluate(() => document.activeElement && document.activeElement !== document.body);
  if (!r) t.achados.push(`${t.nome}: foco perdido no corpo da página depois de ${onde}`);
}
async function focado(alvo: Locator): Promise<boolean> {
  return alvo.evaluate((el) => el === document.activeElement).catch(() => false);
}
/** Tab (ou Shift+Tab) até o alvo receber o foco, conferindo cada parada no caminho. */
async function tabAte(t: Teclado, alvo: Locator, max = 90): Promise<void> {
  await expect(alvo).toBeAttached();
  await quieta(t.p);
  if (await focado(alvo)) return;
  for (const tecla of ['Tab', 'Shift+Tab']) {
    for (let i = 0; i < max; i++) {
      await t.p.keyboard.press(tecla);
      await conferirFoco(t);
      if (await focado(alvo)) return;
    }
  }
  throw new Error(`${t.nome}: o Tab não chega em ${alvo.toString()}`);
}
const tabEnter = async (t: Teclado, alvo: Locator) => { await tabAte(t, alvo); await t.p.keyboard.press('Enter'); };
const tabEspaco = async (t: Teclado, alvo: Locator) => { await tabAte(t, alvo); await t.p.keyboard.press('Space'); await expect(alvo).toBeChecked(); };
const tabDigitar = async (t: Teclado, alvo: Locator, texto: string) => { await tabAte(t, alvo); await t.p.keyboard.type(texto); await expect(alvo).toHaveValue(texto); };
/** Rádio: Tab entra no grupo, as setas escolhem. */
async function tabRadio(t: Teclado, alvo: Locator): Promise<void> {
  const nome = await alvo.getAttribute('name');
  const grupo = t.p.locator(`input[type="radio"][name="${nome}"]`);
  for (let i = 0; i < 90 && !(await grupo.evaluateAll((els) => els.some((el) => el === document.activeElement))); i++) {
    await t.p.keyboard.press('Tab');
    await conferirFoco(t);
  }
  for (let i = 0; i < 12 && !(await alvo.isChecked()); i++) {
    await t.p.keyboard.press('ArrowDown');
    await conferirFoco(t);
  }
  await expect(alvo).toBeChecked();
}
const escutaSeletor = new WeakSet<Page>();
/** Foto pelo botão "Da galeria" (Enter abre o seletor de arquivos do sistema). */
async function tabFoto(t: Teclado, slot: string, arquivo: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  // A interceptação do seletor liga de forma assíncrona quando alguém escuta o evento: ligada só junto com o Enter,
  // às vezes chega tarde e o navegador abre o seletor nativo (fechado sozinho sem janela). Liga antes do Tab.
  if (!escutaSeletor.has(t.p)) {
    escutaSeletor.add(t.p);
    t.p.on('filechooser', () => undefined);
  }
  await tabAte(t, t.p.locator(`.slot[data-slot="${slot}"]`).getByRole('button', { name: /Da galeria/ }));
  const [seletor] = await Promise.all([t.p.waitForEvent('filechooser', { timeout: 15_000 }), t.p.keyboard.press('Enter')]);
  await seletor.setFiles(arquivo);
  // a foto entra no quadro antes do próximo passo, como a pessoa vê
  await expect(t.p.locator(`.slot[data-slot="${slot}"]`).getByRole('button', { name: /^Remover/ })).toBeVisible();
}
async function focoNoDialogo(t: Teclado): Promise<void> {
  await expect(t.p.getByRole('dialog')).toBeVisible();
  await expect.poll(() => t.p.evaluate(() => !!document.activeElement?.closest('[role="dialog"], dialog')), { message: `${t.nome}: foco fora do diálogo aberto` }).toBe(true);
}

async function cadastrarTeclado(pp: Pessoa, achados: string[]): Promise<void> {
  const t = teclado(pp, achados);
  const p = pp.page;
  await p.goto(`${web}/`);
  await expect(p.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await p.keyboard.press('Tab');
  await expect(p.getByRole('link', { name: 'Pular para o conteúdo' })).toBeFocused();
  await tabEnter(t, p.getByRole('banner').getByRole('link', { name: 'Entrar', exact: true }));
  await expect(p).toHaveURL(/\/entrar$/);
  await tabEnter(t, p.getByRole('main').getByRole('link', { name: 'Criar conta' }));
  await expect(p).toHaveURL(/\/cadastro$/);
  await tabDigitar(t, p.getByLabel('E-mail'), pp.email);
  await tabDigitar(t, p.getByLabel('Nome de exibição'), pp.nome);
  await tabAte(t, p.getByLabel('Estado (UF)'));
  await p.keyboard.type('SP');
  await expect(p.getByLabel('Estado (UF)')).toHaveValue('SP');
  await tabEspaco(t, p.getByLabel(/Li e aceito/));
  await tabEspaco(t, p.getByLabel(/18 anos/));
  await tabEnter(t, botao(p, 'Criar conta'));
  await expect(p.getByRole('heading', { name: 'Veja o seu e-mail' })).toBeVisible();
  const { link } = await controle<{ link: string }>('caixa', { email: pp.email });
  await p.goto(link); // o link chega por e-mail
  await tabEnter(t, botao(p, 'Confirmar e continuar'));
  await expect(p.getByRole('heading', { name: 'Concluir o cadastro' })).toBeVisible();
  await tabDigitar(t, p.getByLabel('Senha nova', { exact: true }), SENHA);
  await tabEspaco(t, p.getByLabel(/Li e aceito/));
  await tabEspaco(t, p.getByLabel(/18 anos/));
  await tabEnter(t, botao(p, 'Criar minha conta'));
  await expect(p).toHaveURL(/\/conta$/);
  await expect(p.getByRole('heading', { level: 1, name: 'Sua conta' })).toBeVisible();
}

for (const largura of [1280, 390]) {
  test(`fluxo completo só pelo teclado em ${largura} (A42)`, async () => {
    const achados: string[] = [];
    const titulo = `Moeda 2000 réis teclado K${largura}`;
    await controle('canais', { modo: 'ausentes' });

    // 1. Vendedora: cadastro, contato e anúncio
    const vend = await abrir(largura, `Vendedora Teclado ${largura}`, `198.51.104.${largura % 250}`);
    await cadastrarTeclado(vend, achados);
    let t = teclado(vend, achados);
    let p = vend.page;
    await tabEnter(t, botao(p, 'Cadastrar contato'));
    await focoNaoPerdido(t, 'abrir o formulário do contato');
    await tabRadio(t, p.getByRole('radio', { name: 'E-mail' }));
    await tabDigitar(t, p.getByLabel('E-mail de contato'), `teclado-${largura}@exemplo.invalid`);
    await tabEspaco(t, p.getByRole('checkbox', { name: /Autorizo mostrar este contato/ }));
    await tabEnter(t, botao(p, 'Salvar contato'));
    await focoNoDialogo(t);
    const dlgContato = p.getByRole('dialog');
    await tabDigitar(t, dlgContato.getByLabel('Senha', { exact: true }), SENHA);
    await tabEnter(t, dlgContato.getByRole('button', { name: 'Salvar contato' }));
    await expect(p.getByText(/Contato salvo/)).toBeVisible();
    await focoNaoPerdido(t, 'salvar o contato');

    const navAnunciar = largura < 768 ? p.getByRole('navigation', { name: 'Principal no celular' }) : p.getByRole('navigation', { name: 'Sua conta', exact: true });
    await tabEnter(t, navAnunciar.getByRole('link', { name: 'Anunciar' }));
    await etapa(p, 1, 'Fotos');
    await tabFoto(t, 'anverso', { name: 'frente.png', mimeType: 'image/png', buffer: png(820, 820, [90, 160, 120]) });
    await tabFoto(t, 'reverso', { name: 'verso.png', mimeType: 'image/png', buffer: png(660, 660, [120, 160, 90]) });
    await expect(p.locator('.slot__pronta')).toHaveCount(2, { timeout: 20_000 });
    await tabEnter(t, p.getByRole('button', { name: 'Continuar' }));
    await etapa(p, 2, 'Peça');
    await tabRadio(t, p.getByRole('radio', { name: 'Moeda', exact: true }));
    await tabDigitar(t, p.getByLabel('Título'), titulo);
    await tabDigitar(t, p.getByLabel('Descrição'), 'Pátina natural, sem limpeza.');
    await tabDigitar(t, p.getByLabel('País'), 'Brasil');
    await tabDigitar(t, p.getByLabel(/^Denominação/), '2000 Réis');
    await tabRadio(t, p.getByRole('radio', { name: 'Não, é original' }));
    await tabEnter(t, p.getByRole('button', { name: 'Continuar' }));
    await etapa(p, 3, 'Preço');
    await tabRadio(t, p.getByRole('radio', { name: 'Informar o valor' }));
    await tabAte(t, p.getByLabel(/^Valor/));
    await p.keyboard.type('210,00');
    await tabEnter(t, p.getByRole('button', { name: 'Continuar' }));
    await etapa(p, 4, 'Revisar');
    await tabEspaco(t, p.getByRole('checkbox', { name: /Declaro/ }));
    await tabEnter(t, p.getByRole('button', { name: 'Enviar para análise' }));
    await expect(p.getByRole('heading', { name: 'Enviado para análise' })).toBeVisible();
    await focoNaoPerdido(t, 'enviar o anúncio');
    expect((await controle<{ estado: string }>('anuncio', { titulo })).estado).toBe('pendente');

    // 2. Moderadora aprova pelo teclado
    const mod = await abrir(largura, `Moderadora Teclado ${largura}`, `198.51.105.${largura % 250}`);
    await cadastrarTeclado(mod, achados);
    await entrarComo(mod, 'moderador');
    t = teclado(mod, achados);
    p = mod.page;
    await p.reload(); // o papel novo aparece no menu
    const navMod = largura < 768 ? p.getByRole('navigation', { name: 'Principal no celular' }) : p.getByRole('navigation', { name: 'Principal', exact: true });
    await tabEnter(t, navMod.getByRole('link', { name: 'Moderação' }));
    await tabEnter(t, p.getByRole('button', { name: new RegExp(`K${largura}`) }));
    await expect(p.getByRole('heading', { name: titulo }).first()).toBeVisible();
    for (const c of ['Fotos da peça', 'Título e descrição', 'Não é item proibido', 'Réplica está', 'Sem telefone']) await tabEspaco(t, p.getByLabel(new RegExp(`^${c}`)));
    await tabEnter(t, p.getByRole('button', { name: 'Aprovar' }));
    await expect(p.getByText(/aprovado/).first()).toBeVisible();
    await focoNaoPerdido(t, 'aprovar o anúncio');
    expect((await controle<{ estado: string }>('anuncio', { titulo })).estado).toBe('ativo');

    // 3. Compradora: busca, detalhe, fotos, contato e denúncia
    const comp = await abrir(largura, `Compradora Teclado ${largura}`, `198.51.106.${largura % 250}`);
    await cadastrarTeclado(comp, achados);
    t = teclado(comp, achados);
    p = comp.page;
    // No computador o início é o logo (o modelo não tem "Explorar" no cabeçalho).
    const linkInicio = largura < 768 ? p.getByRole('navigation', { name: 'Principal no celular' }).getByRole('link', { name: 'Explorar' }) : p.locator('header a.marca');
    await tabEnter(t, linkInicio);
    await tabDigitar(t, p.getByRole('searchbox', { name: 'Buscar peças' }), `teclado K${largura}`);
    await p.keyboard.press('Enter');
    const cartela = p.locator('.cartela', { hasText: `K${largura}` });
    await expect(cartela).toHaveCount(1);
    await tabEnter(t, cartela.getByRole('link').first());
    await expect(p.getByRole('heading', { level: 1, name: titulo })).toBeVisible();
    // abas das fotos: seta troca para o verso
    await tabAte(t, p.getByRole('tab', { selected: true }));
    await p.keyboard.press('ArrowRight');
    await expect(p.getByRole('tab', { name: 'Reverso' })).toHaveAttribute('aria-selected', 'true');
    const verContato = p.getByRole('button', { name: 'Ver contato' });
    await tabEnter(t, verContato);
    await tabEnter(t, p.getByRole('button', { name: 'Mostrar o contato' }));
    await expect(p.getByText(`teclado-${largura}@exemplo.invalid`).first()).toBeVisible();
    // o painel revelado recebe o foco (fica na página: não é janela)
    await expect(p.locator('.contato--aberto')).toBeFocused();
    await tabEnter(t, p.getByRole('button', { name: 'Denunciar este anúncio' }));
    await tabAte(t, p.getByLabel('Motivo'));
    await p.keyboard.press('ArrowDown');
    expect(await p.getByLabel('Motivo').inputValue()).not.toBe('');
    await tabDigitar(t, p.getByLabel(/O que aconteceu/), 'Foto parece de catálogo.');
    await tabEnter(t, p.getByRole('button', { name: 'Enviar denúncia' }));
    await expect(p.getByText(/Denúncia enviada/)).toBeVisible();
    await focoNaoPerdido(t, 'enviar a denúncia');
    await p.screenshot({ path: `${CAPTURAS}/41-teclado-denuncia-${largura}.png` });

    // 4. Moderadora decide a denúncia
    t = teclado(mod, achados);
    p = mod.page;
    await p.goto(`${web}/moderacao`);
    await tabEnter(t, p.getByRole('link', { name: /^Denúncias/ }).or(p.getByRole('tab', { name: /^Denúncias/ })).first());
    await tabEnter(t, p.locator('.mod-item').first());
    await expect(p.locator('.mod-texto')).toHaveText('Foto parece de catálogo.');
    await tabRadio(t, p.getByLabel('Não procede', { exact: true }));
    await tabAte(t, p.getByLabel('Motivo', { exact: true }));
    await p.keyboard.press('ArrowDown');
    await tabDigitar(t, p.getByLabel('Justificativa'), 'Foto conferida: é da própria peça.');
    await tabEnter(t, p.getByRole('button', { name: 'Registrar decisão' }));
    await expect(p.getByText('Denúncia decidida.')).toBeVisible();
    await focoNaoPerdido(t, 'decidir a denúncia');

    // 5. Vendedora pede a exclusão da conta
    t = teclado(vend, achados);
    p = vend.page;
    await p.goto(`${web}/conta`);
    await tabEnter(t, p.getByRole('main').getByRole('link', { name: /Privacidade/ }).first());
    await expect(p).toHaveURL(/\/privacidade$/);
    await tabEnter(t, p.getByRole('button', { name: 'Excluir minha conta' }).first());
    await focoNoDialogo(t);
    const dlg = p.getByRole('dialog');
    await tabDigitar(t, dlg.getByLabel('Senha', { exact: true }), SENHA);
    await tabEnter(t, dlg.getByRole('button', { name: 'Excluir minha conta' }));
    await expect(p.getByText(/Exclusão agendada para \d{2}\/\d{2}\/\d{4}\./)).toBeVisible();
    // o foco vai para "Cancelar a exclusão" (o botão "Excluir" sumiu)
    await expect(p.getByRole('button', { name: 'Cancelar a exclusão' })).toBeFocused();
    await conferirFoco(t);
    await p.screenshot({ path: `${CAPTURAS}/40-teclado-exclusao-${largura}.png` });

    // A conferência pega falhas plantadas: foco sem contorno e foco coberto por uma barra fixa
    const prova: string[] = [];
    const tp = teclado(comp, prova);
    await comp.page.goto(`${web}/`);
    await expect(comp.page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await quieta(comp.page);
    // a CSP da página recusa <style> injetado; o CSSOM pelo script vale
    await comp.page.keyboard.press('Tab');
    await comp.page.keyboard.press('Tab');
    expect(await comp.page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    await comp.page.evaluate(() => (document.activeElement as HTMLElement).style.setProperty('outline', 'none', 'important'));
    await conferirFoco(tp);
    expect(prova.join(), 'falha plantada: sem contorno').toContain('sem contorno de foco');
    prova.length = 0;
    // contorno de estado na cor de foco, que não vem do foco (como o item atual da fila): não conta como foco visível
    await comp.page.keyboard.press('Tab');
    await comp.page.evaluate(() => (document.activeElement as HTMLElement).style.setProperty('outline', '3px solid var(--foco)', 'important'));
    await conferirFoco(tp);
    expect(prova.join(), 'falha plantada: contorno de estado').toContain('sem contorno de foco');
    prova.length = 0;
    await comp.page.evaluate(() => {
      const barra = document.createElement('div');
      barra.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:transparent';
      document.body.append(barra);
    });
    await comp.page.keyboard.press('Tab');
    await conferirFoco(tp);
    expect(prova.join(), 'falha plantada: coberto').toContain('foco coberto');

    for (const pp of [vend, mod, comp]) {
      expect(pp.erros.filter((e) => !/status of 4\d\d/.test(e)), pp.nome).toEqual([]);
      await pp.ctx.close();
    }
    expect(achados).toEqual([]);
  });
}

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
