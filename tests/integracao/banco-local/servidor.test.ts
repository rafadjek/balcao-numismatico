import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { binarios, caminhos } from '../../../scripts/lib/caminhos.ts';
import { criarClienteLocal } from '../../../scripts/lib/conexao.ts';
import { lerEstado } from '../../../scripts/lib/estado.ts';
import { pidVivo, portaAberta, processosDoExecutavel } from '../../../scripts/lib/processo.ts';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const c = caminhos();
const bin = binarios();

/** Roda o script real, com o ambiente do processo (sem variáveis de banco: a guarda recusaria). */
function script(nome: 'pg-iniciar' | 'pg-parar'): { status: number | null; saida: string } {
  const r = spawnSync(process.execPath, [path.join(RAIZ, 'scripts', `${nome}.ts`)], { cwd: RAIZ, encoding: 'utf8', timeout: 150_000 });
  return { status: r.status, saida: `${r.stdout}${r.stderr}` };
}

afterAll(() => {
  script('pg-parar');
});

describe('banco local (embedded-postgres 17): ciclo iniciar e parar', () => {
  const marca = `balcao_teste_${crypto.randomBytes(4).toString('hex')}`;

  for (const ciclo of [1, 2]) {
    it(`ciclo ${ciclo}: inicia, conecta, SELECT version(), reinicia sem duplicar e para sem sobras`, async () => {
      const a = script('pg-iniciar');
      expect(a.status, a.saida).toBe(0);
      const estado = lerEstado(c);
      expect(estado).not.toBeNull();
      if (!estado) return;
      expect(estado.host).toBe('127.0.0.1');
      expect(a.saida).not.toMatch(/senha|password/i);

      // Segunda chamada com o servidor rodando: mesmo processo, mesma porta, nada duplicado.
      const b = script('pg-iniciar');
      expect(b.status, b.saida).toBe(0);
      expect(b.saida).toContain('já estava em execução');
      const estado2 = lerEstado(c);
      expect(estado2?.pid).toBe(estado.pid);
      expect(estado2?.porta).toBe(estado.porta);
      expect(await portaAberta('127.0.0.1', estado.porta)).toBe(true);

      const adm = criarClienteLocal({ caminhos: c });
      await adm.connect();
      try {
        const v = await adm.query<{ v: string }>('SELECT version() AS v');
        expect(v.rows[0]?.v).toMatch(/^PostgreSQL 17\./);
        const ouve = await adm.query<{ a: string }>("SELECT current_setting('listen_addresses') AS a");
        expect(ouve.rows[0]?.a).toBe('127.0.0.1');
        if (ciclo === 1) {
          await adm.query(`CREATE DATABASE ${marca}`);
        } else {
          // Os dados sobrevivem a parar/iniciar.
          const r = await adm.query('SELECT 1 FROM pg_database WHERE datname = $1', [marca]);
          expect(r.rowCount).toBe(1);
          const t = criarClienteLocal({ caminhos: c, banco: marca });
          await t.connect();
          const x = await t.query('SELECT current_database() AS d');
          expect(x.rows[0]).toEqual({ d: marca });
          await t.end();
          await adm.query(`DROP DATABASE ${marca}`);
        }
      } finally {
        await adm.end();
      }

      const pid = estado.pid;
      const p = script('pg-parar');
      expect(p.status, p.saida).toBe(0);
      expect(pidVivo(pid)).toBe(false);
      expect(await portaAberta('127.0.0.1', estado.porta)).toBe(false);
      expect(processosDoExecutavel(bin.postgres)).toEqual([]);
      expect(lerEstado(c)).toBeNull();
    });
  }

  it('pg:parar sem nada em execução termina com 0', () => {
    const p = script('pg-parar');
    expect(p.status, p.saida).toBe(0);
  });
});
