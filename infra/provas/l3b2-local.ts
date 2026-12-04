/**
 * L3B2, aceite LOCAL em Deno: a função `processar-foto` de verdade (Deno, magick-wasm do disco) recebe pedidos do adaptador
 * REAL do BFF (`criarProcessadorSupabase`) e grava num Storage simulado que imita os tokens de envio do Supabase
 * (POST /object/upload/sign/... e PUT com ?token=, sem sobrescrever).
 * Uso: node infra/provas/l3b2-local.ts [pasta-do-corpus-pesado]
 *   Sempre: corpus pequeno (packages/foto/tests/fixtures) e ataques ao envelope.
 *   Com a pasta do corpus pesado (infra/provas/r1-corpus.py): o corpus de 40 MP e 50 envios em sequência + 5 simultâneos.
 * Exige o Deno em D:\Arquivos de Programas\deno. Resultado em D:\Temp\balcao-provas\l3b2\local.json (fora do Git).
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assinarEnvelope } from '../../packages/foto/src/envelope.ts';
import { lerCabecalho, webpLimpo } from '../../packages/foto/src/processar.ts';
import { criarProcessadorSupabase } from '../../apps/bff/src/processador-supabase.ts';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DENO = 'D:\\Arquivos de Programas\\deno\\deno.exe';
const FUNCAO = path.join(RAIZ, 'infra', 'supabase', 'functions', 'processar-foto');
const WASM = path.join(RAIZ, 'node_modules', '@imagemagick', 'magick-wasm', 'dist', 'x86', 'magick.wasm');
const SAIDA = 'D:\\Temp\\balcao-provas\\l3b2';
const PESADO = process.argv[2] ?? '';
const HMAC = crypto.randomBytes(32).toString('hex');
const PORTA_FN = 8000;

// ---------------------------------------------------------------- Storage simulado (tokens de envio)
const objetos = new Map<string, Buffer>();
const tokens = new Map<string, string>(); // token -> caminho
const stor = http.createServer((req, res) => {
  const u = new URL(req.url ?? '/', 'http://x');
  const pedacos: Buffer[] = [];
  req.on('data', (d: Buffer) => pedacos.push(d));
  req.on('end', () => {
    const m = /^\/storage\/v1\/object\/upload\/sign\/fotos\/([0-9a-f-]{36}\/(?:1600|480)\.webp)$/.exec(u.pathname);
    if (!m) { res.writeHead(404).end(); return; }
    const caminho = m[1] as string;
    if (req.method === 'POST') {
      if (req.headers.apikey !== 'chave-local') { res.writeHead(403).end(); return; }
      const t = crypto.randomBytes(24).toString('base64url');
      tokens.set(t, caminho);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ url: `/object/upload/sign/fotos/${caminho}?token=${t}` }));
      return;
    }
    if (req.method === 'PUT') {
      const t = u.searchParams.get('token') ?? '';
      if (tokens.get(t) !== caminho) { res.writeHead(400).end('{"error":"invalid token"}'); return; }
      if (objetos.has(caminho)) { res.writeHead(400).end('{"error":"Duplicate"}'); return; }
      objetos.set(caminho, Buffer.concat(pedacos));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    res.writeHead(405).end();
  });
});
await new Promise<void>((ok) => stor.listen(0, '127.0.0.1', ok));
const STOR = `http://127.0.0.1:${(stor.address() as { port: number }).port}`;

// ---------------------------------------------------------------- função em Deno
const fn = spawn(DENO, ['run', '--allow-net', '--allow-env', `--allow-read=${WASM}`, '--config', 'deno.json', 'index.ts'], {
  cwd: FUNCAO, env: { ...process.env, PROCESSADOR_HMAC: HMAC, FOTO_STORAGE_URL: STOR, FOTO_WASM_ARQUIVO: WASM }, stdio: ['ignore', 'pipe', 'pipe']
});
let logFn = '';
fn.stdout.on('data', (d: Buffer) => { logFn += d.toString(); });
fn.stderr.on('data', (d: Buffer) => { logFn += d.toString(); });
const URL_FN = `http://127.0.0.1:${PORTA_FN}`;
for (let i = 0; ; i++) {
  try { await fetch(URL_FN); break; } catch { /* subindo */ }
  if (i > 200) { console.error(logFn); throw new Error('a função não subiu'); }
  await new Promise((r) => setTimeout(r, 150));
}

