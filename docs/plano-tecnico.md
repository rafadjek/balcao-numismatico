# Plano técnico: Balcão (marketplace de numismática)

Versão 1.1, 01/12/2026 (revisão do CTO com segunda opinião; L0a concluído). Arquiteto Principal. Base: `docs/spec.md` (A01 a A96), `docs/branding.md`, REFERENCIA da numismática e código do MVP.

**Evidência.** [LIDO] e [RESUMO] vêm do pedido do CTO. **[A CONFIRMAR]** = conhecimento do arquiteto sem fonte aberta nesta sessão: conferir na página oficial e testar antes de depender. Este agente não executou comandos nem acessou a internet. Versões "a fixar" são escolhidas na instalação (`npm view <pacote> version peerDependencies`) e gravadas no lockfile.

## 1. Achados no código atual

| # | Achado | Ação |
|---|---|---|
| E1 | `configurar-supabase.ps1` roda `db:migrate` e aplica 001/002 no banco remoto. As tabelas ficam em `public` **sem RLS** e guardam telefone | **Feito em L0a:** `.ps1`, migrador e scripts removidos. O `.bat` só mostra um aviso |
| E2 | Se 001 já foi aplicada, as permissões padrão do Supabase podem expor `vendedores`, `radar_alertas` e `sessoes_whatsapp` a quem tiver a chave pública [A CONFIRMAR] | Inventário só de leitura (seção 14). Se expostas, tirar `public` dos schemas da Data API (reversível, sem apagar nada) e depois aplicar a 0100 |
| E3 | `infra/docker-compose.prod.yml`: senha e chave padrão em repositório público, portas 8080/3001/3000 abertas, Evolution no mesmo banco do app | **Removido em L0a.** O histórico do Git continua público: se esses valores foram usados em algum lugar, trocá-los |
| E4 | `render.yaml` pode publicar sozinho se houver vínculo com o Render. Os endereços davam 404 em 01/12, o que não prova que não há vínculo | **Removido em L0a.** Rafael ainda precisa conferir no painel se há serviço vinculado |
| E5 | `gerarPHashDeterministico` é SHA de texto e `image-cropper` só acrescenta `?crop=` à URL. `sharp` não é dependência direta, só entra pelo Next | Não há pHash nem recorte para aproveitar: implementar de verdade |
| E6 | `vision-ai.ts` não envia a imagem, põe a chave na URL e, se a IA falhar, **inventa** uma peça (960 Réis, confiança 0,87) | Descartar. Falha de IA = formulário manual vazio |
| E7 | O store em memória é a fonte da verdade e cada anúncio é regravado inteiro (`payload`). Com duas instâncias, uma apaga o trabalho da outra. Os erros aparecem depois e os alertas gravados ganham id diferente | Substituir por funções transacionais no PostgreSQL. Não evoluir o store |
| E8 | `migrate.ts` não tinha trava, checksum nem bloqueio por host, e usava uma só transação para tudo | **Removido em L0a.** O executor novo entra em L1 (seção 14) |
| E9 | Telefones nos seeds, no card, no catálogo e no texto do Facebook. Grupo publica direto como ativo | Seeds viram fixture fictícia. Os outros caminhos são removidos |

Versões no lock: Fastify 5.12.8, Next 15.5.29, React 19.3.1, Zod 3.25.76, pg 8.23.1, Vitest 3.2.7, Vite 7.3.8, TypeScript 5.9.3, sharp 0.35.5 (transitiva). No PC do trabalho, o usuário não é administrador e o Smart App Control fica ligado: preferir ferramentas portáteis.

## 2. Decisões

| # | Recomendação única | Motivo | Plano B |
|---|---|---|---|
| D1 Hospedagem | **Site estático + BFF no Cloudflare Pages (mesma origem) + Supabase** (Auth, Postgres, Storage e uma Edge Function só para fotos). A VM Oracle fica apenas com o robô (M3) | O M1 não depende de VM, vaga ou cartão. Cookie e API ficam na mesma origem | **BFF magro:** o Pages só cuida de cookie, CSRF e repasse. O mesmo app Hono roda numa Edge Function `api`, se as cotas forem confirmadas |
| D2 API | **Hono** no lugar do Fastify. Cada ação de escrita chama **uma função SQL = uma transação** | Não há hospedagem gratuita confirmada para o Fastify. O molde serverless recomenda Hono | O mesmo app Hono roda em Node nos testes |
| D3 Frontend | **Vite + React + TypeScript + Tailwind 4**, SPA, no lugar do Next | A tela será refeita. A exportação estática do Next usa scripts embutidos, que dificultam CSP sem `unsafe-inline` [A CONFIRMAR], e detalhes dinâmicos exigem contorno. Sai a cadeia Next/PostCSS alertada | Next 16 estático com hashes de CSP por página, testados |
| D4 Sessão | O Supabase Auth valida senha e e-mail. A sessão é **opaca e nossa**: cookie HttpOnly e só o hash no banco. Os tokens do Supabase são descartados | Nada legível por JavaScript (A40), revogação imediata e nenhuma corrida na renovação de token | Cookie cifrado com os tokens e renovação serializada: só com nova revisão de segurança |
| D5 Autorização | `anon`, `authenticated` e `service_role` **sem acesso às tabelas**. `service_role` só executa funções do schema `api`. Cinco papéis próprios, cada um com uma barreira real (seção 5) | A39 vale mesmo se a chave pública ou o JWT de um usuário vazar | Se R2 reprovar donos separados: parar, voltar ao arquiteto e rever A24 e o isolamento do contato antes de qualquer migração remota |
| D6 Fotos | **WASM em Edge Function sem estado.** Entra o original, saem WebP e pHash. O original nunca é gravado | Os 10 ms de CPU do Worker [RESUMO] não comportam decodificar foto. Contenção com contrato trocável | Cloudflare Images binding, se gratuidade, formatos e ausência de cobrança forem confirmados. Sem opção aprovada, **publicação bloqueada** (seção 8) |
| D7 Tarefas | Outbox no Postgres + Worker `balcao-agendador` com **um** cron por minuto → `/api/interno/tick` | Transacional e testável com relógio simulado. O repositório já declara 4 crons em outros dois Workers, e a cota por conta precisa ser conferida | `pg_cron` + `pg_net` chamando o mesmo endpoint [A CONFIRMAR]. Nunca usar `schedule` do Actions para prazos curtos |
| D8 Backup | Actions (disparado pelo Worker) → `age` → **Google Drive de uma conta dedicada** | Outro provedor, destino privado e chave privada offline | Releases de repositório GitHub **privado**, se limites e termos forem confirmados |
| D9 E-mail | SMTP gratuito configurado no Supabase Auth. Candidato sem domínio próprio: **Gmail da conta dedicada com senha de app** [A CONFIRMAR: limite, termos, entrega] | O e-mail embutido do Supabase não foi verificado e não deve ser usado no lançamento [A CONFIRMAR] | Brevo com remetente verificado ou Resend com domínio, ambos a confirmar. Sem SMTP aprovado: `cadastro_aberto=false` |
| D10 Antispam | Limites no banco, confirmação por e-mail, honeypot fora da ordem de foco e moderação. **Sem CAPTCHA no M1** | Cumpre WCAG 3.3.8 sem depender de terceiros | Turnstile invisível, só após conferir custo, privacidade e acessibilidade |
| D11 Publicação | **Acionamento manual no PC**, a partir de um commit exato em pasta limpa. Pages sem integração com Git | O auto-sync só envia código: nunca publica | `workflow_dispatch` num ambiente protegido, com commit informado |
| D12 Robô | VM Oracle com um **adaptador próprio que só faz conexões de saída** | A Evolution nunca fica exposta | M3 fica "aguardando credencial". Nunca usar o PC do Rafael nem hospedagem paga |

```text
Navegador ─ HTTPS ─► Cloudflare Pages
                      ├─ arquivos da SPA (não usam Function)
                      └─ BFF Hono: /api/*, /midia/*, /anuncio/*
                           ├─► Supabase Auth (senha e e-mail)
                           ├─► RPC do schema api ─► schemas balcao/interno (sem acesso direto)
                           ├─► bucket privado "fotos"
                           └─► Edge Function processar-foto (sem estado) [M2: ia-foto → Gemini]
Worker agendador (1/min) ─ HMAC ─► BFF /interno/tick ─► outbox [M4: Graph API]
      └─ 1x/dia ─► GitHub Actions (ramo producao) ─► dump e fotos cifrados ─► Drive privado
[M3] VM Oracle: Evolution ◄─ rede interna ─► adaptador ─ saída HTTPS + HMAC ─► BFF
```

**Orçamento gratuito (hipóteses a medir).** As 100 mil requisições/dia [RESUMO] são divididas com **todos** os Workers/Pages da conta, inclusive os outros projetos.
- **Uso fixo:** agendador + tick = 2.880/dia (contagem conservadora). No M3, o robô consultando a cada 10 s soma pelo menos 8.640/dia.
- **Como reduzir:** busca com 12 cartões; links das fotos já na resposta da lista; imagens com carregamento sob demanda e sem pré-carga; o detalhe baixa só a face aberta em 1600 px. Os links mudam em blocos de 5 min, para o navegador reaproveitar as fotos. A navegação interna não pede HTML à Function.
- **Visita-modelo (hipótese):** 1 sessão + 2 buscas + 24 miniaturas + 3 detalhes + 4 fotos grandes = **34 requisições e cerca de 1,7 MB**. Cada link aberto direto soma 1.
- **Capacidade por requisições:** (100.000 − 2.880) / 34 ≈ 2.850 visitas/dia se os outros projetos não usarem nada. Com 30% de folga, **cerca de 2.000/dia**. O uso dos outros projetos ainda precisa ser descontado.
- **O tráfego é o limite real:** 5 GB − 1,2 GB de dumps − 0,3 GB de fotos novas e outros usos (hipótese) = 3,5 GB/mês, ou **cerca de 68 visitas/dia sem cache**. Não prometer mais antes de R4.
- **Falta medir:** uso da conta Cloudflare, CPU por rota, se o cron conta como requisição, acertos do cache em `pages.dev`, tamanho real das fotos, tráfego mostrado pelo Supabase e consultas de visibilidade por foto. Refazer a conta com esses números em L0e, L8 e L9.
- **HTML do detalhe: manter na Function.** Ela custa 1 requisição + 1 RPC só em link direto, atualização ou compartilhamento, e entrega **404 HTTP real** e metadados escapados. A SPA pura economiza essa chamada, mas responderia 200 para anúncio retirado e não teria prévia própria, o que não atende ao 404 do link público. Perfil e as demais páginas são SPA: o 404 vem da API e não há metadados do anúncio.
- **Sem sitemap no M1:** A05 proíbe vazamento nele, mas não exige que exista. Um arquivo gerado no build manteria anúncios retirados. Se for criado no futuro, precisa usar `interno.anuncio_publico` e `no-store`.
- Se a cota acabar, `/api/*` deve **falhar fechado**, e o site estático mostra "Estamos em manutenção rápida".
- Com cerca de 235 KB por foto (1600 + 480 px), 95% de 1 GB guarda **cerca de 4 mil fotos**: 2 mil anúncios com 2 fotos ou 500 com 8. O teste A07 com 5 mil anúncios mede o banco, não essa capacidade.
- A conta usa miniaturas de 35 KB, fotos grandes de 200 KB e cerca de 65 KB de JSON. A Cache API em `pages.dev` é **[A CONFIRMAR]** e não entra nela.
- O dump completo diário também consome tráfego: 40 MB × 30 = 1,2 GB/mês. Avisar aos 40 MB e redesenhar para incremental antes dos 50 MB.

**Não adotado (segunda opinião), e por quê:**
- **`schedule` no backup:** roda pelo ramo padrão, `main`, que o auto-sync atualiza sem revisão. O ambiente `backup` continua restrito a `producao`, com disparo externo. A expiração do token é tratada na seção 12.
- **SPA falando direto com o Supabase, com JWT no navegador:** viola A40. Guardar o JWT em cookie perde a revogação imediata de D4.
- **Aceitar a foto já reduzida pelo navegador, ou checar só assinatura e EXIF:** viola A13. Reduzir A13 exige aprovação do Rafael.
- **`createUser` depois de um e-mail próprio:** só com um transporte de e-mail gratuito comprovado, que hoje não existe. Fica como plano B (seção 4). **Não presumir que o Worker consegue enviar SMTP.**

## 3. Pastas e responsabilidades

```text
packages/shared/src/{contratos,dominio,texto,formatos}/   Zod, estados, limites, filtro de contato
packages/foto/{src,tests}/        núcleo WASM sem credenciais
apps/bff/{src,tests}/             Hono; rotas, sessão, adaptadores e montagem do _worker.js
apps/agendador/{src,tests}/       Worker sem rota pública (workers_dev=false)
apps/web/{src,e2e,public}/        SPA, fontes próprias, E2E e capturas
apps/robo/{src,tests}/            parser/debounce/FSM preservados; adaptador no M3
infra/db/{migrations,testes}/     SQL novo e testes de papéis, RLS e concorrência
infra/supabase/functions/         processar-foto; ia-foto no M2
infra/supabase/migrations/        001/002 CONGELADAS: histórico, o executor novo não lê
infra/{robo,backup}/              VM do M3 e rotinas de backup
scripts/  tests/{simuladores,integracao,fixtures}/  .github/workflows/
```

| Caminho | eng-backend | eng-frontend | Observação |
|---|---|---|---|
| `packages/**`, `apps/{bff,agendador,robo}/**`, `infra/**`, `scripts/**`, `tests/**`, `.github/**` | **Altera** | Lê | Simuladores e fixtures têm um só dono |
| `apps/web/**` | Lê | **Altera** | Inclui `apps/web/e2e/**` e `apps/web/package.json`. Exceção: em L1, a troca inicial de Next por Vite é do backend, antes do trabalho paralelo |
| `package.json` da raiz e `package-lock.json` | **Altera** | Não altera | Dependências do frontend entram em L1. Novas: pedir ao CTO, em janela sem trabalho paralelo |
| `README.md`, spec, branding, PRODUCT.md, DESIGN.md | - | - | Somente o CTO. Antes de L2F: `impeccable` (init/document) e `web-design-guidelines` |
| `docs/plano-tecnico.md` | - | - | Somente o arquiteto |

**Contratos:** o dono é o eng-backend. Em L1 ele grava `CONTRATO_VERSAO=1` e os exemplos, o frontend confere sem editar e o CTO congela. Mudança posterior: parar os lotes paralelos, o backend altera e sobe a versão, e os dois lados rodam os testes.
**Auto-sync:** cada edição precisa compilar ou ficar sem uso até o fim do lote. Nunca gravar dump, captura com pessoa real, segredo ou dado real, nem por um instante. Os dados temporários ficam em `D:\Temp\balcao-*`. O ramo de trabalho e a `main` nunca publicam. Ninguém faz checkout de `producao` na pasta sincronizada.

## 4. Sessão, e-mail e autenticação

Cookie `__Host-balcao_sessao`: 32 bytes aleatórios, `HttpOnly; Secure; SameSite=Lax; Path=/`, sem `Domain`. O banco guarda o SHA-256 do token. Validade de 7 dias sem uso e 30 no total. O uso é gravado no máximo a cada 10 min. Novo login, reautenticação e troca de papel geram outro token. Conta suspensa pode entrar, com acesso limitado. Banida só contesta, exporta e exclui.
**CSRF** em todo método que altera dados: `Origin` igual a `SITE_ORIGIN`, tipo de conteúdo esperado e `X-CSRF` = HMAC(token da sessão, `csrf-v1`), obtido em `GET /api/sessao` e guardado só em memória. Antes do login, exigir `Origin` exata e JSON. GET nunca altera estado do negócio. CORS não é liberado.

