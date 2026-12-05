/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * L4F-a: telas da moderação, no Edge, contra a página montada (vite preview com a CSP do BFF).
 * As filas e os detalhes (o backend L4B1 ainda não existe) são simulados só aqui, em apps/web.
 * Cada decisão passa antes pelo simulador de contrato, que confere o pedido pelos esquemas congelados.
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_L4FA_DIR ?? 'D:/Temp/balcao-l4f-a/capturas';
const RAIZ = resolve(__dirname, '..');
const RAIZ_REPO = resolve(RAIZ, '..', '..');
const axeFonte = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');

let sim: ChildProcess;
let urlSim = '';
let servidor: PreviewServer;
let urlWeb = '';
let navegador: Browser;

test.beforeAll(async () => {
  mkdirSync(CAPTURAS, { recursive: true });
  sim = spawn(process.execPath, ['tests/simuladores/contrato/servidor.ts', '--porta', '0', '--encerrar-ao-fechar-stdin', '--vida-max-s', '1500'], { cwd: RAIZ_REPO, stdio: ['pipe', 'pipe', 'inherit'] });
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
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4179, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
  sim?.stdin?.end();
  sim?.kill();
});

/* ------------------------------------------------------------ Fixtures do contrato */
type Json = Record<string, any>;
const U = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AGORA = Date.now();
const iso = (dias: number, horas = 0, min = 0) => new Date(AGORA - dias * 86_400_000 - horas * 3_600_000 - min * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const MOD = U(1);
const sessaoDe = (papeis: string[]) => ({
  visitante: false,
  conta: { id: MOD, nome: 'Moderadora Alice', uf: 'SP', email: 'alice@exemplo.com.br', email_confirmado: true, estado: 'ativa' },
  suspensao: null,
  papeis,
  escopo: 'completo',
  csrf: 'csrf-de-teste-com-mais-de-20-caracteres',
  reautenticado_ate: null,
});

function anuncio(n: number, over: Json = {}): Json {
  return {
    id: U(100 + n), codigo: `#NUM-${1100 + n}`, estado: 'pendente', tipo: 'moeda', categoria: 'peca_avulsa', titulo: `Moeda 500 réis 1908 Rodrigues Alves, bronze-alumínio (${n})`,
    descricao: 'Moeda em bom estado, com pátina natural e marcas leves de circulação.\nSem defeitos graves.',
    preco_centavos: 4500, preco_formatado: 'R$ 45,00', quantidade: 1, replica: false, campos_dominio: { pais: 'Brasil', material: 'bronze-alumínio', peso: 5.1 },
    fotos: [
      { id: U(200 + n * 3), papel: 'anverso', ordem: 0, alt: 'Frente da moeda', url_privada: `/midia/${U(200 + n * 3)}/g`, largura: 1200, altura: 1200 },
      { id: U(201 + n * 3), papel: 'reverso', ordem: 1, alt: 'Verso da moeda', url_privada: `/midia/${U(201 + n * 3)}/g`, largura: 1200, altura: 1200 },
      { id: U(202 + n * 3), papel: 'detalhe', ordem: 2, alt: 'Detalhe da borda', url_privada: `/midia/${U(202 + n * 3)}/g`, largura: 1200, altura: 1200 },
    ],
    pausas_abertas: [], decisao_recente: null, versao: 3, criado_em: iso(4), atualizado_em: iso(3), ...over,
  };
}
interface CasoA { a: Json; enviado: string; dono: Json; historico?: Json[]; origem?: string; repetidas?: string[]; ia?: Json | null }
const dono = (n: number, nova = false) => ({ id: U(50 + n), nome: `Vendedor ${n}`, uf: 'MG', conta_nova: nova });
const HIST = [
  { em: iso(30), tipo: 'anuncio_aprovado', resumo: 'Anúncio #NUM-0990 aprovado (cédula 1 mil réis).' },
  { em: iso(12), tipo: 'denuncia_improcedente', resumo: 'Denúncia por foto de terceiros: improcedente.' },
];
const planoPadrao = () => ({
  anuncios: [
    { a: anuncio(1), enviado: iso(3, 4), dono: dono(1), historico: HIST },
    { a: anuncio(2, { pausas_abertas: [{ origem: 'denuncia', desde: iso(1) }] }), enviado: iso(0, 5, 20), dono: dono(2, true), historico: [] },
    { a: anuncio(3), enviado: iso(0, 0, 12), dono: { id: MOD, nome: 'Moderadora Alice', uf: 'SP', conta_nova: false }, historico: [] },
  ] as CasoA[],
  denuncias: [
    { id: U(300), alvo_tipo: 'anuncio', alvo_id: U(105), denuncias_no_alvo: 1, motivo: 'Foto de outra pessoa', criada_em: iso(0, 3) },
    { id: U(301), alvo_tipo: 'anuncio', alvo_id: U(106), denuncias_no_alvo: 3, motivo: 'Preço enganoso', criada_em: iso(2) },
    { id: U(302), alvo_tipo: 'anuncio', alvo_id: U(106), denuncias_no_alvo: 3, motivo: 'Peça falsificada', criada_em: iso(0, 8) },
    { id: U(303), alvo_tipo: 'anuncio', alvo_id: U(106), denuncias_no_alvo: 3, motivo: 'Contato no texto', criada_em: iso(0, 1) },
    { id: U(304), alvo_tipo: 'conta', alvo_id: U(77), denuncias_no_alvo: 1, motivo: 'Assédio nas mensagens', criada_em: iso(1, 2) },
  ] as Json[],
  contestacoes: [
    { id: U(400), decisao_id: U(410), criada_em: iso(1, 6), voce: false },
    { id: U(401), decisao_id: U(411), criada_em: iso(0, 9), voce: true },
  ] as Json[],
});
type Resp = { status: number; body?: unknown } | undefined;
type Plano = ReturnType<typeof planoPadrao> & { papeis?: string[]; visitante?: boolean; erros?: Record<string, string>; custom?: Record<string, () => Resp>; filaVazia?: boolean };

const STATUS: Record<string, number> = { JA_DECIDIDO: 409, VERSAO_ALTERADA: 409, CASO_PROPRIO: 403, MODERADOR_DIFERENTE_OBRIGATORIO: 409, ESPERA_24H: 409, LIMITE_ATINGIDO: 429, INDISPONIVEL: 503, REAUTENTICACAO_INCOMPLETA: 403 };
const erroApi = (codigo: string, extra: Json = {}): Resp => ({ status: STATUS[codigo] ?? 409, body: { erro: { codigo, mensagem: 'Erro simulado.', ...extra }, requisicao_id: U(999) } });
const naoAchou = { status: 404, body: { erro: { codigo: 'NAO_ENCONTRADO', mensagem: 'Não encontrado.' }, requisicao_id: U(999) } };

interface Sessao { page: Page; chamadas: { chave: string; url: URL; body: any }[]; plano: Plano }

async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', parcial: Partial<Plano> = {}): Promise<Sessao> {
  const plano: Plano = { ...planoPadrao(), papeis: ['usuario', 'moderador'], ...parcial };
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const s: Sessao = { page, chamadas: [], plano };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await ctx.route('**/midia/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="#d9dce1"/><circle cx="400" cy="400" r="300" fill="#a9b4c9"/><circle cx="400" cy="400" r="262" fill="none" stroke="#12151c" stroke-opacity=".35" stroke-width="10"/><circle cx="640" cy="160" r="26" fill="#12151c"/></svg>` }),
  );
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
    const json = (status: number, corpo?: unknown) => route.fulfill({ status, contentType: 'application/json', body: corpo === undefined ? '' : JSON.stringify(corpo) });
    const resp = (r: NonNullable<Resp>) => json(r.status, r.body);
    const id = /\/([0-9a-f]{8}-[0-9a-f-]{27})/.exec(caminho)?.[1];
    const c = plano.custom?.[chave]?.();
    if (c) return resp(c);
    /** Passa o pedido pelo simulador de contrato; devolve a resposta dele (valida corpo, cabeçalhos e o erro pedido). */
    const pelaSim = async () => {
      const cab = { ...req.headers() };
      const e = plano.erros?.[chave];
      if (e) cab['x-simular-erro'] = e;
      return route.fetch({ url: `${urlSim}${u.pathname}${u.search}`, headers: cab });
    };

    if (chave === 'GET /sessao') return json(200, plano.visitante ? { visitante: true } : sessaoDe(plano.papeis ?? ['usuario']));
    if (chave === 'GET /moderacao/anuncios') {
      const itens = plano.filaVazia ? [] : plano.anuncios.map((x) => ({ id: x.a.id, codigo: x.a.codigo, titulo: x.a.titulo, estado: x.a.estado, enviado_em: x.enviado, pausas_abertas: x.a.pausas_abertas.map((p: Json) => p.origem) })).sort((a, b) => a.enviado_em.localeCompare(b.enviado_em));
      return json(200, { itens, proximo_cursor: null });
    }
    if (chave === 'GET /moderacao/denuncias') return json(200, { itens: plano.filaVazia ? [] : plano.denuncias, proximo_cursor: null });
    if (chave === 'GET /moderacao/contestacoes') return json(200, { itens: plano.filaVazia ? [] : plano.contestacoes.map((k) => ({ id: k.id, decisao_id: k.decisao_id, criada_em: k.criada_em })), proximo_cursor: null });
    if (req.method() === 'GET' && /^\/moderacao\/(anuncios|denuncias|contestacoes)\//.test(caminho)) {
      const tipo = caminho.split('/')[2];
      if (tipo === 'anuncios') {
        const x = plano.anuncios.find((y) => y.a.id === id);
        if (!x) return resp(naoAchou);
        return json(200, { tipo, anuncio: x.a, origem: x.origem ?? 'web', dono: x.dono, historico: x.historico ?? [], historico_preco: [{ em: iso(4), preco_centavos: 6000 }, { em: iso(3), preco_centavos: 4500 }], fotos_em_outras_contas: x.repetidas ?? [], ia: x.ia ?? null });
      }
      if (tipo === 'denuncias') {
        const d = plano.denuncias.find((y) => y.id === id);
        if (!d) return resp(naoAchou);
        const item = { ...d };
        delete item.denuncias_no_alvo;
        return json(200, { tipo, item, versao: 7, texto: d.id === U(304) ? null : 'A foto parece ser de um catálogo de leilão, não da peça à venda.', historico: [] });
      }
      const k = plano.contestacoes.find((y) => y.id === id);
      if (!k) return resp(naoAchou);
      return json(200, {
        tipo,
        item: { id: k.id, decisao_id: k.decisao_id, texto: 'As duas fotos estão na descrição e a peça é minha. Segue o verso nítido, tirado hoje.', estado: 'aberta', criada_em: k.criada_em, resultado_em: null },
        decisao: { id: k.decisao_id, alvo_tipo: 'anuncio', alvo_resumo: 'Moeda de 2 mil réis, 1938, prata 900', tipo: 'recusa', motivo: 'Fotos insuficientes', em: iso(2), contestavel_ate: iso(-5), contestada: true },
        decisor_anterior_e_voce: k.voce,
        versao: 5,
        historico: [{ em: iso(2), tipo: 'recusa', resumo: 'Anúncio recusado: fotos insuficientes.' }],
      });
    }
    if (/^POST \/moderacao\/(anuncios|denuncias|contestacoes)\/:id\/decisao$/.test(chave) || chave === 'POST /moderacao/contas/:id/sancoes' || chave === 'POST /moderacao/sancoes/:id/encerrar') {
      const r = await pelaSim();
      if (r.status() >= 400) return route.fulfill({ response: r });
      if (chave === 'POST /moderacao/contas/:id/sancoes') return json(201, { sancao_id: U(900), tipo: body.tipo, fim: body.fim ?? null, encerrada: false, versao: 1 });
      if (chave === 'POST /moderacao/sancoes/:id/encerrar') return json(200, { sancao_id: id, tipo: 'suspensao', fim: null, encerrada: true, versao: body.versao + 1 });
      const unico = chave.includes('contestacoes') && plano.contestacoes.find((y) => y.id === id)?.voce;
      if (chave.includes('anuncios')) plano.anuncios = plano.anuncios.filter((y) => y.a.id !== id);
      if (chave.includes('denuncias')) plano.denuncias = plano.denuncias.filter((y) => y.id !== id);
      if (chave.includes('contestacoes')) plano.contestacoes = plano.contestacoes.filter((y) => y.id !== id);
      return json(200, { decisao_id: U(901), estado: 'ok', versao: 4, revisao_sem_segundo_moderador: Boolean(unico) });
    }
    return resp(naoAchou);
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
  expect(lateral, 'rolagem horizontal').toBeLessThanOrEqual(0);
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
const marcarTudo = async (p: Page) => {
  for (const t of ['Fotos da peça', 'Título e descrição', 'Não é item proibido', 'Réplica está', 'Sem telefone']) await p.getByLabel(new RegExp(`^${t}`)).check();
};
const chamadasDe = (s: Sessao, chave: string) => s.chamadas.filter((c) => c.chave === chave);
const abrirCaso = (p: Page, nome: RegExp) => p.getByRole('button', { name: nome }).click();
const DECISAO_ANUNCIO = 'POST /moderacao/anuncios/:id/decisao';

/* ------------------------------------------------------------ Acesso */
test('acesso: sem papel de moderação a rota some; visitante é convidado a entrar', async () => {
  const u = await abrir(1280, 800, 'light', { papeis: ['usuario'] });
  await ir(u, '/moderacao');
  await expect(u.page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();
  expect(u.chamadas.filter((c) => c.chave.startsWith('GET /moderacao'))).toHaveLength(0);
  const v = await abrir(1280, 800, 'light', { visitante: true });
  await ir(v, '/moderacao');
  await expect(v.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await u.page.context().close();
  await v.page.context().close();
});

/* ------------------------------------------------------------ Fila e análise de anúncios */
test('fila de anúncios: mais antigo primeiro, idade em destaque; análise com fotos e histórico', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  const itens = s.page.locator('.mod-item');
  await expect(itens).toHaveCount(3);
  await expect(itens.nth(0)).toContainText('3 d 4 h');
  await expect(itens.nth(0)).toContainText('(1)');
  await expect(itens.nth(1)).toContainText('5 h 20 min');
  await expect(itens.nth(2)).toContainText('12 min');
  await expect(itens.nth(1)).toContainText('Pausa por denúncias');
  await expect(s.page.getByRole('link', { name: /Anúncios 3/ })).toHaveAttribute('aria-current', 'page');
  await abrirCaso(s.page, /\(1\)/);
  await expect(s.page.getByRole('heading', { level: 2, name: /Rodrigues Alves.*\(1\)/ })).toBeFocused();
  await expect(s.page.locator('.mod-foto img')).toBeVisible();
  const caixa = await s.page.locator('.mod-foto img').boundingBox();
  expect(caixa?.width ?? 0).toBeGreaterThan(380);
  await s.page.getByRole('button', { name: /Verso, foto 2 de 3/ }).click();
  await expect(s.page.locator('.mod-foto figcaption')).toContainText('Verso: Verso da moeda');
  await expect(s.page.getByText('Vendedor 1').first()).toBeVisible();
  await expect(s.page.getByText('Denúncia por foto de terceiros: improcedente.')).toBeVisible();
  expect(new URL(s.page.url()).searchParams.get('caso')).toBe(U(101));
  // A20: sem foto igual em outra conta, nenhum aviso
  await expect(s.page.getByText(/Foto igual em anúncio de outra conta/)).toHaveCount(0);
  await limpo(s.page);
  await s.page.context().close();
});

test('A20: foto igual em anúncio de outra conta aparece como aviso na análise, sem bloquear a aprovação', async () => {
  const plano = planoPadrao();
  plano.anuncios[0] = { ...plano.anuncios[0]!, repetidas: ['#NUM-2001', '#NUM-2002'] };
  const s = await abrir(390, 844, 'light', plano);
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await expect(s.page.getByText('Foto igual em anúncio de outra conta: #NUM-2001, #NUM-2002. Confira se a foto é do vendedor antes de aprovar.')).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Aprovar' })).toBeVisible();
  await limpo(s.page);
  await s.page.context().close();
});

test('aprovar exige a lista inteira; envia versão e lista; passa ao próximo caso', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  const aprovar = s.page.getByRole('button', { name: 'Aprovar' });
  await expect(aprovar).toHaveAttribute('aria-disabled', 'true');
  await expect(s.page.getByText('Marque os cinco itens da lista.')).toBeVisible();
  await aprovar.click({ force: true });
  expect(chamadasDe(s, DECISAO_ANUNCIO)).toHaveLength(0);
  await marcarTudo(s.page);
  await expect(aprovar).not.toHaveAttribute('aria-disabled', 'true');
  await aprovar.click();
  await expect(s.page.getByText(/aprovado\. Já aparece no site/)).toBeVisible();
  const [c] = chamadasDe(s, DECISAO_ANUNCIO);
  expect(c?.body).toEqual({ acao: 'aprovar', versao: 3, checklist: { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true } });
  await expect(s.page.locator('.mod-item')).toHaveCount(2);
  expect(new URL(s.page.url()).searchParams.get('caso')).toBe(U(102));
  await expect(s.page.getByRole('heading', { level: 2, name: /\(2\)/ })).toBeFocused();
  await s.page.context().close();
});

test('pausa de denúncia: aprovar pede confirmação explícita e envia encerrar_pausas', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(2\)/);
  await expect(s.page.getByText(/Pausas abertas: Pausa por denúncias/)).toBeVisible();
  await marcarTudo(s.page);
  const aprovar = s.page.getByRole('button', { name: 'Aprovar' });
  await expect(aprovar).toHaveAttribute('aria-disabled', 'true');
  await expect(s.page.getByText('Confirme que quer encerrar a pausa ao aprovar.')).toBeVisible();
  await s.page.getByLabel(/Encerrar a pausa/).check();
  await aprovar.click();
  await expect(s.page.getByText(/aprovado/)).toBeVisible();
  expect(chamadasDe(s, DECISAO_ANUNCIO)[0]?.body.encerrar_pausas).toBe(true);
  await s.page.context().close();
});

