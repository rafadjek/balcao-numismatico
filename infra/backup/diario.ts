/** Diário de supressões (plano 12): leitura do arquivo decifrado e aplicação num banco restaurado (interno.restauracao_aplicar, 0170). */
import type pg from 'pg';

export interface LinhaDiario {
  tabela: string;
  id: string;
  hmac: string | null;
  metadados: Record<string, unknown>;
}
export interface ArquivoDiario {
  versao: 1;
  tipo: 'diario';
  execucao: string;
  gerado_em: string;
  linhas: LinhaDiario[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function lerDiario(bytes: Uint8Array): ArquivoDiario {
  const d = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as ArquivoDiario;
  if (d?.versao !== 1 || d.tipo !== 'diario' || !Array.isArray(d.linhas) || Number.isNaN(Date.parse(d.gerado_em))) throw new Error('diário fora do formato');
  for (const l of d.linhas) {
    if (l?.tabela !== 'supressao' || !UUID.test(String(l.id)) || typeof l.metadados !== 'object' || l.metadados === null) throw new Error('linha do diário fora do formato');
  }
  return d;
}

/** Como administrador, numa transação: tudo ou nada. Devolve só contagens. */
export async function aplicarDiario(admin: pg.Client, linhas: LinhaDiario[]): Promise<Record<string, number>> {
  await admin.query('BEGIN');
  try {
    const r = (await admin.query<{ r: Record<string, number> }>('SELECT interno.restauracao_aplicar($1::jsonb) AS r', [JSON.stringify(linhas)])).rows[0]?.r ?? {};
    await admin.query('COMMIT');
    return r;
  } catch (e) {
    await admin.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}
