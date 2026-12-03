import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RAIZ_EFEMERA, RAIZ_PROJETO, VARIAVEL_BASE_EFEMERA, caminhos } from './lib/caminhos.ts';
import { CODIGO_SAIDA_RECUSA, exigirAmbienteSeguro } from './lib/guarda.ts';

// Guarda primeiro: antes de tocar em disco ou processo.
try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

const { parar } = await import('./lib/servidor.ts');
const { pidVivo } = await import('./lib/processo.ts');

const VITEST = path.join(RAIZ_PROJETO, 'node_modules', 'vitest', 'vitest.mjs');
const SERVIDOR_TELA = path.join(RAIZ_PROJETO, 'tests', 'integracao', 'bff', 'servidor-completo.ts');
const PERFIS: Record<string, string[][]> = {
  db: [[VITEST, 'run', '--config', 'infra/db/testes/vitest.config.ts']],
  integracao: [
    [VITEST, 'run', '--config', 'tests/integracao/banco-local/vitest.config.ts', 'servidor'],
    [VITEST, 'run', '--config', 'tests/integracao/bff/vitest.config.ts'],
  ],
  // servidor completo do fluxo real na tela (apps/web/e2e/fluxo-real.spec.ts): fecha quando a entrada padrão fecha
  tela: [[SERVIDOR_TELA]],
};

const perfil = process.argv[2] ?? '';
const filtro = process.argv.slice(3);
// com filtro (nome de arquivo), roda só o último comando do perfil, filtrado: `node scripts/pg-efemero.ts integracao varredura`
const comandos = filtro.length ? PERFIS[perfil]?.slice(-1).map((c) => [...c, ...filtro]) : PERFIS[perfil];
if (!comandos) {
  console.error(`uso: node scripts/pg-efemero.ts <${Object.keys(PERFIS).join('|')}>`);
  process.exit(2);
}

/** Encerra o servidor de uma base efêmera e apaga a pasta (só filhas diretas de RAIZ_EFEMERA). */
async function limpar(base: string): Promise<void> {
  const c = caminhos(base);
  try {
    await parar(c);
  } catch { /* segue para a remoção */ }
  fs.rmSync(c.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

/** Restos de rodadas mortas (dono não existe mais): servidor encerrado e pasta removida. */
async function varrerOrfas(): Promise<void> {
  for (const nome of fs.existsSync(RAIZ_EFEMERA) ? fs.readdirSync(RAIZ_EFEMERA) : []) {
    const base = path.join(RAIZ_EFEMERA, nome);
    let dono = 0;
    try {
      dono = Number(fs.readFileSync(path.join(base, 'dono.pid'), 'utf8'));
    } catch { /* sem dono: órfã */ }
    if (dono > 0 && pidVivo(dono)) continue;
    await limpar(base);
  }
}

fs.mkdirSync(RAIZ_EFEMERA, { recursive: true });
await varrerOrfas();
const base = path.join(RAIZ_EFEMERA, `r${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`);
fs.mkdirSync(base);
fs.writeFileSync(path.join(base, 'dono.pid'), String(process.pid));

let encerrando = false;
async function sair(codigo: number): Promise<never> {
  if (!encerrando) {
    encerrando = true;
    await limpar(base);
  }
  process.exit(codigo);
}
for (const sinal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(sinal, () => void sair(130));

let codigo = 0;
for (const args of comandos) {
  codigo = await new Promise<number>((resolve) => {
    const f = spawn(process.execPath, args, {
      cwd: RAIZ_PROJETO, stdio: 'inherit', env: { ...process.env, [VARIAVEL_BASE_EFEMERA]: base },
    });
    f.on('error', () => resolve(1));
    f.on('exit', (c) => resolve(c ?? 1));
  });
  if (codigo !== 0) break;
}
await sair(codigo);
