import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TEXTOS } from '../../apps/bff/src/textos-legais.ts';
import { varrerTextos } from '../../scripts/verificar-textos.ts';

const MIGRACOES = ['0220_textos_legais_v1.sql', '0420_publicacao_automatica.sql'].map((m) => fileURLToPath(new URL(`../../infra/db/migrations/${m}`, import.meta.url)));
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('textos legais', () => {
  it('cada versão registrada na 0220 e na 0420 tem o mesmo SHA-256 do conteúdo servido pelo BFF', () => {
    const sql = MIGRACOES.map((m) => fs.readFileSync(m, 'utf8')).join('\n');
    const linhas = [...sql.matchAll(/\('(termos|privacidade)', '([^']+)', TIMESTAMPTZ '[^']+', '([0-9a-f]{64})'/g)];
    expect(linhas.length).toBe(3);
    for (const [, tipo, versao, hash] of linhas) {
      const t = TEXTOS[tipo as string]?.[versao as string];
      expect(t, `${tipo} ${versao} sem conteúdo no BFF`).toBeDefined();
      expect(sha((t as { conteudo: string }).conteudo), `${tipo} ${versao}: o texto mudou; versão publicada não se edita, crie outra`).toBe(hash);
    }
  });

  it('conteúdo no formato que a tela lê: blocos, "## " só em linha própria, sem HTML, dentro do limite do contrato', () => {
    for (const versoes of Object.values(TEXTOS)) {
      for (const [versao, t] of Object.entries(versoes)) {
        expect(t.conteudo.length).toBeLessThanOrEqual(50_000);
        expect(t.titulo.length).toBeLessThanOrEqual(120);
        if (versao === 'rascunho-1') continue;
        expect(t.conteudo).not.toMatch(/<[a-z/]/i);
        expect(t.conteudo).not.toMatch(/\r/);
        expect(t.conteudo).not.toMatch(/\n{3,}/);
        expect(t.conteudo).not.toMatch(/[^\n]## /);
      }
    }
  });

  it('nenhum termo proibido (A10) no arquivo dos textos', () => {
    const raiz = fileURLToPath(new URL('../..', import.meta.url));
    expect(varrerTextos(raiz).filter((a) => a.arquivo.includes('textos-legais') || a.arquivo.includes('paginas/'))).toEqual([]);
  });
});
