/**
 * Nomes dos arquivos no destino e manifestos de retenção (plano 12, item 4). Nada aqui tem dado pessoal:
 * o manifesto de retenção é texto claro (nomes HMAC, hash e tamanho); o mapa foto_id -> nome vai cifrado à parte.
 * Um conjunto (dia + execução) só vale quando o arquivo final, enviado por último, confirma o SHA-256 do manifesto.
 */
import { sha256 } from './cifra.ts';

export const VERSAO = 1;
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const EXEC = /^[0-9a-f]{8}$/;
const HEX64 = /^[0-9a-f]{64}$/;
export const NOME_FOTO = /^foto-[0-9a-f]{64}\.age$/;

export type TipoArquivo = 'dump' | 'mapa' | 'manifesto' | 'final' | 'diario';
const EXTENSAO: Record<TipoArquivo, string> = { dump: 'age', mapa: 'age', manifesto: 'json', final: 'json', diario: 'age' };
const NOME_DATADO = /^(dump|mapa|manifesto|final|diario)-(\d{4}-\d{2}-\d{2})-([0-9a-f]{8})\.(age|json)$/;

export const nomeDatado = (tipo: TipoArquivo, dia: string, exec: string): string => {
  if (!DIA.test(dia) || !EXEC.test(exec)) throw new Error('dia ou execução inválidos');
  return `${tipo}-${dia}-${exec}.${EXTENSAO[tipo]}`;
};
export const nomeFoto = (hmac: string): string => {
  if (!HEX64.test(hmac)) throw new Error('nome de foto inválido');
  return `foto-${hmac}.age`;
};
export function lerNome(nome: string): { tipo: TipoArquivo; dia: string; exec: string } | { tipo: 'foto' } | null {
  if (NOME_FOTO.test(nome)) return { tipo: 'foto' };
  const m = NOME_DATADO.exec(nome);
  if (!m || EXTENSAO[m[1] as TipoArquivo] !== m[4]) return null;
  return { tipo: m[1] as TipoArquivo, dia: m[2] as string, exec: m[3] as string };
}
export const diaUtc = (d: Date): string => d.toISOString().slice(0, 10);
export const execCurta = (execucaoId: string): string => execucaoId.replace(/-/g, '').slice(0, 8).toLowerCase();

export interface RefArquivo {
  nome: string;
  sha256: string;
  tamanho: number;
}
export interface Manifesto {
  versao: 1;
  tipo: 'retencao';
  dia: string;
  execucao: string;
  gerado_em: string;
  /** Quantas fotos o banco confirmou como ativas. A lista só vale se tiver exatamente esse tamanho. */
  total_banco: number;
  fotos: RefArquivo[];
  dump: RefArquivo | null;
  mapa: RefArquivo;
}
export interface Final {
  versao: 1;
  tipo: 'final';
  dia: string;
  execucao: string;
  gerado_em: string;
  manifesto: { nome: string; sha256: string };
}

const ehRef = (x: unknown, padrao?: RegExp): x is RefArquivo => {
  const r = x as RefArquivo;
  return typeof r === 'object' && r !== null && typeof r.nome === 'string' && (padrao ? padrao.test(r.nome) : lerNome(r.nome) !== null)
    && typeof r.sha256 === 'string' && HEX64.test(r.sha256) && Number.isInteger(r.tamanho) && r.tamanho > 0;
};

/** Lê e valida o manifesto. null = ilegível ou fora do formato (corrompido). */
export function lerManifesto(bytes: Uint8Array): Manifesto | null {
  let m: Manifesto;
  try {
    m = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Manifesto;
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null || m.versao !== VERSAO || m.tipo !== 'retencao' || !DIA.test(String(m.dia)) || !EXEC.test(String(m.execucao))) return null;
  if (Number.isNaN(Date.parse(m.gerado_em)) || !Number.isInteger(m.total_banco) || m.total_banco < 0 || !Array.isArray(m.fotos)) return null;
  if (!m.fotos.every((f) => ehRef(f, NOME_FOTO)) || m.fotos.length !== m.total_banco) return null;
  if (new Set(m.fotos.map((f) => f.nome)).size !== m.fotos.length) return null;
  if (m.dump !== null && !ehRef(m.dump)) return null;
  if (!ehRef(m.mapa)) return null;
  return m;
}

export function lerFinal(bytes: Uint8Array): Final | null {
  let f: Final;
  try {
    f = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Final;
  } catch {
    return null;
  }
  if (typeof f !== 'object' || f === null || f.versao !== VERSAO || f.tipo !== 'final' || !DIA.test(String(f.dia)) || !EXEC.test(String(f.execucao))) return null;
  if (Number.isNaN(Date.parse(f.gerado_em)) || typeof f.manifesto !== 'object' || f.manifesto === null || !HEX64.test(String(f.manifesto.sha256))) return null;
  return f;
}

export const json = (o: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(o, null, 1)}\n`);

/** Situação de um conjunto lido do destino. `incompleto` = execução interrompida antes do final (não conta nem bloqueia). */
export type Conjunto =
  | { estado: 'valido'; dia: string; exec: string; manifesto: Manifesto; nomes: string[] }
  | { estado: 'corrompido'; dia: string; exec: string; nomes: string[] }
  | { estado: 'incompleto'; dia: string; exec: string; nomes: string[] };

/** Confere um conjunto: manifesto legível + final legível que confirma o SHA-256 e o nome do manifesto. */
export function conferirConjunto(dia: string, exec: string, manifesto: Uint8Array | null, final: Uint8Array | null, nomes: string[]): Conjunto {
  if (final === null) return { estado: 'incompleto', dia, exec, nomes };
  const f = lerFinal(final);
  const m = manifesto === null ? null : lerManifesto(manifesto);
  if (!f || !m || manifesto === null || f.manifesto.sha256 !== sha256(manifesto) || f.manifesto.nome !== nomeDatado('manifesto', dia, exec)
      || f.dia !== dia || f.execucao !== exec || m.dia !== dia || m.execucao !== exec) {
    return { estado: 'corrompido', dia, exec, nomes };
  }
  return { estado: 'valido', dia, exec, manifesto: m, nomes };
}
