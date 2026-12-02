import type { ReactNode } from 'react';
import { Icone, type NomeIcone } from './Icone';

export type EstadoAnuncio = 'rascunho' | 'analise' | 'ativo' | 'recusado' | 'pausado' | 'vendida' | 'removido';

const ESTADOS: Record<EstadoAnuncio, { icone: NomeIcone; rotulo: string }> = {
  rascunho: { icone: 'lapis', rotulo: 'Rascunho' },
  analise: { icone: 'relogio', rotulo: 'Em análise' },
  ativo: { icone: 'certo', rotulo: 'Ativo' },
  recusado: { icone: 'errado', rotulo: 'Recusado' },
  pausado: { icone: 'pausa', rotulo: 'Pausado' },
  vendida: { icone: 'etiqueta', rotulo: 'Vendida' },
  removido: { icone: 'proibido', rotulo: 'Removido' },
};

interface PropsEstado {
  estado: EstadoAnuncio;
  /** Detalhe colado ao rótulo; começa com a pontuação, por exemplo ": faltou o verso da peça." */
  children?: ReactNode;
  acoes?: ReactNode;
}

/** Faixa de estado do anúncio: ícone + texto + cor. Nunca só cor. */
export function FaixaEstado({ estado, children, acoes }: PropsEstado) {
  const { icone, rotulo } = ESTADOS[estado];
  return (
    <div className={`faixa faixa--${estado}`}>
      <span className="faixa__icone">
        <Icone nome={icone} tamanho={22} />
      </span>
      <p className="faixa__texto">
        {rotulo}
        {children}
      </p>
      {acoes && <div className="faixa__acoes">{acoes}</div>}
    </div>
  );
}

export type TomAviso = 'erro' | 'aviso' | 'sucesso' | 'info';
const ICONE_AVISO: Record<TomAviso, NomeIcone> = { erro: 'alerta', aviso: 'alertaCirculo', sucesso: 'certo', info: 'info' };

interface PropsAviso {
  tom: TomAviso;
  children: ReactNode;
  acoes?: ReactNode;
  /** Mensagens que surgem depois do carregamento avisam o leitor de tela. */
  viva?: boolean;
}

/** Aviso em linha (erro de rede, cota, canal fora). Mantém o que já estava na tela. */
export function Aviso({ tom, children, acoes, viva = false }: PropsAviso) {
  return (
    <div className={`faixa faixa--${tom}`} role={viva ? (tom === 'erro' ? 'alert' : 'status') : undefined}>
      <span className="faixa__icone">
        <Icone nome={ICONE_AVISO[tom]} tamanho={22} />
      </span>
      <p className="faixa__texto">{children}</p>
      {acoes && <div className="faixa__acoes">{acoes}</div>}
    </div>
  );
}
