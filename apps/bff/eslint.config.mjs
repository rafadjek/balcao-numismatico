// Lint de apps/bff e apps/agendador (rodado da raiz: eslint -c apps/bff/eslint.config.mjs apps/bff apps/agendador).
// O código do app não pode importar módulos do Node (roda no Worker); só o adaptador src/node, os scripts e os testes podem.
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
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  {
    files: ['apps/bff/**/*.{ts,mjs}', 'apps/agendador/**/*.{ts,mjs}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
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
