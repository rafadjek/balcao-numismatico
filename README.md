# Balcão Numismático Omnichannel

Ecossistema completo de numismática para **Vendedores**, **Colecionadores** e **Revendedores (Atacado)** unificando **WhatsApp**, **PWA Web (Mesa de Exposição)** e **Espelho no Facebook**.

## Ficha rápida
- **Testar:** `npm ci`, `npm test` (8 testes) e `npm run build`
- **Abrir no PC:** `iniciar-balcao.bat` (tela em http://localhost:3000, API em http://localhost:3001)
- **Onde roda:** só no PC. nada publicado. O `render.yaml` e o compose antigo foram removidos em 01/12/2026. Antes, os endereços do Render respondiam 404, mas falta conferir no painel se há algum serviço vinculado.
- **Código:** https://github.com/rafadjek/balcao-numismatico (público, ramo `main`)
- **Variáveis (só nomes; valores no `.env`, fora do Git):** DATABASE_URL, SUPABASE_CA_CERT_PATH, SUPABASE_CA_CERT, PORT, WHATSAPP_PROVIDER, WHATSAPP_API_URL, WHATSAPP_API_KEY, WHATSAPP_INSTANCE, GOOGLE_GEMINI_API_KEY, META_PAGE_ID, META_ACCESS_TOKEN, NEXT_PUBLIC_API_URL
- **Último teste validado:** 01/12/2026, testes e compilação sem usar o banco real

## Estado atual
- Veio de `D:\Projetos Gemini` em 01/12/2026. Histórico e pendências: `docs/estado-atual.md`.
- A tela mostra só anúncios de exemplo (`ANUNCIOS_SEED`); ainda não consulta a API.
- A gravação no PostgreSQL do MVP não foi validada e será substituída. **Não iniciar a API antiga com `DATABASE_URL` preenchida.**
- Novo projeto: `docs/spec.md` (96 critérios), `docs/branding.md` e `docs/plano-tecnico.md`. Lote L0a (contenção) feito; próximos: L0b (banco), L0c (sessão) e L0d (fotos).
- **Não publicar a API ainda:** qualquer pessoa pode marcar anúncio como vendido, ver os telefones dos alertas em `/api/radar` e chamar os webhooks, porque não há login, verificação de origem nem limite de uso. O CORS aceita qualquer site.
- `npm audit` (01/12/2026): 6 alertas (2 críticos na cadeia do Vitest, usado nos testes; altos em PostCSS/Next e Zod). As correções sugeridas mudam a versão principal dos pacotes.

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

## Supabase
**Não aplique as migrações 001 e 002.** Elas criam tabelas com telefones sem RLS (a proteção que controla quem pode ler cada linha). O assistente antigo foi desativado em 01/12/2026, e não se sabe se ele já tinha sido usado. O próximo passo no banco remoto é um inventário **somente de leitura** (seção 14 de `docs/plano-tecnico.md`), sem apagar nem alterar dados.
