import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `--mode vitrine` (usado só pelo teste e2e) inclui a vitrine de componentes; a produção nunca inclui.
export default defineConfig(({ command, mode }) => ({
  plugins: [react()],
  define: { __VITRINE__: JSON.stringify(command === 'serve' || mode === 'vitrine') },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1' },
  build: { outDir: 'dist', sourcemap: false, assetsInlineLimit: 0, cssCodeSplit: false },
}));
