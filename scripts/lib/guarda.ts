/**
 * Guarda de ambiente: recusa antes de qualquer conexão ou DNS quando existem variáveis
 * que apontam para banco ou serviço real. Só olha a EXISTÊNCIA e o NOME; nunca lê nem mostra valores.
 */
export type Ambiente = Record<string, string | undefined>;

const NOMES_EXATOS = new Set([
  'DATABASE_URL',
  'MIGRACAO_DATABASE_URL',
  'BACKUP_DATABASE_URL',
  'SUPABASE_SECRET_KEY',
  'META_ACCESS_TOKEN',
  'META_PAGE_ID',
]);
const PREFIXOS = ['PG', 'SUPABASE_', 'POSTGRES_'];
const SUFIXOS = ['DATABASE_URL'];
/** Única variável de URL permitida (seção 16): sempre validada contra o servidor local registrado. */
export const VARIAVEL_URL_TESTE = 'TEST_DATABASE_URL';

export class ErroRecusa extends Error {
  readonly motivos: string[];
  constructor(motivo: string, motivos: string[] = [motivo]) {
    super(`RECUSADO: ${motivo}`);
    this.name = 'ErroRecusa';
    this.motivos = motivos;
  }
}

export const CODIGO_SAIDA_RECUSA = 3;

function nomeSeguro(nome: string): string {
  return nome.toUpperCase().replace(/[^A-Z0-9_]/g, '?').slice(0, 60);
}

/** Nomes (em maiúsculas) das variáveis proibidas presentes, inclusive com valor vazio ou outra caixa. */
export function variaveisProibidas(env: Ambiente = process.env): string[] {
  const achadas = new Set<string>();
  for (const chave of Object.keys(env)) {
    if (env[chave] === undefined) continue;
    const n = chave.toUpperCase();
    if (n === VARIAVEL_URL_TESTE) continue;
    if (
      NOMES_EXATOS.has(n) ||
      PREFIXOS.some((p) => n.startsWith(p)) ||
      SUFIXOS.some((s) => n.endsWith(s))
    ) {
      achadas.add(nomeSeguro(chave));
    }
  }
  return [...achadas].sort();
}

export function exigirAmbienteSeguro(env: Ambiente = process.env): void {
  const nomes = variaveisProibidas(env);
  if (nomes.length > 0) {
    throw new ErroRecusa(`variáveis de banco/serviço presentes no ambiente (${nomes.join(', ')}); só os nomes são exibidos.`, nomes);
  }
}
