# R1: foto de 40 MP na Edge Function (resultado)

Data: 03/12/2026, noite. Projeto **descartável** `balcao-provas` (free, sa-east-1). Função temporária `r1-foto` (Deno), **apagada no fim** junto com o segredo `R1_SEGREDO`. Biblioteca: `@imagemagick/magick-wasm` 0.0.46 (build x86, Q8), o `magick.wasm` baixado do CDN na partida a frio (o envio de 15 MB pela API dá 413). Código: `infra/provas/r1-processar.ts`, `r1-funcao/`, `r1-nuvem.ts`; corpus `r1-corpus.py` (28 arquivos sintéticos, sem dados pessoais). Resultado bruto: `D:\Temp\balcao-provas\r1\nuvem` (fora do Git).

Limites oficiais da Edge Function no plano free: 256 MB de memória, 2 s de CPU, 150 s de relógio ([RESUMO] de supabase.com/docs/guides/functions/limits). Erro ao estourar: 546 `WORKER_RESOURCE_LIMIT`.

## Local (Node, PC RAFAEL)
28/28 resultados certos. 40 MP: 1,1 s (JPEG), 1,6 s (PNG), 2,1 s (WebP) de CPU, depois de otimizar (decodificação reduzida do JPEG pelo DCT; `sample` até 2x o alvo + `resize` Triangle; 480, dHash e SHA tirados da versão 1600). As 8 orientações saem iguais pixel a pixel (diferença média < 1/255) e nenhuma saída tem EXIF/XMP/ICC (conferido com Pillow).

## Nuvem
| Caso | Resultado |
|---|---|
| Corpus (1 vez cada) | 25/28 certos. Recusas certas: 40 MP + 1 linha, animação PNG/WebP, truncados, 8 MiB + 1, HTML/SVG/EXE/HEIC com nome .jpg, bomba 30000². Orientações 8/8, CMYK, GPS, conteúdo extra e WebP transparente ok. **Falhas:** PNG 40 MP e WebP 40 MP (546), PNG transparente 3000² (503 uma vez). |
| JPEG 40 MP | 20/20 em sequência (servidor ~0,9 s); 3 simultâneos 6/6; 5 simultâneos 3/5 (546 e um corte de 160 s). |
| PNG 40 MP | 20/20 em sequência (servidor ~1,6 s); 3 simultâneos 6/6; 5 simultâneos 0/5 (546). |
| WebP 40 MP | **0/25** (546 sempre). Em sequência: 12, 16 e 20 MP passam; 24 e 30 MP falham. 3 simultâneos: 16 MP 2/6, **12 MP 2/9**. |
| Tempo de resposta (do PC) | p95 3,1 s (JPEG) e 7,0 s (PNG, incluindo as falhas); meta 8 s. |
| Memória/CPU por pedido | `Deno.memoryUsage()` devolve 0 na plataforma: sem medida direta; a folga de 20% **não** pôde ser comprovada. |

## Resultado
**R1 REPROVADA com magick-wasm.** JPEG e PNG de 40 MP aguentam o uso previsto (o BFF já limita a 3 processamentos ao mesmo tempo no site e 1 por conta: 12/12 com 3 simultâneos), mas sem folga medida. O **WebP** estoura a memória mesmo com 12 MP quando chegam pedidos juntos.

## Caminhos (decisão do Rafael: o plano exige aprovação para mexer no limite)
1. **Recomendado:** o navegador já reduz a foto antes do envio (plano 8, item 1). Ele passa a mandar **sempre JPEG** (até 1600–3200 px), e o servidor aceita só JPEG e PNG; WebP recusado com a orientação "use JPEG ou PNG" (como já é com HEIC). Quem escolher um WebP no celular nem percebe: a conversão é no navegador.
2. Testar a 2ª candidata do plano (`wasm-vips` 0.0.19), que decodifica em fluxo e gasta menos memória; exige threads/SharedArrayBuffer na Edge e conferir a licença.
3. Cloudflare Images (plano B do plano): conferir gratuidade, cobrança impossível e dHash.
