/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect, chromium, type Browser, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { resolve } from 'node:path';
import { preview, type PreviewServer } from 'vite';

/**
 * L3F-b: anunciar em etapas e meus anúncios, no Edge, contra a página montada (vite preview com a CSP do BFF).
 * O que o servidor ainda não faz (lote L3B1b) é simulado só aqui, em apps/web. O cliente já confere cada pedido e cada resposta pelo contrato congelado.
 * O simulador de contrato (127.0.0.1) responde o que não for simulado, inclusive os erros declarados (cabeçalho X-Simular-Erro).
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CAPTURAS = process.env.CAPTURAS_L3FB_DIR ?? 'D:/Temp/balcao-l3f-b/capturas';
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
  servidor = await preview({ root: RAIZ, configFile: resolve(RAIZ, 'vite.config.mts'), preview: { host: '127.0.0.1', port: 4178, strictPort: false, headers: { 'Content-Security-Policy': CSP } } });
  urlWeb = (servidor.resolvedUrls?.local[0] ?? '').replace(/\/$/, '');
  navegador = await chromium.launch({ channel: 'msedge', headless: true });
});
test.afterAll(async () => {
  await navegador?.close();
  await servidor?.close();
  sim?.stdin?.end();
  sim?.kill();
});

/* ------------------------------------------------------------ Imagens geradas aqui */
const tabela = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();
const crc = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = (tabela[(c ^ x) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function bloco(tipo: string, dados: Buffer) {
  const t = Buffer.from(tipo, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(dados.length);
  const fim = Buffer.alloc(4);
  fim.writeUInt32BE(crc(Buffer.concat([t, dados])));
  return Buffer.concat([len, t, dados, fim]);
}
/** PNG de verdade (um disco sobre fundo cinza), gerado no teste. */
function png(w: number, h: number): Buffer {
  const linha = 1 + w * 3;
  const cru = Buffer.alloc(linha * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const dentro = dx * dx + dy * dy < (Math.min(w, h) * 0.38) ** 2;
      const o = y * linha + 1 + x * 3;
      cru[o] = dentro ? 185 : 217;
      cru[o + 1] = dentro ? 169 : 220;
      cru[o + 2] = dentro ? 138 : 225;
    }
  }
  const cab = Buffer.alloc(13);
  cab.writeUInt32BE(w, 0);
  cab.writeUInt32BE(h, 4);
  cab[8] = 8;
  cab[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bloco('IHDR', cab), bloco('IDAT', deflateSync(cru)), bloco('IEND', Buffer.alloc(0))]);
}
const PNG_PEQUENO = png(600, 600);
const PNG_GRANDE = png(1800, 1200);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic', 'ascii'), Buffer.alloc(40)]);
function dimsJpeg(b: Buffer): { w: number; h: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i < b.length - 9) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1] as number;
    if (m === 0xc0 || m === 0xc2) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/* ------------------------------------------------------------ Fixtures do contrato */
