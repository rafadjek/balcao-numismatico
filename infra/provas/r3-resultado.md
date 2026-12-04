# R3: Auth real no Supabase (resultado)

Data: 03/12/2026. Projeto **descartável** `balcao-provas` (plano free, sa-east-1, GoTrue v2.199.0), só contas fictícias `r3<rodada>.*@example.com`. Script: `infra/provas/r3-auth.ts` (recusa qualquer projeto que não seja o de prova; chaves fora do Git em `D:\Temp\balcao-provas\r2`; resultado bruto em `D:\Temp\balcao-provas\r3`). Duas rodadas completas (`r3f4d5fece` e `r337479e88`) com o mesmo resultado; a 2ª corrigiu só a prova do limite por IP (a 1ª parava antes da rajada de 30).

Links administrativos (`/admin/generate_link`), como o plano permite: o envio real do e-mail é a R5.

## Configuração aplicada no projeto de prova (repetir no projeto real no L9)
- `disable_signup = true` (cadastro público desligado).
- `security_sb_forwarded_for_enabled = true` (o Auth limita pelo IP que o BFF repassa no cabeçalho `Sb-Forwarded-For`, só com chave secreta).
- Já vinham assim e **precisam ser conferidos no projeto real**: `audit_log_disable_postgres = true` (o Auth não grava auditoria no banco), `mailer_autoconfirm = false`.
- Ainda no padrão, para R4/R5/L9: assuntos dos e-mails em inglês ("You've been invited", "Reset your password"), `site_url = http://localhost:3000`, lista de redirecionamento vazia, validade do link `mailer_otp_exp = 3600` (1 h).

## Resultado por item do plano
| Item | Resultado |
|---|---|
| Cadastro público recusado | `/signup` com chave publicável **e** com secreta: 422 `signup_disabled`; `/otp` com `create_user`: 422 `signup_disabled`; 0 usuários criados. O convite administrativo continua funcionando com o cadastro fechado. |
| Convite novo | 200, cria o usuário (não confirmado) e devolve o hash do link. |
| Convite repetido (pendente) | 200, **mesmo usuário**, hash novo; o link anterior deixa de valer (403 `otp_expired`). Só o último link funciona. |
| Link usado | 200, mesmo usuário, e-mail fica confirmado. Usado de novo: 403 `otp_expired` (uso único). Link de convite verificado como `recovery`: 403 (tipo trocado é recusado). |
| Pendente já confirmado | Novo convite: 422 `email_exists`. O **link de conclusão** é `magiclink`: 200 e a verificação devolve o mesmo usuário. |
| Concluir (senha) | `PUT /admin/users/:id` com a senha: 200; login com ela: 200, mesmo usuário. |
| Conta concluída só recupera | Link `recovery`: 200, verificação devolve o mesmo usuário. Convite para conta concluída: 422 `email_exists`. |
| Recuperação de desconhecido | O Auth responde 404 `user_not_found` e **não cria** usuário (o BFF nem chama o Auth nesse caso; decide pelo HMAC). |
| `/logout` | `scope=local`: 204; a sessão some de `auth.sessions` (1 → 0); o refresh dá 400 `refresh_token_not_found`; o token de acesso antigo em `/user` dá 403 `session_not_found`; logout repetido: 403 `session_not_found`. |
| 20 logins de usuários diferentes em sequência | **Zero 429**: 20/20 com chave publicável do mesmo IP e 20/20 com chave secreta e IP repassado. |
| Limite por IP segue o `Sb-Forwarded-For` | Com o limite do `/token` baixado para 5 de propósito (devolvido a 150 no fim; conferido por leitura da configuração depois da 2ª rodada, e o script agora grava essa leitura em `configFinal`): o IP repassado "A" recebeu 400 nas 30 primeiras (rajada) e **429 na 31ª**; logo depois, o IP "B" e o PC sem cabeçalho continuaram com 400 (senha errada), sem 429. **O Auth conta cada IP repassado separado.** |
| Apagar o mesmo usuário duas vezes | 200 e depois 404 `user_not_found` (o 404 conta como sucesso, como no plano). |
| Tempos (30 por caso, intercalados, do PC) | Medianas brutas (2ª rodada): novo 25 ms, pendente 23, concluído 22; recuperação de desconhecido consultada no Auth, só referência, 22 ms (na 1ª rodada, 20 a 24 ms). p95 ≤ 57 ms; máximo 178 ms. **Já sem tempo mínimo as medianas diferem no máximo 3 ms** (limite: 100 ms). O tempo mínimo de 100 ms (1,5 × pior p95, arredondado) iguala as medianas por construção; o caso "desconhecido" real não chama o Auth, então nele só vale o mínimo. |
| E-mails de teste nas tabelas de `auth` depois da exclusão | Antes: `users` 57, `identities` 57, `one_time_tokens` 56. **Depois: zero em todas as 27 tabelas** do schema `auth` (cada linha lida como texto). `auth.audit_log_entries`: 0 linhas. |
| E-mails nos **logs da plataforma** | **Ficam.** `auth_logs` e `auth_audit_logs` (fora do banco, consultados pela API de logs) guardam o e-mail em texto em cada ação (`actor_username` ou `traits.user_email`): 268 linhas na 1ª rodada (`r3f4d5fece`), inclusive depois da exclusão. `edge_logs`: zero ocorrências (com linhas na janela). `postgres_logs`: zero, mas sem controle positivo (a consulta não devolveu linhas dessa fonte na janela). Não há como apagar pela API. |