const proc = criarProcessadorSupabase({ url: STOR, chaveSecreta: 'chave-local', chaveHmac: HMAC, funcaoUrl: URL_FN });
type Linha = { nome: string; esperado: string; obtido: string; ms: number; certo: boolean };
const linhas: Linha[] = [];

async function enviar(bytes: Buffer, tipo: string): Promise<{ obtido: string; ms: number }> {
  const id = crypto.randomUUID();
  const t0 = performance.now();
  const r = await proc.processar(new Response(bytes).body as ReadableStream<Uint8Array<ArrayBuffer>>, bytes.length, id, tipo);
  const ms = Math.round(performance.now() - t0);
  if (r.tipo !== 'ok') return { obtido: r.tipo, ms };
  const g = objetos.get(`${id}/1600.webp`), p = objetos.get(`${id}/480.webp`);
  if (!g || !p) return { obtido: 'sem-arquivo', ms };
  const cg = lerCabecalho(g), cp = lerCabecalho(p);
  if (typeof cg === 'string' || typeof cp === 'string' || cg.formato !== 'webp' || cp.formato !== 'webp' || !webpLimpo(g) || !webpLimpo(p)) return { obtido: 'saida-suja', ms };
  if (cg.largura !== r.largura || cg.altura !== r.altura || g.length + p.length !== r.bytes) return { obtido: 'medidas-erradas', ms };
  return { obtido: `ok:${r.largura}x${r.altura}`, ms };
}

/** Recusa esperada pelo processador = 'invalida' no BFF; 'tamanho' nem chega (o BFF recusa antes: 413). */
const comparar = (esp: string, obt: string): boolean => (esp === 'ok' ? obt.startsWith('ok:') : esp.startsWith('ok:') ? obt === esp || (obt.startsWith('ok:') && Math.abs(Number(obt.split('x')[1]) - Number(esp.split('x')[1])) <= 1 && obt.split('x')[0] === esp.split('x')[0]) : esp === 'tamanho' ? obt === 'indisponivel' : obt === 'invalida');

async function corpus(pasta: string, rotulo: string, trocar: Record<string, string> = {}) {
  const esp = JSON.parse(fs.readFileSync(path.join(pasta, 'esperado.json'), 'utf8')) as Record<string, string>;
  for (const [nome, e0] of Object.entries(esp)) {
    const e = trocar[nome] ?? e0;
    const b = fs.readFileSync(path.join(pasta, nome));
    const { obtido, ms } = await enviar(b, nome.endsWith('.png') ? 'image/png' : 'image/jpeg');
    linhas.push({ nome: `${rotulo}/${nome}`, esperado: e, obtido, ms, certo: comparar(e, obtido) });
  }
}

// ---------------------------------------------------------------- 1. corpus pequeno
await corpus(path.join(RAIZ, 'packages', 'foto', 'tests', 'fixtures'), 'pequeno');