test('suspensão ou exclusão na conta bloqueia a aprovação, com o motivo escrito', async () => {
  const p = planoPadrao();
  p.anuncios[0]!.a.pausas_abertas = [{ origem: 'suspensao', desde: iso(1) }];
  const s = await abrir(1280, 900, 'light', { anuncios: p.anuncios });
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await marcarTudo(s.page);
  await expect(s.page.getByRole('button', { name: 'Aprovar' })).toHaveAttribute('aria-disabled', 'true');
  await expect(s.page.getByText('A conta está suspensa ou pediu a exclusão. Não dá para aprovar agora.')).toBeVisible();
  await s.page.context().close();
});

test('recusar: motivo obrigatório, motivo da lista e nota opcional', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await s.page.getByRole('button', { name: 'Recusar…' }).click();
  await s.page.getByRole('button', { name: 'Confirmar recusa' }).click();
  await expect(s.page.getByText('Escolha o motivo da recusa.')).toBeVisible();
  expect(chamadasDe(s, DECISAO_ANUNCIO)).toHaveLength(0);
  await s.page.getByLabel('Motivo da recusa').selectOption('fotos_insuficientes');
  await s.page.getByLabel(/Nota para o vendedor/).fill('Falta o verso com a borda visível.');
  await s.page.getByRole('button', { name: 'Confirmar recusa' }).click();
  await expect(s.page.getByText(/recusado\. O vendedor vê o motivo/)).toBeVisible();
  expect(chamadasDe(s, DECISAO_ANUNCIO)[0]?.body).toEqual({ acao: 'recusar', motivo: 'fotos_insuficientes', versao: 3, nota: 'Falta o verso com a borda visível.' });
  await s.page.context().close();
});

