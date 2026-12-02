/**
 * Prazos das credenciais do backup (plano 12.7): OAuth do Drive e token de disparo do agendador. Mesma régua do painel
 * (interno.prazo_alerta, 0170): 30, 14, 7 e 1 dia antes. A partir de 14 dias (ou sem data, ou vencido) o job `prazos`
 * do workflow FALHA DE PROPÓSITO, num job separado do backup, para o GitHub mandar e-mail. Sem data = impede o lançamento.
 */
export type Alerta = 'ok' | '30' | '14' | '7' | '1' | 'vencido' | 'sem_dado';
const DIA = 86_400_000;

export function alertaPrazo(vence: Date | null, agora: Date): Alerta {
  if (!vence || Number.isNaN(vence.getTime())) return 'sem_dado';
  const falta = vence.getTime() - agora.getTime();
  if (falta <= 0) return 'vencido';
  if (falta <= DIA) return '1';
  if (falta <= 7 * DIA) return '7';
  if (falta <= 14 * DIA) return '14';
  if (falta <= 30 * DIA) return '30';
  return 'ok';
}

/** O job falha (e o GitHub avisa por e-mail) quando faltam 14 dias ou menos, quando venceu ou quando não há data. */
export const jobFalha = (a: Alerta): boolean => a !== 'ok' && a !== '30';

export interface Prazos {
  oauth_drive: Date | null;
  disparo: Date | null;
}

export function avaliarPrazos(p: Prazos, agora: Date): { linhas: string[]; falhou: boolean } {
  const linhas: string[] = [];
  let falhou = false;
  for (const [nome, vence] of Object.entries(p) as Array<[keyof Prazos, Date | null]>) {
    const a = alertaPrazo(vence, agora);
    if (jobFalha(a)) falhou = true;
    linhas.push(`${nome}: ${a === 'ok' ? 'em dia' : a === 'sem_dado' ? 'SEM DATA (impede o lançamento)' : a === 'vencido' ? 'VENCIDO' : `vence em até ${a} dia(s)`}`);
  }
  return { linhas, falhou };
}
