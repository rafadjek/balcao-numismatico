import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? arquivos(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('subcaminhos sem Node (navegador, Worker e Node)', () => {
  const raiz = join(__dirname, '..', 'src');
  for (const sub of ['dominio', 'texto', 'formatos']) {
    it(`${sub} não importa módulos do Node nem usa globais do Node`, () => {
      for (const f of arquivos(join(raiz, sub))) {
        const src = readFileSync(f, 'utf8');
        expect(src, f).not.toMatch(/node:|from\s+['"](?:fs|path|crypto|buffer|os|util|stream|child_process)['"]|require\(|process\.|Buffer\b|__dirname/);
        const importacoes = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
        for (const i of importacoes) expect(i.startsWith('.'), `${f}: ${i}`).toBe(true);
      }
    });
  }
});
