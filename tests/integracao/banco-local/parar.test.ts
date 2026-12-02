import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { binarios } from '../../../scripts/lib/caminhos.ts';
import { gravarEstado, lerEstado } from '../../../scripts/lib/estado.ts';
import { pidVivo } from '../../../scripts/lib/processo.ts';
import { parar } from '../../../scripts/lib/servidor.ts';
import { baseFalsa, limparBase } from './suporte.ts';
import type { Caminhos } from '../../../scripts/lib/caminhos.ts';

const bases: Caminhos[] = [];
const filhos: number[] = [];
afterAll(() => {
  for (const pid of filhos) {
    try { process.kill(pid); } catch { /* já encerrado */ }
  }
  for (const b of bases) limparBase(b);
});

describe('pg:parar com registro obsoleto', () => {
  it('PID reaproveitado por processo alheio não é encerrado e o registro é descartado', async () => {
    const alheio = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
    const pid = alheio.pid;
    if (pid === undefined) throw new Error('sem pid');
    filhos.push(pid);
    const c = baseFalsa(1025);
    bases.push(c);
    const estado = lerEstado(c);
    if (!estado) throw new Error('sem estado');
    // Registro aponta o postgres.exe esperado, mas o PID é de um node qualquer.
    gravarEstado(c, { ...estado, pid, exe: binarios().postgres, porta: 1025 });

    const r = await parar(c);
    expect(pidVivo(pid), 'o processo alheio foi encerrado!').toBe(true);
    expect(fs.existsSync(c.estado)).toBe(false);
    expect([0, 1]).toContain(r.codigo); // 1 só se existir outro Postgres local rodando
  });

  it('PID inexistente: descarta o registro e não encerra nada', async () => {
    const c = baseFalsa(1026);
    bases.push(c);
    const estado = lerEstado(c);
    if (!estado) throw new Error('sem estado');
    gravarEstado(c, { ...estado, pid: 4_000_000, exe: binarios().postgres, porta: 1026 });
    const r = await parar(c);
    expect(fs.existsSync(c.estado)).toBe(false);
    expect([0, 1]).toContain(r.codigo);
  });
});
