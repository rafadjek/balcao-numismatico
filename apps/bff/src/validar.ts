import type { z } from 'zod';
import type { Contexto } from './tipos.ts';
import { ErroApi } from './erros.ts';

function campos(erro: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of erro.issues.slice(0, 20)) {
    const k = (i.path.join('.') || '_').slice(0, 80);
    if (!(k in out)) out[k] = i.message.slice(0, 300);
  }
  return out;
}

/** Corpo JSON já lido pelo middleware, validado pelo contrato. Fora do contrato: 400 VALIDACAO. */
export function corpoValidado<T extends z.ZodType>(c: Contexto, esquema: T): z.infer<T> {
  const r = esquema.safeParse(c.get('corpoJson'));
  if (!r.success) throw new ErroApi('VALIDACAO', 'Dados inválidos. Confira os campos.', campos(r.error));
  return r.data;
}
