# R4: Cloudflare Pages (resultado)

Data: 03/12/2026, noite. Projeto Pages **temporário** `balcao-r4-prova` (conta gratuita), criado por Direct Upload de uma pasta em `D:\Temp\balcao-provas\r4\site` (nunca a raiz), ligado ao projeto Supabase descartável `balcao-provas`. **Apagado no fim**, junto com os 33 envios de teste do Storage. Script: `infra/provas/r4-pages.ts` (recusa outro projeto Supabase); Worker da prova: `infra/provas/r4-worker.ts`. Segredos gerados para a prova ficam em `D:\Temp\balcao-provas\r4` (fora do Git).

## Como foi feito
- O `_worker.js` da prova é o Worker real (`apps/bff/src/worker-montar.ts`), com o **banco real pela Data API** (`banco-rest.ts`) e o **Storage real** (`armazenamento-supabase.ts`). Só três peças são da prova: Auth sem estado (contas fictícias `r4-…@example.invalid`; o Auth real é a L2B2), processador que repassa os bytes ao Storage e devolve dois WebP sintéticos (a decodificação real é a R1) e uma linha de log por RPC/Storage (só nome, ms e HTTP).
- Fluxo pelas rotas reais: cadastro → confirmação → conclusão → login (2 contas), admin inicial, 2 anúncios com 2 fotos de 8 MiB, envio, aprovação pela moderação, 30 buscas, 30 detalhes, 30 fotos, HTML do anúncio, cache, link vencido/adulterado, remoção do anúncio e falha fechada.
- CPU lida pelo `wrangler pages deployment tail --format json` (campo `cpuTime` por requisição). Com as requisições espaçadas (0,7 s), o tail entregou 116 eventos; sem espaçar, perdeu cerca de metade (por isso o espaçamento).
- O teto diário de e-mails nasce em 0 (cadastro fechado até a R5). Só no projeto de prova, o script o abriu para 20 durante cada rodada e o devolveu a 0 no fim.

## Resultado (rodada final, só requisições da prova)
| Item | Critério | Medido | |
|---|---|---|---|
| CPU da busca | p99 ≤ 8 ms | p50 1, **p99 3 ms** (24) | passa |
| CPU do detalhe | p99 ≤ 8 ms | p50 2, **p99 3 ms** (21) | passa |
| CPU da foto (`/midia`) | p99 ≤ 8 ms | p50 1, **p99 3 ms** (32) | passa |
| CPU do envio de 8 MiB | p99 ≤ 8 ms | com repasse: p50 55, **p99 81 ms** (8); sem repasse: 46–48 ms (4) | **reprova** |
| Consulta de visibilidade (`midia_conferir`) | p95 ≤ 300 ms | p50 18, **p95 73 ms** | passa |
| `/api/*` sem configuração | falha fechada | saúde, busca, foto, HTML e escrita: **503** sem detalhe | passa |
| 404 real no HTML | 404 | `/anuncio/NUM-99999999` e malformado: **404** HTML (com a SPA); anúncio real: 200 com `og:title`, canônico e `no-store` | passa |
| Cache | 2ª leitura sem Storage | 1ª leitura foi ao Storage; as 6 seguintes saíram do cache. Na rodada anterior, 2 de 8 leituras foram ao Storage (outra instância) | parcial |
| Link vencido / adulterado | 403 | **403 / 403** | passa |
| Foto de anúncio removido, com cópia em cache | 404 | **404** nas 4 tentativas | passa |

**Onde está a CPU do envio** (mesma rodada): só ler o corpo de 8 MiB (sem sessão, 401 depois da leitura) = 40–41 ms; envio completo sem repasse = 46–48 ms; com repasse = 55–81 ms. **Plano B medido:** repassar o corpo **sem ler em JS** (`request.body` direto para o destino) = **0–1 ms** de CPU (5 envios, 521 ms de parede no p95).

Todas as respostas tiveram `outcome: ok`, inclusive as de 81 ms: o Cloudflare não cortou, mas o limite do plano gratuito é 10 ms e não dá para contar com essa tolerância.

## Achados
1. **Defeito real corrigido:** o `_routes.json` só mandava `/api/*` ao Worker. `/midia/*` (fotos) e `/anuncio/*` (HTML com 404 real) recebiam o `index.html` da SPA. Agora inclui as três (`apps/bff/scripts/empacotar.ts`).
2. **Worker sem banco:** o `_worker.js` de produção não tinha adaptador de banco nem de Storage. Agora usa os adaptadores reais (montagem em `worker-montar.ts`) e, sem `SUPABASE_URL`/`SUPABASE_SECRET_KEY` válidas, responde 503 em tudo, inclusive `/api/saude` (achado do qa-revisor: antes a saúde dizia "ok" com o banco desligado). O `index.html` lido pelo ASSETS só fica guardado quando a leitura dá certo (testes em `apps/bff/tests/adaptadores-supabase.test.ts`). Rotas de conta continuam fora até o Auth real (L2B2); envio de foto responde `PROCESSADOR_INDISPONIVEL` até o L3B2.
3. **Envio de foto reprova a CPU** → volta ao arquiteto (plano B de D1, "BFF magro: só cookie, CSRF e repasse"). Recomendação do CTO: o BFF confere sessão, CSRF, `Content-Length` (≤ 8 MiB) e a reserva, e repassa o corpo em fluxo à função de fotos, que confere assinatura, tamanho real e conteúdo. A seção 8 do plano muda antes do L3B2.
4. **Partida a frio:** um visitante externo (robô que varre endereços `pages.dev` novos, minutos depois da publicação) abriu 4 fotos em paralelo numa instância nova: visibilidade ~400 ms e CPU até 16 ms. Cadastro, login e edição chegam a 14–18 ms na 1ª requisição da instância. Fica como risco do limite de 10 ms; medir de novo no L9.
5. **O cache é por instância**, não por data center. Capacidade continua a conservadora (cerca de 68 visitas/dia sem cache).
6. **wrangler 4.171:** `pages project create` agora tenta migrar para "Pages dentro de Workers" e falha com `_worker.js`; foi preciso `--force` uma vez. Depois, os comandos rodam direto no Pages. No L9, criar o projeto pelo painel (como o plano manda) ou com `--force`, e reconferir a versão fixada em `scripts/publicar.ts` (4.170.0).
7. Depois da rodada final, a senha fictícia das contas de prova saiu do código (o detector de segredos a acusou) e passou a ser gerada em `segredos.json` (`R4_SENHA`). Essa troca não foi repetida contra o Cloudflare (o projeto já estava apagado); o bundle da prova foi recompilado sem erro.
8. O tail esconde ids nas URLs (`REDACTED`); a prova identifica a foto pelo log do próprio app.

