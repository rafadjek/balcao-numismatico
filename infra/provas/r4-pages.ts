/**
 * Prova R4 (Cloudflare Pages) contra o projeto Supabase DESCARTÁVEL `balcao-provas`.
 *
 *   node infra/provas/r4-pages.ts <ref-do-projeto-de-prova>           (prova completa)
 *   node infra/provas/r4-pages.ts <ref> apagar                        (apaga o projeto Pages temporário e os envios de teste do Storage)
 *
 * Projeto Pages temporário `balcao-r4-prova` (Direct Upload de uma pasta em D:\Temp, nunca a raiz). Segredos gerados aqui e
 * guardados em D:\Temp\balcao-provas\r4 (fora do Git); a chave secreta do Supabase vem de D:\Temp\balcao-provas\r2. Nada é impresso.
 * Mede pelo `wrangler pages deployment tail --format json`: CPU de lista, detalhe, mídia, HTML e envio de 8 MiB; tempo da consulta
 * de visibilidade (midia_conferir); falha fechada (/api/* sem configuração); 404 real no HTML; cache da mídia, link vencido e foto retirada.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { build } from 'esbuild';
import { montarLink } from '../../apps/bff/src/midia.ts';

const RAIZ = path.resolve(import.meta.dirname, '..', '..');
const DIR_R2 = 'D:\\Temp\\balcao-provas\\r2';
const DIR = 'D:\\Temp\\balcao-provas\\r4';
const SITE = path.join(DIR, 'site');
const HOST = 'aws-0-sa-east-1.pooler.supabase.com';
const PROJETO = 'balcao-r4-prova';
const ORIGEM = `https://${PROJETO}.pages.dev`;
const ref = process.argv[2] ?? '';
const modo = process.argv[3] ?? 'prova';
const ligado = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'supabase', '.temp', 'linked-project.json'), 'utf8')) as { ref?: string; name?: string };
if (!/^[a-z0-9]{20}$/.test(ref) || ligado.ref !== ref || ligado.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');
fs.mkdirSync(DIR, { recursive: true });

function wrangler(args: string[], o: { permitirFalha?: boolean } = {}): { codigo: number; saida: string } {
  const r = spawnSync('npx.cmd', ['wrangler', ...args], { cwd: DIR, encoding: 'utf8', shell: true, windowsHide: true, env: { ...process.env, CI: '1' } });
  const saida = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  if (r.status !== 0 && !o.permitirFalha) throw new Error(`wrangler ${args[0]} ${args[1] ?? ''} falhou (${r.status}): ${saida.slice(-800)}`);
  return { codigo: r.status ?? -1, saida };
}

if (modo === 'apagar') {
  const r = wrangler(['pages', 'project', 'delete', PROJETO, '--yes'], { permitirFalha: true });
  console.log(r.codigo === 0 ? `projeto ${PROJETO} apagado` : `projeto não apagado: ${r.saida.slice(-300)}`);
  // envios de 8 MiB guardados pela prova (r4-entrada/) no bucket do projeto descartável
  const sec = (JSON.parse(fs.readFileSync(path.join(DIR_R2, 'chaves.json'), 'utf8')) as { type: string; api_key: string }[]).find((x) => x.type === 'secret')?.api_key ?? '';
  const cab = { apikey: sec, authorization: `Bearer ${sec}`, 'content-type': 'application/json' };
  let apagados = 0;
  for (;;) {
    const l = (await (await fetch(`https://${ref}.supabase.co/storage/v1/object/list/fotos`, { method: 'POST', headers: cab, body: JSON.stringify({ prefix: 'r4-entrada/', limit: 100 }) })).json()) as { name: string }[];
    if (!Array.isArray(l) || l.length === 0) break;
    const d = await fetch(`https://${ref}.supabase.co/storage/v1/object/fotos`, { method: 'DELETE', headers: cab, body: JSON.stringify({ prefixes: l.map((x) => `r4-entrada/${x.name}`) }) });
    if (!d.ok) break;
    apagados += l.length;
  }
  console.log(`envios de teste apagados do Storage: ${apagados}`);
  process.exit(r.codigo === 0 ? 0 : 1);
}

const URL_BASE = `https://${ref}.supabase.co`;
const brutas = JSON.parse(fs.readFileSync(path.join(DIR_R2, 'chaves.json'), 'utf8')) as { name: string; type: string; api_key: string }[];
const SEC = brutas.find((x) => x.type === 'secret')?.api_key;
if (!SEC) throw new Error('chave secreta ausente');

// ---------------------------------------------------------------- segredos da prova (gerados uma vez, fora do Git)
const ARQ_SEG = path.join(DIR, 'segredos.json');
const hex = (n: number) => crypto.randomBytes(n).toString('hex');
if (!fs.existsSync(ARQ_SEG)) {
  fs.writeFileSync(ARQ_SEG, JSON.stringify({
    LIMITE_HMAC_CHAVE: hex(32), TICK_HMAC: hex(32), MIDIA_HMAC_CHAVE: hex(32),
    EMAIL_HMAC_CHAVES: `1:${hex(32)}`, EMAIL_CIFRA_CHAVES: `1:${crypto.randomBytes(32).toString('base64')}`
  }, null, 2));
}
const seg = JSON.parse(fs.readFileSync(ARQ_SEG, 'utf8')) as Record<string, string>;
if (!seg.R4_SENHA) { seg.R4_SENHA = crypto.randomBytes(18).toString('base64url'); fs.writeFileSync(ARQ_SEG, JSON.stringify(seg, null, 2)); fs.rmSync(path.join(DIR, 'contas.json'), { force: true }); }
const SENHA = seg.R4_SENHA;
const ENV = { ...seg, AMBIENTE: 'preview', SITE_ORIGIN: ORIGEM, VERSAO: 'r4-prova', SUPABASE_URL: URL_BASE, SUPABASE_SECRET_KEY: SEC };

// ---------------------------------------------------------------- 1. bucket privado `fotos`
{
  const r = await fetch(`${URL_BASE}/storage/v1/bucket`, { method: 'POST', headers: { apikey: SEC, authorization: `Bearer ${SEC}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'fotos', name: 'fotos', public: false }) });
  const t = await r.text();
  if (!r.ok && !/already exists|Duplicate/i.test(t)) throw new Error(`bucket: ${r.status} ${t.slice(0, 200)}`);
  const b = (await (await fetch(`${URL_BASE}/storage/v1/bucket/fotos`, { headers: { apikey: SEC, authorization: `Bearer ${SEC}` } })).json()) as { public?: boolean };
  if (b.public !== false) throw new Error('bucket fotos não está privado');
}

// ---------------------------------------------------------------- 2. pasta do site (build do web + _worker.js da prova + _routes.json)
fs.rmSync(SITE, { recursive: true, force: true });
const WEB = path.join(RAIZ, 'apps', 'web', 'dist');
if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('falta o build do web (npm --workspace=apps/web run build)');
fs.cpSync(WEB, SITE, { recursive: true });
fs.copyFileSync(path.join(RAIZ, 'apps', 'bff', 'dist', '_routes.json'), path.join(SITE, '_routes.json'));
await build({ entryPoints: [path.join(RAIZ, 'infra', 'provas', 'r4-worker.ts')], outfile: path.join(SITE, '_worker.js'), bundle: true, format: 'esm', platform: 'browser',
  conditions: ['worker', 'browser'], target: 'es2022', minify: false, legalComments: 'none', logLevel: 'warning' });
const rotas = JSON.parse(fs.readFileSync(path.join(SITE, '_routes.json'), 'utf8')) as { include: string[] };

// ---------------------------------------------------------------- 3. projeto Pages, segredos e publicação
const criado = wrangler(['pages', 'project', 'create', PROJETO, '--production-branch=main', '--force'], { permitirFalha: true });
if (criado.codigo !== 0 && !/already exists|8000002/i.test(criado.saida)) throw new Error(`criar projeto: ${criado.saida.slice(-400)}`);
const ARQ_ENV = path.join(DIR, 'env-producao.json');
fs.writeFileSync(ARQ_ENV, JSON.stringify(ENV));
try { wrangler(['pages', 'secret', 'bulk', ARQ_ENV, `--project-name=${PROJETO}`]); } finally { fs.rmSync(ARQ_ENV, { force: true }); }
const dep = wrangler(['pages', 'deploy', SITE, `--project-name=${PROJETO}`, '--branch=main', '--commit-dirty=true', '--commit-message=prova-r4']);
const prev = wrangler(['pages', 'deploy', SITE, `--project-name=${PROJETO}`, '--branch=semconfig', '--commit-dirty=true', '--commit-message=prova-r4-sem-config']);
const urlDep = /https:\/\/[a-z0-9-]+\.balcao-r4-prova\.pages\.dev/.exec(dep.saida)?.[0] ?? '';
const urlPrev = /https:\/\/[a-z0-9-]+\.balcao-r4-prova\.pages\.dev/.exec(prev.saida)?.[0] ?? '';
if (!/Deployment complete|Success/i.test(dep.saida) || !urlPrev || !urlDep) throw new Error(`publicação sem confirmação: ${dep.saida.slice(-300)} | ${prev.saida.slice(-300)}`);
// a propagação do endereço de produção leva alguns segundos
for (let i = 0; i < 30; i++) {
  const r = await fetch(`${ORIGEM}/api/saude`).catch(() => null);
  if (r?.status === 200 && ((await r.json()) as { versao?: string }).versao === 'r4-prova') break;
  await new Promise((ok) => setTimeout(ok, 3000));
}

// ---------------------------------------------------------------- 4. tail em JSON
const ARQ_TAIL = path.join(DIR, `tail-${Date.now()}.jsonl`);
const saidaTail = fs.openSync(ARQ_TAIL, 'w');
const tail = spawn('npx.cmd', ['wrangler', 'pages', 'deployment', 'tail', urlDep, `--project-name=${PROJETO}`, '--format=json'],
  { cwd: DIR, shell: true, windowsHide: true, stdio: ['ignore', saidaTail, 'pipe'] });
let tailErro = '';
tail.stderr.on('data', (d: Buffer) => { tailErro += d.toString(); });
await new Promise((ok) => setTimeout(ok, 15000));

// ---------------------------------------------------------------- 5. fluxo e medições
type R = { status: number; json: Record<string, any>; texto: string; cab: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Pessoa { id: string; cookie: string; csrf: string }
async function http(metodo: string, caminho: string, o: { corpo?: unknown; p?: Pessoa | null; cookie?: string; bruto?: Buffer; tipo?: string; base?: string } = {}): Promise<R> {
  const h = new Headers({ origin: ORIGEM });
  if (o.p) { h.set('cookie', o.p.cookie); h.set('x-csrf', o.p.csrf); }
  if (o.cookie) h.set('cookie', o.cookie);
  let body: BodyInit | undefined;
  if (o.bruto) { body = o.bruto; h.set('content-type', o.tipo ?? 'image/jpeg'); } else if (o.corpo !== undefined) { body = JSON.stringify(o.corpo); h.set('content-type', 'application/json'); }
  const r = await fetch(`${o.base ?? ORIGEM}${caminho}`, { method: metodo, headers: h, body, redirect: 'manual' });
  const texto = await r.text();
  let json = {};
  try { json = JSON.parse(texto) as object; } catch { /* html ou vazio */ }
  return { status: r.status, json, texto, cab: r.headers };
}
const exigir = (r: R, s: number, o: string): R => { if (r.status !== s) throw new Error(`${o}: HTTP ${r.status} ${r.texto.slice(0, 300)}`); return r; };
const cookieDe = (r: R): string => /__Host-[^=]+=[^;]+/.exec(r.cab.get('set-cookie') ?? '')?.[0] ?? '';

