import { useSessao } from '../conta/comum';

/** Quem está olhando: ainda carregando, visitante ou conta (com o id, para esconder ações no próprio anúncio). */
export type Visao = { fase: 'carregando' } | { fase: 'visitante' } | { fase: 'conta'; id: string; nome: string };

export function useVisao(): Visao {
  const { estado } = useSessao();
  if (estado.fase !== 'pronta') return estado.fase === 'erro' ? { fase: 'visitante' } : { fase: 'carregando' };
  if (estado.sessao.visitante) return { fase: 'visitante' };
  return { fase: 'conta', id: estado.sessao.conta.id, nome: estado.sessao.conta.nome };
}

/** "3 h 20 min", "12 min" ou "40 s": quanto falta para poder tentar de novo. */
export function duracao(segundos: number): string {
  const s = Math.max(1, Math.ceil(segundos));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.ceil((s % 3600) / 60);
    return m === 60 ? `${h + 1} h` : m === 0 ? `${h} h` : `${h} h ${m} min`;
  }
  if (s >= 60) return `${Math.ceil(s / 60)} min`;
  return `${s} s`;
}

/** Formata o número internacional (+55, DDD, nove dígitos) em "+55 (DD) NNNNN-NNNN". Formato fora do padrão brasileiro volta como veio. */
export function telefoneLegivel(e164: string): string {
  const m = /^\+55(\d{2})(9?\d{4})(\d{4})$/.exec(e164);
  return m ? `+55 (${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/** O link externo do contrato só vira link se for https; qualquer outra coisa não é aberta. */
export function linkExterno(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function textoQuantidade(n: number, um: string, varios: string, zero: string): string {
  return n === 0 ? zero : n === 1 ? `1 ${um}` : `${n} ${varios}`;
}