## Resultado
**R4 REPROVADA no envio de 8 MiB (CPU); aprovada em busca, detalhe, foto, visibilidade, falha fechada, 404 real, link vencido/adulterado e foto removida; cache parcial (por instância).** Próximo passo: arquiteto ajusta o envio para o repasse em fluxo (plano B de D1) e a prova do envio é repetida junto com a R1 (função de fotos real).

## Repetição do envio (03/12/2026, ~23h30, PC RAFAEL): REPROVADA de novo
Mesmo script (`r4-pages.ts`), agora com o envio em fluxo (plano B de D1) e a 0200 aplicada no `balcao-provas`. Projeto Pages apagado no fim, com os 17 envios de teste. Resultado bruto: `D:\Temp\balcao-provas\r4\r4-resultado-5fdcfcd3.json` (137 eventos do tail, todos com CPU).

| Item | Medido (CPU) | |
|---|---|---|
| Envio de 8 MiB pelo BFF (fluxo) | p50 **178**, p99 **220 ms** (12) | **reprova** (pior que os 55–81 ms de antes) |
| Repasse nativo sem ler (`request.body` direto ao destino) | p50 1, p99 1 ms (5) | passa |
| Envio sem sessão (401, sem ler o corpo) | p99 6 ms (4) | passa |
| Busca / detalhe / foto (`/midia`) | p99 5 / 6 / 13 ms | busca e detalhe passam; foto com 1 pico de 13 ms (partida a frio) |
| Visibilidade (`midia_conferir`) | p95 76 ms | passa |

**Causa provável (hipótese, a medir):** `limitarFluxo` (`apps/bff/src/protecoes.ts:90`) conta os bytes num `TransformStream` em JavaScript; cada pedaço dos 8 MiB passa por JS (e de novo no `pipeTo` do processador para o `FixedLengthStream`). O repasse puro, sem JS no meio, custa 1 ms. **Correção a testar:** no Worker, usar o `FixedLengthStream` nativo (o runtime já não entrega mais que o Content-Length) em vez do TransformStream JS, e entregar ao processador o fluxo nativo sem `pipeTo` em JS; repetir a R4 do envio.

## Correção e 3ª rodada do envio (03/12/2026, ~23h30, PC RAFAEL): fluxo resolvido, picos isolados
**Correção:** o Worker usa o limitador nativo (`limitarFluxoNativo` em `apps/bff/src/worker-montar.ts`): `request.body.pipeThrough(new FixedLengthStream(tamanho))`, com os dois fluxos internos do runtime (sem JS por pedaço). O limitador em JS (`limitarFluxo`) ficou só para o Node e os testes (injetado por `OpcoesApp.limitarFluxo`). O processador da prova manda o fluxo direto ao destino, sem `pipeTo`. Na rodada 3, o processador da prova devolve WebP de bytes fixos (sortear 220 KB a cada envio era CPU só da prova). Projeto Pages apagado no fim, com os 34 envios de teste.

| Item | Rodada 2 (fluxo em JS) | Rodada 3 (nativo) | |
|---|---|---|---|
| Envio de 8 MiB completo (reserva, repasse, 2 gravações, conclusão) | p50 178, p99 220 ms | p50 **5**, p99 **12 ms** (12 envios: 9, 6, 5, 6, 4, 5, 5, 4, 12, 5, 6, 4) | p99 ainda acima de 8 |
| Repasse nativo puro | 1 ms | 0–1 ms | passa |
| Envio sem sessão (401) | até 6 ms | 0–1 ms | passa |
| Busca / detalhe / foto | p99 5 / 6 / 13 | p99 5 / 4 / 4 | passa |

Rodada intermediária (nativo, mas ainda sorteando os WebP): p50 7, p99 12 ms. Resultados brutos: `D:\Temp\balcao-provas\r4\execucao.log` e `execucao2.log`.

**Leitura:** o custo de passar 8 MiB sumiu. O regime é de 4–6 ms. Os 2 valores acima de 8 são picos isolados: o 9 é o 1º envio da instância (como o login, com 23 ms, e a 1ª criação de anúncio, com 10 ms, na mesma rodada) e o 12 apareceu uma vez no meio da sequência, na mesma posição nas duas rodadas (hipótese: coleta de lixo depois de ~70 MiB em fluxo). Todas as respostas tiveram `outcome: ok`.

**Pendente de decisão (Rafael):** aceitar o envio como "aprovado com limitação" (regime ≤ 6 ms; picos como os da partida a frio, achado 4; medir de novo no L9) ou exigir p99 ≤ 8 ms também nos picos. Para o L3B2, há uma recomendação que reduz ainda mais o custo: a função de fotos grava os dois WebP no Storage ela mesma e devolve só os dados (largura, altura, hashes). Assim o BFF não recebe nem grava os 220 KB.
