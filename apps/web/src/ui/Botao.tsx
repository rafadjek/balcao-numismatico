import { useId, type MouseEvent, type ReactNode } from 'react';

export type VarianteBotao = 'primario' | 'secundario' | 'perigo';

interface Props {
  variante?: VarianteBotao;
  children: ReactNode;
  type?: 'button' | 'submit';
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  /** Texto exibido enquanto envia ("Enviando…"). Bloqueia o segundo clique. */
  carregando?: boolean;
  textoCarregando?: string;
  /** Desabilitado sempre vem com a razão escrita ao lado. */
  motivoDesabilitado?: string;
  cheio?: boolean;
}

export function Botao({
  variante = 'primario',
  children,
  type = 'button',
  onClick,
  carregando = false,
  textoCarregando = 'Enviando…',
  motivoDesabilitado,
  cheio = false,
}: Props) {
  const idMotivo = useId();
  const desabilitado = Boolean(motivoDesabilitado);
  // aria-disabled (e não disabled) mantém o botão focável: o leitor de tela lê o motivo.
  const bloqueado = desabilitado || carregando;
  const classe = `botao botao--${variante}${cheio ? ' botao--cheio' : ''}`;

  return (
    <div className="botao-grupo">
      <button
        type={type}
        className={classe}
        aria-disabled={bloqueado || undefined}
        aria-busy={carregando || undefined}
        aria-describedby={desabilitado ? idMotivo : undefined}
        onClick={(e) => {
          if (bloqueado) {
            e.preventDefault();
            return;
          }
          onClick?.(e);
        }}
      >
        {carregando ? textoCarregando : children}
      </button>
      {desabilitado && (
        <p className="botao-grupo__motivo" id={idMotivo}>
          {motivoDesabilitado}
        </p>
      )}
    </div>
  );
}
