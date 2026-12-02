import type { ReactNode } from 'react';

/** A cartela vazia, desenhada só em traço: a janela redonda e as linhas de escrever. */
function CartelaVazia() {
  return (
    <svg className="vazio__desenho" width="96" height="96" viewBox="0 0 96 96" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true" focusable="false">
      <rect x="12" y="8" width="72" height="80" rx="4" />
      <circle cx="48" cy="40" r="16" />
      <path d="M26 68h44" />
      <path d="M26 77h28" />
    </svg>
  );
}

interface Props {
  titulo: string;
  texto?: string;
  acoes?: ReactNode;
  nivel?: 2 | 3;
}

export function EstadoVazio({ titulo, texto, acoes, nivel = 2 }: Props) {
  const Titulo = nivel === 2 ? 'h2' : 'h3';
  return (
    <div className="vazio">
      <CartelaVazia />
      <Titulo>{titulo}</Titulo>
      {texto && <p>{texto}</p>}
      {acoes && <div className="vazio__acoes">{acoes}</div>}
    </div>
  );
}
