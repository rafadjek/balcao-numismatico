# Identidade visual: Balcão (nome de trabalho)

## Direção atual (05/12/2026, decisão do Rafael): preto e dourado

Substitui a paleta e a tipografia mais abaixo (que ficam como histórico). Fonte única dos valores: `apps/web/src/estilo/tokens.css`; resumo no `DESIGN.md`.
- **Mundo:** o modelo do Rafael (`docs/layout-referencia/`): veludo preto, ouro, logo em círculo com aperto de mãos, cabeçalho com busca e câmera, barra de períodos (Império, República, Cruzeiro, Plano Real, Radar, Lotes), filtros à esquerda no computador, banner na home, cartões com foto grande, faixa de garantias no rodapé. Um tema só, escuro.
- **Cores:** fundo `#0b0a08`, superfície `#16130e`, texto `#f3ecdf` (secundário `#c2b79f`), ouro `#d9aa45` (botão principal, texto escuro `#15110a` sobre ele), ouro claro `#f0cd73` (foco e destaques), filete `#6b5428`. Verde `#1a7a43` só em "Falar com o vendedor" e na etiqueta Cédula; tijolo `#a3361f` na etiqueta Selo.
- **Fontes (no próprio site, WOFF2):** Cinzel na marca; Playfair Display nos títulos; Atkinson Hyperlegible Next no texto; Spline Sans Mono em códigos, preços e medidas.
- **Regras que continuam:** a foto é o produto; cor nunca é a única informação; foco visível; alvo de 44 px; nada de preço "justo" ou selo de garantia que o Balcão não dá.
- **M4:** catálogo do dia como "folheto" (sobrelinha em Cinzel, título centralizado, mesma grade da vitrine; impresso vira folha clara) e referência de preços em ouro claro com o rótulo "não é avaliação" logo abaixo.

Segue o molde `apoio\modelos-projeto\branding.md`. O eng-frontend segue à risca; o qa-revisor confere. Pareado com `docs/spec.md` (critérios A08, A42, A43).
Processo: a skill `impeccable` não existe como ferramenta nesta sessão; li `apoio\skills\impeccable\SKILL.md`, `reference\new-work.md` e `reference\craft-floor.md` e segui o fluxo. O launcher (`impeccable context`) e o sorteio de direções (`concept-seed`) **não rodaram** (sem shell neste agente). A direção abaixo foi derivada à mão do mundo do público. Sem PRODUCT.md/DESIGN.md no projeto: este arquivo é a única fonte visual. Ao implementar, o CTO deve rodar `impeccable init` e `document` para gerar os dois.

## Ponto de vista

**Contexto.** Colecionador no celular, em casa sob luz de lâmpada ou em feira sob luz do dia, comparando fotos de peças pequenas. Ele quer ver a peça (anverso, reverso, desgaste), confiar no que lê e falar com o vendedor sem ser enganado. A foto é o produto; a interface é a mesa onde ela está.

**Mundo de referência (não é o visual antigo).** A **cartela de papelão 2x2**: aquele quadrado de cartolina colorida com janela redonda, onde o colecionador escreve à caneta país, valor e ano. Cada cartela tem a cor do que guarda. Daí saem: a cor como código de tipo (moeda, cédula, selo, medalha), a legenda curta e objetiva sob a foto, a etiqueta de preço de papel amarelo, a janelinha como marca. Descartados de propósito: preto com dourado, veludo, brasões, selos de "garantia", emoji.

**Regra de ouro.** Foto grande, plana e sem moldura decorativa. Nada compete com a peça. Cor de marca só em barra de busca, botões, etiquetas e códigos de tipo.

## Paleta (hex)

Estratégia: **Restrita com uma faixa comprometida**: a barra superior da home e os botões carregam o azul; o resto é cinza frio neutro para as fotos (fundos escuros ou claros de foto funcionam sobre cinza médio). Cores de tipo são pequenas, sempre acompanhadas de texto.

