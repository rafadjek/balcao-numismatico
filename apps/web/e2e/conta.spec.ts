import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/** Telas de conta (L2F-b) contra o simulador de contrato (127.0.0.1). Nada de BFF, banco ou rede externa. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_B_DIR ?? 'D:/Temp/balcao-l2f-b/capturas';
const RAIZ = resolve(__dirname, '..');
const RAIZ_REPO = resolve(RAIZ, '..', '..');
const FRAG = '/confirmar#th=abcdef0123456789abcdef&tipo=convite';
const CONFIRMADO = { escopo: 'cadastro', expira_em: '2026-12-02T03:00:00Z', revisao: { nome: 'Maria Silva', uf: 'SP' }, versoes_vigentes: { termos: '2026-12-01', privacidade: '2026-12-01' } };
const CONTA = { id: 'a0000000-0000-4000-8000-000000000001', nome: 'Maria Silva', uf: 'SP', email: 'maria@exemplo.com.br', email_confirmado: true, estado: 'ativa', cidade: 'Campinas', criada_em: '2026-12-01T15:00:00Z', contato: { tipo: 'telefone', mascarado: '+55 ******* 1234' }, suspensao: null };
const SEM_CONTATO = { ...CONTA, contato: null };
const erroApi = (codigo: string, mensagem: string) => ({ erro: { codigo, mensagem }, requisicao_id: 'a0000000-0000-4000-8000-0000000000bb' });

let sim: ChildProcess;
let urlSim = '';
let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  // Simulador em processo à parte (porta livre, só 127.0.0.1). O pacote de produção já foi compilado por `npm run build`.
  sim = spawn(process.execPath, ['tests/simuladores/contrato/servidor.ts', '--porta', '0', '--encerrar-ao-fechar-stdin', '--vida-max-s', '900'], { cwd: RAIZ_REPO, stdio: ['pipe', 'pipe', 'inherit'] });
  urlSim = await new Promise<string>((ok, falha) => {
    const t = setTimeout(() => falha(new Error('simulador não subiu')), 20_000);
    sim.stdout?.on('data', (b: Buffer) => {
      const m = /"escutando":"([^"]+)"/.exec(b.toString());
      if (m?.[1]) {
        clearTimeout(t);
        ok(m[1]);
      }
    });
  });
  expect(urlSim.startsWith('http://127.0.0.1:')).toBe(true);
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4176, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
  sim?.stdin?.end();
  sim?.kill();
});

type Resp = { status: number; body?: unknown } | 'abortar';
interface Plano {
  erros?: Record<string, string>; // 'POST /auth/login' -> código declarado na rota (X-Simular-Erro)
  custom?: Record<string, Resp>;
  atraso?: Record<string, number>;
}
interface Sessao {
  page: Page;
  chamadas: string[];
  plano: Plano;
}

async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', plano: Plano = {}): Promise<Sessao> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const chamadas: string[] = [];
  const sessao: Sessao = { page, chamadas, plano };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const chave = `${req.method()} ${u.pathname.replace(/^\/api/, '')}`;
    chamadas.push(chave);
    const espera = sessao.plano.atraso?.[chave];
    if (espera) await new Promise((r) => setTimeout(r, espera));
    const c = sessao.plano.custom?.[chave];
    if (c === 'abortar') return route.abort('failed');
    if (c) return route.fulfill({ status: c.status, contentType: 'application/json', body: c.body === undefined ? '' : JSON.stringify(c.body) });
    const cab = { ...req.headers() };
    const codigo = sessao.plano.erros?.[chave];
    if (codigo) cab['x-simular-erro'] = codigo;
    try {
      const resp = await route.fetch({ url: `${urlSim}${u.pathname}${u.search}`, headers: cab });
      return await route.fulfill({ response: resp });
    } catch {
      return; // a página fechou com a chamada em andamento
    }
  });
  return sessao;
}

async function ir(s: Sessao, caminho: string) {
  await s.page.goto(urlWeb + caminho);
  await s.page.waitForLoadState('networkidle');
  await s.page.evaluate(() => document.fonts.ready);
}

async function limpo(page: Page) {
  const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  const lateral = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const armazenado = await page.evaluate(() => ({ l: localStorage.length, s: sessionStorage.length }));
  expect(csp, 'violações de CSP').toEqual([]);
  expect(lateral, 'rolagem horizontal').toBeLessThanOrEqual(0);
  expect(armazenado, 'nada em localStorage/sessionStorage').toEqual({ l: 0, s: 0 });
}

const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');
async function axe(page: Page): Promise<{ id: string; impacto: string | null; alvos: string[] }[]> {
  await page.evaluate(axeFonte);
  return page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: unknown[] }[] }[] }> } }).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    });
    return r.violations.map((v) => ({ id: v.id, impacto: v.impact, alvos: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  });
}

const focado = (p: Page) => p.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.tagName);
const botao = (s: Sessao, nome: string | RegExp) => s.page.getByRole('button', { name: nome });
const senhaCampo = (s: Sessao) => s.page.getByLabel('Senha', { exact: true });

/* ------------------------------------------------------------------ Entrar */
test('Entrar: autocomplete, erros no campo com foco no primeiro, mostrar senha', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/entrar');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Entrar' })).toBeVisible();
  await expect(s.page.getByLabel('E-mail')).toHaveAttribute('autocomplete', 'email');
  await expect(s.page.getByLabel('E-mail')).toHaveAttribute('inputmode', 'email');
  await expect(senhaCampo(s)).toHaveAttribute('autocomplete', 'current-password');
  await botao(s, 'Entrar').click();
  await expect(s.page.getByText('Digite o e-mail da sua conta')).toBeVisible();
  await expect(s.page.getByText('Digite a sua senha.')).toBeVisible();
  expect(await focado(s.page)).toBe('email');
  await senhaCampo(s).fill('senha-segura-123');
  await s.page.getByRole('button', { name: 'Mostrar senha' }).click();
  await expect(senhaCampo(s)).toHaveAttribute('type', 'text');
  await limpo(s.page);
  await s.page.context().close();
});