const rodada = hex(4);
const ACEITES = { termos: 'rascunho-1', privacidade: 'rascunho-1' };
// Contas fictícias reaproveitadas entre rodadas (o cadastro tem limite por IP): só a 1ª rodada cadastra.
const ARQ_CONTAS = path.join(DIR, 'contas.json');
const salvas = fs.existsSync(ARQ_CONTAS) ? (JSON.parse(fs.readFileSync(ARQ_CONTAS, 'utf8')) as { rodada: string }) : null;
const rodadaContas = salvas?.rodada ?? rodada;
async function conta(n: number, nome: string): Promise<Pessoa> {
  const nn = String(n).padStart(2, '0');
  const email = `r4-${rodadaContas}${nn}@example.invalid`;
  if (!salvas) {
    const id = `${rodadaContas}-0000-4000-8000-0000000000${nn}`;
    exigir(await http('POST', '/api/auth/cadastro', { corpo: { email, nome, uf: 'SP', aceites: ACEITES, maioridade: true } }), 202, 'cadastro');
    const conf = exigir(await http('POST', '/api/auth/confirmar', { corpo: { token_hash: `r4link-${id}`, tipo: 'convite' } }), 200, 'confirmar');
    exigir(await http('POST', '/api/auth/concluir', { cookie: cookieDe(conf), corpo: { nome, uf: 'SP', senha: SENHA, aceites: ACEITES, maioridade: true } }), 201, 'concluir');
  }
  const ent = exigir(await http('POST', '/api/auth/login', { corpo: { email, senha: SENHA } }), 200, 'login');
  const id = (ent.json.conta?.id ?? '') as string;
  if (!id) throw new Error(`login sem id da conta: ${Object.keys(ent.json).join(',')}`);
  return { id, cookie: cookieDe(ent), csrf: ent.json.csrf as string };
}
const jpeg8 = (semRepasse = false): Buffer => { const b = crypto.randomBytes(8 * 1024 * 1024); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b[4] = semRepasse ? 1 : 0; return b; };
const pausa = (ms = 700) => new Promise((ok) => setTimeout(ok, ms));
const DADOS = { tipo: 'moeda', categoria: 'peca_avulsa', titulo: 'Moeda de 200 Réis (prova R4)', descricao: 'Descrição fictícia da prova R4 com mais de dez letras', preco_centavos: 15000, quantidade: 1, replica: false,
  campos_dominio: { pais: 'Brasil', periodo: 'República', denominacao: '200 Réis', ano: 1900, material: 'Prata', conservacao: 'MBC' } };
