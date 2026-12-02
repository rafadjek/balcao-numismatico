# Estado atual: Balcão (nome de trabalho)

- **Atualizado:** 01/12/2026, noite. **Fase:** base L1 concluída localmente; próximo L2B1 (contas) e L2F (visual). Nada publicado.
- **Decisões do Rafael:** marketplace aberto, separado da loja dele; robô pela Evolution API; escopo completo; só serviços gratuitos. Em 01/12 (noite) autorizou seguir com todos os lotes sem esperar por ele. Os bloqueios do plano continuam: sem publicação, banco, conta ou serviço remoto, sem custo.
- **Pendentes com ele:** C1 (contato quando não há telefone; antes de abrir o M1), C2 a C5, C9 e C10; se já usou o `configurar-supabase.bat` antigo; conferir o Render; apagar `D:\Projetos Gemini\numismatica\balcao-omnichannel.movido`.
- **Decisões do CTO:** C6 e C7 aceitas; C8 e C11 bloqueadas até as provas; C12 (A03 = 10 por conta+IP, 30 por conta, 50 por IP em 15 min; queda do Auth não conta); `VALIDACAO_INCOMPLETA` = 422. **L2B1b (01/12, noite):** migração nova 0111, sem alterar a 0110: e-mail guardado cifrado (AES-GCM no BFF; o banco só vê o cifrado e o HMAC), tabela mínima `texto_legal` com versões "rascunho-1" (a validar juridicamente), `reservar_email` com os limites da seção 9, consulta `caso_recuperacao` sem efeito colateral; sessão restrita responde `{visitante:true}` em GET /sessao (contrato congelado sem mudança).

## Riscos registrados
- **Credencial de migração = administrador:** mantém `ADMIN OPTION` nos 5 papéis; o QA provou que ela pode ler contatos cifrados e apagar auditoria antes do prazo. Só no PC, digitada pelo Rafael em campo oculto, trocada depois de cada uso. R2 confere no Supabase e bloqueia L9.
- **Capacidade gratuita:** cerca de 68 visitas/dia sem cache (limite: 5 GB de tráfego do Supabase); fotos artificiais ficaram perto de 400 KB (meta 200 KB). Medir em R4 e com fotos reais.
- O histórico público do Git tem as senhas padrão do compose antigo (`balcao_seguro_2026`, `troque_esta_chave_secreta`): trocar se tiverem sido usadas.

## Concluído e conferido pelo CTO (só local)
- **L0a** contenção: removidos `render.yaml`, compose, migrador e assistente; 001/002 inalteradas.
- **L0b** banco 40/40; **L0c** sessão 24/24; **L0d** fotos 12/12 (magick-wasm 0.0.46 é a primeira opção para R1); **G0-local** aprovado pelo qa-revisor. Provas descartáveis em `D:\Temp\balcao-provas`.
- **L1a** Vitest 5.1.2, Vite 8.4.0, Zod 4.6.7. **L1b** `apps/robo` (33 testes; gatilho `#balcao`/`@balcao` e `@lid` a conferir no M3).
- **L1c** banco local só em 127.0.0.1 (`D:\Temp\balcao-pg`), 152 testes de recusa sem conexão. **L1d** executor com trava/checksum/transação, recusa prévia de COMMIT etc.; 0100 com 5 papéis; inventário só leitura.
- **L1e** regras dos 49 pares de estado, formatos e filtro de contato (53+53 casos). Passam, por limitação documentada: telefone por extenso, "O" no lugar de zero e e-mail com espaços; a moderação é a barreira.
- **L1f** contratos v1 **congelados** (77 rotas do M1; M2–M4 só esqueleto). SHA-256 (início): base `a26e3a30`, esquemas `07ecbb98`, index `662162fa`, rota `d8abc57f`, rotas-m1 `63b55627`, rotas-m2-m4 `619f4f73`, fixtures `3111abc1`.
- **L1g** BFF Hono com proteções comuns (503 com configuração inválida ou demo, Origin, CSRF, CSP sem `unsafe-inline`, sem CORS) e agendador sem cron. Bundle 1,9 MB: conferir limite em R4.
- **L1h** Next trocado por Vite + React 19 + Tailwind 4; Zod em modo `jitless` por causa da CSP; JS de 765 KB a reduzir no L2F.
- **L1i** API e telas antigas removidas; `npm run verificar` (lint de todo o código, tipos, testes, build, varreduras de segredos/textos/código antigo e audit). Falhas plantadas detectadas.
- **Verificação final do L1 (CTO):** `ci`, `verificar`, `audit:deps` (0 alertas), `test` (409+33+125+10+5), `test:e2e` (2), `test:db` (254), `test:integracao` (3+17), todos com código 0; contratos iguais; sem processos restantes.

