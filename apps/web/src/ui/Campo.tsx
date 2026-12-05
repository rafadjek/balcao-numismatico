import { useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { Icone } from './Icone';

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'aria-invalid' | 'aria-describedby'> {
  rotulo: string;
  ajuda?: string;
  /** Mensagem de erro: diz o problema e a saída. */
  erro?: string;
  opcional?: boolean;
  /** Controle ao lado do campo (por exemplo, mostrar a senha). */
  acao?: ReactNode;
  /** Marca curta sob o rótulo, por exemplo "Sugestão da IA, confira" (lida junto com o campo). */
  marca?: string;
}

export function Campo({ rotulo, ajuda, erro, opcional = false, acao, marca, className, ...resto }: Props) {
  const id = useId();
  const idAjuda = `${id}-ajuda`;
  const idErro = `${id}-erro`;
  const descricao = [marca ? `${id}-marca` : '', ajuda ? idAjuda : '', erro ? idErro : ''].filter(Boolean).join(' ') || undefined;

  return (
    <div className="campo">
      <label className="campo__rotulo" htmlFor={id}>
        {rotulo}
        {opcional && <span className="campo__opcional"> (opcional)</span>}
      </label>
      {marca && (
        <p className="marca-ia" id={`${id}-marca`}>
          <Icone nome="info" tamanho={18} />
          <span>{marca}</span>
        </p>
      )}
      <div className={acao ? 'campo__linha' : undefined}>
        <input
          {...resto}
          id={id}
          className={`campo__entrada${className ? ` ${className}` : ''}`}
          aria-invalid={erro ? true : undefined}
          aria-describedby={descricao}
        />
        {acao}
      </div>
      {ajuda && (
        <p className="campo__ajuda" id={idAjuda}>
          {ajuda}
        </p>
      )}
      <div aria-live="polite">
        {erro && (
          <p className="campo__erro" id={idErro}>
            <Icone nome="alertaCirculo" tamanho={20} />
            <span>{erro}</span>
          </p>
        )}
      </div>
    </div>
  );
}