1. **Cadastro:** recebe e-mail, nome, UF, aceite e maioridade. Uma RPC reserva os limites e cria a linha `convidando`, **antes** de chamar o Auth. O BFF chama o convite administrativo (`/auth/v1/invite`), com **cadastro público desligado no Supabase** [A CONFIRMAR em R3], e grava o `auth_user_id`. Pelo HMAC do e-mail, **só o servidor** sabe o caso: novo → convite; pendente → novo convite ou, se o e-mail já foi confirmado, link de conclusão; concluída → recuperação. A resposta é sempre 202, com um tempo mínimo comum, calibrado em R3. Como todo caso envia um e-mail, falha ou cota dá o mesmo 503 "tente mais tarde".
2. **Confirmação:** o e-mail abre `/confirmar#th=...&tipo=...`. O fragmento não chega ao servidor, e a página o apaga do endereço. Leitores automáticos de e-mail não gastam o link, porque só um **botão** envia o POST. O BFF verifica o hash, e o **banco** escolhe a sessão restrita de 15 min: `cadastro` se a conta ainda não existe, `recuperacao` só se ela foi concluída. O tipo do link não decide isso.
3. **Conclusão:** a pessoa revisa nome e UF já preenchidos, define a senha e confirma aceite e maioridade. `iniciar_conclusao` trava o cadastro e grava `concluindo`, com identificador da operação e prazo de 5 min. O BFF troca a senha pela API administrativa e chama `concluir_cadastro`, que confere o identificador e, **na mesma transação**, cria a conta e grava `concluido`. Repetir não duplica. A conta só nasce aqui. O cadastro pendente expira em 7 dias.
4. **Login:** `reservar_tentativa` conta a tentativa **antes** do Auth, por conta e por IP, de forma atômica. Com sucesso, a tentativa é estornada e a sessão nasce. Depois o BFF encerra a sessão do Supabase. Toda falha devolve a mesma mensagem.
5. **Recuperação:** só vale para conta concluída. Um pendente recebe o link de conclusão, que abre o escopo `cadastro`, nunca `recuperacao`. Todo e-mail usa texto neutro ("Abra o link para continuar"). Como e-mail desconhecido não gera envio, uma falha de SMTP **nunca** muda o 202; ela só marca o canal como degradado. O tempo mínimo é o mesmo. Bloqueios por limite ou canal são decididos **antes** de consultar se a conta existe. A senha nova revoga todas as sessões.
6. **Reautenticação:** pede a senha de novo e vale 10 min. É exigida para trocar e-mail ou telefone, excluir conta, mudar papéis, configurações e canais, e ver QR. A troca de e-mail precisa ser confirmada no endereço novo e, se configurável, também no antigo.

**Limpeza de cadastro abandonado:** o convite cria `auth.users` antes de `conta`. Estados: `convidando → pendente → concluindo → concluido`; a limpeza leva a `expirando → limpo`.
- O job trava a linha e só marca `expirando` se o cadastro tiver vencido, o prazo de 5 min da conclusão tiver acabado **e não existir `conta` em nenhum estado**. Depois disso, `iniciar_conclusao` e `concluir_cadastro` sempre recusam. Se a conclusão ganhar a corrida, a limpeza não começa.
- `autorizar_limpeza_auth` confere tudo de novo imediatamente antes de o BFF apagar o usuário no Auth. O 404 do Auth conta como sucesso, e `confirmar_limpeza` apaga o resto. Se algo cair no meio, o job repete com segurança, pois nenhuma conclusão pode ganhar depois de `expirando`.
- Novo pedido durante `expirando`: terminar essa limpeza antes de convidar de novo. Se ela falhar, o cadastro devolve o mesmo 503 e a recuperação mantém 202.
- Uma varredura diária e paginada encontra usuário do Auth sem `conta` nem cadastro em andamento, inclusive quando o BFF caiu logo após o convite. Se o link for usado antes de o id ser gravado, o servidor vincula a linha pelo HMAC do e-mail que o Auth verificou. Linha `convidando` sem id só é limpa depois que a varredura completa confirma se há usuário no Auth. A varredura só age após 7 dias, pelo **mesmo** protocolo. Conta concluída, suspensa, banida ou em exclusão nunca entra nessa rotina. A exclusão definitiva de contas usa outro caminho (seção 12).
- A varredura também corrige `conta.email_hmac` depois de uma troca de e-mail interrompida. Um conflito de HMAC para a correção e alerta o admin.

**Conferir em R3 (L0e):** o Auth pode contar todos os logins do BFF como vindos do mesmo IP. Testar 20 contas fictícias em sequência e procurar um recurso oficial para repassar o IP [A CONFIRMAR]. Nunca confiar em cabeçalho enviado pelo navegador. Conferir também convite repetido, modelos de e-mail, expiração dos links, `/logout` e o registro de e-mails em `auth.audit_log_entries`, que afeta A36. **Plano B do convite:** Auth Hook gratuito que exija pré-cadastro ou link administrativo + e-mail próprio, ambos a confirmar. Sem um fluxo aprovado, o cadastro fica fechado.

## 5. Autorização, schemas e papéis

Schemas: `balcao` (tabelas), `interno` (auxiliares) e `api` (RPC). **Só `api` fica exposto**, sem `public` nem GraphQL. O navegador não recebe a URL nem nenhuma chave do Supabase. A chave pública não é tratada como segredo.

| Papel do banco (sem login, salvo backup) | Acesso |
|---|---|
| `anon`, `authenticated` | Nenhum uso de schema, tabela, sequência ou função do projeto |
| `service_role` (BFF) | `USAGE` em `api` e `EXECUTE` só nas funções listadas; sem tabelas. Ele ignora RLS, por isso a barreira são as permissões |
| `balcao_leitura` | **Barreira de leitura pública.** Dono das funções públicas. SELECT só nas colunas públicas, e RLS usa `interno.anuncio_publico`: uma consulta mal escrita não mostra anúncio retirado nem dados internos |
| `balcao_app` | Dono das demais funções de usuário, moderação, sessão, estados, fila e exclusão. Sem acesso a `contato` nem escrita direta em `auditoria` |
| `balcao_contato` | **Isolamento do contato.** Única dona das funções que leem, gravam ou apagam dados cifrados de contato (no M3, também números e captações cifradas). `balcao_app` só executa as funções necessárias, com checagem própria |
| `balcao_auditor` | **Auditoria imutável.** Dono de `interno.auditar` e do expurgo sem parâmetros. INSERT/SELECT/DELETE, sem UPDATE/TRUNCATE. Um gatilho recusa DELETE antes de 12 meses do encerramento, usando o relógio real do banco, não o simulado. A aplicação não recebe DELETE e só executa as duas funções fixas |
| `balcao_backup` (login) | **Credencial externa só de leitura**, com as políticas RLS necessárias à cópia |

**Papéis fundidos:** `usuario`, `moderacao` e `sistema` viraram `balcao_app`. O mesmo código confiável escolhia a variável usada pela RLS, e a troca de papéis não limitava quem chama. A autorização fica em cada função, com teste de id alheio e papel em **todas** as rotas. `retencao` virou `balcao_auditor`, pois quem impede a exclusão antecipada é o gatilho. Permanecem as barreiras de leitura pública, contato, auditoria e backup. RLS não substitui a checagem de dono em `balcao_app`.

- Toda tabela usa `ENABLE` e `FORCE ROW LEVEL SECURITY`. Não há política para `anon` nem `authenticated`.
- Toda `SECURITY DEFINER` tem dono mínimo, `SET search_path=''`, nomes completos, entrada validada e nenhum SQL dinâmico. `EXECUTE` é revogado de PUBLIC, inclusive nas permissões padrão, e concedido por assinatura. Permissões temporárias da migração são removidas.
- O papel da pessoa vem sempre da tabela `papel`. JWT, metadado, cookie e corpo são ignorados. A sessão é resolvida dentro da mesma transação e gravada com `set_config(..., true)`.
- Formato único: `api.nome(p_sessao_hash text, p_ctx jsonb, p_dados jsonb) returns jsonb`, com `{status, corpo}`. `p_ctx` só traz `req_id` e `ip_hmac`, gerados pelo BFF. O SHA-256 da sessão é calculado no BFF.
- **Regra crítica:** uma negação que precisa de registro (A03, A06, A15) **retorna um envelope e não usa RAISE**, que desfaria o registro. A alteração fica num bloco interno e o evento, fora dele. Erro inesperado desfaz tudo.
- **Ordem das travas:** contas por UUID → anúncio → negociação/denúncia/decisão → foto → job. Operação repetível tenta de novo até 2 vezes em deadlock ou conflito de transação.
- O primeiro admin é criado por script no PC, com confirmação, só se ainda não houver admin. Conceder papéis trava o conjunto e não permite remover o último admin.
- **R2 num projeto Supabase vazio:** com o papel real de migração, criar os cinco papéis, dar a permissão temporária, usar `OWNER TO` nas funções, retirar a permissão e repetir a migração. Conferir dono, ACL, RLS e acesso com chave pública, JWT de usuário e chave secreta. Detalhes em L0e.
- **Se a chave secreta do Supabase vazar, ela alcança:** no **Auth**, listar e-mails, criar ou apagar usuários, trocar senhas, gerar links e entrar como qualquer pessoa, inclusive admin; no **Storage**, ler, trocar ou apagar todas as fotos, até as privadas; na **API**, chamar qualquer RPC liberada, falsificar `p_ctx`, abrir sessão para alguém, agir como admin e obter o telefone **cifrado**. Também pode gravar ações falsas na auditoria. Ela **não** deve conseguir acessar tabelas, decifrar telefones sem a chave do BFF, alterar a auditoria, apagá-la antes do prazo ou mudar a estrutura do banco. Se o BFF inteiro for invadido, a chave de contato também fica exposta. R2 comprova os bloqueios no banco, mas não elimina os acessos por Auth e Storage. Ela só existe no BFF, tem roteiro de troca e nunca vai para Pages de prévia, Worker agendador, Actions ou VM. A plataforma pode injetar chaves nas Edge Functions [A CONFIRMAR]: nosso código não as lê.

## 6. Dados por tabela

`id` = UUID `gen_random_uuid()`. Datas = `timestamptz` em UTC, exibidas em `America/Sao_Paulo`. Dinheiro em centavos (`bigint`). Enum = `text` + CHECK. Salvo indicação, campo obrigatório é `NOT NULL` e FK usa `RESTRICT`. Classes de acesso: **U** (própria conta), **M** (moderação) e **S** (sistema) usam `balcao_app`, com checagem na função; **P** usa `balcao_leitura`, com RLS por linha e acesso por coluna; **C** usa `balcao_contato`; **A** usa `balcao_auditor`. Backup lê o necessário por política própria. **Nenhuma classe libera acesso ao cliente.**

### 6.1 M1

| Tabela | Campos, restrições e índices | RLS/retenção |
|---|---|---|
| `conta` | id (= auth.users.id, sem FK), email_hmac/versão UNIQUE, nome 2–60, uf CHECK, cidade NULL, estado(ativa/suspensa/banida/carencia/excluindo/excluida), confianca(nova/confiavel), email_confirmado_em, versao, criada_em; CHECK: nome, uf e email_hmac só podem ser NULL em excluindo/excluida; índice(estado) | U/P(id, nome, uf, criada_em)/M/S; email_hmac só S. Na exclusão, restam id pseudônimo e estado até acabarem as referências |
| `cadastro_pendente` | id PK, email_hmac UNIQUE (NULL só em concluido/limpo), auth_user_id UNIQUE (NULL só em convidando/limpo), nome, uf e versões aceitas (NULL só em expirando/concluido/limpo), estado(convidando/pendente/concluindo/concluido/expirando/limpo), operacao_id NULL, trava_ate NULL, expira_em; índice(estado,expira_em) | S; 7 dias + limpeza. Concluído ou limpo apaga os dados pessoais, e a linha técnica sai em 24 h |
| `papel` | PK(conta_id, papel), papel CHECK(moderador/admin), concedido_por, criado_em | S/M |
| `sessao` | token_hash UNIQUE, conta_id NULL, auth_user_id, escopo(normal/cadastro/recuperacao), criada/usada/reautenticada/expira_em, revogada_em; índices(conta_id),(expira_em) | S; apagada 24 h após vencer |
| `contato` | conta_id PK, tipo='telefone', cifra, nonce UNIQUE, chave_versao, telefone_hmac, hmac_versao, habilitado_em NULL; índice(telefone_hmac) | **C**; nunca em visão, lista ou log |
| `consentimento` | id, conta_id, tipo, versao, acao(aceitou/revogou), criado_em; índice(conta_id,tipo,criado_em DESC); só acréscimo | U/S; eliminado ou pseudonimizado na exclusão conforme o jurídico |
| `texto_legal` | PK(tipo,versao), hash, vigente_em, validado_juridico; conteúdo fica no repositório | P |
| `anuncio` | id, numero UNIQUE (código `#NUM-n` calculado; sequência a partir de 1001, **acima de qualquer código legado**), dono_id, estado (7), tipo(moeda/cedula/selo/medalha/outro), categoria, titulo ≤120, descricao ≤5000, preco_centavos NULL ou ≥100, quantidade 1–10000, replica, procedencia NULL ≤500, declaracoes_em, origem, versao, removido_por_tipo NULL, enviado/aprovado/vendido/removido_em, confirmado_venda_em, conteudo_apagado_em NULL (título, descrição e demais dados só ficam NULL com esse campo preenchido **e** estado `removido`), busca tsvector mantida por gatilho; GIN(busca), feed(aprovado_em DESC,id) WHERE ativo, dono(dono_id,estado,id), fila(enviado_em,id) WHERE pendente | P só por `interno.anuncio_publico`; U; M; S. Removido: 90 dias, salvo caso aberto. Exceções: descarte e exclusão da conta (abaixo) |
| `item` | id, anuncio_id CASCADE, ordem, país, período, denominação, ano 1–2100 NULL, material, conservação(FDC/SOB/MBC/BC/R/NAO_INFORMADA), peso 7,2 e medidas 6,2 > 0, `dados` jsonb validado por tipo (R1), catálogos, certificadora, certificado, caixa NULL; UNIQUE(anuncio_id,ordem); índices de filtro(país,período,material,conservação) | Segue o anúncio; "informado pelo vendedor" |
| `foto` | id aleatório, dono_id, anuncio_id NULL (FK `NO ACTION`; a limpeza solta o vínculo antes), papel, ordem, alt ≤180, estado(reservada/privada/vinculada/substituida/apagar), bytes, largura, altura, sha256, phash bit(256), reservado_ate; UNIQUE(anuncio_id,ordem) WHERE vinculada; índices(dono,estado),(sha256),(estado,reservado_ate) | U/M/S; P só pela consulta do anúncio. Órfã: 24 h. Substituída: 7 dias após a decisão. A linha só sai depois que o Storage confirma a exclusão do arquivo |
| `anuncio_versao` | PK(anuncio_id,versao), instantâneo sem contato, criado_em, autor_tipo; CASCADE | U/M; some com o anúncio |
| `preco_historico` | id, anuncio_id CASCADE, anterior NULL, novo NULL, em; índice(anuncio_id,em) | U/M; some com o anúncio |
| `pausa` | id, anuncio_id CASCADE, origem(dono/denuncia/moderador/suspensao/exclusao/inatividade), motivo, caso_id NULL (sem FK), em, encerrada_em NULL; UNIQUE(anuncio_id,origem) WHERE ainda aberta | U(origem e motivo)/M/S |
| `favorito`, `interesse` | PK(conta_id,anuncio_id), em; índice(anuncio_id,em); FK anuncio CASCADE | Favorito U. Interesse U; o dono vê só nome, respeitando bloqueio |
| `bloqueio` | PK(bloqueador_id,bloqueado_id), em; CHECK diferentes; índice(bloqueado_id) | U/S |
| `negociacao` | id, anuncio_id NULL (`SET NULL`), vendedor_id/comprador_id (NULL só se anonimizados), valor_declarado NULL, dados_comparacao NULL, estado(aguardando/confirmada/cancelada), em, confirmada_em; CHECK partes diferentes; UNIQUE(anuncio_id) WHERE estado≠cancelada; índices por parte | Partes/S/M; referências anonimizadas na exclusão |
| `avaliacao` | id, negociacao_id UNIQUE (`RESTRICT`), avaliador_id/avaliado_id (NULL só se anonimizados), nota 1–5, comentario ≤300, estado(visivel/removida), em; só o comprador avalia; índice(avaliado_id,estado) | P/U/M; anonimizada na exclusão |
| `revelacao_contato` | id, conta_id, anuncio_id (UUID sem FK), em, resultado; índice(conta_id,em) | S, via função C; 6 meses |
| `denuncia` | id, denunciante_id, alvo_tipo, alvo_id (sem FK), motivo, texto NULL ≤1000, estado, ciclo, em, encerrada_em NULL; UNIQUE(denunciante_id,alvo_tipo,alvo_id); índices de fila e de alvo | M/S; o denunciado nunca vê o autor; 12 meses após encerrar |
| `decisao` | id, alvo_tipo, alvo_id (sem FK), afetado_id, moderador_id, acao, motivo, nota NULL ≤500, alvo_versao, em; índices(alvo),(moderador) | M/S; o afetado vê motivo e nota, sem o nome do moderador; 12 meses após encerrar |
| `contestacao` | id, decisao_id UNIQUE (`RESTRICT`), autor_id, texto NULL ≤1000, estado(aberta/procedente/improcedente/prejudicada), prazo_ate, revisor_id NULL, justificativa NULL, revisao_unica, decidida_em; índice(estado,id) | Autor vê a própria; M/S; 12 meses após encerrar |
| `sancao` | id, conta_id, tipo(suspensao/ban), motivo, inicio, fim NULL, decisao_id, encerrada_em; índice(conta_id,encerrada_em) | U/M/S; 12 meses após encerrar |
| `notificacao` | id, conta_id, tipo, alvo_id, dados mínimos, criada/lida_em; chave_dedupe UNIQUE; índice(conta_id,lida_em,criada_em) | U/S; 90 dias (hipótese) |
| `auditoria` | id, ator_id NULL, ator_tipo, acao, alvo_tipo, alvo_id, antes/depois **com campos permitidos**, req_id, em; sem e-mail, telefone, IP ou texto livre; índices(em),(alvo) | **A**: só acréscimo; gatilhos barram UPDATE/DELETE/TRUNCATE para papéis da aplicação. Após 12 meses do caso encerrado, só o expurgo fixo de `balcao_auditor` apaga |
| `evento_seguranca` | id, ator_id NULL, ip_hmac NULL, acao, alvo_id NULL, resultado, req_id, em; índices(em),(ator_id,em) | S/M; 30 dias. Registra A15 |
| `limite_evento`, `limite_janela` | eventos: chave_hmac, acao, em, estado, índice(chave_hmac,acao,em); janelas: PK(chave_hmac,acao,inicio), contagem | S; 48 h. Regras na seção 9 |
| `nonce_interno` | PK(servico,nonce_hash), expira_em; índice(expira_em); a inserção precisa vencer antes de qualquer efeito | S; 10 min |
| `idempotencia` | PK(conta_id,rota,chave), corpo_hash, resposta, expira_em; índice(expira_em) | S; 24 h |
| `outbox` | id, canal, tipo, chave_dedupe UNIQUE, alvo_id, estado(pendente/processando/concluida/falhou/incerta/cancelada), tentativas, disponivel_em, trava_ate, executor, erro_codigo, criada_em; índice(canal,disponivel_em,id) WHERE pendente e (estado,trava_ate) | S; concluída 7 dias; falha 30 dias; exclusão só sai após sucesso |
| `canal` | nome PK, ligado=false, estado, falhas, aberto_ate, ultima_checagem, erro_codigo, chip_confirmado_em NULL | S/admin; inicial: desligado/aguardando credencial |
| `config` | chave PK da lista permitida, valor jsonb validado, versao, alterada_por | S/admin, auditada |
| `cota` | recurso PK, usado, reservado, teto, medido_em, fonte; CHECK valores ≥0 | S/admin |
| `exportacao` | id, conta_id, token_hash UNIQUE, dados jsonb sem e-mail/telefone, dia, expira_em; UNIQUE(conta_id,dia) | U/S; 24 h |
| `pedido_exclusao` | conta_id PK, pedido_em, executar_em, cancelado_em, iniciado_em, concluido_em, estado(pedido/cancelado/bloqueado/apagando/atrasado/concluido), etapa, proxima_tentativa_em, erro_codigo; índice(estado,executar_em) | U/S |
| `supressao` | id UUID, tipo(exclusao/foto/anuncio/consentimento/sair), referencia UUID ou HMAC, efeito, em, exportado_em NULL; índice(exportado_em,em); id repetido na restauração é ignorado | S; diário de exclusões para restauração: 37 dias. Opt-out em hash: enquanto necessário |
| `backup_execucao` | dia + modo UNIQUE, estado, início/fim, tamanho, manifesto_hash, erro_codigo. Só informa o painel: **não** controla a limpeza do Drive (seção 12) | S; 60 dias; sem dado pessoal |
| `tipo_peca_referencia` | id, tipo, campos sugeridos próprios, sem conteúdo de catálogo de terceiros | P |
| `historico_migracao` (em `interno`) | versao PK, checksum, aplicada_em, commit | Só papel de migração |

