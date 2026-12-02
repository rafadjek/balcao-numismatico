# Estado atual: Balcão (nome de trabalho)

- **Data:** 01/12/2026
- **Fase:** especificação, identidade visual e plano técnico prontos. Lote L0a (contenção) feito. Nada publicado.

## Decisões do Rafael
- Marketplace aberto, sem ligação com a loja dele; robô pela Evolution API; escopo completo; só serviços gratuitos.

- **Autorização de 01/12/2026 (noite):** seguir com todos os lotes sem esperar por ele. Os bloqueios do plano continuam valendo: nada de publicação, banco, conta ou serviço remoto, nem custo. C1 a C5, C9 e C10 ainda dependem dele.

## Contenção (L0a)
- Removidos: `render.yaml`, `infra/docker-compose.prod.yml` (tinha senhas padrão; continuam no histórico público do Git), o migrador antigo e o assistente que aplicava 001/002. O `configurar-supabase.bat` só mostra um aviso.
- As migrações 001 e 002 não foram alteradas e não devem ser aplicadas. Não se sabe se já estão no Supabase.

## Código atual
- O MVP ainda existe só como base. A tela usa exemplos. A IA antiga inventa uma peça quando falha, e a API não é segura para publicar.
- Não iniciar a API antiga com `DATABASE_URL` preenchida.

## Provas do L0 (código descartável em `D:/Temp/balcao-provas`)
- **L0b, banco: aprovado localmente** (01/12/2026). O CTO rodou tudo 2 vezes, com um banco novo em cada uma: 40/40 testes, código 0, sem processos restantes.
  - PostgreSQL 17.12 real, via `embedded-postgres` 17.12.0-beta.19 (MIT, **versão beta, só para testes**) e `pg` 8.23.1. Acesso só por 127.0.0.1. Recusa variáveis de banco no ambiente.
  - Cinco papéis, RLS, donos e negações conferidos; 26 falhas plantadas foram detectadas. Legado idêntico e fechado. Reaplicar a migração não muda nada.
  - Corridas: 40/40 em cada cenário (10 forçadas por lado + 20 livres), sem deadlock nas operações. Nas livres de expiração x conclusão, a conclusão venceu as 20: a vitória da expiração só foi comprovada nas forçadas.
  - **Achado:** quem executa a migração mantém `ADMIN OPTION` nos 5 papéis. `SET ROLE` direto é negado, mas essa conta pode conceder o acesso a si mesma. O QA comprovou que, depois disso, ela **lê os contatos cifrados, desliga o gatilho e apaga auditoria antes do prazo**. Um `REVOKE ADMIN OPTION` feito por ela mesma não resolve. Portanto, **a auditoria só é imutável para a aplicação, não para quem tem a credencial de migração**, que vale como administrador: só no PC, durante a migração, nunca no BFF, no Actions ou na VM. R2 precisa conferir isso no Supabase, e o resultado bloqueia L9.
  - **Falta:** Supabase real (R2), com a versão e as permissões dele.
- **L0c, sessão: aprovado localmente** (01/12/2026). Duas execuções do agente e uma do CTO, cada uma com um banco novo: 24/24 testes, código 0, sem processos restantes. Hono 4.13.23 e `@hono/node-server` 2.1.11 (MIT).
  - Cobre cookie opaco, limites simultâneos em 2 instâncias, revogação, Origin/CSRF, papel forjado e conta suspensa ou banida. As variantes inseguras foram detectadas.
  - **Levar para L1/L2B1:** ao reautenticar, o id devolvido pelo Auth precisa ser o mesmo da sessão (senão, a senha de outra pessoa serviria). Se o encerramento no Auth falhar, responder 503 e não abrir sessão. Erro 5xx ou timeout do Auth consome a tentativa.
  - **Para o arquiteto:** o limite por IP é igual ao limite por conta (10 em 15 min, A03). Pessoas na mesma rede podem bloquear umas às outras. Não mudar A03 sem decisão.
  - **Falta:** cookies `Secure`/`__Host-` no navegador, IP na Cloudflare, Auth real e tempo de resposta (R3/R4), além do motivo e do prazo da suspensão (A28).
