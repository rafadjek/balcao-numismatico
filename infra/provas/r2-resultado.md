# R2: papéis, donos e ACL no Supabase (resultado)

Data: 03/12/2026. Projeto **descartável** `balcao-provas` (plano free, sa-east-1, PostgreSQL 17.12), criado só para as provas R1 a R5 na 2ª vaga gratuita, com dados fictícios. A ref e as chaves ficam fora do Git (`D:\Temp\balcao-provas\r2`). Scripts: `infra/provas/r2-papeis.ts` (banco) e `infra/provas/r2-api.ts` (API), que recusam qualquer projeto que não seja o de prova.

## Como foi feito
- Conexão pelo **pooler em modo sessão** (porta 5432, IPv4), com TLS validado pela CA do Supabase. A conexão direta (`db.<ref>.supabase.co`) só tem IPv6 e não funciona neste PC.
- As 16 migrações (0100 a 0190) foram aplicadas pelo **executor real** (`scripts/migrar-nucleo.ts`, uma transação por arquivo, trava e checksum). A 2ª rodada não aplicou nada (16 puladas).
- A senha do projeto de prova foi gerada no PC e guardada fora do Git. **Em produção continua a regra da seção 14**: a senha é digitada pelo Rafael, e o modo remoto fica travado até o L9.

## Resultado
- **Papel real de migração:** `postgres` (sem superusuário, mas com CREATEROLE, CREATEDB, REPLICATION e **BYPASSRLS**, membro de `pg_read_all_data`). O SQL Editor e a API de gerenciamento (`supabase db query`) também rodam como `postgres`, ou seja, **o login no painel tem o mesmo poder da credencial de migração** (confirma o [A CONFIRMAR] da seção 14).
- **Papéis:** os 5 `balcao_*` sem superusuário, CREATEROLE, CREATEDB, REPLICATION, BYPASSRLS ou INHERIT; só `balcao_backup` com LOGIN. Nenhuma permissão SET/INHERIT temporária sobrou.
- **Donos:** tabelas de `balcao` com os donos previstos (`balcao_app` 53, `balcao_contato` 2, `balcao_auditor` 1); funções do `api` com dono `balcao_app` (101) e `balcao_leitura` (2), nenhuma com dono `postgres`. Schemas `balcao`/`interno`/`api` com dono `postgres`.
- **ACL:** `anon`, `authenticated` e `service_role` com **zero** acesso a tabelas e sequências; `service_role` só tem USAGE em `api` e EXECUTE nas 103 RPCs do `api`; nenhum EXECUTE fora disso; nada para PUBLIC; RLS ligada em todas as tabelas de `balcao`/`interno`. Objeto novo criado pelo `postgres` em `public` nasce fechado.
- **Login real de cada papel** (senha temporária, desfeita no fim): nenhum assume outro papel; só `balcao_contato` e `balcao_backup` leem `contato`/`conta_email`; ninguém lê `auth.users` nem `auth.identities`; ninguém cria em `public`.
- **Auditoria:** só o dono (`balcao_auditor`) insere; com uma linha fictícia, DELETE é barrado pelo gatilho (23001) e UPDATE/TRUNCATE são negados (42501) para todos os papéis.
- **API real (PostgREST), com `api`, `balcao` e `interno` expostos de propósito:** com chave publishable, anon legada, JWT de usuário fictício, chave secret e service_role legada, ler, inserir, alterar ou apagar em `balcao`/`interno` dá 401/403 (42501) em todos os casos. Funções de `interno` (inclusive SECURITY DEFINER) são negadas até para a chave secreta. Só as chaves secretas executam `api.anuncios_publicos` (200). GraphQL: a extensão `pg_graphql` não está ativa no projeto (resposta "pg_graphql extension is not enabled" para todas as chaves), então esse caminho está fechado; reconferir no L9. O usuário fictício foi apagado (0 em `auth.users`), com limpeza garantida mesmo se a prova falhar no meio. As tentativas de escrita pela API não ficam em transação desfeita: só são aceitáveis aqui porque o esperado (e o obtido) é a recusa.
- **`balcao_backup` e o Auth:** hoje não lê `auth.users` nem `auth.identities`. O `postgres` tem SELECT com GRANT OPTION nas duas e conseguiu conceder a leitura (testado em transação desfeita). Se o dump precisar delas (plano 12.1), essa concessão entra numa migração própria antes do L9.

## Limitações registradas (o CTO avalia por escrito antes do L9 e informa o Rafael)
1. **O poder do `postgres` não pode ser reduzido por nós.** O ADMIN OPTION dele sobre os 5 papéis foi concedido por `supabase_admin` (papel da plataforma, inacessível). `REVOKE ... GRANTED BY supabase_admin` dá 42501. Com esse ADMIN, o `postgres` concede SET a si mesmo e vira `balcao_auditor` ou `balcao_contato` (repetida a autoconcessão do QA: funcionou). Quem tem esse poder: `postgres` (senha do banco, login no painel, SQL Editor, token da CLI) e `supabase_admin` (a plataforma). **Nenhuma chave da API, papel da aplicação ou `balcao_backup` alcança esse poder.** Não há papel de migração efêmero possível sem outro administrador.
2. **A senha do `postgres` não pode ser trocada por SQL** ("só superusuário altera papel privilegiado"): só pelo painel. O roteiro de troca da seção 14 já previa o painel.
3. **O pooler guarda a senha anterior por alguns segundos:** depois de mudar a senha de um papel, a 1ª conexão com a nova pela porta 5432 falhou (28P01); pela 6543, no mesmo instante, passou; e a partir de ~5 s passaram as duas. Hipótese (não testada): a senha antiga pode continuar valendo alguns segundos depois da troca. Conferir na troca pelo painel.
4. **OpenAPI com a chave secreta:** em qualquer schema exposto, lista nomes de tabelas e colunas (sem dar acesso aos dados). Em produção, a Data API expõe **só `api`**. O projeto de prova voltou a isso: com a chave secreta, pedido a `balcao` deu HTTP 406 PGRST106 (`r2-api-fechado.json`).

## Defeito corrigido no executor
A trava do modo remoto (`exigirDestinoRemoto`) conferia o TLS por `pg_stat_ssl`, que, pelo pooler, mostra só o trecho interno pooler→banco (sem TLS). Ela recusaria a migração do L9 pelo único caminho IPv4. Agora confere o socket do próprio PC (cifrado **e** com certificado validado pela `--ca`). Teste novo em `infra/db/testes/backup.test.ts` (certificado não validado, sem cifra ou sem socket = recusado).

## Pendente nesta prova
- **Efeito da troca de senha pelo painel** nas conexões abertas e no pooler (seção 14, [A CONFIRMAR]). Precisa do Rafael no painel (1 minuto). Fazer no fim das provas, porque depois disso a senha do projeto de prova deixa de estar no PC.

## Resultado
**R2 APROVADA COM LIMITAÇÃO REGISTRADA** (item 1, previsto no plano: "se não der para reduzi-lo, registrar a limitação"). A troca de senha pelo painel fica pendente. Repetir as conferências no projeto real no L9.
