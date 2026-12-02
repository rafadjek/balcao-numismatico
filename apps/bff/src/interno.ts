/**
 * Chamadas internas assinadas (plano 10: versão, método, caminho, horário, valor único e SHA-256 do corpo).
 * O formato é igual ao de apps/agendador/src/assinatura.ts. O valor único vai para o banco (api.nonce_usar, 0161):
 * o Worker não guarda estado entre requisições, então a memória só serve aos testes unitários.
 */
import { dobase64url, sha256Hex, verificarHmac } from './cripto.ts';
import { ErroApi } from './erros.ts';
import type { Banco } from './portas.ts';
import type { ArmazemNonces, Contexto } from './tipos.ts';

export const JANELA_MS = 60_000;
export const VALOR_UNICO_VIDA_MS = 10 * 60_000;

export const mensagemAssinada = (versao: string, metodo: string, caminho: string, horario: string, nonce: string, shaCorpo: string): string =>
  [versao, metodo.toUpperCase(), caminho, horario, nonce, shaCorpo].join('\n');

export async function verificarAssinatura(c: Contexto, chave: string, agora: number, nonces: ArmazemNonces | undefined): Promise<void> {
  const h = (n: string) => c.req.raw.headers.get(n) ?? '';
  const versao = h('x-balcao-versao');
  const horario = h('x-balcao-horario');
  const nonce = h('x-balcao-nonce');
  const assinatura = dobase64url(h('x-balcao-assinatura'));
  const falha = () => new ErroApi('ASSINATURA_INVALIDA', 'Assinatura inválida.');
  const t = Date.parse(horario);
  if (versao !== '1' || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce) || !assinatura || assinatura.length !== 32) throw falha();
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(horario) || Number.isNaN(t) || Math.abs(agora - t) > JANELA_MS) throw falha();
  const corpo = c.get('corpoBytes') ?? new Uint8Array(0);
  const msg = mensagemAssinada(versao, c.req.method, c.req.path, horario, nonce, await sha256Hex(corpo));
  if (!(await verificarHmac(chave, msg, assinatura))) throw falha();
  // Só depois de a assinatura valer o valor único é gasto (um atacante sem chave não o consome).
  if (!nonces) throw new ErroApi('INDISPONIVEL', 'Serviço indisponível. Tente mais tarde.');
  let novo: boolean;
  try {
    novo = await nonces.usar(nonce, agora + VALOR_UNICO_VIDA_MS);
  } catch {
    throw new ErroApi('INDISPONIVEL', 'Serviço indisponível. Tente mais tarde.'); // sem gravar o valor único, nada roda
  }
  if (!novo) throw falha();
}

/**
 * Armazém no banco (0161): 201 = gasto agora; 409 = já usado. Qualquer outra resposta ou falha do banco LANÇA
 * (o tick responde 503): nunca aceitar um valor único que não foi gravado.
 */
export function criarNoncesNoBanco(banco: Banco): ArmazemNonces {
  return {
    async usar(nonce) {
      const r = await banco.chamar('nonce_usar', null, { req_id: `nonce-${nonce.slice(0, 16)}` }, { nonce });
      if (r.status === 201) return true;
      if (r.status === 409) return false;
      throw new Error('nonce_usar sem resposta válida');
    }
  };
}

/** Armazém em memória, só para testes unitários. */
export function criarNoncesEmMemoria(agora: () => number = Date.now): ArmazemNonces {
  const usados = new Map<string, number>();
  return {
    usar(nonce, expiraEm) {
      const t = agora();
      for (const [k, v] of usados) if (v <= t) usados.delete(k);
      if (usados.has(nonce)) return false;
      usados.set(nonce, expiraEm);
      return true;
    }
  };
}
