import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface Excecao {
  pacote: string;
  motivo: string;
  alcance: string;
  prazo: string;
  aceite: string;
}

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arquivoExcecoes = path.join(raiz, 'audit-excecoes.json');

function lerExcecoes(): Excecao[] {
  const dados = JSON.parse(fs.readFileSync(arquivoExcecoes, 'utf8')) as { excecoes?: Excecao[] };
  const lista = dados.excecoes ?? [];
  for (const e of lista) {
    if (!e.pacote || !e.motivo || !e.alcance || !e.prazo || !e.aceite) throw new Error('Exceção incompleta em audit-excecoes.json (pacote, motivo, alcance, prazo e aceite são obrigatórios).');
    if (new Date(e.prazo).getTime() < Date.now()) throw new Error(`Exceção vencida para ${e.pacote}.`);
  }
  return lista;
}

const excecoes = lerExcecoes();
const r = spawnSync('npm', ['audit', '--json'], { cwd: raiz, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024 });
let relatorio: { vulnerabilities?: Record<string, { severity: string }>; error?: unknown };
try {
  relatorio = JSON.parse(r.stdout);
} catch {
  console.error('audit:deps: não foi possível ler a resposta do npm audit (sem internet?).');
  process.exit(2);
}
if (relatorio.error) {
  console.error('audit:deps: o npm audit devolveu erro (sem internet?).');
  process.exit(2);
}
const graves = Object.entries(relatorio.vulnerabilities ?? {}).filter(([nome, v]) => (v.severity === 'high' || v.severity === 'critical') && !excecoes.some((e) => e.pacote === nome));
if (graves.length > 0) {
  for (const [nome, v] of graves) console.error(`audit:deps: ${nome} (${v.severity})`);
  process.exit(1);
}
console.log(`audit:deps: nenhum alerta alto ou crítico (${excecoes.length} exceção(ões) registrada(s)).`);
