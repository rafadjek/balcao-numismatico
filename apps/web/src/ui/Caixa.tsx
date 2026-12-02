import { useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { Icone } from './Icone';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type' | 'aria-invalid' | 'aria-describedby'> {
  children: ReactNode;
  erro?: string;
}

/** Caixa de marcar com texto clicável e alvo de 44 px. */
export function Caixa({ children, erro, ...resto }: Props) {
  const id = useId();
  return (
    <div className="caixa">
      <div className="caixa__linha">
        <input {...resto} id={id} type="checkbox" className="caixa__entrada" aria-invalid={erro ? true : undefined} aria-describedby={erro ? `${id}-erro` : undefined} />
        <label htmlFor={id}>{children}</label>
      </div>
      <div aria-live="polite">
        {erro && (
          <p className="campo__erro" id={`${id}-erro`}>
            <Icone nome="alertaCirculo" tamanho={20} />
            <span>{erro}</span>
          </p>
        )}
      </div>
    </div>
  );
}