- **G0-local: aprovado pelo qa-revisor** (01/12/2026), só para o ambiente local. Pediu a correção dos textos sobre a credencial de migração (antes de L1) e sobre A03 (antes de L2B1). O arquiteto vai ajustar o plano.
  - O QA rodou: projeto 8/8 e build; L0b 40/40; L0c 24/24 e mais 3 testes próprios; L0d 12/12. Sem as travas do banco ou a conferência da pessoa na reautenticação, a suíte falhou, como esperado. A falta do limite por conta só foi detectada por um teste extra do QA.
  - **Obrigatório em L2B1:** testar o limite por conta com 11 IPs diferentes (no L0c, o limite por IP escondia essa falha); testar a falha de logout do Auth na reautenticação (503 sem cookie; a sessão anterior também é revogada); resolver A03 antes: 10 falhas de outras pessoas no mesmo IP bloqueiam até quem acerta a senha. **L4B:** motivo e prazo da suspensão (A28).
- **L0d, fotos: aprovado só localmente** (01/12/2026, Node 26.13, Windows; 12/12 testes, código 0). O CTO conferiu por outro método os metadados, a orientação e a aparência das 16 saídas e olhou uma amostra.
  - Arquivos artificiais: JPEG de 12 MP com GPS; JPEG, PNG e WebP de 40 MP. Arquivos com 40 MP + 1 linha são recusados antes da decodificação.
  - `@imagemagick/magick-wasm` 0.0.46 (Apache-2.0): pior tempo de 2,69 s, pico de 381 MB de RSS, WASM de 15,5 MB (5,3 MB com gzip). Não usa threads e a memória ficou estável. **É a primeira opção para R1.**
  - `wasm-vips` 0.0.19 (pacote MIT; licença do libvips embutido a conferir): pior tempo de 0,94 s e pico de 362 MB de RSS. Usa threads e SharedArrayBuffer, e a memória WASM cresceu entre as imagens (reaproveitamento ou vazamento, não esclarecido).
  - Seis das oito saídas de 1600 px passaram da meta de 200 KB, mas não do teto de 600 KB. As de 480 px cumpriram a meta. Refazer a conta de capacidade com fotos reais; com a textura artificial, a estimativa cai de cerca de 4 mil para 2,3 mil fotos.
  - **Falta:** Deno, limites da nuvem (R1), CMYK, transparência e concorrência. O RSS no Windows não equivale à memória da nuvem. Isto **não aprova A13 nem produção**.

## Próximos passos
- **Plano v1.2** (01/12/2026): credencial de migração tratada como de administrador (senha digitada só pelo Rafael, em campo oculto), L1 dividido em L1a a L1i e regras de L2B1 detalhadas.
- **Decisão C12 do CTO (01/12/2026):** A03 passa a usar 10 falhas por conta+IP, 30 por conta e 50 por IP em 15 min. Indisponibilidade do Auth não conta como falha. A spec foi atualizada; os valores continuam configuráveis. Isso libera L2B1 nesse ponto.
- **L1a (dependências): concluído** (01/12/2026, conferido pelo CTO). Vitest 3.2.7→5.1.2, Vite 7.3.8→8.4.0, Zod 3.25.76→4.6.7 (MIT). Testes 8→21 (13 novos de validação), código 0; build com código 0. Audit: 6 alertas→2 (0 críticos). Ficam 1 alto (postcss interno do Next) e 1 moderado (next), resolvidos com a saída do Next em L1h/L1i.
- **L1b (robô): concluído** (01/12/2026, conferido pelo CTO). Novo pacote `apps/robo`, sem rede, banco, ambiente ou importação do MVP. Robô: 33/33 testes e build; raiz: 21/21 e build; `npm ci` limpo depois de incluir o pacote no lock, sem mudar versões. Textos sem emoji e sem telefone; o grupo só gera "captação pendente". Mapa dos 8 testes antigos em `tests/equivalencia-mvp.md`.
  - **Hipóteses para o M3:** gatilho de grupo `#balcao`/`@balcao` e textos do menu. O parser só aceita `@s.whatsapp.net` e `@g.us`; conferir `@lid` na versão da Evolution.
