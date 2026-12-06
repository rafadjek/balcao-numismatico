---
name: Balcão Numismático
description: Classificado de numismática no mundo do modelo do Rafael (05/12/2026): veludo preto e ouro, logo em círculo, a peça brilha sobre o fundo escuro. Um tema só, escuro.
colors:
  fundo: "#0b0a08"
  superficie: "#16130e"
  superficie-2: "#201b13"
  tapete-da-foto: "#1d1913"
  texto: "#f3ecdf"
  texto-2: "#c2b79f"
  linha: "#3a3122"
  linha-ouro: "#6b5428"
  borda-de-campo: "#9a8a68"
  ouro: "#d9aa45"
  ouro-claro: "#f0cd73"
  ouro-escuro: "#a97f26"
  primaria: "#d9aa45"
  primaria-hover: "#ebbf5c"
  sobre-primaria: "#15110a"
  primaria-texto: "#e9c063"
  foco: "#f0cd73"
  verde: "#1a7a43"
  verde-hover: "#146236"
  tijolo: "#a3361f"
  erro-texto: "#ff8d82"
  erro-fundo: "#3a1a16"
  sucesso-texto: "#5cd08f"
  sucesso-fundo: "#12291c"
  aviso-texto: "#f2c46b"
  aviso-fundo: "#2e2410"
typography:
  marca:
    fontFamily: "Cinzel, Playfair Display, Georgia, serif"
    fontWeight: 700
  titulo:
    fontFamily: "Playfair Display, Georgia, serif"
    fontSize: "clamp(1.75rem, 6vw, 2.5rem)"
    fontWeight: 700
    lineHeight: 1.15
  texto:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  codigo:
    fontFamily: "Spline Sans Mono, ui-monospace, monospace"
    fontSize: "0.9375em"
    fontWeight: 500
rounded:
  controle: "6px"
  etiqueta: "4px"
  chip: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "48px"
components:
  botao-primario:
    backgroundColor: "{colors.primaria}"
    textColor: "{colors.sobre-primaria}"
    rounded: "{rounded.controle}"
    height: "48px"
  botao-primario-hover:
    backgroundColor: "{colors.primaria-hover}"
  botao-falar-com-vendedor:
    backgroundColor: "{colors.verde}"
    textColor: "#ffffff"
  etiqueta-preco:
    textColor: "{colors.ouro-claro}"
  cartela:
    backgroundColor: "{colors.superficie}"
    borderColor: "{colors.linha-ouro}"
    rounded: "{rounded.controle}"
---

> **Atualizado em 06/12/2026:** o visual em produção é o preto e dourado do modelo do Rafael (tokens em `apps/web/src/estilo/tokens.css`). O texto abaixo descreve a direção antiga (cartela 2x2 em azul) e vale só como histórico de decisões de acessibilidade e componentes.

# Design System: Balcão

Fonte de decisão: `docs/branding.md` (vinculante). Este arquivo registra como ela foi aplicada em código (`apps/web/src/estilo/tokens.css`, `base.css`, `componentes.css`, `apps/web/src/ui/*`) em 01/12/2026, fluxo `document` do impeccable em modo scan, com o prosa derivada do branding (as perguntas de linguagem qualitativa não puderam ser feitas ao usuário; as respostas vêm do branding já aprovado).

## Overview

**North Star: "A cartela na bancada."** O colecionador vê a peça sobre uma mesa neutra; a interface é o papelão da cartela: legenda curta, código à caneta, etiqueta de preço de papel. Modo Operate: escaneabilidade, previsibilidade e a foto acima de tudo. Cor de marca só em barra de busca, botões, etiquetas e códigos de tipo. Anti-referências: preto com dourado, veludo, brasão, selo de garantia, degradê, vidro, brilho, emoji, hero de marketing.

## Colors

Estratégia: restrita, com uma faixa comprometida (a faixa de busca azul). O resto é cinza frio neutro para as fotos.
- **Azul-cartela `#1F3AB5`**: botões, faixa de busca, marca, tipo Moeda. Branco sobre ele 9,0:1.
- **Verde-cartela `#0E6B4D`** (Cédula, sucesso), **Tijolo-cartela `#A3361F`** (Selo, perigo), **Etiqueta amarela `#F5C533`** (preço, Medalha e Outros, sempre texto `#12151C`).
- **Bancada `#EDEFF2`** fundo; **Superfície `#FFFFFF`**; **Tapete `#D9DCE1`** atrás da foto.
- Texto `#12151C`; secundário `#4A5160` (6,9:1 na bancada); borda de campo `#7F889A` (3,6:1 sobre branco).
- **Tema escuro automático** (`prefers-color-scheme`, sem botão): fundo `#11141B`, superfície `#1A1F29`, texto `#ECEEF2`, primária `#8CA2FF` (botão preenchido leva texto `#11141B`). Verde, tijolo e erro não servem como texto no escuro: usar `#4CC49A`, `#FF8F78`, `#FF8D82` (todos 7,4:1 ou mais sobre a superfície), conferidos por cálculo. Secundário `#A9B1C0`, borda de campo `#8B95A8`. Como preenchimento com texto branco, as cores de tipo continuam as do claro.
- Cor nunca é a única informação: tipo e estado sempre por extenso, com ícone.

## Typography

