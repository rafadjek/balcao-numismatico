# Layout final e próximos marcos (combinado com o Rafael em 05/12/2026, noite)

Arquivos: `modelo-layout.jpg` (modelo de tela que ele mandou) e `logo.jpg` (logo em círculo preto). Recortar o logo e as imagens do banner (palácio, veludo verde, moedas) deste modelo.

## Pedido
"Não esqueça de todas as ferramentas que pedi; esquece a revisão jurídica, quero tudo funcionando como pedi no início do projeto." Ordem: (1) layout final em todas as telas (skill impeccable, capturas em celular e computador conferidas), (2) M3 completo, (3) M4 completo. Trabalhar sozinho a noite toda; cada parte com testes, qa-revisor e publicação.

## Visual: seguir o modelo
Preto e dourado, logo, cabeçalho com busca + câmera (busca por foto), barra de períodos, filtros à esquerda, banner, cartões com foto grande, faixa de garantias no rodapé.

## Trocas obrigatórias (proibidas pela spec, A10 e R8/R9). Rafael recebeu a tabela; sem objeção = seguir
| No modelo | Vira |
|---|---|
| Carrinho | Botão **Anunciar** e **sino de alertas** |
| "ou 12x de R$..." | Só o preço ou "a combinar" |
| Visualizações e curtidas | Saem; fica só o coração de favoritar (privado) |
| "Tesouro IA: possível sobredata", "Radar de Garimpo: achados incríveis" | **Radar** = alertas do usuário ("me avise quando aparecer") |
| "Lotes para revenda com preço especial" | **Lotes** (preço por peça, R7) |
| Compra segura / Entrega com rastreamento / Avaliação por numismatas | Anúncios moderados / Negociação direta com o vendedor / Denúncia e bloqueio / Alertas no WhatsApp |
| "Conheça nossa loja" | Anunciar grátis / Como funciona |
| "Falar no WhatsApp" | Fica: revela o contato (login + limite, como hoje) |
| Medalhas numeradas 1, 2, 3 nos cartões | Saem (não há ranking) |
| Períodos com datas erradas | Império 1822–1889, República (réis) 1889–1942, Cruzeiro 1942–1967, Plano Real 1994–hoje (filtro por ano) |

## Robô do WhatsApp (M3): Google Cloud
- Conta Google **pessoal** do Rafael (a dedicada fica sem cartão por causa da cota grátis do Gemini).
- gcloud 594 em `D:\Arquivos de Programas\google-cloud-sdk`; configuração e login em `D:\Cache\gcloud` (variável de usuário `CLOUDSDK_CONFIG`). Login feito.
- Faturamento "Balcao robo" ativo (pré-pagamento de R$ 170 feito: vira saldo, volta se fechar a conta). Projeto `balcao-robo-8698`, APIs compute e billingbudgets ligadas. Orçamento "Alerta R$1" (avisos em 1%, 50% e 100%).
- Falta: VM e2-micro no nível gratuito (us-central1, us-west1 ou us-east1; disco padrão 30 GB), travas para ficar no gratuito (só 1 VM, sem IP estático pago, egress ≤ 1 GB/mês), robô com reinício automático.
- Com o Rafael (de manhã): QR do WhatsApp com o celular do chip exclusivo; login no Facebook para o token da página (M4). Passos clique a clique.
- Depois do robô no ar, propor (uma por conversa): coletas do Bate Ofertas que hoje rodam no PC e a atualização horária da Busca 3D do Telegram.
