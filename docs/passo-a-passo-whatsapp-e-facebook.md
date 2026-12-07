# Passo a passo da manhã: WhatsApp do robô e página do Facebook

Feito junto com o Claude. Ele abre cada página no seu navegador, grava os arquivos e publica. Você só clica e lê o celular.
Tudo é gratuito. Nenhum desses dados vai para o GitHub: os arquivos ficam em `D:\Backups\balcao\producao`.

## Parte 1: WhatsApp do robô (uns 10 minutos)

Você precisa de: o celular com o **chip exclusivo do Balcão** (nada de conversas pessoais nele), com o WhatsApp instalado e funcionando.

1. **Número do chip.** Diga ao Claude o número com DDD (exemplo: 61 99999-0000). Ele grava em `whatsapp-numero.txt` e publica o site de novo. Isso faz aparecer o botão "Abrir o WhatsApp e enviar" na Conta das pessoas.
2. **Entre no site** como administrador: https://balcao-numismatico.pages.dev/admin
3. Desça até o cartão **WhatsApp do robô**. Deve aparecer "O robô está esperando a leitura do QR pelo celular do chip".
4. Toque em **Mostrar QR**. O site pede a sua senha: digite e confirme. Aparece um quadrado preto e branco.
5. No **celular do chip**: abra o WhatsApp, toque nos **três pontinhos** (Android) ou em **Configurações** (iPhone), depois **Dispositivos conectados**, depois **Conectar dispositivo**. Aponte a câmera para o QR da tela.
   - Se o QR vencer (ele troca a cada minuto), toque em **Mostrar QR** de novo.
   - O WhatsApp pode pedir a digital ou o PIN do celular: é normal.
6. Toque em **Atualizar** no cartão. Deve aparecer "Celular conectado. O robô está recebendo e enviando."
7. Toque em **Confirmar chip exclusivo** e digite a senha. Isso fica registrado: o robô só envia com essa confirmação.
8. Suba até **Canais** e ligue o **WhatsApp**. Pronto.
9. **Teste:** do seu celular pessoal, mande "oi" para o número do chip. O robô responde com o menu em alguns segundos.

Se der diferente: "O WhatsApp bloqueou este número" = o chip foi banido (comum em chip novo que manda muita mensagem). Não insista; fale com o Claude.

## Parte 2: página do Facebook (uns 20 minutos)

A Meta tirou a publicação automática em grupos (2024). O site publica na **página do Balcão**; para o grupo, você cola o texto pronto do **Catálogo do dia** (no /admin, botão **Copiar o texto**).

1. **Criar a página** (se ainda não existir): https://www.facebook.com/pages/create
   - Nome: **Balcão Numismático**. Categoria: **Site de compras e vendas** (ou "Colecionáveis"). Toque em **Criar página**. Pode pular foto e convites.
2. **Criar o app da Meta** (é só a "chave" para o site publicar; não tem custo):
   - Abra https://developers.facebook.com/apps e toque em **Criar app**.
   - Se pedir para virar desenvolvedor, aceite os termos (pode pedir para confirmar o celular por SMS).
   - Caso de uso: **Outro**, depois tipo **Empresa**. Nome do app: **Balcão Publicador**. Toque em **Criar app** (pode pedir a senha do Facebook).
3. **Gerar o token da página**: abra https://developers.facebook.com/tools/explorer
   - À direita, em **App da Meta**, escolha **Balcão Publicador**.
   - Em **Usuário ou página**, escolha **Obter token de acesso da página**. Na janela, marque a página **Balcão Numismático** e confirme.
   - Em **Permissões**, adicione **pages_manage_posts**, **pages_read_engagement** e **pages_show_list**. Toque em **Generate Access Token** e confirme.
   - **Desde 07/12/2026 (respostas a comentários):** primeiro, no painel do app (developers.facebook.com/apps > Balcão Publicador > **Casos de uso** > **Gerenciar tudo na sua Página** > **Personalizar**), toque em **Adicionar** em pages_read_user_content e pages_manage_engagement (sem isso elas nem aparecem no Explorador). Ao gerar o token com elas, a Meta acrescenta as permissões ao token da página que já está guardado (conferido em 07/12: não precisou trocar o token). Depois, adicione também **pages_read_user_content** (ler os comentários), **pages_manage_engagement** (responder no comentário) e **pages_messaging** (responder no privado). Sem elas, o site publica normalmente, mas não responde a quem comenta "quero" (o /admin mostra "o token não pode ler comentários"). A resposta no privado para quem não é administrador da página pode exigir a **Revisão do app** da Meta (hipótese): enquanto isso, o robô responde no próprio comentário, com o link.
4. O Claude faz o resto: troca o token por um de **longa duração** (o da página não vence enquanto você for administrador), confere que é da página certa, grava `facebook-pagina-id.txt` e `facebook-token.txt` e publica o site.
5. No /admin, cartão **Página do Facebook**: toque em **Verificar a página** e digite a senha. Deve aparecer "Página conferida: Balcão Numismático".
   - Se aparecer "O token é de outra página ou de um perfil pessoal", repita o passo 3 escolhendo a **página**, não o seu perfil.
6. Em **Canais**, ligue o **Facebook**. A partir daí, cada anúncio aprovado de quem autorizou (Conta > Divulgação no Facebook) vai para a página com **todas as fotos**, no máximo 10 por hora. Vendido, pausado ou removido sai sozinho. Aos **domingos, das 10h às 21h**, sai a **vitrine da semana** (até 10 destaques, lotes primeiro, só com 3 peças ou mais); ela é retirada quando uma das peças sai ou depois de 7 dias. Quem comentar pedindo a peça ("quero", "qual o valor?", "ainda tem?") recebe o link uma vez por post a cada 24 h, no máximo 30 respostas por hora.

**Hipótese a confirmar no teste:** o app fica no modo "Desenvolvimento". Se os posts aparecerem só para você, o Claude mostra como passar o app para o modo **Ao vivo** (pede a política de privacidade do site, que já existe).

## Riscos e cuidados

- Quem ler o QR controla o WhatsApp do robô: só mostre para conectar o celular do chip.
- O token do Facebook publica em nome da página: nunca mande por e-mail ou mensagem. Ele só fica no arquivo do backup e no servidor.
- O WhatsApp pode bloquear um chip novo que envia demais. Os tetos (60 por hora, 250 por dia, intervalo de 4 a 8 segundos) já protegem; comece com poucos contatos.
