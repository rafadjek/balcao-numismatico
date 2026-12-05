/**
 * Regrava na migração 0220 o SHA-256 dos textos legais da versão 2026-12-05 (depois de preencher CONTATO_PRIVACIDADE).
 * Só vale enquanto a 0220 não foi aplicada na produção: versão publicada não se edita, cria-se outra.
 * Uso: node scripts/textos-hash.ts
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TEXTOS } from '../apps/bff/src/textos-legais.ts';

const arq = fileURLToPath(new URL('../infra/db/migrations/0220_textos_legais_v1.sql', import.meta.url));
let s = fs.readFileSync(arq, 'utf8');
for (const t of ['termos', 'privacidade']) {
  const conteudo = TEXTOS[t]?.['2026-12-05']?.conteudo;
  if (!conteudo) throw new Error(`${t} 2026-12-05 sem conteúdo`);
  const h = createHash('sha256').update(conteudo, 'utf8').digest('hex');
  const ini = s.indexOf(`('${t}', '2026-12-05', TIMESTAMPTZ '`);
  if (ini < 0) throw new Error(`linha de ${t} não achada na 0220`);
  const pos = s.indexOf("', '", s.indexOf("TIMESTAMPTZ '", ini) + 13) + 4;
  s = s.slice(0, pos) + h + s.slice(pos + 64);
  console.log(`${t}: ${h}`);
}
fs.writeFileSync(arq, s);
