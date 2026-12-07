# Pedido original

Texto que o Rafael mandou ao Gemini (Antigravity) em 25/11/2026, às 17h04, quando o projeto começou. Logo depois ele anexou a imagem do layout e escreveu: "anexei, manda bala, entregue tudo pronto".

Em 01/12/2026 o projeto passou para o Claude, e as respostas ao briefing mudaram o rumo: **1C** (qualquer pessoa anuncia, com cadastro e moderação), **2** (não tem ligação com a loja MundoMoedas), **3B** (robô de WhatsApp próprio) e **4C** (tudo entra, inclusive Facebook e alertas).

---

Atue como um Arquiteto de Software Sênior, Especialista em Visão Computacional e Product Designer (UI/UX). Quero projetar e implementar a arquitetura completa de um **Balcão Inteligente Omnichannel de Numismática (Moedas e Cédulas)** para o mercado brasileiro, atendendo **Vendedores**, **Compradores Finais (Colecionadores)** e **Revendedores (Atacado)**.

### 1. VISÃO GERAL DO ECOSSISTEMA
O sistema unifica anúncios de compra e venda de numismática em um **Cérebro Central (Banco de Dados + IA Multimodal + Processamento de Imagem)** conectado a **3 canais de entrada e saída**:

1. **WhatsApp (Canal Principal - Entrada e Saída):**
   - **Captação Passiva em Grupos Parceiros:** Número coletor silencioso lê mensagens de grupos autorizados de WhatsApp, identifica ofertas (foto + texto/áudio com preço), extrai os dados via IA e salva no banco sem responder nos grupos.
   - **Atendimento Dual no Privado (Vendedor, Comprador Final e Revendedor no mesmo número):**
     - *Fluxo Vendedor (enviou foto com legenda/preço):* Identifica as peças, sugere ficha técnica básica caso o vendedor não tenha informado, exibe o resumo e pede confirmação via botões (`[✅ Publicar]`, `[✏️ Corrigir]`, `[❌ Cancelar]`).
     - *Fluxo Comprador / Revendedor (enviou texto ou áudio buscando peça ou lote):* Transcreve áudio (se houver), consulta o banco e retorna as fotos dos anúncios compatíveis (peças avulsas, lotes mistos que contenham a peça ou lotes para revenda), valores, selo de reputação do vendedor e link direto (`wa.me`).
     - *Menu Interativo ("Oi" / "Menu"):* `[1. Comprar / Pesquisar]`, `[2. Anunciar Peças]`, `[3. Lotes para Revenda]`, `[4. Meu Radar de Peças]`, `[5. Catálogo PDF do Dia]`.
     - *Gestão do Vendedor:* Comandos `"Meus anúncios"` e `"Vendido #NUM-XXXX"` (baixa imediata em todos os canais).
   - **Radar de Peças e Lotes (Wantlist Automática):** Compradores cadastram peças específicas desejadas e revendedores podem ativar alertas para novos `Lotes para Revenda`; sempre que uma oferta compatível entrar no banco, o bot dispara alerta instantâneo no privado.
   - **Sistema de Reputação P2P:** Rastreamento de vendas concluídas, tempo de conta, grupos em comum e avaliação rápida pós-contato via botões interativos.
   - **Gerador Automático de Catálogo PDF Diário:** Compila as ofertas ativas organizadas por período monetário (com seção separada para Lotes de Revenda), foto miniatura, descrição, preço e link clicável (`wa.me`) direto para o vendedor.

2. **Aplicação Web Progressiva (PWA Mobile-First de Alta Precisão):**
   - **Identidade Visual ("Mesa de Exposição Numismática"):** Suporte a Modo Claro (*Papel de Catálogo* `#F8F7F4`) e Modo Escuro (*Bandeja de Veludo* `#111215`), acentos em Ouro Velho/Bronze (`#B4833E`), verde ação (`#15803D`) e tipografia tabular (*JetBrains Mono*) para anos, valores e códigos `#NUM-XXXX`.
   - **Segmentação Clara de Ofertas:** Alternância rápida entre `Peças Avulsas`, `Lotes de Coleção` e **`🤝 Lotes para Revenda`**.
   - **Modo Revendedor (Calculadora de Margem nos Cards de Atacado):** Para anúncios classificados como `Lote para Revenda`, o card exibe automaticamente: quantidade total de peças detectadas, **custo médio unitário** (`Preço do Lote ÷ Qtd de peças`) e potencial de revenda com base no histórico do balcão.
   - **Detector de Tesouros e Oportunidades (Exclusivo para Compradores):**
     - Filtro dedicado **`💎 Radar de Garimpo (Oportunidades IA)`** que destaca dois tipos de achados:
       1. *Tesouro Escondido no Lote:* Peças dentro de lotes mistos onde a IA identificou indícios de variantes raras (sobredata, letra monetária escassa, cunho descentralizado/reverso invertido) não mencionadas pelo vendedor.
       2. *Abaixo da Média de Mercado:* Anúncios com preço significativamente inferior à média histórica praticada no balcão.
     - Na tela do anúncio, o pino da peça que disparou o alerta pulsa em dourado com a justificativa técnica para o comprador.
   - **Busca Semântica + Busca por Foto (`📷`):** Permite buscar por texto natural ou tirar foto de uma moeda para encontrar anúncios semelhantes.
   - **Linha do Tempo Monetária:** Navegação horizontal por períodos (`Colônia & Império`, `1ª República / Réis`, `Cruzeiro / Cruzado`, `Plano Real`, `Estrangeiras`, `Lotes para Revenda`).
   - **Lupa Digital 4x + Pinos Interativos Multi-Peça:** Pinos numerados sobre cada moeda da foto (exibindo sua ficha individual ao clicar) + lupa circular de inspeção 4x com ajuste de brilho e contraste.
   - **Mesa de Inspeção Lado a Lado (Zoom Sincronizado):** Divide a tela para comparar a moeda do vendedor (com zoom e pan sincronizados) contra um **espécime de referência (Flor de Cunho)** ou comparar múltiplos anúncios da mesma moeda lado a lado.
   - **Modo "Meu Álbum" (Checklist) + Termômetro de Mercado:** Marca peças que faltam na coleção (`✨ Falta na sua coleção`) e mostra faixa de preços realizados (mínimo, médio, máximo).

