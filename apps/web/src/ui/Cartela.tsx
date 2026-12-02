import { useState } from 'react';
import { Icone } from './Icone';
import { Link } from './Link';
import { EtiquetaPreco, EtiquetaReplica, EtiquetaTipo, EtiquetaUf, type TipoPeca } from './Etiqueta';

interface Props {
  href: string;
  titulo: string;
  codigo: string;
  /** Sem foto (o contrato permite): mostra o tapete com a janela vazia. */
  foto: { src: string; alt: string } | null;
  tipo: TipoPeca;
  precoCentavos: number | null;
  uf: string;
  replica?: boolean;
  vendida?: boolean;
  demonstracao?: boolean;
  /** Presente só para quem pode favoritar (conta); sem contador. */
  favoritavel?: boolean;
  /** Quando a tela controla o favorito (lista de Favoritos), passa o estado e o que fazer ao tocar. */
  guardada?: boolean;
  aoAlternarFavorito?: () => void;
  prioridade?: boolean;
}

/** Cartela de anúncio: foto 1:1 sobre o tapete, legenda em até 2 linhas, etiquetas. O card inteiro é o link. */
export function Cartela({ href, titulo, codigo, foto, tipo, precoCentavos, uf, replica, vendida, demonstracao, favoritavel, prioridade, guardada: guardadaFora, aoAlternarFavorito }: Props) {
  const [guardadaLocal, setGuardadaLocal] = useState(false);
  const guardada = guardadaFora ?? guardadaLocal;
  return (
    <li className="cartela">
      <div className="cartela__foto">
        {foto ? (
          <img
            src={foto.src}
            alt={foto.alt}
            width={400}
            height={400}
            loading={prioridade ? undefined : 'lazy'}
            fetchPriority={prioridade ? 'high' : undefined}
            decoding="async"
          />
        ) : (
          <span className="cartela__sem-foto">
            <Icone nome="semFoto" tamanho={32} />
            Sem foto
          </span>
        )}
        {__VITRINE__ && demonstracao && <span className="etiqueta etiqueta--demo cartela__demo">Demonstração</span>}
        {favoritavel && (
          <button
            type="button"
            className="botao-icone cartela__favorito"
            aria-pressed={guardada}
            aria-label={guardada ? `Remover dos favoritos: ${titulo}` : `Guardar nos favoritos: ${titulo}`}
            onClick={() => (aoAlternarFavorito ? aoAlternarFavorito() : setGuardadaLocal((v) => !v))}
          >
            <Icone nome="coracao" />
          </button>
        )}
      </div>
      <div className="cartela__corpo">
        <span className="cartela__codigo codigo">{codigo}</span>
        <h3 className="cartela__titulo">
          <Link href={href}>{titulo}</Link>
        </h3>
        <div className="cartela__linha">
          <EtiquetaTipo tipo={tipo} />
          {replica && <EtiquetaReplica />}
          {vendida && <span className="etiqueta etiqueta--vendida">Vendida</span>}
        </div>
        <div className="cartela__linha">
          <EtiquetaPreco centavos={precoCentavos} />
          <EtiquetaUf uf={uf} />
        </div>
      </div>
    </li>
  );
}
