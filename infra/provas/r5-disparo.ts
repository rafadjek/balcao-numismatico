/**
 * Prova R5, parte disparo: o agendador dispara o backup.yml por workflow_dispatch com um token FINO, e o ambiente `backup`
 * só aceita o ramo `producao`. Feito num repositório PÚBLICO e DESCARTÁVEL, sem nenhum segredo (ambiente protegido em
 * repositório privado exige plano pago; o repositório real também é público).
 *
 *   node infra/provas/r5-disparo.ts montar    (gh da conta do Rafael: cria o repositório, os ramos main e producao e o ambiente)
 *   node infra/provas/r5-disparo.ts prova     (token fino em D:\Temp\balcao-provas\r5\disparo-token.txt, só Actions do repo de prova)
 *   node infra/provas/r5-disparo.ts apagar    (apaga o repositório de prova; precisa do escopo delete_repo no gh)
 *
 * O job `prazos` do workflow de prova falha de propósito: o Rafael confere se o e-mail de falha do GitHub chegou e a quem.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dispararBackup } from '../../apps/agendador/src/backup.ts';

const DIR = 'D:\\Temp\\balcao-provas\\r5';
const NOME = 'balcao-r5-disparo';
fs.mkdirSync(DIR, { recursive: true });
const modo = process.argv[2] ?? '';

function gh(args: string[], entrada?: string): { codigo: number; saida: string } {
  const r = spawnSync('gh', args, { encoding: 'utf8', windowsHide: true, input: entrada, timeout: 120_000 });
  return { codigo: r.status ?? -1, saida: (r.stdout ?? '').trim() };
}
function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args[0]} falhou`);
}
const dono = gh(['api', 'user', '--jq', '.login']).saida;
if (!/^[A-Za-z0-9-]{1,39}$/.test(dono)) throw new Error('gh sem login');
const REPO = `${dono}/${NOME}`;
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Mesmo nome, gatilho e guarda do backup.yml real; sem segredo, sem checkout, só ubuntu (minutos gratuitos).
const WORKFLOW = `# Prova R5 (descartável): mesmas regras de disparo do backup.yml do Balcão, sem segredo nenhum.
name: backup
on:
  workflow_dispatch:
    inputs:
      modos:
        description: Modos
        required: true
        default: diario,completo,limpeza
        type: string
permissions:
  contents: read
jobs:
  backup:
    if: github.ref == 'refs/heads/producao'
    runs-on: ubuntu-latest
    environment: backup
    steps:
      - run: echo "disparo recebido no ramo producao"
  # Sem a guarda do if: prova que o próprio ambiente recusa outro ramo.
  ambiente:
    runs-on: ubuntu-latest
    environment: backup
    steps:
      - run: echo "ambiente liberado"
  prazos:
    if: github.ref == 'refs/heads/producao'
    runs-on: ubuntu-latest
    environment: backup
    steps:
      - run: |
          echo "falha de propósito: credencial a 14 dias do vencimento"
          exit 1
`;

if (modo === 'montar') {
  if (gh(['repo', 'view', REPO, '--json', 'name']).codigo === 0) throw new Error('o repositório de prova já existe');
  const c = gh(['repo', 'create', REPO, '--public', '--description', 'Prova descartável do Balcão (R5): disparo do backup. Sem segredos; será apagado.']);
  if (c.codigo !== 0) throw new Error('não criou o repositório');
  const tmp = fs.mkdtempSync(path.join(DIR, 'repo-'));
  fs.mkdirSync(path.join(tmp, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.github', 'workflows', 'backup.yml'), WORKFLOW);
  fs.writeFileSync(path.join(tmp, 'README.md'), '# Prova descartável (R5)\n\nSó testa o disparo do backup por token fino e a trava do ambiente `backup` no ramo `producao`. Sem segredos.\n');
  git(tmp, ['init', '-q', '-b', 'main']);
  git(tmp, ['add', '.']);
  git(tmp, ['-c', 'user.name=Balcao prova', '-c', 'user.email=prova@example.com', 'commit', '-q', '-m', 'prova R5']);
  git(tmp, ['remote', 'add', 'origin', `https://github.com/${REPO}.git`]);
  git(tmp, ['push', '-q', 'origin', 'main']);
  git(tmp, ['push', '-q', 'origin', 'main:producao']);
  fs.rmSync(tmp, { recursive: true, force: true });
  const amb = gh(['api', '-X', 'PUT', `repos/${REPO}/environments/backup`, '--input', '-'], JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }));
  const pol = gh(['api', '-X', 'POST', `repos/${REPO}/environments/backup/deployment-branch-policies`, '-f', 'name=producao', '-f', 'type=branch']);
  console.log(amb.codigo === 0 && pol.codigo === 0 ? `OK   montado: https://github.com/${REPO} (ambiente backup só no ramo producao)` : 'FALHOU ao criar o ambiente');
  console.log('Agora: token fino só deste repositório, permissão Actions = leitura e escrita, salvo em r5\\disparo-token.txt');
  process.exit(amb.codigo === 0 && pol.codigo === 0 ? 0 : 1);
}

if (modo === 'apagar') {
  const r = gh(['repo', 'delete', REPO, '--yes']);
  console.log(r.codigo === 0 ? `OK   ${REPO} apagado` : 'FALHOU: rode "gh auth refresh -s delete_repo" e tente de novo');
  process.exit(r.codigo === 0 ? 0 : 1);
}

if (modo !== 'prova') {
  console.log('uso: node infra/provas/r5-disparo.ts montar|prova|apagar');
  process.exit(2);
}

const TOKEN = fs.readFileSync(path.join(DIR, 'disparo-token.txt'), 'utf8').trim();
if (!/^github_pat_[A-Za-z0-9_]{40,}$/.test(TOKEN)) throw new Error('disparo-token.txt precisa ser um token FINO (github_pat_...)');
const res: Record<string, unknown> = { quando: new Date().toISOString(), repo: REPO };
let falhas = 0;
const conferir = (nome: string, ok: boolean, obs: unknown = '') => {
  res[nome] = { ok, obs };
  if (!ok) falhas++;
  console.log(`${ok ? 'OK  ' : 'FALHOU'} ${nome} ${typeof obs === 'string' ? obs : JSON.stringify(obs)}`);
};
const comToken = (url: string, init: RequestInit = {}) =>
  fetch(`https://api.github.com${url}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'balcao-prova-r5', ...(init.headers ?? {}) } });

/** Espera a execução mais nova (depois de `desde`) terminar e devolve a conclusão de cada job. */
async function aguardarExecucao(desde: number, ramo: string): Promise<Record<string, string> | null> {
  for (let i = 0; i < 60; i++) {
    await espera(5000);
    const runs = JSON.parse(gh(['api', `repos/${REPO}/actions/runs?event=workflow_dispatch&branch=${ramo}&per_page=5`]).saida || '{}') as { workflow_runs?: { id: number; status: string; created_at: string }[] };
    const run = (runs.workflow_runs ?? []).find((r) => Date.parse(r.created_at) >= desde - 5000);
    if (!run || run.status !== 'completed') continue;
    const jobs = JSON.parse(gh(['api', `repos/${REPO}/actions/runs/${run.id}/jobs`]).saida || '{}') as { jobs?: { name: string; conclusion: string | null }[] };
    if (!jobs.jobs?.length || jobs.jobs.some((j) => j.conclusion === null)) continue; // a execução termina um instante antes dos jobs
    return Object.fromEntries(jobs.jobs.map((j) => [j.name, String(j.conclusion)]));
  }
  return null;
}

