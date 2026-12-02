/**
 * npm.cmd run publicar -- --commit <sha40> --ambiente producao
 *
 * Plano 14: confere tudo (scripts/lib/publicar.ts); copia o commit com `git archive` para uma pasta nova em D:\Temp; `npm ci`
 * sem scripts de instalação; `npm run verificar` (inclui o build); monta a pasta do site (web + _worker.js); mostra conta, projeto,
 * commit e arquivos; pede PUBLICAR digitado; publica SÓ essa pasta com o wrangler (rodando dentro dela) e testa o endereço.
 * Até o L9 o projeto não está registrado (infra/publicacao.json): o script recusa antes de copiar qualquer coisa.
 * Migração e Edge Function são ações separadas, antes do site. Depois do teste, o CTO atualiza `producao` à mão.
 */
import { CODIGO_SAIDA_RECUSA, ErroRecusa, exigirAmbienteSeguro } from './lib/guarda.ts';

try {
  exigirAmbienteSeguro();
} catch (e) {
  console.error((e as Error).message);
  process.exit(CODIGO_SAIDA_RECUSA);
}

const { spawnSync } = await import('node:child_process');
const crypto = await import('node:crypto');
const fs = await import('node:fs');
const path = await import('node:path');
const readline = await import('node:readline/promises');
const { RAIZ_PROJETO } = await import('./lib/caminhos.ts');
const { PASTA_TEMP, conferirPublicacao, lerParametrosPublicacao, montarSite } = await import('./lib/publicar.ts');

// Versão exata (não está no lockfile: o wrangler só existe na hora de publicar). [A CONFIRMAR L9] conferir a versão antes de usar.
const WRANGLER = '4.170.0';

function passo(nome: string, cmd: string, args: string[], cwd: string): void {
  console.log(`\n== ${nome} ==`);
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32', windowsHide: true });
  if (r.status !== 0) throw new Error(`${nome} falhou (código ${r.status ?? 'sinal'}).`);
}

let copia: string | null = null;
try {
  const p = lerParametrosPublicacao(process.argv.slice(2));
  const { projeto, conta } = conferirPublicacao(p);
  copia = path.join(PASTA_TEMP, `balcao-publicar-${p.commit.slice(0, 12)}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(copia, { recursive: true });
  const tar = path.join(copia, '..', `${path.basename(copia)}.tar`);
  passo('cópia limpa do commit', 'git', ['archive', '--format=tar', `--output=${tar}`, p.commit], RAIZ_PROJETO);
  passo('extrair', 'tar', ['-xf', tar, '-C', copia], copia);
  fs.rmSync(tar, { force: true });
  passo('npm ci', 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], copia);
  passo('verificar (inclui build)', 'npm', ['run', 'verificar'], copia);
  const site = montarSite(copia);
  console.log(`\nConta Cloudflare: ${conta}\nProjeto Pages: ${projeto}\nCommit: ${p.commit}\nPasta: ${site.pasta}\nArquivos (${site.arquivos.length}):`);
  for (const a of site.arquivos.slice(0, 60)) console.log(`  ${a}`);
  if (site.arquivos.length > 60) console.log(`  ... e mais ${site.arquivos.length - 60}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const resposta = (await rl.question('\nDigite PUBLICAR para publicar esta pasta (qualquer outra coisa cancela): ')).trim();
  rl.close();
  if (resposta !== 'PUBLICAR') throw new ErroRecusa('cancelado: nada foi publicado.');
  passo('publicar (wrangler, só a pasta do site)', 'npx', ['--yes', `wrangler@${WRANGLER}`, 'pages', 'deploy', '.', `--project-name=${projeto}`, '--branch=main', `--commit-hash=${p.commit}`, '--commit-dirty=false'], site.pasta);
  const r = await fetch(`https://${projeto}.pages.dev/`, { redirect: 'manual' });
  console.log(`\nTeste do endereço: HTTP ${r.status}. ${r.status === 200 ? 'OK.' : 'CONFERIR: o site não respondeu 200 (a revisão anterior continua disponível para voltar no painel).'}`);
  console.log('Depois de conferir, atualize o ramo producao para este commit (ação explícita do CTO).');
  process.exitCode = r.status === 200 ? 0 : 1;
} catch (e) {
  console.error(e instanceof ErroRecusa ? e.message : `ERRO: ${(e as Error).message}`);
  process.exitCode = e instanceof ErroRecusa ? CODIGO_SAIDA_RECUSA : 1;
} finally {
  if (copia) fs.rmSync(copia, { recursive: true, force: true });
}
