# Product

<!-- impeccable:product-schema 1 -->

Origem: gerado em 01/12/2026 pelo fluxo `init` da skill impeccable (launcher `impeccable context` rodou e pediu escolha do app; app escolhido: `apps/web`). A entrevista com o usuário não pôde ser feita neste agente (sem ferramenta de pergunta). Todos os fatos abaixo vêm de `docs/spec.md`, `docs/plano-tecnico.md` e `docs/branding.md`, já aprovados pelo CEO; o que é inferência está marcado "(inferido)".

## Platform

web

## Stack

SPA em Vite + React 19 (decisão do plano técnico, seção 2). Servida pelo BFF (Hono em Cloudflare Workers) na mesma origem, com CSP restritiva (sem script ou estilo inline, sem fonte de terceiros). Fontes próprias em `apps/web/public/fontes`. CSS próprio com variáveis; nenhuma biblioteca de componentes.

## Users

Colecionadores de moedas, cédulas, selos e medalhas no Brasil, que compram e vendem entre si (a conta é única: toda pessoa é comprador e vendedor). Usam sobretudo o celular, em casa sob luz de lâmpada ou em feira sob luz do dia, comparando fotos de peças pequenas (anverso, reverso, desgaste). Muitos são adultos mais velhos ou têm vista cansada (inferido). Também: moderadores e admins (desktop primeiro, densidade compacta), e o Rafael como dono do produto.

## Product Purpose

Marketplace aberto de numismática, o "Balcão" (nome de trabalho). Aproxima compradores e vendedores com moderação, denúncia e bloqueio. A plataforma não recebe pagamento, não entrega, não garante a negociação e não atesta autenticidade. Sucesso: o colecionador vê a peça, confia no que lê e fala com o vendedor sem ser enganado. Produto independente: não cita nem usa a marca da loja do Rafael.

## Positioning

Marketplace que assume o que não faz (sem pagamento, sem garantia, a IA só sugere) e põe a foto da peça acima de tudo. Canais extras (IA por foto, WhatsApp, Facebook, alertas) são opcionais; o site funciona sem eles.

## Operating Context

Celular em 360 a 390 px como caso principal; desktop 1280 para moderação e admin. Custo só com serviços gratuitos; cota que acaba degrada com aviso, nunca gera cobrança. Todo texto em pt-BR, datas dd/mm/aaaa, valores R$ 1.234,56. Dados de demonstração só em desenvolvimento, com a etiqueta "Demonstração".

## Capabilities and Constraints

- Contratos da API congelados em `packages/shared/src/contratos` (CONTRATO_VERSAO 1); o frontend não os altera.
- Frontend importa só contratos, formatos e filtro de texto de `@balcao/shared`. Um único apiClient: mesma origem, cookie, CSRF em memória, Zod, cancelamento; sem dado pessoal em localStorage; sem service worker no M1.
- Texto do usuário é sempre renderizado como texto. Sem conteúdo falso em produção.
- Marcos: M1 marketplace; M2 IA por foto; M3 WhatsApp e alertas; M4 Facebook e catálogo.
- Nome "Balcão" é hipótese de trabalho (disponibilidade e registro a checar).

## Brand Commitments

Identidade em `docs/branding.md` (vinculante): mundo da cartela de papelão 2x2 com janela redonda; marca tipográfica "balcão" minúscula em Bricolage Grotesque 700, azul-cartela, com a janela redonda no lugar do miolo do "o"; sem preto com dourado, sem degradês, sem brilho ou vidro, sem emoji, sem selo de garantia. Tom: você, direto, de colecionador para colecionador; palavras da casa: peça, anúncio, lote, vendedor, interessado; nada de "imperdível", "oportunidade única", "garimpo". Erro diz o problema e a saída.

## Evidence on Hand

Nenhuma foto real, vendedor real ou depoimento. Não inventar prova social, avaliações, números de visualização ou garantias. Dados fictícios só na vitrine de desenvolvimento, marcados "Demonstração".

## Product Principles

1. A foto é o produto; a interface é a mesa onde ela está. Nada compete com a peça.
2. Honestidade antes de simpatia: o que a plataforma não faz é dito em frase curta e fixa.
3. Cor nunca é a única informação; o tipo da peça e o estado do anúncio sempre vêm por extenso.
4. Celular primeiro, sem rolagem lateral, anúncios antes dos filtros.
5. Estado vazio diz o que fazer; erro diz a saída; nunca culpar o usuário.

## Accessibility & Inclusion

WCAG 2.2 AA: contraste 4,5:1 no texto e 3:1 em borda de campo, ícone e foco; alvos de 44 px (mínimo 24); foco visível nunca coberto por barra fixa; teclado completo; movimento reduzido respeitado; fonte de baixa visão (Atkinson Hyperlegible Next); sem teste cognitivo no login; colar senha liberado; tema claro e escuro automáticos pelo sistema.
