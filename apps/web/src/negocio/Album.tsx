import { useEffect, useState, type FormEvent } from 'react';
import { itemDoAlbum } from '@balcao/shared/dominio';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { Cartela } from '../ui/Cartela';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { AvisoFalha, CartelaCarregando, ErroCarga, PedeEntrar, carregarApi, dataBr, traduzirErro, useCarga, useEnvio, type Falha } from '../conta/comum';
import type { CartaoAnuncio, PaginaAnuncios } from '../anuncios/dados';
import { guardarAlbum, type Album as DadosAlbum } from './album-loja';
import { useVisao } from './util';

/** Quantos itens do álbum entram na procura automática de "À venda agora" (uma busca por item). */
const PROCURA_MAX = 8;

/** À venda agora: procura os primeiros itens do álbum na busca pública e guarda só o que casa de verdade com o item. */
function AVendaAgora({ textos }: { textos: readonly string[] }) {
  const [achados, setAchados] = useState<CartaoAnuncio[] | null>(null);
  const chave = textos.slice(0, PROCURA_MAX).join('\n');
  useEffect(() => {
    if (!chave) return setAchados([]);
    const ctl = new AbortController();
    setAchados(null);
    void carregarApi().then(async (api) => {
      const vistos = new Map<string, CartaoAnuncio>();
      for (const t of chave.split('\n')) {
        const r = await api.chamar<PaginaAnuncios>('GET /anuncios', { query: { q: t, limite: 12 }, sinal: ctl.signal });
        if (ctl.signal.aborted) return;
        if (r.ok) for (const c of r.dados.itens) if (c.estado === 'ativo' && itemDoAlbum([t], c.titulo)) vistos.set(c.codigo, c);
      }
      setAchados([...vistos.values()]);
    });
    return () => ctl.abort();
  }, [chave]);

  if (!chave) return null;
  return (
    <section className="album__venda" aria-labelledby="album-venda-titulo">
      <h2 id="album-venda-titulo">À venda agora</h2>
      {achados === null && (
        <p className="detalhe__nota" role="status">
          Procurando as peças do seu álbum…
        </p>
      )}
      {achados !== null && achados.length === 0 && <p className="detalhe__nota">Nenhuma peça do seu álbum está à venda agora. Para ser avisado quando aparecer, crie um alerta no Radar.</p>}
      {achados !== null && achados.length > 0 && (
        <ul className="grade-cartelas" aria-label="Peças do seu álbum à venda">
          {achados.map((c) => (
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
            />
          ))}
        </ul>
      )}
      {textos.length > PROCURA_MAX && <p className="detalhe__nota">A procura automática olha os {PROCURA_MAX} itens mais recentes. Para os outros, use “Procurar” em cada um.</p>}
    </section>
  );
}

/**
 * Meu Álbum (0460): a lista das peças que faltam na coleção. Quando alguém anuncia uma delas, a cartela ganha o selo
 * "Falta na sua coleção" em todo o site. A lista é só da pessoa (sai na exportação e some com a conta).
 */