test('JA_DECIDIDO: avisa, não perde nada e oferece atualizar a fila', async () => {
  const s = await abrir(1280, 900, 'light', { erros: { [DECISAO_ANUNCIO]: 'JA_DECIDIDO' } });
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await marcarTudo(s.page);
  await s.page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(s.page.getByText('Outro moderador já decidiu este caso. Nada foi alterado pela sua ação.')).toBeVisible();
  await expect(s.page.getByText('Este caso já foi decidido por outro moderador. A fila está desatualizada.')).toBeVisible();
  s.plano.erros = {};
  s.plano.anuncios = s.plano.anuncios.slice(1);
  await s.page.getByRole('button', { name: 'Atualizar a fila' }).click();
  await expect(s.page.locator('.mod-item')).toHaveCount(2);
  await s.page.context().close();
});

test('VERSAO_ALTERADA: recarrega o caso e a nova decisão usa a versão nova', async () => {
  const s = await abrir(1280, 900, 'light', { erros: { [DECISAO_ANUNCIO]: 'VERSAO_ALTERADA' } });
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await marcarTudo(s.page);
  s.plano.anuncios[0]!.a.versao = 4;
  s.plano.anuncios[0]!.a.titulo += ' editado';
  await s.page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(s.page.getByText('O anúncio mudou depois que você abriu. Recarregamos os dados: confira de novo antes de decidir.')).toBeVisible();
  await expect(s.page.getByRole('heading', { level: 2, name: /editado/ })).toBeVisible();
  await expect(s.page.getByText(/versão 4/)).toBeVisible();
  s.plano.erros = {};
  await marcarTudo(s.page);
  await s.page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(s.page.getByText(/aprovado\. Já aparece no site/)).toBeVisible();
  expect(chamadasDe(s, DECISAO_ANUNCIO).map((c) => c.body.versao)).toEqual([3, 4]);
  await s.page.context().close();
});