const U = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USUARIO = {
  visitante: false,
  ia_disponivel: true,
  conta: { id: U(1), nome: 'Colecionador Sul', uf: 'RS', email: 'sul@exemplo.com.br', email_confirmado: true, estado: 'ativa' },
  suspensao: null,
  papeis: ['usuario'],
  escopo: 'completo',
  csrf: 'csrf-de-teste-com-mais-de-20-caracteres',
  reautenticado_ate: null,
};
const CAMPO = (chave: string, rotulo: string, tipo: 'texto' | 'numero' | 'lista', obrigatorio: boolean, extra: Record<string, unknown> = {}) => ({ chave, rotulo, tipo, obrigatorio, ...extra });
const CATALOGO = {
  tipos: [
    { tipo: 'moeda', rotulo: 'Moeda', fotos_minimas: 2, campos: [CAMPO('pais', 'País', 'texto', true), CAMPO('peso', 'Peso', 'numero', false, { unidade: 'g' }), CAMPO('material', 'Material', 'lista', true, { opcoes: ['prata', 'bronze', 'cuproníquel'] })] },
    { tipo: 'cedula', rotulo: 'Cédula', fotos_minimas: 2, campos: [CAMPO('serie', 'Série', 'texto', false), CAMPO('substrato', 'Substrato', 'lista', false, { opcoes: ['papel', 'polímero'] })] },
    { tipo: 'selo', rotulo: 'Selo', fotos_minimas: 2, campos: [CAMPO('catalogo', 'Código de catálogo', 'texto', false), CAMPO('goma', 'Goma', 'lista', true, { opcoes: ['MNH', 'MH', 'MNG', 'usado'] })] },
    { tipo: 'medalha', rotulo: 'Medalha', fotos_minimas: 2, campos: [CAMPO('material', 'Material', 'lista', true, { opcoes: ['prata', 'bronze', 'cobre'] })] },
    { tipo: 'outro', rotulo: 'Outros', fotos_minimas: 2, campos: [] },
  ],
};
const PROIBIDOS = { tipo: 'itens-proibidos', versao: '2026-12-01', vigente_desde: '2026-12-01', titulo: 'Itens proibidos', conteudo: 'Moeda ou cédula falsificada apresentada como genuína.\nPeça roubada ou sob disputa.\nItens fora do tema, como armas e drogas.' };
const AGORA = Date.now();
const iso = (diasAtras: number, hora = 0) => new Date(AGORA - diasAtras * 86_400_000 - hora * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

type Json = Record<string, any>;
function anuncioDono(over: Json = {}): Json {
  return {
    id: U(100), codigo: null, estado: 'rascunho', tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda Brasil 1000 réis 1925 prata', descricao: 'Pátina natural e leves marcas de uso.',
    preco_centavos: null, preco_formatado: 'A combinar', quantidade: 1, replica: false, campos_dominio: { pais: 'Brasil', material: 'prata' },
    fotos: [
      { id: U(201), papel: 'anverso', ordem: 0, alt: 'Frente da peça', url_privada: `/midia/${U(201)}/m`, largura: 800, altura: 800 },
      { id: U(202), papel: 'reverso', ordem: 1, alt: 'Verso da peça', url_privada: `/midia/${U(202)}/m`, largura: 800, altura: 800 },
    ],
    pausas_abertas: [], decisao_recente: null, versao: 1, criado_em: iso(3), atualizado_em: iso(0, 2), ...over,
  };
}
const itemLista = (a: Json): Json => ({ id: a.id, codigo: a.codigo, estado: a.estado, titulo: a.titulo, preco_formatado: a.preco_formatado, versao: a.versao, atualizado_em: a.atualizado_em, pausas_abertas: a.pausas_abertas, decisao_recente: a.decisao_recente });
const LISTA_ESTADOS: Json[] = [
  anuncioDono({ id: U(101), estado: 'rascunho', titulo: 'Cédula 5 cruzeiros série A', preco_centavos: null }),
  anuncioDono({ id: U(102), estado: 'pendente', codigo: '#NUM-1102', titulo: 'Moeda 500 réis 1908 Rodrigues Alves, bronze-alumínio', preco_centavos: 4500, preco_formatado: 'R$ 45,00', atualizado_em: iso(0, 3) }),
  anuncioDono({ id: U(103), estado: 'ativo', codigo: '#NUM-1103', titulo: 'Selo Dom Pedro II, Olho de Boi, usado', preco_centavos: 12000, preco_formatado: 'R$ 120,00', versao: 3 }),
  anuncioDono({ id: U(104), estado: 'recusado', codigo: '#NUM-1104', titulo: 'Moeda de 2 mil réis, 1938, prata 900', preco_centavos: 8000, preco_formatado: 'R$ 80,00', decisao_recente: { tipo: 'recusa', motivo: 'faltou o verso da peça.', em: iso(1) } }),
  anuncioDono({ id: U(105), estado: 'pausado', codigo: '#NUM-1105', titulo: 'Cédula 1 mil réis, República, circulada', preco_centavos: 3000, preco_formatado: 'R$ 30,00', pausas_abertas: [{ origem: 'dono', desde: iso(2) }] }),
  anuncioDono({ id: U(106), estado: 'pausado', codigo: '#NUM-1106', titulo: 'Medalha comemorativa, bronze, 1950', preco_centavos: 9500, preco_formatado: 'R$ 95,00', pausas_abertas: [{ origem: 'moderador', desde: iso(1) }] }),
  anuncioDono({ id: U(107), estado: 'vendido', codigo: '#NUM-1107', titulo: 'Lote de selos do Império, 12 peças', preco_centavos: 25000, preco_formatado: 'R$ 250,00', atualizado_em: iso(2) }),
  anuncioDono({ id: U(108), estado: 'removido', codigo: '#NUM-1108', titulo: 'Moeda sem identificação', decisao_recente: { tipo: 'remocao', motivo: 'o anúncio não traz as fotos da peça.', em: iso(1) } }),
];

/* ------------------------------------------------------------ Servidor simulado só aqui */
type Resp = { status: number; body?: unknown } | 'abortar';
interface Plano {
  custom?: Record<string, Resp | ((ctx: Ctx) => Resp)>;
  erros?: Record<string, string>;
  visitante?: boolean;
  lista?: Json[];
  anuncios?: Json[];
}
interface Ctx { url: URL; body: any; headers: Record<string, string>; chave: string }
interface Sessao {
  page: Page;
  chamadas: { chave: string; url: URL; body: any; headers: Record<string, string> }[];
  fotos: { tipo: string; bytes: number; dims: { w: number; h: number } | null }[];
  lista: Json[];
  plano: Plano;
}
const erroApi = (codigo: string, mensagem: string, extra: Json = {}) => ({ erro: { codigo, mensagem, ...extra }, requisicao_id: U(999) });
const STATUS: Record<string, number> = { VALIDACAO_INCOMPLETA: 422, VERSAO_ALTERADA: 409, LIMITE_ANUNCIOS: 409, LIMITE_ATINGIDO: 429, INDISPONIVEL: 503, NAO_AUTENTICADO: 401, TIPO_NAO_SUPORTADO: 415, COTA_ARMAZENAMENTO: 507, PROCESSADOR_INDISPONIVEL: 503, IMAGEM_INVALIDA: 422, CORPO_GRANDE: 413, PRAZO_DESFAZER_EXPIRADO: 409, COMPRADOR_JA_CONFIRMOU: 409 };
const falha = (codigo: string, extra: Json = {}, mensagem = 'Erro simulado.'): Resp => ({ status: STATUS[codigo] ?? 409, body: erroApi(codigo, mensagem, extra) });
const NOVO_ESTADO: Record<string, string> = { enviar: 'ativo', pausar: 'pausado', reativar: 'ativo', vender: 'vendido', desfazer: 'ativo', remover: 'removido', descartar: 'removido', retirar: 'rascunho', corrigir: 'rascunho' };

function normalizar(caminho: string): string {
  return caminho
    .replace(/^\/api/, '')
    .replace(/\/meus-anuncios\/[0-9a-f-]{36}/, '/meus-anuncios/:id')
    .replace(/\/fotos\/[0-9a-f-]{36}/, '/fotos/:id')
    .replace(/\/textos\/[^/]+/, '/textos/:tipo')
    .replace(/\/anuncios\/NUM-\d+/, '/anuncios/:codigo');
}

async function abrir(largura: number, altura: number, esquema: 'light' | 'dark', plano: Plano = {}): Promise<Sessao> {
  const ctx = await navegador.newContext({ viewport: { width: largura, height: altura }, colorScheme: esquema, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const s: Sessao = { page, chamadas: [], fotos: [], lista: structuredClone(plano.lista ?? []), plano };
  const porId = new Map<string, Json>((plano.anuncios ?? []).map((a) => [a.id, structuredClone(a)]));
  let seq = 0;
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
    const chave = `${req.method()} ${normalizar(u.pathname)}`;
    const id = /\/meus-anuncios\/([0-9a-f-]{36})/.exec(u.pathname)?.[1];
    let body: any;
    const buf = req.postDataBuffer();
    if (buf && !chave.endsWith('/fotos')) {
      try {
        body = JSON.parse(buf.toString('utf8'));
      } catch {
        body = undefined;
      }
    }
    s.chamadas.push({ chave, url: u, body, headers: req.headers() });
    const json = (status: number, corpo?: unknown) => route.fulfill({ status, contentType: 'application/json', body: corpo === undefined ? '' : JSON.stringify(corpo) });
    const resp = (r: Resp) => (r === 'abortar' ? route.abort('failed') : json(r.status, r.body));
    let c = plano.custom?.[chave];
    if (typeof c === 'function') c = c({ url: u, body, headers: req.headers(), chave });
    if (c) return resp(c);

    switch (chave) {
      case 'GET /sessao':
        return json(200, plano.visitante ? { visitante: true, ia_disponivel: true } : USUARIO);
      case 'GET /tipos-peca':
        return json(200, CATALOGO);
      case 'GET /textos/:tipo':
        return json(200, PROIBIDOS);
      case 'POST /fotos': {
        const dados = buf ?? Buffer.alloc(0);
        s.fotos.push({ tipo: req.headers()['content-type'] ?? '', bytes: dados.length, dims: dimsJpeg(dados) });
        const n = 300 + ++seq;
        return json(201, { id: U(n), largura: 800, altura: 800, url_privada: `/midia/${U(n)}/m` });
      }
      case 'DELETE /fotos/:id':
        return route.fulfill({ status: 204 });
      case 'POST /meus-anuncios': {
        const a = anuncioDono({ id: U(400 + ++seq), fotos: [], titulo: '', descricao: '', campos_dominio: {}, ...body });
        porId.set(a.id, a);
        return json(201, a);
      }
      case 'GET /meus-anuncios/:id': {
        const a = id ? porId.get(id) : undefined;
        return a ? json(200, a) : json(404, erroApi('NAO_ENCONTRADO', 'Não encontrado.'));
      }
      case 'PUT /meus-anuncios/:id': {
        const a = id ? porId.get(id) : undefined;
        if (!a) return json(404, erroApi('NAO_ENCONTRADO', 'Não encontrado.'));
        const fotos = (body.fotos as Json[]).map((f) => ({ ...f, url_privada: `/midia/${f.id}/m`, largura: 800, altura: 800 }));
        Object.assign(a, { ...body, fotos, preco_formatado: body.preco_centavos === null ? 'A combinar' : `R$ ${(body.preco_centavos / 100).toFixed(2).replace('.', ',')}`, versao: a.versao + 1 });
        delete a.declaracao_itens_proibidos;
        return json(200, a);
      }
      case 'GET /meus-anuncios':
        return json(200, { itens: s.lista.map(itemLista), proximo_cursor: null });
      case 'POST /meus-anuncios/:id/acoes': {
        const item = s.lista.find((x) => x.id === id) ?? (id ? porId.get(id) : undefined);
        if (!item) return json(404, erroApi('NAO_ENCONTRADO', 'Não encontrado.'));
        const acao = body.acao as string;
        const novo = NOVO_ESTADO[acao] as string;
        for (const alvo of [item, id ? porId.get(id) : undefined]) {
          if (!alvo) continue;
          alvo.estado = novo;
          alvo.versao = body.versao + 1;
          alvo.atualizado_em = iso(0);
          if (acao === 'pausar') alvo.pausas_abertas = [{ origem: 'dono', desde: iso(0) }];
          if (acao === 'reativar' || acao === 'desfazer') alvo.pausas_abertas = [];
        }
        if (acao === 'remover' || acao === 'descartar') s.lista = s.lista.filter((x) => x.id !== id);
        return json(200, { id: item.id, estado: novo, versao: body.versao + 1 });
      }
      case 'GET /decisoes':
        return json(200, { itens: [{ id: U(700), alvo_tipo: 'anuncio', alvo_resumo: 'Moeda de 2 mil réis', tipo: 'recusa', motivo: 'faltou o verso da peça.', em: LISTA_ESTADOS[3]?.decisao_recente.em, contestavel_ate: iso(-5), contestada: false }], proximo_cursor: null });
      case 'POST /contestacoes':
        return json(201, { id: U(710), decisao_id: body.decisao_id, texto: body.texto, estado: 'aberta', criada_em: iso(0), resultado_em: null });
    }
    // O resto vai ao simulador de contrato, que valida o pedido pelos contratos e devolve o exemplo ou o erro pedido.
    const cab = { ...req.headers() };
    const erro = plano.erros?.[chave];
    if (erro) cab['x-simular-erro'] = erro;
    try {
      const r = await route.fetch({ url: `${urlSim}${u.pathname}${u.search}`, headers: cab });
      return await route.fulfill({ response: r });
    } catch {
      return;
    }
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
const fotos = (page: Page, arquivos: { buffer: Buffer; nome?: string; mimeType?: string }[]) =>
  page.locator('input[data-slot="fotos"]').setInputFiles(arquivos.map((a, i) => ({ name: a.nome ?? `foto${i + 1}.png`, mimeType: a.mimeType ?? 'image/png', buffer: a.buffer })));
const foto = (page: Page, slot: string, buffer: Buffer, nome = 'foto.png', mimeType = 'image/png') => page.locator(`input[data-slot="${slot}"]`).setInputFiles({ name: nome, mimeType, buffer });
const prontas = (page: Page) => page.locator('.foto-n[data-estado="ok"]');
const continuar = (page: Page) => page.getByRole('button', { name: 'Continuar' }).click();
const etapa = (page: Page, n: number, nome: string) => expect(page.getByText(`Etapa ${n} de 3: ${nome}`)).toBeVisible();

async function etapaFotos(s: Sessao, grande = false) {
  await fotos(s.page, [{ buffer: grande ? PNG_GRANDE : PNG_PEQUENO, nome: 'um.png' }, { buffer: PNG_PEQUENO, nome: 'dois.png' }]);
  await expect(prontas(s.page)).toHaveCount(2, { timeout: 15_000 }); // a redução da foto grande demora com a máquina carregada
}
/**
 * Dados da peça na etapa 1 (07/12/2026): só o título. O tipo não é perguntado: sai das palavras do título ("Moeda", "réis" → moeda).
 * A linha vazia já vem aberta para digitar.
 */
async function etapaPeca(s: Sessao, titulo = 'Moeda Brasil 1000 réis 1925 prata') {
  await s.page.getByLabel('Título', { exact: true }).fill(titulo);
}
/** Rótulos da seção "Dados da peça" (linhas fechadas e campos abertos). */
const rotulosPeca = async (page: Page) => (await page.locator('.dados-peca .dado-linha__rotulo, .dados-peca .campo__rotulo').allInnerTexts()).map((t) => t.trim());
/** O que saiu da etapa 1 em 07/12/2026: tipo, campos por tipo, conservação, lote e réplica não aparecem mais. */
async function semCamposAntigos(page: Page) {
  expect(await rotulosPeca(page)).toEqual(['Título']);
  for (const rotulo of ['Tipo', 'País', 'Denominação', 'Material', 'Peso', 'Período', 'Ano', 'Conservação', 'Anúncio', 'Quantas peças', 'Réplica']) {
    await expect(page.getByLabel(rotulo, { exact: true }), `campo ${rotulo} não aparece`).toHaveCount(0);
  }
  await expect(page.getByRole('checkbox', { name: /réplica/i }), 'réplica só na etapa 3').toHaveCount(0);
}
async function etapaDescricaoPreco(s: Sessao, valor = '25,90') {
  await s.page.getByRole('textbox', { name: 'Descrição' }).fill('Pátina natural e leves marcas de uso. Sem limpeza.');
  await s.page.getByLabel(/^Preço/).fill(valor);
}
async function atePublicar(s: Sessao) {
  await ir(s, '/anunciar');
  await etapaFotos(s);
  await etapaPeca(s);
  await continuar(s.page);
  await etapaDescricaoPreco(s);
  await continuar(s.page);
  await etapa(s.page, 3, 'Publicar');
}
const marcarDeclaracao = (page: Page) => page.getByRole('checkbox', { name: /Conferi os dados e declaro/ }).check();
const caixaReplica = (page: Page) => page.getByRole('checkbox', { name: 'Esta peça é uma réplica (cópia, não é original).' });
const publicar = (page: Page) => page.getByRole('button', { name: 'Publicar anúncio' }).click();
const chamadas = (s: Sessao, chave: string) => s.chamadas.filter((c) => c.chave === chave);

/* ====================================================================== Anunciar */
test('Anunciar: três etapas até publicar, com redução, fotos numeradas, pedidos conferidos e capturas (390)', async () => {
  test.setTimeout(120_000);
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  await expect(p.getByRole('heading', { level: 1, name: 'Anunciar uma peça' })).toBeVisible();
  await etapa(p, 1, 'Fotos');
  await expect(p.getByText(/frente|verso|anverso|detalhe/i)).toHaveCount(0);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-1-fotos-vazio-390.png`, fullPage: true });
  await etapaFotos(s, true);
  // Reduzida no navegador: a foto de 1800x1200 sai com no máximo 1600 px, em JPEG.
  expect(s.fotos).toHaveLength(2);
  const grande = s.fotos.find((f) => f.dims?.w === 1600);
  expect(grande?.tipo).toBe('image/jpeg');
  expect(grande?.dims).toEqual({ w: 1600, h: 1067 });
  await expect(p.locator('.foto-n__numero')).toHaveText(['1', '2']);
  await etapaPeca(s);
  await semCamposAntigos(p);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-1-fotos-dados-390.png`, fullPage: true });
  await continuar(p);
  await etapa(p, 2, 'Descrição e preço');
  await etapaDescricaoPreco(s);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-2-descricao-preco-390.png`, fullPage: true });
  await continuar(p);
  await etapa(p, 3, 'Publicar');
  await expect(p.locator('.previa-anuncio')).toContainText('R$ 25,90');
  await expect(p.locator('.previa-anuncio')).toContainText('Moeda Brasil 1000 réis 1925 prata');
  await expect(p.locator('.previa-anuncio__tipo')).toHaveText('Moeda'); // tipo tirado do título, sem conservação
  await expect(p.getByRole('button', { name: 'Fotos e título' })).toBeVisible();
  await expect(caixaReplica(p)).not.toBeChecked(); // réplica: caixa na etapa 3, desmarcada por padrão
  await p.getByText('Itens proibidos').click();
  await expect(p.getByText(/Peça roubada ou sob disputa/)).toBeVisible();
  await marcarDeclaracao(p);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-3-publicar-390.png`, fullPage: true });
  await publicar(p);
  await expect(p.getByRole('heading', { name: 'Anúncio publicado' })).toBeVisible();
  await expect(p.getByText('Sua peça já está na vitrine.')).toBeVisible();
  await p.screenshot({ path: `${CAPTURAS}/anunciar-4-publicado-390.png`, fullPage: true });

  const criar = chamadas(s, 'POST /meus-anuncios');
  expect(criar).toHaveLength(1);
  expect(criar[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(criar[0]?.body).toEqual({ tipo: 'moeda', categoria: 'peca_avulsa' });
  const put = chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body;
  expect(put.tipo).toBe('moeda'); // "Moeda ... réis" no título
  expect(put.categoria).toBe('peca_avulsa');
  expect(put.quantidade).toBe(1);
  expect(put.preco_centavos).toBe(2590);
  expect(put.declaracao_itens_proibidos).toBe(true);
  expect(put.replica).toBe(false);
  expect(put.campos_dominio).toEqual({}); // sem IA, nenhum dado por tipo é perguntado
  expect(put.fotos.map((f: Json) => f.papel)).toEqual(['anverso', 'reverso']);
  expect(put.fotos[0].alt).toMatch(/^Foto 1 da peça: /);
  expect(chamadas(s, 'POST /meus-anuncios/:id/acoes')[0]?.body).toEqual({ acao: 'enviar', versao: 2 });
  await limpo(p);
  await p.context().close();
});

test('Anunciar: voltar não perde nada; remover a foto 1 faz a 2 virar capa', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  await etapaFotos(s);
  await etapaPeca(s);
  await continuar(p);
  await etapaDescricaoPreco(s, '40');
  await p.getByRole('button', { name: 'Voltar' }).click();
  await etapa(p, 1, 'Fotos');
  await expect(p.locator('.dado-linha').filter({ hasText: 'Título' })).toContainText('Moeda Brasil 1000 réis 1925 prata');
  await semCamposAntigos(p);
  await continuar(p);
  await expect(p.getByLabel(/^Preço/)).toHaveValue('40');
  // A réplica marcada na etapa 3 continua marcada depois de voltar; "Fotos e título" leva à etapa 1.
  await continuar(p);
  await etapa(p, 3, 'Publicar');
  await caixaReplica(p).check();
  await expect(p.locator('.previa-anuncio__tipo')).toHaveText('Moeda · Réplica');
  await p.getByRole('button', { name: 'Voltar' }).click();
  await etapa(p, 2, 'Descrição e preço');
  await expect(p.getByRole('textbox', { name: 'Descrição' })).toHaveValue('Pátina natural e leves marcas de uso. Sem limpeza.');
  await continuar(p);
  await expect(caixaReplica(p)).toBeChecked();
  await p.getByRole('button', { name: 'Fotos e título' }).click();
  await etapa(p, 1, 'Fotos');
  await expect(prontas(p)).toHaveCount(2);
  expect(s.fotos).toHaveLength(2); // nada foi enviado de novo
  const segunda = await p.locator('.foto-n img').nth(1).getAttribute('src');
  await p.getByRole('button', { name: 'Remover a foto 1' }).click();
  await expect(p.locator('.foto-n')).toHaveCount(1);
  expect(await p.locator('.foto-n img').first().getAttribute('src')).toBe(segunda);
  await expect.poll(() => chamadas(s, 'DELETE /fotos/:id').length).toBe(1);
  await p.context().close();
});

test('Anunciar: validações de cada etapa dizem o problema e a saída, e o foco vai ao primeiro erro', async () => {
  test.setTimeout(120_000);
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  await continuar(p);
  await expect(p.getByText('Adicione pelo menos 2 fotos da peça.')).toBeVisible();
  await expect(p.getByText(/O título precisa de pelo menos 5 letras/)).toBeVisible();
  await expect(p.getByText('Escolha o tipo da peça.')).toHaveCount(0); // o tipo não é mais perguntado
  expect(await p.evaluate(() => document.activeElement?.classList.contains('fotos-anuncio'))).toBe(true);
  await fotos(p, [{ buffer: PNG_PEQUENO }]);
  await expect(prontas(p)).toHaveCount(1, { timeout: 15_000 });
  await continuar(p);
  await expect(p.getByText('Falta 1 foto: o mínimo é 2.')).toBeVisible();
  await fotos(p, [{ buffer: PNG_PEQUENO }]);
  await expect(prontas(p)).toHaveCount(2, { timeout: 15_000 });
  await p.getByLabel('Título', { exact: true }).fill('abc');
  await continuar(p);
  await expect(p.getByText(/pelo menos 5 letras/)).toBeVisible();
  // sem campos por tipo: nenhum erro de país, material ou réplica
  await expect(p.getByText(/Preencha país|Escolha material|réplica/i)).toHaveCount(0);
  await expect(p.getByLabel('Título', { exact: true })).toBeFocused();
  await etapaPeca(s);
  await continuar(p);
  // Descrição e preço
  await continuar(p);
  await expect(p.getByText('Escreva pelo menos 10 letras sobre a peça.')).toBeVisible();
  await expect(p.getByText(/Informe o valor em reais/)).toBeVisible();
  await p.getByRole('textbox', { name: 'Descrição' }).fill('Me chame no (11) 91234-5678 para combinar');
  await p.getByLabel(/^Preço/).fill('0,50');
  await continuar(p);
  await expect(p.getByRole('textbox', { name: 'Descrição' })).toHaveAttribute('aria-invalid', 'true');
  await expect(p.getByText(/valor mínimo é R\$ 1,00/).first()).toBeVisible();
  await p.getByRole('textbox', { name: 'Descrição' }).fill('Marcas de uso normais para a idade.');
  await p.getByLabel(/^Preço/).fill('abc');
  await continuar(p);
  await expect(p.getByText(/Não entendemos este valor/)).toBeVisible();
  await p.getByRole('checkbox', { name: 'A combinar' }).check();
  await expect(p.getByLabel(/^Preço/)).toBeDisabled();
  await continuar(p);
  await etapa(p, 3, 'Publicar');
  await expect(p.locator('.previa-anuncio')).toContainText('A combinar');
  await publicar(p);
  await expect(p.getByText('Marque a declaração para publicar.')).toBeVisible();
  expect(chamadas(s, 'POST /meus-anuncios')).toHaveLength(0);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-3-publicar-erro-390.png`, fullPage: true });
  await p.context().close();
});

test('Anunciar: HEIC e arquivos que não são foto são recusados com orientação; erros do servidor no envio da foto', async () => {
  test.setTimeout(120_000);
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  await fotos(p, [{ buffer: HEIC, nome: 'IMG_0001.HEIC', mimeType: 'image/heic' }, { buffer: Buffer.from('<html><script>alert(1)</script></html>'), nome: 'verso.jpg', mimeType: 'image/jpeg' }]);
  await expect(p.getByText(/Tire a foto de novo em JPEG/)).toBeVisible();
  await expect(p.getByText(/não é uma foto JPEG, PNG ou WebP/)).toBeVisible();
  expect(s.fotos).toHaveLength(0);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-1-fotos-heic-390.png`, fullPage: true });
  await continuar(p); // fotos com erro seguem bloqueando
  await expect(p.getByText('Uma foto não foi enviada. Remova ou troque a foto marcada.')).toBeVisible();
  await etapa(p, 1, 'Fotos');
  await p.context().close();

  for (const [codigo, texto] of [['TIPO_NAO_SUPORTADO', /só aceita JPEG, PNG ou WebP/], ['COTA_ARMAZENAMENTO', /espaço para fotos do Balcão está cheio/], ['PROCESSADOR_INDISPONIVEL', /fora do ar/], ['IMAGEM_INVALIDA', /não conseguiu abrir esta imagem/]] as const) {
    const t = await abrir(390, 844, 'light', { custom: { 'POST /fotos': falha(codigo) } });
    await ir(t, '/anunciar');
    await fotos(t.page, [{ buffer: PNG_PEQUENO }]);
    await expect(t.page.getByText(texto)).toBeVisible();
    await expect(prontas(t.page)).toHaveCount(0);
    if (codigo === 'PROCESSADOR_INDISPONIVEL') expect(t.chamadas.filter((c) => c.chave === 'POST /fotos')).toHaveLength(2); // repetiu uma vez só
    await t.page.context().close();
  }

  // LIMITE_ATINGIDO: vaga de envio simultâneo (espera curta) x limite de 24 h (mostra quando volta).
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  for (const [espera, texto, proibido] of [[45_000, /sendo preparadas agora\. Tente de novo em 1 minuto/, /Limite/], [10 * 3_600_000, /Limite de fotos atingido\. Volte a enviar a partir de \d{2}\/\d{2} às \d{2}:\d{2}\./, /preparadas agora/]] as const) {
    const t = await abrir(390, 844, 'light', { custom: { 'POST /fotos': falha('LIMITE_ATINGIDO', { tentar_em: iso(espera) }) } });
    await ir(t, '/anunciar');
    await fotos(t.page, [{ buffer: PNG_PEQUENO }]);
    await expect(t.page.getByText(texto)).toBeVisible();
    await expect(t.page.getByText(proibido)).toHaveCount(0);
    expect(t.chamadas.filter((c) => c.chave === 'POST /fotos')).toHaveLength(1); // limite não é repetido
    await t.page.context().close();
  }

  // Processador frio (prova L3B2): o 1º envio dá 503 e o site repete sozinho uma vez, ~2 s depois; a foto fica pronta.
  let envios = 0;
  const frio = await abrir(390, 844, 'light', { custom: { 'POST /fotos': () => (++envios === 1 ? falha('PROCESSADOR_INDISPONIVEL') : (undefined as unknown as Resp)) } });
  await ir(frio, '/anunciar');
  await fotos(frio.page, [{ buffer: PNG_PEQUENO }]);
  await expect(prontas(frio.page)).toHaveCount(1, { timeout: 10_000 });
  await expect(frio.page.getByText(/fora do ar/)).toHaveCount(0);
  expect(envios).toBe(2);
  await frio.page.context().close();
});