**FKs, histórico e limpeza:**
- Contas usam `RESTRICT`: a linha pseudônima fica até acabarem as referências. Denúncia, decisão, pausa (`caso_id`), revelação, notificação, outbox e auditoria guardam o UUID do alvo **sem FK**. Assim, apagar o anúncio não trava nem apaga o histórico. Toda gravação desses registros passa por uma função que trava o alvo e confirma que ele existe.
- `contestacao→decisao`, `sancao→decisao` e `avaliacao→negociacao` usam `RESTRICT`. O expurgo apaga os filhos vencidos antes dos pais. Denúncias não dependem de decisões. Anúncio apagado deixa `negociacao.anuncio_id` NULL; negociação, avaliação e amostra (M4) permanecem.
- Só dados que pertencem ao anúncio usam `CASCADE`: item, versão, preço, pausa, favorito, interesse e, no M2/M3, sugestão de IA e entrega de alerta. **Foto nunca usa CASCADE**, para não perder o caminho do arquivo. `post_facebook` e `catalogo_item` (M4) não têm FK, para que a retirada externa termine depois da exclusão.
- `interno.limpar_anuncio` é a **única** rotina de limpeza e segue esta ordem: travar contas e anúncio → cancelar jobs de publicação e alerta → gravar `supressao` → criar jobs para retirar posts e catálogo (M4) → soltar as fotos, marcar `apagar` e criar os jobs do Storage → apagar os dados vinculados → apagar o anúncio ou deixar só id, número, dono, estado e datas. Repetir não muda o resultado.
- **Descarte de rascunho:** sem decisão, denúncia **nem** contestação, mesmo já encerradas, apaga a linha. Com qualquer uma delas, vira `removido`. Sem caso aberto, o conteúdo sai na hora. Com caso aberto, só moderadores veem o necessário, que sai ao encerrar. A linha mínima sai quando o histórico vencer, depois de 12 meses.
- **Demais remoções:** o conteúdo sai em 90 dias ou ao fim do caso aberto, o que vier depois. Sem histórico, a linha também sai. A remoção por moderador preserva o conteúdo durante o prazo e o exame da contestação.
- **Exclusão da conta (seção 12):** textos, versões, itens e fotos saem **na execução, mesmo com caso aberto**. No histórico ficam só UUID pseudônimo, tipo, código do motivo, versão, estado e datas. As contestações da pessoa viram `prejudicada`, sem texto. Textos livres escritos por ela ou sobre ela (denúncia, nota, justificativa) saem na execução. Se forem indispensáveis a um caso aberto, só a equipe de moderação acessa a menor parte necessária, sem identificar a pessoa, até o caso encerrar. Se isso não for possível, o texto sai.

**Busca (A07):** `interno.sem_acento()` aplica NFC, minúsculas e `translate` fixo: não depende de `unaccent`. O tsvector usa `pg_catalog.portuguese` e inclui os itens, atualizado por gatilho na mesma transação (por isso `busca` **não** é coluna gerada). `#NUM-123` é buscado pelo número exato, porque o analisador pode ler `-123` como número negativo. A paginação usa cursor `(aprovado_em,id)` e não `OFFSET`. Medir com `EXPLAIN (ANALYZE, BUFFERS)`.

### 6.2 M2 a M4 (tabelas e colunas novas)

| Marco | Tabela: conteúdo e restrições | RLS/retenção |
|---|---|---|
| M2 | `uso_ia`: conta_id, dia, reserva_id UNIQUE, estado, criado_em; índice(dia,conta_id) | U/S; 30 dias; nunca guarda a foto enviada |
| M2 | `sugestao_ia`: anuncio_id, item_ordem, campo da lista permitida, valor_sugerido, alterado, conferido_em; PK(anuncio_id,item_ordem,campo); sem preço, raridade ou autenticidade | U/M; some com o anúncio |
| M3 | `vinculo_whatsapp`: conta_id PK, numero_cifra/nonce/chave_versao, numero_hmac UNIQUE, vinculado_em. `codigo_vinculo`: conta_id, codigo_hash UNIQUE, expira_em (10 min), usado_em | C/S; código 24 h; o uso é atômico |
| M3 | `contato_canal`: numero_hmac PK, numero_cifra/nonce/chave_versao, primeira_mensagem_em, conta_id NULL, bloqueado_em. `opt_in`: numero_hmac, conta_id NULL, tipo, texto_versao, aceito_em, saida_em; UNIQUE parcial do ativo. `nao_contatar`: numero_hmac PK, desde | C/S; hash só enquanto necessário; a cifra some com o fim da finalidade |
| M3 | `webhook_recebido`: canal + mensagem_id PK, corpo_hash, recebido_em. `robo_sessao`: numero_hmac PK, estado, contexto mínimo, expira_em | S; id 7 dias, sessão 2 h |
| M3 | `alerta`: id, conta_id NULL, numero_hmac NULL, filtros validados, canais, ativo; exatamente um titular; até 20 por titular, com trava. `entrega_alerta`: UNIQUE(alerta_id,anuncio_id,canal), estado, em | U/S; removidos com a conta |
| M3 | `grupo_autorizado`: grupo_hmac UNIQUE, grupo_cifra/nonce, autorizado_por_hmac, texto_versao, em, revogado_em. `captacao`: id, grupo_id, autor_hmac, mensagem_id UNIQUE, conteúdo mínimo cifrado, estado, resposta_unica_em, expira_em | C/S; captação 7 dias; revogar apaga as pendentes |
| M3 | `robo_envio`: outbox_id UNIQUE, destinatario_hmac, lease_hash, reservado_em, enviar_em, enviado_em, estado; índices por janela. `qr_efemero`: linha única, cifra, expira_em ≤60 s | C/S; envio 30 dias; QR apagado ao conectar ou expirar |
| M4 | `post_facebook`: anuncio_id PK, post_id UNIQUE NULL, estado, versao, publicado/retirar_ate/retirado_em, ultimo_erro | S/admin; anuncio_id sem FK; a linha fica até a retirada. Descartá-la ou não depende de C4 |
| M4 | `catalogo_dia`: dia PK, arquivo_id, estado, bytes, gerado_em. `catalogo_item`: PK(dia,anuncio_id), anuncio_id sem FK | P só se publicado; retirada de um item invalida o arquivo |
| M4 | `amostra_preco`: negociacao_id PK, tipo, denominacao, ano, conservacao, centavos, confirmada_em, estado(valida/contestada/excluida); índice(tipo,denominacao,ano,conservacao,confirmada_em) WHERE valida | S; o público só vê o agregado com 5 ou mais; a exclusão da conta tira o vínculo e refaz o agregado |

`contato.tipo` só aceita telefone. Outro tipo de contato depende da decisão C1 (seção 17).

## 7. Máquina de estados e transações

`interno.transicionar(...)` é o **único** lugar que altera `anuncio.estado`. Ela trava conta e anúncio, confere papel, versão, dono, estado da conta, pausas e prazo; depois muda o estado, sobe a versão, audita e grava o outbox na mesma transação. Versão antiga: 409 `VERSAO_ALTERADA` ou `JA_DECIDIDO`.
Dos 49 pares possíveis (7×7), **21 são permitidos** se as condições da spec forem cumpridas: rascunho→pendente/removido; pendente→ativo/recusado/rascunho/removido; ativo→pausado/pendente/vendido/removido; recusado→rascunho/ativo/removido; pausado→ativo/pendente/vendido/removido; vendido→ativo/pausado/removido; removido→ativo. Os outros 28, inclusive ir para o mesmo estado, devolvem 409 sem efeito. **A contagem não mudou:** pausado→vendido continua entre os 21 pares, mas agora depende das pausas abertas. O teste percorre os 49 pares **e também** cada ator, origem, prazo e condição. Descartar rascunho segue a seção 6: apaga a linha se não houver histórico; se houver, muda para `removido`.

**Visibilidade única:** `interno.anuncio_publico(id)` exige que a conta possa aparecer e que o anúncio esteja `ativo` sem pausa aberta, **ou** `vendido` sem pausa de **denúncia, moderador, suspensão ou exclusão**. RLS de `balcao_leitura`, lista, detalhe, HTML, metadados, mídia e perfil usam essa função. Um futuro sitemap também terá de usá-la. Dono e moderador usam suas próprias rotas.

- **Pausas acumulam.** Cada origem fica em `pausa`. O dono encerra a própria pausa, e também a de inatividade quando confirma que a peça segue à venda. Só o moderador encerra pausa por denúncia, moderação ou suspensão, e suspensão exige conta reativada. O cancelamento da exclusão encerra só a origem `exclusao`. O anúncio volta a `ativo` apenas quando nenhuma pausa continua aberta.
- **Venda:** `pausado→vendido` só é aceito se **todas** as pausas abertas forem do dono ou por inatividade. Com denúncia, moderador, suspensão ou exclusão, 409 `PAUSA_BLOQUEIA_VENDA`, sem efeito. As travas de conta e anúncio decidem as corridas. Se a 3ª denúncia ou a suspensão vier primeiro, a venda recebe 409. Se a venda vier primeiro, o anúncio continua `vendido`, ganha a pausa e passa a dar 404. Nos dois casos, ele não fica público.
- **Vendido:** pausas posteriores de denúncia (3 contas), moderador, suspensão ou exclusão são gravadas **sem mudar o estado**. O moderador pode encerrar as que lhe cabem, também sem mudar o estado; a de exclusão só sai se o pedido for cancelado. O link volta quando nenhuma dessas pausas restar. As pausas são preservadas ao desfazer. Desfazer leva a `pausado` se restar pausa, senão a `ativo`. Exige até 7 dias, conta ativa e comprador sem confirmar. Confirmar e desfazer disputam a mesma trava: só um vence.
- **Edição sensível:** um único PUT troca campos e fotos e manda para `pendente` na mesma transação. As fotos novas são enviadas antes, sem vínculo, então a edição incompleta nunca sai. Mudar só o preço mantém o estado e grava histórico. 
- **Limite de 30 ativos+pendentes:** vale sempre que a contagem for **aumentar** (enviar, reativar, editar a partir de pausado ou desfazer venda para ativo); sem vaga, 409 `LIMITE_ANUNCIOS`. **Só a contestação procedente** pode passar de 30. Depois dela, novos envios e reativações continuam bloqueados até haver vaga. Editar um anúncio já ativo não aumenta a contagem.
- **Aprovação:** exige a versão que o moderador viu, conta ativa e moderador diferente do dono. Pausas de denúncia ou moderação só são encerradas com confirmação explícita. Suspensão e exclusão sempre bloqueiam. Essas regras também valem para contestação procedente e conta confiável.
- **Denúncia:** a unicidade vale para sempre, mas a contagem usa o ciclo aberto desde a última decisão. Assim, reativar não pausa de novo por denúncias antigas. A terceira conta distinta pausa e notifica na mesma transação.
- **Moderador único:** com a trava de papéis e decisão, procura outro moderador ou admin ativo que não seja dono, denunciante, afetado nem autor da decisão. Se houver, o autor da decisão recebe 409. Se não houver, exige 24 h e nova justificativa, marca `revisao_unica`, audita e avisa o dono. **Caso próprio é sempre negado.**
- **Conta confiável:** `confianca_ligada=false`. O código avalia a regra, mas não publica direto enquanto C5 não for aprovada.
- **Exclusão:** o pedido pausa anúncios, inclui a pausa de exclusão nos vendidos e bloqueia contato e publicação. No vencimento, **mesmo com backup parado**, uma transação muda a conta para `excluindo` e os anúncios para `removido`, revoga sessões e cancela canais. Cancelamento e vencimento travam a mesma linha; a partir do vencimento, cancelar dá 409, mesmo se o job atrasar. A exclusão definitiva segue a seção 12 e retoma sem repetir nem pular etapa.

## 8. Fotos

