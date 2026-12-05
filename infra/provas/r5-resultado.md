# R5: e-mail, Drive e disparo do backup (resultado)

Data: 04/12/2026, noite, PC RAFAEL. Arquivos sensíveis (senha de app, cliente OAuth, token do rclone, token fino, endereços) só em `D:\Temp\balcao-provas\r5`, fora do Git. Scripts: `infra/provas/r5-drive.ts`, `r5-email.ts`, `r5-disparo.ts`. Resultados brutos: `D:\Temp\balcao-provas\r5\{drive,email,disparo}-*.json`.

## Conta dedicada
Conta Google nova, só do Balcão, criada pelo Rafael (não é a pessoal: a senha de app dá acesso à caixa inteira). Verificação em 2 etapas ligada.

## Drive (backup): APROVADO
- Projeto Google Cloud `balcao-backup`, sem faturamento. App OAuth "Balcao backup", público externo, **publicado ("Em produção") sem verificação**: com o escopo `drive.file` (não sensível) o Google aceitou publicar; a tela "O Google não verificou este app" aparece no consentimento e passa por "Avançado". Branding exigiu página inicial e política de privacidade: `docs/privacidade-backup.md` no repositório público.
- rclone 1.76.0 (mesmo binário e hash do workflow), client_id próprio (o compartilhado do rclone será aposentado em 2026).
- `r5-drive.ts prova` com o `DestinoRclone` real: cota 15 GiB; o app **não enxerga nada que não criou**; 3 envios (texto, 5 MiB e 40 MiB, 4 a 7 s cada) com o **SHA-256 calculado pelo próprio Drive** igual ao local (o `[A CONFIRMAR em R5]` de `destino.ts` está confirmado); leitura igual; apagar **sem lixeira** (nada na lixeira); pasta de prova removida.
- **Fica para o L9:** usar a mesma credencial por mais de 8 dias (prova de que o token de renovação não vence em 7 dias como no modo teste).

## E-mail (Auth): APROVADO COM LIMITAÇÃO
- SMTP: Gmail da conta dedicada com senha de app (`smtp.gmail.com:465`), ligado no Auth do `balcao-provas` pela API de gerenciamento e **desligado no fim** (conferido por leitura).
- Envios pelo adaptador real (`apps/bff/src/auth-supabase.ts`), todos com 200: recuperação (Gmail), troca de e-mail só para o endereço novo (Hotmail) e convite para as 3 caixas. Nenhuma conta de teste sobrou.
- **Entrega conferida pelo Rafael:** Gmail 2/2 na caixa de entrada; bee1.com.br 1/1 na entrada; **Hotmail 2/2 no lixo eletrônico**. 5/5 entregues, 3 de 3 provedores, mas a Microsoft trata o remetente @gmail.com novo como suspeito.
- Duas senhas de app foram recusadas antes (535 BadCredentials: letra trocada na cópia). Para diagnosticar sem o Supabase: `node D:\Temp\balcao-provas\r5\smtp-login.mjs` (235 = aceito).
- Limite do Gmail pessoal: não há página oficial para conta pessoal; o Google publica 2.000/dia para Workspace e fontes de terceiros dão ~500/dia para conta pessoal (**hipótese**). O servidor respondeu `LIMITS MAILMAX=1000 RCPTMAX=100`. O teto do Balcão (`email_teto_dia`) deve ficar bem abaixo disso.
- **Limitação e saídas:** (1) na tela de cadastro e de recuperação, avisar "confira o lixo eletrônico" (barato, já); (2) com domínio próprio, trocar para Brevo/Resend com SPF/DKIM, o que deve tirar o Hotmail do lixo (decisão do Rafael, pode ter custo de domínio); (3) a reputação do remetente novo melhora com o uso (não garantido). Os modelos em português entram no L9 (os de prova eram os padrão, em inglês).

## Disparo do backup e aviso de prazo: APROVADO
- Repositório público descartável `rafadjek/balcao-r5-disparo` (ambiente protegido em repositório privado exige plano pago), com o mesmo gatilho e guarda do `backup.yml`, ambiente `backup` só para o ramo `producao`, sem segredo nenhum.
- Token fino do Rafael, só esse repositório, só Actions (leitura e escrita), **vencimento lido pela API** (cabeçalho `github-authentication-token-expiration`: 04/01/2027).
- `dispararBackup()` real do agendador: 204; em `producao` os jobs rodam e `prazos` falha de propósito; disparo na `main`: `backup`/`prazos` pulados pelo `if` e o job sem guarda **recusado pelo ambiente** ("Branch main is not allowed to deploy to backup"). O token deu 403 no repositório real e ao tentar escrever código.
- **E-mail de falha do GitHub ("Run failed") chegou no Gmail pessoal do Rafael** (o endereço da conta GitHub dele). É esse que recebe o aviso de prazo.
- Repositório de prova **arquivado** (apagar pede `gh auth refresh -s delete_repo`, que abre o navegador); o token fino vence sozinho em 04/01/2027 e pode ser apagado em github.com/settings/personal-access-tokens.

## Resultado
**R5 APROVADA COM LIMITAÇÃO REGISTRADA** (Hotmail no lixo eletrônico). Drive e disparo aprovados; teste de 8 dias do token do Drive e modelos de e-mail em português ficam para o L9. Com R0–R5 aprovadas, o L9 depende só das conferências dele e da decisão sobre o aviso do lixo eletrônico.
