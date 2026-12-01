# Estado atual: Balcão (nome de trabalho)

- **Data:** 01/12/2026
- **Fase:** especificação, identidade visual e plano técnico prontos. Lote L0a (contenção) feito. Nada publicado.

## Decisões do Rafael
- Marketplace aberto, sem ligação com a loja dele; robô pela Evolution API; escopo completo; só serviços gratuitos.

- **Autorização de 01/12/2026 (noite):** seguir com todos os lotes sem esperar por ele. Os bloqueios do plano continuam valendo: nada de publicação, banco, conta ou serviço remoto, nem custo. C1 a C5, C9 e C10 ainda dependem dele.

## Contenção (L0a)
- Removidos: `render.yaml`, `infra/docker-compose.prod.yml` (tinha senhas padrão; continuam no histórico público do Git), o migrador antigo e o assistente que aplicava 001/002. O `configurar-supabase.bat` só mostra um aviso.
- As migrações 001 e 002 não foram alteradas e não devem ser aplicadas. Não se sabe se já estão no Supabase.

## Código atual
- O MVP ainda existe só como base. A tela usa exemplos. A IA antiga inventa uma peça quando falha, e a API não é segura para publicar.
- Não iniciar a API antiga com `DATABASE_URL` preenchida.

## Provas do L0 (código descartável em `D:/Temp/balcao-provas`)
- **L0b, banco: aprovado localmente** (01/12/2026). O CTO rodou tudo 2 vezes, com um banco novo em cada uma: 40/40 testes, código 0, sem processos restantes.
  - PostgreSQL 17.12 real, via `embedded-postgres` 17.12.0-beta.19 (MIT, **versão beta, só para testes**) e `pg` 8.23.1. Acesso só por 127.0.0.1. Recusa variáveis de banco no ambiente.
  - Cinco papéis, RLS, donos e negações conferidos; 26 falhas plantadas foram detectadas. Legado idêntico e fechado. Reaplicar a migração não muda nada.
  - Corridas: 40/40 em cada cenário (10 forçadas por lado + 20 livres), sem deadlock nas operações. Nas livres de expiração x conclusão, a conclusão venceu as 20: a vitória da expiração só foi comprovada nas forçadas.
  - **Achado:** quem executa a migração mantém `ADMIN OPTION` nos 5 papéis. `SET ROLE` direto é negado, mas essa conta pode conceder o acesso a si mesma. A credencial de migração vale como administrador: só no PC, durante a migração, nunca no BFF, no Actions ou na VM. O teste R2 precisa conferir isso no Supabase.
  - **Falta:** Supabase real (R2), com a versão e as permissões dele.
- **L0c, sessão:** em andamento em 01/12/2026.
- **L0d, fotos: aprovado só localmente** (01/12/2026, Node 26.13, Windows; 12/12 testes, código 0). O CTO conferiu por outro método os metadados, a orientação e a aparência das 16 saídas e olhou uma amostra.
  - Arquivos artificiais: JPEG de 12 MP com GPS; JPEG, PNG e WebP de 40 MP. Arquivos com 40 MP + 1 linha são recusados antes da decodificação.
  - `@imagemagick/magick-wasm` 0.0.46 (Apache-2.0): pior tempo de 2,69 s, pico de 381 MB de RSS, WASM de 15,5 MB (5,3 MB com gzip). Não usa threads e a memória ficou estável. **É a primeira opção para R1.**
  - `wasm-vips` 0.0.19 (pacote MIT; licença do libvips embutido a conferir): pior tempo de 0,94 s e pico de 362 MB de RSS. Usa threads e SharedArrayBuffer, e a memória WASM cresceu entre as imagens (reaproveitamento ou vazamento, não esclarecido).
  - Seis das oito saídas de 1600 px passaram da meta de 200 KB, mas não do teto de 600 KB. As de 480 px cumpriram a meta. Refazer a conta de capacidade com fotos reais; com a textura artificial, a estimativa cai de cerca de 4 mil para 2,3 mil fotos.
  - **Falta:** Deno, limites da nuvem (R1), CMYK, transparência e concorrência. O RSS no Windows não equivale à memória da nuvem. Isto **não aprova A13 nem produção**.

## Próximos passos
- Concluir L0c e passar as três provas pelo qa-revisor (G0-local). Depois, L1. Provas remotas R0 a R5 e inventário somente de leitura quando houver login e ambiente isolado. Detalhes em `docs/plano-tecnico.md`, seção 18.
- Antes de abrir ao público: definir o meio de contato quando não há telefone (C1), revisar os textos jurídicos e testar backup e restauração.