// ---------------------------------------------------------------- 2. ataques ao envelope (direto na função)
const jpeg = fs.readFileSync(path.join(RAIZ, 'packages', 'foto', 'tests', 'fixtures', 'jpeg-gps.jpg'));
async function direto(nome: string, cab: Record<string, string>, corpo: Buffer, esperado: number) {
  const r = await fetch(URL_FN, { method: 'POST', headers: cab, body: corpo });
  await r.body?.cancel();
  linhas.push({ nome: `envelope/${nome}`, esperado: String(esperado), obtido: String(r.status), ms: 0, certo: r.status === esperado });
}
const dados = (id: string) => ({ fotoId: id, tamanho: jpeg.length, tipo: 'image/jpeg', destino1600: 'x', destino480: 'y' });
await direto('sem-assinatura', {}, jpeg, 401);
await direto('chave-errada', await assinarEnvelope('fedcba9876543210'.repeat(4), dados(crypto.randomUUID()), Date.now()), jpeg, 401);
await direto('vencido-61s', await assinarEnvelope(HMAC, dados(crypto.randomUUID()), Date.now() - 61_000), jpeg, 401);
await direto('corpo-maior', await assinarEnvelope(HMAC, { ...dados(crypto.randomUUID()), tamanho: jpeg.length - 10 }, Date.now()), jpeg, 400);
await direto('corpo-menor', await assinarEnvelope(HMAC, { ...dados(crypto.randomUUID()), tamanho: jpeg.length + 10 }, Date.now()), jpeg, 400);
// token de envio que não é o do caminho: a função processa, mas o Storage recusa = 503 sem arquivo
await direto('token-alheio', await assinarEnvelope(HMAC, dados(crypto.randomUUID()), Date.now()), jpeg, 503);
// assinado há 45 s (dentro da janela de ±60 s, fora do prazo de gravar de 40 s): processa mas NÃO grava
{
  const r = await fetch(URL_FN, { method: 'POST', headers: await assinarEnvelope(HMAC, dados(crypto.randomUUID()), Date.now() - 45_000), body: jpeg });
  const t = await r.text();
  linhas.push({ nome: 'envelope/fora-do-prazo', esperado: '503 prazo', obtido: `${r.status} ${t}`, ms: 0, certo: r.status === 503 && t.includes('prazo') });
}
const r404 = await fetch(URL_FN);
linhas.push({ nome: 'envelope/GET', esperado: '404', obtido: String(r404.status), ms: 0, certo: r404.status === 404 });
await r404.body?.cancel();

// ---------------------------------------------------------------- 3. corpus pesado, sequência e simultâneos
const carga: Record<string, { seq: number[]; simult: string[] }> = {};
if (PESADO) {
  // Decisão de 03/12/2026: o servidor recusa WebP (antes da R1 o esperado era "ok").
  await corpus(PESADO, 'pesado', { 'webp-40mp.webp': 'formato', 'webp-transparente.webp': 'formato', 'webp-truncado.webp': 'formato', 'webp-animado.webp': 'formato' });
  for (const nome of ['jpeg-40mp.jpg', 'png-40mp.png']) {
    const b = fs.readFileSync(path.join(PESADO, nome));
    const tipo = nome.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const seq: number[] = [];
    for (let i = 0; i < 50; i++) {
      const r = await enviar(b, tipo);
      if (!r.obtido.startsWith('ok:')) linhas.push({ nome: `seq/${nome}#${i}`, esperado: 'ok', obtido: r.obtido, ms: r.ms, certo: false });
      seq.push(r.ms);
    }
    const simult = (await Promise.all(Array.from({ length: 5 }, () => enviar(b, tipo)))).map((r) => `${r.obtido}@${r.ms}`);
    for (const s of simult) if (!s.startsWith('ok:')) linhas.push({ nome: `simult/${nome}`, esperado: 'ok', obtido: s, ms: 0, certo: false });
    carga[nome] = { seq, simult };
  }
}

fn.kill();
stor.close();
const p95 = (v: number[]) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * 0.95) - 1];
const resumo = {
  data: new Date().toISOString(), deno: true, certos: linhas.filter((l) => l.certo).length, total: linhas.length,
  erros: linhas.filter((l) => !l.certo),
  carga: Object.fromEntries(Object.entries(carga).map(([k, v]) => [k, { p50: [...v.seq].sort((a, b) => a - b)[24], p95: p95(v.seq), max: Math.max(...v.seq), simult: v.simult }]))
};
fs.mkdirSync(SAIDA, { recursive: true });
fs.writeFileSync(path.join(SAIDA, 'local.json'), JSON.stringify({ resumo, linhas }, null, 1));
console.log(JSON.stringify(resumo, null, 1));
process.exit(resumo.erros.length ? 1 : 0);
