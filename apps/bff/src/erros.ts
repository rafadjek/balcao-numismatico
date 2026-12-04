import type { Context } from 'hono';
import { montarErro, statusDoCodigo, type CodigoErro } from '@balcao/shared/contratos';

/** Erro previsto: vira o envelope da seção 10 com o HTTP do próprio código. */
export class ErroApi extends Error {
  readonly codigo: CodigoErro;
  readonly campos: Record<string, string> | undefined;
  /** 429/503 com espera: `tentar_em` no envelope e `Retry-After` (segundos) no cabeçalho. */
  readonly espera: { tentarEm?: string; retryAfter?: number } | undefined;
  constructor(codigo: CodigoErro, mensagem: string, campos?: Record<string, string>, espera?: { tentarEm?: string; retryAfter?: number }) {
    super(mensagem);
    this.codigo = codigo;
    this.campos = campos;
    this.espera = espera;
  }
}

export function respostaErro(
  c: Context, codigo: CodigoErro, mensagem: string, campos?: Record<string, string>, espera?: { tentarEm?: string; retryAfter?: number }
): Response {
  const id = (c.get('reqId') as string | undefined) ?? crypto.randomUUID();
  const extra: { campos?: Record<string, string>; tentar_em?: string } = {};
  if (campos) extra.campos = campos;
  if (espera?.tentarEm) extra.tentar_em = espera.tentarEm;
  const corpo = montarErro(codigo, mensagem, id, extra);
  if (espera?.retryAfter) c.header('Retry-After', String(espera.retryAfter));
  return c.json(corpo, statusDoCodigo(codigo) as 400);
}

/**
 * A20 (contrato v8): o banco devolve o código do outro anúncio aberto que já tem a foto. Vai na mensagem e em `campos.fotos`
 * (a tela de anunciar mostra junto das fotos). Código fora do formato #NUM-n não é repassado.
 */
export function erroFotoRepetida(corpo: Record<string, unknown>): ErroApi {
  const cod = typeof corpo.anuncio === 'string' && /^#NUM-\d{4,9}$/.test(corpo.anuncio) ? corpo.anuncio : null;
  const msg = cod ? `Esta foto já está no anúncio ${cod}, que continua aberto. Use outra foto ou encerre aquele anúncio.`
    : 'Esta foto já está em outro anúncio seu que continua aberto. Use outra foto ou encerre aquele anúncio.';
  return new ErroApi('FOTO_REPETIDA', msg, { fotos: msg });
}
