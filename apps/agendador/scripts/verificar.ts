/** "build" do agendador: empacota o Worker (sem node:) e confere o wrangler de exemplo (sem rota nem cron ativos). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const saida = path.join(RAIZ, 'dist', 'index.js');
await build({ entryPoints: [path.join(RAIZ, 'src', 'index.ts')], outfile: saida, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'warning' });
const texto = readFileSync(saida, 'utf8');
if (/["'`]node:[a-z_/]+["'`]/.test(texto)) {
  console.error('ERRO: o bundle do agendador referencia módulos do Node.');
  process.exit(1);
}
const toml = readFileSync(path.join(RAIZ, 'wrangler.toml.exemplo'), 'utf8');
const ativas = toml.split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
const falhas: string[] = [];
if (!ativas.some((l) => /^workers_dev\s*=\s*false\s*$/.test(l.trim()))) falhas.push('workers_dev deve ser false');
if (ativas.some((l) => /^\[?(triggers|\[routes\])|^crons\s*=|^routes?\s*=|^route\s*=/.test(l.trim()))) falhas.push('há cron, trigger ou rota ativos');
if (falhas.length) {
  console.error(`ERRO: ${falhas.join('; ')}`);
  process.exit(1);
}
console.log('agendador: bundle sem node:, workers_dev=false, sem cron ativo.');
