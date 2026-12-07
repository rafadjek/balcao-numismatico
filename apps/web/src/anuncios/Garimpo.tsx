import type { z } from 'zod';
import type { CartaoGarimpo } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Cartela } from '../ui/Cartela';
import { CartelaEsqueleto } from '../ui/Carregando';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { useCargaPublica } from './dados';

type Item = z.infer<typeof CartaoGarimpo>;
interface Lista {
  itens: Item[];
}

/** O motivo de o anúncio estar no Garimpo, em uma ou duas linhas curtas. */
export function SinalGarimpo({ g }: { g: Item['garimpo'] }) {
  return (
    <>
      {g.variante && (
        <span className="sinal-garimpo">
          <Icone nome="garimpo" tamanho={16} />
          <span>
            <strong>Indício da IA:</strong> {g.variante}
          </span>
        </span>
      )}
      {g.abaixo_percentual !== null && (
        <span className="sinal-garimpo">
          <Icone nome="termometro" tamanho={16} />
          <span>
            <strong>{g.abaixo_percentual}% abaixo</strong> da média das vendas confirmadas aqui
          </span>
        </span>
      )}
    </>
  );
}

/**
 * Garimpo (0460): anúncios com indício de variante apontado pela IA ou preço 20% ou mais abaixo da média das vendas
 * confirmadas no Balcão. Sempre "indício, confira": a IA pode errar e a média só existe com 5 vendas ou mais.
 */
export default function Garimpo() {
  const { estado, recarregar } = useCargaPublica<Lista>('garimpo', (api, sinal) => api.chamar<Lista>('GET /garimpo', { query: { limite: 60 }, sinal }));
  return (
    <section className="pagina-conta garimpo" aria-labelledby="garimpo-titulo">
      <header className="radar__topo">
        <span className="radar__icone" aria-hidden="true">
          <Icone nome="garimpo" tamanho={34} />
        </span>
        <div>
          <h1 id="garimpo-titulo">Garimpo</h1>
          <p>Anúncios em que a IA viu um indício de variante ou de erro de cunhagem numa foto, ou com preço bem abaixo da média das vendas confirmadas aqui.</p>
        </div>
      </header>
      <p className="aviso-fixo garimpo__aviso">
        <Icone nome="info" tamanho={20} />
        <span>São indícios, não certezas. A IA pode errar e a média vem só das vendas confirmadas no Balcão. Confira a peça com o vendedor antes de negociar.</span>
      </p>

      {estado.fase === 'carregando' && (
        <ul className="grade-cartelas" aria-label="Carregando o garimpo">
          {[0, 1, 2, 3].map((i) => (
            <CartelaEsqueleto key={i} />
          ))}
        </ul>
      )}
      {estado.fase === 'erro' && (
        <Aviso
          tom="erro"
          viva
          acoes={
            <button type="button" className="botao botao--secundario botao--compacto" onClick={recarregar}>
              Tentar de novo
            </button>
          }
        >
          Não deu para carregar o garimpo. Confira a conexão e tente de novo.
        </Aviso>
      )}
      {estado.fase === 'ok' && estado.dados.itens.length === 0 && (
        <EstadoVazio
          titulo="Nenhum indício agora"
          texto="Quando a IA apontar um indício numa foto, ou um preço ficar bem abaixo da média das vendas confirmadas, o anúncio aparece aqui."
          acoes={
            <Link href="/" className="botao botao--secundario">
              Ver todas as peças
            </Link>
          }
        />
      )}
      {estado.fase === 'ok' && estado.dados.itens.length > 0 && (
        <ul className="grade-cartelas" aria-label="Anúncios com indício">
          {estado.dados.itens.map((c, i) => (
            <Cartela
              key={c.codigo}
              href={`/anuncio/${c.codigo.slice(1)}`}
              titulo={c.titulo}
              codigo={c.codigo}
              foto={c.foto ? { src: c.foto.url, alt: c.foto.alt } : null}
              tipo={c.tipo}
              precoCentavos={c.preco_centavos}
              uf={c.vendedor.uf}
              vendedor={c.vendedor.nome}
              lote={c.categoria === 'lote'}
              replica={c.replica}
              prioridade={i < 2}
              sinal={<SinalGarimpo g={c.garimpo} />}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
