/// <reference types="vite/client" />

/** true só no servidor de desenvolvimento e na compilação `--mode vitrine` (testes). Falso no pacote de produção. */
declare const __VITRINE__: boolean;