test('Entrar: credencial errada neutra; 429 com "volta em" e botão bloqueado; 503 e rede mantêm o digitado', async () => {
  const s = await abrir(390, 844, 'light', { erros: { 'POST /auth/login': 'CREDENCIAL_INVALIDA' } });
  await ir(s, '/entrar');
  await s.page.getByLabel('E-mail').fill('maria@exemplo.com.br');
  await senhaCampo(s).fill('senha-errada-123');
  await botao(s, 'Entrar').click();
  await expect(s.page.getByRole('alert')).toContainText('E-mail ou senha incorretos.');
  await expect(s.page.getByLabel('E-mail')).toHaveValue('maria@exemplo.com.br');

  s.plano.erros = { 'POST /auth/login': 'LIMITE_ATINGIDO' };
  await botao(s, 'Entrar').click();
  await expect(s.page.getByText('Muitas tentativas por aqui')).toBeVisible();
  await expect(s.page.getByText(/Dá para tentar de novo em (0:5\d|1:00)/)).toBeVisible();
  await expect(botao(s, 'Entrar')).toHaveAttribute('aria-disabled', 'true');
  await s.page.screenshot({ path: `${CAPTURAS}/estado-entrar-429.png`, fullPage: true });

  s.plano.erros = {};
  s.plano.custom = { 'POST /auth/login': { status: 503, body: erroApi('INDISPONIVEL', 'Serviço indisponível.') } };
  await s.page.reload();
  await s.page.getByLabel('E-mail').fill('maria@exemplo.com.br');
  await senhaCampo(s).fill('senha-segura-123');
  await botao(s, 'Entrar').click();
  await expect(s.page.getByRole('alert')).toContainText('fora do ar');
  s.plano.custom = { 'POST /auth/login': 'abortar' };
  await botao(s, 'Entrar').click();
  await expect(s.page.getByRole('alert')).toContainText('Não deu para falar com o servidor');
  await expect(s.page.getByLabel('E-mail')).toHaveValue('maria@exemplo.com.br');
  await s.page.screenshot({ path: `${CAPTURAS}/estado-entrar-rede.png`, fullPage: true });
  await s.page.context().close();
});

test('Entrar: sucesso segue o parâmetro voltar, sem token em armazenamento nem cookie lido pelo script', async () => {
  const s = await abrir(1280, 800, 'light');
  await ir(s, '/entrar?voltar=/privacidade');
  await s.page.getByLabel('E-mail').fill('maria@exemplo.com.br');
  await senhaCampo(s).fill('senha-segura-123');
  await botao(s, 'Entrar').click();
  await expect(s.page).toHaveURL(/\/privacidade$/);
  await expect(s.page.getByRole('heading', { level: 1, name: 'Privacidade' })).toBeVisible();
  await limpo(s.page);
  expect(await s.page.evaluate(() => document.cookie)).toBe('');
  await s.page.context().close();
});

/* ---------------------------------------------------------------- Cadastrar */
test('Cadastrar: sem telefone nem cidade, erros por campo, resposta neutra, segundo clique bloqueado', async () => {
  const s = await abrir(390, 844, 'light', { atraso: { 'POST /auth/cadastro': 600 } });
  await ir(s, '/cadastro');
  await expect(s.page.getByRole('textbox', { name: /telefone|cidade/i })).toHaveCount(0);
  await expect(s.page.getByLabel('E-mail')).toHaveAttribute('autocomplete', 'email');
  await botao(s, 'Criar conta').click();
  await expect(s.page.getByText('Digite um e-mail válido')).toBeVisible();
  await expect(s.page.getByText('Escolha o seu estado.')).toBeVisible();
  await expect(s.page.getByText('marque que leu e aceita')).toBeVisible();
  await expect(s.page.getByText('confirme que você tem 18 anos')).toBeVisible();
  expect(await focado(s.page)).toBe('email');
  await s.page.getByLabel('E-mail').fill('maria@exemplo.com.br');
  await s.page.getByLabel('Nome de exibição').fill('Maria Silva');
  await s.page.getByLabel('Estado (UF)').selectOption('SP');
  await s.page.getByLabel(/Li e aceito/).check();
  await s.page.getByLabel(/18 anos/).check();
  await botao(s, 'Criar conta').click();
  await expect(botao(s, 'Enviando…')).toBeVisible();
  await botao(s, 'Enviando…').click({ force: true });
  await expect(s.page.getByRole('heading', { name: 'Veja o seu e-mail' })).toBeVisible();
  await expect(s.page.getByRole('status')).toContainText('Se o endereço puder ser usado');
  expect(s.chamadas.filter((c) => c === 'POST /auth/cadastro')).toHaveLength(1);
  await limpo(s.page);
  await s.page.context().close();
});

