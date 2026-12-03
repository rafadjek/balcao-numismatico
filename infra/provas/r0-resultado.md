# R0: contas e legado (resultado)

Data: 03/12/2026. Consulta **somente leitura** (`supabase db query --read-only`, usuário `supabase_read_only_user`, `transaction_read_only = on`), com `r0-inventario.sql` e um complemento (colunas da 002, ACL, privilégios padrão e event triggers). Nenhum dado foi lido. Só o resumo fica aqui.

## Conta
- Organização no plano **free**, sem adicionais contratados (`billing/addons` vazio). Sem Edge Functions, buckets e crons.
- Projetos: `radar` (ativo, hipótese: Supabase do monitor-milhas) e `evolution` (legado do Balcão, us-west-2, PostgreSQL 17.12).
- O `evolution` estava pausado. Foi reativado só para esta prova e pausado de novo no fim, para liberar a 2ª vaga gratuita para as provas isoladas de R1 a R5.
- Render: conferido em 02/12/2026, conta gratuita sem serviço.
- Limites oficiais do plano Free (https://supabase.com/pricing, lido em 03/12/2026): 500 MB de banco, 1 GB de arquivos, 5 GB de saída de dados, 50 mil usuários ativos/mês, 500 mil execuções de Edge Function, 2 projetos ativos (os pausados não contam) e pausa após 1 semana sem uso. As páginas não dizem o que acontece se um limite do Free for ultrapassado: **não sei**. Sem adicionais nem cartão, não há cobrança automática visível.
- A ref do projeto e as chaves não aparecem no histórico do Git (busca por ref, JWT e `sb_publishable_`/`sb_secret_`).

## Legado (banco `evolution`)
- 9 tabelas da 001 em `public`, todas com **0 linhas**, além dos 8 tipos e de `fn_anuncios_tsv_update` com o seu gatilho. A 002 **não** foi aplicada: não existem a coluna `payload` nem o índice. `supabase_migrations` não existe, ou seja, nada foi registrado.
- `auth.users` e `storage.objects` com 0 linhas. Nenhuma política de RLS, nenhum papel `balcao_*`.
- **RLS ligado** em todas as tabelas (não forçado). `anon` e `authenticated` não leem nem escrevem nada: têm só `Dxtm` (TRUNCATE, REFERENCES, TRIGGER e MAINTAIN), que é o padrão novo do Supabase e não é exposto pela API.
- Data API expõe `public,graphql_public`. Auth: cadastro por e-mail aberto, `site_url` localhost.

## Classificação e decisão (seção 14)
- Este é o **caso (d)**: tabelas sem registro e diferente da 001 (RLS ligado, 002 ausente). A decisão do arquiteto, feita pelo CTO, foi tomada com a 0100 em mãos:
  - **Não está exposto:** zero linhas e nenhum acesso de leitura ou escrita pela chave pública. Por isso não precisa de contenção agora.
  - A seção 6 da `0100_base_seguranca.sql` já cobre este estado. Para cada tabela antiga que existir, ela faz `REVOKE ALL` (também por coluna) de PUBLIC/anon/authenticated/service_role e `ENABLE` + `FORCE ROW LEVEL SECURITY`, e não depende da 002. Nada muda no plano de migração.
  - Como antes, as antigas 001/002 não são executadas nem apagadas. O backup cifrado com restauração testada continua obrigatório antes da 1ª escrita remota (L9).
- **Riscos anotados:** (1) o cadastro do Auth está aberto, com 0 usuários e a chave pública não vazada. Fechar na configuração do Auth em L9/R3, antes de qualquer uso. (2) `anon` tem EXECUTE em `fn_anuncios_tsv_update`, mas é uma função de gatilho e não pode ser chamada pela API.

## Resultado
**R0 APROVADA** para conta e legado. Repetir o inventário em L9 antes de migrar, porque o projeto pode mudar até lá.
