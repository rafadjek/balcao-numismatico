/**
 * Arquivo do dump (antes da cifra): cabeçalho JSON com o retrato (contagem e hash por tabela) + bytes do pg_dump.
 * Assim a restauração do CTO, meses depois, confere as mesmas contagens que o executor conferiu (plano 12, restauração passo 5).
 * Formato: "BALCAO-DUMP-1\n" + tamanho do cabeçalho (8 dígitos) + "\n" + cabeçalho JSON + bytes do dump.
 */
import type { Retrato } from './dump.ts';

const MAGICO = 'BALCAO-DUMP-1\n';

export function empacotar(dump: Uint8Array, retrato: Retrato): Uint8Array {
  const cab = new TextEncoder().encode(JSON.stringify({ retrato }));
  const ini = new TextEncoder().encode(`${MAGICO}${String(cab.length).padStart(8, '0')}\n`);
  const out = new Uint8Array(ini.length + cab.length + dump.length);
  out.set(ini, 0);
  out.set(cab, ini.length);
  out.set(dump, ini.length + cab.length);
  return out;
}

export function desempacotar(b: Uint8Array): { dump: Uint8Array; retrato: Retrato } {
  const ini = new TextDecoder().decode(b.subarray(0, MAGICO.length + 9));
  if (!ini.startsWith(MAGICO) || !/^\d{8}\n$/.test(ini.slice(MAGICO.length))) throw new Error('arquivo de dump fora do formato');
  const n = Number(ini.slice(MAGICO.length, MAGICO.length + 8));
  const p = MAGICO.length + 9;
  const j = JSON.parse(new TextDecoder().decode(b.subarray(p, p + n))) as { retrato?: Retrato };
  if (!j.retrato || typeof j.retrato !== 'object') throw new Error('cabeçalho do dump sem retrato');
  return { retrato: j.retrato, dump: b.subarray(p + n) };
}