3. **Espelho no Facebook (Página / Grupo Central Próprio via Graph API Oficial):**
   - **Carrossel Automático de Recortes em Alta Definição:** Usando os `bounding_boxes` detectados pela IA, o backend recorta cada peça da foto original, aplica nitidez e publica um álbum/carrossel onde a **Foto 1** é a visão geral numerada (`1`, `2`, `3`...) com tarja `#NUM-XXXX` e os **Slides 2..N** são cada moeda individualmente em tela cheia com sua própria legenda técnica e link `wa.me` direto para o vendedor.
   - **Publicação Padronizada e Hashtags:** Ficha técnica limpa e `#hashtags` indexáveis (`#960Reis #Patacao #Imperio #LoteParaRevenda`).
   - **Comentário-Gatilho Inteligente:** Monitora comentários (`"Tenho interesse"`, `"Valor?"`, `"Quero"`) via Webhook oficial da Meta e dispara mensagem automática no Messenger com os dados e o link do vendedor.
   - **Vitrine Semanal Automática:** Carrossel semanal compilando destaques e lotes para revenda ainda disponíveis.
   - *Nota:* Sem scraping de grupos fechados de terceiros; captação orgânica atraindo vendedores para anunciarem 1x no WhatsApp e aparecerem nos 3 canais.

### 2. REGRAS CRÍTICAS DE ENGENHARIA
- **Debounce de Mensagens (Janela de 120s):** Agrupar múltiplas fotos soltas e textos/áudios enviados pelo mesmo remetente no mesmo chat antes de acionar a IA.
- **Deduplicação e Anti-Loop:** Código único `#NUM-XXXX` (bot ignora mensagens que já contenham `#NUM-`) + hash perceptual de imagem (pHash/dHash) combinado com telefone do vendedor para evitar anúncios duplicados postados em vários grupos.
- **Extração Multi-Peça com Coordenadas, Classificação de Revenda e Oportunidades (1 Anúncio -> N Itens):** A IA multimodal deve retornar JSON estruturado classificando `categoria_oferta` (`peca_avulsa` | `lote_colecao` | `lote_revenda`), métricas de oportunidade para o comprador (`oportunidade_ia`, `tipo_oportunidade`, `motivo_oportunidade`) e o array `itens[]`, contendo para cada peça: tipo, país, plano monetário, valor facial, ano, período/monarca, material estimado, `possivel_variante` (boolean + descrição técnica para o comprador), confiança e `bounding_box` (`[ymin, xmin, ymax, xmax]` normalizado).

### 3. STACK TECNOLÓGICA SUGERIDA
- **Backend / Workers / Filas:** Node.js (TypeScript) ou Python (FastAPI) + Redis + BullMQ (debounce, fila de visão IA, recorte de imagens com `sharp`/`Pillow`, geração de PDF e webhooks).
- **Integrações:** Evolution API / WhatsApp Cloud API + Meta Graph API (Facebook Page/Messenger Webhooks).
- **IA Multimodal & Áudio:** Gemini Flash (visão com bounding boxes + detecção de variantes/oportunidades + extração JSON) e Whisper / Gemini Audio.
- **Banco de Dados & Storage:** PostgreSQL (Supabase) com Full-Text Search em português + Cloudflare R2 (fotos originais, recortes individuais, cards e PDFs).
- **Frontend Web (PWA):** Next.js (App Router) + Tailwind CSS + Shadcn/UI hospedado na Vercel ou Cloudflare Pages.

### 4. ENTREGÁVEIS QUE PRECISO DE VOCÊ AGORA
1. **Modelagem do Banco de Dados (SQL PostgreSQL):** Tabelas `vendedores` (com métricas de reputação), `anuncios` (com `categoria_oferta` incluindo `lote_revenda`, custo médio unitário, flags de `oportunidade_ia`, pHash e origem), `itens_identificados` (1:N com coordenadas `bounding_box`, flags de `possivel_variante`, URL da imagem recortada e histórico de preços), `catalogo_referencia` (para a Mesa de Inspeção Lado a Lado), `radar_alertas` (wantlist de peças e alertas de lotes de revenda), `grupos_parceiros` e `sessoes_whatsapp`.
2. **Prompt de Sistema e Schema JSON da IA de Visão:** Prompt exato para extrair múltiplas moedas/cédulas brasileiras em JSON estruturado, classificar `lote_revenda`, detectar tesouros/variantes ocultas para o comprador e retornar `bounding_box`.
3. **Máquina de Estados do Robô WhatsApp:** Fluxo completo diferenciando grupo vs. privado, vendedor vs. comprador final vs. revendedor, debounce de 2 minutos, confirmação de publicação e disparo do Radar de Peças/Lotes.
4. **Estrutura de Pastas e Plano de Implementação em 3 Fases:** Ordem prática de desenvolvimento do MVP até o ecossistema completo. anexei o layout que espero no web app.
