/**
 * Analisador léxico mínimo de SQL do PostgreSQL, só para recusar, ANTES de qualquer execução, o que
 * pode escapar da transação única do executor (controle de transação e comandos que não rodam
 * dentro de uma). Sem biblioteca externa. Na dúvida (texto incompleto, construção estranha) recusa.
 *
 * Ignora: comentários -- e /* *\/ (aninhados), strings '...' (aspas dobradas; E'...' com barra
 * invertida), identificadores "..." (aspas dobradas) e blocos $tag$...$tag$. O que sobra é dividido
 * em instruções por ';' no nível superior, e só as palavras (sem aspas) de cada instrução decidem.
 *
 * Limitação assumida: corpo SQL-padrão de função (BEGIN ATOMIC ... END) é recusado, pois tem
 * ';' e END no nível superior. Use $$...$$ ou string.
 */

export interface Violacao {
  /** Instrução recusada, em minúsculas e abreviada (nunca o texto do arquivo). */
  instrucao: string;
  motivo: string;
}

/** Lista explícita de exceções. Vazia de propósito: nenhuma instrução proibida é tolerada. */
export const EXCECOES_ANALISADOR: readonly string[] = [];

const INICIO_PROIBIDO: ReadonlyMap<string, string> = new Map([
  ['begin', 'controle de transação'],
  ['start', 'controle de transação'],
  ['commit', 'controle de transação'],
  ['end', 'controle de transação'],
  ['rollback', 'controle de transação'],
  ['abort', 'controle de transação'],
  ['savepoint', 'controle de transação'],
  ['release', 'controle de transação'],
  ['vacuum', 'não roda em transação'],
  ['call', 'procedimento pode controlar a transação'],
]);

const EH_INICIO_IDENT = /[A-Za-z_\u0080-￿]/;
const EH_IDENT = /[A-Za-z0-9_$\u0080-￿]/;

interface Instrucao {
  palavras: string[];
}

class SqlIncompleto extends Error {}

/** Separa o SQL em instruções (listas de palavras sem aspas, em minúsculas). */
function dividir(sql: string): Instrucao[] {
  const out: Instrucao[] = [];
  let atual: string[] = [];
  const n = sql.length;
  let i = 0;
  const fechar = () => {
    if (atual.length) out.push({ palavras: atual });
    atual = [];
  };
  while (i < n) {
    const ch = sql.charAt(i);
    const dois = sql.slice(i, i + 2);
    if (dois === '--') {
      const f = sql.indexOf('\n', i);
      i = f < 0 ? n : f + 1;
    } else if (dois === '/*') {
      let prof = 1;
      i += 2;
      while (prof > 0) {
        if (i >= n) throw new SqlIncompleto('comentário de bloco não fechado');
        const p = sql.slice(i, i + 2);
        if (p === '/*') { prof++; i += 2; }
        else if (p === '*/') { prof--; i += 2; }
        else i++;
      }
    } else if (ch === "'") {
      i = pularString(sql, i, false);
    } else if (ch === '"') {
      i = pularAspas(sql, i);
    } else if (ch === '$' && /[A-Za-z_\u0080-￿$]/.test(sql.charAt(i + 1))) {
      const m = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.slice(i));
      if (!m) throw new SqlIncompleto('cifrão fora do padrão');
      const marca = m[0];
      const f = sql.indexOf(marca, i + marca.length);
      if (f < 0) throw new SqlIncompleto('bloco $$ não fechado');
      i = f + marca.length;
    } else if (EH_INICIO_IDENT.test(ch)) {
      let j = i + 1;
      while (j < n && EH_IDENT.test(sql.charAt(j))) j++;
      const palavra = sql.slice(i, j).toLowerCase();
      if (palavra === 'e' && sql.charAt(j) === "'") {
        i = pularString(sql, j, true);
      } else {
        atual.push(palavra);
        i = j;
      }
    } else if (ch === ';') {
      fechar();
      i++;
    } else {
      i++;
    }
  }
  fechar();
  return out;
}

/** i aponta para a aspa simples de abertura; devolve a posição seguinte ao fechamento. */
function pularString(sql: string, i: number, escapes: boolean): number {
  let j = i + 1;
  for (;;) {
    if (j >= sql.length) throw new SqlIncompleto('string não fechada');
    const c = sql.charAt(j);
    if (escapes && c === '\\') j += 2;
    else if (c === "'") {
      if (sql.charAt(j + 1) === "'") j += 2;
      else return j + 1;
    } else j++;
  }
}

function pularAspas(sql: string, i: number): number {
  let j = i + 1;
  for (;;) {
    if (j >= sql.length) throw new SqlIncompleto('identificador entre aspas não fechado');
    if (sql.charAt(j) === '"') {
      if (sql.charAt(j + 1) === '"') j += 2;
      else return j + 1;
    } else j++;
  }
}

function classificar(p: string[]): Violacao | undefined {
  const [a, b, c] = p;
  if (a === undefined) return undefined;
  const v = (motivo: string): Violacao => ({ instrucao: p.slice(0, 4).join(' ').slice(0, 60), motivo });
  const inicio = INICIO_PROIBIDO.get(a);
  if (inicio) return v(inicio);
  if (a === 'prepare' && b === 'transaction') return v('controle de transação');
  if (a === 'set' && (b === 'transaction' || (b === 'session' && c === 'characteristics'))) return v('controle de transação');
  if ((a === 'create' || a === 'drop') && (b === 'database' || b === 'tablespace')) return v('não roda em transação');
  if (a === 'alter' && b === 'system') return v('não roda em transação');
  if (a === 'alter' && b === 'database' && p.includes('tablespace')) return v('não roda em transação');
  if (a !== 'refresh' && p.includes('concurrently')) return v('CONCURRENTLY não roda em transação');
  if (a === 'reindex' && (p.includes('database') || p.includes('system'))) return v('não roda em transação');
  return undefined;
}

/** Violações encontradas (vazia = aceito). Texto malformado vira violação: na dúvida, recusa. */
export function analisarSql(sql: string): Violacao[] {
  let instrucoes: Instrucao[];
  try {
    instrucoes = dividir(sql);
  } catch (e) {
    if (e instanceof SqlIncompleto) return [{ instrucao: '(texto)', motivo: `SQL não analisável: ${e.message}` }];
    throw e;
  }
  const out: Violacao[] = [];
  for (const ins of instrucoes) {
    const v = classificar(ins.palavras);
    if (v && !EXCECOES_ANALISADOR.includes(v.instrucao)) out.push(v);
  }
  return out;
}
