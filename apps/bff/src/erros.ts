import type { Context } from 'hono';
import { montarErro, statusDoCodigo, type CodigoErro } from '@balcao/shared/contratos';

/** Erro previsto: vira o envelope da seção 10 com o HTTP do próprio código. */
export class ErroApi extends Error {
  readonly codigo: CodigoErro;
  readonly campos: Record<string, string> | undefined;
  constructor(codigo: CodigoErro, mensagem: string, campos?: Record<string, string>) {
    super(mensagem);
    this.codigo = codigo;
    this.campos = campos;
  }
}

export function respostaErro(c: Context, codigo: CodigoErro, mensagem: string, campos?: Record<string, string>): Response {
  const id = (c.get('reqId') as string | undefined) ?? crypto.randomUUID();
  const corpo = montarErro(codigo, mensagem, id, campos ? { campos } : {});
  return c.json(corpo, statusDoCodigo(codigo) as 400);
}