const CHK = { fotos: true, texto: true, itens_proibidos: true, replica: true, sem_contato: true };
const marcas: { nome: string; em: number }[] = [];
const marcar = (nome: string) => marcas.push({ nome, em: Date.now() });

/** Executa como balcao_app (como scripts/admin-inicial.ts), pela credencial de migração do projeto descartável. */
async function comoApp(fn: (db: pg.Client) => Promise<void>): Promise<void> {
  const db = new pg.Client({ host: HOST, port: 5432, database: 'postgres', user: `postgres.${ref}`, password: fs.readFileSync(path.join(DIR_R2, 'senha-descartavel.txt'), 'utf8').trim(),
    ssl: { ca: fs.readFileSync(path.join(DIR_R2, 'supabase-ca.crt'), 'utf8'), rejectUnauthorized: true, servername: HOST } });
  db.on('error', () => {});
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE');
    await db.query('SET LOCAL ROLE balcao_app');
    await fn(db);
    await db.query('RESET ROLE');
    await db.query('REVOKE balcao_app FROM CURRENT_USER GRANTED BY CURRENT_USER');
    await db.query('COMMIT');
  } finally { await db.query('ROLLBACK').catch(() => {}); await db.end().catch(() => {}); }
}
// O teto de e-mails nasce 0 (cadastro fechado até a R5). Só no projeto de prova: 20 durante a prova, 0 de novo no fim.
const teto = (v: number) => comoApp(async (db) => { await db.query("UPDATE balcao.config SET valor = $1::jsonb WHERE chave = 'email_teto_dia'", [JSON.stringify(v)]); });

