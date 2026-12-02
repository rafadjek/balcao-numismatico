import { formatarPreco } from '@balcao/shared/formatos';

export type TipoPeca = 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outros';

export const ROTULO_TIPO: Record<TipoPeca, string> = {
  moeda: 'Moeda',
  cedula: 'Cédula',
  selo: 'Selo',
  medalha: 'Medalha',
  outros: 'Outros',
};

/** O tipo sempre vai por extenso: a cor sozinha nunca é a informação. */
export function EtiquetaTipo({ tipo }: { tipo: TipoPeca }) {
  return <span className={`etiqueta etiqueta--${tipo}`}>{ROTULO_TIPO[tipo]}</span>;
}

/** Preço em centavos, ou "A combinar" quando o vendedor não informou. */
export function EtiquetaPreco({ centavos }: { centavos: number | null }) {
  return <span className="etiqueta-preco">{formatarPreco(centavos)}</span>;
}

export function EtiquetaUf({ uf }: { uf: string }) {
  return (
    <span className="etiqueta etiqueta--uf">
      <span className="so-leitor">Estado: </span>
      {uf}
    </span>
  );
}

export function EtiquetaReplica() {
  return <span className="etiqueta etiqueta--replica">Réplica</span>;
}