test('releitura sem mudar a versão: o aviso aparece uma vez só, também depois de recarregar', async () => {
  const s = await abrir(1280, 900, 'light', { erros: { [DECISAO_ANUNCIO]: 'TRANSICAO_INVALIDA' } });
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await marcarTudo(s.page);
  const leiturasAntes = s.chamadas.length;
  await s.page.getByRole('button', { name: 'Aprovar' }).click();
  const texto = s.page.getByText('O estado do anúncio mudou e esta ação não vale mais.');
  await expect(texto).toHaveCount(1);
  await expect.poll(() => s.chamadas.slice(leiturasAntes).some((c) => c.chave === 'GET /moderacao/anuncios/:id')).toBe(true); // recarregou o caso
  await s.page.waitForLoadState('networkidle');
  await expect(texto).toHaveCount(1);
  await expect(s.page.getByRole('region', { name: 'Caso aberto' }).getByText('O estado do anúncio mudou')).toHaveCount(0);
  await s.page.context().close();
});

test('caso próprio: o moderador não aprova nem recusa o próprio anúncio', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(3\)/);
  await marcarTudo(s.page);
  await expect(s.page.getByRole('button', { name: 'Aprovar' })).toHaveAttribute('aria-disabled', 'true');
  await expect(s.page.getByRole('button', { name: 'Recusar…' })).toHaveAttribute('aria-disabled', 'true');
  await expect(s.page.getByText('Este anúncio é seu. Outro moderador precisa decidir.').first()).toBeVisible();
  await expect(s.page.getByRole('button', { name: 'Sancionar a conta…' })).toHaveCount(0);
  await s.page.getByRole('button', { name: 'Aprovar' }).click({ force: true });
  expect(chamadasDe(s, DECISAO_ANUNCIO)).toHaveLength(0);
  await s.page.context().close();
});

