/**
 * Revisão estática dos workflows (plano 12 e 14, L7): só workflow_dispatch, actions por SHA, permissões mínimas, segredos só no
 * job do ambiente `backup` e só em `env:` de passo (nunca na linha de comando), nada de artefato/cache/set -x/pull_request_target,
 * entrada do usuário nunca interpolada direto no script e downloads com hash conferido. Lido como texto, linha a linha.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(import.meta.dirname, '..', '..', '.github', 'workflows');
const arquivos = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n)).sort() : [];
const ler = (n: string): string => fs.readFileSync(path.join(DIR, n), 'utf8');

/** Jobs: nome -> linhas (do `  nome:` até o próximo job de mesmo recuo). */
function jobs(txt: string): Map<string, string[]> {
  const linhas = txt.split(/\r?\n/);
  const ini = linhas.findIndex((l) => /^jobs:\s*$/.test(l));
  const m = new Map<string, string[]>();
  let atual: string | null = null;
  for (const l of linhas.slice(ini + 1)) {
    const j = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (j) { atual = j[1] as string; m.set(atual, []); continue; }
    if (atual && l.trim() && !l.trimStart().startsWith('#')) m.get(atual)?.push(l);
  }
  return m;
}
/** Linhas de comando (`run:` e as de bloco abaixo dele). */
function linhasDeRun(job: string[]): string[] {
  const out: string[] = [];
  let recuo = -1;
  for (const l of job) {
    const r = /^(\s*)(?:- )?run:\s*(.*)$/.exec(l);
    if (r) { recuo = (r[1] as string).length; if ((r[2] as string) !== '|') out.push(r[2] as string); continue; }
    if (recuo >= 0 && l.search(/\S/) > recuo) out.push(l.trim());
    else recuo = -1;
  }
  return out;
}

describe('workflows do GitHub', () => {
  it('existem só os dois previstos', () => {
    expect(arquivos).toEqual(['backup.yml', 'verificar.yml']);
  });

  for (const nome of ['backup.yml', 'verificar.yml']) {
    describe(nome, () => {
      const txt = arquivos.includes(nome) ? ler(nome) : '';
      const semComentario = txt.split(/\r?\n/).filter((l) => !l.trimStart().startsWith('#')).join('\n');
      it('só workflow_dispatch: sem push, pull_request, pull_request_target, schedule ou workflow_run', () => {
        const on = /\non:\s*\n((?: {2}.*\n|\s*\n)+)/.exec(`\n${semComentario}\n`)?.[1] ?? '';
        const gatilhos = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((x) => x[1]);
        expect(gatilhos).toEqual(['workflow_dispatch']);
        expect(semComentario).not.toMatch(/pull_request|schedule:|workflow_run|repository_dispatch|push:/);
      });
      it('permissões mínimas no topo (só leitura) e nenhuma escrita em lugar nenhum', () => {
        expect(semComentario).toMatch(/^permissions:\n {2}contents: read\n/m);
        expect(semComentario).not.toMatch(/:\s*write\b|write-all|id-token/);
      });
      it('toda action fixada por SHA de 40 caracteres; checkout sem guardar credencial', () => {
        const usos = [...semComentario.matchAll(/uses:\s*(\S+)/g)].map((x) => x[1] as string);
        expect(usos.length).toBeGreaterThan(0);
        for (const u of usos) expect(u, u).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+@[0-9a-f]{40}$/);
        const checkouts = (semComentario.match(/actions\/checkout@/g) ?? []).length;
        expect((semComentario.match(/persist-credentials: false/g) ?? []).length).toBe(checkouts);
      });
      it('sem artefato, cache, depuração, set -x ou saída detalhada', () => {
        expect(semComentario).not.toMatch(/upload-artifact|actions\/cache|cache:|set -x|Set-PSDebug|ACTIONS_STEP_DEBUG|ACTIONS_RUNNER_DEBUG|--verbose|-vv/);
      });
      it('comandos nunca interpolam ${{ }} (entrada, segredo ou evento vão só por env:)', () => {
        for (const linhas of jobs(semComentario).values()) {
          for (const l of linhasDeRun(linhas)) expect(l, l).not.toMatch(/\$\{\{/);
        }
      });
      it('download só com hash SHA-256 conferido', () => {
        const baixa = (semComentario.match(/Invoke-WebRequest|curl |wget /g) ?? []).length;
        expect((semComentario.match(/Get-FileHash[^\n]*SHA256[^\n]*-ne '[0-9a-f]{64}'/g) ?? []).length).toBe(baixa);
      });
    });
  }

  it('verificar.yml não recebe segredo nem ambiente', () => {
    const t = ler('verificar.yml');
    expect(t).not.toMatch(/secrets\.|environment:/);
  });

  it('backup.yml: segredos só nos jobs do ambiente backup, restritos a producao; a verificação roda sem segredos', () => {
    const j = jobs(ler('backup.yml'));
    expect([...j.keys()].sort()).toEqual(['backup', 'prazos', 'verificacao']);
    for (const [nome, linhas] of j) {
      const txt = linhas.join('\n');
      const temSegredo = /secrets\./.test(txt);
      if (nome === 'verificacao') {
        expect(temSegredo).toBe(false);
        expect(txt).not.toMatch(/environment:/);
        continue;
      }
      expect(txt).toMatch(/^ {4}environment: backup$/m);
      expect(txt).toMatch(/^ {4}if: github\.ref == 'refs\/heads\/producao'$/m);
      // todo segredo é uma linha `NOME: ${{ secrets.NOME }}` dentro de env: de passo
      for (const l of linhas.filter((x) => /secrets\./.test(x))) expect(l, l).toMatch(/^ {10}([A-Z_]+): \$\{\{ secrets\.\1 \}\}$/);
    }
    // o job de backup recebe exatamente os segredos que o executor tira do ambiente
    const nomes = (j.get('backup') ?? []).flatMap((l) => /secrets\.([A-Z_]+)/.exec(l)?.[1] ?? []).sort();
    expect(nomes).toEqual(['AGE_DESTINATARIO_PUBLICO', 'BACKUP_DATABASE_URL', 'BACKUP_HMAC', 'BFF_URL', 'RCLONE_CONFIG', 'SUPABASE_CA_CERT']);
    const prazos = (j.get('prazos') ?? []).flatMap((l) => /secrets\.([A-Z_]+)/.exec(l)?.[1] ?? []).sort();
    expect(prazos).toEqual(['BACKUP_DATABASE_URL', 'SUPABASE_CA_CERT']);
  });

  it('nenhum valor com cara de segredo escrito nos arquivos', () => {
    for (const n of arquivos) {
      const t = ler(n);
      expect(t).not.toMatch(/postgres(ql)?:\/\/[^$\s]+:[^$\s]+@/);
      expect(t).not.toMatch(/AGE-SECRET-KEY|BEGIN (RSA |EC )?PRIVATE KEY|ghp_|github_pat_|sk-[A-Za-z0-9]{20}/);
      expect(t).not.toMatch(/\[remote|client_secret|refresh_token/);
    }
  });
});