Fontes servidas pelo próprio site (WOFF2, subconjunto latino, OFL; ver `apps/web/public/fontes/LICENCAS.txt`).
- **Bricolage Grotesque 700**: títulos e a marca. H1 `clamp(1.75rem, 6vw, 2.5rem)`, H2 1.375rem, H3 1.125rem, linha 1.15, `text-wrap: balance`.
- **Atkinson Hyperlegible Next 400/600**: texto, 16 px, linha 1.5, medida até 70 caracteres, desenhada para baixa visão. O zero cortado é característica da fonte.
- **Spline Sans Mono 500**: só códigos (`#NUM-1042`) e medidas (9,00 g, 28 mm), nunca rótulo de interface.
- Reserva: `system-ui`. Proibidos como voz principal: Inter, Space Grotesk, Playfair, Fraunces, Cormorant.

## Layout

Base 8 px (4 px em ajuste fino). Conteúdo até 1200 px, margem lateral de 16 px. Grade de cartelas: 2 colunas até 767 px, 3 até 1199, 4 depois; vão de 12 px no celular e 16 px de 768 em diante. Alvos de 44 px (controles 48 px); 8 px entre alvos. Barra inferior de 56 px no celular (Explorar, Anunciar, Favoritos, Conta) respeitando a área segura; `scroll-padding-bottom` evita que ela cubra o foco. Anúncios antes dos filtros. Zero rolagem horizontal em 360, 390, 768 e 1280.

## Elevation & Depth

Plana. Nenhuma sombra em repouso; separação por linha de 1 px (`#D3D8DF`) e por tom (bancada, superfície, tapete). Só o que flutua (menu aberto) leva `0 2px 8px` a 12%. Sem degradê, sem vidro.

## Shapes

Raio 4 px (cartela, campos, botões, faixas); 2 px em etiquetas; 999 px só em chips e selos de canal. A etiqueta de preço é papel amarelo com o canto da amarra cortado (clip-path de 8 px). A marca é "balcão" em minúsculas com a janela redonda da cartela (círculo vazado) no lugar do último "o". Estado vazio: cartela desenhada só em traço, com a janela redonda e duas linhas de escrever, borda tracejada.

## Components

- **Botão** (`ui/Botao.tsx`): primário preenchido azul; secundário contorno de 2 px azul; perigo contorno tijolo. Hover escurece 8%. Desabilitado usa `aria-disabled`, fica cinza e mostra o motivo escrito ao lado; carregando troca o texto ("Enviando…") e bloqueia o segundo clique. Foco: anel de 3 px com afastamento de 2 px, azul no claro, `#8CA2FF` no escuro, branco sobre a faixa azul.
- **Campo** (`ui/Campo.tsx`): rótulo sempre visível acima, ajuda abaixo, erro com ícone e texto ligado por `aria-describedby` e `aria-invalid`, região `aria-live`. Passa `inputMode`, `autoComplete`, `name`.
- **Cartela** (`ui/Cartela.tsx`): foto 1:1 sobre o tapete, `object-fit: contain`; legenda em 2 linhas (`line-clamp`, `min-width: 0`, `overflow-wrap: anywhere`); linha de código em mono; etiqueta de tipo, de preço e UF; "Réplica" quando for o caso; favorito é botão de 44 px com nome acessível; sem contador, sem estrelas. O cartão inteiro é o link. "Demonstração" na cartela só em desenvolvimento.
- **Faixa de estado** (`ui/Faixas.tsx`): Rascunho, Em análise, Ativo, Recusado, Pausado, Vendida, Removido, cada uma com ícone, texto e cor. `Aviso` cobre erro de rede, cota e canal fora.
- **Selo de canal** (`ui/SeloCanal.tsx`): pílula com ícone e texto, última checagem e último erro. "Sem dado" nunca vira verde.
- **Carregando** (`ui/Carregando.tsx`): cartelas-esqueleto (quadrado do tapete com janela redonda e duas linhas), sem círculo girando; após 8 s o texto avisa que está demorando. **Estado vazio** (`ui/EstadoVazio.tsx`).
- **Casca** (`ui/Casca.tsx`): cabeçalho com marca, navegação e "Entrar"; faixa de busca azul (altura 48 px, só onde há busca); rodapé; barra inferior; "pular para o conteúdo"; foco vai ao conteúdo em troca de tela.
- **Ícones**: um só conjunto no estilo Lucide, traço 1,75 px, 24 px, desenhados em `ui/Icone.tsx`. Sem emoji.
- **Movimento**: transições de 120 ms só em cor; o esqueleto respira em opacidade; tudo some com `prefers-reduced-motion`. O momento autoral (foto cresce da cartela para o detalhe, 180 ms) entra com a tela de detalhe.
- **Superfícies do navegador temadas**: seleção de texto, cursor do campo, barra de rolagem fina, `accent-color`, sublinhado de link com afastamento de 2 px, `color-scheme: light dark`.

## Do's and Don'ts

Faça: foto grande e plana; texto de ação com verbo; erro que diz o problema e a saída; tratamento "você"; todo estado (vazio, erro, carregando, pendente, recusado, pausado, vendida) com texto.
Não faça: preto com dourado, degradê, vidro, emoji, selo de garantia, borda colorida lateral em cartão, cartão dentro de cartão, kicker acima de título, "imperdível" e "garimpo", dado de demonstração em produção, fonte de terceiros, estilo ou script inline (CSP do BFF).