test('CASO_PROPRIO vindo do servidor também é explicado', async () => {
  const s = await abrir(1280, 900, 'light', { erros: { [DECISAO_ANUNCIO]: 'CASO_PROPRIO' } });
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await marcarTudo(s.page);
  await s.page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(s.page.getByText('Você não pode decidir um caso seu. Outro moderador precisa assumir.')).toBeVisible();
  await s.page.context().close();
});

/* ------------------------------------------------------------ Denúncias */
test('denúncias: três ou mais no mesmo alvo vêm primeiro, denunciante oculto, decisão com justificativa', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao?aba=denuncias');
  const itens = s.page.locator('.mod-item');
  await expect(itens).toHaveCount(5);
  for (const i of [0, 1, 2]) await expect(itens.nth(i)).toContainText('3 denúncias ou mais');
  await expect(itens.nth(0)).toContainText('Preço enganoso');
  await expect(itens.nth(3)).not.toContainText('3 denúncias ou mais');
  await abrirCaso(s.page, /Foto de outra pessoa/);
  await expect(s.page.getByText('Quem denunciou não aparece para a moderação.')).toBeVisible();
  await expect(s.page.getByText('A foto parece ser de um catálogo de leilão')).toBeVisible();
  await s.page.getByRole('button', { name: 'Registrar decisão' }).click();
  await expect(s.page.getByText('Diga se a denúncia procede.')).toBeVisible();
  await expect(s.page.getByText('Escolha o motivo.')).toBeVisible();
  await expect(s.page.getByText('Escreva a justificativa, com pelo menos 10 letras.')).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/denuncias/:id/decisao')).toHaveLength(0);
  await s.page.getByLabel('Procede', { exact: true }).check();
  await s.page.getByLabel('O que fazer').selectOption('pausar_anuncio');
  await s.page.getByLabel('Motivo', { exact: true }).selectOption('fraude');
  await s.page.getByLabel('Justificativa').fill('A foto é de um leilão de 2019.');
  await s.page.getByRole('button', { name: 'Registrar decisão' }).click();
  await expect(s.page.getByText('Denúncia decidida.')).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/denuncias/:id/decisao')[0]?.body).toMatchObject({ resultado: 'procedente', acao: 'pausar_anuncio', motivo: 'fraude', justificativa: 'A foto é de um leilão de 2019.', versao: 7 });
  await expect(s.page.locator('.mod-item')).toHaveCount(4);
  await s.page.context().close();
});

