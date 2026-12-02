import { useEffect, useState } from 'react';
import { Botao } from '../ui/Botao';
import { Cartela } from '../ui/Cartela';
import { EstadoVazio } from '../ui/EstadoVazio';
import { ListaCarregando } from '../ui/Carregando';
import { Aviso } from '../ui/Faixas';
import { Link } from '../ui/Link';
import { AvisoFalha, ErroCarga, PedeEntrar, carregarApi, traduzirErro, type Falha } from '../conta/comum';
import type { CartaoAnuncio } from '../anuncios/dados';

type Estado =
  | { fase: 'carregando' }
  | { fase: 'visitante' }
  | { fase: 'erro'; falha: Falha }
  | { fase: 'ok'; itens: CartaoAnuncio[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

/** /favoritos: lista privada, sem contador. Tocar no coração tira a peça da lista. */
export default function Favoritos() {
  const [s, setS] = useState<Estado>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const [aviso, setAviso] = useState('');
  const [falhaItem, setFalhaItem] = useState<Falha | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    setS({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: CartaoAnuncio[]; proximo_cursor: string | null }>('GET /favoritos', { query: { limite: 24 }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setS({ fase: 'ok', itens: r.dados.itens, cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_AUTENTICADO') return setS({ fase: 'visitante' });
        const f = traduzirErro(r.erro);
        if (f) setS({ fase: 'erro', falha: f });
      })
      .catch(() => setS({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);

  async function mais() {
    if (s.fase !== 'ok' || !s.cursor || s.carregandoMais) return;
    setS({ ...s, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: CartaoAnuncio[]; proximo_cursor: string | null }>('GET /favoritos', { query: { limite: 24, cursor: s.cursor } });
    setS((x) => {
      if (x.fase !== 'ok') return x;
      if (r.ok) return { ...x, itens: [...x.itens, ...r.dados.itens], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...x, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }

  /** O contrato da lista não traz o id do anúncio: para remover, o id vem do detalhe público (uma consulta, só ao tocar). */
  async function remover(c: CartaoAnuncio) {
    setFalhaItem(null);
    const api = await carregarApi();
    const d = await api.chamar<{ id: string }>('GET /anuncios/:codigo', { params: { codigo: c.codigo.slice(1) } });
    if (!d.ok) {
      if (d.erro.tipo !== 'cancelada') setFalhaItem({ tipo: 'geral', mensagem: 'Este anúncio não está mais disponível. Não deu para tirá-lo da lista agora; tente de novo daqui a pouco.', campos: {} });
      return;
    }
    const r = await api.chamar('DELETE /favoritos/:id', { params: { id: d.dados.id } });
    if (r.ok) {
      setS((x) => (x.fase === 'ok' ? { ...x, itens: x.itens.filter((i) => i.codigo !== c.codigo) } : x));
      setAviso(`Removido dos favoritos: ${c.titulo}.`);
    } else if (r.erro.tipo !== 'cancelada') setFalhaItem(traduzirErro(r.erro));
  }

  if (s.fase === 'visitante') return <PedeEntrar texto="Entre para ver as peças que você guardou." />;

  return (
    <div className="favoritos">
      <header className="favoritos__topo">
        <h1>Favoritos</h1>
        <p>Só você vê esta lista.</p>
      </header>
      <p className="so-leitor" role="status">
        {aviso}
      </p>
      <AvisoFalha falha={falhaItem} />
      {s.fase === 'carregando' && <ListaCarregando quantidade={4} />}
      {s.fase === 'erro' && <ErroCarga falha={s.falha} aoTentar={() => setN((x) => x + 1)} />}
      {s.fase === 'ok' && s.itens.length === 0 && (
        <EstadoVazio
          titulo="Você ainda não guardou nenhuma peça"
          texto="Toque no coração de um anúncio para guardá-lo aqui e achar de novo depois."
          acoes={
            <Link href="/" className="botao botao--primario">
              Ver as peças
            </Link>
          }
        />
      )}
      {s.fase === 'ok' && s.itens.length > 0 && (
        <>
          <ul className="grade-cartelas" aria-label="Peças guardadas">
            {s.itens.map((c) => (
              <FavoritoItem key={c.codigo} c={c} aoRemover={remover} />
            ))}
          </ul>
          {s.falhaMais && <Aviso tom="erro" viva>{s.falhaMais.mensagem}</Aviso>}
          {s.cursor && (
            <div className="inicio__mais">
              <Botao variante="secundario" cheio carregando={s.carregandoMais} textoCarregando="Buscando mais peças…" onClick={() => void mais()}>
                Carregar mais
              </Botao>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FavoritoItem({ c, aoRemover }: { c: CartaoAnuncio; aoRemover: (c: CartaoAnuncio) => Promise<void> }) {
  const [ocupado, setOcupado] = useState(false);
  return (
    <Cartela
      href={`/anuncio/${c.codigo.slice(1)}`}
      titulo={c.titulo}
      codigo={c.codigo}
      foto={c.foto ? { src: c.foto.url, alt: c.foto.alt } : null}
      tipo={c.tipo}
      precoCentavos={c.preco_centavos}
      uf={c.vendedor.uf}
      replica={c.replica}
      vendida={c.estado === 'vendido'}
      favoritavel
      guardada
      aoAlternarFavorito={async () => {
        if (ocupado) return;
        setOcupado(true);
        try {
          await aoRemover(c);
        } finally {
          setOcupado(false);
        }
      }}
    />
  );
}
