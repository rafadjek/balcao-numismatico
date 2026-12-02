import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Testes puros do backup (sem banco): cifra, manifestos, limpeza com relógio simulado, prazos, segredos e o ciclo com pasta local.
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  test: { include: ['infra/backup/testes/**/*.test.ts'], testTimeout: 60_000 },
});
