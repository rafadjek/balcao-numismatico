/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * L6F: privacidade (exportação e exclusão), segurança e administração, no Edge, contra a página montada
 * (vite preview com a CSP do BFF). As respostas da API são simuladas só aqui, em apps/web, com os formatos do contrato.
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_L6F_DIR ?? 'D:/Temp/balcao-l6f/capturas';
const RAIZ = resolve(__dirname, '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');

let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4183, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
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
const SENHA = 'senha-correta-123';
const ID_EXPORT = '/api/conta/exportacoes/abcdefghijklmnopqrstuvwxyz0123456789ABCD';

const sessaoDe = (papeis: string[]) => ({
  visitante: false,
  conta: { id: U(1), nome: 'Alice Souza', uf: 'SP', email: 'alice@exemplo.com.br', email_confirmado: true, estado: 'ativa' },
  suspensao: null,
  papeis,
  escopo: 'completo',
  csrf: 'csrf-de-teste-com-mais-de-20-caracteres',
  reautenticado_ate: null,
});
const canal = (nome: string, estado: string, extra: Json = {}): Json => ({ nome, estado, versao: 1, ultima_checagem: null, erro_codigo: null, ...extra });
const CANAIS_PADRAO = [
  canal('whatsapp', 'ligado'),
  canal('ia', 'aguardando_credencial'),
  canal('facebook', 'desligado'),
  canal('email', 'degradado'),
];
const STATUS: Record<string, number> = { LIMITE_ATINGIDO: 429, INDISPONIVEL: 503, EXCLUSAO_EXECUTANDO: 409, ULTIMO_ADMIN: 409, VERSAO_ALTERADA: 409, CREDENCIAL_INVALIDA: 401, NAO_AUTENTICADO: 401, NAO_ENCONTRADO: 404 };
const erroApi = (codigo: string, extra: Json = {}) => ({ status: STATUS[codigo] ?? 409, body: { erro: { codigo, mensagem: 'Erro simulado.', ...(codigo === 'LIMITE_ATINGIDO' ? { tentar_em: new Date(AGORA + 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z') } : {}), ...extra }, requisicao_id: U(999) } });

interface Plano {
  papeis: string[];
  visitante?: boolean;
  estadoConta: 'ativa' | 'em_exclusao';
  exportacao: 'ok' | 'limite';
  cancelar: 'ok' | 'executando';
  saude: Json | { status: number; body: unknown };
  atrasoSaude?: number;
  papelAtual: boolean;
  canalPatch?: 'ok' | 'versao';
  retirar?: 'ok' | 'ultimo';
}
interface Sessao {
  page: Page;
  chamadas: { chave: string; body: any }[];
  plano: Plano;
}
const saudePadrao = (): Json => ({ canais: CANAIS_PADRAO, uso: { banco_percentual: 50, arquivos_percentual: 85 }, ultimo_backup: { estado: 'ok', em: iso(0, 5) },
  prazos: [{ nome: 'oauth_drive', alerta: 'ok', vence_em: iso(-90, 0) }, { nome: 'disparo', alerta: 'ok', vence_em: iso(-120, 0) }], operacao: { restaurado: false, cadastro_fechado: false }, ia: { chamadas_hoje: 12, teto_dia: 200 } });

async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', parcial: Partial<Plano> = {}): Promise<Sessao> {
  const plano: Plano = { papeis: ['usuario'], estadoConta: 'ativa', exportacao: 'ok', cancelar: 'ok', saude: saudePadrao(), papelAtual: false, ...parcial };
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const s: Sessao = { page, chamadas: [], plano };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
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
    s.chamadas.push({ chave, body });
    const json = (status: number, corpo?: unknown) => route.fulfill({ status, contentType: 'application/json', body: corpo === undefined ? '' : JSON.stringify(corpo) });
    const resp = (r: { status: number; body?: unknown }) => json(r.status, r.body);

    if (chave === 'GET /sessao') return json(200, plano.visitante ? { visitante: true } : sessaoDe(plano.papeis));
    if (chave === 'GET /conta') {
      if (plano.visitante) return resp(erroApi('NAO_AUTENTICADO'));
      return json(200, { ...sessaoDe([]).conta, estado: plano.estadoConta, cidade: 'Campinas', criada_em: iso(40), contato: null, suspensao: null });
    }
    if (chave === 'GET /conta/consentimentos') {
      return json(200, { itens: [{ tipo: 'termos', versao: '2026-12-01', acao: 'aceitou', em: iso(30) }, { tipo: 'privacidade', versao: '2026-12-01', acao: 'aceitou', em: iso(30) }] });
    }
    if (chave === 'POST /auth/reautenticar') {
      if (body?.senha !== SENHA) return resp(erroApi('CREDENCIAL_INVALIDA'));
      return json(200, { reautenticado_ate: new Date(AGORA + 600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'), csrf: 'csrf-novo-com-mais-de-20-caracteres' });
    }
    if (chave === 'POST /conta/exportacoes') {
      if (plano.exportacao === 'limite') return resp(erroApi('LIMITE_ATINGIDO'));
      return json(201, { link: ID_EXPORT, expira_em: new Date(AGORA + 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z') });
    }
    if (chave === 'POST /conta/exclusao') {
      plano.estadoConta = 'em_exclusao';
      return json(200, { executar_em: new Date(AGORA + 7 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z') });
    }
    if (chave === 'DELETE /conta/exclusao') {
      if (plano.cancelar === 'executando') return resp(erroApi('EXCLUSAO_EXECUTANDO'));
      plano.estadoConta = 'ativa';
      return json(204);
    }
    if (chave === 'POST /auth/logout-todas' || chave === 'POST /auth/logout') return json(204);
    if (chave === 'POST /conta/email' || chave === 'POST /auth/recuperar') return json(202, { aceito: true });
    if (chave === 'GET /admin/saude') {
      if (plano.atrasoSaude) await new Promise((r) => setTimeout(r, plano.atrasoSaude));
      const sa = plano.saude as any;
      return typeof sa.status === 'number' ? resp(sa) : json(200, sa);
    }
    if (req.method() === 'PATCH' && /^\/admin\/canais\//.test(caminho)) {
      if (plano.canalPatch === 'versao') return resp(erroApi('VERSAO_ALTERADA'));
      const nome = decodeURIComponent(u.pathname.split('/').pop() ?? '');
      return json(200, { nome, estado: body.ligado ? 'ligado' : 'desligado', versao: (body.versao ?? 1) + 1 });
    }
    if (chave === 'GET /admin/papeis/:contaId/:papel' || chave === 'GET /admin/papeis/c0000000-0000-4000-8000-000000000050/moderador') {
      return json(200, { conta_id: U(50), papel: 'moderador', concedido: plano.papelAtual, concedido_em: plano.papelAtual ? iso(3) : null });
    }
    if (req.method() === 'GET' && /^\/admin\/papeis\//.test(caminho)) {
      return json(200, { conta_id: U(50), papel: caminho.endsWith('admin') ? 'admin' : 'moderador', concedido: plano.papelAtual, concedido_em: plano.papelAtual ? iso(3) : null });
    }
    if (req.method() === 'PUT' && /^\/admin\/papeis\//.test(caminho)) return json(200, { conta_id: U(50), papel: 'moderador', concedido: true, concedido_em: iso(0) });
    if (req.method() === 'DELETE' && /^\/admin\/papeis\//.test(caminho)) return plano.retirar === 'ultimo' ? resp(erroApi('ULTIMO_ADMIN')) : json(204);
    return resp(erroApi('NAO_ENCONTRADO'));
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
  const armazenado = await page.evaluate(() => ({ l: localStorage.length, s: sessionStorage.length }));
  expect(csp, 'violações de CSP').toEqual([]);
  expect(lateral, `rolagem horizontal em ${page.url()} ${page.viewportSize()?.width}`).toBeLessThanOrEqual(0);
  expect(armazenado, 'nada em localStorage/sessionStorage').toEqual({ l: 0, s: 0 });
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
async function confirmarSenha(page: Page, botao: string | RegExp, senha = SENHA) {
  const d = page.getByRole('dialog');
  await d.getByLabel('Senha', { exact: true }).fill(senha);
  await d.getByRole('button', { name: botao }).click();
}
const fim = (s: Sessao) => s.page.context().close();

/* ------------------------------------------------------------ Privacidade: exportação */
test('exportação: pedido, preparo, link de 24 h e download', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/privacidade');
  await expect(s.page.getByText(/o link vale por 24 horas\. Dá para pedir uma vez por dia/)).toBeVisible();
  await s.page.getByRole('button', { name: 'Pedir exportação' }).click();
  await expect(s.page.getByText(/Arquivo pronto\. O link vale por 24 horas, até/)).toBeVisible();
  const baixar = s.page.getByRole('link', { name: 'Baixar meus dados' });
  await expect(baixar).toHaveAttribute('href', ID_EXPORT);
  await expect(baixar).toHaveAttribute('download', '');
  expect(chamadasDe(s, 'POST /conta/exportacoes')).toHaveLength(1);
  await limpo(s.page);
  await fim(s);
});

test('exportação: segunda tentativa do dia mostra o 429 em texto e sem culpa', async () => {
  const s = await abrir(390, 800, 'light', { exportacao: 'limite' });
  await ir(s, '/privacidade');
  await s.page.getByRole('button', { name: 'Pedir exportação' }).click();
  await expect(s.page.getByText(/Você já pediu a exportação de hoje\. O próximo pedido vale a partir de \d{2}\/\d{2}\/\d{4} às/)).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Pedir exportação' })).toBeVisible();
  await limpo(s.page);
  await fim(s);
});

/* ------------------------------------------------------------ Privacidade: exclusão */
test('exclusão: avisos, reautenticação, faixa agendada, cancelar e novo pedido', async () => {
  const s = await abrir(390, 900, 'light');
  await ir(s, '/privacidade');
  await expect(s.page.getByText('carência de 7 dias')).toBeVisible();
  await expect(s.page.getByRole('heading', { name: 'O que some no fim da carência' })).toBeVisible();
  await expect(s.page.getByRole('heading', { name: 'O que fica' })).toBeVisible();
  await s.page.getByRole('button', { name: 'Excluir minha conta' }).click();
  await expect(s.page.getByRole('dialog')).toBeVisible();
  // Senha errada: nada é enviado.
  await confirmarSenha(s.page, 'Excluir minha conta', 'errada');
  await expect(s.page.getByText('Senha incorreta. Confira e tente de novo.')).toBeVisible();
  expect(chamadasDe(s, 'POST /conta/exclusao')).toHaveLength(0);
  await confirmarSenha(s.page, 'Excluir minha conta');
  await expect(s.page.getByText(/Exclusão agendada para \d{2}\/\d{2}\/\d{4}\./)).toBeVisible();
  const ordem = s.chamadas.map((c) => c.chave).filter((c) => c === 'POST /auth/reautenticar' || c === 'POST /conta/exclusao');
  expect(ordem.slice(-2)).toEqual(['POST /auth/reautenticar', 'POST /conta/exclusao']);
  await s.page.screenshot({ path: `${CAPTURAS}/privacidade-agendada-390-claro.png`, fullPage: true });
  await limpo(s.page);
  await s.page.getByRole('button', { name: 'Cancelar a exclusão' }).click();
  await expect(s.page.getByText(/Exclusão cancelada/)).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Excluir minha conta' })).toBeVisible();
  expect(chamadasDe(s, 'DELETE /conta/exclusao')).toHaveLength(1);
  await fim(s);
});

test('exclusão: conta já em exclusão ao abrir mostra a faixa e permite cancelar', async () => {
  const s = await abrir(1280, 900, 'light', { estadoConta: 'em_exclusao' });
  await ir(s, '/privacidade');
  await expect(s.page.getByText(/marcada para exclusão/)).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Cancelar a exclusão' })).toBeVisible();
  await fim(s);
});

test('exclusão executada: cancelar depois da carência tira a pessoa da conta', async () => {
  const s = await abrir(1280, 900, 'light', { estadoConta: 'em_exclusao', cancelar: 'executando' });
  await ir(s, '/privacidade');
  await s.page.getByRole('button', { name: 'Cancelar a exclusão' }).click();
  await expect(s.page.getByRole('heading', { name: 'Sua conta foi excluída' })).toBeVisible();
  await expect(s.page.getByText(/você saiu da conta/)).toBeVisible();
  await fim(s);
});

/* ------------------------------------------------------------ Segurança */
test('segurança: sair de todos, trocar e-mail e pedir link de senha com reautenticação', async () => {
  const s = await abrir(390, 900, 'light');
  await ir(s, '/conta/seguranca');
  await expect(s.page.getByRole('heading', { level: 1, name: 'Segurança' })).toBeVisible();
  // E-mail
  await s.page.getByLabel('Novo e-mail').fill('invalido');
  await s.page.getByRole('button', { name: 'Trocar o e-mail' }).click();
  await expect(s.page.getByText('Digite um e-mail completo')).toBeVisible();
  await s.page.getByLabel('Novo e-mail').fill('nova@exemplo.com.br');
  await s.page.getByRole('button', { name: 'Trocar o e-mail' }).click();
  await confirmarSenha(s.page, 'Enviar o link');
  await expect(s.page.getByText(/Se nova@exemplo\.com\.br puder ser usado/)).toBeVisible();
  expect(chamadasDe(s, 'POST /conta/email')[0]?.body).toEqual({ novo_email: 'nova@exemplo.com.br', senha: expect.any(String) });
  // Senha
  await s.page.getByRole('button', { name: 'Enviar link para trocar a senha' }).click();
  await confirmarSenha(s.page, 'Enviar o link');
  await expect(s.page.getByText(/Link enviado/)).toBeVisible();
  expect(chamadasDe(s, 'POST /auth/recuperar')[0]?.body).toEqual({ email: 'alice@exemplo.com.br' });
  await limpo(s.page);
  // Sessões
  await s.page.getByRole('button', { name: 'Sair de todos os aparelhos' }).click();
  await expect(s.page).toHaveURL(/\/entrar$/);
  expect(chamadasDe(s, 'POST /auth/logout-todas')).toHaveLength(1);
  await fim(s);
});

test('segurança: visitante é convidado a entrar', async () => {
  const s = await abrir(1280, 800, 'light', { visitante: true });
  await ir(s, '/conta/seguranca');
  await expect(s.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await fim(s);
});

/* ------------------------------------------------------------ Administração: acesso e link */
test('acesso: não-admin não vê o link nem a tela; admin vê o link no cabeçalho e no celular', async () => {
  const u = await abrir(1280, 800, 'light', { papeis: ['usuario', 'moderador'] });
  await ir(u, '/');
  await expect(u.page.getByRole('link', { name: 'Moderação' }).first()).toBeVisible();
  await expect(u.page.getByRole('link', { name: 'Administração' })).toHaveCount(0);
  await ir(u, '/admin');
  await expect(u.page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();
  expect(u.chamadas.filter((c) => c.chave.startsWith('GET /admin'))).toHaveLength(0);
  await fim(u);
  const a = await abrir(1280, 800, 'light', { papeis: ['usuario', 'admin'] });
  await ir(a, '/');
  await expect(a.page.getByRole('link', { name: 'Administração' })).toBeVisible();
  await fim(a);
  const c = await abrir(390, 800, 'light', { papeis: ['usuario', 'admin'] });
  await ir(c, '/');
  await expect(c.page.getByRole('navigation', { name: 'Principal no celular' }).getByRole('link', { name: 'Admin' })).toBeVisible();
  await limpo(c.page);
  await fim(c);
});

/* ------------------------------------------------------------ Administração: canais */
test('canais: cada estado em texto com ícone; "sem dado" nunca vira Ok', async () => {
  const s = await abrir(1280, 1000, 'light', {
    papeis: ['usuario', 'admin'],
    saude: { ...saudePadrao(), canais: [canal('whatsapp', 'ligado', { ultima_checagem: '2026-12-01T17:10:00Z' }), canal('ia', 'aguardando_credencial', { erro_codigo: 'AGUARDANDO_CREDENCIAL' }), canal('facebook', 'desligado', { erro_codigo: 'FALHA_ENVIO' }), canal('email', 'degradado', { ultima_checagem: '2026-12-01T17:12:00Z', erro_codigo: 'TEMPO_ESGOTADO' })] },
  });
  await ir(s, '/admin');
  const selos = s.page.locator('.selo-canal');
  await expect(selos.nth(0)).toContainText('WhatsApp: Ok');
  await expect(selos.nth(1)).toContainText('Identificação por foto (IA): Aguardando credencial');
  await expect(selos.nth(2)).toContainText('Facebook: Desligado');
  await expect(selos.nth(3)).toContainText('E-mail: Degradado');
  for (let i = 0; i < 4; i++) await expect(selos.nth(i).locator('svg')).toHaveCount(1);
  await expect(s.page.getByText('Última checagem').first()).toBeVisible();
  await expect(s.page.getByText('Último erro').first()).toBeVisible();
  // v6: checagem e erro vêm do servidor (código traduzido), em vez de "sem registro" fixo.
  const itens = s.page.locator('.adm-canal');
  await expect(itens.nth(0)).toContainText('01/12/2026');
  await expect(itens.nth(0)).toContainText('nenhum');
  await expect(itens.nth(1)).toContainText('sem registro');
  await expect(itens.nth(1)).not.toContainText('código');   // AGUARDANDO_CREDENCIAL: o selo já diz
  await expect(itens.nth(2)).toContainText('O envio de uma mensagem falhou');
  await expect(itens.nth(3)).toContainText('O serviço demorou demais para responder');
  await fim(s);
  const v = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), canais: [canal('whatsapp', 'sem_dado')] } });
  await ir(v, '/admin');
  await expect(v.page.locator('.selo-canal')).toContainText('WhatsApp: Sem dado');
  await expect(v.page.locator('.selo-canal')).not.toContainText(/Ok/);
  await fim(v);
});

test('canais: desligar e ligar pedem senha e confirmação; envia versão; conflito atualiza', async () => {
  const s = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'] });
  await ir(s, '/admin');
  await s.page.getByRole('button', { name: 'Desligar WhatsApp' }).click();
  await expect(s.page.getByRole('dialog').getByRole('heading', { name: 'Desligar WhatsApp?' })).toBeVisible();
  await expect(s.page.getByRole('dialog')).toContainText('registro de auditoria');
  expect(chamadasDe(s, 'PATCH /admin/canais/whatsapp')).toHaveLength(0);
  await confirmarSenha(s.page, 'Desligar WhatsApp');
  await expect(s.page.getByText(/WhatsApp: desligado\. A mudança ficou no registro de auditoria/)).toBeVisible();
  expect(chamadasDe(s, 'PATCH /admin/canais/whatsapp')[0]?.body).toEqual({ ligado: false, versao: 1 });
  await expect(s.page.locator('.selo-canal').first()).toContainText('WhatsApp: Desligado');
  await s.page.getByRole('button', { name: 'Ligar WhatsApp' }).click();
  await confirmarSenha(s.page, 'Ligar WhatsApp');
  await expect.poll(() => chamadasDe(s, 'PATCH /admin/canais/whatsapp').length).toBe(2);
  expect(chamadasDe(s, 'PATCH /admin/canais/whatsapp')[1]?.body).toEqual({ ligado: true, versao: 2 });
  // Canal aguardando credencial não liga e diz por quê.
  await expect(s.page.getByText('Cadastre a credencial antes de ligar.')).toBeVisible();
  await fim(s);
  const c = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], canalPatch: 'versao' });
  await ir(c, '/admin');
  await c.page.getByRole('button', { name: 'Desligar WhatsApp' }).click();
  await confirmarSenha(c.page, 'Desligar WhatsApp');
  await expect(c.page.getByText(/mudou depois que você abriu o painel/)).toBeVisible();
  expect(chamadasDe(c, 'GET /admin/saude').length).toBeGreaterThanOrEqual(2);
  await fim(c);
  // v6: a versão vem da leitura (antes a tela mandava 1 e, depois de um ajuste, o painel recarregado dava conflito para sempre).
  const v = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), canais: [canal('whatsapp', 'ligado', { versao: 7 })] } });
  await ir(v, '/admin');
  await v.page.getByRole('button', { name: 'Desligar WhatsApp' }).click();
  await confirmarSenha(v.page, 'Desligar WhatsApp');
  await expect.poll(() => chamadasDe(v, 'PATCH /admin/canais/whatsapp').length).toBe(1);
  expect(chamadasDe(v, 'PATCH /admin/canais/whatsapp')[0]?.body).toEqual({ ligado: false, versao: 7 });
  await v.page.getByRole('button', { name: 'Ligar WhatsApp' }).click();
  await confirmarSenha(v.page, 'Ligar WhatsApp');
  await expect.poll(() => chamadasDe(v, 'PATCH /admin/canais/whatsapp').length).toBe(2);
  expect(chamadasDe(v, 'PATCH /admin/canais/whatsapp')[1]?.body).toEqual({ ligado: true, versao: 8 });
  await fim(v);
});

/* ------------------------------------------------------------ Administração: cotas e backup */
test('cotas: 50% ok, 85% aviso, 97% bloqueio e sem dado, sempre com texto', async () => {
  const casos: [number | null, number | null, RegExp, RegExp][] = [
    [50, 85, /50% usado/, /Perto do limite/],
    [97, null, /97% usado/, /Limite atingido \(95%\)/],
  ];
  for (const [banco, arq, a, b] of casos) {
    const s = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), uso: { banco_percentual: banco, arquivos_percentual: arq } } });
    await ir(s, '/admin');
    const cotas = s.page.locator('.adm-cota');
    await expect(cotas.nth(0)).toContainText(a);
    if (banco === 50) {
      await expect(cotas.nth(0)).toContainText('Dentro do limite');
      await expect(cotas.nth(1)).toContainText(b);
      await expect(cotas.nth(1)).toContainText('85% usado');
    } else {
      await expect(cotas.nth(0)).toContainText(b);
      await expect(cotas.nth(1)).toContainText('Sem dado');
      await expect(cotas.nth(1)).not.toContainText('Dentro do limite');
    }
    await expect(s.page.getByRole('meter').first()).toHaveAttribute('aria-label', /usado|sem dado/);
    await fim(s);
  }
  const v = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), uso: { banco_percentual: null, arquivos_percentual: null }, ultimo_backup: { estado: 'sem_dado', em: null } } });
  await ir(v, '/admin');
  await expect(v.page.getByText('Sem dado', { exact: true })).toHaveCount(3); // 2 cotas + cópia completa
  await expect(v.page.getByText(/Nenhum backup registrado ainda/)).toBeVisible();
  await fim(v);
});