## O que muda para o L2B2 (adaptador do Auth real)
1. **Login com chave secreta + `Sb-Forwarded-For`** = IP da pessoa tirado do `CF-Connecting-IP` (posto pela Cloudflare, nunca de cabeçalho do navegador; conferir em R4). Sem isso, todo o site divide o limite de 150 logins por 5 min (rajada de 30) do IP de saída do BFF.
2. **`verificarLink` abre uma sessão no Auth** (devolve `access_token`): o adaptador precisa encerrá-la logo em seguida, como faz no login.
3. **`sair`:** 204 **ou** 403 `session_not_found` = sessão confirmadamente encerrada; qualquer outra resposta = não confirmado (503, como no plano).
4. **Cadastro:** pendente não confirmado → novo convite (só o último link vale); `email_exists` no convite → link `magiclink` de conclusão; concluída → `recovery`. Quem decide o escopo continua sendo o banco.
5. **Tempo mínimo comum:** 100 ms cobre os links administrativos medidos do PC. **Provisório:** o convite e a recuperação reais enviam e-mail (R5) e o BFF roda na Cloudflare (R4); recalibrar lá.

## Limitação registrada (C11 / A36) — decisão do CTO, com o Rafael
Os **logs do Auth na plataforma** guardam o e-mail de quem foi convidado, entrou, recuperou ou foi apagado, e não podem ser limpos por nós. A documentação dá **1 dia** de retenção de logs no plano free (7 no Pro), mas não cita o Auth em separado: **hipótese** até a conferência abaixo. Com isso, o banco passa no critério da R3, mas **C11 continua bloqueada neste ponto**. Saídas possíveis: aceitar e declarar na política de privacidade ("registros técnicos do provedor guardam o e-mail por até N dias"), com revisão jurídica, ou outro provedor de login. O plano já prevê: "se não for possível, buscar alternativa e revisão jurídica".

**Conferência da retenção: FEITA em 04/12/2026, ~20h40 (Brasília), PC RAFAEL.** `node infra/provas/r3-auth.ts <ref> logs r3f4d5fece 2026-12-03T19:00:00Z` (token da CLI lido do Gerenciador de Credenciais, só no processo): **zero** ocorrências do marcador em mensagem e atributos de todas as fontes. A 1ª rodada da R3 rodou por volta de 03/12 16h30 (19h30 UTC), dentro da janela consultada. Controle positivo: na mesma janela ainda existem 44 linhas de `auth_logs` e 17 de `auth_audit_logs`, todas de 04/12 00h26 UTC (a prova L2B2, 03/12 21h26 em Brasília), ou seja, com 23h19 de idade na hora da consulta. **Retenção dos logs do Auth no plano free: mais de 23 h e menos de 28 h (as linhas da R3 tinham 28 h e já tinham sumido), confirmada em cerca de 1 dia.** Fica para o C11: declarar na política de privacidade algo como "os registros técnicos do provedor de login guardam o e-mail por até 1 dia" (com revisão jurídica) ou trocar de provedor.

## Não testado aqui
- Envio real de e-mail, modelos em português e expiração real do link (R5).
- Falha do Auth **depois** de aceitar a senha (o 503 poderia indicar senha certa): continua coberto só pelos testes do L2B1 com simulador.
- IP visto pelo Auth quando a chamada sai da Cloudflare (R4).

## Resultado
**R3 APROVADA COM LIMITAÇÃO REGISTRADA**: fluxos, cadastro fechado, limite por IP, logout, exclusão e tabelas de `auth` passaram; o e-mail nos logs da plataforma fica para a decisão do C11. **Libera o L2B2.**
