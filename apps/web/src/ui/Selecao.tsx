import { useId, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Icone } from './Icone';

interface Props extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'aria-invalid' | 'aria-describedby'> {
  rotulo: string;
  ajuda?: string;
  erro?: string;
  marca?: string;
  children: ReactNode;
}

/** Lista de escolha nativa (boa no celular), com o mesmo rótulo, ajuda e erro do Campo. */
export function Selecao({ rotulo, ajuda, erro, marca, children, ...resto }: Props) {
  const id = useId();
  const descricao = [marca ? `${id}-marca` : '', ajuda ? `${id}-ajuda` : '', erro ? `${id}-erro` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="campo">
      <label className="campo__rotulo" htmlFor={id}>
        {rotulo}
      </label>
      {marca && (
        <p className="marca-ia" id={`${id}-marca`}>
          <Icone nome="info" tamanho={18} />
          <span>{marca}</span>
        </p>
      )}
      <select {...resto} id={id} className="campo__entrada campo__selecao" aria-invalid={erro ? true : undefined} aria-describedby={descricao}>
        {children}
      </select>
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