export default function Album() {
  const { estado, recarregar, definir } = useCarga<DadosAlbum>('GET /album');
  const visao = useVisao();
  const [texto, setTexto] = useState('');
  const [erroCampo, setErroCampo] = useState('');
  const [aviso, setAviso] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const conta = visao.fase === 'conta' ? visao.id : null;

  useEffect(() => {
    if (estado.fase === 'ok' && conta) guardarAlbum(conta, estado.dados);
  }, [estado, conta]);

  if (estado.fase === 'carregando') return <CartelaCarregando texto="Abrindo o seu álbum…" />;
  if (estado.fase === 'visitante') return <PedeEntrar texto="Entre para montar o seu álbum: a lista das peças que faltam na sua coleção. Avisamos com um selo quando alguém anunciar uma delas." />;
  if (estado.fase === 'erro') {
    return (
      <div className="pagina-conta">
        <h1>Meu álbum</h1>
        <ErroCarga falha={estado.falha} aoTentar={recarregar} />
      </div>
    );
  }
  const d = estado.dados;
  const cheio = d.itens.length >= d.maximo;

  function atualizar(novo: DadosAlbum) {
    definir(novo);
    if (conta) guardarAlbum(conta, novo);
  }

  async function incluir(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setAviso('');
    setFalha(null);
    const t = texto.replace(/\s+/g, ' ').trim();
    if (t.length < 2) return setErroCampo('Escreva a peça que falta, por exemplo: 1 cruzeiro 1945.');
    if (t.length > 80) return setErroCampo('Use até 80 letras. Basta a denominação e o ano.');
    setErroCampo('');
    const r = await executar((api) => api.chamar<DadosAlbum>('POST /album', { corpo: { texto: t } }));
    if (!r) return;
    if (!r.ok) return setFalha(traduzirErro(r.erro));
    atualizar(r.dados);
    setTexto('');
    setAviso(`Incluída no álbum: ${t}.`);
  }

  async function tirar(id: string, nome: string) {
    setAviso('');
    setFalha(null);
    const r = await executar((api) => api.chamar<DadosAlbum>('DELETE /album/:id', { params: { id } }));
    if (!r) return;
    if (r.ok) {
      atualizar(r.dados);
      return setAviso(`Saiu do álbum: ${nome}.`);
    }
    if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_ENCONTRADO') return atualizar({ ...d, itens: d.itens.filter((x) => x.id !== id) });
    setFalha(traduzirErro(r.erro));
  }

  return (
    <section className="pagina-conta album" aria-labelledby="album-titulo">
      <header className="radar__topo">
        <span className="radar__icone" aria-hidden="true">
          <Icone nome="album" tamanho={34} />
        </span>
        <div>
          <h1 id="album-titulo">Meu álbum</h1>
          <p>Liste as peças que faltam na sua coleção. Quando alguém anunciar uma delas, o anúncio ganha o selo “Falta na sua coleção”.</p>
        </div>
      </header>
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      <AvisoFalha falha={falha} />
      <form className="album__form" onSubmit={(e) => void incluir(e)} noValidate>
        <Campo
          rotulo="Peça que falta"
          ajuda="Escreva como você procuraria: denominação e ano. Ex.: 1 cruzeiro 1945, 960 réis 1810."
          erro={erroCampo || undefined}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          maxLength={80}
          autoComplete="off"
          name="album_texto"
        />
        <Botao type="submit" carregando={enviando} textoCarregando="Incluindo…" motivoDesabilitado={cheio ? `O álbum já tem ${d.maximo} peças. Tire alguma para incluir outra.` : undefined}>
          <Icone nome="mais" tamanho={20} />
          Incluir no álbum
        </Botao>
      </form>

      <h2 className="radar__subtitulo">
        Peças que faltam{' '}
        <span className="radar__conta">
          {d.itens.length} de {d.maximo}
        </span>
      </h2>
      {d.itens.length === 0 ? (
        <EstadoVazio titulo="Seu álbum está vazio" texto="Inclua a primeira peça que falta na sua coleção no campo acima. Ela passa a ser marcada em todo o site." nivel={3} />
      ) : (
        <ul className="radar-lista">
          {d.itens.map((i) => (
            <li key={i.id} className="radar-item">
              <div className="radar-item__corpo">
                <p className="radar-item__resumo">{i.texto}</p>
                <p className="radar-item__meta">
                  <span>Incluída em {dataBr(i.criado_em)}</span>
                </p>
              </div>
              <div className="radar-item__acoes">
                <Link href={`/?${new URLSearchParams({ q: i.texto.slice(0, 100) })}`} className="botao botao--secundario botao--compacto">
                  Procurar
                </Link>
                <button type="button" className="botao botao--secundario botao--compacto" disabled={enviando} onClick={() => void tirar(i.id, i.texto)} aria-label={`Já tenho, tirar do álbum: ${i.texto}`}>
                  Já tenho
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <AVendaAgora textos={d.itens.map((i) => i.texto)} />
    </section>
  );
}