/* ------------------------------------------------------------ Contestações */
test('contestações: moderador único vê o aviso das 24 h e precisa de nova justificativa', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao?aba=contestacoes');
  await expect(s.page.locator('.mod-item')).toHaveCount(2);
  await s.page.locator('.mod-item').nth(0).click();
  await expect(s.page.getByRole('heading', { level: 2, name: /Contestação de uma recusa/ })).toBeVisible();
  await expect(s.page.getByText(/Você tomou a decisão contestada/)).toHaveCount(0);
  await s.page.locator('.mod-item').nth(1).click();
  await expect(s.page.getByText(/Você tomou a decisão contestada/)).toBeVisible();
  await expect(s.page.getByText(/só vale 24 horas depois da decisão e com uma nova justificativa/).first()).toBeVisible();
  await s.page.getByLabel('Procede', { exact: true }).check();
  await s.page.getByLabel('Motivo', { exact: true }).selectOption('fotos_insuficientes');
  await s.page.getByRole('button', { name: 'Registrar decisão' }).click();
  await expect(s.page.getByText('Escreva a nova justificativa, com pelo menos 10 letras.')).toBeVisible();
  s.plano.custom = { 'POST /moderacao/contestacoes/:id/decisao': () => erroApi('ESPERA_24H') };
  await s.page.getByLabel('Nova justificativa').fill('Revi as fotos novas: agora mostram o verso.');
  await s.page.getByRole('button', { name: 'Registrar decisão' }).click();
  await expect(s.page.getByText('Você é o único moderador que pode revisar. A revisão só vale 24 horas depois da decisão e com uma nova justificativa.')).toBeVisible();
  s.plano.custom = {};
  await s.page.getByRole('button', { name: 'Registrar decisão' }).click();
  await expect(s.page.getByText(/Revisão sem segundo moderador registrada e auditada/)).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/contestacoes/:id/decisao').at(-1)?.body).toMatchObject({ resultado: 'procedente', acao: 'restaurar', motivo: 'fotos_insuficientes', versao: 5 });
  await s.page.context().close();
});

test('contestações: com outro moderador disponível, o servidor manda deixar o caso', async () => {
  const s = await abrir(1280, 900, 'light', { custom: { 'POST /moderacao/contestacoes/:id/decisao': () => erroApi('MODERADOR_DIFERENTE_OBRIGATORIO') } });
  await ir(s, '/moderacao?aba=contestacoes');
  await s.page.locator('.mod-item').nth(1).click();
  await s.page.getByLabel('Não procede', { exact: true }).check();
  await s.page.getByLabel('Motivo', { exact: true }).selectOption('outro');
  await s.page.getByLabel('Nova justificativa').fill('Mantenho a recusa original.');
  await s.page.getByRole('button', { name: 'Registrar decisão' }).click();
  await expect(s.page.getByText('Há outro moderador disponível, e ele precisa revisar esta decisão. Deixe o caso para ele.')).toBeVisible();
  await s.page.context().close();
});

/* ------------------------------------------------------------ Sanções */
test('sanção: suspender exige motivo e prazo, pede confirmação e envia o fim; encerrar registra motivo', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  await abrirCaso(s.page, /\(1\)/);
  await s.page.getByRole('button', { name: 'Sancionar a conta…' }).click();
  await expect(s.page.getByRole('radio', { name: /Banir/ })).toHaveCount(0);
  await s.page.getByRole('button', { name: 'Revisar suspensão' }).click();
  await expect(s.page.getByText('Escolha o motivo da sanção.')).toBeVisible();
  await expect(s.page.getByText('Informe até quando a suspensão vale.')).toBeVisible();
  await s.page.locator('.mod-sancao').getByLabel('Motivo', { exact: true }).selectOption('abuso');
  await s.page.getByLabel(/Suspensa até/).fill('2020-01-01');
  await s.page.getByRole('button', { name: 'Revisar suspensão' }).click();
  await expect(s.page.getByText('Use uma data futura e válida.')).toBeVisible();
  const fim = new Date(AGORA + 10 * 86_400_000).toISOString().slice(0, 10);
  await s.page.getByLabel(/Suspensa até/).fill(fim);
  await s.page.getByRole('button', { name: 'Revisar suspensão' }).click();
  await expect(s.page.getByText(/Suspender Vendedor 1 até/)).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/contas/:id/sancoes')).toHaveLength(0);
  await s.page.getByRole('button', { name: 'Suspender a conta' }).click();
  await expect(s.page.getByText(/Conta suspensa até/)).toBeVisible();
  const corpo = chamadasDe(s, 'POST /moderacao/contas/:id/sancoes')[0]?.body;
  expect(corpo).toMatchObject({ tipo: 'suspensao', motivo: 'abuso' });
  expect(corpo.fim).toBe(new Date(`${fim}T23:59:59-03:00`).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  await s.page.getByLabel(/Encerrar esta sanção/).fill('ok');
  await s.page.getByRole('button', { name: 'Encerrar a sanção' }).click();
  await expect(s.page.getByText('Explique o motivo em pelo menos 5 letras.')).toBeVisible();
  await s.page.getByLabel(/Encerrar esta sanção/).fill('A pessoa se explicou.');
  await s.page.getByRole('button', { name: 'Encerrar a sanção' }).click();
  await expect(s.page.getByText('Sanção encerrada. A conta volta ao normal.')).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/sancoes/:id/encerrar')[0]?.body).toEqual({ motivo: 'A pessoa se explicou.', versao: 1 });
  await s.page.context().close();
});