const ver: Record<string, unknown> = {};
let erroFluxo: string | null = null;
try {
  await teto(20);
  marcar('contas');
  const dono = await conta(1, 'Vendedor Ficticio R4');
  const adm = await conta(2, 'Admin Ficticio R4');
  if (!salvas) fs.writeFileSync(ARQ_CONTAS, JSON.stringify({ rodada: rodadaContas }));
  // admin inicial (como scripts/admin-inicial.ts); se outra rodada já criou um admin, concede o papel direto na tabela
  await comoApp(async (db) => {
    const r = (await db.query<{ r: { status: number } }>('SELECT interno.admin_inicial($1::uuid, $2) AS r', [adm.id, 'CRIAR_ADMIN_INICIAL'])).rows[0]?.r;
    if (r?.status !== 201) await db.query("INSERT INTO balcao.papel (conta_id, papel) VALUES ($1, 'admin') ON CONFLICT DO NOTHING", [adm.id]);
  });

  marcar('anuncios');
  const envios: number[] = [];
  const subir = async (semRepasse = false): Promise<string> => {
    await pausa(1500);
    const t = Date.now();
    const r = exigir(await http('POST', '/api/fotos', { p: dono, bruto: jpeg8(semRepasse) }), 201, 'foto 8 MiB');
    envios.push(Date.now() - t);
    return r.json.id as string;
  };
  const publicados: { id: string; codigo: string; versao: number; fotos: string[] }[] = [];
  for (let i = 0; i < 2; i++) {
    const c = exigir(await http('POST', '/api/meus-anuncios', { p: dono, corpo: { ...DADOS, titulo: `${DADOS.titulo} ${i + 1}` } }), 201, 'criar anúncio');
    const f1 = await subir(); const f2 = await subir();
    const e = exigir(await http('PUT', `/api/meus-anuncios/${c.json.id}`, { p: dono, corpo: { ...DADOS, titulo: `${DADOS.titulo} ${i + 1}`, versao: c.json.versao, declaracao_itens_proibidos: true,
      fotos: [{ id: f1, papel: 'anverso', ordem: 0, alt: 'anverso' }, { id: f2, papel: 'reverso', ordem: 1, alt: 'reverso' }] } }), 200, 'editar anúncio');
    const env = exigir(await http('POST', `/api/meus-anuncios/${c.json.id}/acoes`, { p: dono, corpo: { acao: 'enviar', versao: e.json.versao } }), 200, 'enviar');
    const ap = exigir(await http('POST', `/api/moderacao/anuncios/${c.json.id}/decisao`, { p: adm, corpo: { acao: 'aprovar', versao: env.json.versao, checklist: CHK } }), 200, 'aprovar');
    publicados.push({ id: c.json.id as string, codigo: c.json.codigo as string, versao: (ap.json.versao as number | undefined) ?? env.json.versao + 1, fotos: [f1, f2] });
  }
  // onde está a CPU do envio: (a) só a leitura do corpo (sem sessão: 401 depois de ler 8 MiB); (b) envio completo com repasse; (c) sem repasse
  for (let i = 0; i < 4; i++) { await pausa(1500); exigir(await http('POST', '/api/fotos', { bruto: jpeg8() }), 401, 'envio sem sessão'); }
  for (let i = 0; i < 4; i++) { const id = await subir(); await pausa(); exigir(await http('DELETE', `/api/fotos/${id}`, { p: dono }), 204, 'apagar foto avulsa'); }
  for (let i = 0; i < 4; i++) { const id = await subir(true); await pausa(); exigir(await http('DELETE', `/api/fotos/${id}`, { p: dono }), 204, 'apagar foto avulsa'); }
  ver.envios_8mib_ms = envios;
  // plano B: repasse sem ler o corpo em JS
  const repasses: number[] = [];
  for (let i = 0; i < 5; i++) {
    await pausa(1500);
    const r = await fetch(`${ORIGEM}/api/r4/repasse`, { method: 'POST', headers: { 'x-r4-chave': seg.TICK_HMAC as string, 'content-type': 'application/octet-stream' }, body: jpeg8() });
    repasses.push(r.status);
  }
  ver.repasse_status = repasses;

  marcar('medicao');
  const codigo = (publicados[0] as { codigo: string }).codigo.replace('#', '');
  const consultas = ['', '?q=moeda', '?tipo=moeda', '?pais=Brasil&limite=24'];
  let midiaUrls: string[] = [];
  for (let i = 0; i < 30; i++) {
    await pausa();
    const l = exigir(await http('GET', `/api/anuncios${consultas[i % consultas.length]}`), 200, 'lista');
    if (i === 0) midiaUrls = (l.json.itens as { foto: { url: string } | null }[]).map((x) => x.foto?.url).filter((x): x is string => !!x);
    await pausa();
    const d = exigir(await http('GET', `/api/anuncios/${codigo}`), 200, 'detalhe');
    if (i === 0) midiaUrls.push(...(d.json.fotos as { url: string }[]).map((f) => f.url));
    await pausa();
    exigir(await http('GET', midiaUrls[i % midiaUrls.length] as string), 200, 'mídia');
  }
  ver.lista_itens = midiaUrls.length;
  ver.enviadas = { lista: 30, detalhe: 30, midia: 30, envio_8mib: envios.length, envio_so_leitura: 4, html: 3 };

  marcar('html');
  const h404 = await http('GET', '/anuncio/NUM-99999999');
  const h404b = await http('GET', '/anuncio/qualquer-coisa');
  const h200 = await http('GET', `/anuncio/${codigo}`);
  ver.html_404 = { inexistente: h404.status, malformado: h404b.status, tipo: h404.cab.get('content-type'), tem_spa: /id="raiz"|<script/.test(h404.texto) };
  ver.html_200 = { status: h200.status, og: /property="og:title"/.test(h200.texto), canonical: h200.texto.includes(`${ORIGEM}/anuncio/${codigo}`), cache: h200.cab.get('cache-control') };
  ver.spa_rota_desconhecida = (await http('GET', '/conta/qualquer')).status;

  marcar('cache');
  // link público novo de uma foto do 2º anúncio: 1ª leitura (Storage), 2ª e 3ª (cache da instância, se a mesma)
  const alvo = publicados[1] as { id: string; codigo: string; versao: number; fotos: string[] };
  const det2 = exigir(await http('GET', `/api/anuncios/${alvo.codigo.replace('#', '')}`), 200, 'detalhe 2');
  const linkCache = (det2.json.fotos as { url: string }[])[0]?.url as string;
  ver.link_cache_caminho = new URL(linkCache, ORIGEM).pathname;
  const leituras = [];
  for (let i = 0; i < 6; i++) { await pausa(); leituras.push((await http('GET', linkCache)).status); }
  ver.cache_leituras = leituras;
  const fotoId = /\/midia\/([0-9a-f-]{36})\//.exec(linkCache)?.[1] as string;
  const vencido = await montarLink(seg.MIDIA_HMAC_CHAVE as string, fotoId, '1600', 'p', Date.now() - 30 * 60_000);
  const adulterado = linkCache.replace(/a=([\w-])/, (_m, c: string) => `a=${c === 'A' ? 'B' : 'A'}`);
  ver.link_vencido = (await http('GET', vencido.url)).status;
  ver.link_adulterado = (await http('GET', adulterado)).status;
  exigir(await http('POST', `/api/meus-anuncios/${alvo.id}/acoes`, { p: dono, corpo: { acao: 'remover', versao: alvo.versao } }), 200, 'retirar');
  marcar('retirado');
  const depois = [];
  for (let i = 0; i < 4; i++) { await pausa(); depois.push((await http('GET', linkCache)).status); }
  ver.foto_retirada = depois;

  marcar('falha-fechada');
  ver.falha_fechada = {
    saude: (await http('GET', '/api/saude', { base: urlPrev })).status,
    lista: (await http('GET', '/api/anuncios', { base: urlPrev })).status,
    midia: (await http('GET', midiaUrls[0] as string, { base: urlPrev })).status,
    html: (await http('GET', `/anuncio/${codigo}`, { base: urlPrev })).status,
    escrita: (await http('POST', '/api/meus-anuncios', { base: urlPrev, corpo: DADOS })).status,
    corpo_sem_detalhe: (await http('GET', '/api/saude', { base: urlPrev })).texto.slice(0, 200)
  };
  ver.rotas_worker = rotas.include;
} catch (e) {
  erroFluxo = (e as Error).message.replace(SEC, '<secreta>');
} finally {
  await teto(0).catch(() => { erroFluxo = `${erroFluxo ?? ''} | teto de e-mail NÃO voltou a 0`; });
}