try {
  // Vencimento do token fino (o GitHub devolve no cabeçalho) e alcance: só o repositório de prova.
  const eu = await comToken(`/repos/${REPO}`);
  const vence = eu.headers.get('github-authentication-token-expiration');
  conferir('token fino lê o repositório de prova', eu.status === 200, `http ${eu.status}`);
  conferir('vencimento do token conhecido', !!vence, vence ?? 'sem data (sem vencimento?)');
  res.tokenVence = vence;
  const outro = await comToken(`/repos/${dono}/balcao-numismatico/actions/workflows/backup.yml/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'producao', inputs: { modos: 'diario' } }) });
  conferir('token NÃO dispara o backup do repositório real', outro.status === 403 || outro.status === 404, `http ${outro.status}`);
  const escrita = await comToken(`/repos/${REPO}/contents/x.txt`, { method: 'PUT', body: JSON.stringify({ message: 'x', content: 'eA==' }) });
  conferir('token NÃO escreve código no repositório de prova', escrita.status === 403 || escrita.status === 404, `http ${escrita.status}`);

  // Disparo pelo código REAL do agendador (sempre no ramo producao).
  const t0 = Date.now();
  const d = await dispararBackup({ GITHUB_DISPATCH_TOKEN: TOKEN, GITHUB_REPO: REPO }, 'diario');
  conferir('dispararBackup() do agendador = 204', d.ok && d.status === 204, `http ${d.status}`);
  const jobsProd = await aguardarExecucao(t0, 'producao');
  conferir('no ramo producao: backup e ambiente rodam', jobsProd?.backup === 'success' && jobsProd?.ambiente === 'success', jobsProd ?? 'sem execução');
  conferir('no ramo producao: prazos falha de propósito (gera o e-mail do GitHub)', jobsProd?.prazos === 'failure', jobsProd?.prazos ?? '');

  // Disparo na main (com o gh do dono, que pode tudo): o if pula o backup e o ambiente recusa o job sem guarda.
  const t1 = Date.now();
  const m = gh(['api', '-X', 'POST', `repos/${REPO}/actions/workflows/backup.yml/dispatches`, '-f', 'ref=main', '-f', 'inputs[modos]=diario']);
  conferir('disparo na main aceito pela API (a trava é no workflow)', m.codigo === 0);
  const jobsMain = await aguardarExecucao(t1, 'main');
  conferir('na main: backup e prazos pulados pelo if', jobsMain?.backup === 'skipped' && jobsMain?.prazos === 'skipped', jobsMain ?? 'sem execução');
  conferir('na main: o ambiente recusa o job sem guarda', jobsMain?.ambiente === 'failure', jobsMain?.ambiente ?? '');
} catch (e) {
  conferir('erro inesperado', false, (e as Error).message);
}
res.falhas = falhas;
const arq = path.join(DIR, `disparo-${Date.now()}.json`);
fs.writeFileSync(arq, JSON.stringify(res, null, 2));
console.log(`\n${falhas === 0 ? 'PROVA DO DISPARO OK' : `${falhas} FALHA(S)`}  (${arq})`);
console.log('Conferir: chegou o e-mail "Run failed: backup" do GitHub? Em qual endereço?');
process.exit(falhas === 0 ? 0 : 1);