test('Cadastrar: 429 e 503 avisam sem apagar o formulário', async () => {
  const s = await abrir(390, 844, 'light', { erros: { 'POST /auth/cadastro': 'LIMITE_ATINGIDO' } });
  const preencher = async () => {
    await s.page.getByLabel('E-mail').fill('maria@exemplo.com.br');
    await s.page.getByLabel('Nome de exibição').fill('Maria Silva');
    await s.page.getByLabel('Estado (UF)').selectOption('SP');
    await s.page.getByLabel(/Li e aceito/).check();
    await s.page.getByLabel(/18 anos/).check();
  };
  await ir(s, '/cadastro');
  await preencher();
  await botao(s, 'Criar conta').click();
  await expect(s.page.getByText('Muitas tentativas por aqui')).toBeVisible();
  await expect(s.page.getByText(/Dá para tentar de novo em/)).toBeVisible();
  s.plano.erros = { 'POST /auth/cadastro': 'EMAIL_INDISPONIVEL' };
  await s.page.reload();
  await preencher();
  await botao(s, 'Criar conta').click();
  await expect(s.page.getByRole('alert')).toContainText('fora do ar');
  await expect(s.page.getByLabel('Nome de exibição')).toHaveValue('Maria Silva');
  await s.page.context().close();
});

test('Cadastrar: envia as versões vigentes de GET /textos; sem elas, bloqueia e oferece tentar de novo', async () => {
  const txt = (tipo: string) => ({ status: 200, body: { tipo, versao: '2026-12-05', vigente_desde: '2026-12-01', titulo: 'Texto', conteudo: 'Conteúdo do texto.' } });
  const s = await abrir(390, 844, 'light', { custom: { 'GET /textos/termos': txt('termos'), 'GET /textos/privacidade': txt('privacidade') } });
  let corpo = '';
  s.page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/auth/cadastro')) corpo = r.postData() ?? ''; });
  await ir(s, '/cadastro');
  await s.page.getByLabel('E-mail').fill('maria@exemplo.com.br');
  await s.page.getByLabel('Nome de exibição').fill('Maria Silva');
  await s.page.getByLabel('Estado (UF)').selectOption('SP');
  await s.page.getByLabel(/Li e aceito/).check();
  await s.page.getByLabel(/18 anos/).check();
  await botao(s, 'Criar conta').click();
  await expect(s.page.getByRole('heading', { name: 'Veja o seu e-mail' })).toBeVisible();
  expect(JSON.parse(corpo).aceites).toEqual({ termos: '2026-12-05', privacidade: '2026-12-05' });
  await s.page.context().close();

  const t = await abrir(390, 844, 'light', { custom: { 'GET /textos/termos': 'abortar' } });
  await ir(t, '/cadastro');
  await expect(t.page.getByRole('alert')).toBeVisible();
  await expect(botao(t, 'Criar conta')).toHaveAttribute('aria-disabled', 'true');
  await expect(t.page.getByRole('link', { name: 'Termos de uso' }).first()).toBeVisible();
  await t.page.screenshot({ path: `${CAPTURAS}/estado-cadastro-textos-erro.png`, fullPage: true });
  t.plano.custom = {};
  await t.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(botao(t, 'Criar conta')).not.toHaveAttribute('aria-disabled', 'true');
  await t.page.context().close();
});

/* ---------------------------------------------------------------- Confirmar */
test('Confirmar: fragmento apagado da barra, nada enviado antes do botão, botão leva a Concluir', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'POST /auth/confirmar': { status: 200, body: CONFIRMADO } } });
  await s.page.goto(urlWeb + FRAG);
  await expect(botao(s, 'Confirmar e continuar')).toBeVisible();
  expect(new URL(s.page.url()).hash).toBe('');
  expect(s.page.url()).not.toContain('abcdef');
  await s.page.waitForTimeout(500);
  expect(s.chamadas.filter((c) => c.startsWith('POST'))).toEqual([]);
  await botao(s, 'Confirmar e continuar').click();
  await expect(s.page).toHaveURL(/\/concluir$/);
  expect(s.chamadas.filter((c) => c === 'POST /auth/confirmar')).toHaveLength(1);
  await expect(s.page.getByLabel('Nome de exibição')).toHaveValue('Maria Silva');
  await expect(s.page.getByLabel('Estado (UF)')).toHaveValue('SP');
  await limpo(s.page);
  await s.page.context().close();
});