test('contador da IA por foto: dentro, perto e no teto do dia, sempre com texto', async () => {
  const casos: [number, number, RegExp, RegExp][] = [
    [12, 200, /12 de 200 hoje/, /Dentro do teto do dia/],
    [170, 200, /170 de 200 hoje/, /Perto do teto do dia/],
    [200, 200, /200 de 200 hoje/, /Teto do dia atingido/],
    [0, 0, /0 de 0 hoje/, /Teto do dia atingido/]
  ];
  for (const [chamadas, teto, numero, texto] of casos) {
    const s = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), ia: { chamadas_hoje: chamadas, teto_dia: teto } } });
    await ir(s, '/admin');
    const ia = s.page.locator('.adm-cota').filter({ hasText: 'IA por foto' });
    await expect(ia).toContainText(numero);
    await expect(ia).toContainText(texto);
    await expect(ia.getByRole('meter')).toHaveAttribute('aria-label', /IA por foto: \d+ de \d+ hoje/);
    await fim(s);
  }
  // banco ainda sem a 0242: "sem dado", nunca alarme de teto
  const v = await abrir(1280, 1000, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), ia: null } });
  await ir(v, '/admin');
  const semDado = v.page.locator('.adm-cota').filter({ hasText: 'IA por foto' });
  await expect(semDado).toContainText('Sem dado');
  await expect(semDado).not.toContainText('Teto do dia atingido');
  await fim(v);
});