1. O navegador reduz a foto para economizar dados e CPU, mas o servidor **não confia** nisso. `POST /api/fotos` recebe bytes JPEG, PNG ou WebP. Content-Length é obrigatório (sem ele: 411) e o limite é 8 MiB. Um `FixedLengthStream`, ou equivalente comprovado, interrompe se o tamanho real for diferente.
2. `reservar_foto` confere sessão, conta e 60 fotos/dia (hipótese). Reserva 700 KB antes do envio, com 1 processamento por conta e 3 no total, por 60 s. Se usado + reservado passar de 95%, responde 507 com mensagem; leitura continua.
3. O BFF transmite o original para `processar-foto`, sem base64. HMAC cobre versão, `foto_id`, tamanho, tipo, horário (±60 s) e valor único. A função é sem estado: não acessa rede, banco ou Storage. `verify_jwt=false` só vale com essa verificação.
4. A função confere a assinatura dos bytes, lê as dimensões **antes** de decodificar e limita a 40.000.000 px. Recusa SVG, HTML, EXE, arquivo truncado, animação, múltiplos quadros e dimensões inválidas. Depois orienta, converte para sRGB, remove metadados e gera WebP de até 1600 px (meta 200 KB, máximo 600 KB) e 480 px (meta 35 KB, máximo 80 KB). Nunca amplia.
5. A saída é lida de novo: precisa ser WebP, ter as dimensões esperadas e nenhum EXIF, XMP ou GPS. A resposta traz tamanhos, dHash de 256 bits, SHA-256 dos pixels normalizados e os dois arquivos em sequência.
6. O BFF confere os tamanhos e grava `{foto_id}/{1600|480}.webp` no bucket **sempre privado** `fotos`, sem sobrescrever. `concluir_foto` troca a reserva pelos bytes reais. Se algo falhar, o BFF tenta apagar; uma rotina também remove reservas, objetos órfãos e linhas sem arquivo.

**Quarentena:** o original fica só em memória. O recodificado fica privado, e aprovar não o move. A aprovação só permite gerar links públicos **temporários**. HEIC é recusado, com orientação para usar JPEG ou PNG.
**pHash (A20):** com a conta travada, a verificação ocorre ao vincular, enviar e restaurar, contra anúncios da mesma conta em rascunho, pendente, ativo, recusado ou pausado. Bloqueia SHA igual ou distância dHash até um limite a calibrar, porque **moedas redondas em fundo liso podem parecer iguais**. Calibrar com 30 pares da mesma foto recodificada ou recortada e 100 pares de peças diferentes: zero bloqueio falso e todas as mesmas fotos detectadas. Se não separar, trocar o algoritmo antes de aceitar A20. Foto igual em contas diferentes só avisa o moderador.

**Links:** `/midia/:id/:tam?e=&a=` usa HMAC. A foto pública expira entre 5 e 10 min, com horário arredondado para aproveitar cache, e `max-age` nunca passa do tempo restante. Rascunho e moderação duram no máximo 2 min, exigem a mesma sessão e usam `private, no-store`. O cache interno da foto pública dura até 1 h. **Antes dele**, a Function confere a assinatura e consulta no banco, com uma RPC pequena, se a foto ainda pode ser vista. Isso não soma requisição à Function. Sem resposta do banco, devolve 503. Anúncio retirado, ou vendido com uma das pausas que o ocultam, dá **404 já na próxima requisição**, mesmo que o link ainda esteja válido. Só a cópia já guardada pelo navegador pode aparecer, por no máximo **10 min**. Os links vêm na resposta da lista e do detalhe; `GET /midia/urls` só renova links vencidos. Cópias de terceiros (prévia do WhatsApp, captura de tela) fogem ao nosso controle, e a Política precisa dizer isso. Se a Cache API não funcionar em `pages.dev`, o bucket continua privado. O painel avisa sobre tráfego só com medição confiável; caso contrário, mostra "sem dado" e nunca "ok". Busca, detalhe e API usam `no-store`.

**Prova técnica (PT-FOTO), em três etapas:** **(1) L0d**, viabilidade local descartável; **(2) R1**, 40 MP na Edge Function, também descartável e **antes** de construir `packages/foto`; **(3) L3B2**, aceite do pacote definitivo, repetido no ambiente gratuito. Comparar `magick-wasm` com opções que reduzam durante a leitura; versão, licença e tamanho a fixar. As etapas 1 e 2 têm critérios próprios (seção 18) e não substituem o corpus completo abaixo, exigido na etapa 3.
- Arquivos sintéticos: JPEG 12 e 40 MP, PNG e WebP de 40 MP (todos ≤8 MiB), 40 MP + 1 linha, 8 MiB + 1 byte, EXIF/GPS, rotação, CMYK, transparência, animação, truncado, HTML/SVG/EXE com nome `.jpg`, arquivo com conteúdo extra e imagem-bomba.
- **Aprovação da etapa 3:** 100% dos resultados corretos; nenhuma saída com metadados; 50 envios em sequência e 5 simultâneos sem 5xx ou encerramento por CPU/memória; p95 até 8 s; folga de 20% nos limites **oficialmente confirmados** de CPU e memória; pacote aceito na publicação. Medir a CPU do BFF separadamente: p99 até 8 ms.
- O maior risco é o PNG de 40 MP, que pode ocupar cerca de 160 MB só em pixels RGBA. Teste local **não** comprova o limite hospedado.
- **Plano B:** usar o mesmo corpus no Cloudflare Images binding. Antes, confirmar cota, cobrança automática impossível, uso sem domínio, formatos, conversão de dHash e o que conta como transformação. Se falhar, **A13 e a publicação ficam bloqueados**. Reduzir o limite de 40 MP exige aprovação do CEO.

## 9. Contato, criptografia e limites

- **Cifra:** AES-256-GCM no BFF, nonce aleatório único de 96 bits e dados associados `conta_id|tipo|chave_versao`. A chave fica no segredo do BFF e numa cópia offline, nunca no banco. Na rotação, o BFF lê a versão anterior, grava a nova, recifra em lotes e só aposenta a antiga depois de conferir contagens e vencer os backups. Perder a chave exige pedir os telefones de novo.
- **HMAC-SHA256 com chave separada**, sobre telefone E.164 normalizado. A chave também tem cópia offline, porque `nao_contatar` depende dela. Se ela mudar, manter a versão anterior para consultar bloqueios. Hash simples é proibido, porque telefones podem ser testados um a um.
- **Ver contato:** `revelar_contato` trava a conta de quem pede e depois a do vendedor, na ordem dos UUIDs, e só então o anúncio. Confere anúncio ativo, contas ativas, consentimento, bloqueio nos dois sentidos e 20 revelações por dia de Brasília. A tentativa é registrada, e o texto cifrado só volta se for permitida. O BFF decifra e responde com `no-store`. Repetir conta de novo; a 21ª recebe 429. **O registro precede a resposta:** se a rede cair depois, a revelação continua contada.
- **Moderador:** ver e-mail ou telefone exige reautenticação, motivo, limite de 10/dia (hipótese) e auditoria. Caso próprio é negado.
- **Limites entre instâncias:** para cadastro, login e ações raras, trava por chave e contagem dos eventos da janela móvel. Com duas chaves (conta e IP), travar sempre na mesma ordem. Buscas usam janela por minuto no banco. `CF-Connecting-IP` só é aceito dentro da Cloudflare; IPv6 é agrupado em /64 e o IP vira HMAC com chave própria. **E-mails:** `reservar_email` trava, sempre nesta ordem, teto global do dia, IP e destinatário (HMAC). Confere tudo e reserva **tudo ou nada**, antes do Auth e sem consultar se a conta existe. Cadastro e recuperação dividem 3/dia por destinatário; a recuperação tem limite de 5/h/IP. O teto global (`email_teto_dia`) fica abaixo da cota de SMTP confirmada; até confirmá-la, o teto é 0 em produção. Cadastro usa até 70% e recuperação tem 30% reservados. Trocar e-mail pode enviar duas mensagens e reserva 2 vagas, dentro do teto global. Reserva não volta, mesmo se o resultado for incerto. Limite por IP ou destinatário dá 429; teto global ou canal degradado dá o mesmo 503 para qualquer e-mail, já antes da consulta. Valores iniciais: cadastro 5/h/IP; falha de login 10/15 min por conta **e** por IP; busca 60/min/IP; escrita 60/min/conta. As ações têm os limites da spec. Toda resposta 429 traz `Retry-After`. Um atacante pode bloquear o login de uma conta por 15 min: a recuperação continua disponível, com limite próprio.
- **Filtro de contato e link:** mesma função no site e no BFF, aplicada a todo texto público. Normaliza NFKC e remove caracteres invisíveis. Testes com Réis, anos em sequência, séries e certificados evitam falsos positivos. Série e certificado têm formato restrito, e a moderação é a barreira para números disfarçados.

## 10. Contrato da API

Base `/api`. `Cache-Control: no-store`, UTF-8, objetos Zod estritos. Papéis: **V** visitante, **U** usuário, **D** dono, **M** moderador ou admin, **A** admin, **I** serviço. Envelope de erro: `{erro:{codigo,mensagem,campos?,tentar_em?},requisicao_id}`. Comuns: 400 validação, 401 sem sessão, 403 papel/CSRF/reautenticação, 404, 409 conflito, 413 corpo acima de 1 MiB (salvo foto), 415, 429, 503. Os limites de tamanho valem para os bytes **lidos**, inclusive sem Content-Length. Listas usam `cursor` e `limite` (busca pública: padrão 12, máximo 24; demais: padrão 24, máximo 50). `POST` que cria algo aceita `Idempotency-Key` UUID; a mesma chave com outro corpo dá 409. Em `versao`, o cliente envia o valor que leu.

### 10.1 M1

| Rota | Papel | Entrada → saída | Regras, erros e limites |
|---|---|---|---|
| GET `/saude` | V | → `{estado,versao}` | Só o básico; 503 sem detalhes |
| GET `/sessao` | V | → conta resumida, papéis, escopo, csrf ou visitante | Nunca retorna token |
| POST `/auth/cadastro` | V | email, nome, uf, aceites{termos,privacidade}, maioridade, site(honeypot) → 202 | Versões vigentes; resposta neutra; 5/h/IP, 3/dia por destinatário e teto global; 503 e-mail |
| POST `/auth/confirmar` | V | token_hash, tipo → sessão restrita e dados para revisão | 400 link inválido; 10/15 min/IP |
| POST `/auth/concluir` | Escopo cadastro | nome, uf, senha 12–128, aceites, maioridade → 201 conta | Repetível; 400 sem aceite; 409 `CADASTRO_EXPIRADO` se a limpeza ganhou |
| POST `/auth/login` | V | email, senha → sessão | Mesmo erro para todos; 10 falhas/15 min por conta/IP |
| POST `/auth/logout`, `/auth/logout-todas` | U | → 204 | Revoga no banco |
| POST `/auth/recuperar`, `/auth/nova-senha` | V; escopo recuperação | email → 202; senha → 204 | Resposta neutra; 5/h/IP, 3/dia por destinatário e teto global; 503 só antes da consulta; pendente só conclui o cadastro; a troca revoga todas as sessões |
| POST `/auth/reautenticar`, `/conta/email` | U | senha → novo cookie; novo_email → 202 | 10 falhas/15 min; e-mail exige reautenticação |
| GET/PATCH `/conta` | U | nome, uf, cidade? → conta própria | Filtro de texto; e-mail só para a própria pessoa |
| PUT/DELETE `/conta/contato` | U | telefone E.164, consentimento_versao → mascarado; 204 | Reautenticação; remoção impede revelação |
| GET/POST `/conta/consentimentos` | U | tipo, versao, acao → histórico | Revogar termos não apaga a conta: leva às opções de exclusão |
| GET `/anuncios` | V/U | q≤100, tipo, pais, periodo, material, conservacao, uf, preco_min/max, cursor → cartões sem contato | 60/min/IP; respeita bloqueio; faixa inválida dá 400 |
| GET `/anuncios/:codigo`, `/perfis/:id` | V/U | → público; reputação com dados reais | 404 uniforme; dono e moderador usam suas rotas |
| GET `/midia/urls` | V/U | ids≤24 → links curtos | Só para renovar links vencidos; apenas fotos que a pessoa ainda pode ver |
| GET `/tipos-peca`, `/textos/:tipo` | V | → campos próprios; texto vigente | Sem conteúdo de terceiros |
| POST `/fotos` | U ativo | bytes → 201 `{id,largura,altura,url_privada}` | 411/413/415/422 imagem, 507 cota, 503 processador; 60/dia |
| DELETE `/fotos/:id` | D | → 204 | Só foto sem vínculo; a troca no anúncio usa PUT |
| GET/POST `/meus-anuncios` | U | cursor/estado; tipo, categoria e dados do rascunho → anúncio | 10 criações/24 h e 30 ativos+pendentes; conta ativa e e-mail confirmado |
| GET/PUT `/meus-anuncios/:id` | D | anúncio completo + fotos[{id,papel,ordem,alt}] + versao → anúncio | Alvo alheio: 404 + registro. Edição sensível: pendente |
| PATCH `/meus-anuncios/:id/preco` | D | centavos≥100 ou null, versao → anúncio | Grava histórico |
| POST `/meus-anuncios/:id/acoes` | D | acao(enviar/retirar/pausar/reativar/vender/desfazer/remover/descartar/confirmar_disponivel/corrigir), versao; vender: comprador_id?, valor? → estado | Checagens da seção 7; inválida, `PAUSA_BLOQUEIA_VENDA`, `LIMITE_ANUNCIOS` ou duplicata 409; validação 422 |
| GET/PUT/DELETE `/favoritos/:id?`, PUT/DELETE `/anuncios/:id/interesse` | U | → própria lista ou 204 | Sem contador; interesse único; bloqueio 403 |
| GET `/meus-anuncios/:id/interessados` | D | → id e nome | Sem e-mail ou telefone; bloqueados omitidos |
| POST `/anuncios/:id/contato` | U ativo | → telefone e link externo | 20/dia; 429 no 21º; 409 `SEM_CONTATO`; nunca aceita telefone |
| GET/PUT/DELETE `/bloqueios/:contaId?` | U | → própria lista ou 204 | Sem autobloqueio; reversível |
| GET `/negociacoes`, POST `/negociacoes/:id/confirmar`, POST `/negociacoes/:id/avaliacao` | Parte; comprador | confirmar; nota, comentario? → estado | Uma avaliação; antes da confirmação 403 |
| POST `/denuncias` | U | alvo_tipo, alvo_id, motivo, texto? → 202 | 10/dia; repetição 409; sem autor para o alvo |
| GET `/decisoes`, GET/POST `/contestacoes` | Afetado | decisao_id, texto≤1000 → contestação | Uma por decisão, até 30 dias; acesso também suspenso ou banido |
| GET/POST `/notificacoes`, `/notificacoes/lidas` | U | ids → próprias notificações | Máximo 50; sem dados de terceiros |
| POST `/conta/exportacoes`, GET `/conta/exportacoes/:token` | D | → link 24 h; arquivo JSON transmitido | 1/dia de Brasília; link exige também a sessão do dono |
| POST/DELETE `/conta/exclusao` | U | → prazo; 204 ao cancelar | Reautenticação; cancelar dá 409 a partir de `executar_em` |
| GET `/moderacao/{anuncios,denuncias,contestacoes}` e GET `/:tipo/:id` | M | cursor → fila antiga primeiro; item com histórico e fotos privadas | Sem e-mail ou telefone |
| POST `/moderacao/anuncios/:id/decisao` | M | acao(aprovar/recusar/pausar/reativar/encerrar_pausas/remover; em vendido, pausar e encerrar_pausas não mudam o estado), motivo, nota?, versao, checklist, encerrar_pausas? → decisão | Caso próprio 403; segundo 409 |
| POST `/moderacao/denuncias/:id/decisao`, `/moderacao/contestacoes/:id/decisao` | M | resultado, acao?, motivo, justificativa, versao → decisão | Conflitos de interesse; moderador único; 24 h → 409 |
| POST `/moderacao/contas/:id/sancoes`, `/moderacao/sancoes/:id/encerrar` | M (ban: A) | tipo, motivo, fim/versao → sanção | Nunca a si; moderador não pune admin |
| POST `/moderacao/contas/:id/dados-contato` | M | caso_id, motivo → dado pedido | Reautenticação, auditoria, 10/dia, caso próprio 403 |
| GET `/admin/auditoria`, `/admin/saude`; GET/PUT/DELETE `/admin/papeis/:contaId/:papel`; PATCH `/admin/{canais,config}/:nome` | A | filtros permitidos/valor/versao → resultado | Escrita exige reautenticação e auditoria; último admin protegido |
| POST `/interno/tick` | I agendador | lote≤5 → contagens | HMAC + janela de 5 min + valor único; sem CORS |
| POST `/interno/backup/iniciar`, `/interno/backup/diario`, `/interno/backup/objetos`, `/interno/backup/concluir` | I backup | modo(completo/diario/limpeza); ids; hash remoto → plano, linhas do diário com cursor, lista de fotos + links de 60 s, ou confirmação | HMAC próprio; só UUID, HMAC e metadados; o diário só conta como exportado depois de conferir o hash remoto |