test('Confirmar: link sem fragmento ou recusado pelo servidor oferece pedir outro', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/confirmar');
  await expect(s.page.getByRole('heading', { name: 'Este link não vale mais' })).toBeVisible();
  await s.page.context().close();
  const t = await abrir(390, 844, 'light', { erros: { 'POST /auth/confirmar': 'LINK_INVALIDO' } });
  await t.page.goto(urlWeb + FRAG);
  await botao(t, 'Confirmar e continuar').click();
  await expect(t.page.getByRole('heading', { name: 'Este link não vale mais' })).toBeVisible();
  await t.page.context().close();
});

/* ------------------------------------------------------------------ Concluir */
test('Concluir: revisa nome e UF, senha de 12+ com mostrar, aceite e maioridade; abre a conta', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'POST /auth/confirmar': { status: 200, body: CONFIRMADO } } });
  await s.page.goto(urlWeb + FRAG);
  await botao(s, 'Confirmar e continuar').click();
  await expect(s.page.getByRole('heading', { name: 'Concluir o cadastro' })).toBeVisible();
  const senha = s.page.getByLabel('Senha nova', { exact: true });
  await expect(senha).toHaveAttribute('autocomplete', 'new-password');
  await senha.fill('curta');
  await botao(s, 'Criar minha conta').click();
  await expect(s.page.getByText('pelo menos 12 caracteres')).toBeVisible();
  await expect(s.page.getByText('marque que leu e aceita')).toBeVisible();
  expect(await focado(s.page)).toBe('senha');
  await senha.fill('uma frase longa e boa');
  await s.page.getByRole('button', { name: 'Mostrar senha' }).click();
  await expect(senha).toHaveAttribute('type', 'text');
  await s.page.getByLabel(/Li e aceito/).check();
  await s.page.getByLabel(/18 anos/).check();
  await botao(s, 'Criar minha conta').click();
  await expect(s.page).toHaveURL(/\/conta$/);
  await expect(s.page.getByRole('heading', { level: 1, name: 'Sua conta' })).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();
});

test('Concluir: se a entrada automática falhar, /entrar avisa que a conta foi criada', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'POST /auth/confirmar': { status: 200, body: CONFIRMADO }, 'POST /auth/login': { status: 503, body: erroApi('INDISPONIVEL', 'Serviço indisponível. Tente mais tarde.') } } });
  await s.page.goto(urlWeb + FRAG);
  await botao(s, 'Confirmar e continuar').click();
  await s.page.getByLabel('Senha nova', { exact: true }).fill('uma frase longa e boa');
  await s.page.getByLabel(/Li e aceito/).check();
  await s.page.getByLabel(/18 anos/).check();
  await botao(s, 'Criar minha conta').click();
  await expect(s.page).toHaveURL(/\/entrar\?conta=criada$/);
  await expect(s.page.getByRole('status')).toContainText('Conta criada. Entre com o seu e-mail e a senha que acabou de criar.');
  await s.page.context().close();
});

test('Concluir: sem confirmar o link, ou com cadastro vencido, explica e oferece recomeçar', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/concluir');
  await expect(s.page.getByRole('heading', { name: 'Falta confirmar o link' })).toBeVisible();
  await s.page.context().close();
  const t = await abrir(390, 844, 'light', { custom: { 'POST /auth/confirmar': { status: 200, body: CONFIRMADO } }, erros: { 'POST /auth/concluir': 'CADASTRO_EXPIRADO' } });
  await t.page.goto(urlWeb + FRAG);
  await botao(t, 'Confirmar e continuar').click();
  await t.page.getByLabel('Senha nova', { exact: true }).fill('uma frase longa e boa');
  await t.page.getByLabel(/Li e aceito/).check();
  await t.page.getByLabel(/18 anos/).check();
  await botao(t, 'Criar minha conta').click();
  await expect(t.page.getByRole('heading', { name: 'O cadastro venceu' })).toBeVisible();
  await t.page.context().close();
});

/* ------------------------------------------------------- Recuperar e Nova senha */
test('Recuperar: resposta neutra; 429 com "volta em"; 503', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/recuperar');
  await botao(s, 'Enviar link').click();
  await expect(s.page.getByText('Digite o e-mail da sua conta')).toBeVisible();
  await s.page.getByLabel('E-mail').fill('qualquer@exemplo.com.br');
  await botao(s, 'Enviar link').click();
  await expect(s.page.getByRole('status')).toContainText('Se houver uma conta com esse endereço');
  await limpo(s.page);
  for (const [codigo, texto] of [['LIMITE_ATINGIDO', 'Muitas tentativas por aqui'], ['EMAIL_INDISPONIVEL', 'fora do ar']] as const) {
    s.plano.erros = { 'POST /auth/recuperar': codigo };
    await ir(s, '/recuperar');
    await s.page.getByLabel('E-mail').fill('qualquer@exemplo.com.br');
    await botao(s, 'Enviar link').click();
    await expect(s.page.getByText(texto).first()).toBeVisible();
  }
  await s.page.context().close();
});

