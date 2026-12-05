-- 0220 (05/12/2026): primeira redação completa dos Termos de uso e da Política de privacidade (versão "2026-12-05").
-- A 0100 a 0210 NÃO são alteradas. Reaplicável (ON CONFLICT DO NOTHING).
--
-- O conteúdo mora em apps/bff/src/textos-legais.ts; aqui fica só o SHA-256 dele (teste: tests/verificacao/textos-legais.test.ts).
-- Continua a_validar_juridicamente = true: o texto não passou por profissional de direito.
-- Declara o C11 (registros do serviço de login guardam e-mail e IP por cerca de 1 dia, fora do alcance do Balcão).
-- Quem já aceitou o rascunho-1 continua com esse aceite registrado; a página Privacidade mostra a versão aceita e permite
-- aceitar a nova. O cadastro e a conclusão passam a exigir a versão nova assim que esta migração entra.
-- ORDEM NA PRODUÇÃO: publicar o site (que já conhece as duas versões) ANTES desta migração; ao contrário, /api/textos
-- responde 503 até o site novo subir.

GRANT balcao_app TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
SET LOCAL ROLE balcao_app;

INSERT INTO balcao.texto_legal (tipo, versao, vigente_desde, conteudo_sha256, a_validar_juridicamente) VALUES
  ('termos', '2026-12-05', TIMESTAMPTZ '2026-12-05 00:00:00-03', '6dd7c11144b703659587b40a836015d1ff03d8bc77268e93c169c77cb6e8a59e', true),
  ('privacidade', '2026-12-05', TIMESTAMPTZ '2026-12-05 00:00:00-03', '16ee84187deecc5128091bc09903347d722a16d969417dbd5e9680477a453953', true)
ON CONFLICT (tipo, versao) DO NOTHING;

RESET ROLE;
DO $$ BEGIN
  EXECUTE pg_catalog.format('REVOKE %I FROM CURRENT_USER GRANTED BY CURRENT_USER', 'balcao_app');
END $$;