test('backup: 26 h sem cópia, prazos 30/14/1/sem data, restaurado e cadastro fechado, sempre com texto', async () => {
  for (const [larg, esquema] of [[1280, 'light'], [390, 'dark']] as const) {
    const s = await abrir(larg, 1400, esquema, { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(),
      ultimo_backup: { estado: 'falhou', em: iso(2, 3) },
      prazos: [{ nome: 'oauth_drive', alerta: '14', vence_em: iso(-10, 0) }, { nome: 'disparo', alerta: 'sem_dado', vence_em: null }],
      operacao: { restaurado: true, cadastro_fechado: true } } });
    await ir(s, '/admin');
    await expect(s.page.getByText(/Banco restaurado de um backup/)).toBeVisible();
    await expect(s.page.getByText(/Novos cadastros fechados/)).toBeVisible();
    await expect(s.page.getByText('Nenhuma cópia completa nas últimas 26 horas.', { exact: false })).toBeVisible();
    await expect(s.page.getByText(/Faltam menos de 14 dias/)).toBeVisible();
    await expect(s.page.getByText(/Sem data de vencimento cadastrada/)).toBeVisible();
    await expect(s.page.getByText('Sem data', { exact: true })).toBeVisible();
    await s.page.screenshot({ path: `${CAPTURAS}/admin-backup-${larg}-${esquema === 'light' ? 'claro' : 'escuro'}.png`, fullPage: true });
    await fim(s);
  }
});

