# Balcão Numismático Omnichannel

Ecossistema completo de numismática para **Vendedores**, **Colecionadores** e **Revendedores (Atacado)** unificando **WhatsApp**, **PWA Web (Mesa de Exposição)** e **Espelho no Facebook**.

## Ficha rápida
- **Testar:** `npm ci`, `npm test` (8 testes) e `npm run build`
- **Abrir no PC:** `iniciar-balcao.bat` (tela em http://localhost:3000, API em http://localhost:3001)
- **Onde roda:** só no PC. `render.yaml` está preparado, mas em 01/12/2026 `balcao-api.onrender.com` e `balcao-web.onrender.com` respondiam 404.
- **Código:** https://github.com/rafadjek/balcao-numismatico (público, ramo `main`)
- **Variáveis (só nomes; valores no `.env`, fora do Git):** DATABASE_URL, SUPABASE_CA_CERT_PATH, SUPABASE_CA_CERT, PORT, WHATSAPP_PROVIDER, WHATSAPP_API_URL, WHATSAPP_API_KEY, WHATSAPP_INSTANCE, GOOGLE_GEMINI_API_KEY, META_PAGE_ID, META_ACCESS_TOKEN, NEXT_PUBLIC_API_URL
- **Último teste validado:** 01/12/2026, testes e compilação sem usar o banco real

## Estado atual
- Veio de `D:\Projetos Gemini` em 01/12/2026. Histórico e pendências: `docs/estado-atual.md`.
- A tela mostra só anúncios de exemplo (`ANUNCIOS_SEED`); ainda não consulta a API.
- A gravação no PostgreSQL está escrita, mas a conexão com o Supabase não foi validada.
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
No Windows, abra o Supabase e copie a URI de **Session pooler** em **Connect**. Baixe o certificado em **Database → Settings → SSL Configuration → Download certificate**. Dê dois cliques em `configurar-supabase.bat`, cole a URI mantendo `[YOUR-DATABASE-PASSWORD]` e digite a senha nova. Se o certificado estiver em Downloads com o nome `prod-ca-2021.crt`, o assistente o encontra sozinho; caso contrário, pede o caminho do arquivo. A senha não aparece na tela.

Com `DATABASE_URL` configurada, anúncios, alertas de Radar e sessões do WhatsApp são carregados do PostgreSQL ao iniciar e gravados no banco. O catálogo de referência usa os dados existentes no banco ou os exemplos locais enquanto a tabela estiver vazia.

O endpoint `/health` informa se a API está no modo de demonstração ou conectada ao banco. A gravação dos dados já está escrita, mas ainda falta validá-la com o Supabase real.