Fora de `/api`: `/midia/:id/:tam` e `/anuncio/:codigo` (HTML da SPA com metadados escapados, sem contato e com **404 real** para anúncio não público). Não há sitemap no M1 (seção 2). Páginas de conta e moderação usam `noindex`.

### 10.2 M2 a M4

| Marco | Rota | Papel | Entrada/saída e limites |
|---|---|---|---|
| M2 | POST `/ia/anuncio`, `/ia/busca` | U | foto_id, consentimento_versao → sugestões ou termos, rótulo e limites; 10/dia/conta e teto global; 10 s **no total**; qualquer falha de IA devolve 200 `{disponivel:false,motivo}` |
| M2 | PUT `/meus-anuncios/:id/conferencia-ia` | D | campos, conferido=true, versao → registro; enviar sem conferir: 422 |
| M3 | GET/POST/DELETE `/alertas/:id?` | U | filtros e canais → próprios alertas; máximo 20; WhatsApp exige opt-in |
| M3 | POST `/conta/whatsapp/codigo`, DELETE `/conta/whatsapp` | U | → código de 10 min; 204; 5/h |
| M3 | GET/POST/DELETE `/admin/grupos/:id?` | A | texto_versao e prova da autorização → grupo; revogar apaga captações pendentes |
| M3 | POST `/admin/whatsapp/chip`, GET `/admin/whatsapp/qr` | A | confirmação; → QR ≤60 s; reautenticação e auditoria |
| M3 | POST `/interno/robo/eventos`, `/interno/robo/midia` | I robô | Evento ≤64 KiB ou bytes da foto com metadados assinados; duplicado 200, assinatura inválida 401, horário 422, >30/min 202 descartado; mídia usa a seção 8 |
| M3 | POST `/interno/robo/jobs/reservar`, `/:id/liberar-envio`, `/:id/resultado`; POST `/interno/robo/estado`, `/interno/robo/qr` | I robô | Reserva + lease → só o número do job; checa de novo antes do envio; resultado repetível; QR cifrado |
| M4 | GET `/referencias-preco` | V | tipo, denominacao, ano, conservacao → insuficiente com n ou faixa, período e n |
| M4 | GET `/catalogos/hoje` | V | → arquivo até 5 MB; 404 se não houver novidade ou se foi invalidado |
| M4 | PATCH `/admin/canais/facebook`; POST `/admin/facebook/verificar` | A | ligar; verificação da página/token → estado, sem mostrar o token |

Todas as chamadas internas assinam versão, método, caminho, horário, valor único e SHA-256 do corpo. Nas fotos, o SHA-256 é trocado por `foto_id`, tamanho e tipo, para não ler 8 MiB no Worker; o uso único impede reutilização. O BFF usa `crypto.subtle.verify`. Cada serviço tem chave própria e o valor único vale por 10 min, gravado de forma atômica (A64/A65).

## 11. Fila, prazos e canais

- **Reserva:** `FOR UPDATE SKIP LOCKED`, até 5 jobs, com 60 s de trava e identificação do executor. Concluir ou falhar exige essa identificação; trava vencida permite retomar. `chave_dedupe` evita duplicar o job, **mas não garante uma única ação externa**.
- **Tentativas de canal:** são 3 no total, com esperas de 1, 5 e 15 min (cabendo ao prazo) e variação aleatória. Após 5 falhas seguidas, o canal fica "degradado" e pausa; uma verificação a cada 15 min pode reabri-lo. Excluir fotos, contas e cadastros abandonados não é tarefa de canal: repete com espera até terminar e alerta o admin. Enquanto C4 estiver pendente, retiradas do Facebook seguem A91 e a seção 8 da spec. **O M4 não é ligado em produção sem essa decisão.** SAIR é processado ao chegar; o atrasado depende de C3.
- **Resultado incerto:** se a conexão cair depois de um envio, marcar `incerta`. Só repetir se o provedor confirmar que não executou ou oferecer idempotência. No WhatsApp, pode faltar uma mensagem, mas ela não se repete (A80). No Facebook, procurar antes pelo código do anúncio.
- **Antes do envio:** conferir de novo canal, opt-in, anúncio, conta, consentimento e bloqueio. Venda, pausa e SAIR cancelam jobs pendentes na mesma transação.

| Prazo | Como cumprir | Limite real |
|---|---|---|
| Alerta no site em 5 min | Aprovação grava o job; tick a cada minuto; até 100 alertas por lote, com continuação | Depende de Cloudflare e Supabase no ar; medir p99 e alertar aos 3 min |
| Alerta no WhatsApp em 5 min | Mesma fila | **Conflita com 60/h e 4 a 8 s entre envios (C2)** |
| SAIR em 1 min | O adaptador envia na hora; `sair` vem antes de qualquer estado e trava o mesmo titular que `liberar-envio` | Conta a partir do recebimento na VM. O envio liberado antes pode já estar em curso. Sem conexão, a VM para todos os envios. Sem a decisão C3, um SAIR com mais de 5 min é rejeitado (A65), e o M3 não é ligado em produção |
| Retirar post em 15 min | Job prioritário; tick de 1 min; novas tentativas aos 1, 4 e 9 min e alerta antes dos 15 | Se a Graph falhar, o prazo não pode ser garantido (C4) |
| Carência, 60 dias e retenções | Tick em lotes que podem ser retomados | Atraso visível no painel |

**Atividade diária:** o tick faz uma consulta real, para reduzir o risco de pausa do Supabase. Como a regra exata de atividade não foi comprovada, a garantia depende de observar mais de 7 dias (C8).

## 12. Backup, restauração e exclusões

**Rotina diária:** o Worker agendador dispara `backup.yml` no ramo `producao`. Nesse repositório público, o workflow só tem `workflow_dispatch`. O ambiente `backup` aceita apenas `producao`, com permissões mínimas e actions fixadas por SHA. Nada de `pull_request_target`, artefato, cache, `set -x` ou saída detalhada: o log mostra apenas etapa e sucesso. Na mesma execução ficam retenção, verificação de segredos/dependências e, no M4, o catálogo. A verificação roda num job separado, sem segredos. **Ordem e independência:** `diario` (cifra, envia e confere), `completo` (dump e fotos) e `limpeza`. Cada modo também pode rodar sozinho. Se o diário falhar, **nenhum** dump sobe; se só o dump falhar, o diário e a limpeza continuam. O manifesto de fotos é feito à parte e pode sair mesmo sem o dump.

1. `pg_dump` da mesma versão principal do servidor, ou mais nova, com `balcao_backup`, TLS verificado e `--enable-row-security`, em memória ou em pasta temporária. Copiar `balcao` e o necessário de Auth. Em L0e, conferir se o papel pode ler `auth.users` e `auth.identities`, com hashes de senha. Se não puder, o plano B é exportar pela API administrativa, sem hashes, e exigir troca de senha após restaurar. **Não usar a senha administrativa do banco no Actions para contornar isso.**
2. Restaurar o dump ainda em claro num Postgres vazio dentro do runner. Comparar contagens, FKs e hashes por tabela, sem mostrá-los no log. Isso cobre o dump, **não a decifração**.
3. Cifrar o dump e um manifesto completo com `age`, para uma chave pública. Usar também uma chave temporária, existente só naquela execução, para decifrar o arquivo final e comparar o SHA-256. As chaves privadas de longo prazo **nunca** entram no GitHub.
4. Fotos são imutáveis: baixar só as novas (cerca de 1 vez por foto no tráfego) e cifrar uma a uma. Nome no Drive = `HMAC(BACKUP_NOMES_HMAC, foto_id + tamanho)`, calculado pelo BFF. Como o nome **não depende de tabela**, restaurar um dump antigo não duplica fotos. Trocar essa chave gera uma nova cópia das ativas, e as antigas saem pela limpeza.
   - **Fonte da limpeza: manifestos de retenção no Drive, fora do banco.** Um por dia, imutável, com versão, data, nomes, hash e tamanho das fotos ativas, sem dado pessoal. O mapa `foto_id → nome`, usado para restaurar, vai num manifesto cifrado. O de hoje só vale se a lista do banco estiver completa e todas as cópias existirem no Drive, com hash e tamanho conferidos (os já conhecidos vêm do manifesto anterior). Um arquivo final, enviado por último, confirma o conjunto.
5. Enviar com `rclone` ao Drive da conta dedicada, acesso mínimo e aplicativo OAuth **próprio**: a credencial compartilhada do rclone será aposentada em 2026, segundo a memória do projeto. Verificar tamanho/hash remoto e só então marcar sucesso. O aviso aparece no painel após 26 h sem backup.
6. **Limpeza:** apagar dumps e manifestos com **29 dias** (folga de 1 dia para o limite de 30), mesmo se os novos dumps falharem, sem usar a lixeira, e conferir se sumiram. Sai a foto que não aparece em **nenhum** manifesto guardado e foi enviada há mais de 48 h (envios em andamento). Foto retirada some em até 30 dias, e a ativa permanece (C7). **Nunca entender lista vazia ou ausente como "nenhuma foto ativa":** para apagar **fotos**, exige um manifesto válido das últimas 48 h e todos os guardados legíveis. Se faltar algo, nenhuma foto é apagada e começa o escalonamento abaixo. Dumps e manifestos vencidos saem mesmo assim, guardando apenas o último manifesto de retenção válido, que não tem dados pessoais. A execução usa trava única.
   - **Teste restauração + limpeza, com relógio simulado:** guardar o dump do dia 1, enviar X e Y no dia 10, restaurar o dump do dia 1 no dia 20, reaplicar o diário e reenviar Y com o **mesmo** id. X não volta; some em até 30 dias após o último manifesto que a lista. Y e as demais ativas permanecem, sem duplicatas. Um envio interrompido some após 48 h. Com manifesto ausente, vazio ou corrompido, nenhuma foto ativa é apagada.
7. **OAuth e token de disparo:** em R5 (L0e), verificar se o app OAuth está em teste ou publicado, se isso limita a duração do acesso [A CONFIRMAR] e como renová-lo. Em L9, repetir a verificação e usar a **mesma** credencial por mais de 8 dias. `config` guarda só as datas `prazo_oauth_drive` e `prazo_token_disparo`. O painel avisa 30, 14, 7 e 1 dia antes. A partir de 14 dias, um job **separado** do backup falha de propósito, para o GitHub enviar e-mail a quem for confirmado em R5 [A CONFIRMAR]. Criar também lembretes no calendário do Rafael para 30 e 7 dias. Isso cobre o caso em que o token vence e nenhum job roda. Prazo desconhecido impede o lançamento. Renovar, testar o disparo, trocar a data e só então revogar a credencial antiga.

**Diário de supressões:** no backup, um arquivo cifrado separado registra exclusões pedidas/canceladas/executadas, fotos e anúncios removidos, revogações e SAIR, só com UUID ou HMAC. Guardar por 37 dias, enquanto houver backup que possa trazer o dado de volta. Cada arquivo traz **todo** o histórico ainda necessário, então basta o mais recente válido. Retirada do site, revogação e SAIR valem na hora.

**Exclusão final da conta, em duas fases:**
- **Fase 1, em `executar_em`, sem depender do backup:** é a transação da seção 7, sem volta. A conta já não entra nem aparece no site.
- **Fase 2, depois que o diário com esse pedido for conferido no Drive:** etapas que podem ser repetidas:
  1. Para cada anúncio, `limpar_anuncio` no modo exclusão. Saem **na execução, sem esperar 90 dias**, textos, versões, itens e fotos. Com caso aberto, vale o mínimo da seção 6.
  2. Apagar contato, `email_hmac`, consentimentos que não precisem ficar, favoritos, interesses, bloqueios, alertas, notificações, exportações, respostas em `idempotencia`, sessões e vínculos de canais. Anonimizar negociações, avaliações e amostras.
  3. Apagar os arquivos no Storage e conferir que sumiram.
  4. Apagar o usuário no Auth e possíveis registros com o e-mail.
  5. Procurar o e-mail, o telefone, os textos e os ids de foto de teste **no banco inteiro, inclusive `auth`**, e no Storage. Só então gravar `concluido`. Se os registros do Auth não puderem ser apagados, **A36 continua bloqueado (C11)**.

A cópia de backup ainda expira em até 30 dias. A Política precisa explicar isso.

**Se o diário falhar, a fase 2 espera, mas a fase 1 não.** Prazos contados a partir de `executar_em`:

| Atraso | Ação |
|---|---|
| A cada hora, até 6 vezes/dia | Disparar de novo **só** o modo `diario` |
| 24 h | Estado `bloqueado`, alerta crítico e CTO responsável por resolver |
| 72 h | Fechar novos cadastros. O CTO envia o diário pelo procedimento manual `diario:exportar`, com a mesma cifra e conferência remota. O PC serve só para essa emergência, e nada depende dele no dia a dia |
| 7 dias | **Prazo máximo:** estado `atrasado`, incidente registrado e CTO avisa o Rafael para decidir a solução e consultar o jurídico. A36 reprova. A conta segue oculta e as tentativas continuam |

Falhas na limpeza do Drive ou nas etapas 1 a 5 seguem a mesma tabela (a limpeza conta a partir do vencimento do arquivo), repetindo **apenas a etapa que falhou**. Na linha de 72 h, o CTO executa essa etapa pelo roteiro manual. **Nada passa a `concluido` por prazo, e nenhum atraso aumenta o limite de 30 dias.** Se ele for ultrapassado, é incidente e A36/A45 reprovam, mesmo que a limpeza termine depois. A pessoa não recebe aviso de exclusão concluída.

**Restauração, pelo CTO, com a chave offline:** (1) isolar o site e desligar todos os canais e jobs; (2) restaurar num **banco vazio**, nunca sobre produção; (3) aplicar o diário mais recente, **recriar suas linhas em `supressao`** (para os próximos diários não as perderem) e reapagar contas, conteúdo e fotos; (4) revogar todas as sessões, desativar links e desligar consentimentos de canais de qualquer intervalo sem diário; (5) comparar contagens, referências, fotos e amostras; (6) testar com `restaurado=true`, que bloqueia jobs; (7) trocar o destino só com aprovação. Testar uma vez antes do lançamento e todo mês. Não há garantia para mudanças feitas após o último diário, nem para revogações: a Política e o roteiro precisam informar essa perda possível de até cerca de 24 h (mais, se houver falhas).
**Chave `age`:** a chave privada fica no gerenciador de senhas do Rafael e numa segunda cópia física offline, fora do Drive, do GitHub, do Supabase e do projeto. As chaves de contato ficam nesses mesmos dois locais, em registros separados. **Não lançar antes de conferir as duas cópias com uma restauração.**

## 13. Robô isolado (M3)

VM Oracle com Compose: `evolution` (imagem oficial, versão e digest fixados na instalação), PostgreSQL e Redis **próprios**, e `adaptador` Node. Não copiar o repositório da Evolution. Antes de instalar, ler LICENSE e NOTICE, confirmar a versão estável e cumprir as condições de marca e aviso.

