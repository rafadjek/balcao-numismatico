import { Aviso } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { Denunciar } from '../usuario/Denunciar';
import { parametros } from '../rotas';
import { useCaminho } from '../roteador';
import { diaBr, ehNaoEncontrado, useCargaPublica, type Perfil as DadosPerfil } from './dados';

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

export default function Perfil() {
  const caminho = useCaminho();
  const id = parametros('/perfil/:id', caminho)?.id ?? '';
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
  const { quantidade, nota_media } = p.avaliacoes;
  const avaliacoes = nota_media !== null && quantidade >= 3 ? `Nota ${nota_media.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} de 5 em ${quantidade} avaliações` : p.rotulo_reputacao;
  return (
    <section className="perfil" aria-labelledby="perfil-titulo">
      <p className="detalhe__volta">
        <Link href="/" className="voltar">
          <Icone nome="voltar" tamanho={20} />
          Todas as peças
        </Link>
      </p>
      <header className="perfil__topo">
        <span className="janela" aria-hidden="true">
          <Icone nome="usuario" tamanho={28} />
        </span>
        <div>
          <h1 id="perfil-titulo">{p.nome}</h1>
          <p className="perfil__uf">Vendedor em {p.uf}</p>
        </div>
      </header>
      <dl className="dados-lista dados-lista--perfil">
        <div>
          <dt>Membro desde</dt>
          <dd className="medida">{diaBr(p.membro_desde)}</dd>
        </div>
        <div>
          <dt>Negociações confirmadas</dt>
          <dd>{p.negociacoes_confirmadas === 0 ? 'Sem negociações confirmadas' : <span className="medida">{p.negociacoes_confirmadas}</span>}</dd>
        </div>
        <div>
          <dt>Avaliações</dt>
          <dd>{avaliacoes}</dd>
        </div>
      </dl>
      <div className="perfil__denunciar">
        <Denunciar alvoTipo="conta" alvoId={p.id} rotulo="Denunciar este perfil" voltar={`/perfil/${p.id}`} />
      </div>
    </section>
  );
}
