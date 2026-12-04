/**
 * Prova R1 na nuvem: Edge Function temporária `r1-foto` no projeto DESCARTÁVEL `balcao-provas` (recusa qualquer outro).
 * Uso (com `npx supabase login` feito neste PC):
 *   node infra/provas/r1-nuvem.ts <ref> implantar   monta a pasta em D:\Temp, grava o segredo e publica a função
 *   node infra/provas/r1-nuvem.ts <ref> prova       corpus inteiro (1x, com saída) + 20 em sequência e 5 simultâneos por formato de 40 MP
 *   node infra/provas/r1-nuvem.ts <ref> apagar      apaga a função e o segredo
 * Resultado bruto em D:\Temp\balcao-provas\r1\nuvem (fora do Git). O corpus vem de infra/provas/r1-corpus.py.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = 'D:\\Temp\\balcao-provas\\r1';
const CORPUS = path.join(DIR, 'corpus');
const SAIDA = path.join(DIR, 'nuvem');
const DEPLOY = path.join(DIR, 'deploy');
const ARQ_SEGREDO = path.join(DIR, 'segredo.txt');
const AQUI = path.dirname(fileURLToPath(import.meta.url));

const ref = process.argv[2] ?? '';
const modo = process.argv[3] ?? 'prova';
if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error('uso: node infra/provas/r1-nuvem.ts <ref> implantar|prova|apagar');

function supabase(args: string[], entrada?: string): string {
  return execFileSync('npx.cmd', ['supabase', ...args], { encoding: 'utf8', shell: true, input: entrada, stdio: ['pipe', 'pipe', 'pipe'] });
}
// Só o projeto de prova: confere o nome pelo próprio CLI antes de qualquer ação.
const projetos = JSON.parse(supabase(['projects', 'list', '-o', 'json'])) as { id?: string; ref?: string; name: string }[];
const alvo = projetos.find((p) => (p.ref ?? p.id) === ref);
if (!alvo || alvo.name !== 'balcao-provas') throw new Error('recusado: só o projeto de prova "balcao-provas".');

if (modo === 'implantar') {
  const fn = path.join(DEPLOY, 'supabase', 'functions', 'r1-foto');
  fs.mkdirSync(fn, { recursive: true });
  for (const a of ['index.ts', 'deno.json']) fs.copyFileSync(path.join(AQUI, 'r1-funcao', a), path.join(fn, a));
  fs.copyFileSync(path.join(AQUI, 'r1-processar.ts'), path.join(fn, 'r1-processar.ts'));
  // O magick.wasm (15 MB) não vai no pacote: o envio pela API recusa (413). A função baixa na partida a frio (CDN fixo na versão).
  fs.rmSync(path.join(fn, 'magick.wasm'), { force: true });
  fs.writeFileSync(path.join(DEPLOY, 'supabase', 'config.toml'),
    `project_id = "balcao-provas"\n\n[functions.r1-foto]\nverify_jwt = false\nstatic_files = ["./functions/r1-foto/magick.wasm"]\n`);
  const segredo = fs.existsSync(ARQ_SEGREDO) ? fs.readFileSync(ARQ_SEGREDO, 'utf8').trim() : crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(ARQ_SEGREDO, segredo);
  const env = path.join(DIR, 'segredo.env');
  fs.writeFileSync(env, `R1_SEGREDO=${segredo}\n`);
  try { supabase(['secrets', 'set', '--env-file', env, `--remote=${ref}`, '--yes']); } finally { fs.rmSync(env, { force: true }); }
  console.log(supabase(['functions', 'deploy', 'r1-foto', '--use-api', '--no-verify-jwt', `--remote=${ref}`, '--workdir', DEPLOY, '--yes']).slice(-400));
  console.log('implantada');
} else if (modo === 'apagar') {
  console.log(supabase(['functions', 'delete', 'r1-foto', `--remote=${ref}`, '--yes']).slice(-200));
  console.log(supabase(['secrets', 'unset', 'R1_SEGREDO', `--remote=${ref}`, '--yes']).slice(-200));
  console.log('apagada');
} else {
  const segredo = fs.readFileSync(ARQ_SEGREDO, 'utf8').trim();
  const url = `https://${ref}.supabase.co/functions/v1/r1-foto`;
  const esperado = JSON.parse(fs.readFileSync(path.join(CORPUS, 'esperado.json'), 'utf8')) as Record<string, string>;
  fs.mkdirSync(SAIDA, { recursive: true });
  type Linha = { nome: string; rodada: string; http: number; ms: number; corpo: Record<string, unknown> };
  const linhas: Linha[] = [];
  async function enviar(nome: string, rodada: string, comSaida = false): Promise<Linha> {
    const bytes = fs.readFileSync(path.join(CORPUS, nome));
    const t0 = performance.now();
    let http = 0;
    let corpo: Record<string, unknown>;
    try {
      const r = await fetch(url + (comSaida ? '?saida=1' : ''), { method: 'POST', headers: { 'x-r1': segredo, 'content-type': 'application/octet-stream' }, body: bytes, signal: AbortSignal.timeout(160_000) });
      http = r.status;
      const t = await r.text();
      try { corpo = JSON.parse(t) as Record<string, unknown>; } catch { corpo = { naoJson: t.slice(0, 200) }; }
    } catch (e) { corpo = { erroRede: String(e).slice(0, 120) }; }
    const l = { nome, rodada, http, ms: Math.round(performance.now() - t0), corpo };
    if (comSaida) {
      for (const k of ['w1600', 'w480'] as const) {
        if (typeof corpo[k] === 'string') fs.writeFileSync(path.join(SAIDA, `${nome}.${k.slice(1)}.webp`), Buffer.from(corpo[k], 'base64'));
        delete corpo[k];
      }
    }
    linhas.push(l);
    const c = corpo as { ok?: boolean; recusa?: string; tempos?: { total?: number }; memoria?: { rssMb?: number }; frio?: boolean };
    console.log(`${rodada.padEnd(12)} ${nome.padEnd(26)} http ${http} ${String(l.ms).padStart(6)} ms  ${c.ok ? 'ok' : c.recusa ?? JSON.stringify(corpo).slice(0, 80)}  srv ${c.tempos?.total ?? '-'} ms  rss ${c.memoria?.rssMb ?? '-'} MB${c.frio ? ' (frio)' : ''}`);
    return l;
  }
  // 1) corpus inteiro uma vez, com saída para conferir metadados e orientação
  let errados = 0;
  for (const [nome, esp] of Object.entries(esperado)) {
    const l = await enviar(nome, 'corpus', true);
    const c = l.corpo as { ok?: boolean; recusa?: string; largura?: number; altura?: number };
    const obtido = c.ok ? (esp.startsWith('ok:') ? `ok:${c.largura}x${c.altura}` : 'ok') : (c.recusa ?? `http ${l.http}`);
    if (obtido !== esp) { errados++; console.log(`  ERRADO: esperado ${esp}, obtido ${obtido}`); }
  }
  // 2) 40 MP: 20 em sequência e 5 simultâneos por formato
  for (const nome of ['jpeg-40mp.jpg', 'png-40mp.png', 'webp-40mp.webp']) {
    for (let i = 0; i < 20; i++) await enviar(nome, `seq-${i + 1}`);
    await Promise.all(Array.from({ length: 5 }, (_, i) => enviar(nome, `simult-${i + 1}`)));
  }
  const p95 = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] ?? 0; };
  const resumo: Record<string, unknown> = { quando: new Date().toISOString(), errados, total: linhas.length };
  for (const nome of ['jpeg-40mp.jpg', 'png-40mp.png', 'webp-40mp.webp']) {
    const ls = linhas.filter((l) => l.nome === nome && l.rodada !== 'corpus');
    resumo[nome] = {
      n: ls.length, ok: ls.filter((l) => l.http === 200).length, http5xx: ls.filter((l) => l.http >= 500 || l.http === 0).length,
      httpOutros: [...new Set(ls.filter((l) => l.http !== 200).map((l) => l.http))], p95Ms: p95(ls.map((l) => l.ms)), maxMs: Math.max(...ls.map((l) => l.ms)),
      rssMaxMb: Math.max(...ls.map((l) => Number((l.corpo.memoria as { rssMb?: number } | null)?.rssMb ?? 0)))
    };
  }
  fs.writeFileSync(path.join(SAIDA, 'linhas.json'), JSON.stringify(linhas, null, 1));
  fs.writeFileSync(path.join(SAIDA, 'resumo.json'), JSON.stringify(resumo, null, 1));
  console.log(JSON.stringify(resumo, null, 1));
}
