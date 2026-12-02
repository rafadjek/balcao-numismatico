# Equivalência dos 8 testes do MVP (apps/api/tests/core.test.ts)

Os testes antigos continuam em `apps/api` até o L1i. Cada um só sai quando seu equivalente passar.
Estado em L1b (robô). Concluído em L1f.

| # | Teste antigo | Teste novo ou destino | Lote | Situação | Motivo |
|---|---|---|---|---|---|
| 1 | Detecta e extrai `#NUM-XXXX` | A fazer em `packages/shared` (código) | L1e | pendente | O robô tem só o `contemCodigoNum` interno, coberto pelo anti-loop (5). A extração fica no pacote compartilhado |
| 2 | Custo médio unitário de lote | A fazer em `packages/shared` | L1e | pendente | Cálculo não é do robô; depende de a spec manter o campo |
| 3 | Link `wa.me` com `#NUM` | Muda: contato só após a revelação (plano, seção 16) | L1e | muda | Resposta do robô nunca traz telefone (A74); teste novo verifica isso em `Textos (branding, A74)` e o link só existirá depois da revelação |
| 4 | Debounce agrupa e dispara uma vez | `apps/robo/tests/robo.test.ts`: "Equivalente do teste 4" (4 casos, relógio falso e timers falsos) | L1b | feito | Mesmo comportamento, relógio injetável, sem timer esquecido. Persistência fica para o M3 |
| 5 | Anti-loop (mensagem própria e `#NUM-`) | "Equivalente do teste 5" (3 casos) | L1b | feito | FSM pura. Casos negativos: o mesmo texto sem o marcador é atendido, então o teste falha se o anti-loop for removido |
| 6 | Menu privado com 5 opções | "Equivalente do teste 6" (3 casos) | L1b | feito | Menu atualizado à spec (buscar, anunciar, meus anúncios, alerta, sair), com lista numerada e aceitação de 1 a 5 (A72) |
| 7 | Gatilho do Facebook dispara Messenger | Teste de que nenhum contato aparece no payload | L1f | pendente | Facebook está fora da spec; o espelho é removido |
| 8 | Parser da Evolution (privado e grupo) | "Equivalente do teste 8" (4 casos) | L1b | feito | Mesmo resultado, dados fictícios, entrada validada sem confiar no formato; status e eventos inúteis viram `null` |

Cobertura nova do robô sem equivalente antigo: SAIR/PARAR (A70), vínculo (A73), alerta com SIM (A69), grupo só com captação pendente (A76 a A78), textos sem emoji e sem telefone, isolamento do pacote.