| Papel | Cor | Uso | Contraste conferido |
|---|---|---|---|
| Primária (azul-cartela) | `#1F3AB5` | faixa de busca, botões principais, links | branco sobre ela 9,0:1 |
| Secundária (verde-cartela) | `#0E6B4D` | tipo Cédula, ações de confirmação, sucesso | branco 6,5:1 |
| Tijolo-cartela | `#A3361F` | tipo Selo | branco 6,8:1 |
| Etiqueta (amarelo) | `#F5C533` | etiqueta de preço e tipo Medalha/outros, sempre com texto `#12151C` | 11:1 |
| Fundo (bancada) | `#EDEFF2` | fundo da página | texto sobre ele 15,7:1 |
| Superfície | `#FFFFFF` | cartões, formulários, painéis | - |
| Tapete da foto | `#D9DCE1` | fundo atrás da foto (contain) | só fundo |
| Texto | `#12151C` | texto principal | 15,7:1 |
| Texto secundário | `#4A5160` | legendas, metadados | 6,9:1 no fundo |
| Linha decorativa | `#D3D8DF` | separadores | decorativa |
| Borda de campo | `#7F889A` | bordas de input, botão contorno | ≥ 3:1 sobre branco |
| Azul-cartela (tipo Moeda) | `#1F3AB5` | etiqueta de tipo Moeda | igual à primária |
| Aviso / pendente | texto `#8A5A00` sobre `#FFF3D1` | faixa "Em análise" | 5,4:1 |
| Erro / Sucesso | `#B42318` / `#0E6B4D` | mensagens (fundo claro `#FDECEA` / `#E5F4EC`) | erro 5,7:1; sucesso 5,7:1 |
| Fundo escuro (automático pelo sistema) | `#11141B`, superfície `#1A1F29`, texto `#ECEEF2`, primária `#8CA2FF` | `prefers-color-scheme: dark`; sem botão de alternar | primária sobre fundo 7,6:1 |

Cores de tipo: Moeda azul, Cédula verde, Selo tijolo, Medalha e outros amarelo. **Cor nunca é a única informação**: a etiqueta sempre diz o tipo por extenso. No tema escuro, `#0E6B4D`, `#A3361F` e `#B42318` não servem como texto, ícone, contorno ou foco sobre o fundo: usar variantes claras com 4,5:1 no texto e 3:1 nos demais (o verde tem só 2,8:1). Como preenchimento com texto branco, podem ser usadas. Os pares do tema claro listados acima e a primária escura foram conferidos por cálculo em 01/12/2026; revalidar a tela pronta com ferramenta.
Sem degradês, sem brilho, sem vidro.

## Tipografia

Hospedar as fontes no próprio site (WOFF2, subconjunto latino com acentos): evita pedir fonte a terceiros (privacidade e velocidade). Licença OFL a confirmar no download.
- Títulos: **Bricolage Grotesque**, peso 700. H1 `clamp(1.75rem, 6vw, 2.5rem)`; H2 1.375rem; H3 1.125rem. Linha 1.15, tracking 0, `text-wrap: balance`.
- Texto: **Atkinson Hyperlegible Next**, 400 e 600. Base 16 px no celular (17 px se couber), linha 1.5, medida máxima 70 caracteres. Pensada para leitura de baixa visão: serve a um público que lê detalhe de peça.
- Códigos e medidas (`#NUM-1042`, 9,00 g, 28 mm, anos): **Spline Sans Mono** 500, ou Atkinson com `font-variant-numeric: tabular-nums` se a mono pesar. Uso restrito a códigos e medidas, nunca a rótulo de interface.
- Reserva: pilha do sistema (`system-ui`). Proibido usar Inter, Space Grotesk, Playfair, Fraunces, Cormorant como voz principal.

## Hierarquia visual

1. **Home, primeira tela em 390 px (de cima para baixo):** barra fina com a marca (palavra "balcão" em minúsculas, com a janela redonda no "o") e entrada/conta; faixa azul com o campo de busca inteiro, largura total, 48 px de altura, e botão da câmera só quando a IA do M2 estiver ligada; linha de tipos (Moedas, Cédulas, Selos, Medalhas) como chips que quebram em duas linhas, sem rolagem lateral escondida; botão "Filtros (n)" que abre painel recolhível no próprio fluxo (não é janela por cima); **logo em seguida a grade de cartelas, 2 colunas**. Nenhum banner, nenhuma frase de efeito. Uma linha de apoio sob a busca: "Compre e venda entre colecionadores. A negociação é direta."
2. **Detalhe:** foto grande primeiro (anverso/reverso em abas, ampliar por toque), título, etiqueta de preço, tabela de medidas e estado ("informado pelo vendedor"), bloco do vendedor com dados reais, botão "Ver contato", "Denunciar" como ação secundária, aviso fixo: "O Balcão não recebe pagamento nem garante a negociação."
3. **Lote:** foto geral com pinos numerados e lista numerada das peças abaixo (a lista é a versão acessível dos pinos).
4. **Painel do vendedor:** lista dos meus anúncios com faixa de estado em destaque; botão "Anunciar" fixo embaixo no celular.
5. **Moderação (desktop primeiro):** duas colunas, fila à esquerda (idade do envio em destaque), anúncio à direita com fotos grandes, checklist e botões Aprovar/Recusar sempre visíveis.
- Espaçamento base 8 px (4 px para ajustes finos). Mais espaço acima do título do que abaixo. Cartelas separadas por 12 px no celular, 16 px a partir de 768 px. Grade: 2 colunas até 767 px, 3 até 1199, 4 depois; conteúdo máximo 1200 px.
- Rodapé: Termos, Privacidade, Regras de anúncio, "Como funciona". Sem ícones de "garantia".

