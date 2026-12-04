# A20: mesma foto do mesmo vendedor em dois anúncios abertos (resultado)

Data: 04/12/2026, manhã, PC PMM131859. Spec A20: "Mesma foto (pHash) do mesmo vendedor em dois anúncios não encerrados é avisada e bloqueada". Plano 8: calibrar com pares da mesma foto (recodificada ou recortada) e pares de peças diferentes; exige zero bloqueio falso e todas as mesmas fotos detectadas; se não separar, trocar o algoritmo.

## Corpus
106 fotos públicas de moedas e cédulas do Wikimedia Commons (12 categorias; em `D:\Temp\balcao-a20\corpus`, fora do Git). Antes das duas correções do processamento (abaixo), 15 delas (14%) eram recusadas. O corpus tem o caso difícil: **moedas diferentes fotografadas no mesmo fundo** (série do Museu de Barcelona, 024 a 031) e a mesma moeda fotografada duas vezes (094/095, 063/064).

## Experimentos (`node infra/provas/a20-calibrar.ts <pasta>`; versões anteriores do script no histórico)
| Estratégia | Mesma foto (pior caso) | Diferentes (menor) | Resultado |
|---|---|---|---|
| dHash 256 da imagem inteira (o da 0120) | recorte 6%: até 129 bits | 24 a 28 bits (moedas diferentes no mesmo fundo) | reprova nos dois lados |
| dHash da **peça** (fundo recortado com tolerância) | recomprimida: até 80 | 0 (corte instável) | pior: a moeda ocupa a foto toda na maioria das fotos |
| pHash 256 + grade de recortes | recorte central: até 12 | 26 (mesmo fundo) | margem curta |
| **pHash do quadro + pHash do miolo (40%), no mesmo enquadramento, grade de 4 escalas x 9 posições** | ver abaixo | **84** | **escolhida** |
| idem com 8 escalas ou com 8x8/12x12 coeficientes | — | menor | mais quadros = mais coincidência; menos coeficientes confundem moedas |

## Resultado final (processamento real `processarFoto`, limite 56 bits de 512)
| Variante da mesma foto | Detectadas | Máx. | p95 |
|---|---|---|---|
| Recodificada (JPEG q55) | 106/106 | 14 | 8 |
| Reduzida 50% | 106/106 | 30 | 16 |
| Clareada +12% | 106/106 | 36 | 26 |
| "WhatsApp" (50% + q55 + 5%) | 106/106 | 38 | 26 |
| Recorte central 6% | 106/106 | 28 | 20 |
| Recorte central 12% | 106/106 | 32 | 24 |
| Recorte de 8% em dois lados | 0/106 | 156 | 140 |
| Recorte livre (0–8% por lado, 3 sorteios) | 20/318 | 182 | 156 |

**Pares diferentes: 5.565, zero bloqueio falso.** Os mais próximos: 090~091 (84; é a mesma foto com margens diferentes, publicada duas vezes), 094~095 (92; a mesma moeda fotografada duas vezes), 026~027 (100; moedas diferentes no mesmo fundo). Folga: mesma foto até 38, diferentes a partir de 84; limite 56. Custo: a assinatura sai da foto de 480 px (cinza de 256 px); a etapa de codificação inteira teve mediana de 0,36 s no PC.

**Limitação aceita:** recorte fora do centro (feito num editor, de propósito) não é detectado. O site não tem ferramenta de recorte; a moderação continua sendo a barreira. Igual entre contas diferentes só avisa o moderador e usa só o quadro inteiro e o SHA (pega reenvio, recompressão e redução; não pega recorte).

**Dois defeitos antigos achados e corrigidos (recusavam foto boa como `saida`):** (1) JPEG com lado maior um pouco acima de 1600 px (ex.: 1690x845) saía com 1599 px, porque o `resize` mantinha a proporção arredondando para baixo; (2) JPEG quase quadrado entre 1600 e ~1830 px (ex.: 1766x1788) era decodificado pelo DCT em 7/8 (1546 px) e ficava abaixo de 1600. `reduzir` agora leva ao lado exato calculado pelo original. Testes novos em `packages/foto/tests/processar.test.ts`.

## Implementação
- `packages/foto/src/assinatura.ts` (código puro) e `processar.ts`; a função `processar-foto` responde `v: 2` com `assinatura` (4.736 hexadecimais); o BFF confere versão e tamanho.
- Migração `0210_a20_foto_repetida.sql`: `balcao.foto.assinatura bit(512)[]` (37 quadros), `interno.a20_distancia` (igual à do TS), conferência com a conta travada **ao vincular** fotos a um anúncio aberto (`anuncio_editar`) e **ao reabrir** um anúncio vendido/removido (`transicionar`: desfazer venda, restaurar). Ao enviar a foto o anúncio ainda não é conhecido, então a barreira fica no vínculo (toda foto só entra em anúncio por ali). 409 `FOTO_REPETIDA` com o código do outro anúncio. Moderação: `fotos_em_outras_contas` (até 5 códigos).
- Contrato v8 (`FOTO_REPETIDA`, `fotos_em_outras_contas`). Telas: erro na etapa das fotos ao anunciar, desfazer venda, restaurar pela moderação e aviso na análise.
- Testes: banco (4 novos: limite exato 56/57, SHA igual, recorte nos dois sentidos, próprio anúncio, encerrado não conta, desfazer/restaurar, outra conta, gatilho, corrida em duas conexões), pacote de fotos (moedas sintéticas no mesmo fundo x mesma foto alterada), BFF, integração pelas rotas e e2e da moderação.

## Falta (L9)
- `interno.a20_outras_contas` (aviso ao moderador) compara com todas as fotos do site a cada abertura de anúncio na moderação: barato hoje, mas lento com muitas fotos. Antes de crescer: índice por `sha256`/`phash` ou restringir aos anúncios recentes (qa-revisor, 04/12/2026).
Implantar a função `processar-foto` nova (v2) junto com o BFF; repetir a prova local em Deno (`l3b2-local.ts`) no PC que tem o corpus da R1.
