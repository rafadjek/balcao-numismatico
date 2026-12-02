import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Mesma regra do detector de segredos do auto-sync: nenhum texto de interface pode parecer chave ou senha. */
const REGRA = /(api[_-]?key|secret|token|senha|password|passwd)\s*[:=]\s*['"][^'"]{8,}['"]/i;

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? arquivos(p) : /\.(tsx?|css)$/.test(n) ? [p] : [];
  });
}

describe('detector de segredos', () => {
  it('nenhum arquivo de apps/web/src casa com a regra', () => {
    const achados = arquivos(__dirname)
      .filter((f) => !f.endsWith('sem-segredo.test.ts'))
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => (REGRA.test(l) ? `${f}:${i + 1}` : '')).filter(Boolean));
    expect(achados).toEqual([]);
  });
});