- **L1c (banco local e bloqueio de host): concluído** (01/12/2026, conferido pelo CTO). `pg:iniciar`/`pg:parar` com PostgreSQL 17 só em 127.0.0.1 e dados em `D:\Temp\balcao-pg`; senha e estado legíveis só pelo usuário; nada disso versionado. Sem processos nem portas depois de parar.
  - Bloqueio de host: 152 testes de recusa, sem conexão nem DNS (espião = 0). Integração: 3/3. Iniciar duas vezes não duplica.
  - Comandos com código 0: `ci`, `lint`, `types`, `test:unit` (21 + 33 + 152), `test`, `build` e dois ciclos iniciar/parar. ESLint 10.16.0 e typescript-eslint 8.74.0 (MIT). Até L1i, `apps/api`, `apps/web` e `packages/shared` ficam fora do lint, e `apps/web` fora do `types`.
  - **Atenção:** os scripts de banco recusam qualquer variável `PG*`, `SUPABASE_*`, `POSTGRES_*` ou de URL de banco, mesmo vazia. Rode-os sem essas variáveis.
- **L1d (executor de migrações e 0100, só local): concluído** (01/12/2026, conferido pelo CTO). `db:migrar` usa trava, checksum, uma transação por arquivo, histórico e bloqueio de host. A 0100 cria os schemas e os 5 papéis e fecha o legado sem alterar linhas. `db:inventario` só lê.
  - Correção do CTO: o executor recusa ANTES de executar COMMIT, ROLLBACK, BEGIN, SAVEPOINT, CALL, VACUUM, CONCURRENTLY etc. (102 casos; nenhum efeito no banco). 17 falsos positivos (comentários, strings, `$$`) aceitos.
  - Comandos com código 0: `ci`, `lint`, `types`, `test:unit` (21 + 33 + 152), `test` (21 + 33), `build`, `test:db` (254), `db:migrar` duas vezes (a segunda não muda nada), `db:inventario` e `pg:parar`. 001/002 inalteradas.
  - Inventário: anon, authenticated e service_role sem nenhuma tabela ou função; o `ADMIN OPTION` aparece como "RISCO CONHECIDO (NÃO RESOLVIDO)".
  - Teste local sem `vector`: a linha da extensão sai e `vector(768)` vira `bytea` só no texto enviado ao banco de teste; os arquivos 001/002 não mudam.
- **L1e (domínio, formatos e filtro de contato): concluído** (01/12/2026, conferido pelo CTO). Subcaminhos `@balcao/shared/dominio`, `/formatos` e `/texto` sem `node:`, testados também em bundle de navegador. 228 testes no shared; na raiz, `ci`, `lint`, `types`, `test:unit`, `test` e `build` com código 0.
  - Transições: 49 pares (21 permitidos, 28 recusados) e condições de ator, pausa, venda, moderador único e descarte. O SQL do L3B precisa repetir essas regras.
  - Filtro: 53 positivos e 53 negativos, linear (5 mil caracteres em menos de 50 ms), com limites documentados. Na sondagem do CTO, 16/17 casos do domínio deram certo (Réis, anos, séries, certificados, KM/Pick, preço).
  - **Pendências leves (L3B ou L8):** passam celular de 9 dígitos por extenso sem DDD (o mesmo número em algarismos é bloqueado) e e-mail com espaços ("fulano @ gmail . com"). Incluí-los no filtro ou nos limites documentados. A moderação continua sendo a barreira.
