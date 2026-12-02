// Lint de todo o código (L1i): packages, apps, scripts, tests e infra. Fora: dist, node_modules e arquivos gerados.
// O código do app bff/agendador não pode importar módulos do Node (roda no Worker); só src/node, scripts e testes podem.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const regras = {
  eqeqeq: ['error', 'always'],
  'no-var': 'error',
  'prefer-const': 'error',
  '@typescript-eslint/no-explicit-any': 'error',
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.next/**', '**/test-results/**', '**/playwright-report/**', '**/coverage/**', '**/*.d.ts'] },
  {
    files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node, ...globals.browser }, parserOptions: { tsconfigRootDir: import.meta.dirname } },
    rules: regras,
  },
  {
    files: ['apps/bff/src/**/*.ts', 'apps/agendador/src/**/*.ts'],
    ignores: ['apps/bff/src/node/**'],
    languageOptions: { globals: { ...globals.serviceworker } },
    rules: {
      ...regras,
      'no-restricted-imports': ['error', { patterns: [{ regex: '^node:', message: 'O app roda no Worker: sem módulos do Node (use src/node).' }] }],
      'no-restricted-globals': ['error', 'process', 'Buffer', '__dirname', '__filename'],
    },
  },
);
