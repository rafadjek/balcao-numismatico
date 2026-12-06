/**
 * Disparo do backup pelo agendador (L7, plano 12). O Worker não guarda estado, então a regra só usa o relógio:
 *   - todo dia às 03:00 (Brasília) dispara os três modos (diario, completo, limpeza);
 *   - se o tick contar exclusões esperando o diário conferido, dispara SÓ o diário às 01:07, 05:07, 09:07, 13:07, 17:07 e 21:07
 *     (6 vezes por dia, no máximo 4 h de espera). O banco também limita as tentativas por dia (backup_iniciar).
 * O workflow só roda no ramo `producao` (ambiente `backup`); o token é fino, só Actions deste repositório, e vence (avisos no painel).
 */
import { z } from 'zod';

export type ModosBackup = 'diario,completo,limpeza' | 'diario';
const HORAS_DIARIO = [1, 5, 9, 13, 17, 21];

/** Hora e minuto em Brasília (UTC-3, sem horário de verão desde 2019). */
function horaBr(agora: Date): { h: number; m: number } {
  const t = new Date(agora.getTime() - 3 * 3_600_000);
  return { h: t.getUTCHours(), m: t.getUTCMinutes() };
}

export function decidirDisparo(agora: Date, aguardandoDiario: number): ModosBackup | null {
  const { h, m } = horaBr(agora);
  if (h === 3 && m === 0) return 'diario,completo,limpeza';
  if (aguardandoDiario > 0 && m === 7 && HORAS_DIARIO.includes(h)) return 'diario';
  return null;
}

const EnvDisparo = z.object({
  GITHUB_DISPATCH_TOKEN: z.string().min(20).max(300),
  GITHUB_REPO: z.string().regex(/^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/)
});

/** workflow_dispatch do backup.yml no ramo producao. Sem token configurado, não faz nada (até o L9). */
export async function dispararBackup(env: Record<string, unknown>, modos: ModosBackup, opc: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<{ ok: boolean; status: number | null }> {
  const e = EnvDisparo.safeParse(env);
  if (!e.success) return { ok: false, status: null };
  try {
    const r = await (opc.fetchImpl ?? fetch)(`https://api.github.com/repos/${e.data.GITHUB_REPO}/actions/workflows/backup.yml/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${e.data.GITHUB_DISPATCH_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        'user-agent': 'balcao-agendador', 'content-type': 'application/json'
      },
      body: JSON.stringify({ ref: 'producao', inputs: { modos } }),
      redirect: 'manual', // o Workers recusa 'error' (TypeError antes de sair); 3xx não é 200/204, então conta como falha
      signal: AbortSignal.timeout(opc.timeoutMs ?? 10_000)
    });
    await r.arrayBuffer().catch(() => undefined);
    return { ok: r.status === 204, status: r.status };
  } catch {
    return { ok: false, status: null };
  }
}