test('Nova senha: link de recuperação leva à senha nova e avisa que saiu de todos os aparelhos', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'POST /auth/confirmar': { status: 200, body: { ...CONFIRMADO, escopo: 'recuperacao' } } } });
  await s.page.goto(urlWeb + '/confirmar#th=abcdef0123456789abcdef&tipo=recuperacao');
  await botao(s, 'Confirmar e continuar').click();
  await expect(s.page).toHaveURL(/\/nova-senha$/);
  await botao(s, 'Salvar senha nova').click();
  await expect(s.page.getByText('pelo menos 12 caracteres')).toBeVisible();
  await s.page.getByLabel('Senha nova', { exact: true }).fill('outra frase longa e boa');
  await botao(s, 'Salvar senha nova').click();
  await expect(s.page.getByRole('heading', { name: 'Senha trocada' })).toBeVisible();
  await expect(s.page.getByText('saiu de todos os aparelhos')).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();
});

/* -------------------------------------------------------------- Reautenticar */
test('Reautenticar: certa volta; errada fica no campo; REAUTENTICACAO_INCOMPLETA usa o texto do plano e pede para entrar', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/reautenticar?voltar=/privacidade');
  await botao(s, 'Confirmar').click();
  await expect(s.page.getByText('Digite a sua senha para continuar.')).toBeVisible();
  await senhaCampo(s).fill('senha-segura-123');
  await botao(s, 'Confirmar').click();
  await expect(s.page).toHaveURL(/\/privacidade$/);
  await s.page.context().close();

  const t = await abrir(390, 844, 'light', { erros: { 'POST /auth/reautenticar': 'CREDENCIAL_INVALIDA' } });
  await ir(t, '/reautenticar');
  await senhaCampo(t).fill('errada-errada-1');
  await botao(t, 'Confirmar').click();
  await expect(t.page.getByText('Senha incorreta.')).toBeVisible();
  await t.page.context().close();

  const u = await abrir(390, 844, 'light', { erros: { 'POST /auth/reautenticar': 'REAUTENTICACAO_INCOMPLETA' } });
  await ir(u, '/reautenticar');
  await senhaCampo(u).fill('senha-segura-123');
  await botao(u, 'Confirmar').click();
  await expect(u.page.getByRole('alert')).toContainText('Não conseguimos confirmar sua identidade agora. Por segurança, sua sessão foi encerrada e nada foi alterado. Tente entrar novamente em alguns minutos.');
  await expect(u.page.getByRole('link', { name: 'Entrar' }).last()).toBeVisible();
  await u.page.screenshot({ path: `${CAPTURAS}/estado-reautenticacao-incompleta.png`, fullPage: true });
  await u.page.context().close();
});

/* --------------------------------------------------------------------- Conta */
test('Conta: suspensão com motivo e prazo, edição, sair', async () => {
  const s = await abrir(1280, 800, 'light');
  await ir(s, '/conta');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Sua conta' })).toBeVisible();
  await expect(s.page.getByText(/Conta suspensa: .*Você volta ao normal em 08\/12\/2026/)).toBeVisible();
  await expect(s.page.getByText('+55 ******* 1234')).toBeVisible();
  await s.page.getByRole('button', { name: 'Editar dados' }).click();
  await s.page.getByLabel('Nome de exibição').fill('M');
  await botao(s, 'Salvar dados').click();
  await expect(s.page.getByText('Use de 2 a 60 letras')).toBeVisible();
  expect(await focado(s.page)).toBe('nome');
  await s.page.getByLabel('Nome de exibição').fill('Maria S.');
  await botao(s, 'Salvar dados').click();
  await expect(s.page.getByText('Dados salvos.')).toBeVisible();
  await limpo(s.page);
  await botao(s, 'Sair deste aparelho').click();
  await expect(s.page).toHaveURL(/\/entrar$/);
  await s.page.context().close();
});

