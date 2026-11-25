# Balcão Numismático Omnichannel

Ecossistema completo de numismática para **Vendedores**, **Colecionadores** e **Revendedores (Atacado)** unificando **WhatsApp**, **PWA Web (Mesa de Exposição)** e **Espelho no Facebook**.

## Estrutura
- `packages/shared`: Schemas Zod, prompts da IA de Visão, utilitários (`#NUM-XXXX`, pHash, `wa.me`) e dados de demonstração.
- `apps/api`: API REST/Webhooks + Máquina de Estados WhatsApp + Debounce 120s + Workers (Visão IA, Recorte `sharp`, Radar, Facebook Mirror, Catálogo PDF).
- `apps/web`: PWA Next.js (App Router + Tailwind) com identidade *Mesa de Exposição Numismática*, Lupa 4x, Pinos Interativos, Mesa Lado a Lado, Radar de Garimpo e Calculadora de Revenda.
- `infra/supabase/migrations/001_initial_schema.sql`: Modelagem completa PostgreSQL com `pgvector` e FTS em português.

## Execução Rápida
```bash
npm install
npm test
npm run dev:api   # http://localhost:3001
npm run dev:web   # http://localhost:3000
```
