/**
 * Publicação (plano 14): só as recusas. Nada aqui copia o projeto, instala, chama o wrangler ou acessa a rede.
 * Até o L9 o projeto não está registrado, então o script de verdade recusa antes de qualquer passo.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { ErroRecusa } from '../../../scripts/lib/guarda.ts';
import { PASTA_TEMP, conferirPublicacao, lerParametrosPublicacao, lerRegistro, montarSite } from '../../../scripts/lib/publicar.ts';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(aqui, '..', '..', '..');
const HEAD = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: RAIZ, encoding: 'utf8' }).trim();
const OK = ['--commit', HEAD, '--ambiente', 'producao'];
const registro = { projeto: 'balcao-teste', conta: 'Conta Ficticia' };
const tty = { entrada: true, saida: true };
const tmp = fs.mkdtempSync(path.join(PASTA_TEMP, 'balcao-site-teste-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function recusa(f: () => unknown): string {
  let erro: unknown;
  try {
    f();
  } catch (e) {
    erro = e;
  }
  expect(erro, 'deveria ter recusado').toBeInstanceOf(ErroRecusa);
  return (erro as Error).message;
}

describe('parâmetros da publicação', () => {
  it('aceita só --commit <sha40> --ambiente producao', () => {
    expect(lerParametrosPublicacao(OK)).toEqual({ commit: HEAD, ambiente: 'producao' });
    expect(lerParametrosPublicacao([`--commit=${HEAD}`, '--ambiente=producao']).commit).toBe(HEAD);
  });
  it.each([
    ['sem nada', []],
    ['SHA curto', ['--commit', HEAD.slice(0, 12), '--ambiente', 'producao']],
    ['SHA em maiúsculas', ['--commit', HEAD.toUpperCase(), '--ambiente', 'producao']],
    ['ramo no lugar do commit', ['--commit', 'main', '--ambiente', 'producao']],
    ['outro ambiente', ['--commit', HEAD, '--ambiente', 'teste']],
    ['sem ambiente', ['--commit', HEAD]],
    ['opção a mais', [...OK, '--projeto', 'outro']],
    ['pasta escolhida', [...OK, '--pasta', 'D:/']],
    ['repetida', [...OK, '--commit', HEAD]],
  ])('recusa: %s', (_r, args) => {
    recusa(() => lerParametrosPublicacao(args as string[]));
  });
});

describe('conferências antes de copiar', () => {
  const p = lerParametrosPublicacao(OK);
  it('na ordem: variável de banco, terminal, projeto registrado e commit existente', () => {
    expect(recusa(() => conferirPublicacao(p, { env: { DATABASE_URL: 'x' }, tty, registro, existe: () => true }))).toMatch(/RECUSADO/);
    expect(recusa(() => conferirPublicacao(p, { env: {}, tty: { entrada: false, saida: true }, registro, existe: () => true }))).toMatch(/terminal/);
    expect(recusa(() => conferirPublicacao(p, { env: {}, tty, registro: { projeto: null, conta: null }, existe: () => true }))).toMatch(/registrado/);
    expect(recusa(() => conferirPublicacao({ ...p, commit: 'f'.repeat(40) }, { env: {}, tty, registro }))).toMatch(/não existe/);
    expect(conferirPublicacao(p, { env: {}, tty, registro })).toEqual(registro);
  });
  it('o registro do repositório é o do L9 (04/12/2026); nome de projeto fora do padrão vale como nulo', () => {
    expect(lerRegistro()).toEqual({ projeto: 'balcao-numismatico', conta: 'Conta Cloudflare do Rafael' });
    const arq = path.join(tmp, 'registro.json');
    fs.writeFileSync(arq, JSON.stringify({ projeto: '../outro projeto', conta: 'x' }));
    expect(lerRegistro(arq).projeto).toBeNull();
  });
});

describe('pasta do site', () => {
  const montar = (extra: Record<string, string> = {}, semWorker = false) => {
    const raiz = fs.mkdtempSync(path.join(tmp, 'copia-'));
    const arquivos: Record<string, string> = { 'apps/web/dist/index.html': '<!doctype html>', 'apps/web/dist/assets/app.js': 'x', 'apps/bff/dist/_routes.json': '{}', ...extra };
    if (!semWorker) arquivos['apps/bff/dist/_worker.js'] = 'export default {}';
    for (const [n, c] of Object.entries(arquivos)) {
      fs.mkdirSync(path.dirname(path.join(raiz, n)), { recursive: true });
      fs.writeFileSync(path.join(raiz, n), c);
    }
    return raiz;
  };
  it('só o build do web + _worker.js e _routes.json do BFF', () => {
    expect(montarSite(montar()).arquivos).toEqual(['_routes.json', '_worker.js', 'assets/app.js', 'index.html']);
  });
  it('recusa build incompleto, worker vindo do web, mapa de código e arquivo de segredo', () => {
    expect(recusa(() => montarSite(montar({}, true)))).toMatch(/_worker\.js/);
    recusa(() => montarSite(montar({ 'apps/web/dist/_worker.js': 'x' })));
    recusa(() => montarSite(montar({ 'apps/web/dist/assets/app.js.map': '{}' })));
    recusa(() => montarSite(montar({ 'apps/web/dist/.env': 'X=1' })));
    recusa(() => montarSite(montar({ 'apps/web/dist/chave.pem': 'x' })));
  });
});

describe('processo de verdade: npm run publicar recusa sem copiar, sem rede e sem pedir PUBLICAR', () => {
  const rodar = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath,
    ['--import', pathToFileURL(path.join(aqui, 'espiao.mjs')).href, path.join(RAIZ, 'scripts', 'publicar.ts'), ...args], {
      env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', PATH: process.env.PATH ?? '', ...extra },
      input: 'PUBLICAR\n', encoding: 'utf8', cwd: RAIZ, timeout: 60_000,
    });
  const copias = () => fs.readdirSync(PASTA_TEMP).filter((n) => n.startsWith(`balcao-publicar-${HEAD.slice(0, 12)}`));
  it.each([
    ['parâmetros certos, mas sem terminal e sem projeto registrado', OK, {}],
    ['variável de banco no ambiente', OK, { PGPASSWORD: 'x' }],
    ['commit curto', ['--commit', HEAD.slice(0, 7), '--ambiente', 'producao'], {}],
    ['outro ambiente', ['--commit', HEAD, '--ambiente', 'homologacao'], {}],
  ])('%s', (_r, args, extra) => {
    const antes = copias();
    const r = rodar(args as string[], extra as Record<string, string>);
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('ESPIAO_TENTATIVAS_REDE=0');
    expect(r.stdout).not.toMatch(/Digite PUBLICAR|== npm ci|wrangler/);
    expect(copias()).toEqual(antes);
  });
});
