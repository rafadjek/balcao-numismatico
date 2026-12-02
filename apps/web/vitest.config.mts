import { defineConfig } from 'vitest/config';

// Só os testes unitários; os e2e (Playwright) ficam em e2e/ e têm o próprio comando.
export default defineConfig({ test: { include: ['src/**/*.test.ts'], environment: 'node' } });