## Componentes

- **Cartela (card de anúncio):** foto 1:1 sobre tapete `#D9DCE1`, `object-fit: contain`, raio 4 px; abaixo, legenda em até 2 linhas (`line-clamp: 2`, `min-width: 0`, `overflow-wrap: anywhere` para não vazar); linha com etiqueta de tipo (texto + cor), etiqueta de preço (amarela, texto escuro, cantos 2 px), UF. Anúncio de réplica leva etiqueta "Réplica". Sem coração com contador, sem estrelas na grade, sem número de visualizações. Favoritar é um botão de ícone (44 px) no canto da foto com nome acessível.
- **Bordas:** raio 4 px (cartela, campos, botões); 999 px só em chips. Linha de 1 px `#D3D8DF`.
- **Sombras:** nenhuma em repouso. Um deslocamento suave (0 2 px 8 px, 12%) só no que flutua (menu aberto).
- **Botões:** primário preenchido azul, texto branco, 48 px de altura; secundário contorno 2 px azul; perigo contorno tijolo. Estados: hover escurece 8%; foco anel 3 px com 2 px de afastamento: `#1F3AB5` no tema claro e `#8CA2FF` no escuro (o azul escuro tem só 2,0:1 sobre `#11141B`); sobre a faixa azul, anel branco; desabilitado cinza com texto explicando o motivo; carregando mostra texto ("Enviando...") e bloqueia segundo clique.
- **Campos:** rótulo sempre visível acima, ajuda abaixo, erro ligado ao campo com texto e ícone, `inputmode` correto (peso decimal, preço numérico), câmera direta no upload de foto no celular.
- **Faixas de estado do anúncio** (texto + ícone + cor, nunca só cor): Rascunho (cinza), Em análise (âmbar), Ativo (verde), Recusado (vermelho, mostra o motivo), Pausado (cinza escuro), Vendida (azul escuro, foto continua colorida), Removido.
- **Selo de canal (admin):** pílula com ícone e texto: Ok, Degradado, Fora do ar, Desligado, Aguardando credencial; mostra última checagem e último erro curto.
- **Densidade:** confortável no site público e no vendedor; compacta só na moderação.
- **Ícones:** Lucide, traço 1.75 px, 24 px, um só conjunto. **Sem emoji** na interface, nos e-mails e nas mensagens do robô (usar texto).
- **Navegação no celular:** barra inferior com Explorar, Anunciar, Alertas (a partir do M3; antes, Favoritos), Conta; 56 px; respeita a área segura do aparelho. Barra de busca fixa ao rolar, sem cobrir o foco do teclado (WCAG 2.2 2.4.11).
- **Movimento:** um só momento autoral: ao abrir o detalhe, a foto cresce da cartela para a página (180 ms, ease-out exponencial). Painel de filtros abre em 150 ms. Tudo some com `prefers-reduced-motion`. Sem efeitos decorativos.
- **Elementos nativos do navegador temados:** cor de seleção de texto (azul claro), cursor do campo azul, barra de rolagem fina cinza, `accent-color` azul nos checkboxes, sublinhado de link com afastamento de 2 px.

## Estados de tela (obrigatórios; critério A43)