// ---------------------------------------------------------------- 6. fecha o tail e analisa
await new Promise((ok) => setTimeout(ok, 20000));
spawnSync('taskkill', ['/pid', String(tail.pid), '/t', '/f'], { windowsHide: true });
fs.closeSync(saidaTail);

/** O tail imprime objetos JSON um após o outro (às vezes em várias linhas): separa pela profundidade das chaves. */
function objetos(texto: string): any[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out = []; let prof = 0; let ini = -1; let str = false; let esc = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{') { if (prof === 0) ini = i; prof++; }
    else if (c === '}') { prof--; if (prof === 0 && ini >= 0) { try { out.push(JSON.parse(texto.slice(ini, i + 1))); } catch { /* ignora */ } ini = -1; } }
  }
  return out;
}
const eventos = objetos(fs.readFileSync(ARQ_TAIL, 'utf8')).filter((e) => e?.event?.request?.url);
const classe = (metodo: string, u: URL, status: number, repasse: boolean): string => {
  const p = u.pathname;
  if (metodo === 'POST' && p === '/api/r4/repasse') return 'repasse_sem_ler_8mib';
  if (metodo === 'POST' && p === '/api/fotos') return status === 401 ? 'envio_so_leitura_8mib' : repasse ? 'envio_8mib_com_repasse' : 'envio_8mib_sem_repasse';
  if (p.startsWith('/midia/')) return 'midia';
  if (p.startsWith('/anuncio/')) return 'html';
  if (p === '/api/anuncios') return 'lista';
  if (/^\/api\/anuncios\/NUM-/.test(p)) return 'detalhe';
  return 'outras';
};
const pct = (xs: number[], p: number): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] as number; };
const porClasse: Record<string, { n: number; cpu: number[]; parede: number[]; resultados: Record<string, number> }> = {};
const rpcMs: Record<string, number[]> = {};
const leiturasStorage: { url: string; leu: boolean; em: number }[] = [];
let semCpu = 0;
for (const e of eventos) {
  const u = new URL(e.event.request.url as string);
  const msgs = ((e.logs ?? []) as { message: unknown[] }[]).map((l) => String(l.message?.[0] ?? ''));
  const k = classe(e.event.request.method as string, u, Number(e.event.response?.status ?? 0), msgs.some((m) => m.includes('"proc":"envio"')));
  const g = (porClasse[k] ??= { n: 0, cpu: [], parede: [], resultados: {} });
  g.n++;
  g.resultados[e.outcome] = (g.resultados[e.outcome] ?? 0) + 1;
  if (typeof e.cpuTime === 'number') g.cpu.push(e.cpuTime); else semCpu++;
  if (typeof e.wallTime === 'number') g.parede.push(e.wallTime);
  let leu = false;
  let rota = '';
  for (const l of (e.logs ?? []) as { message: unknown[] }[]) {
    const m = l.message?.[0];
    if (typeof m !== 'string' || !m.startsWith('{"r4"')) continue;
    const j = JSON.parse(m) as { rpc?: string; storage?: string; ms: number; req?: { rota?: string } };
    if (j.rpc) (rpcMs[j.rpc] ??= []).push(j.ms);
    if (j.storage === 'ler') leu = true;
    if (j.req?.rota) rota = j.req.rota;
  }
  if (k === 'midia') leiturasStorage.push({ url: rota, leu, em: e.eventTimestamp });
}
const resumo = Object.fromEntries(Object.entries(porClasse).map(([k, g]) => [k, { n: g.n, resultados: g.resultados, cpu_p50: pct(g.cpu, 50), cpu_p99: pct(g.cpu, 99), cpu_max: pct(g.cpu, 100), parede_p95: pct(g.parede, 95) }]));
const vis = rpcMs.midia_conferir ?? [];
const resultado = {
  data: new Date().toISOString(), projeto_pages: PROJETO, rodada, erro_fluxo: erroFluxo, eventos_tail: eventos.length, eventos_sem_cpu: semCpu, tail_stderr: tailErro.slice(-500),
  cpu_por_rota: resumo,
  visibilidade_midia_conferir_ms: { n: vis.length, p50: pct(vis, 50), p95: pct(vis, 95), max: pct(vis, 100) },
  rpc_ms_p95: Object.fromEntries(Object.entries(rpcMs).map(([k, v]) => [k, { n: v.length, p95: pct(v, 95) }])),
  cache_mesmo_link: leiturasStorage.filter((x) => x.url === ver.link_cache_caminho).sort((a, b) => a.em - b.em).map((x) => x.leu),
  leituras_storage_midia: { total: leiturasStorage.length, leram_storage: leiturasStorage.filter((x) => x.leu).length },
  verificacoes: ver, arquivo_tail: ARQ_TAIL
};
fs.writeFileSync(path.join(DIR, `r4-resultado-${rodada}.json`), JSON.stringify(resultado, null, 2));
console.log(JSON.stringify(resultado, null, 2));