- **L2B1a** (banco das contas, migração 0110): 6 tabelas e 16 RPCs; C12 implementado (par 10, conta 30, IP 50; queda do Auth não conta; reautenticação com contador próprio); 44 casos novos, `test:db` 298. Pendências levadas: consentimentos em tabela própria (L2B1c), papéis e motivo/prazo da suspensão (L4B), retenção e carência (L6B).
- **L2F-a** (base visual, skill impeccable): `PRODUCT.md` e `DESIGN.md` na raiz (inferências marcadas: o Rafael não foi entrevistado), fontes próprias OFL, tema escuro automático, componentes da cartela 2x2 e vitrine só em desenvolvimento. JS 765 → 229 KB. axe sem violação séria nos dois temas; capturas olhadas pelo CTO. Ajuste do CTO: `axe-core` 4.14.1 instalado no web e Tailwind removido.
- **L2B1b** (rotas de contas no BFF, Auth simulado) + migração **0111**: e-mail cifrado (só `balcao_contato` lê), `texto_legal` "rascunho-1", `reservar_email` (teto global diário começa em **0**: nenhum e-mail sai até R5 aprovar o SMTP), `caso_recuperacao`. Rotas sessão/cadastro/confirmar/concluir/login/logout/recuperar/nova-senha/reautenticar. Testes: banco 323, integração 50 (todos os obrigatórios + 11 negativos).
- **L2F-b** (telas de conta): Entrar, Cadastrar (versões dos textos vindas de GET /textos), Confirmar, Concluir, Recuperar, Nova senha, Reautenticar, Conta e Privacidade. Vitest 11, e2e 41, axe sem violação séria; capturas olhadas pelo CTO. Alarme falso do detector de segredos corrigido (constantes `MSG_SENHA_*`; teste guarda).
- **Verificação depois do L2B1b/L2F-b (CTO):** `ci`, `verificar`, `test`, `test:e2e` (41), `audit:deps`, `test:db` (323), `db:migrar` ×2, `test:integracao` (3+50) com código 0; varredura de segredos vazia; contratos e 001/002/0100 inalterados.
- **Verificação depois do L2 (CTO):** `ci`, `verificar`, `test`, `test:e2e`, `audit:deps`, `test:db` (298), `db:migrar` e `test:integracao` com código 0; contratos e migrações 001/002/0100 inalterados.

## Próximos passos
- **L2B1c (contato, consentimentos, textos, conta): concluído** (02/12/2026, conferido pelo CTO). Migração 0112: contato cifrado (só `balcao_contato`), consentimento só por acréscimo, troca de e-mail, canal de e-mail e supressão. Rotas GET/PATCH /conta, contato, consentimentos, /textos/:tipo e troca de e-mail; limite do /auth/confirmar; canal de e-mail degradado (503 neutro **antes** de classificar a conta). Testes: banco 353 (3 vezes seguidas), integração 3+73 (3 vezes seguidas, depois de corrigir uma corrida no teste de recuperação).
  - **Dúvidas registradas:** revogar termos/privacidade só registra (efeito a decidir); contrato v2 precisa de saída própria para confirmar troca de e-mail; contato sem texto legal próprio; hash de texto_legal é do marcador.
  - **Em observação:** um erro de conexão intermitente no `test:db` logo depois do `verificar` (visto 2 vezes pelo agente; não reproduzido pelo CTO em 7 execuções).
- **L3F-a (vitrine, detalhe e perfil): concluído** (02/12/2026, conferido pelo CTO). Início com busca, chips, filtros recolhíveis e grade; detalhe com abas anverso/reverso, lupa por toque e teclado, faixa "Vendida" e aviso de pagamento; perfil público. Vitest 11, e2e 57, axe sem violação séria; capturas olhadas pelo CTO. A home carrega ~194 kB comprimidos (o Zod dos contratos entra já na home).
  - **Lacunas do contrato v1 (decisão do CTO: contrato v2 logo depois do L3B1a):** `TipoPeca` sem medalha/outros (a spec prevê); detalhe público sem `id` do anúncio (necessário para contato e denúncia no L5); busca sem filtro por vendedor (o perfil não lista anúncios).
  - Ajuste visual para o L3F-b: o fundo da foto (`#D9DCE1`) fica claro demais no tema escuro.
- **L3B1a (banco dos anúncios, migração 0120): concluído** (02/12/2026, conferido pelo CTO). 9 tabelas, `interno.transicionar` como único ponto de mudança de estado, 10 RPCs (2 públicas com dono `balcao_leitura`), tipos medalha/outro já aceitos, 15 limites em `config`. O SQL decide igual a `estados.ts`: 49 pares × 9 atores e 40 mil contextos sorteados, sem divergência. `test:db` 374 (2 vezes), integração 76, e2e 57; tudo com código 0.
  - Fica para L3B1b: busca FTS, rotas do BFF, links de mídia, limpeza e carga de 5 mil. L3B2: foto real, cota e A20. L4B: moderação, denúncia, contestação e auditoria imutável. L5: `comprador_id`/`valor` de "vender".
- **Em andamento:** contrato v2 (medalha/outro em TipoPeca, `id` no detalhe público, filtro por vendedor, saída própria da confirmação de troca de e-mail). Depois: L3B1b ‖ L3F-b.
- Depois: L3 a L8. **L2B2, L3B2 e L9 dependem das provas remotas R0 a R5**, que precisam de login do Rafael.
- Pendências leves: filtro de contato (telefone de 9 dígitos por extenso, e-mail com espaços); motivo e prazo da suspensão (L4B); motivos de moderação são hipótese.
