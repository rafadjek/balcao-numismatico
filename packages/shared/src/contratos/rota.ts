import { z } from 'zod';
import { CODIGOS_ERRO, statusDoCodigo, type CodigoErro } from './base';

export type Metodo = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** V visitante, U usuário, D dono, M moderador ou admin, A admin, I serviço (seção 10). */
export type PapelRota = 'V' | 'U' | 'D' | 'M' | 'A' | 'I';
/** nenhum: GET e chamadas assinadas; origem: Origin exata + JSON (antes do login); token: também X-CSRF. */
export type ModoCsrf = 'nenhum' | 'origem' | 'token';

export interface Rota {
  id: string;
  metodo: Metodo;
  caminho: string;
  marco: 'M1' | 'M2' | 'M3' | 'M4';
  /** false = esqueleto de M2 a M4: pode mudar sem subir CONTRATO_VERSAO. */
  congelavel: boolean;
  papel: PapelRota;
  escopo?: 'cadastro' | 'recuperacao';
  /** "U ativo": conta suspensa ou banida recebe CONTA_SUSPENSA/CONTA_BANIDA. */
  contaAtiva: boolean;
  csrf: ModoCsrf;
  reautenticacao: boolean;
  publica: boolean;
  entrada: { corpo?: z.ZodType; query: z.ZodType; params: z.ZodType; cabecalhos?: z.ZodType };
  /** Corpo binário (foto): só cabeçalhos são validados no contrato. */
  binario: boolean;
  /** Sucessos por status; `z.null()` = sem corpo (204). Erros: envelope, pelos códigos de `erros`. */
  saidas: Record<number, z.ZodType>;
  erros: CodigoErro[];
  nota?: string;
}

const vazio = () => z.strictObject({});

export interface DefRota {
  m: Metodo;
  p: string;
  papel: PapelRota;
  marco?: Rota['marco'];
  escopo?: Rota['escopo'];
  ativo?: boolean;
  csrf?: ModoCsrf;
  reauth?: boolean;
  publica?: boolean;
  corpo?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
  cab?: z.ZodType;
  binario?: boolean;
  saidas: Record<number, z.ZodType>;
  erros?: CodigoErro[];
  nota?: string;
}

export function rota(d: DefRota): Rota {
  const marco = d.marco ?? 'M1';
  const comCorpo = d.m !== 'GET' && d.m !== 'DELETE';
  return {
    id: `${d.m} ${d.p}`,
    metodo: d.m,
    caminho: d.p,
    marco,
    congelavel: marco === 'M1',
    papel: d.papel,
    escopo: d.escopo,
    contaAtiva: d.ativo ?? false,
    csrf: d.csrf ?? (d.m === 'GET' || d.papel === 'I' ? 'nenhum' : d.papel === 'V' ? 'origem' : 'token'),
    reautenticacao: d.reauth ?? false,
    publica: d.publica ?? false,
    entrada: {
      corpo: d.binario ? undefined : (d.corpo ?? (comCorpo ? vazio() : undefined)),
      query: d.query ?? vazio(),
      params: d.params ?? vazio(),
      cabecalhos: d.cab
    },
    binario: d.binario ?? false,
    saidas: d.saidas,
    erros: d.erros ?? [],
    nota: d.nota
  };
}

/** Erros possíveis = os declarados + os que decorrem de papel, CSRF, reautenticação e entrada. */
export function errosDaRota(r: Rota): CodigoErro[] {
  const s = new Set<CodigoErro>(r.erros);
  s.add('VALIDACAO');
  s.add('INDISPONIVEL');
  if (r.papel === 'I') s.add('ASSINATURA_INVALIDA');
  else if (r.papel !== 'V') s.add('NAO_AUTENTICADO');
  if (r.csrf !== 'nenhum') s.add('CSRF_INVALIDO');
  if (r.papel === 'D' || r.papel === 'M' || r.papel === 'A') s.add('PAPEL_NAO_PERMITIDO');
  if (r.reautenticacao) s.add('REAUTENTICACAO_NECESSARIA');
  if (r.contaAtiva) {
    s.add('CONTA_SUSPENSA');
    s.add('CONTA_BANIDA');
  }
  if (r.caminho.includes(':')) s.add('NAO_ENCONTRADO');
  if (r.entrada.corpo && r.csrf !== 'nenhum') {
    s.add('CORPO_GRANDE');
    s.add('TIPO_NAO_SUPORTADO');
  }
  return [...s].filter((c) => c in CODIGOS_ERRO);
}

/** Todos os status possíveis da rota: sucessos declarados + status dos erros. */
export function statusDaRota(r: Rota): number[] {
  const n = new Set<number>(Object.keys(r.saidas).map(Number));
  for (const c of errosDaRota(r)) n.add(statusDoCodigo(c));
  return [...n].sort((a, b) => a - b);
}

export function casarCaminho(r: Rota, caminho: string): Record<string, string> | null {
  const a = r.caminho.split('/');
  const b = caminho.split('/');
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < a.length; i++) {
    const seg = a[i] as string;
    const val = b[i] as string;
    if (seg.startsWith(':')) {
      if (!val) return null;
      try { params[seg.slice(1)] = decodeURIComponent(val); } catch { return null; }
    } else if (seg !== val) return null;
  }
  return params;
}