test('Conta: contato para compradores (C1): sem contato avisa; e-mail com aceite e senha; validação; remover', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'GET /conta': { status: 200, body: SEM_CONTATO }, 'PUT /conta/contato': { status: 200, body: { tipo: 'email', mascarado: 'ma***@exemplo.com.br' } } } });
  await ir(s, '/conta');
  await expect(s.page.getByRole('heading', { name: 'Contato para compradores' })).toBeVisible();
  await expect(s.page.getByText(/Sem contato, quem se interessar/)).toBeVisible();
  await botao(s, 'Cadastrar contato').click();
  // telefone é o padrão; vazio e sem aceite = dois erros, foco no primeiro
  await botao(s, 'Salvar contato').click();
  await expect(s.page.getByText(/Digite o telefone com DDD/)).toBeVisible();
  await expect(s.page.getByText(/Marque a autorização/)).toBeVisible();
  expect(await focado(s.page)).toBe('telefone');
  await s.page.getByLabel('Telefone', { exact: true }).fill('12345');
  await s.page.getByText(/Autorizo mostrar este contato/).click();
  await botao(s, 'Salvar contato').click();
  await expect(s.page.getByText(/Digite o telefone com DDD/)).toBeVisible();
  expect(s.chamadas.filter((c) => c === 'PUT /conta/contato')).toHaveLength(0);
  // troca para e-mail: campo vazio
  await s.page.getByRole('radio', { name: 'E-mail' }).check();
  await expect(s.page.getByLabel('E-mail de contato')).toHaveValue(''); // não expõe o e-mail de login por descuido
  await s.page.getByLabel('E-mail de contato').fill('vendas@exemplo.com.br');
  await s.page.screenshot({ path: `${CAPTURAS}/conta-contato-form-390-claro.png`, fullPage: true });
  await botao(s, 'Salvar contato').click();
  const dialogo = s.page.getByRole('dialog');
  await expect(dialogo.getByRole('heading', { name: 'Salvar o contato?' })).toBeVisible();
  await dialogo.getByLabel('Senha', { exact: true }).fill('senha-correta-123');
  await dialogo.getByRole('button', { name: 'Salvar contato' }).click();
  await expect(s.page.getByText(/Contato salvo/)).toBeVisible();
  await expect(s.page.getByText('ma***@exemplo.com.br')).toBeVisible();
  expect(s.chamadas.filter((c) => c === 'PUT /conta/contato')).toHaveLength(1);
  await limpo(s.page);
  // remover pede a senha e volta ao aviso
  await botao(s, 'Remover contato').click();
  const d2 = s.page.getByRole('dialog');
  await d2.getByLabel('Senha', { exact: true }).fill('senha-correta-123');
  await d2.getByRole('button', { name: 'Remover contato' }).click();
  await expect(s.page.getByText(/Contato removido/)).toBeVisible();
  await expect(s.page.getByText(/Sem contato, quem se interessar/)).toBeVisible();
  expect(s.chamadas).toContain('DELETE /conta/contato');
  await s.page.context().close();
});

