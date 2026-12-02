/** CSRF (plano seção 4): X-CSRF = HMAC(token da sessão, "csrf-v1"). O mecanismo real de sessão é do L2B1. */
import type { MiddlewareHandler } from 'hono';
import { hmacHex } from './cripto.ts';
import { ErroApi } from './erros.ts';
import type { ResolvedorSessao } from './tipos.ts';

export const csrfDe = (token: string): Promise<string> => hmacHex(token, 'csrf-v1');

export function igualConstante(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function exigirCsrf(resolver: ResolvedorSessao): MiddlewareHandler {
  return async (c, next) => {
    const sessao = await resolver(c as never);
    if (!sessao) throw new ErroApi('NAO_AUTENTICADO', 'Entre para continuar.');
    const esperado = await csrfDe(sessao.token);
    const recebido = c.req.header('x-csrf') ?? '';
    if (!igualConstante(esperado, recebido)) throw new ErroApi('CSRF_INVALIDO', 'Não foi possível confirmar a requisição.');
    await next();
  };
}
