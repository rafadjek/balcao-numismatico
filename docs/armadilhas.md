# Armadilhas técnicas do Balcão

Lições de 02 a 07/12/2026, consolidadas em 07/12/2026. As gerais (Supabase, Postgres, Cloudflare, Playwright) ficam na memória do Claude.

## Banco e testes
- `scripts/pg-efemero.ts`: nunca duas rodadas ao mesmo tempo (porta e pasta são as mesmas). Teste que conta processos do Postgres ("não encerrou por completo") falha se outro banco efêmero estiver no ar (e2e, vídeo, tela): olhar o pai dos `postgres.exe` e rodar sozinho.
- O PoolBanco apaga `balcao.canal` a cada cadastro: religar o canal no teste e preferir LEFT JOIN no SQL que lê o canal.
- Tabela nova com sequência: `REVOKE ALL ON ALL SEQUENCES ... FROM PUBLIC, anon, authenticated, service_role` e `GRANT SELECT ON SEQUENCE ... TO balcao_backup` (sem ele o pg_dump do backup falha). Tabela criada por `SET ROLE` precisa de `GRANT SELECT, INSERT, UPDATE, DELETE` explícito ao papel da aplicação; trigger em tabela de outro dono pede `GRANT TRIGGER` temporário; FK para tabela de outro dono, `GRANT REFERENCES` temporário.
- Gerador de SQL em Node com `String.replace(marcador, texto)`: o `$` do PL/pgSQL vira padrão de substituição; usar `replace(m, () => texto)`.
- Backup com "restauração conferida": comparar esquema do dump com o das migrações quebra se o dono do schema for o papel que migra; neutralizar só essa linha. A trava "só banco local" precisa receber os mesmos caminhos do banco temporário. Link assinado gerado por lote (60 s, lote de 100) vence no meio: renovar quando faltar menos de 30 s.
- Mock de sessão em captura precisa bater o contrato inteiro (escopo 'completo', suspensao, reautenticado_ate); senão a tela trata como visitante sem erro visível.
- Vitest esconde `console.log`: gravar depuração em arquivo. `album.ts` e `Album.tsx` na mesma pasta colidem no Windows (TS1149). Recompilar o `dist` enquanto outro processo grava vídeo do mesmo `dist` quebra os chunks lazy.
- Script Python que grava código com `\d` em string normal perde a barra (`/^NUM-d{4,9}$/` passou no tsc): depois de editar por script, `grep -E "[^\\]d\{[0-9]"` no diff.

## Supabase Auth e Edge Function
- Troca de e-mail só ENVIA confirmação via `PUT /auth/v1/user` com o token da própria pessoa; o admin troca ou gera link mas não envia. Com `mailer_secure_email_change_enabled` (padrão), confirma nos dois endereços.
- Conferir senha dentro de outra ação: SEMPRE e ANTES de qualquer efeito, dentro do limite de tentativas; senha errada nunca marca canal como degradado.
- Edge Function no plano free: pedidos simultâneos caem na MESMA instância e o limite de ~2 s de CPU soma tudo, inclusive a partida a frio (wasm de 15 MB): 546 WORKER_RESOURCE_LIMIT com 3 fotos juntas. Fila dentro da instância não resolve; repetir no cliente após ~2 s ou manter quente.

## Fotos
- magick-wasm: `jpeg:size` decodifica JPEG grande já reduzido (5x mais rápido) mas AMPLIA foto menor que o pedido e pode decodificar abaixo do alvo (DCT 7/8): calcular o tamanho final pelo original. `img.resize(l, a)` mantém a proporção; tamanho exato com `MagickGeometry(l, a)` + `ignoreAspectRatio = true`. `sample` até 2x o alvo + `resize` Triangle: 5–11 s → 1,1–2,1 s. Ao calibrar com fotos reais, contar quantas são recusadas (14% de foto boa recusada).
- Foto repetida de moeda: dHash inteiro não reconhece recorte e confunde moedas no mesmo fundo. Funciona pHash do quadro + pHash do miolo (40%), 37 quadros (inteiro + 4 escalas × 9 posições), comparando nos dois sentidos.
- sharp na e2-micro: `limitInputPixels: 4096*4096` (40 MP leva a ~460 MB).

## Robô do WhatsApp (Baileys 7) e VM
- Remetente pode vir como `@lid`: telefone em `key.remoteJidAlt` ou `sock.signalRepository.lidMapping.getPNForLID`.
- Voto de enquete chega cifrado: `getMessage(key)` precisa devolver a enquete original (com messageSecret); guardar as enviadas (BufferJSON) e comparar sha256 de cada opção com `pollUpdates[].vote.selectedOptions`.
- Fotos "todas de uma vez" chegam como mensagens separadas: esperar ~3,5 s sem foto nova e responder um resumo.
- `gcloud compute scp` falha se a pasta de destino não existe e com destino `~/`: criar antes por `compute ssh --command "mkdir -p ~/x"` e copiar para `vm:x/`. `node -e` com aspas no `--command` pelo PowerShell quebra: mandar um .mjs.

## Hono, Facebook e vídeos
- Hono no Node: corpo maior que o Content-Length não chega à rota no HTTP/1.1; para testar corpo cortado, `http.request` com content-length maior e `destroy()`.
- Permissão nova em app da Meta com casos de uso: **Casos de uso > (caso) > Personalizar > Adicionar**. O token de PÁGINA guardado (expires_at 0) ganha os escopos novos: conferir com `debug_token` antes de trocar (o que se copia do Explorador costuma ser token de USUÁRIO de 1 h). Rotina que falhou com SEM_PERMISSAO fica pausada 6 h: liberar `fb_rotina.proxima_em` como balcao_app (GRANT temporário, como o `comoApp` do montar.ts).
- Vídeo contra servidor local: trocar o endereço local pelo público só no texto exibido; o nome do usuário de exemplo começa pelo primeiro nome de verdade ("Seu Antônio" vira "Pronto, Seu!"). Senha em script fora de `tests/` reprova o `verificar:segredos`: gerar por execução (`randomUUID()`). O venv `video` (imageio-ffmpeg) não existe em toda máquina: `uv venv` + `uv pip install imageio-ffmpeg`.