/* ------------------------------------------------------------ Administração: papéis */
test('papéis: consultar, conceder com motivo e senha, retirar, último admin', async () => {
  const s = await abrir(1280, 1200, 'light', { papeis: ['usuario', 'admin'] });
  await ir(s, '/admin');
  await s.page.getByLabel('Identificador da conta').fill('abc');
  await s.page.getByRole('button', { name: 'Consultar' }).click();
  await expect(s.page.getByText(/Cole o identificador da conta/)).toBeVisible();
  await s.page.getByLabel('Identificador da conta').fill(U(50));
  await s.page.getByRole('button', { name: 'Consultar' }).click();
  await expect(s.page.getByText('Esta conta não é moderador.')).toBeVisible();
  await s.page.getByRole('button', { name: 'Conceder o papel de moderador' }).click();
  await expect(s.page.getByText(/Explique o motivo em pelo menos 5 letras/)).toBeVisible();
  await s.page.getByLabel('Motivo').fill('Ajuda na fila de anúncios');
  await s.page.getByRole('button', { name: 'Conceder o papel de moderador' }).click();
  await confirmarSenha(s.page, 'Conceder o papel');
  await expect(s.page.getByText(/Papel de moderador concedido/)).toBeVisible();
  expect(chamadasDe(s, 'PUT /admin/papeis/:id/moderador')[0]?.body).toEqual({ motivo: 'Ajuda na fila de anúncios' });
  await s.page.getByRole('button', { name: 'Retirar o papel de moderador' }).click();
  await confirmarSenha(s.page, 'Retirar o papel');
  await expect(s.page.getByText(/Papel de moderador retirado/)).toBeVisible();
  expect(chamadasDe(s, 'DELETE /admin/papeis/:id/moderador')).toHaveLength(1);
  await fim(s);
  const u = await abrir(1280, 1200, 'light', { papeis: ['usuario', 'admin'], papelAtual: true, retirar: 'ultimo' });
  await ir(u, '/admin');
  await u.page.getByLabel('Identificador da conta').fill(U(50));
  await u.page.getByLabel('Papel', { exact: true }).selectOption('admin');
  await u.page.getByRole('button', { name: 'Consultar' }).click();
  await u.page.getByRole('button', { name: 'Retirar o papel de administrador' }).click();
  await confirmarSenha(u.page, 'Retirar o papel');
  await expect(u.page.getByText('Não dá para retirar o último administrador. Conceda o papel a outra pessoa antes.')).toBeVisible();
  await fim(u);
});