- **Rede:** nenhuma porta publicada nem rota pública. PostgreSQL e Redis ficam na rede interna. Evolution e adaptador só fazem saídas, limitadas ao necessário quando possível. Entrada na Oracle é negada por padrão. Manutenção usa Bastion ou sessão equivalente, com gratuidade a confirmar; senão, SSH só com chave e liberado temporariamente para um IP.
- **Webhook:** a Evolution chama só o adaptador, na rede interna, com segredo se a versão permitir (a confirmar). O adaptador **não confia** no formato: valida o evento, reduz ao mínimo e assina para o BFF. A VM não recebe chave do Supabase, do contato ou da mídia. Para cada envio, recebe um número após reserva e trava, e não o grava.
- **Grupos (A76):** o adaptador descarta **antes de sair da VM** o que não veio de grupo autorizado ou não tem gatilho. Conferir pelo nome correto, na versão escolhida, como desligar o armazenamento de mensagens, contatos, conversas, histórico e mídia na Evolution, no banco e no Redis, e como reduzir os logs. Um texto de teste único não pode aparecer em **nenhum** volume, banco, cache ou log. Se aparecer, grupos ficam desligados.
- **Horário e repetição:** a assinatura usa ±5 min e o id é único no banco. O horário original também segue a regra; SAIR atrasado depende de C3.
- **Envio:** o BFF aplica no banco 60/h, 250/dia, 5 alertas/dia/usuário e 4 a 8 s aleatórios, contando **todas** as mensagens. `liberar-envio` faz a última checagem. O resumo reúne os alertas que passam de 5/dia por usuário (A71). O atraso por falta de cota no canal e a confirmação de SAIR com o teto esgotado dependem de C2; o M3 não é ligado em produção antes dela.
- **Sessão:** usa volume exclusivo e não entra no Git, backup ou logs. Confirmar a cifra do disco (A83). A forma de cifra depende de C9; sem a decisão, o M3 não é ligado em produção. QR só vai cifrado ao BFF, após pedido do admin reautenticado. O adaptador verifica a cada 10 s e, durante até 3 min após o pedido, a cada 2 s.
- **Atualização:** pausar a fila, anotar o digest anterior, testar no simulador, atualizar e verificar. Se falhar, voltar ao digest anterior **só se o banco da Evolution for compatível**; caso contrário, recriar e parear de novo.
- **Perda da VM:** o site segue. Revogar as chaves, recriar a VM por roteiro, gerar novos segredos e parear pelo painel com o mesmo chip exclusivo. Fila, opt-ins e SAIR estão no Supabase. O adaptador confirma o estado antes de enviar, e casos incertos não são repetidos. **Nunca gerar carga falsa para evitar a retomada.** Sem vaga ou conta, o M3 fica "aguardando credencial".

## 14. Migração segura e publicação

**001/002:** não apagar, editar, renomear nem reaplicar. O novo executor lê só `infra/db/migrations` e usa `interno.historico_migracao`. Nunca usar `supabase db reset` ou `db push`. As novas tabelas ficam em `balcao`, sem tocar nas antigas e sem conflito de nomes.

1. **R0 (L0e), primeira consulta remota:** consulta `READ ONLY` no SQL Editor do Supabase, sem conectar o PC ao banco. Antes, conferir se o projeto é o certo. Mostra só versão do PostgreSQL, nomes de tabelas, tipos e funções, linhas por tabela, versões em `schema_migrations`, permissões, schemas expostos e RLS, **nunca dados**. O CTO guarda apenas o resumo. O comando definitivo `db:inventario` entra em L1 e repete a consulta em L9, sem mostrar a URL.
2. Estados possíveis: (a) vazio; (b) 001 e 002 registradas; (c) só 001; (d) tabelas sem registro ou diferenças. Em (d), **parar** e trazer o inventário ao arquiteto. Nos outros, não executar as antigas.
3. Fazer backup lógico cifrado **fora do repositório** (`D:\Backups\balcao`) e testar a restauração em banco local. `vector` pode faltar localmente. Se os objetos dependentes não puderem ser restaurados, exigir outro banco compatível, sem declarar sucesso com dados parciais. Isso acontece antes de **qualquer escrita remota**. Única contenção anterior possível: retirar `public` da Data API, depois de confirmar que nada depende dele.
4. A 0100 cria schemas/papéis e, **só se existirem**, retira das tabelas antigas o acesso de PUBLIC, `anon` e `authenticated` e ativa RLS. Ela não altera linhas. `service_role` não usa o legado. Guardar as permissões anteriores no plano de reversão, mas **nunca reabri-las ao público**.
5. Cada arquivo 0100+ usa trava exclusiva no banco, checksum, transação própria, limites de espera e conferência posterior. Em produção, exige `--confirmar <ref>`, host/ref iguais ao esperado, commit limpo e identificador do backup testado. Alteração em arquivo já aplicado é recusada. Operação que não cabe em transação exige roteiro próprio.
6. **Dados antigos:** vendedor não vira conta, porque o telefone não comprova identidade nem consentimento. Alertas e sessões não são migrados. Se houver linhas reais, manter bloqueadas, separar demonstração e levar um relatório só com contagens para decisão. Não apagar sem autorização específica.
7. **Mudança e volta:** primeiro adicionar, depois publicar código compatível, migrar e só muito depois retirar. Se falhar antes de receber dados novos, a transação se desfaz ou o código anterior volta. Depois disso, usar migração corretiva; **não executar script que apague dados**. Desastre: restaurar num banco novo (seção 12).

**Publicação:** criar o projeto Pages pelo painel, com **Direct Upload e sem Git**. **Nunca executar `wrangler pages project create` na pasta do projeto:** isso já publicou uma pasta inteira neste ambiente. Desligar prévias ou mantê-las sem segredos. Configurar `_routes.json` só com as rotas da seção 2 e falha fechada para elas [A CONFIRMAR].
`npm.cmd run publicar -- --commit <sha40> --ambiente producao`: cria cópia limpa do commit em `D:\Temp` fora do auto-sync, instala com `npm ci`, roda as verificações, mostra conta, projeto e arquivos, pede `PUBLICAR`, publica **só o diretório compilado** e testa o site. Uma revisão anterior permite voltar. Migração e Edge Function são ações separadas, antes do site. A função usa sua própria pasta compilada, e o `wrangler` só recebe a pasta gerada, nunca a raiz do projeto. Somente depois do teste, o CTO atualiza `producao` para esse commit com ação explícita (nunca checkout na pasta sincronizada). **Enviar esse ramo não publica nada:** ele só define o código do backup. Proteger `producao` contra envio forçado. Se a identidade Git do auto-sync puder alterá-lo, confirmar que ele só envia o ramo atual e nunca deixá-lo como ramo atual.
CI: só `verificar.yml` e `backup.yml`, com `workflow_dispatch`; nenhum `push`, `pull_request` ou `schedule`. `verificar` não recebe segredos. O disparo automático só fica ativo depois do primeiro backup/restauração validado.

## 15. Variáveis, segurança e telas

### 15.1 Nomes e locais dos segredos (sem valores)

| Local | Nomes |
|---|---|
| Pages (produção) | `AMBIENTE`, `SITE_ORIGIN`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `CONTATO_CHAVES`, `TELEFONE_HMAC_CHAVES`, `LIMITE_HMAC_CHAVE`, `EMAIL_HMAC_CHAVES` (refeito pela lista do Auth se a chave se perder), `MIDIA_HMAC_CHAVE`, `BACKUP_NOMES_HMAC`, `PROCESSADOR_URL`, `PROCESSADOR_HMAC`, `TICK_HMAC`, `BACKUP_HMAC`; M2 `IA_FOTO_URL`, `IA_FOTO_HMAC`; M3 `ROBO_HMAC`, `QR_CHAVE`; M4 `META_PAGE_ID`, `META_ACCESS_TOKEN`. `MODO_DEMO` **não pode** existir aqui |
| Worker agendador | `BFF_URL`, `TICK_HMAC`, `GITHUB_DISPATCH_TOKEN` (só Actions neste repositório; validade até 1 ano; avisos e renovação na seção 12) |
| Edge Functions | `PROCESSADOR_HMAC`; M2 `IA_FOTO_HMAC`, `GOOGLE_GEMINI_API_KEY`, `GEMINI_MODELOS` |
| Supabase Auth | Usuário e senha SMTP, apenas no painel |
| GitHub, ambiente `backup` | `BACKUP_DATABASE_URL`, `SUPABASE_CA_CERT`, `BACKUP_HMAC`, `BFF_URL`, `RCLONE_CONFIG`, `AGE_DESTINATARIO_PUBLICO` (não é segredo); para baixar fotos, links de até 60 s emitidos pelo BFF, sem chave do Supabase |
| VM do M3 | `BFF_URL`, `ROBO_HMAC`, `EVOLUTION_API_KEY`, `EVOLUTION_WEBHOOK_SEGREDO`, `EVOLUTION_DB_PASSWORD`, `REDIS_PASSWORD`; arquivo protegido fora do Git |
| Só no PC/offline | `MIGRACAO_DATABASE_URL`, `SUPABASE_PROJECT_REF`, `SUPABASE_CA_CERT_PATH`, `AGE_CHAVE_PRIVADA`, login do Supabase/Cloudflare; testes usam só `TEST_DATABASE_URL` |

`.env.example` só tem nomes vazios. Frontend não tem segredo. O BFF valida tudo na primeira requisição e responde 503 a **todas** as rotas se a configuração for inválida ou `MODO_DEMO` existir em produção (C6). Rotação: criar a nova, aceitar as duas só pelo tempo necessário, trocar quem a usa, testar e revogar a antiga.

### 15.2 Ameaças principais

| Ameaça | Barreira e prova |
|---|---|
| Acesso por id alheio, papel forjado ou acesso direto ao banco | Papel no banco, RLS, sem permissões diretas; matriz de testes por função/papel e chave pública real |
| XSS, CSRF ou cookie roubado | React sem HTML bruto, CSP, Origin + CSRF, cookie opaco e revogação; testes com sessão/Origin trocados |
| Imagem maliciosa, SVG, EXIF ou imagem-bomba | Seção 8; processamento isolado e limites em camadas |
| Robôs, senha vazada, muitos e-mails ou abuso da cota | Limites atômicos por conta/IP, teto global de e-mail, moderação e falha fechada. **Risco restante:** ataques distribuídos podem esgotar serviços grátis |
| Link antigo, cache ou cópia externa | Bucket privado, assinatura e consulta ao banco antes do cache. A cópia no navegador dura até 10 min; cópia externa não pode ser recolhida |
| Vazamento do banco, backup ou logs | Telefone cifrado fora do banco, `age`, campos permitidos no log e nenhum artefato. E-mail no Auth **não** tem essa cifra extra |
| Requisição interna repetida ou falsa | HMAC por serviço, horário, valor único no banco, limites de bytes e verificação segura |
| Injeção por dependência ou workflow | Lockfile, actions por SHA, nenhuma execução automática de PR com segredos e audit/secret scan |
| Moderador invadido ou agindo em causa própria | Reautenticação, limites, conflito de interesse e auditoria. **Recomendado antes do público:** MFA acessível para moderadores/admins, se gratuito e confirmado |
| Cota compartilhada, pausa ou mudança de plano | Painel, 80/95%, manutenção estática e conta **sem faturamento**. Uma cota desconhecida não libera o canal |

**Cabeçalhos:** CSP `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`; nosniff, `X-Frame-Options: DENY`, Referrer-Policy `no-referrer`, Permissions-Policy mínima e HSTS no host usado. `_headers` cobre arquivos estáticos e o BFF define os seus; testar ambos. Sem estilo embutido, salvo hash comprovado. Logs usam `req_id`, rota e código, e nunca corpo, URL com consulta, cookie, e-mail ou telefone; retenção de 30 dias deve ser conferida.

### 15.3 Telas e contrato com o frontend

| Tela | APIs e regras |
|---|---|
| `/`, `/anuncio/:codigo`, `/perfil/:id` | Busca, detalhe, perfil, mídia e interesse/contato. Filtros recolhidos **após** a grade; se a foto expirar, renovar **uma vez**; contato sai do DOM ao deixar a tela |
| `/entrar`, `/cadastro`, `/confirmar`, `/recuperar` | Auth. Confirmação só com botão, colar senha liberado e sem teste cognitivo |
| `/anunciar/:id?` | Etapas Fotos, Peça, Preço e Revisar; `fotos` e `meus-anuncios`. A falha de upload mantém campos na página; salvar rascunho depende da resposta da API |
| `/meus-anuncios`, `/favoritos`, `/negociacoes`, `/avisos` | Lista paginada, estado e motivo; "Corrigir", "Contestar", "Marcar como vendida" e "Desfazer" conforme a API |
| `/conta`, `/privacidade`, `/seguranca`, `/contestacoes`, `/bloqueios` | Contato, consentimentos, exportação, exclusão/cancelamento e sessões. Continuam acessíveis quando permitido a conta suspensa |
| `/moderacao` | Fila à esquerda e detalhes à direita em telas grandes; em telas menores, uma coluna. Mostra pausas abertas e envia a versão vista |
| `/admin` | Saúde, cotas, canais, papéis, configurações, auditoria e último backup. "Sem dado" nunca vira verde |
| `/termos`, `/regras`, `/como-funciona`, `/manutencao`, 404 | Conteúdo com versão e mensagens da branding |

O frontend importa **só contratos, formatos e filtro de texto seguros** de `@balcao/shared`, nunca módulos de servidor. Um único `apiClient` usa a mesma origem, `credentials:'same-origin'`, CSRF em memória, Zod e cancelamento. Em 401, atualiza a sessão uma vez, **sem repetir POST**. Em 409, busca a versão atual e preserva o que foi digitado. Não repetir POST sem a mesma `Idempotency-Key`. O texto do usuário é renderizado como texto. Sem dados pessoais em `localStorage`; nada de service worker no M1. Se o site for instalável, isso não pode criar cache da API ou de fotos. Todos os estados da branding têm fixture própria, e a SPA não mostra conteúdo falso em produção.

## 16. Testes e rastreabilidade

**PostgreSQL local:** preferir o pacote npm `embedded-postgres`, se versão, licença e binários Windows forem confirmados, na mesma versão principal do Supabase. Dados em `D:\Temp\balcao-pg`, cache em `D:\Cache\npm` e servidor só em 127.0.0.1. Não encontrei Docker Desktop nem Postgres nos caminhos que verifiquei; a busca foi parcial e não verificou WSL. Alternativas, nesta ordem: ZIP oficial portátil em `D:\Arquivos de Programas\PostgreSQL` → WSL/Supabase CLI já instalados e autorizados → container do Actions **sem segredos**, só se o PC bloquear. `psql.exe` existe no QGIS, mas não é servidor. PGlite não substitui este teste porque ele precisa de conexões simultâneas reais.

**Bloqueio contra produção (testes e criação/limpeza do banco local):** usam só `TEST_DATABASE_URL` e falham se existirem `DATABASE_URL`, `MIGRACAO_DATABASE_URL`, `BACKUP_DATABASE_URL`, `SUPABASE_SECRET_KEY` ou `PGHOST`, `PGHOSTADDR`, `PGSERVICE` e similares. Não carregam `.env`. Aceitam uma única URL, com host literal `127.0.0.1` ou `::1`, sem parâmetros que mudem o host (`host`, `hostaddr`, `service`), e banco `balcao_teste_<id>`. Depois de conectar, confirmam endereço, nome e marcador do banco criado pelo próprio script. **Nenhuma opção libera host remoto.** Testar também redirecionamento, vários hosts, caracteres codificados e URL do Supabase: todos recusados **sem conexão**.

**Simuladores:** Auth/e-mail (convite, links, limites), Storage (falha parcial), RPC com os papéis reais no Postgres local, processador, relógio, Gemini, Evolution e Graph. Adaptadores no mesmo formato dos reais e testes em comum. Como o simulador da RPC não prova PostgREST, o smoke remoto é obrigatório. E2E usa `channel: 'msedge'` e não precisa baixar navegador. Capturas com pessoas fictícias ficam em `D:\Temp\balcao-capturas`.

| Comando da raiz (`npm.cmd run ...` no PowerShell) | Uso |
|---|---|
| `lint`, `types`, `test:unit`, `build` | ESLint, TypeScript, Vitest e compilação de todos os pacotes |
| `pg:iniciar`, `pg:parar`, `test:db`, `test:integracao` | Banco local protegido; RLS, migrações, concorrência e BFF |
| `test:foto`, `test:carga` | Corpus WASM; busca com 5 mil anúncios: 200 consultas variadas, 10 simultâneas e aquecimento separado |
| `test:e2e`, `test:a11y` | Edge; fluxos em 390/1280, capturas em 360/390/768/1280 e axe nos dois temas |
| `verificar:pacote`, `verificar:segredos`, `verificar:textos`, `audit:deps` | Pacotes e banco sem demo, segredos, textos proibidos e dependências |
| `db:inventario`, `diario:exportar` | Criados em L1 e L7. Uso remoto só pelo CTO, com projeto e ação confirmados; **nunca** em `verificar` |
| `verificar` | Todos os comandos locais acima, sem internet ou credencial; `audit:deps` roda à parte, com internet |
| `smoke:m1` a `smoke:m4` | Credenciais reais, dados fictícios e autorização explícita; **nunca** em `verificar` |

