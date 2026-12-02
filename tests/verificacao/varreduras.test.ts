import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { varrerMvp } from '../../scripts/verificar-mvp.ts';
import { varrerSegredos } from '../../scripts/verificar-segredos.ts';
import { varrerTextos } from '../../scripts/verificar-textos.ts';

// Arquivos plantados ficam FORA do repositório. Os valores falsos são montados em partes
// para este arquivo não disparar o detector de segredos do auto-sync nem as varreduras.
const PASTA = 'D:\\Temp\\balcao-l1i\\plantados';
const RAIZ = path.resolve(import.meta.dirname, '..', '..');

function gravar(rel: string, conteudo: string): void {
  const alvo = path.join(PASTA, rel);
  fs.mkdirSync(path.dirname(alvo), { recursive: true });
  fs.writeFileSync(alvo, conteudo, 'utf8');
}

function cli(script: string, raiz: string, extra: string[] = []): number {
  return spawnSync(process.execPath, [path.join(RAIZ, 'scripts', script), '--raiz', raiz, ...extra], { encoding: 'utf8' }).status ?? -1;
}

const regras = (a: { regra: string }[]) => new Set(a.map((x) => x.regra));

let criouPasta = false;
beforeAll(() => {
  fs.rmSync(PASTA, { recursive: true, force: true });
  criouPasta = true;
  // segredos falsos, em partes
  gravar('segredos/src/chave.ts', [
    '// ' + '-----BEGIN ' + 'RSA PRIVATE' + ' KEY-----',
    'const a = "' + 'AKI' + 'A' + 'ABCDEFGHIJKLMNOP' + '";',
    'const b = "' + 'ghp' + '_' + 'a'.repeat(36) + '";',
    'const c = "' + 'github' + '_pat_' + 'b'.repeat(30) + '";',
    'const d = "' + 'sk' + '-' + 'c'.repeat(30) + '";',
    'const ' + 'senha' + ' = "' + 'valor-longo-123' + '";',
  ].join('\n'));
  gravar('segredos/.env', 'X=1\n');
  gravar('segredos/certificados/ca.pem', 'x');
  gravar('segredos/.env.example', 'X=\n');
  // em teste, a atribuição genérica é ignorada
  gravar('segredos/tests/a.test.ts', 'const ' + 'senha' + ' = "' + 'valor-longo-123' + '";\n');
  // textos proibidos
  gravar('textos/apps/web/src/tela.tsx', [
    '<p>12 curtidas</p>', '<p>300 visualizações</p>', '<p>Em 10x sem juros: parcelamento</p>',
    '<p>Potencial de lucro alto</p>', '<p>Raridade R5</p>', '<span>Verificado</span>', '<span>selo ouro</span>',
    '<p>Peça autêntica</p>', 'const ' + 'x = ANUNCIOS' + '_SEED;', 'const l = "https://' + 'wa' + '.me/5511999991234";', '<p>(11) 99999-1234</p>',
  ].join('\n'));
  gravar('textos/apps/bff/dist/x.js', 'var t = "curtidas";\n');
  gravar('textos/apps/web/dist/index.js', 'var t = "raridade";\n');
  // exceção do texto legal e palavras comuns que não são selo
  gravar('textos-ok/apps/web/src/legal.tsx', '<p>O Balcão não garante a autenticidade das peças.</p>\n<p>Faça a autenticação por e-mail. Moeda de ouro.</p>\n');
  // restos do MVP
  gravar('mvp/apps/web/src/a.ts', [
    'import { x } ' + "from '" + '../../api/../apps/' + "api/src/server';",
    'import f ' + "from '" + 'fastify' + "';",
    'import c ' + "from '" + '@fastify/' + "cors';",
    'import m ' + "from '" + './mock' + "-data';",
    'import p ' + "from '" + './prom' + "pts';",
    'const s = require(' + "'" + './sche' + "mas');",
  ].join('\n'));
  gravar('mvp/apps/web/package.json', JSON.stringify({ dependencies: { fastify: '5', next: '15' } }));
  gravar('mvp/apps/api/package.json', '{}');
  gravar('mvp/package.json', JSON.stringify({ workspaces: ['apps/api'], scripts: { 'dev:api': 'npm --workspace=apps/api run dev' } }));
  // pasta limpa
  gravar('limpo/apps/web/src/ok.ts', 'export const ok = 1;\n');
});

afterAll(() => {
  // apaga só a pasta criada por este teste
  if (criouPasta) fs.rmSync(PASTA, { recursive: true, force: true });
});

describe('varreduras detectam falhas plantadas (arquivos fora do repositório)', () => {
  it('verificar:segredos acusa cada formato, .env e certificado, e ignora .env.example e teste genérico', () => {
    const a = varrerSegredos(path.join(PASTA, 'segredos'));
    expect(regras(a)).toEqual(new Set(['chave-privada', 'aws-akia', 'github-ghp', 'github-pat', 'chave-sk', 'atribuicao-segredo', 'arquivo-de-segredo-ou-certificado']));
    expect(a.length).toBe(8);
    expect(a.some((x) => x.arquivo.includes('example') || x.arquivo.includes('tests/'))).toBe(false);
    expect(cli('verificar-segredos.ts', path.join(PASTA, 'segredos'))).toBe(1);
  });

  it('verificar:textos acusa todos os termos proibidos em src e dist', () => {
    const a = varrerTextos(path.join(PASTA, 'textos'));
    expect(regras(a)).toEqual(new Set(['curtidas', 'visualizacoes', 'parcelamento', 'potencial-de-lucro', 'raridade', 'selo-verificado', 'selo-ouro-prata-bronze', 'autentico', 'anuncios-seed', 'wa-me', 'telefone-ficticio']));
    expect(a.length).toBe(14);
    expect(a.some((x) => x.arquivo.includes('/dist/'))).toBe(true);
    expect(cli('verificar-textos.ts', path.join(PASTA, 'textos'))).toBe(1);
  });

  it('verificar:textos libera só o texto legal que nega a garantia', () => {
    expect(varrerTextos(path.join(PASTA, 'textos-ok'))).toEqual([]);
    expect(cli('verificar-textos.ts', path.join(PASTA, 'textos-ok'))).toBe(0);
  });

  it('verificar:mvp acusa importações, dependências, workspace, script e a pasta apps/api', () => {
    const a = varrerMvp(path.join(PASTA, 'mvp'));
    expect(regras(a)).toEqual(new Set(['importa-apps-api', 'importa-fastify', 'importa-mock-data', 'importa-prompts-antigos', 'importa-schemas-antigos', 'dependencia-fastify', 'dependencia-next', 'workspace-apps-api', 'script-apps-api', 'pasta-apps-api-existe']));
    expect(a.length).toBe(11);
    expect(cli('verificar-mvp.ts', path.join(PASTA, 'mvp'), ['--sem-npm'])).toBe(1);
  });

  it('pasta limpa passa nas três varreduras', () => {
    const limpo = path.join(PASTA, 'limpo');
    expect(varrerSegredos(limpo)).toEqual([]);
    expect(varrerTextos(limpo)).toEqual([]);
    expect(varrerMvp(limpo)).toEqual([]);
    expect(cli('verificar-segredos.ts', limpo)).toBe(0);
    expect(cli('verificar-mvp.ts', limpo, ['--sem-npm'])).toBe(0);
  });
});