/* ------------------------------------------------------------ Estados: erro, 503, carregando, vazio */
test('admin: erro 503, limite 429, carregando e canais vazios', async () => {
  const e = await abrir(390, 800, 'light', { papeis: ['usuario', 'admin'], saude: erroApi('INDISPONIVEL') });
  await ir(e, '/admin');
  await expect(e.page.getByText('O serviço está fora do ar agora. Tente de novo em alguns minutos.')).toBeVisible();
  await expect(e.page.getByRole('button', { name: 'Tentar de novo' })).toBeVisible();
  await limpo(e.page);
  await fim(e);
  const l = await abrir(390, 800, 'light', { papeis: ['usuario', 'admin'], saude: erroApi('LIMITE_ATINGIDO') });
  await ir(l, '/admin');
  await expect(l.page.getByText(/Muitas tentativas por aqui/)).toBeVisible();
  await fim(l);
  const c = await abrir(390, 800, 'light', { papeis: ['usuario', 'admin'], atrasoSaude: 1500 });
  await c.page.goto(urlWeb + '/admin');
  await expect(c.page.getByText('Carregando o painel de saúde…')).toBeVisible();
  await expect(c.page.getByRole('heading', { name: 'Administração' })).toBeVisible();
  await fim(c);
  const v = await abrir(390, 800, 'light', { papeis: ['usuario', 'admin'], saude: { ...saudePadrao(), canais: [] } });
  await ir(v, '/admin');
  await expect(v.page.getByText('Nenhum canal cadastrado ainda.')).toBeVisible();
  await fim(v);
});

