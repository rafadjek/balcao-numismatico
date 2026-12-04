# L3B2: pacote de fotos definitivo, função `processar-foto` e calibração do A20 (resultado)

Data: 03–04/12/2026, noite, PC RAFAEL. Projeto **descartável** `balcao-provas`; função apagada no fim, com o segredo e os arquivos de teste.

## O que foi feito
- **`packages/foto`** (`@balcao/foto`): `processar.ts` (veio da R1; só JPEG e PNG, WebP recusado como `formato`; transparência vira fundo branco, como no navegador), `envelope.ts` (HMAC-SHA256 com versão, foto_id, tamanho, tipo, horário ±60 s, valor único e os 2 tokens de envio; conferência em tempo constante) e `corpo.ts` (lê exatamente o tamanho assinado). 36 testes com fixtures pequenas (`tests/fixtures`, geradas por `scripts/gerar-fixtures.py`, 855 KB).
- **Função** `infra/supabase/functions/processar-foto` (Deno): confere o envelope, processa e **grava os dois WebP no Storage com tokens de envio de uso único criados pelo BFF**. A função não recebe chave do Storage nem do banco. O magick.wasm vem do CDN, fixo na versão 0.0.46 e conferido pelo SHA-256.
- **BFF** `apps/bff/src/processador-supabase.ts`: cria os tokens, assina e repassa o corpo em fluxo, sem ler. Ligado no Worker só com `PROCESSADOR_HMAC` hexadecimal de 32 bytes ou mais (`PROCESSADOR_URL` é opcional). A rota não grava mais os WebP. Se o processador falhar, ela apaga o que tiver ficado e libera a vaga.

## Aceite local em Deno (`node infra/provas/l3b2-local.ts D:/Temp/balcao-provas/r1/corpus`)
**60/60 certos**: corpus pequeno e pesado, 7 ataques ao envelope (sem assinatura, chave errada, vencido, corpo maior e menor, token alheio, GET), 50 em sequência e 5 simultâneos por formato. JPEG de 40 MP: p95 0,93 s. PNG de 40 MP: p95 1,5 s. 5 simultâneos em até 7,5 s.

## Aceite na nuvem (`node infra/provas/l3b2-nuvem.ts <ref> implantar|prova|apagar`)
| Item | Resultado |
|---|---|
| Corpus + ataques ao envelope | 57/58. O PNG transparente de 3000² deu 546 uma vez (igual à R1) |
| 50 em sequência, JPEG 40 MP | 50/50; p50 1,6 s, p95 2,1 s, máx. 3,4 s |
| 50 em sequência, PNG 40 MP | 49/50; p50 2,5 s, p95 2,9 s |
| Partida a frio (baixa e confere o wasm) | 3,7 s |
| **Simultâneos** | **REPROVADO**: 3 simultâneos numa instância fria dão 546 (`WORKER_RESOURCE_LIMIT`) até com foto de 1600 px. Com a instância aquecida, 3 simultâneos de 1600 px passaram 6/6 |

**Causa (medida):** a plataforma manda os pedidos simultâneos para a **mesma** instância, e o limite de cerca de 2 s de CPU vale para a instância inteira, somando a carga do magick.wasm na partida a frio. Uma fila de uma foto por vez dentro da instância foi testada na nuvem e não resolveu, porque a CPU é somada do mesmo jeito; ela foi retirada. **Correções da revisão (qa-revisor):** a função só grava até 40 s depois do horário assinado (o BFF espera 60 s), o que evita arquivo sem linha; chave do envelope trivial é recusada; plano técnico (seção 8) atualizado. Local em Deno depois disso: 33/33 no corpus pequeno, incluindo o caso fora do prazo. No uso real, cada pessoa já envia uma foto por vez (fila em `Anunciar.tsx`). A falha só acontece quando pessoas diferentes enviam juntas numa instância fria; ela vira 503 `PROCESSADOR_INDISPONIVEL`, e a vaga é liberada na hora.

**Opções para decidir:** (1) **recomendado:** o site repete sozinho, uma vez, depois de cerca de 2 s quando recebe 503 do processador (a 2ª tentativa encontra a instância quente) e aceitamos com limitação; (2) o tick do agendador mantém uma instância quente (não garante); (3) plano B do plano 8: Cloudflare Images.

**Decidido (Rafael, 04/12/2026): opção 1, aceita com limitação.** Feito em `apps/web/src/anunciar/fotos.ts` (`enviarComRepeticao`, ligado na fila de `Anunciar.tsx`): só o 503 `PROCESSADOR_INDISPONIVEL` é repetido, uma única vez, 2 s depois; nenhum outro erro, falha de rede ou cancelamento. Testes: 3 no vitest e 1 no e2e (1º envio 503 → foto pronta; 503 duas vezes → aviso "fora do ar" com 2 envios só). Medir de novo no L9, com a função real.

## Calibração do A20 (`node infra/provas/l3b2-calibrar.ts <pasta>`)
Foram 116 fotos públicas de moedas e cédulas do Wikimedia Commons (em `D:\Temp`, fora do Git), com 119 pares da mesma foto e 6.670 pares de fotos diferentes. Distância de Hamming do dHash de 256 bits:
- Mesma foto **recodificada, reduzida ou clareada**: média de 9 a 13 bits. Os 2 casos de 81 a 98 bits eram PNG transparentes; já corrigido com o fundo branco (falta medir de novo).
- Mesma foto **recortada 6%**: 63 a 122 bits (média 93). **O dHash da imagem inteira não reconhece recorte.**
- Fotos diferentes: mínimo de 24 bits (a mesma cena com outro efeito), depois 32; 99,9% acima de 50.
- **Não separa** com recorte, então o plano manda trocar o algoritmo antes de aceitar o A20. Próximo teste: calcular o dHash **da peça**, recortando o fundo liso (trim com tolerância) antes do hash; o experimento está em andamento.

## Falta
Terminar a calibração (hash da peça) e escrever a migração do A20 (verificar ao vincular, enviar e restaurar; erro 409 próprio; contrato v8); avisar o moderador quando a mesma foto aparecer em contas diferentes.