test('Anunciar: só o título nos dados, limite de 5 fotos e sem lote (tipo "outro" quando o título não dá pista)', async () => {
  test.setTimeout(120_000);
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  // 07/12/2026: a tela não pergunta tipo, campos por tipo, conservação, lote nem réplica.
  await semCamposAntigos(p);
  // Até 5 fotos: o botão de adicionar some no limite.
  await fotos(p, Array.from({ length: 6 }, () => ({ buffer: PNG_PEQUENO })));
  await expect(prontas(p)).toHaveCount(5, { timeout: 30_000 });
  await expect(p.getByRole('button', { name: /Mais fotos|Adicionar fotos/ })).toHaveCount(0);
  await expect(p.getByText('Limite de 5 fotos.')).toBeVisible();
  await expect(p.locator('.foto-n__numero')).toHaveText(['1', '2', '3', '4', '5']);
  await p.screenshot({ path: `${CAPTURAS}/anunciar-1-cinco-fotos-390.png`, fullPage: true });
  // Lote: a tela não oferece mais. Mesmo com "Lote" no título, o anúncio vai como peça avulsa, sem preço por peça.
  await etapaPeca(s, 'Lote de peças antigas do Brasil');
  await semCamposAntigos(p);
  await continuar(p);
  await p.getByRole('textbox', { name: 'Descrição' }).fill('Duas peças com marcas de uso.');
  await expect(p.getByLabel(/^Preço do lote/)).toHaveCount(0);
  await p.getByLabel('Preço (R$)').fill('25,00');
  await expect(p.locator('.anunciar').getByText(/por peça/)).toHaveCount(0); // (a barra do site tem o atalho "Preço por peça")
  expect(await p.evaluate(() => document.body.innerText)).not.toMatch(/margem|lucro|revenda/i);
  await p.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(p.getByText(/Rascunho salvo/)).toBeVisible();
  // Sem pista no título (nem IA): tipo "outro".
  expect(chamadas(s, 'POST /meus-anuncios')[0]?.body).toEqual({ tipo: 'outro', categoria: 'peca_avulsa' });
  const put = chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body;
  expect(put).toMatchObject({ tipo: 'outro', categoria: 'peca_avulsa', quantidade: 1, preco_centavos: 2500 });
  expect(put.campos_dominio).toEqual({});
  expect(put.fotos).toHaveLength(5);
  await p.context().close();
});

