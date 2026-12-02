# Equivalência dos 8 testes do MVP (apps/api/tests/core.test.ts)

Concluído em L1i: os 8 equivalentes passam e `apps/api` foi removido (com Fastify, @fastify/cors, dotenv, store, IA e Evolution antigas e os seeds do MVP).
Estado em L1i: os 8 equivalentes estão concluídos e os testes antigos foram removidos.

| # | Teste antigo | Teste novo ou destino | Lote | Situação | Motivo |
|---|---|---|---|---|---|
| 1 | Detecta e extrai `#NUM-XXXX` | `packages/shared/tests/formatos.test.ts`: "equivalente do teste 1: #NUM" (4 casos) | L1e | concluído (antigo removido) | Só o número exato (4 a 9 dígitos), o hífen não é sinal, recusa colado em letra, em `#` ou em outro número. Funções em `@balcao/shared/formatos` |
| 2 | Custo médio unitário de lote | `formatos.test.ts`: "equivalente do teste 2: preço por peça do lote (R7)" (2 casos) | L1e | concluído (antigo removido) | Muda de nome e de rótulo: preço total ÷ quantidade, arredondado ao centavo, rótulo "por peça"; o teste confere que não aparece custo, médio, margem, lucro nem revenda (spec R7) |
| 3 | Link `wa.me` com `#NUM` | `packages/shared/tests/filtro-contato.test.ts`: "A14/R9: texto público, o equivalente do teste 3 (wa.me)" | L1e | concluído (muda; antigo removido) | O link só existirá depois da revelação (A74). O teste novo prova o contrário do antigo: telefone e `wa.me` em título ou descrição são detectados e bloqueados (corpus de 53 positivos, mais 2 de @usuário, e 53 negativos, `corpus-contato.ts`) |
| 4 | Debounce agrupa e dispara uma vez | `apps/robo/tests/robo.test.ts`: "Equivalente do teste 4" (4 casos, relógio falso e timers falsos) | L1b | concluído (antigo removido) | Mesmo comportamento, relógio injetável, sem timer esquecido. Persistência fica para o M3 |
| 5 | Anti-loop (mensagem própria e `#NUM-`) | "Equivalente do teste 5" (3 casos) | L1b | concluído (antigo removido) | FSM pura. Casos negativos: o mesmo texto sem o marcador é atendido, então o teste falha se o anti-loop for removido |
| 6 | Menu privado com 5 opções | "Equivalente do teste 6" (3 casos) | L1b | concluído (antigo removido) | Menu atualizado à spec (buscar, anunciar, meus anúncios, alerta, sair), com lista numerada e aceitação de 1 a 5 (A72) |
| 7 | Gatilho do Facebook dispara Messenger | `packages/shared/tests/contratos.test.ts`: "equivalente do teste 7 do MVP: nenhum contato no conteúdo público" (5 casos) | L1f | concluído (antigo removido) | Facebook está fora da spec; o espelho é removido. A varredura com `detectarContato` (e de nomes de campo como telefone, e-mail, ip, contato_id) passa por todos os exemplos de saída pública (busca, detalhe, perfil, mídia, tipos, textos, saúde). Caso negativo plantado: telefone no título, e-mail no nome, chave `telefone` e link `wa.me` são acusados; os esquemas públicos recusam esses campos |
| 8 | Parser da Evolution (privado e grupo) | "Equivalente do teste 8" (4 casos) | L1b | concluído (antigo removido) | Mesmo resultado, dados fictícios, entrada validada sem confiar no formato; status e eventos inúteis viram `null` |

Cobertura nova do robô sem equivalente antigo: SAIR/PARAR (A70), vínculo (A73), alerta com SIM (A69), grupo só com captação pendente (A76 a A78), textos sem emoji e sem telefone, isolamento do pacote.
