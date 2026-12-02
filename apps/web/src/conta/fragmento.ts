/**
 * O link do e-mail traz o código no fragmento (#th=...&tipo=...). O fragmento não chega ao servidor,
 * e aqui ele é lido UMA vez e apagado da barra de endereço (histórico incluído). O código fica só em memória.
 */
export interface LinkEmail {
  tokenHash: string;
  tipo: string;
}

let guardado: LinkEmail | null = null;

export function capturarFragmento(): void {
  const hash = window.location.hash;
  if (!hash || hash === '#') return;
  const p = new URLSearchParams(hash.slice(1));
  const th = p.get('th');
  const tipo = p.get('tipo');
  if (th && tipo) guardado = { tokenHash: th, tipo };
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

export function linkDoEmail(): LinkEmail | null {
  return guardado;
}

export function esquecerLink(): void {
  guardado = null;
}

/** O que o servidor devolveu ao confirmar o link: fica só em memória, para a tela seguinte. */
export interface ConfirmacaoFeita {
  escopo: 'cadastro' | 'recuperacao';
  expiraEm: string;
  nome: string | null;
  uf: string | null;
  versoes: { termos: string; privacidade: string };
}
let confirmacao: ConfirmacaoFeita | null = null;
export const guardarConfirmacao = (c: ConfirmacaoFeita | null) => {
  confirmacao = c;
};
export const confirmacaoFeita = () => confirmacao;
