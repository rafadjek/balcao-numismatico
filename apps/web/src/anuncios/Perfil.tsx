import { Aviso } from '../ui/Faixas';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Cartela } from '../ui/Cartela';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { Denunciar } from '../usuario/Denunciar';
import { Bloquear } from '../negocio/Bloquear';
import { Reputacao } from '../negocio/Reputacao';
import { useVisao } from '../negocio/util';
import { parametros } from '../rotas';
import { useCaminho } from '../roteador';
import { ehNaoEncontrado, useCargaPublica, type PaginaAnuncios, type Perfil as DadosPerfil } from './dados';

function NaoEncontrado() {
  return (
    <div className="simples">
      <h1>Perfil não encontrado</h1>
      <p>Esta página não existe ou não está disponível.</p>
      <Link href="/" className="botao botao--primario">
        Ver outras peças
      </Link>
    </div>
  );
}

function Pecas({ id, nome }: { id: string; nome: string }) {
  const { estado, recarregar } = useCargaPublica(`pecas-${id}`, (api, sinal) => api.chamar<PaginaAnuncios>('GET /anuncios', { query: { vendedor: id, limite: 12 }, sinal }));
  return (
    <section className="perfil__pecas" aria-labelledby="pecas-titulo">
      <h2 id="pecas-titulo">Peças de {nome}</h2>
      {estado.fase === 'carregando' && (
        <p className="carregando__texto" role="status">
          Buscando as peças…
        </p>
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
          Não deu para carregar as peças agora. Confira a conexão e tente de novo.
        </Aviso>
      )}
      {estado.fase === 'ok' && estado.dados.itens.length === 0 && <EstadoVazio nivel={3} titulo="Nenhuma peça à venda agora" texto="Quando este vendedor publicar um anúncio, ele aparece aqui." />}
      {estado.fase === 'ok' && estado.dados.itens.length > 0 && (
        <ul className="grade-cartelas grade-cartelas--perfil" aria-label={`Anúncios de ${nome}`}>
          {estado.dados.itens.map((c) => (
            <Cartela key={c.codigo} href={`/anuncio/${c.codigo.slice(1)}`} titulo={c.titulo} codigo={c.codigo} foto={c.foto ? { src: c.foto.url, alt: c.foto.alt } : null} tipo={c.tipo} precoCentavos={c.preco_centavos} uf={c.vendedor.uf} lote={c.categoria === 'lote'} replica={c.replica} vendida={c.estado === 'vendido'} />
          ))}
        </ul>
      )}
    </section>
  );
}

export default function Perfil() {
  const caminho = useCaminho();
  const id = parametros('/perfil/:id', caminho)?.id ?? '';
  const visao = useVisao();
  const { estado, recarregar } = useCargaPublica(id, (api, sinal) => api.chamar<DadosPerfil>('GET /perfis/:id', { params: { id }, sinal }));

  if (estado.fase === 'carregando') {
    return (
      <p className="carregando__texto" role="status">
        Abrindo o perfil…
      </p>
    );
  }
  if (estado.fase === 'erro') {
    if (ehNaoEncontrado(estado.erro)) return <NaoEncontrado />;
    return (
      <Aviso
        tom="erro"
        viva
        acoes={
          <button type="button" className="botao botao--secundario botao--compacto" onClick={recarregar}>
            Tentar de novo
          </button>
        }
      >
        Não deu para abrir o perfil. Confira a conexão e tente de novo.
      </Aviso>
    );
  }

  const p = estado.dados;
  const proprio = visao.fase === 'conta' && visao.id === p.id;
  return (
    <section className="perfil" aria-labelledby="perfil-titulo">
      <p className="detalhe__volta">
        <Link href="/" className="voltar">
          <Icone nome="voltar" tamanho={20} />
          Todas as peças
        </Link>
      </p>
      <div className="perfil__grade">
        <div className="perfil__lado">
          <header className="perfil__topo">
            <span className="janela" aria-hidden="true">
              <Icone nome="usuario" tamanho={28} />
            </span>
            <div>
              <h1 id="perfil-titulo">{p.nome}</h1>
              <p className="perfil__uf">Vendedor em {p.uf}</p>
            </div>
          </header>
          <h2 className="perfil__subtitulo">Reputação</h2>
          <Reputacao perfil={p} />
          <p className="perfil__nota">Só contam negociações que as duas partes confirmaram. O Balcão não recebe pagamento nem garante a negociação.</p>
          {!proprio && (
            <div className="perfil__acoes">
              <Bloquear visao={visao} contaId={p.id} nome={p.nome} />
              <Denunciar alvoTipo="conta" alvoId={p.id} rotulo="Denunciar este perfil" voltar={`/perfil/${p.id}`} />
            </div>
          )}
        </div>
        <Pecas id={p.id} nome={p.nome} />
      </div>
    </section>
  );
}
