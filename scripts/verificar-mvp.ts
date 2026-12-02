import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Achado, listarArquivos, lerTexto, raizDosArgumentos, relatar } from './lib/varredura.ts';

const CODIGO = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const IMPORTACAO = /(?:\bfrom|\bimport|\brequire\s*\()\s*\(?\s*['"]([^'"]+)['"]/g;
const ESPECIFICADORES_PROIBIDOS: ReadonlyArray<{ nome: string; re: RegExp }> = [
  { nome: 'importa-apps-api', re: /(^|\/)apps\/api(\/|$)|^@balcao\/api(\/|$)/ },
  { nome: 'importa-fastify', re: /^fastify($|\/)|^@fastify\// },
  { nome: 'importa-mock-data', re: /(^|\/)mock-data$/ },
  { nome: 'importa-prompts-antigos', re: /(^|\/)prompts$/ },
  { nome: 'importa-schemas-antigos', re: /(^|\/)schemas$/ },
  { nome: 'importa-next', re: /^next($|\/)/ },
];
const DEPENDENCIAS_PROIBIDAS = ['fastify', '@fastify/cors', 'next', '@balcao/api'];

export function varrerMvp(raiz: string): Achado[] {
  const achados: Achado[] = [];
  for (const arquivo of listarArquivos(raiz)) {
    const nome = path.posix.basename(arquivo);
    if (nome === 'package.json') {
      const texto = lerTexto(raiz, arquivo);
      try {
        const pkg = JSON.parse(texto ?? '{}') as Record<string, unknown>;
        for (const campo of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
          const deps = (pkg[campo] ?? {}) as Record<string, unknown>;
          for (const d of DEPENDENCIAS_PROIBIDAS) if (d in deps) achados.push({ arquivo, linha: 0, regra: `dependencia-${d}` });
        }
        const ws = JSON.stringify(pkg['workspaces'] ?? []);
        if (/apps\/api/.test(ws)) achados.push({ arquivo, linha: 0, regra: 'workspace-apps-api' });
        const scripts = JSON.stringify(pkg['scripts'] ?? {});
        if (/apps\/api/.test(scripts)) achados.push({ arquivo, linha: 0, regra: 'script-apps-api' });
      } catch {
        achados.push({ arquivo, linha: 0, regra: 'package-json-invalido' });
      }
      continue;
    }
    if (!CODIGO.test(arquivo)) continue;
    const texto = lerTexto(raiz, arquivo);
    if (texto === null) continue;
    texto.split(/\r?\n/).forEach((linha, i) => {
      for (const m of linha.matchAll(IMPORTACAO)) {
        const alvo = m[1] ?? '';
        for (const p of ESPECIFICADORES_PROIBIDOS) if (p.re.test(alvo)) achados.push({ arquivo, linha: i + 1, regra: p.nome });
      }
    });
  }
  if (fs.existsSync(path.join(raiz, 'apps', 'api'))) achados.push({ arquivo: 'apps/api', linha: 0, regra: 'pasta-apps-api-existe' });
  return achados;
}

/** `npm ls next fastify @fastify/cors` deve sair com código 1 e sem nenhum pacote listado. */
export function npmLsVazio(raiz: string): Achado[] {
  const r = spawnSync('npm', ['ls', 'next', 'fastify', '@fastify/cors', '--all'], { cwd: raiz, encoding: 'utf8', shell: true });
  const saida = `${r.stdout ?? ''}`;
  const pacotes = saida.split(/\r?\n/).filter((l) => /(next|fastify|@fastify\/cors)@/.test(l));
  if (r.status === 0 || pacotes.length > 0) return [{ arquivo: 'package-lock.json', linha: 0, regra: 'npm-ls-nao-vazio' }];
  return [];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const padrao = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { raiz, sobraArgs } = raizDosArgumentos(process.argv.slice(2), padrao);
  const achados = varrerMvp(raiz);
  if (!sobraArgs.includes('--sem-npm')) achados.push(...npmLsVazio(raiz));
  process.exit(relatar('verificar:mvp', achados));
}