| Estado | Visual | Texto (exemplos) |
|---|---|---|
| Carregando | Cartelas-esqueleto: quadrado `#D9DCE1` com janelinha redonda clara e duas linhas cinza; sem círculo girando; após 8 s aparece texto | "Buscando peças..." / após 8 s: "Está demorando mais que o normal. Continuamos tentando." |
| Vazio (busca) | Cartela vazia desenhada em traço, sem ilustração fofa | "Nenhuma peça com esses filtros." Botões: "Limpar filtros" e, no M3, "Avisar quando aparecer" |
| Vazio (meus anúncios) | Idem | "Você ainda não anunciou nada. Comece pela frente e pelo verso da peça." [Anunciar uma peça] |
| Vazio (favoritos) | Idem | "Nada guardado ainda. Toque no coração de uma peça para guardar." |
| Erro de rede | Faixa vermelha clara no topo da lista, mantém o que já estava na tela | "Não deu para carregar. Sua busca continua aqui." [Tentar de novo] |
| Erro de campo | Texto vermelho com ícone sob o campo, foco vai ao primeiro erro | "Falta o verso da peça. Adicione a segunda foto." |
| Pendente | Faixa âmbar no topo do anúncio e na lista do vendedor | "Em análise desde 02/12 às 14:10. Ainda não aparece no site." |
| Recusado | Faixa vermelha com motivo e dois botões | "Recusado: faltou o verso da peça. [Corrigir e reenviar] [Contestar]" |
| Pausado | Faixa cinza | "Pausado. Ninguém vê este anúncio. [Reativar]" |
| Vendida | Faixa azul escura sobre o detalhe; sai da lista | "Vendida em 04/12." |
| Canal fora (IA) | Aviso inline no formulário, o formulário segue | "A identificação por foto está fora do ar. Preencha à mão, leva uns 2 minutos." |
| Cota/limite | Aviso com o limite e quando volta | "Você chegou ao limite de hoje. Volta amanhã." |
| Sem permissão / 404 | Página simples com caminho de volta | "Esta página não existe ou não está disponível." |
| Manutenção/banco pausado | Página estática | "Estamos em manutenção rápida. Voltamos já." |

## Mobile e acessibilidade (referência para A08 e A42)

- Larguras de captura obrigatórias: 360, 390, 768, 1280. Zero rolagem horizontal; legendas nunca vazam da cartela; busca nunca cortada; anúncios antes dos filtros.
- Alvos de toque 44 px (mínimo absoluto 24 px). Espaço entre alvos adjacentes 8 px.
- Foco visível em tudo; ordem de tabulação igual à visual; "pular para o conteúdo". Barra fixa não pode tampar o campo em foco.
- Cada foto tem texto alternativo ("Anverso, 1 Real 2005, prata"); fotos decorativas não existem. Pinos de lote têm lista equivalente.
- Formulários longos em etapas (Fotos, Peça, Preço, Revisar) com progresso em texto ("Etapa 2 de 4"); dados já informados não são pedidos de novo (WCAG 3.3.7); login permite colar senha e não usa teste cognitivo (3.3.8).
- Contraste mínimo 4,5:1 para texto; 3:1 para bordas de campo, ícones e foco.
- Dados de demonstração só em desenvolvimento e com a etiqueta "Demonstração" na cartela; nunca em produção (A09).

## Tom de voz

- Tratamento: **você**. Direto, de colecionador para colecionador, sem exagero e sem pressa artificial. Nada de "imperdível", "oportunidade única", "garimpo". Palavras da casa: peça, anúncio, lote, vendedor, interessado.
- Honestidade antes de simpatia: o que a plataforma não faz é dito em frase curta e fixa ("não recebe pagamento", "não garante a negociação", "a IA só sugere").
- Mensagem de erro diz o problema e a saída: "O arquivo tem 12 MB. O limite é 8 MB. Tire a foto de novo ou reduza o tamanho."
- Botão de ação com verbo: "Enviar para análise", "Ver contato", "Marcar como vendida", "Denunciar", "Excluir minha conta".
- Robô do WhatsApp: frases curtas, sem emoji, menu numerado ("1) Buscar 2) Anunciar 3) Meus anúncios"), sempre dizendo como sair ("Para parar, responda SAIR").
- Estado vazio: diz o que fazer, não consola. Nunca culpar o usuário.

## Marca

- Nome: **Balcão** (hipótese de trabalho; checar disponibilidade e registro antes do lançamento; não usar nenhum elemento da loja do Rafael).
- Logotipo: só tipográfico, "balcão" em Bricolage 700 minúsculo, azul-cartela, com a janela redonda no lugar do miolo do "o" (círculo vazado mostrando o fundo). Sem moeda dourada, sem mãos apertadas. Versão de 24 px legível no cabeçalho; ícone do aplicativo: quadrado azul com a janela redonda.
- Imagem de compartilhamento (og:image): a foto real da primeira peça sobre o tapete cinza, com a marca pequena no canto. Nunca telefone nem nome completo.

## Checklist de aceite visual (para o qa-revisor)

- [ ] Capturas em 360, 390, 768 e 1280 olhadas e corrigidas; sem rolagem lateral; anúncios antes dos filtros.
- [ ] Nenhum degradê, brilho, vidro, emoji, selo de "garantia"; nenhuma barra colorida lateral em card.
- [ ] Fontes servidas pelo próprio site; fonte principal fora da lista proibida.
- [ ] Todos os estados da tabela existem e foram capturados.
- [ ] Cores de tipo sempre com texto; contrastes revalidados com ferramenta.
- [ ] axe sem violação séria; teclado completo; foco visível; movimento reduzido respeitado.
