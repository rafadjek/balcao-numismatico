/** Links de mídia assinados (plano 8): /midia/:id/:tam?e=&a=&k=. HMAC com a chave própria; sem Node. */
import { base64url, bytes, dobase64url, hmacBase64url, verificarHmac } from './cripto.ts';

export type ClasseLink = 'p' | 'd' | 'b';
export const TAMANHOS = ['480', '1600'] as const;
export const PUBLICO_MIN_S = 300;      // o link público vale entre 5 e 10 min (horário arredondado: aproveita cache)
export const DONO_MAX_S = 120;         // rascunho e moderação: no máximo 2 min, presos à sessão
export const BACKUP_MAX_S = 60;        // backup (L7): 60 s, sem sessão; o banco confere que há backup completo em andamento
const mensagem = (id: string, tam: string, e: number, k: ClasseLink, sessao: string): string => `midia-v1\n${id}\n${tam}\n${e}\n${k}\n${sessao}`;

export function expiraPublico(agoraMs: number): number {
  return (Math.floor(agoraMs / 1000 / PUBLICO_MIN_S) + 2) * PUBLICO_MIN_S;
}

/** `sessao` = SHA-256 do cookie (só para a classe 'd'); vazio na pública. */
export async function montarLink(chave: string, id: string, tam: string, k: ClasseLink, agoraMs: number, sessao = ''): Promise<{ url: string; expiraEm: string }> {
  const e = k === 'p' ? expiraPublico(agoraMs) : Math.floor(agoraMs / 1000) + (k === 'b' ? BACKUP_MAX_S : DONO_MAX_S);
  const a = await hmacBase64url(chave, mensagem(id, tam, e, k, k === 'd' ? sessao : ''));
  return { url: `/midia/${id}/${tam}?e=${e}&a=${a}&k=${k}`, expiraEm: new Date(e * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') };
}

export async function conferirLink(chave: string, o: { id: string; tam: string; e: string; a: string; k: string; sessao: string }, agoraMs: number): Promise<{ ok: true; k: ClasseLink; restanteS: number } | { ok: false }> {
  const falha = { ok: false } as const;
  if (o.k !== 'p' && o.k !== 'd' && o.k !== 'b') return falha;
  if (!/^\d{9,11}$/.test(o.e)) return falha;
  const e = Number(o.e);
  const restante = e - Math.floor(agoraMs / 1000);
  if (restante <= 0 || restante > (o.k === 'p' ? 2 * PUBLICO_MIN_S : o.k === 'b' ? BACKUP_MAX_S : DONO_MAX_S)) return falha;
  const sig = dobase64url(o.a);
  if (!sig || sig.length !== 32) return falha;
  if (!(await verificarHmac(chave, mensagem(o.id, o.tam, e, o.k, o.k === 'd' ? o.sessao : ''), sig))) return falha;
  return { ok: true, k: o.k, restanteS: restante };
}
export { base64url, bytes };
