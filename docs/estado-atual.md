# Estado Atual — Balcão Numismático Omnichannel

- **Data:** 2026-11-25
- **Status:** MVP Arquitetural e Aplicação Implementados e Validados (`npm test` + `npm run build`)

## O que foi entregue
1. **Banco de Dados (`infra/supabase/migrations/001_initial_schema.sql`):**
   - Tabelas `vendedores`, `grupos_parceiros`, `catalogo_referencia`, `anuncios`, `itens_identificados`, `historico_precos`, `radar_alertas`, `avaliacoes_p2p` e `sessoes_whatsapp`.
   - `custo_medio_unitario_centavos` gerado automaticamente, FTS em português (`unaccent`), `pgvector` para busca visual e índice único anti-duplicidade por `pHash`.
2. **Pacote Compartilhado (`packages/shared`):**
   - Schemas Zod, prompt de sistema e JSON Schema do Gemini Flash, utilitários (`#NUM-XXXX`, Hamming pHash, `wa.me`), e seed realista.
3. **API & Workers (`apps/api`):**
   - Servidor Fastify, debounce de 120s, máquina de estados WhatsApp (grupo silencioso vs privado dual), integração Gemini Vision + fallback, recorte por `bounding_box`, espelho Facebook + gatilho Messenger e catálogo HTML/PDF diário.
   - 7 testes unitários aprovados em `apps/api/tests/core.test.ts`.
4. **PWA Web (`apps/web`):**
   - Interface *Mesa de Exposição Numismática* fiel ao layout enviado, com Modo Veludo (`#111215`) e Papel de Catálogo (`#F8F7F4`), Lupa Digital 4x, Pinos Interativos, Mesa Lado a Lado, Termômetro de Mercado, Radar de Garimpo e Calculadora de Margem para Revenda.
