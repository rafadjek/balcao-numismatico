import { diaBr, type Perfil } from '../anuncios/dados';

/** Reputação com dados reais: nota só a partir de 3 avaliações; antes disso, só a contagem. */
export function textoAvaliacoes(p: Perfil): { principal: string; apoio: string | null } {
  const { quantidade, nota_media } = p.avaliacoes;
  if (quantidade === 0) return { principal: 'Sem avaliações ainda', apoio: null };
  if (nota_media !== null && quantidade >= 3) {
    return { principal: `Nota ${nota_media.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} de 5`, apoio: `em ${quantidade} avaliações` };
  }
  return { principal: quantidade === 1 ? '1 avaliação' : `${quantidade} avaliações`, apoio: 'A nota aparece a partir de 3 avaliações.' };
}

export function Reputacao({ perfil, compacto = false }: { perfil: Perfil; compacto?: boolean }) {
  const av = textoAvaliacoes(perfil);
  return (
    <dl className={`dados-lista${compacto ? '' : ' dados-lista--perfil'}`}>
      <div>
        <dt>Membro desde</dt>
        <dd className="medida">{diaBr(perfil.membro_desde)}</dd>
      </div>
      <div>
        <dt>Negociações confirmadas</dt>
        <dd>{perfil.negociacoes_confirmadas === 0 ? 'Sem negociações confirmadas' : <span className="medida">{perfil.negociacoes_confirmadas}</span>}</dd>
      </div>
      <div>
        <dt>Avaliações</dt>
        <dd>
          <span>{av.principal}</span>
          {av.apoio && <span className="dados-lista__apoio">{av.apoio}</span>}
        </dd>
      </div>
    </dl>
  );
}
