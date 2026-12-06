import { useEffect, useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Cartela } from '../ui/Cartela';
import { CartelaEsqueleto } from '../ui/Carregando';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { ehNaoEncontrado, useCargaPublica } from './dados';

interface Item {
  codigo: string;
  titulo: string;
  tipo: 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outro';
  preco_centavos: number | null;
  preco_formatado: string;
  replica: boolean;
  uf: string;
  aprovado_em: string;
  foto: { id: string; alt: string; largura: number; altura: number; url: string } | null;
}
interface Catalogo {
  gerado_em: string;
  itens: Item[];
}

const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
const dia = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', timeZone: 'America/Sao_Paulo' });

/**
 * Catálogo do dia (M4, A92): as peças aprovadas nas últimas 24 horas, sem contato de ninguém, com link para cada anúncio.
 * Dá para imprimir ou salvar em PDF pelo próprio navegador, e o link pode ser colado no grupo.
 */
export default function Catalogo() {
  const { estado, recarregar } = useCargaPublica<Catalogo>('catalogo', (api, sinal) => api.chamar<Catalogo>('GET /catalogos/hoje', { sinal }));
  const [copiado, setCopiado] = useState(false);
  useEffect(() => {
    if (!copiado) return;
    const t = setTimeout(() => setCopiado(false), 2500);
    return () => clearTimeout(t);
  }, [copiado]);

  async function compartilhar() {
    const url = `${location.origin}/catalogo`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Catálogo do dia: Balcão Numismático', url });
        return;
      } catch {
        /* cancelado: cai na cópia */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiado(true);
    } catch {
      /* sem permissão de cópia: o endereço está na barra do navegador */
    }
  }

  return (
    <div className="catalogo">
      <header className="catalogo__cabeca">
        <p className="catalogo__sobre">Balcão Numismático</p>
        <h1>Catálogo do dia</h1>
        {estado.fase === 'ok' && (
          <p className="catalogo__resumo">
            {estado.dados.itens.length === 1 ? '1 peça nova' : `${estado.dados.itens.length} peças novas`} nas últimas 24 horas · {dia(estado.dados.gerado_em)}, às {hora(estado.dados.gerado_em)}
          </p>
        )}
        {estado.fase === 'ok' && (
          <div className="acoes-linha catalogo__acoes">
            <button type="button" className="botao botao--secundario" onClick={() => window.print()}>
              <Icone nome="baixar" tamanho={20} />
              Imprimir ou salvar em PDF
            </button>
            <button type="button" className="botao botao--secundario" onClick={() => void compartilhar()}>
              <Icone nome="externo" tamanho={20} />
              Compartilhar
            </button>
            {copiado && (
              <span role="status" className="catalogo__copiado">
                Link copiado
              </span>
            )}
          </div>
        )}
      </header>

      {estado.fase === 'carregando' && (
        <ul className="grade-cartelas" aria-label="Carregando o catálogo">
          {[0, 1, 2, 3].map((i) => (
            <CartelaEsqueleto key={i} />
          ))}
        </ul>
      )}
      {estado.fase === 'erro' && ehNaoEncontrado(estado.erro) && (
        <div className="catalogo__vazio">
          <h2>Nenhuma peça nova nas últimas 24 horas</h2>
          <p>Quando alguém anunciar, ela aparece aqui. Quer ser avisado de uma peça específica?</p>
          <div className="acoes-linha">
            <Link href="/alertas" className="botao botao--primario">
              Criar um alerta
            </Link>
            <Link href="/" className="botao botao--secundario">
              Ver todas as peças
            </Link>
          </div>
        </div>
      )}
      {estado.fase === 'erro' && !ehNaoEncontrado(estado.erro) && (
        <Aviso tom="erro">
          Não deu para carregar o catálogo agora.{' '}
          <button type="button" className="botao-texto" onClick={recarregar}>
            Tentar de novo
          </button>
        </Aviso>
      )}
      {estado.fase === 'ok' && (
        <ul className="grade-cartelas catalogo__grade" aria-label="Peças novas">
          {estado.dados.itens.map((c, i) => (
            <Cartela
              key={c.codigo}
              href={`/anuncio/${c.codigo.slice(1)}`}
              titulo={c.titulo}
              codigo={c.codigo}
              foto={c.foto ? { src: c.foto.url, alt: c.foto.alt } : null}
              tipo={c.tipo}
              precoCentavos={c.preco_centavos}
              uf={c.uf}
              replica={c.replica}
              prioridade={i < 2}
              semContato
            />
          ))}
        </ul>
      )}
      <p className="catalogo__rodape">O Balcão aproxima colecionadores: não recebe pagamento, não entrega e não garante a negociação.</p>
    </div>
  );
}
