import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const etapas = ['lint', 'types', 'test:unit', 'build', 'verificar:segredos', 'verificar:textos', 'verificar:mvp', 'audit:deps'];

for (const etapa of etapas) {
  console.log(`\n== verificar: ${etapa} ==`);
  const r = spawnSync('npm', ['run', etapa], { cwd: raiz, stdio: 'inherit', shell: true });
  if (r.status !== 0) {
    console.error(`\nverificar: parou em "${etapa}" (código ${r.status ?? 'sinal'}).`);
    process.exit(r.status ?? 1);
  }
}
console.log('\nverificar: tudo passou.');