test('sanção: banir só para admin, sem prazo; exigência de senha leva à reautenticação', async () => {
  const s = await abrir(1280, 900, 'light', { papeis: ['usuario', 'admin'] });
  await ir(s, '/moderacao?aba=denuncias');
  await abrirCaso(s.page, /Assédio nas mensagens/);
  await s.page.getByRole('button', { name: 'Sancionar a conta…' }).click();
  await s.page.getByRole('radio', { name: /Banir/ }).check();
  await expect(s.page.getByLabel(/Suspensa até/)).toHaveCount(0);
  await s.page.locator('.mod-sancao').getByLabel('Motivo', { exact: true }).selectOption('abuso');
  await s.page.getByRole('button', { name: 'Revisar banimento' }).click();
  await expect(s.page.getByText(/Banir esta conta, sem prazo\?/)).toBeVisible();
  s.plano.custom = { 'POST /moderacao/contas/:id/sancoes': () => erroApi('REAUTENTICACAO_INCOMPLETA') };
  await s.page.getByRole('button', { name: 'Banir a conta' }).click();
  await expect(s.page.getByRole('link', { name: 'Confirmar a senha' })).toHaveAttribute('href', '/reautenticar?voltar=/moderacao');
  s.plano.custom = {};
  await s.page.getByRole('button', { name: 'Banir a conta' }).click();
  await expect(s.page.getByText('Conta banida, sem prazo.')).toBeVisible();
  expect(chamadasDe(s, 'POST /moderacao/contas/:id/sancoes').at(-1)?.body).toEqual({ tipo: 'banimento', motivo: 'abuso' });
  await s.page.context().close();
});

/* ------------------------------------------------------------ Estados */
test('estados: fila vazia, erro 503 com nova tentativa, 429 com pausa e carregando', async () => {
  const v = await abrir(1280, 800, 'light', { filaVazia: true });
  await ir(v, '/moderacao');
  await expect(v.page.getByRole('heading', { name: 'Nenhum anúncio esperando' })).toBeVisible();
  await expect(v.page.getByRole('heading', { name: 'Escolha um caso na fila' })).toBeVisible();
  await v.page.context().close();

  let falhas = 2; // a tela pede a fila uma vez ao abrir e a mesma de novo ao tentar
  const e = await abrir(1280, 800, 'light', { custom: { 'GET /moderacao/anuncios': () => (falhas-- > 0 ? erroApi('INDISPONIVEL') : undefined) } });
  await ir(e, '/moderacao');
  await expect(e.page.getByText('O serviço está fora do ar agora. Tente de novo em alguns minutos.').first()).toBeVisible();
  falhas = 0;
  await e.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(e.page.locator('.mod-item')).toHaveCount(3);
  await e.page.context().close();

  const l = await abrir(1280, 800, 'light', { custom: { [DECISAO_ANUNCIO]: () => erroApi('LIMITE_ATINGIDO', { tentar_em: new Date(Date.now() + 90_000).toISOString() }) } });
  await ir(l, '/moderacao');
  await abrirCaso(l.page, /\(1\)/);
  await marcarTudo(l.page);
  await l.page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(l.page.getByText(/Muitas ações seguidas\. Por segurança, pedimos uma pausa antes da próxima decisão\. Volta em 1:/)).toBeVisible();
  await l.page.context().close();

  const c = await abrir(1280, 800, 'light');
  let solta: () => void = () => undefined;
  const trava = new Promise<void>((ok) => (solta = ok));
  await c.page.route('**/api/moderacao/denuncias*', async (r) => {
    await trava;
    await r.fallback();
  });
  await c.page.goto(`${urlWeb}/moderacao?aba=denuncias`);
  await expect(c.page.getByText('Carregando a fila…').first()).toBeAttached();
  solta();
  await expect(c.page.locator('.mod-item').first()).toBeVisible();
  await c.page.context().close();
});

test('caso que sumiu: avisa e volta à fila', async () => {
  const s = await abrir(1280, 800, 'light');
  await ir(s, `/moderacao?aba=anuncios&caso=${U(999)}`);
  await expect(s.page.getByRole('heading', { name: 'Este caso não está mais aqui' })).toBeVisible();
  await s.page.getByRole('button', { name: 'Voltar à fila' }).last().click();
  await expect(s.page.getByRole('heading', { name: 'Escolha um caso na fila' })).toBeVisible();
  await s.page.context().close();
});

/* ------------------------------------------------------------ Teclado */
test('teclado: setas andam pela fila, Enter abre o caso e o foco vai ao título', async () => {
  const s = await abrir(1280, 900, 'light');
  await ir(s, '/moderacao');
  await s.page.locator('.mod-item').first().focus();
  await s.page.keyboard.press('ArrowDown');
  await expect(s.page.locator('.mod-item').nth(1)).toBeFocused();
  await s.page.keyboard.press('ArrowUp');
  await s.page.keyboard.press('Enter');
  await expect(s.page.locator('#mod-titulo')).toBeFocused();
  let achou = false;
  for (let i = 0; i < 40 && !achou; i++) {
    await s.page.keyboard.press('Tab');
    achou = await s.page.evaluate(() => document.activeElement?.textContent === 'Aprovar');
  }
  expect(achou).toBe(true);
  await s.page.context().close();
});