test('Anunciar: erros do servidor (422 com campos, 409 de versão, 429, 503, limite de anúncios)', async () => {
  test.setTimeout(180_000);
  // 422: os campos voltam para a etapa certa, e o que foi digitado fica
  let s = await abrir(390, 844, 'light', { custom: { 'PUT /meus-anuncios/:id': falha('VALIDACAO_INCOMPLETA', { campos: { titulo: 'O título parece genérico demais.' } }, 'Faltam dados.') } });
  await atePublicar(s);
  await marcarDeclaracao(s.page);
  await publicar(s.page);
  await etapa(s.page, 1, 'Fotos');
  await expect(s.page.getByText('O título parece genérico demais.')).toBeVisible();
  await expect(s.page.getByLabel('Título', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await s.page.screenshot({ path: `${CAPTURAS}/anunciar-1-erro-422-390.png`, fullPage: true });
  await s.page.getByLabel('Título', { exact: true }).fill('Moeda Brasil 1000 réis 1925 prata, bem conservada');
  await continuar(s.page);
  await expect(s.page.getByRole('textbox', { name: 'Descrição' })).toHaveValue('Pátina natural e leves marcas de uso. Sem limpeza.');
  await s.page.context().close();

  // 409 VERSAO_ALTERADA: pega a versão atual e preserva o que foi digitado
  s = await abrir(390, 844, 'light', { custom: { 'PUT /meus-anuncios/:id': falha('VERSAO_ALTERADA') } });
  await atePublicar(s);
  await marcarDeclaracao(s.page);
  await publicar(s.page);
  await expect(s.page.getByText(/mudou desde que você o abriu/)).toBeVisible();
  expect(chamadas(s, 'GET /meus-anuncios/:id').length).toBeGreaterThanOrEqual(1);
  await expect(s.page.getByRole('checkbox', { name: /Conferi os dados/ })).toBeChecked();
  await s.page.context().close();

  // 429 com tentar_em
  const tentarEm = new Date(Date.now() + 90_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  s = await abrir(390, 844, 'light', { custom: { 'POST /meus-anuncios/:id/acoes': falha('LIMITE_ATINGIDO', { tentar_em: tentarEm }) } });
  await atePublicar(s);
  await marcarDeclaracao(s.page);
  await publicar(s.page);
  await expect(s.page.getByText(/Muitas tentativas por aqui/)).toBeVisible();
  await expect(s.page.getByText(/Volta em 1:/)).toBeVisible();
  await s.page.context().close();

  // 503
  s = await abrir(390, 844, 'light', { custom: { 'POST /meus-anuncios/:id/acoes': falha('INDISPONIVEL') } });
  await atePublicar(s);
  await marcarDeclaracao(s.page);
  await publicar(s.page);
  await expect(s.page.getByText(/serviço está fora do ar agora/)).toBeVisible();
  await expect(s.page.getByRole('checkbox', { name: /Conferi os dados/ })).toBeChecked();
  await s.page.context().close();

  // 409 LIMITE_ANUNCIOS
  s = await abrir(390, 844, 'light', { custom: { 'POST /meus-anuncios/:id/acoes': falha('LIMITE_ANUNCIOS') } });
  await atePublicar(s);
  await marcarDeclaracao(s.page);
  await publicar(s.page);
  await expect(s.page.getByText(/limite de anúncios ativos/)).toBeVisible();
  await expect(s.page.getByRole('link', { name: 'Meus anúncios' }).first()).toBeVisible();
  await s.page.context().close();
});

test('Anunciar: salvar rascunho (com título e descrição; tipo pelo título) e retomar pelo endereço /anunciar/:id', async () => {
  test.setTimeout(120_000);
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  await etapaFotos(s);
  await p.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(p.getByText(/preencha o título e a descrição/)).toBeVisible();
  // "Cédula" manda mais que "cruzeiros" (que seria moeda): o tipo sai cédula.
  await etapaPeca(s, 'Cédula 5 cruzeiros série A');
  await continuar(p);
  await p.getByRole('textbox', { name: 'Descrição' }).fill('Pátina natural e leves marcas de uso.');
  await p.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(p.getByText(/Rascunho salvo/)).toBeVisible();
  expect(chamadas(s, 'POST /meus-anuncios')).toHaveLength(1);
  expect(chamadas(s, 'POST /meus-anuncios')[0]?.body).toEqual({ tipo: 'cedula', categoria: 'peca_avulsa' });
  expect(chamadas(s, 'PUT /meus-anuncios/:id')).toHaveLength(1);
  expect(chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body.preco_centavos).toBeNull();
  expect(chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body.tipo).toBe('cedula');
  // Salvar de novo não cria outro rascunho
  await p.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect.poll(() => chamadas(s, 'PUT /meus-anuncios/:id').length).toBe(2);
  expect(chamadas(s, 'POST /meus-anuncios')).toHaveLength(1);
  await p.context().close();

  // Retomar um rascunho vindo do servidor
  const rascunho = anuncioDono({ id: U(120), preco_centavos: 1800, preco_formatado: 'R$ 18,00', replica: true });
  const t = await abrir(390, 844, 'light', { anuncios: [rascunho] });
  await ir(t, `/anunciar/${rascunho.id}`);
  await expect(prontas(t.page)).toHaveCount(2);
  await expect(t.page.locator('.dado-linha').filter({ hasText: 'Título' })).toContainText('Moeda Brasil 1000 réis 1925 prata');
  await semCamposAntigos(t.page);
  await continuar(t.page);
  await expect(t.page.getByLabel(/^Preço/)).toHaveValue('18,00');
  await continuar(t.page);
  await etapa(t.page, 3, 'Publicar');
  await expect(caixaReplica(t.page)).toBeChecked(); // a réplica do rascunho aparece na caixa da etapa 3
  // Os dados antigos do rascunho (país, material), escondidos na tela, não se perdem ao salvar.
  await t.page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(t.page.getByText(/Rascunho salvo/)).toBeVisible();
  expect(chamadas(t, 'PUT /meus-anuncios/:id')[0]?.body).toMatchObject({ tipo: 'moeda', replica: true, preco_centavos: 1800 });
  expect(chamadas(t, 'PUT /meus-anuncios/:id')[0]?.body.campos_dominio).toEqual({ pais: 'Brasil', material: 'prata' });
  await t.page.context().close();

  // Anúncio que não é rascunho não abre no editor
  const u = await abrir(390, 844, 'light', { anuncios: [anuncioDono({ id: U(121), estado: 'ativo' })] });
  await ir(u, `/anunciar/${U(121)}`);
  await expect(u.page.getByRole('heading', { name: 'Este anúncio não está em rascunho' })).toBeVisible();
  await u.page.context().close();

  // Visitante
  const v = await abrir(390, 844, 'light', { visitante: true });
  await ir(v, '/anunciar');
  await expect(v.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await v.page.context().close();
});

/* ====================================================================== Meus anúncios */
const FAIXAS: Record<string, RegExp> = {
  rascunho: /^Rascunho\. Ainda não foi publicado/,
  pendente: /^Em análise desde \d\d\/\d\d\/\d{4} às \d\d:\d\d\. Ainda não aparece no site\./,
  ativo: /^Ativo\. Aparece no site\./,
  recusado: /^Recusado: faltou o verso da peça\./,
  pausado: /^Pausado\. Ninguém vê este anúncio\./,
  vendido: /^Vendida em \d\d\/\d\d\/\d{4}\./,
  removido: /^Removido: o anúncio não traz as fotos da peça\./,
};

test('Meus anúncios: cada estado com faixa em destaque e as ações certas (390 claro, 1280 escuro)', async () => {
  const s = await abrir(390, 844, 'light', { lista: LISTA_ESTADOS, anuncios: LISTA_ESTADOS });
  await ir(s, '/meus-anuncios');
  const p = s.page;
  await expect(p.getByRole('heading', { level: 1, name: 'Meus anúncios' })).toBeVisible();
  await expect(p.locator('.meu')).toHaveCount(8);
  for (const [estado, re] of Object.entries(FAIXAS)) await expect(p.locator(`.meu[data-estado="${estado}"] .faixa`).first()).toHaveText(re);
  const botoes = async (id: number) => (await p.locator(`.meu:has(#m-${U(id)}) .meu__acoes .botao`).allInnerTexts()).map((t) => t.split(':')[0]?.trim());
  expect(await botoes(101)).toEqual(['Continuar editando', 'Descartar rascunho']);
  expect(await botoes(102)).toEqual(['Retirar para editar', 'Remover']);
  expect(await botoes(103)).toEqual(['Ver interessados', 'Ver no site', 'Pausar', 'Marcar como vendida', 'Remover']);
  expect(await botoes(104)).toEqual(['Corrigir e reenviar', 'Contestar', 'Remover']);
  expect(await botoes(105)).toEqual(['Ver interessados', 'Reativar', 'Marcar como vendida', 'Remover']);
  expect(await botoes(106)).toEqual(['Ver interessados', 'Remover']);
  await expect(p.locator('.meu[data-estado="pausado"]').nth(1)).toContainText('Só a moderação pode reativar');
  expect(await botoes(107)).toEqual(['Ver interessados', 'Desfazer venda', 'Ver no site', 'Remover']);
  await expect(p.locator('.meu[data-estado="vendido"]')).toContainText('Você pode desfazer a venda até');
  expect(await botoes(108)).toEqual(['Contestar']);
  await expect(p.locator('.meu[data-estado="rascunho"] .meu__codigo')).toHaveText('Sem código ainda');
  // Botão fixo no celular, acima da barra inferior; o botão do topo só aparece em tela larga
  const fixo = p.locator('.anunciar-fixo');
  await expect(fixo).toBeVisible();
  await expect(p.locator('.meus__cta')).toBeHidden();
  const cx = (await fixo.boundingBox())!;
  const barra = (await p.locator('.barra-inferior').boundingBox())!;
  expect(cx.y + cx.height).toBeLessThanOrEqual(barra.y + 1);
  expect(cx.height).toBeGreaterThanOrEqual(56);
  await p.screenshot({ path: `${CAPTURAS}/meus-anuncios-claro-390.png`, fullPage: false });
  await p.screenshot({ path: `${CAPTURAS}/meus-anuncios-claro-390-inteira.png`, fullPage: true });
  await limpo(p);
  expect(await axe(p)).toEqual([]);
  await p.context().close();

  const d = await abrir(1280, 900, 'dark', { lista: LISTA_ESTADOS, anuncios: LISTA_ESTADOS });
  await ir(d, '/meus-anuncios');
  await expect(d.page.locator('.meu')).toHaveCount(8);
  await expect(d.page.locator('.anunciar-fixo')).toBeHidden();
  await expect(d.page.getByRole('link', { name: 'Anunciar uma peça' })).toBeVisible();
  await d.page.screenshot({ path: `${CAPTURAS}/meus-anuncios-escuro-1280.png`, fullPage: true });
  await limpo(d.page);
  expect(await axe(d.page)).toEqual([]);
  await d.page.context().close();
});

test('Meus anúncios: pausar, reativar, vender (com confirmação), desfazer, retirar e remover', async () => {
  test.setTimeout(120_000);
  const ativo = anuncioDono({ id: U(103), estado: 'ativo', codigo: '#NUM-1103', titulo: 'Selo Dom Pedro II, Olho de Boi', versao: 3, preco_formatado: 'R$ 120,00' });
  const s = await abrir(390, 844, 'light', { lista: [ativo, anuncioDono({ id: U(102), estado: 'pendente', codigo: '#NUM-1102', titulo: 'Moeda 500 réis 1908' })], anuncios: [ativo] });
  await ir(s, '/meus-anuncios');
  const p = s.page;
  const card = (id: number) => p.locator(`.meu:has(#m-${U(id)})`);
  const acoes = () => chamadas(s, 'POST /meus-anuncios/:id/acoes').map((c) => c.body);

  // Pausar não precisa de confirmação e manda o motivo
  await card(103).getByRole('button', { name: /^Pausar/ }).click();
  await expect(p.getByText('Anúncio pausado. Ninguém o vê até você reativar.')).toBeVisible();
  expect(acoes()[0]).toEqual({ acao: 'pausar', versao: 3, motivo: 'Pausado pelo vendedor' });
  await expect(card(103).locator('.faixa')).toHaveText(/^Pausado\./);
  await p.screenshot({ path: `${CAPTURAS}/meus-anuncios-pausado-claro-390.png`, fullPage: false });
  // Reativar
  await card(103).getByRole('button', { name: /^Reativar/ }).click();
  await expect(p.getByText('Anúncio reativado.')).toBeVisible();
  expect(acoes()[1]).toEqual({ acao: 'reativar', versao: 4 });
  await expect(card(103).locator('.faixa')).toHaveText(/^Ativo\./);
  // Vender: confirmação; cancelar não chama a API
  await card(103).getByRole('button', { name: /^Marcar como vendida/ }).click();
  await expect(card(103).getByRole('group', { name: 'Marcar como vendida' })).toBeVisible();
  await card(103).getByRole('button', { name: 'Cancelar' }).click();
  expect(acoes()).toHaveLength(2);
  await card(103).getByRole('button', { name: /^Marcar como vendida/ }).click();
  await p.screenshot({ path: `${CAPTURAS}/meus-anuncios-confirmar-claro-390.png`, fullPage: false });
  await card(103).getByRole('button', { name: 'Sim, marcar como vendida' }).click();
  await expect(p.getByText(/marcado como vendido/)).toBeVisible();
  expect(acoes()[2]).toEqual({ acao: 'vender', versao: 5 });
  await expect(card(103).locator('.faixa')).toHaveText(/^Vendida em /);
  // Desfazer
  await card(103).getByRole('button', { name: /^Desfazer venda/ }).click();
  await expect(p.getByText('Venda desfeita.')).toBeVisible();
  expect(acoes()[3]).toEqual({ acao: 'desfazer', versao: 6 });
  // Retirar da análise
  await card(102).getByRole('button', { name: /^Retirar para editar/ }).click();
  await expect(p.getByText(/voltou a ser rascunho/)).toBeVisible();
  await expect(card(102).locator('.faixa')).toHaveText(/^Rascunho/);
  // Remover: confirmação destrutiva; cancelar mantém, confirmar tira da lista
  await card(103).getByRole('button', { name: /^Remover/ }).click();
  await card(103).getByRole('button', { name: 'Cancelar' }).click();
  await expect(card(103)).toHaveCount(1);
  await card(103).getByRole('button', { name: /^Remover/ }).click();
  await expect(card(103).getByRole('group')).toContainText('não tem volta');
  await card(103).getByRole('button', { name: 'Sim, remover' }).click();
  await expect(p.getByText('Anúncio removido.')).toBeVisible();
  await expect(card(103)).toHaveCount(0);
  expect(acoes().at(-1)).toMatchObject({ acao: 'remover' });
  // Descartar o rascunho
  await card(102).getByRole('button', { name: /^Descartar rascunho/ }).click();
  await card(102).getByRole('button', { name: 'Sim, descartar' }).click();
  await expect(p.getByText('Rascunho descartado.')).toBeVisible();
  await expect(p.getByText('Você ainda não anunciou nada')).toBeVisible();
  await p.screenshot({ path: `${CAPTURAS}/meus-anuncios-vazio-claro-390.png`, fullPage: false });
  await limpo(p);
  await p.context().close();
});

test('Meus anúncios: corrigir um recusado, contestar, versão alterada (409), erros e visitante', async () => {
  test.setTimeout(120_000);
  const recusado = LISTA_ESTADOS[3] as Json;
  const s = await abrir(390, 844, 'light', { lista: [recusado, LISTA_ESTADOS[2] as Json, LISTA_ESTADOS[6] as Json], anuncios: [recusado] });
  await ir(s, '/meus-anuncios');
  const p = s.page;
  const card = (id: number) => p.locator(`.meu:has(#m-${U(id)})`);
  // Contestar: texto curto é recusado; texto bom acha a decisão certa e envia
  await card(104).getByRole('button', { name: /^Contestar/ }).click();
  await card(104).getByRole('button', { name: 'Enviar contestação' }).click();
  await expect(p.getByText(/pelo menos 10 letras/)).toBeVisible();
  await p.getByLabel('Por que a decisão deve ser revista?').fill('O verso aparece na terceira foto, mostrei de novo agora.');
  await card(104).getByRole('button', { name: 'Enviar contestação' }).click();
  await expect(p.getByText(/Contestação enviada/)).toBeVisible();
  expect(chamadas(s, 'POST /contestacoes')[0]?.body.decisao_id).toBe(U(700));
  expect(chamadas(s, 'POST /contestacoes')[0]?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  // 409 de versão na ação: avisa e oferece recarregar
  s.plano.custom = { 'POST /meus-anuncios/:id/acoes': falha('VERSAO_ALTERADA') };
  await card(103).getByRole('button', { name: /^Pausar/ }).click();
  await expect(p.getByText(/mudou desde que você abriu a lista/)).toBeVisible();
  const antes = chamadas(s, 'GET /meus-anuncios').length;
  await p.getByRole('button', { name: 'Recarregar a lista' }).click();
  await expect.poll(() => chamadas(s, 'GET /meus-anuncios').length).toBeGreaterThan(antes);
  // Prazo vencido na venda desfeita
  s.plano.custom = { 'POST /meus-anuncios/:id/acoes': falha('PRAZO_DESFAZER_EXPIRADO') };
  await card(107).getByRole('button', { name: /^Desfazer venda/ }).click();
  await expect(p.getByText(/prazo de 7 dias para desfazer a venda terminou/)).toBeVisible();
  // Corrigir: volta a rascunho e abre o formulário
  s.plano.custom = {};
  await card(104).getByRole('button', { name: /^Corrigir e reenviar/ }).click();
  await expect(p.getByRole('heading', { level: 1, name: 'Anunciar uma peça' })).toBeVisible();
  expect(p.url()).toContain(`/anunciar/${U(104)}`);
  expect(chamadas(s, 'POST /meus-anuncios/:id/acoes').at(-1)?.body).toMatchObject({ acao: 'corrigir' });
  await p.context().close();

  // Rede fora e 503 na lista: faixa de erro com "Tentar de novo"
  const r = await abrir(390, 844, 'light', { custom: { 'GET /meus-anuncios': 'abortar' } });
  await ir(r, '/meus-anuncios');
  await expect(r.page.getByText(/Não deu para carregar/)).toBeVisible();
  r.plano.custom = {};
  r.lista = [LISTA_ESTADOS[2] as Json];
  await r.page.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(r.page.locator('.meu')).toHaveCount(1);
  await r.page.context().close();
  const q = await abrir(390, 844, 'light', { custom: { 'GET /meus-anuncios': falha('INDISPONIVEL') } });
  await ir(q, '/meus-anuncios');
  await expect(q.page.getByText(/fora do ar/)).toBeVisible();
  await q.page.screenshot({ path: `${CAPTURAS}/meus-anuncios-erro-claro-390.png`, fullPage: false });
  await q.page.context().close();

  // Visitante
  const v = await abrir(390, 844, 'light', { custom: { 'GET /meus-anuncios': falha('NAO_AUTENTICADO', {}, 'Entre.') }, visitante: true });
  await ir(v, '/meus-anuncios');
  await expect(v.page.getByRole('heading', { name: 'Entre para continuar' })).toBeVisible();
  await v.page.context().close();
});

/* ====================================================================== Ajustes */
test('Vitrine: chips Medalhas e Outros filtram pelo tipo; o fundo da foto é escuro no tema escuro', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/');
  await expect(s.page.getByRole('button', { name: 'Medalhas' })).toBeVisible();
  await s.page.getByRole('button', { name: 'Medalhas' }).click();
  await expect.poll(() => s.page.url()).toContain('tipo=medalha');
  await expect.poll(() => chamadas(s, 'GET /anuncios').some((c) => c.url.searchParams.get('tipo') === 'medalha')).toBe(true);
  await expect(s.page.getByRole('button', { name: 'Medalhas' })).toHaveAttribute('aria-pressed', 'true');
  await s.page.getByRole('button', { name: 'Outros' }).click();
  await expect.poll(() => chamadas(s, 'GET /anuncios').some((c) => c.url.searchParams.get('tipo') === 'outro')).toBe(true);
  await s.page.screenshot({ path: `${CAPTURAS}/vitrine-chips-claro-390.png`, fullPage: false });
  const fundoClaro = await s.page.locator('.cartela__foto').first().evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(fundoClaro).toBe('rgb(29, 25, 19)');
  await limpo(s.page);
  await s.page.context().close();

  const d = await abrir(390, 844, 'dark');
  await ir(d, '/');
  await expect(d.page.locator('.cartela').first()).toBeVisible();
  const fundoEscuro = await d.page.locator('.cartela__foto').first().evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(fundoEscuro).toBe('rgb(29, 25, 19)');
  await d.page.screenshot({ path: `${CAPTURAS}/vitrine-escuro-390.png`, fullPage: false });
  expect(await axe(d.page)).toEqual([]);
  await d.page.context().close();
});

test('Confirmar: a troca de e-mail usa a saída própria do contrato v2', async () => {
  const s = await abrir(390, 844, 'light', { custom: { 'POST /auth/confirmar': { status: 200, body: { escopo: 'troca_email', confirmado: true } } } });
  await ir(s, '/confirmar#th=abcdefghijklmnopqrstuvwxyz012345&tipo=troca_email');
  await s.page.getByRole('button', { name: 'Confirmar e continuar' }).click();
  await expect(s.page.getByRole('heading', { name: 'E-mail confirmado' })).toBeVisible();
  expect(s.page.url()).toContain('/confirmar');
  expect(chamadas(s, 'POST /auth/confirmar')[0]?.body).toEqual({ token_hash: 'abcdefghijklmnopqrstuvwxyz012345', tipo: 'troca_email' });
  await s.page.context().close();
});

/* ====================================================================== Acessibilidade e largura */
test('Axe sem violação séria nas três etapas', async () => {
  test.setTimeout(180_000);
  const s = await abrir(390, 844, 'dark');
  await ir(s, '/anunciar');
  const p = s.page;
  expect(await axe(p), 'etapa 1 vazia').toEqual([]);
  await continuar(p); // erros visíveis também passam no axe
  expect(await axe(p), 'etapa 1 com erros').toEqual([]);
  await etapaFotos(s);
  await etapaPeca(s);
  expect(await axe(p), 'etapa 1 cheia').toEqual([]);
  await continuar(p);
  await continuar(p);
  expect(await axe(p), 'etapa 2 com erros').toEqual([]);
  await etapaDescricaoPreco(s);
  await continuar(p);
  await p.getByText('Itens proibidos').click();
  expect(await axe(p), 'etapa 3').toEqual([]);
  await p.context().close();
});

test('Teclado: lápis de cada linha, Continuar e foco no título da etapa', async () => {
  const s = await abrir(390, 844, 'light');
  await ir(s, '/anunciar');
  const p = s.page;
  await etapaFotos(s);
  await etapaPeca(s);
  // Enter no campo fecha a linha (sem enviar o formulário) e o foco vai ao lápis.
  await p.getByLabel('Título', { exact: true }).press('Enter');
  const lapis = p.getByRole('button', { name: 'Editar título' });
  await expect(lapis).toBeFocused();
  await etapa(p, 1, 'Fotos');
  // O lápis abre a linha com o foco no campo; Escape fecha só a linha e devolve o foco ao lápis.
  await p.keyboard.press('Enter');
  await expect(p.getByLabel('Título', { exact: true })).toBeFocused();
  await p.keyboard.press('End');
  await p.keyboard.type(', bem conservada');
  await p.keyboard.press('Escape');
  await expect(lapis).toBeFocused();
  await expect(p.locator('.dado-linha').filter({ hasText: 'Título' })).toContainText('1925 prata, bem conservada');
  await p.getByRole('button', { name: 'Continuar' }).focus();
  await p.keyboard.press('Enter');
  await etapa(p, 2, 'Descrição e preço');
  expect(await p.evaluate(() => document.activeElement?.id)).toBe('etapa-titulo');
  await p.context().close();
});

test('Sem rolagem lateral em 360, 390, 768 e 1280 (anunciar nas três etapas e meus anúncios)', async () => {
  test.setTimeout(240_000);
  for (const [w, h] of [[360, 740], [390, 844], [768, 1024], [1280, 800]] as const) {
    const s = await abrir(w, h, 'light', { lista: LISTA_ESTADOS, anuncios: LISTA_ESTADOS });
    await ir(s, '/meus-anuncios');
    await limpo(s.page);
    await ir(s, '/anunciar');
    await limpo(s.page);
    await etapaFotos(s);
    await etapaPeca(s);
    await limpo(s.page);
    if (w === 1280) await s.page.screenshot({ path: `${CAPTURAS}/anunciar-1-fotos-dados-1280.png`, fullPage: true });
    await continuar(s.page);
    await etapaDescricaoPreco(s);
    await limpo(s.page);
    if (w === 1280) await s.page.screenshot({ path: `${CAPTURAS}/anunciar-2-descricao-preco-1280.png`, fullPage: true });
    await continuar(s.page);
    await limpo(s.page);
    if (w === 360 || w === 1280) await s.page.screenshot({ path: `${CAPTURAS}/anunciar-3-publicar-${w}.png`, fullPage: true });
    await s.page.context().close();
  }
});

/* ====================================================================== M2: IA por foto (A51 a A61) */
const CAPTURAS_M2 = process.env.CAPTURAS_M2_DIR ?? 'D:/Temp/balcao-m2/capturas';
const NAO_SABE = ['Se a peça é autêntica ou réplica', 'Peso e medidas', 'O estado real da peça (a conservação é só estimativa)', 'Se uma variante ou erro de cunhagem é real (ela só aponta indícios)', 'Quanto a peça vale'];
const ROTULO_IA = 'Estimativa da IA: confira tudo';
const CONSENT_OK = { itens: [{ tipo: 'ia', versao: 'ia-2026-12-05', acao: 'aceitou', em: iso(1) }] };
const SUGESTAO = { tipo: 'moeda', titulo: 'Moeda Brasil 1000 réis 1925', campos: { pais: 'Brasil', denominacao: '1000 réis', ano: 1925, material: 'Prata' }, conservacao: 'MBC', pecas: [] };
const respIa = (sugestao: Json = SUGESTAO, usos = 7) => ({ status: 200, body: { disponivel: true, sugestao, rotulo: ROTULO_IA, nao_sabe: NAO_SABE, usos_restantes: usos } });
const LOTE = {
  campos: {}, pecas: [
    { n: 1, descricao: '1 Real 1994, aço inoxidável', caixa: [120, 80, 420, 380] },
    { n: 2, descricao: '50 centavos 1995, aço inoxidável', caixa: [140, 560, 400, 900] },
    { n: 3, descricao: '10 centavos 1998, aço', caixa: [560, 300, 880, 640] },
    { n: 4, descricao: 'Ficha de telefone (não é moeda)', caixa: null },
  ],
};
mkdirSync(CAPTURAS_M2, { recursive: true });
const identificar = (p: Page) => p.getByRole('button', { name: 'Identificar pela foto' }).click();

test('M2 Anunciar: consentimento, dados preenchidos pela foto com lápis, conferência junto da declaração e publicação (390 e 1280)', async () => {
  test.setTimeout(240_000);
  for (const [w, h] of [[390, 844], [1280, 900]] as const) {
    let consentido = false;
    const s = await abrir(w, h, 'dark', {
      custom: {
        'GET /conta/consentimentos': () => ({ status: 200, body: consentido ? CONSENT_OK : { itens: [] } }),
        'POST /conta/consentimentos': () => {
          consentido = true;
          return { status: 201, body: CONSENT_OK };
        },
        'POST /ia/anuncio': respIa(),
        'PUT /meus-anuncios/:id/conferencia-ia': { status: 200, body: { aceito: true } },
      },
    });
    const p = s.page;
    await ir(s, '/anunciar');
    // A51: sem a foto 1 enviada não há botão; o formulário manual segue igual.
    await expect(p.getByRole('button', { name: 'Identificar pela foto' })).toHaveCount(0);
    await etapaFotos(s);
    await identificar(p);
    const dlg = p.getByRole('dialog', { name: 'Identificar pela foto' });
    await expect(dlg).toBeVisible();
    await expect(dlg.getByText(/o Google pode usar e revisar/)).toBeVisible();
    expect(chamadas(s, 'POST /ia/anuncio'), 'A52: nada sai antes do aceite').toHaveLength(0);
    if (w === 390) expect(await axe(p)).toEqual([]);
    await dlg.getByRole('button', { name: 'Aceitar e identificar' }).click();
    // O título entra direto na linha, fechada, com o lápis ao lado; tipo, país, material e conservação ficam por baixo (não aparecem);
    // sem textos da IA na tela.
    const linha = (rotulo: string) => p.locator('.dado-linha').filter({ has: p.locator('.dado-linha__rotulo', { hasText: new RegExp(`^${rotulo}$`) }) });
    await expect(linha('Título')).toContainText('Moeda Brasil 1000 réis 1925');
    await semCamposAntigos(p);
    await expect(p.getByText(/O que a IA não sabe|Estimativa da IA|identificações por foto/)).toHaveCount(0);
    await expect(p.getByRole('button', { name: 'Identificar pela foto' })).toHaveCount(0);
    expect(chamadas(s, 'POST /conta/consentimentos')[0]?.body).toEqual({ tipo: 'ia', versao: 'ia-2026-12-05', acao: 'aceitou' });
    // vai a foto 1 da grade (o id depende de qual redução terminou antes)
    expect([U(301), U(302)]).toContain(chamadas(s, 'POST /ia/anuncio')[0]?.body.foto_id);
    await p.screenshot({ path: `${CAPTURAS_M2}/anunciar-dados-da-foto-${w}.png`, fullPage: true });
    if (w === 390) expect(await axe(p)).toEqual([]);
    // Corrigir pelo lápis. O título novo não diz o tipo ("Brasil 1925 prata"): fica o tipo que a IA achou.
    await p.getByRole('button', { name: 'Editar título' }).click();
    await p.getByLabel('Título', { exact: true }).fill('Brasil 1925 prata, bem conservada');
    await p.getByRole('button', { name: 'Concluir título' }).click();
    await expect(linha('Título')).toContainText('1925 prata');
    await continuar(p);
    // A descrição vazia vem com os dados que a IA achou e que não aparecem mais como campos.
    const descIa = 'Moeda. País: Brasil. Material: prata. Conservação: MBC, muito bem conservada.';
    await expect(p.getByRole('textbox', { name: 'Descrição' })).toHaveValue(descIa);
    await p.getByLabel(/^Preço/).fill('25,90');
    await continuar(p);
    await etapa(p, 3, 'Publicar');
    await marcarDeclaracao(p);
    await publicar(p);
    await expect(p.getByRole('heading', { name: 'Anúncio publicado' })).toBeVisible();
    const ordem = s.chamadas.map((c) => c.chave).filter((c) => /^(PUT|POST) \/meus-anuncios/.test(c));
    expect(ordem).toEqual(['POST /meus-anuncios', 'PUT /meus-anuncios/:id', 'PUT /meus-anuncios/:id/conferencia-ia', 'POST /meus-anuncios/:id/acoes']);
    expect(chamadas(s, 'PUT /meus-anuncios/:id/conferencia-ia')[0]?.body).toEqual({ campos: ['tipo', 'titulo', 'pais', 'material', 'conservacao'], conferido: true, versao: 2 });
    expect(chamadas(s, 'POST /meus-anuncios/:id/acoes')[0]?.body).toEqual({ acao: 'enviar', versao: 2 });
    // Tipo e dados da sugestão vão no anúncio mesmo escondidos na tela (só os que o catálogo aceita: denominação e ano ficam de fora).
    expect(chamadas(s, 'POST /meus-anuncios')[0]?.body).toEqual({ tipo: 'moeda', categoria: 'peca_avulsa' });
    expect(chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body).toMatchObject({
      tipo: 'moeda',
      titulo: 'Brasil 1925 prata, bem conservada',
      descricao: descIa,
    });
    expect(chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body.campos_dominio).toEqual({ pais: 'Brasil', material: 'prata', conservacao: 'MBC' });
    await limpo(p);
    await p.context().close();
  }
});

test('0510 Anunciar: faixa de mercado ao lado do preço, lida do título; sem referência não aparece nada', async () => {
  for (const w of [360, 1280]) {
    const s = await abrir(w, 844, 'dark', { custom: { 'GET /referencias-preco': ({ url }) => ({ status: 200, body: { suficiente: false, n: 0, minimo: 5, estimativa: url.searchParams.get('ano') === '1935' ? { baixo_centavos: 11000, alto_centavos: 18000, metal_centavos: 3200, metal: 'prata' } : null } }) } });
    const p = s.page;
    await ir(s, '/anunciar');
    await etapaFotos(s);
    await etapaPeca(s, 'Moeda 2000 réis 1935 SOB, Santos Dumont');
    await continuar(p);
    await expect(p.locator('.faixa-mercado')).toContainText('Mercado: R$ 110 a R$ 180');
    await expect(p.locator('.faixa-mercado')).toContainText('SOB');
    expect(Object.fromEntries(chamadas(s, 'GET /referencias-preco')[0]!.url.searchParams)).toEqual({ tipo: 'moeda', pais: 'Brasil', denominacao: '2000 réis', ano: '1935', conservacao: 'SOB', titulo: 'Moeda 2000 réis 1935 SOB, Santos Dumont' });
    await p.screenshot({ path: `${CAPTURAS}/anunciar-2-faixa-mercado-${w}.png`, fullPage: true });
    await limpo(p);
    if (w === 360) expect(await axe(p)).toEqual([]);
    await p.context().close();
  }
  const s = await abrir(390, 844, 'dark', { custom: { 'GET /referencias-preco': { status: 200, body: { suficiente: false, n: 0, minimo: 5, estimativa: null } } } });
  await ir(s, '/anunciar');
  await etapaFotos(s);
  await etapaPeca(s, 'Moeda 2000 réis 1888 SOB Brasil');
  await continuar(s.page);
  await s.page.waitForLoadState('networkidle');
  await expect(s.page.locator('.faixa-mercado')).toHaveCount(0);
  await s.page.context().close();
});

test('M2 Anunciar: "Agora não" não envia nada; indisponível, limite e consentimento vencido seguem no manual', async () => {
  let resposta: { status: number; body: unknown } = { status: 200, body: { disponivel: false, motivo: 'A cota gratuita de hoje acabou' } };
  const s = await abrir(390, 844, 'light', {
    custom: {
      'GET /conta/consentimentos': { status: 200, body: { itens: [] } },
      'POST /conta/consentimentos': { status: 201, body: CONSENT_OK },
      'POST /ia/anuncio': () => resposta,
    },
  });
  const p = s.page;
  await ir(s, '/anunciar');
  await etapaFotos(s);
  await identificar(p);
  await p.getByRole('dialog').getByRole('button', { name: 'Agora não' }).click();
  await expect(p.getByRole('dialog')).toHaveCount(0);
  expect(chamadas(s, 'POST /ia/anuncio'), 'A52: recusou, nenhuma requisição').toHaveLength(0);
  expect(chamadas(s, 'POST /conta/consentimentos')).toHaveLength(0);

  await identificar(p);
  await p.getByRole('dialog').getByRole('button', { name: 'Aceitar e identificar' }).click();
  await expect(p.getByText(/Identificação por foto indisponível agora/)).toBeVisible();
  // o formulário manual continua
  await etapaPeca(s);
  await continuar(p);
  await etapa(p, 2, 'Descrição e preço');
  await p.getByRole('button', { name: 'Voltar' }).click();

  resposta = { status: 429, body: erroApi('LIMITE_ATINGIDO', 'Limite.', { tentar_em: iso(-1) }) };
  await identificar(p); // já consentiu nesta tela: não pergunta de novo
  await expect(p.getByText('Você chegou ao limite de identificações por foto de hoje. Amanhã libera de novo.')).toBeVisible();

  // Tirou a foto 1: a 2 vira capa e a identificação recomeça por ela.
  resposta = { status: 409, body: erroApi('CONSENTIMENTO_NECESSARIO', 'Consentimento.') };
  await p.getByRole('button', { name: 'Remover a foto 1' }).click();
  await identificar(p);
  await expect(p.getByRole('dialog').getByText('O seu aceite não está valendo agora. Para continuar, aceite de novo.')).toBeVisible();
  expect(await axe(p)).toEqual([]);
  await limpo(p);
  await p.context().close();
});

test('M2 Anunciar: lote com pinos que se arrastam, lista acessível, remover e usar a lista na descrição (A61)', async () => {
  test.setTimeout(120_000);
  for (const [w, h] of [[390, 844], [1280, 900]] as const) {
    const s = await abrir(w, h, 'dark', {
      custom: { 'GET /conta/consentimentos': { status: 200, body: CONSENT_OK }, 'POST /ia/anuncio': respIa(LOTE, 1) },
    });
    const p = s.page;
    await ir(s, '/anunciar');
    await etapaFotos(s);
    await identificar(p);
    const foto = p.getByRole('img', { name: /Foto do lote com 3 pinos numerados/ });
    await expect(foto).toBeVisible();
    await expect(foto.locator('g.pino')).toHaveCount(3);
    const lista = p.locator('.lote-ia__lista li');
    await expect(lista).toHaveCount(4);
    await expect(lista.nth(3)).toContainText('Sem posição marcada: vale a foto inteira.');
    await expect(p.getByText('Arraste cada número até a peça. Remova o que não for peça.')).toBeVisible();
    await p.locator('.lote-ia').scrollIntoViewIfNeeded();
    await p.screenshot({ path: `${CAPTURAS_M2}/anunciar-lote-pinos-${w}.png`, fullPage: true });
    // Arrastar o pino 2 com o mouse (no celular, com o dedo)
    const svg = p.locator('svg.lote-ia__foto');
    const pino2 = svg.locator('g.pino').nth(1);
    const antes2 = await pino2.getAttribute('transform');
    const b = await pino2.locator('.pino__disco').boundingBox();
    const q = await svg.boundingBox();
    if (!b || !q) throw new Error('foto do lote sem tamanho');
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
    await p.mouse.move(q.x + q.width * 0.7, q.y + q.height * 0.3, { steps: 5 });
    await p.mouse.up();
    expect(await pino2.getAttribute('transform')).not.toBe(antes2);
    await expect(lista).toHaveCount(4); // arrastar não muda a lista
    // A61: ajustar o pino pelo teclado (setas; Enter conclui e o foco volta ao botão)
    const pino1 = svg.locator('g.pino').first();
    const antes = await pino1.getAttribute('transform');
    await p.getByRole('button', { name: 'Ajustar a posição da peça 1' }).click();
    await expect(p.getByRole('group', { name: 'Posição da peça 1 na foto' })).toBeFocused();
    await expect(pino1).toHaveClass(/pino--ativo/);
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('Shift+ArrowDown');
    expect(await pino1.getAttribute('transform')).not.toBe(antes);
    await p.keyboard.press('Enter');
    await expect(p.getByRole('button', { name: 'Ajustar a posição da peça 1' })).toBeFocused();
    // peça sem posição ganha pino tocando na foto
    await p.getByRole('button', { name: 'Marcar na foto a posição da peça 4' }).click();
    const q2 = await svg.boundingBox(); // a dica do ajuste aparece acima da foto e a empurra para baixo
    if (!q2) throw new Error('foto do lote sem tamanho');
    await p.mouse.click(q2.x + q2.width * 0.8, q2.y + q2.height * 0.8);
    await expect(svg.locator('g.pino')).toHaveCount(4);
    await expect(lista.nth(3)).not.toContainText('Sem posição marcada');
    await p.getByRole('button', { name: 'Concluir a posição da peça 4' }).click();
    await p.getByRole('button', { name: 'Remover a peça 4' }).click();
    await expect(lista).toHaveCount(3);
    await p.getByRole('button', { name: 'Usar lista na descrição' }).click();
    await expect(p.getByText(/Lista colocada no fim da descrição/)).toBeVisible();
    if (w === 390) expect(await axe(p)).toEqual([]);
    // Lote sem tipo nem dados na sugestão: a descrição não ganha o texto da IA, só a lista; o tipo sai do título.
    await etapaPeca(s, 'Lote de moedas do Real');
    await semCamposAntigos(p);
    await continuar(p);
    await expect(p.getByRole('textbox', { name: 'Descrição' })).toHaveValue('Peças na foto:\n1. 1 Real 1994, aço inoxidável\n2. 50 centavos 1995, aço inoxidável\n3. 10 centavos 1998, aço');
    await p.getByLabel(/^Preço/).fill('30');
    await p.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(p.getByText(/Rascunho salvo/)).toBeVisible();
    expect(chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body).toMatchObject({ tipo: 'moeda', categoria: 'peca_avulsa', quantidade: 1 });
    await limpo(p);
    await p.context().close();
  }
});

test('M2 Anunciar: o servidor recusa sem conferência (422 conferencia_ia); a caixa volta desmarcada e explica', async () => {
  let recusar = true;
  const s = await abrir(390, 844, 'light', {
    custom: {
      'PUT /meus-anuncios/:id/conferencia-ia': { status: 200, body: { aceito: true } },
      'POST /meus-anuncios/:id/acoes': (ctx) => {
        if (recusar) {
          recusar = false;
          return { status: 422, body: erroApi('VALIDACAO_INCOMPLETA', 'Falta conferir.', { campos: { conferencia_ia: 'Confira os campos sugeridos pela IA.' } }) };
        }
        return { status: 200, body: { id: U(401), estado: 'ativo', versao: ctx.body.versao + 1 } };
      },
    },
  });
  const p = s.page;
  await atePublicar(s);
  await marcarDeclaracao(p);
  await publicar(p);
  const caixa = p.getByRole('checkbox', { name: /Conferi os dados/ });
  await expect(caixa).toBeFocused();
  await expect(caixa).not.toBeChecked();
  await expect(p.getByText(/vieram da foto, e marque a caixa de novo/)).toBeVisible();
  await caixa.check();
  await publicar(p);
  await expect(p.getByRole('heading', { name: 'Anúncio publicado' })).toBeVisible();
  // Sem registro do que a IA preencheu (rascunho de outra sessão), vão os campos permitidos que estão preenchidos.
  // Desde 07/12/2026 a tela só pede o título; o tipo (tirado do título) não conta como preenchido na tela. O servidor só confere
  // o formato desta lista: os campos registrados saem da sugestão que ele guardou.
  expect(chamadas(s, 'PUT /meus-anuncios/:id/conferencia-ia')[0]?.body.campos).toEqual(['titulo']);
  expect(chamadas(s, 'PUT /meus-anuncios/:id')[0]?.body.tipo).toBe('moeda');
  await limpo(p);
  await p.context().close();
});

test('M2 IA desligada (sem chave ou canal desligado): nem a câmera da busca nem o "Identificar pela foto" aparecem', async () => {
  for (const visitante of [true, false]) {
    const s = await abrir(390, 844, 'light', {
      visitante,
      custom: { 'GET /sessao': { status: 200, body: visitante ? { visitante: true, ia_disponivel: false } : { ...USUARIO, ia_disponivel: false } } },
    });
    await ir(s, '/');
    await expect(s.page.getByRole('searchbox')).toBeVisible();
    await expect(s.page.getByRole('link', { name: 'Buscar por foto' })).toHaveCount(0);
    if (!visitante) {
      await ir(s, '/anunciar');
      await etapaFotos(s);
      await expect(s.page.getByRole('button', { name: 'Identificar pela foto' })).toHaveCount(0);
      expect(chamadas(s, 'POST /ia/anuncio')).toHaveLength(0);
    }
    await limpo(s.page);
    await s.page.context().close();
  }
});

test('M2 Busca por foto: visitante é levado a entrar; conta logada recebe palavras clicáveis, sem prometer peça igual (A60)', async () => {
  test.setTimeout(150_000);
  const v = await abrir(390, 844, 'light', { visitante: true });
  await ir(v, '/');
  await v.page.getByRole('link', { name: 'Buscar por foto' }).click();
  await expect(v.page.getByRole('heading', { name: 'Buscar por foto' })).toBeFocused();
  await expect(v.page.getByRole('link', { name: 'Entrar para buscar por foto' })).toHaveAttribute('href', '/entrar');
  expect(chamadas(v, 'POST /fotos')).toHaveLength(0);
  await v.page.screenshot({ path: `${CAPTURAS_M2}/busca-foto-visitante-390-claro.png`, fullPage: true });
  await v.page.context().close();

  for (const [w, h, tema] of [[390, 844, 'light'], [390, 844, 'dark'], [1280, 900, 'light'], [1280, 900, 'dark']] as const) {
    const nome = `${w}-${tema === 'light' ? 'claro' : 'escuro'}`;
    const s = await abrir(w, h, tema, {
      custom: {
        'GET /conta/consentimentos': { status: 200, body: { itens: [] } },
        'POST /conta/consentimentos': { status: 201, body: CONSENT_OK },
        'POST /ia/busca': { status: 200, body: { disponivel: true, termos: ['1000 réis', 'Brasil 1925', 'moeda de prata'], rotulo: ROTULO_IA, nao_sabe: NAO_SABE, usos_restantes: 9 } },
      },
    });
    const p = s.page;
    await ir(s, '/?tipo=moeda');
    await p.getByRole('link', { name: 'Buscar por foto' }).click();
    await expect(p).toHaveURL(/por_foto=1/);
    await foto(p, 'busca-arquivo', PNG_PEQUENO, 'peca.png');
    const dlg = p.getByRole('dialog', { name: 'Identificar pela foto' });
    await expect(dlg).toBeVisible();
    expect(chamadas(s, 'POST /ia/busca')).toHaveLength(0);
    await dlg.getByRole('button', { name: 'Aceitar e identificar' }).click();
    await expect(p.getByRole('button', { name: /^1000 réis/ })).toBeVisible();
    await expect(p.getByText(/podem não ser da mesma peça/)).toBeVisible();
    await expect(p.getByText(/peça igual/i)).toHaveCount(0);
    expect(chamadas(s, 'POST /ia/busca')[0]?.body).toEqual({ foto_id: U(301), consentimento_versao: 'ia-2026-12-05' });
    await expect.poll(() => chamadas(s, 'DELETE /fotos/:id').length, { message: 'a foto da busca é apagada depois' }).toBe(1);
    await p.screenshot({ path: `${CAPTURAS_M2}/busca-foto-termos-${nome}.png` });
    if (w === 390 && tema === 'light') expect(await axe(p)).toEqual([]);
    await p.getByRole('button', { name: /^Brasil 1925/ }).click();
    await expect(p).toHaveURL(/\?tipo=moeda&q=Brasil\+1925$/);
    await expect(p.getByRole('heading', { name: 'Buscar por foto' })).toHaveCount(0);
    await expect(p.getByRole('searchbox')).toHaveValue('Brasil 1925');
    await limpo(p);
    await p.context().close();
  }
});
