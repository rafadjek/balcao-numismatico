/** Datas exibidas em America/Sao_Paulo, independentemente do fuso da máquina (A44). */
export const FUSO_BRASIL = 'America/Sao_Paulo';

const fmt = new Intl.DateTimeFormat('pt-BR', {
  timeZone: FUSO_BRASIL,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

function partes(entrada: Date | string | number) {
  const d = entrada instanceof Date ? entrada : new Date(entrada);
  if (Number.isNaN(d.getTime())) throw new RangeError('Data inválida.');
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(d)) p[x.type] = x.value;
  return p;
}

/** "dd/mm/aaaa" */
export function formatarData(entrada: Date | string | number): string {
  const p = partes(entrada);
  return `${p.day}/${p.month}/${p.year}`;
}

/** "dd/mm/aaaa HH:mm" */
export function formatarDataHora(entrada: Date | string | number): string {
  const p = partes(entrada);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** Dia de Brasília "aaaa-mm-dd" (chave dos limites diários, como as 20 revelações). */
export function diaDeBrasilia(entrada: Date | string | number): string {
  const p = partes(entrada);
  return `${p.year}-${p.month}-${p.day}`;
}