**Dependências, uma por vez, com commit e testes separados:** (1) congelar a base: 8 testes, tipos e build; (2) Vitest 3→5, junto com a versão compatível de Vite se necessária, e os 8 testes; (3) Zod 3→4, com testes de erro, objetos estritos, datas e valores padrão; (4) adicionar Hono, Wrangler, Tailwind/Vite, roteador, ESLint, Playwright/axe e scanner de segredos, após conferir manutenção/licença/compatibilidade; (5) substituir Next por Vite e só então remover Next, Fastify/CORS e seeds; (6) se a compilação do Next ainda for necessária, migrar para Next 16 em vez de deixá-lo vulnerável. Após cada etapa: `npm ci`, testes, tipos, build e audit. **Não usar `npm audit fix --force`.** Exceção alta ou crítica exige motivo, alcance, prazo e aceite escrito do CTO.

**Os 8 testes atuais:** `#NUM` (1), custo por unidade (2) e parser da Evolution (8) migram como estão; telefone e nomes viram fictícios. O link `wa.me` (3) só funciona depois da revelação. O debounce (4) migra e o M3 adiciona persistência. O anti-loop (5) e o menu de 5 opções (6) viram testes da FSM sem store; o M3 atualiza o menu. O gatilho do Facebook (7), fora da spec, vira teste de que nenhum contato aparece no payload. Essa troca fica registrada em `tests/equivalencia-mvp.md`, escrito pelo backend em L1.

| Critérios | Prova principal | Lote |
|---|---|---|
| A01–A03 | Auth/e-mail simulados; aceite; respostas e tempos neutros para novo, pendente e concluído; queda em cada etapa; expiração x conclusão; limites por IP, destinatário e global; smoke | L0c, R3, L2, L9 |
| A04–A05, A07 | Matriz estado × tipo de pausa × conta em lista, HTML (404 real), metadados, API e mídia com link ainda válido; varredura de HTML/JSON/meta por telefones fictícios e confirmação de que `/sitemap.xml` não lista anúncios; FTS/filtros/cursor; 5 mil anúncios e p95 <1 s no banco local **e no smoke remoto autorizado** | L3, L8, L9 |
| A06, A29, A31–A33 | 25 revelações simultâneas = 20; bloqueio nos dois sentidos; interesse, venda/confirmação, avaliação e perfil | L5, L8 |
| A08, A42–A44, A50 | E2E, capturas olhadas em 360/390/768/1280, estados, axe nos dois temas, teclado, zoom, movimento reduzido, pt-BR e lupa | L2F–L6F, L8 |
| A09–A10, A40–A41 | Varredura do pacote/banco/textos/segredos; todas as rotas com `MODO_DEMO`, cabeçalhos, Origin/CSRF, 400/413 sem Content-Length e audit | L1, L8, L9 |
| A11–A12, A14–A15, A17–A20 | Privacidade, campos R1, XSS em lista, detalhe, moderação e **modelos de e-mail**; ids alheios em todas as rotas; moderação, edição, 30 envios simultâneos e pHash; contestação restaura o 31º anúncio e novos envios dão 409 até haver vaga | L2, L3, L4, L8 |
| A13 | Provas descartáveis com GPS e 40 MP; depois, corpus completo do pacote definitivo, local e hospedado; arquivos falsos e limites exatos | L0d, R1, L3B2, L9 |
| A16, A21 | 49 pares (21/28) + atores, origens e prazos; venda a partir de pausado com **cada conjunto** de pausas; pausa após a venda e 404; descarte com e sem histórico; duas decisões simultâneas; confirmar contra desfazer | L3, L4, L5 |
| A22–A28, A30 | Papel forjado, fila, caso próprio, auditoria imutável, 3 denúncias, contestação/moderador único antes e depois de 24 h, sanções e itens proibidos | L3, L4 |
| A34–A38 | Consentimentos, exportação/expiração, carência, exclusão sem caso e com caso aberto ou encerrado; sem espera de 90 dias; falha em cada etapa e do diário (24 h, 72 h, 7 dias), sem gravar `concluido`; busca do dado em banco/Auth/Storage; sem parâmetro telefone | L2, R3, L6, L7, L9 |
| A39 | Matriz SQL por papel e chamadas remotas com chave pública, **JWT de usuário de teste** e chave secreta, que só executa as RPC liberadas e não acessa tabelas | L0b, R2, L8, L9 |
| A45–A46 | Dump/fotos cifrados; restauração com contagens; restauração antiga + limpeza; manifesto ausente, vazio ou corrompido; 29/30/31 dias; modos independentes; prazos do OAuth e do token; 79/80/94/95%; observação de atividade | R5, L6, L7, L9 |
| A47–A48 | Saúde/canais auditados; fluxo completo em 390/1280 sem credenciais e com serviços externos fora do ar | L6, L8 |
| A49 | 8 testes ou equivalentes, tipos/build, PostgreSQL local e gravação real no Supabase | L0b, L1, L8, L9 |
| A51–A52, A54, A58–A59, A63 | M2: indisponibilidade, zero chamada sem consentimento, schema, tentativas, limites, revogação e smoke | M2-B/Q |
| A53, A55–A57, A60–A62 | M2: payload exato sem EXIF, sugestões/conferência, campos proibidos, avisos, busca, caixas e visão do moderador | M2-B/F/Q |
| A64–A68, A82–A85 | M3: assinatura, repetição, limites, chip/opt-in, canal/QR/logs, falhas, simulador fora do ar e smoke | M3-B1/B3/Q |
| A69–A71, A77–A81 | M3: SIM/SAIR em corrida, relógio, captação única/expiração, moderação, alertas e radar removido | M3-B1/B2/F/Q |
| A72–A76 | M3: menu numerado, vínculo, privacidade, comandos da conta e grupos, incluindo busca do texto de teste em volumes/logs | M3-B2/B3/Q |
| A86–A91, A95 | M4: canal desligado, consentimento, payload, retirada, página errada, degradação, post incerto e smoke | M4-B1/Q |
| A92–A94 | M4: arquivo até 5 MB sem contato, invalidação, opt-in/limites, 4 ou 5 amostras e retirada da amostra | M4-B2/F/Q |
| A96 | Repetição de A48 com WhatsApp e Facebook fora do ar | M4-Q |

**Corridas obrigatórias com conexões reais:** cadastro/login no limite, 25 revelações, 2 aprovações, 30 envios, upload em 95%, desfazer contra confirmar, **3ª denúncia contra venda, suspensão contra venda, descarte contra decisão e contra denúncia, expiração contra conclusão do cadastro, reservas de e-mail no último lugar de cada teto e contestação contra envio na última vaga**, cancelar contra vencimento da exclusão, SAIR contra liberar envio, reserva de jobs com trava vencida, último admin, contestação com mudança de papéis, idempotência e deadlock. Rodar cada corrida 20 vezes com barreiras, sem depender de `sleep`. Quando a ordem importa (denúncia ou suspensão x venda, expiração x conclusão), testar também cada lado ganhando.

**Combinações da limpeza e das FKs:** nenhum histórico; decisão; denúncia aberta ou encerrada; contestação aberta ou encerrada; cada uma com negociação ausente, cancelada ou confirmada com avaliação, revelação de contato e foto (no M4, também post e catálogo). Rodar cada caso com descarte, 90 dias, exclusão da conta e expurgo de 12 meses, inclusive duas vezes e com queda entre etapas. Nenhuma FK pode travar a limpeza, nenhum histórico pode sumir antes do prazo e nenhum arquivo pode ficar sem dono.

## 17. Critérios em conflito ou condicionados

**Situação em 01/12/2026:** **C6 e C7 aceitas pelo CTO**. **C8 e C11 bloqueadas até haver provas**. **C1 a C5, C9 e C10 pendentes, sem aprovação.** Nas pendentes, **prevalece o texto da spec**: a opção abaixo não pode ser implementada nem usada para aprovar o critério. O CTO leva ao Rafael só o que muda regra ou produto.

| # | Critério e motivo | Opção recomendada |
|---|---|---|
| C1 | **A06/A31/A37/F4:** telefone é opcional e interessado só mostra nome. Sem telefone, as partes não conseguem conversar | Permitir que o vendedor escolha **telefone ou e-mail de contato**, protegido pelas mesmas regras. Até decidir, avisar ao anunciar e mostrar "Sem contato disponível" |
| C2 | **A80 × A71 e A70 × A71:** 100 alertas no WhatsApp levam mais de 1 h a 60/h. A confirmação de SAIR também pode esperar se o teto acabar | Sino sempre em 5 min; WhatsApp em 5 min só se houver cota, senão no próximo horário ou em resumo, sem peça vendida. SAIR vale em 1 min; a confirmação pode esperar a cota |
| C3 | **A65 × A70:** um SAIR que chega com mais de 5 min de atraso, após queda de rede, seria rejeitado | Aceitar **somente** SAIR/PARAR atrasado, assinado agora e com id inédito. Demais mensagens mantêm a regra |
| C4 | **A89 × A91/seção 8:** descartar após 48 h ou 3 falhas poderia deixar um post indevido no ar. Se a Meta estiver fora, 15 min não podem ser garantidos | Descartar só **publicações** após 48 h. Retiradas continuam até dar certo; tentativas e alerta ocorrem dentro de 15 min, e o admin pode retirar à mão |
| C5 | **6.4 × seção 7/A16/A17:** a conta confiável publica direto, mas a tabela exige moderador | Manter desligada. Se aprovada, "sistema" faz rascunho→pendente→ativo na mesma transação e audita. Isso não cria novo par de estados, mas exige alterar a spec |
| C6 | **A09:** Pages não tem um momento único de início que possa recusar toda a aplicação | **ACEITA PELO CTO:** no modo demo, a publicação falha **e** o BFF responde 503 em todas as rotas, sem acessar dados |
| C7 | **A45:** apagar toda cópia com mais de 30 dias apagaria o backup de fotos ainda ativas | **ACEITA PELO CTO:** dumps e manifestos ficam no máximo 30 dias (o corte em 29 dá folga); foto retirada some em até 30 dias; a cópia da foto ativa permanece |
| C8 | **A46:** atividade diária reduz, mas não garante, que o Supabase não pausará. A medição de tráfego também não foi confirmada | **BLOQUEADA ATÉ HAVER PROVAS:** conferir a regra oficial e observar mais de 7 dias. Até lá, A46 fica **sem aprovação L+C**; tráfego desconhecido aparece como "sem dado" |
| C9 | **A83:** cifrar o disco com senha manual impede a volta automática da VM | Aceitar cifra do provedor se houver prova oficial; caso contrário, LUKS e desbloqueio manual. O site não é afetado |
| C10 | **A13:** WASM pode não processar 40 MP no plano gratuito | PT-FOTO e depois Plano B. Se ambos falharem, **parar o lançamento** e levar ao CEO a redução do limite ou outra opção sem custo |
| C11 | **A36 + backup:** registros internos do Auth podem guardar e-mail; restaurar também pode trazer dados excluídos desde o último diário | **BLOQUEADA ATÉ HAVER PROVAS:** R3 precisa comprovar a limpeza do Auth, e L7/L9, a restauração com o diário. Sem isso, A36 não passa. Se não for possível, buscar alternativa e revisão jurídica |

A49, A63, A85, A95, A45 e A46 só ficam completos após o smoke real. Sem credenciais, o relatório deve dizer "L aprovado; L+C pendente". Textos legais são requisito para abrir o cadastro ao público.

## 18. Lotes do M1 (implementação)

**Ordem do L0:** L0a (concluído) → **trilha local, sem credenciais:** L0b → L0c, com L0d em qualquer ponto → G0-local. **Trilha remota (L0e):** cada prova de R0 a R5 começa assim que houver login e ambiente isolado, **sem esperar a trilha local**. R1 só depende da biblioteca escolhida em L0d. Nenhuma trilha espera a outra, salvo os bloqueios abaixo.

**Provas descartáveis:** o código fica em `D:\Temp\balcao-provas\<lote>`, fora do repositório e do auto-sync. Ele só usa dados fictícios, não lê `.env` e **não é copiado** para o projeto: o definitivo nasce com contrato, testes e revisão. Cada prova devolve versões, números, resultado por critério e limites. O CTO registra o resumo, sem segredos, em `docs/estado-atual.md`.

| Assunto | Prova mínima (L0, descartável) | Código definitivo |
|---|---|---|
| Banco | 5 papéis, 3 tabelas, 4 funções e 2 corridas | L1: papéis, executor, bloqueio de host e `db:inventario`; L2–L3: tabelas e RPC reais |
| Sessão | Login, logout, CSRF e papel, com Auth falso | L1: base do BFF; L2B1: contas e limites; L2B2: Auth real |
| Foto | Um script, formatos mínimos e 40 MP | L3B2: `packages/foto`, função, corpus completo, pHash e limpeza |
| Plataforma | Páginas e funções temporárias em ambiente isolado | L1–L3: adaptadores definitivos; L9: produção |

Regras: L0 segue as duas trilhas acima. A partir de L1, um lote só começa quando terminarem as dependências da tabela e seus testes. **Backend nunca roda dois lotes ao mesmo tempo.** Backend e frontend podem andar juntos apenas onde aparece `‖`, com arquivos separados. Cada lote informa o que mudou, testes, limitações e sobras. Após duas reprovações pelo mesmo motivo, voltar ao arquiteto. O CTO confere as entregas intermediárias e chama o qa-revisor em G0-local e em L8.

