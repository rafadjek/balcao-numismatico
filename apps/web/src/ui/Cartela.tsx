import { useState, type ReactNode } from 'react';
import { useFaltaNoAlbum } from '../negocio/album-loja';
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
  /** Nome público do vendedor (lista pública). */
  vendedor?: string;
  /** Categoria "lote" (preço por peça) ganha a etiqueta Lote. */
  lote?: boolean;
  /** Esconde o atalho de contato (vitrine, favoritos já tem o seu fluxo). */
  semContato?: boolean;
  /** Radar de Garimpo: o motivo de o anúncio estar na lista (indício da IA ou preço abaixo da média). */
  sinal?: ReactNode;
}

/** Cartela de anúncio: foto 1:1 sobre o tapete, legenda em até 2 linhas, etiquetas. O card inteiro é o link. */
export function Cartela({
  href,
  titulo,
  codigo,
  foto,
  tipo,
  precoCentavos,
  uf,
  replica,
  vendida,
  demonstracao,
  favoritavel,
  prioridade,
  guardada: guardadaFora,
  aoAlternarFavorito,
  vendedor,
  lote,
  semContato,
  sinal,
}: Props) {
  const [guardadaLocal, setGuardadaLocal] = useState(false);
  const guardada = guardadaFora ?? guardadaLocal;
  const falta = useFaltaNoAlbum(titulo);
  return (
    <li className="cartela">
      <div className="cartela__foto">
        {foto ? (
          <img src={foto.src} alt={foto.alt} width={400} height={400} loading={prioridade ? undefined : 'lazy'} fetchPriority={prioridade ? 'high' : undefined} decoding="async" />
        ) : (
          <span className="cartela__sem-foto">
            <Icone nome="semFoto" tamanho={32} />
            Sem foto
          </span>
        )}
        {falta && !vendida && (
          <span className="cartela__falta" title={`No seu álbum: ${falta}`}>
            <Icone nome="album" tamanho={16} />
            Falta na sua coleção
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
        <div className="cartela__linha cartela__selos">
          <EtiquetaTipo tipo={tipo} />
          {lote && <span className="etiqueta etiqueta--lote">Lote</span>}
          {replica && <EtiquetaReplica />}
          {vendida && <span className="etiqueta etiqueta--vendida">Vendida</span>}
        </div>
        <h3 className="cartela__titulo">
          <Link href={href}>{titulo}</Link>
        </h3>
        <p className="cartela__meta">
          <span className="cartela__codigo codigo">{codigo}</span>
          {vendedor ? <span>{vendedor}</span> : null}
          <EtiquetaUf uf={uf} />
        </p>
        <div className="cartela__preco">
          <EtiquetaPreco centavos={precoCentavos} />
        </div>
        {sinal && <div className="cartela__sinal">{sinal}</div>}
        {!vendida && !semContato && (
          <Link href={`${href}#contato`} className="cartela__contato" aria-label={`Falar com o vendedor: ${titulo}`}>
            <Icone nome="conversa" tamanho={20} />
            Falar com o vendedor
          </Link>
        )}
      </div>
    </li>
  );
}
