/**
 * Publicação do site (plano 14, D11): no PC, a partir de um commit exato, numa cópia limpa em D:\Temp (fora do auto-sync).
 * Este módulo só confere e monta; quem copia, instala, verifica, pergunta e chama o wrangler é scripts/publicar.ts.
 * Recusa, ANTES de qualquer cópia ou rede: opção desconhecida, commit fora do formato ou inexistente, ambiente diferente de
 * `producao`, variável de banco no ambiente, terminal não interativo e projeto não registrado (infra/publicacao.json, só no L9).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RAIZ_PROJETO } from './caminhos.ts';
import { ErroRecusa, exigirAmbienteSeguro, type Ambiente } from './guarda.ts';

export const ARQ_REGISTRO = path.join(RAIZ_PROJETO, 'infra', 'publicacao.json');
export const PASTA_TEMP = 'D:\\Temp';

export interface ParametrosPublicacao {
  commit: string;
  ambiente: 'producao';
}
export interface RegistroPublicacao {
  /** Projeto Pages criado pelo painel (Direct Upload, sem Git). */
  projeto: string | null;
  /** Nome da conta Cloudflare, só para mostrar e o Rafael conferir antes de digitar PUBLICAR. */
  conta: string | null;
}

export function lerParametrosPublicacao(args: string[]): ParametrosPublicacao {
  const v = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const bruto = args[i] as string;
    const igual = bruto.indexOf('=');
    const nome = igual > 0 ? bruto.slice(0, igual) : bruto;
    if (nome !== '--commit' && nome !== '--ambiente') throw new ErroRecusa(`opção não aceita: ${/^--?[a-z-]{1,20}$/i.test(nome) ? nome : '(fora do padrão)'}. Só --commit <sha40> --ambiente producao.`);
    if (v.has(nome)) throw new ErroRecusa(`opção repetida: ${nome}.`);
    const valor = igual > 0 ? bruto.slice(igual + 1) : args[++i];
    if (valor === undefined || valor.startsWith('--')) throw new ErroRecusa(`falta o valor de ${nome}.`);
    v.set(nome, valor);
  }
  const commit = v.get('--commit') ?? '';
  const ambiente = v.get('--ambiente') ?? '';
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new ErroRecusa('--commit precisa do SHA completo (40 caracteres, minúsculos).');
  if (ambiente !== 'producao') throw new ErroRecusa('--ambiente só aceita producao.');
  return { commit, ambiente };
}

export function lerRegistro(arq: string = ARQ_REGISTRO): RegistroPublicacao {
  try {
    const j = JSON.parse(fs.readFileSync(arq, 'utf8')) as RegistroPublicacao;
    const nome = (x: unknown) => (typeof x === 'string' && /^[a-z0-9][a-z0-9-]{0,57}$/.test(x) ? x : null);
    return { projeto: nome(j.projeto), conta: typeof j.conta === 'string' && j.conta.length <= 100 ? j.conta : null };
  } catch {
    return { projeto: null, conta: null };
  }
}

export function commitExiste(sha: string, raiz: string = RAIZ_PROJETO): boolean {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: raiz, stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export interface OpcoesConferenciaPublicacao {
  env?: Ambiente;
  tty?: { entrada: boolean; saida: boolean };
  registro?: RegistroPublicacao;
  existe?: (sha: string) => boolean;
}

/** Todas as recusas, na ordem, sem copiar nada nem abrir rede. */
export function conferirPublicacao(p: ParametrosPublicacao, o: OpcoesConferenciaPublicacao = {}): { projeto: string; conta: string } {
  exigirAmbienteSeguro(o.env ?? process.env);
  const tty = o.tty ?? { entrada: process.stdin.isTTY === true, saida: process.stdout.isTTY === true };
  if (!tty.entrada || !tty.saida) throw new ErroRecusa('a publicação só roda num terminal interativo (ela pede PUBLICAR digitado).');
  const r = o.registro ?? lerRegistro();
  if (!r.projeto || !r.conta) throw new ErroRecusa('nenhum projeto Pages registrado em infra/publicacao.json (o registro é feito no L9, pelo CTO).');
  if (!(o.existe ?? commitExiste)(p.commit)) throw new ErroRecusa('o commit informado não existe neste repositório.');
  return { projeto: r.projeto, conta: r.conta };
}

/** Pasta do site = build do web + _worker.js e _routes.json do BFF. Nada mais (nunca a raiz do projeto). */
export function montarSite(raizCopia: string): { pasta: string; arquivos: string[] } {
  const web = path.join(raizCopia, 'apps', 'web', 'dist');
  const bff = path.join(raizCopia, 'apps', 'bff', 'dist');
  for (const x of [path.join(web, 'index.html'), path.join(bff, '_worker.js'), path.join(bff, '_routes.json')]) {
    if (!fs.existsSync(x)) throw new ErroRecusa(`build incompleto: falta ${path.relative(raizCopia, x)}.`);
  }
  if (fs.existsSync(path.join(web, '_worker.js')) || fs.existsSync(path.join(web, '_routes.json'))) throw new ErroRecusa('o build do web não pode trazer _worker.js nem _routes.json.');
  const pasta = path.join(raizCopia, 'publicar-site');
  fs.rmSync(pasta, { recursive: true, force: true });
  fs.cpSync(web, pasta, { recursive: true });
  fs.copyFileSync(path.join(bff, '_worker.js'), path.join(pasta, '_worker.js'));
  fs.copyFileSync(path.join(bff, '_routes.json'), path.join(pasta, '_routes.json'));
  const arquivos = (fs.readdirSync(pasta, { recursive: true }) as string[]).filter((n) => fs.statSync(path.join(pasta, n)).isFile()).map((n) => n.split(path.sep).join('/')).sort();
  const proibido = arquivos.find((n) => /(^|\/)(\.env|.*\.pem|.*\.key|package(-lock)?\.json|node_modules\/|\.git\/|src\/)/.test(n) || /\.map$/.test(n));
  if (proibido) throw new ErroRecusa(`arquivo que não deveria ser publicado: ${proibido}.`);
  return { pasta, arquivos };
}
