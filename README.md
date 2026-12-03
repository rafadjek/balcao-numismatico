# Balcão (nome de trabalho)

Marketplace aberto de numismática: qualquer pessoa cadastrada anuncia e procura moedas, cédulas, selos e afins, com moderação. Não tem ligação com a loja MundoMoedas. Canais extras (IA por foto, WhatsApp, Facebook, alertas) são opcionais e isolados.

## Ficha rápida
- **Testar tudo:** `npm.cmd ci --ignore-scripts` e `npm.cmd run verificar` (lint, tipos, testes, build, varreduras de segredos/textos/código antigo e audit). Tela: `npm.cmd run test:e2e` (Edge).
- **Banco local:** `npm.cmd run pg:iniciar`, `npm.cmd run test:db`, `npm.cmd run test:integracao` e `npm.cmd run pg:parar`. Só aceita o PostgreSQL deste PC (dados em `D:\Temp\balcao-pg`) e recusa qualquer variável `PG*`, `SUPABASE_*`, `POSTGRES_*` ou URL de banco no ambiente.
- **Abrir no PC:** `iniciar-balcao.bat` (tela em http://127.0.0.1:5173, por enquanto só uma página técnica).
- **Onde roda:** só no PC; **nada publicado**. Render conferido em 02/12/2026: conta gratuita sem nenhum serviço.
- **Código:** https://github.com/rafadjek/balcao-numismatico (público, ramo `main`). O auto-sync envia o código; isso não publica o site.
- **Variáveis:** só nomes, em `.env.example`. Valores reais nunca no Git.
- **Backup (L7, só local):** `npm.cmd run test:backup`; restauração pelo CTO `npm.cmd run backup:restaurar -- --dump <arq> --diario <arq>` (chave privada digitada, banco local novo); diário manual `npm.cmd run diario:exportar`. Workflows `.github/workflows/backup.yml` e `verificar.yml` só com acionamento manual. pg_dump/pg_restore 17 em `D:\Arquivos de Programas\PostgreSQL17\bin`.
- **Modo remoto e publicação:** `db:migrar --remoto`, `db:inventario --remoto` e `npm.cmd run publicar` recusam tudo até o L9 (`infra/db/remoto-esperado.json` e `infra/publicacao.json` estão nulos).
- **Fluxo real no navegador:** `npm.cmd --workspace=apps/web run build` e `npx playwright test -c apps/web/playwright.config.ts fluxo-real` (banco efêmero próprio, servidor real e tela em https local; inclui o fluxo só pelo teclado; capturas em `D:\Temp\balcao-l8\capturas`).
- **Último teste validado:** 03/12/2026, fim da tarde (R3 no Auth real, 2 rodadas; `verificar` código 0). Antes: L8 parte 4 (3+155 de integração, e2e do admin 18/18).
- **Projeto de prova (R1 a R5):** `balcao-provas` no Supabase (free, sa-east-1, descartável; senha e chaves só em `D:\Temp\balcao-provas\r2`, fora do Git). Provas: `node infra/provas/r2-papeis.ts <ref>` e `node infra/provas/r2-api.ts <ref>` (recusam outro projeto). Apagar o projeto ao fim das provas.
- **Prova R0 (só leitura no Supabase):** login já feito neste PC; `npx.cmd supabase db query --read-only --remote=<ref> -f infra/provas/r0-inventario.sql` (o legado é o projeto `evolution`, que fica pausado; reativar só para consultar). **Aprovada em 03/12/2026** (`infra/provas/r0-resultado.md`).

## Estado atual
- Especificação (`docs/spec.md`, 96 critérios), identidade visual (`docs/branding.md`) e plano técnico (`docs/plano-tecnico.md`, v1.2). Detalhes e pendências: `docs/estado-atual.md`.
- Concluídos localmente: provas L0 (banco, sessão, fotos), revisão G0-local e a base L1 (dependências, robô, banco local, migrações, regras, contratos v1 congelados, BFF, Vite, limpeza). A API e a tela antigas foram removidas.
- Prontos localmente: contas, anúncios, busca, moderação, negociação, privacidade (exportar e excluir a conta, de ponta a ponta pelo tick) e painel admin (saúde, canais, backup e prazos). L7 (backup, restauração, modo remoto e publicação) pronto só com destino e servidor simulados. C1 feita: o vendedor escolhe telefone **ou** e-mail de contato (cartão "Contato para compradores" na Conta; contrato v5). L8 parte 1: varredura das 78 rotas e as 3 rotas que faltavam. L8 parte 2: fluxo completo no navegador contra o servidor real em 390 e 1280 (A48), moderação em 360/390/768 e zoom 200%; 6 defeitos reais corrigidos (login depois do cadastro, fila de fotos, corpo `{}` recusado no contato/favorito/interesse, fotos e barra da moderação, rótulos). L8 parte 3: fluxo inteiro só pelo teclado em 1280 e 390; 5 pontos de foco perdido e 3 de foco escondido por contorno de estado corrigidos (exclusão, contato, anúncio enviado, denúncia, moderação, caixa com erro). L8 parte 4: contrato v6 (painel admin usava versão 1 fixa no canal e mostrava "sem registro"; corrigido) e R0 preparada. R0 aprovada em 03/12/2026: legado vazio e fechado, conta gratuita sem cobrança. R2 e R3 aprovadas com limitação registrada em 03/12/2026 (projeto de prova `balcao-provas`; `infra/provas/r2-resultado.md` e `r3-resultado.md`). R3: o Auth real cobre convite, conclusão, recuperação, logout e exclusão, com cadastro público fechado e limite por IP repassado; os logs da plataforma guardam o e-mail (C11 segue bloqueada nesse ponto; conferir a retenção depois de 04/12 17h30). Próximo: R4 (Pages), R5 (e-mail/Drive), R1 (fotos) e L2B2 (adaptador do Auth real). Antes de publicar: R1, R4, R5, C11 (e-mail nos logs do Auth: retenção e decisão) e L9.

## Estrutura
- `packages/shared`: regras do domínio, formatos, filtro de contato e contratos da API (`@balcao/shared/...`).
- `apps/bff`: servidor Hono (vai para o Cloudflare Pages). `apps/agendador`: chama o tick a cada minuto (Worker; cron ligado só na publicação).
- `apps/web`: tela (Vite + React + Tailwind). `apps/robo`: lógica do robô de WhatsApp (sem rede, para o M3).
- `infra/db`: migrações novas e testes do banco. `scripts`: banco local, migração, inventário e verificações.

## Supabase
**Não aplique as migrações antigas 001 e 002** (`infra/supabase/migrations`). Elas criam tabelas com telefones sem RLS. O assistente antigo foi desativado em 01/12/2026, e não se sabe se ele já tinha sido usado. O primeiro passo no banco remoto é um inventário **somente de leitura** (prova R0), sem apagar nem alterar dados.