test('privacidade: erro 503 ao carregar mostra o problema e a saída', async () => {
  const s = await abrir(390, 800, 'light');
  await s.page.context().route('**/api/conta/consentimentos', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify(erroApi('INDISPONIVEL').body) }));
  await ir(s, '/privacidade');
  await expect(s.page.getByText('O serviço está fora do ar agora. Tente de novo em alguns minutos.')).toBeVisible();
  await fim(s);
});

/* ------------------------------------------------------------ Acessibilidade, largura e capturas */
for (const esquema of ['light', 'dark'] as const) {
  test(`axe e larguras (${esquema}): privacidade agendada, segurança e administração`, async () => {
    for (const larg of [390, 768, 1280]) {
      const s = await abrir(larg, larg === 1280 ? 1000 : 900, esquema, { papeis: ['usuario', 'admin'], estadoConta: 'em_exclusao', saude: { ...saudePadrao(), uso: { banco_percentual: 97, arquivos_percentual: null } } });
      for (const rota of ['/privacidade', '/conta/seguranca', '/admin']) {
        await ir(s, rota);
        if (rota === '/admin') await expect(s.page.getByRole('heading', { name: 'Papéis' })).toBeVisible();
        else await expect(s.page.getByRole('heading', { level: 1 })).toBeVisible();
        await limpo(s.page);
        expect(await axe(s.page), `${rota} ${larg} ${esquema}`).toEqual([]);
        if (rota === '/admin' && larg === 1280) await s.page.screenshot({ path: `${CAPTURAS}/admin-1280-${esquema === 'light' ? 'claro' : 'escuro'}.png`, fullPage: true });
        if (rota === '/admin' && larg === 390) await s.page.screenshot({ path: `${CAPTURAS}/admin-390-${esquema === 'light' ? 'claro' : 'escuro'}.png`, fullPage: true });
        if (rota === '/conta/seguranca' && larg === 390) await s.page.screenshot({ path: `${CAPTURAS}/seguranca-390-${esquema === 'light' ? 'claro' : 'escuro'}.png`, fullPage: true });
        if (rota === '/privacidade' && larg === 1280) await s.page.screenshot({ path: `${CAPTURAS}/privacidade-1280-${esquema === 'light' ? 'claro' : 'escuro'}.png`, fullPage: true });
      }
      await fim(s);
    }
  });
}

test('axe com o diálogo de senha aberto (excluir conta, tema escuro)', async () => {
  const s = await abrir(390, 800, 'dark');
  await ir(s, '/privacidade');
  await s.page.getByRole('button', { name: 'Excluir minha conta' }).click();
  await expect(s.page.getByRole('dialog')).toBeVisible();
  expect(await axe(s.page)).toEqual([]);
  await s.page.screenshot({ path: `${CAPTURAS}/privacidade-dialogo-390-escuro.png` });
  await fim(s);
});