/* ------------------------------------------------------------ Acessibilidade, medidas e capturas */
for (const esquema of ['light', 'dark'] as const) {
  test(`axe e capturas no tema ${esquema === 'light' ? 'claro' : 'escuro'}`, async () => {
    const s = await abrir(1280, 900, esquema);
    const p = s.page;
    await ir(s, '/moderacao');
    await abrirCaso(p, /\(1\)/);
    await p.getByRole('img', { name: 'Frente da moeda' }).waitFor();
    await p.evaluate(() => Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => undefined))));
    expect(await axe(p), 'fila + análise').toEqual([]);
    await p.screenshot({ path: `${CAPTURAS}/fila-analise-1280-${esquema}.png` });
    await marcarTudo(p);
    await p.getByRole('button', { name: 'Recusar…' }).click();
    expect(await axe(p), 'recusa aberta').toEqual([]);
    await p.screenshot({ path: `${CAPTURAS}/recusa-1280-${esquema}.png` });
    await p.getByRole('button', { name: 'Voltar' }).click();
    await p.getByRole('button', { name: 'Sancionar a conta…' }).click();
    await p.getByRole('button', { name: 'Revisar suspensão' }).click();
    expect(await axe(p), 'sanção com erros').toEqual([]);
    await abrirCaso(p, /\(2\)/);
    expect(await axe(p), 'com pausa').toEqual([]);
    await ir(s, '/moderacao?aba=denuncias');
    await abrirCaso(p, /Foto de outra pessoa/);
    await p.getByRole('button', { name: 'Registrar decisão' }).click();
    expect(await axe(p), 'denúncias').toEqual([]);
    await p.screenshot({ path: `${CAPTURAS}/denuncias-1280-${esquema}.png` });
    await ir(s, '/moderacao?aba=contestacoes');
    await p.locator('.mod-item').nth(1).click();
    expect(await axe(p), 'contestações').toEqual([]);
    await p.screenshot({ path: `${CAPTURAS}/contestacoes-1280-${esquema}.png` });
    await limpo(p);
    await p.context().close();
  });
}

for (const [larg, alt] of [[768, 1024], [390, 844], [360, 740]] as const) {
  test(`medidas: sem rolagem horizontal em ${larg} px, fila e caso`, async () => {
    const s = await abrir(larg, alt, 'light');
    const p = s.page;
    await ir(s, '/moderacao');
    await limpo(p);
    await p.screenshot({ path: `${CAPTURAS}/fila-${larg}.png` });
    await abrirCaso(p, /\(1\)/);
    await expect(p.getByRole('button', { name: 'Aprovar' })).toBeVisible();
    await limpo(p);
    await p.screenshot({ path: `${CAPTURAS}/analise-${larg}.png` });
    await p.getByRole('button', { name: 'Recusar…' }).click();
    await limpo(p);
    await p.screenshot({ path: `${CAPTURAS}/analise-${larg}-recusa.png` });
    expect(await axe(p)).toEqual([]);
    await p.context().close();
  });
}

/* ------------------------------------------------------------ M2: sugestões da IA na análise (A62) */
test('M2: a análise mostra os campos que vieram da IA e quais o vendedor alterou; sem IA, a seção não aparece', async () => {
  const dir = process.env.CAPTURAS_M2_DIR ?? 'D:/Temp/balcao-m2/capturas';
  const ia = {
    campos: [
      { campo: 'tipo', sugerido: 'moeda', alterado: false },
      { campo: 'titulo', sugerido: 'Moeda 500 réis 1908', alterado: true },
      { campo: 'pais', sugerido: 'Brasil', alterado: false },
      { campo: 'conservacao', sugerido: 'MBC', alterado: true },
    ],
    conferido_em: iso(0, 2),
  };
  for (const [w, h, tema] of [[1280, 900, 'light'], [1280, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']] as const) {
    const plano = planoPadrao();
    plano.anuncios[0] = { ...plano.anuncios[0]!, origem: 'ia', ia };
    const s = await abrir(w, h, tema, plano);
    await ir(s, '/moderacao');
    await abrirCaso(s.page, /\(1\)/);
    await expect(s.page.getByRole('heading', { name: 'Sugestões da IA' })).toBeVisible();
    await expect(s.page.getByText('Assistente de IA')).toBeVisible();
    const linhas = s.page.locator('table.mod-ia tbody tr');
    await expect(linhas).toHaveCount(4);
    await expect(linhas.nth(1)).toContainText('Título');
    await expect(linhas.nth(1)).toContainText('Moeda 500 réis 1908');
    await expect(linhas.nth(1)).toContainText('Alterado pelo vendedor');
    await expect(linhas.nth(2)).toContainText('Mantido');
    await expect(linhas.nth(3)).toContainText('Conservação (estimativa)');
    await s.page.locator('table.mod-ia').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await s.page.evaluate(() => window.scrollBy(0, -120));
    await s.page.screenshot({ path: `${dir}/moderacao-sugestoes-ia-${w}-${tema === 'light' ? 'claro' : 'escuro'}.png` });
    if (w === 1280 && tema === 'light') expect(await axe(s.page)).toEqual([]);
    await limpo(s.page);
    if (w === 1280) {
      await abrirCaso(s.page, /\(2\)/);
      await expect(s.page.getByRole('heading', { level: 2, name: /\(2\)/ })).toBeVisible();
      await expect(s.page.getByRole('heading', { name: 'Sugestões da IA' })).toHaveCount(0);
    }
    await s.page.context().close();
  }
});
