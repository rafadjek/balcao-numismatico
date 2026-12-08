# Como o Balcão pode se pagar (estudo, 07/12/2026)

Estudo para o Rafael decidir. **Decisões dele na seção 0.** Nada é cobrado; só a página /planos (lista de espera) e o aviso de uso estão no código (migração 0490). Valores são **propostas**; preços de terceiros marcados [RESUMO] vieram de busca, não de tabela oficial.

## 0. Decidido pelo Rafael (entrevista de 07/12/2026)
- **Formas de cobrar:** só **plano para vendedor** e **Radar na hora** (comprador). Destaque avulso, patrocínio e apoio ficaram de fora.
- **Grátis:** até **10 anúncios no ar** ao mesmo tempo.
- **Plano do vendedor:** **um plano só**, simples ("o pessoal do ramo é mais velho"). Preço posto na página: **R$ 19,90/mês** (até 100 peças, prioridade no Facebook e na vitrine de domingo, IA para 30 anúncios/dia). Ele não escolheu valor; R$ 19,90 veio da skill `pricing` (preço muito baixo atrai quem nunca pagaria) e cabe na frase "menos de uma moeda de R$ 1 por dia". Trocar: `apps/web/src/paginas/Planos.tsx`.
- **Radar na hora:** **R$ 4,90/mês**, separado.
- **Quando:** grátis até o gatilho (500 contas ou espaço grátis perto do fim), **sem "membro fundador"**; aviso 30 dias antes.
- **Receber:** **Mercado Pago automático** (Pix e cartão, renovação mensal). Ainda não integrado.
- **Aviso de uso:** pelo **WhatsApp do robô**, para o número ligado à conta admin (50/70/90%).
- **Página:** no ar já, **com lista de espera** (/planos, link no rodapé).
- **Promessas feitas na página (manter ao ligar a cobrança):** nada é apagado (acima de 10, os anúncios ficam pausados e a pessoa escolhe quais ficam no ar); 7 dias de arrependimento com devolução total; cancela quando quiser, vale até o fim do mês pago; o Balcão continua sem receber o pagamento das peças.

## 1. Quanto precisa entrar

| Fase | O que muda | Custo/mês (hipótese, US$ 1 ≈ R$ 5,50) |
|---|---|---|
| Hoje (11 anúncios, 4 contas) | nada | R$ 0 |
| ~3 mil anúncios no ar | fotos no Cloudflare R2 (cartão cadastrado) | R$ 0 a 5 |
| ~4 mil anúncios/dia (20 grupos + 200 vendedores) | R2 + Workers pago + IA paga + Supabase Pro | ~R$ 300 |

**Meta:** cobrir ~R$ 300/mês com folga, sem afastar quem traz anúncios (os anúncios são o que atrai comprador).

## 2. O que NÃO cobrar (e por quê)

- **Comissão por venda:** a venda acontece fora do site (contato direto, Pix entre as partes). Não há como cobrar nem conferir.
- **Cadastro ou anúncio básico:** é o que faz o site encher. Cobrar na porta mata o crescimento.
- **Entrada de grupos do WhatsApp:** os grupos trazem oferta; quem administra o grupo tem que querer o robô lá.

## 3. Formas de cobrar (do que mais rende para o que menos rende)

**A. Planos para vendedor (assinatura mensal).** O grátis continua bom; o pago tira limites e dá alcance.
- Grátis: até 10 anúncios no ar, IA por foto 3/dia, até 6 fotos por anúncio.
- **Colecionador, R$ 9,90/mês:** 50 anúncios, IA 10/dia, 8 fotos, anunciar pelo robô do WhatsApp.
- **Loja, R$ 29,90/mês:** 300 anúncios, IA 50/dia, página própria da loja, selo "Loja", prioridade no Facebook e na vitrine de domingo.
- Referência: OLX Pro em Portugal vai de 15 € a 60 €/mês [RESUMO]; não achei os valores da OLX Brasil.

**B. Destaque avulso (por anúncio, sem assinatura).**
- Subir para o topo hoje: R$ 0,99.
- Destaque 7 dias (topo da busca e moldura dourada): R$ 2,90.
- Vitrine (post garantido na página do Facebook + vitrine de domingo): R$ 4,90.
- Referência: destaques avulsos da OLX Portugal entre 0,49 € e 9,99 € [RESUMO].

**C. Comprador "Radar Premium", R$ 4,90/mês.** Alerta na hora pelo WhatsApp (grátis: resumo 1x por dia), Radar de garimpo 24 h antes de todo mundo, Termômetro com histórico completo. Quem revende moeda paga para chegar primeiro.

**D. Patrocínio do catálogo do dia.** Uma loja ou leiloeiro numismático aparece no catálogo do dia e no rodapé: R$ 50 a 150/mês por espaço (hipótese, depende do público).

**E. Apoiador voluntário.** Pix de qualquer valor, selo "Apoiador" no perfil. Rende pouco, mas cria vínculo.

**F. Afiliados de acessórios** (lupas, cápsulas, álbuns, catálogos) na página "Como cuidar da coleção". Comissão pequena; só complemento. Sem ligação com a MundoMoedas.

## 4. Conta de equilíbrio (hipótese)

Com 200 vendedores ativos: 20 no Colecionador (R$ 198) + 5 Lojas (R$ 150) + 30 destaques/mês (R$ 87) + 10 Radar Premium (R$ 49) = **~R$ 480/mês**, acima dos ~R$ 300 do custo cheio.

## 5. Quando começar a cobrar

- **Lançamento grátis** até um gatilho: 500 contas **ou** fotos/banco passando de 70% do gratuito (o aviso automático conta isso).
- ~~Membro fundador~~ (descartado pelo Rafael em 07/12/2026).
- Avisar com 30 dias de antecedência (Termos novos e aceite, como já existe).

## 6. Como receber

1. **Fase 1, Pix manual:** chave Pix na página do plano; o admin confere e ativa o plano no painel. Sem taxa e sem integração, bom para os primeiros 50 pagantes.
2. **Fase 2, automático:** Mercado Pago (Pix e cartão, assinatura). O blog do Mercado Pago diz que o Pix Automático não tem taxa [RESUMO]; a Efí cobra R$ 3,50 por Pix Automático [RESUMO]; o Asaas oferece só para empresa [RESUMO]. Conferir na página de preços antes de escolher.

## 7. Cuidados antes de cobrar (não sei / a confirmar)

- **Servidor público:** o estatuto pode proibir exercer comércio ou gerir empresa (no federal, Lei 8.112, art. 117, X). Confirmar com RH ou contador qual regra vale no caso do Rafael e qual o formato certo para receber (pessoa física com carnê-leão, empresa em nome de outra pessoa da família etc.).
- **Código de Defesa do Consumidor:** compra pela internet tem 7 dias de arrependimento (art. 49); a página de planos precisa dizer como cancelar e devolver.
- **Termos e Política:** nova versão com preços, renovação, cancelamento e o que acontece com os anúncios ao sair do plano pago (ficam pausados, nunca apagados).
- **Nota fiscal:** depende do formato escolhido acima.