| Lote (dono) | Depende | Arquivos e trabalho | Entrega e testes |
|---|---|---|---|
| **L0a Contenção: CONCLUÍDO** (CTO, 01/12/2026) | Nada | Removidos `render.yaml`, compose antigo, migrador, assistente `.ps1` e scripts. O `.bat` só mostra um aviso | Relatado pelo CTO: 001/002 com os mesmos hashes; 8 testes e build passam |
| **L0b P-BANCO** (backend; local) | L0a | Em `D:\Temp\balcao-provas\l0b`: Postgres real só em 127.0.0.1, sem ler URL do ambiente. Preparar `anon`, `authenticated` e `service_role` com **as permissões padrão inseguras do Supabase** e uma tabela legada fictícia. A migração roda com papel **sem superusuário**, com `CREATEROLE`. Testar 5 papéis, `OWNER TO`, RLS, envelope e as corridas 3ª denúncia x venda e expiração x conclusão | (1) duas conexões simultâneas comprovadas; (2) zero acesso direto às tabelas e cada barreira da seção 5 testada; (3) a negação mantém o registro; (4) 20/20 corridas corretas e cada lado testado ganhando; (5) legado com as mesmas linhas e fechado; (6) repetir sem mudança; (7) recusa se houver `DATABASE_URL`. Comandos abaixo |
| **L0c P-SESSÃO** (backend; local) | L0b | Em `...\l0c`: Hono mínimo e Auth falso, usando um banco novo do L0b: cookie opaco, Origin/CSRF, revogação, reserva de login e papel | 11 logins errados simultâneos: só 10 chegam ao Auth e 1 recebe 429; sessão revogada falha na requisição seguinte; papel forjado, CSRF e Origin errados são recusados. `node --test` |
| **L0d P-WASM** (backend; local) | L0a | Em `...\l0d`: no máximo 2 bibliotecas e um script. Sem função definitiva, pHash ou corpus completo | JPEG 12 MP com GPS e JPEG, PNG e WebP de 40 MP (≤8 MiB): WebP ≤1600 px e sem metadados. Registrar tempo, pico de memória e tamanho do pacote. Passa se uma biblioteca processar os quatro; isso **não** aprova a nuvem. Se nenhuma passar, ir ao plano B em R1 |
| **L0e Provas remotas R0–R5** (CTO; backend prepara) | Login e ambiente isolado; R1 também depende de L0d | Executar cada prova assim que puder (tabela abaixo). Só dados fictícios, nada no legado, e apagar tudo ao terminar. O projeto vazio de teste precisa de vaga gratuita: **nunca apagar ou pausar outro projeto para abrir vaga** | Resultado por prova, sem segredos. **Sem login ou ambiente, ela fica pendente, nunca aprovada** |
| **G0-local** (CTO + QA) | L0b–L0d | Revisar as três provas locais. L0b ou L0c reprovado bloqueia L1. Se L0d reprovar, L1 pode seguir, mas o pacote de fotos depende do plano B | Libera L1. **Não** aprova nenhuma prova remota nem produção |
| **L1 Base e contratos** (backend, sem paralelo) | G0-local (os bloqueios remotos estão abaixo) | Dependências em ordem; scripts `pg-*`, bloqueio de host, executor, `db:inventario` e migração `0100_*`, **escritos do zero**; contratos M1; filtro de texto; formatos; Hono/agendador; preservar o robô em `apps/robo`; **fazer a troca inicial de Next por Vite em `apps/web/**`**; instalar dependências do frontend; remover API/seeds antigos; criar simuladores e scripts da raiz; `tests/equivalencia-mvp.md`. Depois disso, `apps/web/**` passa ao frontend | Versão 1 dos contratos congelada; testes de objeto inválido; SPA básica; varreduras; audit sem alto/crítico ou exceção aprovada; `test:db` com papéis, legado fictício e hosts remotos recusados. `verificar` |
| **L2B Contas ‖ L2F Visual** | L1; **L2B2 também R3** | **B1:** migração `0110_*`, conta/sessão/textos/contato/consentimentos/limites, cadastro pendente e rotas, com Auth simulado. **B2, depois de R3:** adaptador do Auth real e limpeza de abandonados. Se B2 esperar, B1 segue com o simulador; B2 entra depois, entre dois lotes backend. **F:** `apps/web/**`: componentes, fontes, tema, rotas, `apiClient`, entrar/cadastrar/confirmar/recuperar, conta e consentimentos. Antes, usar as skills visuais | B: `test:db`, `test:integracao`; F: `types`, `build`, E2E com simulador, axe e capturas olhadas |
| **L3B Anúncios ‖ L3F Vitrine** | L2B1+L2F; **L3B2 também R1** | **B1:** `0120_*`, anúncio/itens/estados/busca, visibilidade, links e limpeza, com o processador simulado. **B2, só com R1 aprovada (ou o plano B):** `packages/foto`, função definitiva, upload, pHash e limpeza de arquivos. Se B2 esperar, B1 libera L4; B2 entra depois, entre dois lotes backend. **F:** busca, detalhe, formulário, meus anúncios, lupa e estados de tela | B1: 49 pares, visibilidade, limpeza, corridas e 5 mil anúncios; B2: corpus completo local **e no ambiente isolado**, pHash, cota e falhas do Storage; F: 360–1280, teclado e erros |
| **L4B Moderação ‖ L4F Moderação** | L3B1+L3F | **B:** `0130_*`, papéis/admin inicial, filas, decisões, denúncias, contestações, sanções, auditoria e notificações. **F:** telas de moderação, denúncia, contestação e avisos | Conflito de interesse, duas decisões, moderador único, auditoria, denúncia/suspensão x venda, descarte com histórico e contestação acima de 30; E2E por papel |
| **L5B Negociação ‖ L5F Negociação** | L4B+L4F | **B:** `0140_*`, favorito, interesse, bloqueio, contato, negociação e avaliação. **F:** telas correspondentes e perfil | Limites e corridas; nenhum contato em resposta/HTML antes da revelação |
| **L6B Privacidade ‖ L6F Admin** | L5B+L5F | **B:** `0150_*` e `0160_*`, exportação, exclusão, outbox, agendador, saúde, cotas e retenções. **F:** privacidade, segurança e administração | Falhas em cada etapa, relógio, 80/95% e canais desligados |
| **L7 Operação** (backend, sem paralelo) | L6B+L6F; R5 decide o destino (antes dela, só simulado) | `infra/backup/**`, `.github/workflows/{backup,verificar}.yml`, scripts de publicação/migração; diário (inclusive o envio manual), restauração e avisos de prazo | Backup e restauração locais; restauração antiga + limpeza, prazos de escalonamento e retenção, com relógio simulado; host, commit ou ambiente errado recusado; revisão do workflow sem segredos. Nada é enviado ou publicado |
| **L8 Integração e QA** (backend e depois frontend, sem paralelo; QA revisa) | L7, **L2B2 e L3B2** | Correções **nas pastas de cada um**. E2E pertence ao frontend e testes integrados ao backend. CTO atualiza README | A01–A50 locais, A48 completo, todas as corridas, varreduras, imagens olhadas e `verificar` |
| **L9 Ambiente real** (CTO; Rafael nas credenciais) | L8; **R0–R5 aprovadas**, com os resultados conferidos de novo | Conferir termos/limites, situação do OAuth e prazos das credenciais, testar os avisos antes do vencimento e usar a mesma credencial OAuth por mais de 8 dias, fazer backup do legado, migrar com ref/commit aprovado, configurar schemas/Auth/Storage, publicar função e site, ativar agendador, fazer backup e restaurar, ensaiar rotação de segredos e observar mais de 7 dias. Abrir cadastro só depois de textos/SMTP/contato aprovados | `smoke:m1` com dados fictícios; provas L+C; volta da versão; custo zero confirmado; qualquer pendência aparece no relatório |

**Provas remotas (L0e), com critério objetivo e bloqueio:**

| Prova | Como e critério de aprovação | O que bloqueia |
|---|---|---|
| **R0 Contas e legado** | Ler limites e preços oficiais e confirmar que a conta não tem faturamento. Conferir crons, requisições já usadas e vínculo com o Render, e rodar o inventário da seção 14. Passa se cada item tiver fonte ou leitura do painel, sem cobrança automática. Legado no caso (d) ou exposto vai para contenção | **Qualquer** outra prova no projeto com legado (as demais usam ambiente isolado) e L9. Antes de cada prova isolada, confirmar também que **aquele** ambiente não gera cobrança |
| **R1 Foto de 40 MP** | Edge Function temporária num Supabase isolado, com a biblioteca de L0d. JPEG, PNG e WebP de 40 MP (≤8 MiB): 20 envios em sequência e 5 simultâneos **por formato**. Passa com zero 5xx ou encerramento por CPU/memória, p95 até 8 s, 20% de folga nos limites oficiais e saída correta, sem metadados. Se falhar, repetir no Cloudflare Images após confirmar gratuidade, formatos e conversão para dHash. Se os dois falharem, C10 | **L3B2** e L9 |
| **R2 Papéis** | **Projeto Supabase vazio:** criar os 5 papéis, usar `OWNER TO`, retirar a permissão temporária e repetir a migração. Passa com os donos e ACLs esperados e zero acesso às tabelas pela API com chave pública, JWT de usuário **ou** chave secreta. A chave secreta só executa as RPC liberadas, a auditoria recusa UPDATE e DELETE, e os papéis de leitura e contato só acessam o previsto. Testar também se `balcao_backup` lê o necessário do Auth. Se só isso falhar, usar o plano B da seção 12 e repetir | L9. A `0100_*` só vai ao remoto depois. Se falhar, voltar ao arquiteto |
| **R3 Auth** | No ambiente isolado, com contas fictícias: 20 logins de usuários diferentes em sequência; cadastro público recusado; convite novo, repetido e de pendente já confirmado; pendente só conclui e conta concluída só recupera; apagar o mesmo usuário duas vezes. Medir 30 respostas por caso (novo, pendente, concluído e, na recuperação, desconhecido). Passa com zero 429 indevido por IP, fluxos corretos, mesma resposta, medianas com até 100 ms de diferença (limite inicial) e **zero** e-mails de teste em **todas** as tabelas de `auth`, inclusive logs, depois da exclusão. Pode usar links administrativos; o envio real é testado em R5 | **L2B2** e L9. Se o e-mail ficar nos logs, C11 continua bloqueada |
| **R4 Pages** | Projeto Pages temporário, criado pelo painel com Direct Upload de uma pasta de teste (nunca a raiz). Passa com CPU p99 até 8 ms (`wrangler tail --format json`) em lista, detalhe, mídia e envio de 8 MiB; p95 da consulta de visibilidade até 300 ms (limite inicial); `/api/*` falhando fechado; 404 real no HTML. **Cache:** após a 1ª leitura no mesmo data center, a 2ª não consulta o Storage; link vencido dá 403 e foto retirada dá 404, **mesmo com cópia em cache**. Se só a reutilização do cache falhar, seguir sem cache e manter a capacidade conservadora. 403/404 incorretos reprovam a prova | L9. Se a CPU reprovar, voltar ao arquiteto (plano B de D1) |
| **R5 E-mail, Drive e token** | SMTP para 3 provedores, com cota e termos oficiais; exclusão no Drive sem lixeira; situação, escopo e validade do OAuth; disparo no ambiente restrito a `producao` e recusa a partir da `main`; vencimento do token e quem recebe o e-mail de falha. O repositório de teste não recebe segredos de produção. Passa com 3/3 mensagens entregues, exclusão confirmada, prazos conhecidos e avisos recebidos. O teste de 8 dias termina em L9 | Destino real em L7, cadastro aberto e L9 |

**Produção continua bloqueada** até G0-local, todas as provas R0–R5, L8 e a conferência em L9 passarem. Em R4, vale o modo sem cache descrito acima. Prova pendente não conta como aprovada. Sem login, seguem só os lotes locais cujas dependências passaram.

**L0b, comandos no PowerShell.** Primeiro, confirmar no projeto que a base continua passando; depois, testar fora dele:

```powershell
Set-Location 'D:\Projetos Claude\numismatica\balcao-omnichannel'
npm.cmd test
npm.cmd run build
New-Item -ItemType Directory -Force 'D:\Temp\balcao-provas\l0b' | Out-Null
Set-Location 'D:\Temp\balcao-provas\l0b'
npm.cmd init -y
npm.cmd view embedded-postgres version license dist-tags --json
npm.cmd install --save-exact embedded-postgres@<versao-conferida> pg@8.23.1
node --test prova-banco.test.mjs
```

O eng-backend cria `prova-banco.test.mjs` nessa pasta depois de conferir versão, licença e binário Windows. Ele usa a versão principal do Supabase, se R0 já a informou; senão, registra a versão usada e repete a prova se ela for diferente. O `npm install` precisa de internet, mas não de login. Se o Smart App Control bloquear o binário, usar as alternativas da seção 16, sem desligar a proteção.

**Ordem dentro de cada lote backend:** migração → testes SQL/RLS/corridas → RPC → BFF → testes HTTP. O frontend usa o contrato e os simuladores congelados, sem criar outra versão. L2F–L6F também produzem os estados e capturas da branding. Nenhum lote declara pronto só porque compila.

## 19. Lotes M2 a M4

Cada marco repete L1 em menor escala: **K (backend, sem paralelo)** adiciona contratos/migrações/simuladores e congela a nova versão. Depois vêm B e F, com a mesma divisão de pastas, e Q (QA, seguido de correções pelos donos). Todos exigem `verificar` e o smoke do marco.

| Lote | Dono; depende | Escopo e entrega verificável |
|---|---|---|
| M2-K | Backend; M1 | Contrato sem campos proibidos, tabelas `02xx`, Gemini simulado e lista configurável de modelos. Confirmar modelo, cota e conta sem faturamento |
| M2-B ‖ M2-F | Cada dono; M2-K | **B:** `ia-foto` recebe o WebP, reduz a 1024 px e remove EXIF. Só envia imagem + instrução fixa, com chave no cabeçalho. Reserva de uso atômica, 10 s no total, até 2 respostas inválidas, filtro de campos e recorte validado (se falhar, foto inteira). **F:** consentimento, aviso, conferência, origem dos campos, busca por foto e pinos com lista acessível. Testes: payload exato, falhas e limites |
| M2-Q | QA/CTO; M2-B/F | A51–A63 locais; smoke de 1 foto fictícia **somente** após confirmar chave sem faturamento. Sem chave: A63 L+C pendente |
| M3-K | Backend; M1 (M2 opcional) | Contratos e tabelas `03xx`, relógio e Evolution falsa; confirmar licença, versão/digest, recursos e limites da Oracle |
| M3-B1 → M3-B2 ‖ M3-F | Backend, backend, frontend; M3-K | **B1:** assinatura, opt-in, SAIR, fila e teto, jobs e alertas. **B2 depois de B1:** FSM sem store, menu 1/2, vínculo, busca, rascunho e grupos/captação, sempre pela moderação. **F:** Alertas, vínculo, opt-ins e admin do canal. Testes com relógio e corridas |
| M3-B3 | Backend; M3-B1/B2 | `apps/robo/**` e `infra/robo/**`: adaptador, filtros antes da saída, rede fechada, recuperação e QR. Testar em container **só onde estiver disponível**, sem usar o PC como produção |
| M3-Q | QA/CTO/Rafael; todos M3 | A64–A85 e testes de vazamento na VM; pareamento com chip exclusivo, 1 recebida, 1 enviada e SAIR. Sem VM/chip/licença aprovada: **"aguardando credencial"**, mas alertas do site seguem |
| M4-K | Backend; M1, M3 para envio do catálogo | Contratos/tabelas `04xx`, Graph falsa, confirmar versão, permissões, revisão da Meta e tipo do token |
| M4-B1 → M4-B2 ‖ M4-F | Backend, backend, frontend; M4-K | **B1:** identidade da página, consentimento, publicação e retirada prioritária, post incerto e disjuntor. **B2:** amostras/retirada e catálogo na rotina diária do Actions. Gerar PDF só de dados públicos, validar e enviar a Storage privado; nunca usar artefato. Se um item sair, retirar o arquivo e gerar outro. **F:** consentimento, administração, faixa/n de amostras e catálogo. Envio pelo WhatsApp usa opt-in e teto do M3 |
| M4-Q | QA/CTO/Rafael; todos M4 | A86–A96, catálogo no celular, falhas e A48 repetido; 1 post e 1 retirada reais. Sem Meta ou WhatsApp, o smoke correspondente fica pendente |

## 20. Riscos, verificações e próximos passos

**Maiores riscos:** (1) foto de até 40 MP no plano gratuito; (2) telefones do legado expostos se 001 já tiver sido aplicada; (3) cotas compartilhadas, 10 ms de CPU, crons e tráfego; (4) e-mail, limites por IP e exclusão completa no Supabase Auth; (5) backup restaurável **que não traga de volta dados excluídos**. Depois vêm pHash de moedas parecidas, segurança da conta de moderador, VM/WhatsApp não oficial e regras da Meta.

| Verificação antes de usar | Responsável | Se falhar |
|---|---|---|
| Pages/Workers: CPU, 50 ou outro limite de subrequisições, cache em `pages.dev`, falha fechada, crons já ativos, cota usada por outros projetos e envio da SPA | CTO em L0e | BFF magro; `pg_cron`; sem cache. Se não couber, não lançar |
| Edge Functions: cotas, CPU, memória, tempo, tamanho do pacote e chaves injetadas | CTO em L0e | Cloudflare Images após confirmação; senão, A13 bloqueado |
| Supabase: PostgreSQL, vaga para teste, schemas expostos, criação de papéis, chaves atuais, convite, modelos, IP, logs e cópia do Auth | CTO em L0e | Planos B das seções 4, 5 e 12; nenhum teste no legado |
| SMTP/Drive/OAuth: limites, termos, ausência de cobrança, permissões, modo teste/publicado, validade do acesso, avisos e exclusão sem lixeira | CTO + Rafael em R5 (L0e) e L9 | Brevo/Resend ou repositório privado **depois** de confirmados; cadastro/lançamento fechado |
| Actions: termos e custo, proteção de ambiente/ramo, token que expira, aviso recebido antes disso e dados no runner | CTO em R5 (L0e), L7 e L9 | Sem backup aprovado, não abrir ao público |
| `embedded-postgres`, WASM e ferramentas sob Smart App Control | Backend em L0 | Alternativas das seções 8 e 16; **não desligar a proteção** |
| Gemini; Oracle/Evolution; Meta: cota, cartão/cobrança, licença, privacidade e revisão | CTO antes de cada marco | Canal desligado ou "aguardando credencial" |
| Termos, privacidade, idade mínima, bens culturais, guarda e nome | Rafael/jurídico antes de abrir | Testes fechados, sem cadastro público |

**O que depende do Rafael:** criar uma conta Google **dedicada ao projeto** (e-mail de envio e Drive do backup), guardar a chave em dois locais offline, fazer login nas plataformas quando solicitado e aprovar os textos jurídicos. Decisões: **C1 antes de abrir o M1; C10 só se os dois testes de foto falharem; C2, C3 e, se necessário, C9 antes do M3; C4 antes do M4**. C5 só se quiser ligar contas confiáveis. C6 e C7 já foram aceitas pelo CTO. C8 e C11 continuam bloqueadas até haver provas. Nada disso impede **L0b a L0d**. Não pedir domínio, VM, chip, Gemini ou Meta para começar o M1.

**Próximo passo:** L0a está concluído. Iniciar **L0b** agora, sem credenciais, e depois L0c e L0d, com G0-local ao fim. Em paralelo, o CTO começa R0 assim que houver login autorizado e faz as demais provas remotas conforme houver ambiente isolado. **Não publicar, migrar o banco remoto nem abrir cadastros antes dos respectivos bloqueios.**
