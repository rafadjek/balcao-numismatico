import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Um achado nunca carrega o valor encontrado, só o arquivo, a linha e o nome da regra. */
export interface Achado {
  arquivo: string;
  linha: number;
  regra: string;
}

const PASTAS_IGNORADAS = new Set(['node_modules', '.git', '.next', 'test-results', 'playwright-report', 'coverage']);
const EXTENSOES_BINARIAS = /\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|pdf|zip|gz|wasm|mp4|mp3|lock)$/i;
const TAMANHO_MAXIMO = 2 * 1024 * 1024;

export function normalizar(p: string): string {
  return p.split(path.sep).join('/');
}

function ehRaizGit(raiz: string): boolean {
  const r = spawnSync('git', ['-C', raiz, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (r.status !== 0) return false;
  return path.resolve(r.stdout.trim()) === path.resolve(raiz) || fs.existsSync(path.join(raiz, '.git'));
}

function percorrer(base: string, dir: string, saida: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!PASTAS_IGNORADAS.has(e.name)) percorrer(base, path.join(dir, e.name), saida);
    } else if (e.isFile()) {
      saida.push(normalizar(path.relative(base, path.join(dir, e.name))));
    }
  }
}

/** Arquivos rastreados e não ignorados (repositório Git), ou todos os arquivos de uma pasta avulsa. */
export function listarArquivos(raiz: string): string[] {
  const r = path.resolve(raiz);
  if (ehRaizGit(r) && fs.existsSync(path.join(r, '.git'))) {
    const out = spawnSync('git', ['-C', r, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (out.status === 0) {
      return out.stdout
        .split('\0')
        .filter((f) => f.length > 0 && fs.existsSync(path.join(r, f)))
        .sort();
    }
  }
  const lista: string[] = [];
  percorrer(r, r, lista);
  return lista.sort();
}

export function lerTexto(raiz: string, arquivo: string): string | null {
  if (EXTENSOES_BINARIAS.test(arquivo)) return null;
  const caminho = path.join(raiz, arquivo);
  try {
    if (fs.statSync(caminho).size > TAMANHO_MAXIMO) return null;
    const bruto = fs.readFileSync(caminho);
    if (bruto.includes(0)) return null;
    return bruto.toString('utf8');
  } catch {
    return null;
  }
}

/** Lê `--raiz <pasta>` da linha de comando; sem ele, usa a raiz do projeto. */
export function raizDosArgumentos(argv: string[], padrao: string): { raiz: string; sobraArgs: string[] } {
  const i = argv.indexOf('--raiz');
  if (i >= 0 && argv[i + 1]) {
    return { raiz: path.resolve(argv[i + 1] as string), sobraArgs: argv.filter((_, k) => k !== i && k !== i + 1) };
  }
  return { raiz: padrao, sobraArgs: argv };
}

export function relatar(nome: string, achados: Achado[]): number {
  if (achados.length === 0) {
    console.log(`${nome}: nenhum achado.`);
    return 0;
  }
  for (const a of achados) console.error(`${nome}: ${a.arquivo}:${a.linha} regra ${a.regra}`);
  console.error(`${nome}: ${achados.length} achado(s).`);
  return 1;
}
