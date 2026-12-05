import { useId, type ReactNode } from 'react';
import { Icone } from './Icone';

interface PropsOpcao {
  nome: string;
  valor: string;
  marcado: boolean;
  aoMarcar: (v: string) => void;
  children: ReactNode;
}

/** Uma escolha de botão de rádio com alvo inteiro de 48 px: o quadro todo é clicável. */
export function Opcao({ nome, valor, marcado, aoMarcar, children }: PropsOpcao) {
  return (
    <label className="opcao">
      <input className="opcao__radio" type="radio" name={nome} value={valor} checked={marcado} onChange={() => aoMarcar(valor)} />
      <span className="opcao__texto">{children}</span>
    </label>
  );
}

interface PropsGrupo {
  legenda: string;
  ajuda?: string;
  erro?: string;
  colunas?: 2 | 3 | 1;
  marca?: string;
  children: ReactNode;
}

/** Grupo de escolhas com legenda, ajuda e erro ligados (leitor de tela anuncia a legenda). */
export function GrupoOpcoes({ legenda, ajuda, erro, colunas = 2, marca, children }: PropsGrupo) {
  const id = useId();
  const descricao = [marca ? `${id}-marca` : '', ajuda ? `${id}-ajuda` : '', erro ? `${id}-erro` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <fieldset className="grupo" role="radiogroup" aria-invalid={erro ? true : undefined} aria-describedby={descricao} tabIndex={erro ? -1 : undefined}>
      <legend className="campo__rotulo">{legenda}</legend>
      {marca && (
        <p className="marca-ia" id={`${id}-marca`}>
          <Icone nome="info" tamanho={18} />
          <span>{marca}</span>
        </p>
      )}
      {ajuda && (
        <p className="campo__ajuda" id={`${id}-ajuda`}>
          {ajuda}
        </p>
      )}
      <div className={`opcoes opcoes--${colunas}`}>{children}</div>
      <div aria-live="polite">
        {erro && (
          <p className="campo__erro" id={`${id}-erro`}>
            <Icone nome="alertaCirculo" tamanho={20} />
            <span>{erro}</span>
          </p>
        )}
      </div>
    </fieldset>
  );
}
