// Lint só do código novo (scripts, tests/integracao e apps/robo). Os demais pacotes entram em L1i.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.next/**'] },
  {
    files: ['scripts/**/*.{ts,mjs}', 'tests/integracao/**/*.{ts,mjs}', 'apps/robo/**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
);