- **L1f (contratos v1): concluído e CONGELADO pelo CTO** (01/12/2026). `@balcao/shared/contratos`, `CONTRATO_VERSAO=1`: 77 rotas do M1 completas e 17 esqueletos M2–M4 (`congelavel:false`). Saídas separadas para público, dono e moderador; nenhum contato no público (varredura com o filtro). 409 testes no shared; na raiz, `ci`, `lint`, `types`, `test:unit`, `test` e `build` com código 0. Simulador `simular:contrato` só em 127.0.0.1.
  - **Decisões do CTO ao congelar:** `VALIDACAO_INCOMPLETA` = **422** (plano 10.1: transição inválida 409, validação 422); o lint passou a cobrir `contratos` e `tests/simuladores`. Aceitos: GET de papel devolve se está concedido; `motivo` ao pausar, `declaracao_itens_proibidos` no PUT e `dado` em dados-contato; código sem `#` em `/anuncios/:codigo`; conservação com as siglas em português (R2).
  - **Hipótese:** a lista fechada de motivos de moderação (inclui `item_proibido`, exigido por A30) foi criada no L1f e pode ser ajustada.
  - **Congelado:** a partir daqui, mudar contrato exige parar o trabalho em paralelo, subir a versão e rodar os testes dos dois lados (plano, seção 3). SHA-256 (início): base `a26e3a30`, esquemas `07ecbb98`, index `662162fa`, rota `d8abc57f`, rotas-m1 `63b55627`, rotas-m2-m4 `619f4f73`, fixtures m1 `3111abc1`.
- **L1g (BFF Hono e agendador): concluído** (01/12/2026, conferido pelo CTO). `apps/bff` com `/api/saude` e proteções comuns: 503 em todas as rotas se a configuração for inválida ou `MODO_DEMO` estiver ligado em produção; 400/404/411/413/415; Origin exato; CSRF preparado; CSP sem `unsafe-inline`; nenhum `Access-Control-*`. `apps/agendador` sem rota pública e sem cron; tick com HMAC (±60 s). Simuladores de auth, storage, processador e relógio só em 127.0.0.1. `hono` 4.13.23 e `@hono/node-server` 2.1.11 (MIT).
  - Testes: BFF 125, agendador 10 e integração 17 + 3; na raiz, `ci`, `lint`, `types`, `test:unit`, `test` e `build` com código 0. Contratos congelados sem mudança (só ajustes de tipos em dois testes do shared).
  - O `_worker.js` tem 1,9 MB (1,1 MB minificado) e não usa `node:`. **Conferir em R4 o limite de tamanho gratuito do Pages.** O armazenamento real contra repetição do tick fica para L6B.
- **L1h (Next → Vite): concluído** (01/12/2026, conferido pelo CTO). Saíram Next, PostCSS, lucide-react, telas antigas, `ANUNCIOS_SEED` e imagens de exemplo. Página técnica neutra em Vite 8.4.0 + React 19 + Tailwind 4.3.5. `npm audit`: **0 alertas**. E2E no Edge (Playwright 1.65.2, sem baixar navegador) em 390 e 1280: sem erro, sem violação da CSP do BFF e sem rolagem horizontal; capturas olhadas pelo CTO.
  - O Zod 4 usa `new Function`, que a CSP proíbe: `csp-sem-eval.ts` liga `jitless` antes dos esquemas. O JS tem 765 KB (181 KB gzip) por causa do Zod dos contratos: otimizar no L2F.
- **L1i** (limpeza do MVP e verificação final do L1): em andamento. Provas remotas R0 a R5 e inventário somente de leitura quando houver login e ambiente isolado. Detalhes em `docs/plano-tecnico.md`, seção 18.
- Antes de abrir ao público: definir o meio de contato quando não há telefone (C1), revisar os textos jurídicos e testar backup e restauração.
