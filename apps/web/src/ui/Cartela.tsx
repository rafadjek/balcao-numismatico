import { useState } from 'react';
import { Icone } from './Icone';
import { EtiquetaPreco, EtiquetaReplica, EtiquetaTipo, EtiquetaUf, type TipoPeca } from './Etiqueta';

interface Props {
  href: string;
  titulo: string;
  codigo: string;
  foto: { src: string; alt: string };
  tipo: TipoPeca;
  precoCentavos: number | null;
  uf: string;
  replica?: boolean;
  demonstracao?: boolean;
  /** Presente só para quem pode favoritar (conta); sem contador. */
  favoritavel?: boolean;
  prioridade?: boolean;
}

/** Cartela de anúncio: foto 1:1 sobre o tapete, legenda em até 2 linhas, etiquetas. O card inteiro é o link. */
export function Cartela({ href, titulo, codigo, foto, tipo, precoCentavos, uf, replica, demonstracao, favoritavel, prioridade }: Props) {
  const [guardada, setGuardada] = useState(false);
  return (
    <li className="cartela">
      <div className="cartela__foto">
        <img
          src={foto.src}
          alt={foto.alt}
          width={400}
          height={400}
          loading={prioridade ? undefined : 'lazy'}
          fetchPriority={prioridade ? 'high' : undefined}
          decoding="async"
        />
        {demonstracao && <span className="etiqueta etiqueta--demo cartela__demo">Demonstração</span>}
        {favoritavel && (
          <button
            type="button"
            className="botao-icone cartela__favorito"
            aria-pressed={guardada}
            aria-label={guardada ? `Remover dos favoritos: ${titulo}` : `Guardar nos favoritos: ${titulo}`}
            onClick={() => setGuardada((v) => !v)}
          >
            <Icone nome="coracao" />
          </button>
        )}
      </div>
      <div className="cartela__corpo">
        <span className="cartela__codigo codigo">{codigo}</span>
        <h3 className="cartela__titulo">
          <a href={href}>{titulo}</a>
        </h3>
        <div className="cartela__linha">
          <EtiquetaTipo tipo={tipo} />
          {replica && <EtiquetaReplica />}
        </div>
        <div className="cartela__linha">
          <EtiquetaPreco centavos={precoCentavos} />
          <EtiquetaUf uf={uf} />
        </div>
      </div>
    </li>
  );
}
