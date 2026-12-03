/** Gera dist/_worker.js (Cloudflare Pages, modo avançado) e confere que não há módulos do Node. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.join(AQUI, '..');
const SAIDA = path.join(RAIZ, 'dist', '_worker.js');

mkdirSync(path.dirname(SAIDA), { recursive: true });
await build({
  entryPoints: [path.join(RAIZ, 'src', 'worker.ts')],
  outfile: SAIDA,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  conditions: ['worker', 'browser'],
  target: 'es2022',
  minify: false,
  legalComments: 'none',
  logLevel: 'warning'
});
// Pages: /api/*, as fotos (/midia/*) e o HTML do anúncio (/anuncio/*, com 404 real) invocam o Worker; o resto é arquivo estático.
writeFileSync(path.join(RAIZ, 'dist', '_routes.json'), JSON.stringify({ version: 1, include: ['/api/*', '/midia/*', '/anuncio/*'], exclude: [] }, null, 2));

const texto = readFileSync(SAIDA, 'utf8');
const achados = texto.match(/["'`]node:[a-z_/]+["'`]/g);
if (achados) {
  console.error(`ERRO: o bundle do Worker referencia módulos do Node: ${[...new Set(achados)].join(', ')}`);
  process.exit(1);
}
if (!/export\s*\{[^}]*as default/.test(texto) && !/export default/.test(texto)) {
  console.error('ERRO: o bundle não exporta o handler padrão.');
  process.exit(1);
}
console.log(`_worker.js gerado (${texto.length} bytes), sem node:.`);
