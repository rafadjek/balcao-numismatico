# Estado Atual — Balcão Numismático Omnichannel

- **Data:** 2026-11-26
- **Status:** Persistência PostgreSQL implementada; aguardando validar conexão com a URI Session pooler e o certificado SSL do projeto.

## O que foi entregue
1. **Banco de Dados (`infra/supabase/migrations/001_initial_schema.sql`)** — schema completo.
2. **Pacote Compartilhado (`packages/shared`)** — schemas, prompts, utilitários, seed.
3. **API & Workers (`apps/api`)** — Fastify, debounce, FSM WhatsApp, Gemini Vision + fallback, sharp, Facebook mirror, catálogo PDF. 8 testes.
4. **PWA Web (`apps/web`)** — Mesa de Exposição Numismática, Lupa 4x, Pinos, Mesa Lado a Lado, Radar, Calculadora.
5. **Deploy** — render.yaml com API + Web e variáveis de ambiente documentadas.

## Mudança de pasta (2026-12-01)
- Projeto trazido de `D:\Projetos Gemini` para `D:\Projetos Claude\numismatica\balcao-omnichannel`, com as alterações pendentes e o `.env`. 8 testes e compilação validados.

## Próximos passos
- Ligar a tela à API: `apps/web/src/app/page.tsx` usa só `ANUNCIOS_SEED`.
- Proteger a API antes de publicar: login, autenticação dos webhooks, CORS restrito, limite de uso e validação das entradas.
- Tratar os alertas do `npm audit`.
- Executar `configurar-supabase.bat` com a URI de **Session pooler**, a senha nova e o certificado SSL baixado de Database > Settings > SSL Configuration. O assistente aplica as migrações `001` e `002`.
- Validar reinício da API e leitura/escrita de anúncios, alertas de Radar e sessões no banco.
- Configurar as credenciais Google Gemini, Evolution API e Meta Graph API antes de ativar esses canais.