test('Conta: visitante, erro de rede com nova tentativa e carregando', async () => {
  const v = await abrir(390, 844, 'light', { custom: { 'GET /conta': { status: 401, body: erroApi('NAO_AUTENTICADO', 'Entre para continuar.') }, 'GET /sessao': { status: 200, body: { visitante: true } } } });
  await ir(v, '/conta');
  await expect(v.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await v.page.context().close();

  const r = await abrir(390, 844, 'light', { custom: { 'GET /conta': 'abortar' } });
  await ir(r, '/conta');
  await expect(r.page.getByRole('alert')).toContainText('Não deu para carregar. Confira a conexão.');
  await r.page.screenshot({ path: `${CAPTURAS}/estado-conta-erro-rede.png`, fullPage: true });
  r.plano.custom = {};
  await r.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(r.page.getByRole('heading', { level: 1, name: 'Sua conta' })).toBeVisible();
  await r.page.context().close();

  const c = await abrir(390, 844, 'light', { atraso: { 'GET /conta': 1500 } });
  await c.page.goto(urlWeb + '/conta');
  await expect(c.page.getByRole('status')).toContainText('Carregando a sua conta…');
  await c.page.screenshot({ path: `${CAPTURAS}/estado-conta-carregando.png`, fullPage: true });
  await c.page.context().close();
});

/* --------------------------------------------------------------- Privacidade */
test('Privacidade: aceite de versão antiga mostra a versão nova e aceita em um toque', async () => {
  const txt = (tipo: string) => ({ status: 200, body: { tipo, versao: '2026-12-05', vigente_desde: '2026-12-05', titulo: 'Texto', conteudo: 'Conteúdo do texto.' } });
  const item = (tipo: string, versao: string, em: string) => ({ tipo, versao, acao: 'aceitou', em });
  const antigos = [item('termos', 'rascunho-1', '2026-12-01T15:00:00Z'), item('privacidade', '2026-12-05', '2026-12-05T15:00:00Z')];
  for (const [w, h, tema] of [[1280, 800, 'light'], [390, 844, 'dark']] as const) {
    const s = await abrir(w, h, tema, {
      custom: {
        'GET /textos/termos': txt('termos'),
        'GET /textos/privacidade': txt('privacidade'),
        'GET /conta/consentimentos': { status: 200, body: { itens: antigos } },
        'POST /conta/consentimentos': { status: 201, body: { itens: [...antigos, item('termos', '2026-12-05', '2026-12-05T16:00:00Z')] } },
      },
    });
    let corpo = '';
    s.page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/conta/consentimentos')) corpo = r.postData() ?? ''; });
    await ir(s, '/privacidade');
    await expect(s.page.getByText('Aceito em 01/12/2026, versão rascunho-1')).toBeVisible();
    await expect(s.page.getByText(/Há uma versão nova, de 05\/12\/2026/)).toHaveCount(1);   // só nos termos: a Política já está em dia
    await expect(s.page.getByRole('link', { name: 'Leia a versão nova' })).toHaveAttribute('href', '/termos');
    await s.page.screenshot({ path: `${CAPTURAS}/privacidade-versao-nova-${w}-${tema}.png`, fullPage: true });
    await s.page.getByRole('button', { name: 'Aceitar a versão nova dos termos de uso' }).click();
    await expect(s.page.getByText('Aceito em 05/12/2026, versão 05/12/2026')).toHaveCount(2);
    await expect(s.page.getByText(/Há uma versão nova/)).toHaveCount(0);
    expect(JSON.parse(corpo)).toEqual({ tipo: 'termos', versao: '2026-12-05', acao: 'aceitou' });
    await expect(s.page.getByRole('button', { name: 'Revogar termos de uso' })).toBeFocused();
    await limpo(s.page);
    await s.page.context().close();
  }
});

test('Privacidade: revogar em um toque, exportar, excluir pede a senha', async () => {
  const s = await abrir(1280, 800, 'light');
  await ir(s, '/privacidade');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Privacidade' })).toBeVisible();
  await expect(s.page.getByText(/Aceito em 01\/12\/2026, versão 01\/12\/2026/)).toBeVisible();
  await s.page.getByRole('button', { name: 'Revogar termos de uso' }).click();
  await expect.poll(() => s.chamadas.filter((c) => c === 'POST /conta/consentimentos').length).toBe(1);
  await s.page.getByRole('button', { name: 'Pedir exportação' }).click();
  await expect(s.page.getByRole('link', { name: 'Baixar meus dados' })).toHaveAttribute('href', /^\/api\/conta\/exportacoes\//);
  await botao(s, 'Excluir minha conta').first().click();
  const dlg = s.page.getByRole('dialog', { name: 'Excluir a conta?' });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Excluir minha conta' }).click();
  await expect(dlg.getByText('Digite a sua senha para continuar.')).toBeVisible();
  await dlg.getByLabel('Senha', { exact: true }).fill('senha-segura-123');
  await dlg.getByRole('button', { name: 'Excluir minha conta' }).click();
  await expect(s.page.getByText(/Exclusão agendada para 08\/12\/2026/)).toBeVisible();
  expect(s.chamadas).toContain('POST /auth/reautenticar');
  await limpo(s.page);
  await s.page.context().close();
});

test('Privacidade: "em breve" quando a rota não existe e limite diário da exportação', async () => {
  const b = await abrir(390, 844, 'light', { custom: { 'POST /conta/exportacoes': { status: 404, body: erroApi('NAO_ENCONTRADO', 'Não encontramos o que você procura.') } } });
  await ir(b, '/privacidade');
  await b.page.getByRole('button', { name: 'Pedir exportação' }).click();
  await expect(b.page.getByText('Em breve. A exportação ainda não está ligada')).toBeVisible();
  await b.page.screenshot({ path: `${CAPTURAS}/estado-privacidade-em-breve.png`, fullPage: true });
  await b.page.context().close();

  const l = await abrir(390, 844, 'light', { erros: { 'POST /conta/exportacoes': 'LIMITE_ATINGIDO' } });
  await ir(l, '/privacidade');
  await l.page.getByRole('button', { name: 'Pedir exportação' }).click();
  await expect(l.page.getByText(/Você já pediu a exportação de hoje\. (O próximo pedido vale a partir de|Dá para pedir de novo amanhã)/)).toBeVisible();
  await l.page.context().close();
});

/* ------------------------------------------- Capturas e axe nos dois temas */
const LARGURAS = [['360', 360, 740], ['390', 390, 844], ['768', 768, 1024], ['1280', 1280, 800]] as const;
const CONFIRMA = (escopo: string): Plano => ({ custom: { 'POST /auth/confirmar': { status: 200, body: { ...CONFIRMADO, escopo } } } });
const TELAS: { nome: string; caminho: string; plano?: Plano; passos?: (s: Sessao) => Promise<void>; espera: string; antes?: string }[] = [
  { nome: 'entrar', caminho: '/entrar', espera: 'Entrar' },
  { nome: 'cadastro', caminho: '/cadastro', espera: 'Criar conta' },
  { nome: 'confirmar', caminho: FRAG, espera: 'Confirmar e continuar' },
  { nome: 'concluir', caminho: FRAG, plano: CONFIRMA('cadastro'), espera: 'Concluir o cadastro', antes: 'Confirmar e continuar', passos: async (s) => { await botao(s, 'Confirmar e continuar').click(); } },
  { nome: 'recuperar', caminho: '/recuperar', espera: 'Recuperar acesso' },
  { nome: 'nova-senha', caminho: '/confirmar#th=abcdef0123456789abcdef&tipo=recuperacao', plano: CONFIRMA('recuperacao'), espera: 'Criar senha nova', antes: 'Confirmar e continuar', passos: async (s) => { await botao(s, 'Confirmar e continuar').click(); } },
  { nome: 'reautenticar', caminho: '/reautenticar', espera: 'Confirme a sua senha' },
  { nome: 'conta', caminho: '/conta', espera: 'Sua conta' },
  { nome: 'conta-ativa', caminho: '/conta', plano: { custom: { 'GET /conta': { status: 200, body: CONTA } } }, espera: 'Sua conta' },
  { nome: 'conta-sem-contato', caminho: '/conta', plano: { custom: { 'GET /conta': { status: 200, body: SEM_CONTATO } } }, espera: 'Sua conta' },
  { nome: 'conta-contato-form', caminho: '/conta', plano: { custom: { 'GET /conta': { status: 200, body: SEM_CONTATO } } }, espera: 'Sua conta', passos: async (s) => { await botao(s, 'Cadastrar contato').click(); await s.page.getByRole('radio', { name: 'E-mail' }).check(); } },
  { nome: 'privacidade', caminho: '/privacidade', espera: 'Privacidade' },
  { nome: 'privacidade-modal', caminho: '/privacidade', espera: 'Privacidade', passos: async (s) => { await botao(s, 'Excluir minha conta').first().click(); await s.page.getByRole('dialog').waitFor(); } },
];

for (const t of TELAS) {
  test(`captura e axe: ${t.nome} nos dois temas e quatro larguras`, async () => {
    for (const esquema of ['light', 'dark'] as const) {
      for (const [nome, largura, altura] of LARGURAS) {
        const s = await abrir(largura, altura, esquema, t.plano ?? {});
        await ir(s, t.caminho);
        const primeiro = t.antes ?? t.espera;
        await s.page.getByRole('heading', { name: primeiro }).or(s.page.getByRole('button', { name: primeiro })).first().waitFor();
        if (t.passos) await t.passos(s);
        if (t.antes) await s.page.getByRole('heading', { name: t.espera }).waitFor();
        await s.page.waitForTimeout(150);
        await s.page.screenshot({ path: `${CAPTURAS}/${t.nome}-${esquema}-${nome}.png`, fullPage: true });
        await limpo(s.page);
        if (nome === '390' || nome === '1280') {
          const graves = (await axe(s.page)).filter((v) => v.impacto === 'serious' || v.impacto === 'critical');
          expect(graves, `axe ${t.nome} ${esquema} ${nome}px: ${JSON.stringify(graves)}`).toEqual([]);
        }
        await s.page.context().close();
      }
    }
  });
}

/* --------------------------------------------------------------- M2: identificação por foto em Privacidade (A59) */
test('M2 Privacidade: mostra quando a identificação por foto foi ligada, desliga em um toque e avisa sobre o Google', async () => {
  const dir = process.env.CAPTURAS_M2_DIR ?? 'D:/Temp/balcao-m2/capturas';
  const item = (tipo: string, versao: string, acao: string, em: string) => ({ tipo, versao, acao, em });
  const base = [item('termos', '2026-12-05', 'aceitou', '2026-12-05T15:00:00Z'), item('privacidade', '2026-12-05', 'aceitou', '2026-12-05T15:00:00Z')];
  const ligado = [...base, item('ia', 'ia-2026-12-05', 'aceitou', '2026-12-05T16:00:00Z')];
  for (const [w, h, tema] of [[1280, 800, 'light'], [1280, 800, 'dark'], [390, 844, 'light'], [390, 844, 'dark']] as const) {
    const s = await abrir(w, h, tema, {
      custom: {
        'GET /conta/consentimentos': { status: 200, body: { itens: ligado } },
        'POST /conta/consentimentos': { status: 201, body: { itens: [...ligado, item('ia', 'ia-2026-12-05', 'revogou', '2026-12-05T17:00:00Z')] } },
      },
    });
    let corpo = '';
    s.page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/conta/consentimentos')) corpo = r.postData() ?? ''; });
    await ir(s, '/privacidade');
    await expect(s.page.getByRole('heading', { name: 'Identificação por foto (IA)' })).toBeVisible();
    await expect(s.page.getByText('Ligada em 05/12/2026, aviso de 05/12/2026')).toBeVisible();
    await expect(s.page.getByText(/O que já foi enviado ao Google não pode ser retirado por nós/)).toBeVisible();
    await s.page.getByRole('heading', { name: 'Identificação por foto (IA)' }).scrollIntoViewIfNeeded();
    await s.page.screenshot({ path: `${dir}/privacidade-ia-${w}-${tema === 'light' ? 'claro' : 'escuro'}.png`, fullPage: true });
    if (w === 390 && tema === 'light') expect(await axe(s.page)).toEqual([]);
    await s.page.getByRole('button', { name: 'Desligar a identificação por foto' }).click();
    await expect(s.page.getByText('Desligada em 05/12/2026')).toBeVisible();
    expect(JSON.parse(corpo)).toEqual({ tipo: 'ia', versao: 'ia-2026-12-05', acao: 'revogou' });
    await expect(s.page.getByRole('button', { name: 'Desligar a identificação por foto' })).toHaveCount(0);
    await expect(s.page.getByText(/Para ligar de novo, use/)).toBeVisible();
    await limpo(s.page);
    await s.page.context().close();
  }
});
