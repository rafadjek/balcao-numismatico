import { useId, type TextareaHTMLAttributes } from 'react';
import { Icone } from './Icone';

interface Props extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id' | 'aria-invalid' | 'aria-describedby'> {
  rotulo: string;
  ajuda?: string;
  erro?: string;
  opcional?: boolean;
}

/** Texto de várias linhas, com o mesmo rótulo, ajuda e erro do Campo. */
export function AreaTexto({ rotulo, ajuda, erro, opcional = false, className, ...resto }: Props) {
  const id = useId();
  const descricao = [ajuda ? `${id}-ajuda` : '', erro ? `${id}-erro` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="campo">
      <label className="campo__rotulo" htmlFor={id}>
        {rotulo}
        {opcional && <span className="campo__opcional"> (opcional)</span>}
      </label>
      <textarea {...resto} id={id} className={`campo__entrada campo__area${className ? ` ${className}` : ''}`} aria-invalid={erro ? true : undefined} aria-describedby={descricao} />
      {ajuda && (
        <p className="campo__ajuda" id={`${id}-ajuda`}>
          {ajuda}
        </p>
      )}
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
