/**
 * L3B2, aceite na NUVEM: a função definitiva `processar-foto` no projeto DESCARTÁVEL `balcao-provas` (recusa qualquer outro),
 * chamada pelo adaptador REAL do BFF (`criarProcessadorSupabase`), com tokens de envio e Storage reais.
 * Uso (com `npx supabase login` feito neste PC):
 *   node infra/provas/l3b2-nuvem.ts <ref> implantar   empacota a função (com packages/foto/src), grava o segredo e publica
 *   node infra/provas/l3b2-nuvem.ts <ref> prova       corpus pequeno + pesado, ataques ao envelope, 50 em sequência e
 *                                                     3 e 5 simultâneos por formato de 40 MP; confere e apaga cada arquivo
 *   node infra/provas/l3b2-nuvem.ts <ref> apagar      apaga a função, o segredo e o que sobrar em fotos/ da prova
 * Resultado em D:\Temp\balcao-provas\l3b2\nuvem.json (fora do Git). Segredo PROCESSADOR_HMAC só em D:\Temp.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assinarEnvelope } from '../../packages/foto/src/envelope.ts';
import { lerCabecalho, webpLimpo } from '../../packages/foto/src/processar.ts';
import { criarArmazenamentoSupabase } from '../../apps/bff/src/armazenamento-supabase.ts';
import { criarProcessadorSupabase } from '../../apps/bff/src/processador-supabase.ts';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR_R2 = 'D:\\Temp\\balcao-provas\\r2';
const DIR = 'D:\\Temp\\balcao-provas\\l3b2';
const DEPLOY = path.join(DIR, 'deploy');
const ARQ_SEGREDO = path.join(DIR, 'segredo.txt');
const PESADO = 'D:\\Temp\\balcao-provas\\r1\\corpus';
const ref = process.argv[2] ?? '';
const modo = process.argv[3] ?? 'prova';
if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error('uso: node infra/provas/l3b2-nuvem.ts <ref> implantar|prova|apagar');

function supabase(args: string[]): string {
  return execFileSync('npx.cmd', ['supabase', ...args], { encoding: 'utf8', shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
}
const projetos = JSON.parse(supabase(['projects', 'list', '-o', 'json'])) as { id?: string; ref?: string; name: string }[];
if (projetos.find((p) => (p.ref ?? p.id) === ref)?.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');
fs.mkdirSync(DIR, { recursive: true });

const URL_BASE = `https://${ref}.supabase.co`;
const SEC = (JSON.parse(fs.readFileSync(path.join(DIR_R2, 'chaves.json'), 'utf8')) as { type: string; api_key: string }[]).find((x) => x.type === 'secret')?.api_key ?? '';
if (!SEC) throw new Error('chave secreta ausente');
const cabSec = { apikey: SEC, authorization: `Bearer ${SEC}`, 'content-type': 'application/json' };

if (modo === 'implantar') {
  const fn = path.join(DEPLOY, 'supabase', 'functions', 'processar-foto');
  fs.mkdirSync(path.join(fn, 'foto'), { recursive: true });
  fs.copyFileSync(path.join(RAIZ, 'infra', 'supabase', 'functions', 'processar-foto', 'index.ts'), path.join(fn, 'index.ts'));
  for (const a of ['corpo.ts', 'envelope.ts', 'processar.ts']) fs.copyFileSync(path.join(RAIZ, 'packages', 'foto', 'src', a), path.join(fn, 'foto', a));
  fs.writeFileSync(path.join(fn, 'deno.json'), JSON.stringify({ imports: {
    '@imagemagick/magick-wasm': 'npm:@imagemagick/magick-wasm@0.0.46',
    'foto/corpo': './foto/corpo.ts', 'foto/envelope': './foto/envelope.ts', 'foto/processar': './foto/processar.ts'
  } }, null, 2));
  fs.writeFileSync(path.join(DEPLOY, 'supabase', 'config.toml'), 'project_id = "balcao-provas"\n\n[functions.processar-foto]\nverify_jwt = false\n');
  const segredo = fs.existsSync(ARQ_SEGREDO) ? fs.readFileSync(ARQ_SEGREDO, 'utf8').trim() : crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(ARQ_SEGREDO, segredo);
  const env = path.join(DIR, 'segredo.env');
  fs.writeFileSync(env, `PROCESSADOR_HMAC=${segredo}\n`);
  try { supabase(['secrets', 'set', '--env-file', env, `--remote=${ref}`, '--yes']); } finally { fs.rmSync(env, { force: true }); }
  console.log(supabase(['functions', 'deploy', 'processar-foto', '--use-api', '--no-verify-jwt', `--remote=${ref}`, '--workdir', DEPLOY, '--yes']).slice(-300));
  console.log('implantada');
  process.exit(0);
}

async function listarProva(): Promise<string[]> {
  // As fotos da prova ficam em pastas <uuid>/ na raiz de fotos/; lista as pastas e os arquivos de cada uma.
  const r = await fetch(`${URL_BASE}/storage/v1/object/list/fotos`, { method: 'POST', headers: cabSec, body: JSON.stringify({ prefix: '', limit: 1000 }) });
  const pastas = ((await r.json()) as { name: string; id: string | null }[]).filter((x) => x.id === null && /^[0-9a-f-]{36}$/.test(x.name)).map((x) => x.name);
  const chaves: string[] = [];
  for (const p of pastas) {
    const l = (await (await fetch(`${URL_BASE}/storage/v1/object/list/fotos`, { method: 'POST', headers: cabSec, body: JSON.stringify({ prefix: `${p}/`, limit: 10 }) })).json()) as { name: string }[];
    for (const a of l) chaves.push(`${p}/${a.name}`);
  }
  return chaves;
}

if (modo === 'apagar') {
  try { console.log(supabase(['functions', 'delete', 'processar-foto', `--remote=${ref}`, '--yes']).slice(-200)); } catch (e) { console.log('função:', String(e).slice(0, 200)); }
  try { console.log(supabase(['secrets', 'unset', 'PROCESSADOR_HMAC', `--remote=${ref}`, '--yes']).slice(-200)); } catch (e) { console.log('segredo:', String(e).slice(0, 200)); }
  const chaves = await listarProva();
  if (chaves.length) await fetch(`${URL_BASE}/storage/v1/object/fotos`, { method: 'DELETE', headers: cabSec, body: JSON.stringify({ prefixes: chaves }) });
  console.log(`arquivos de prova apagados: ${chaves.length}`);
  process.exit(0);
}

// ---------------------------------------------------------------- prova
const HMAC = fs.readFileSync(ARQ_SEGREDO, 'utf8').trim();
const proc = criarProcessadorSupabase({ url: URL_BASE, chaveSecreta: SEC, chaveHmac: HMAC, timeoutMs: 170_000 });
const stor = criarArmazenamentoSupabase({ url: URL_BASE, chaveSecreta: SEC });
type Linha = { nome: string; esperado: string; obtido: string; ms: number; certo: boolean };
const linhas: Linha[] = [];

async function enviar(bytes: Buffer, tipo: string): Promise<{ obtido: string; ms: number }> {
  const id = crypto.randomUUID();
  const t0 = performance.now();
  const r = await proc.processar(new Response(bytes).body as ReadableStream<Uint8Array<ArrayBuffer>>, bytes.length, id, tipo);
  const ms = Math.round(performance.now() - t0);
  const chaves = [`${id}/1600.webp`, `${id}/480.webp`];
  try {
    if (r.tipo !== 'ok') return { obtido: r.tipo, ms };
    const [g, p] = await Promise.all(chaves.map((k) => stor.ler(k)));
    if (!(g instanceof Uint8Array) || !(p instanceof Uint8Array)) return { obtido: 'sem-arquivo', ms };
    const cg = lerCabecalho(g), cp = lerCabecalho(p);
    if (typeof cg === 'string' || typeof cp === 'string' || cg.formato !== 'webp' || cp.formato !== 'webp' || !webpLimpo(g) || !webpLimpo(p)) return { obtido: 'saida-suja', ms };
    if (cg.largura !== r.largura || cg.altura !== r.altura || g.length + p.length !== r.bytes) return { obtido: 'medidas-erradas', ms };
    return { obtido: `ok:${r.largura}x${r.altura}`, ms };
  } finally {
    await Promise.all(chaves.map((k) => stor.apagar(k)));
  }
}
const comparar = (esp: string, obt: string): boolean => (esp === 'ok' ? obt.startsWith('ok:') : esp.startsWith('ok:') ? obt.split('x')[0] === esp.split('x')[0] && Math.abs(Number(obt.split('x')[1]) - Number(esp.split('x')[1])) <= 1 : esp === 'tamanho' ? obt === 'indisponivel' : obt === 'invalida');
async function corpus(pasta: string, rotulo: string, trocar: Record<string, string> = {}) {
  const esp = JSON.parse(fs.readFileSync(path.join(pasta, 'esperado.json'), 'utf8')) as Record<string, string>;
  for (const [nome, e0] of Object.entries(esp)) {
    const e = trocar[nome] ?? e0;
    const { obtido, ms } = await enviar(fs.readFileSync(path.join(pasta, nome)), nome.endsWith('.png') ? 'image/png' : 'image/jpeg');
    const l = { nome: `${rotulo}/${nome}`, esperado: e, obtido, ms, certo: comparar(e, obtido) };
    linhas.push(l);
    console.log(`${l.certo ? 'ok ' : 'ERR'} ${l.nome.padEnd(40)} ${obtido.padEnd(16)} ${ms} ms`);
  }
}

// 1. aquecimento (partida a frio baixa o magick.wasm do CDN e confere o SHA-256)
const fixtures = path.join(RAIZ, 'packages', 'foto', 'tests', 'fixtures');
const frio = await enviar(fs.readFileSync(path.join(fixtures, 'jpeg-gps.jpg')), 'image/jpeg');
console.log('partida a frio:', frio);
// 2. corpus pequeno e pesado
await corpus(fixtures, 'pequeno');
await corpus(PESADO, 'pesado', { 'webp-40mp.webp': 'formato', 'webp-transparente.webp': 'formato', 'webp-truncado.webp': 'formato', 'webp-animado.webp': 'formato' });
// 3. ataques ao envelope, direto na função
const FN = `${URL_BASE}/functions/v1/processar-foto`;
const jpeg = fs.readFileSync(path.join(fixtures, 'jpeg-gps.jpg'));
const dados = () => ({ fotoId: crypto.randomUUID(), tamanho: jpeg.length, tipo: 'image/jpeg', destino1600: 'x', destino480: 'y' });
for (const [nome, cab, esp] of [
  ['sem-assinatura', {}, 401], ['chave-errada', await assinarEnvelope('fedcba9876543210'.repeat(4), dados(), Date.now()), 401],
  ['vencido-61s', await assinarEnvelope(HMAC, dados(), Date.now() - 61_000), 401],
  ['corpo-maior', await assinarEnvelope(HMAC, { ...dados(), tamanho: jpeg.length - 10 }, Date.now()), 400],
  ['token-falso', await assinarEnvelope(HMAC, dados(), Date.now()), 503]
] as const) {
  const r = await fetch(FN, { method: 'POST', headers: cab as Record<string, string>, body: jpeg });
  await r.body?.cancel();
  linhas.push({ nome: `envelope/${nome}`, esperado: String(esp), obtido: String(r.status), ms: 0, certo: r.status === esp });
  console.log(`envelope/${nome}: ${r.status}`);
}
// 4. carga: 50 em sequência, 3 e 5 simultâneos por formato de 40 MP
const carga: Record<string, unknown> = {};
const p95 = (v: number[]) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * 0.95) - 1];
for (const nome of ['jpeg-40mp.jpg', 'png-40mp.png']) {
  const b = fs.readFileSync(path.join(PESADO, nome));
  const tipo = nome.endsWith('.png') ? 'image/png' : 'image/jpeg';
  const seq: { obtido: string; ms: number }[] = [];
  for (let i = 0; i < 50; i++) seq.push(await enviar(b, tipo));
  const tres = await Promise.all(Array.from({ length: 3 }, () => enviar(b, tipo)));
  const cinco = await Promise.all(Array.from({ length: 5 }, () => enviar(b, tipo)));
  const ms = seq.map((s) => s.ms);
  carga[nome] = {
    seq: { ok: seq.filter((s) => s.obtido.startsWith('ok:')).length, falhas: seq.filter((s) => !s.obtido.startsWith('ok:')).map((s) => s.obtido), p50: [...ms].sort((a, c) => a - c)[24], p95: p95(ms), max: Math.max(...ms) },
    tres: tres.map((r) => `${r.obtido}@${r.ms}`), cinco: cinco.map((r) => `${r.obtido}@${r.ms}`)
  };
  console.log(nome, JSON.stringify(carga[nome]));
}
const sobra = await listarProva();
const resumo = { data: new Date().toISOString(), frio, certos: linhas.filter((l) => l.certo).length, total: linhas.length, erros: linhas.filter((l) => !l.certo), carga, arquivosSobrando: sobra.length };
fs.writeFileSync(path.join(DIR, 'nuvem.json'), JSON.stringify({ resumo, linhas }, null, 1));
console.log(JSON.stringify(resumo, null, 1));
