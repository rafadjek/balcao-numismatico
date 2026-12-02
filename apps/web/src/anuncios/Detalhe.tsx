import { useEffect } from 'react';
import type { z } from 'zod';
import type { TiposPeca } from '@balcao/shared/contratos';
import { formatarReais } from '@balcao/shared/formatos';
import { Aviso, FaixaEstado } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { EtiquetaPreco, EtiquetaReplica, EtiquetaTipo } from '../ui/Etiqueta';
import { parametros } from '../rotas';
import { useCaminho } from '../roteador';
import { useSessao } from '../conta/comum';
import { Galeria } from './Galeria';
import { diaBr, ehNaoEncontrado, ROTULO_CONSERVACAO, useCargaPublica, type DetalheAnuncio, type Perfil } from './dados';

type Tipos = z.infer<typeof TiposPeca>;

/** Rótulos de reserva, para campos que o catálogo de tipos não descreve. */
const ROTULO_CAMPO: Record<string, string> = {
  pais: 'País',
  periodo: 'Período',
  denominacao: 'Denominação',
  ano: 'Ano',
  material: 'Material',
  conservacao: 'Conservação',
  peso: 'Peso',
  diametro: 'Diâmetro',
  espessura: 'Espessura',
  largura: 'Largura',
  altura: 'Altura',
};
const UNIDADE_CAMPO: Record<string, string> = { peso: 'g', diametro: 'mm', espessura: 'mm', largura: 'mm', altura: 'mm' };
const SEM_MILHAR = new Set(['ano']);

function humanizar(chave: string): string {
  const t = chave.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function formatarValor(chave: string, v: string | number | boolean | string[]): { texto: string; medida: boolean } {
  if (Array.isArray(v)) return { texto: v.join(', '), medida: false };
  if (typeof v === 'boolean') return { texto: v ? 'Sim' : 'Não', medida: false };
  if (typeof v === 'number') return { texto: new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3, useGrouping: !SEM_MILHAR.has(chave) }).format(v), medida: true };
  if (chave === 'conservacao') return { texto: ROTULO_CONSERVACAO[v] ?? v, medida: false };
  return { texto: v, medida: false };
}

export function Medidas({ anuncio, tipos }: { anuncio: DetalheAnuncio; tipos: Tipos | null }) {
  const catalogo = new Map((tipos?.tipos.find((t) => t.tipo === anuncio.tipo)?.campos ?? []).map((c) => [c.chave, c]));
  const linhas = Object.entries(anuncio.campos_dominio).map(([chave, valor]) => {
    const c = catalogo.get(chave);
    const { texto, medida } = formatarValor(chave, valor);
    const unidade = c?.unidade ?? UNIDADE_CAMPO[chave];
    return { chave, rotulo: c?.rotulo ?? ROTULO_CAMPO[chave] ?? humanizar(chave), texto: medida && unidade ? `${texto} ${unidade}` : texto, medida };
  });
  const extras: { rotulo: string; texto: string; medida: boolean }[] = [];
  if (anuncio.quantidade > 1) extras.push({ rotulo: 'Quantidade', texto: `${anuncio.quantidade} peças`, medida: true });
  if (linhas.length === 0 && extras.length === 0) return null;
  return (
    <section className="detalhe__secao" aria-labelledby="medidas-titulo">
      <h2 id="medidas-titulo">Dados da peça</h2>
      <p className="detalhe__nota">Informado pelo vendedor. O Balcão não confere nem atesta estes dados.</p>
      <table className="medidas">
        <caption className="so-leitor">Dados da peça, informados pelo vendedor</caption>
        <tbody>
          {[...linhas, ...extras].map((l) => (
            <tr key={l.rotulo}>
              <th scope="row">{l.rotulo}</th>
              <td className={l.medida ? 'medida' : undefined}>{l.texto}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Reputacao({ perfil }: { perfil: Perfil }) {
  const { quantidade, nota_media } = perfil.avaliacoes;
  const nota = nota_media !== null && quantidade >= 3 ? `Nota ${nota_media.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} de 5 em ${quantidade} avaliações` : perfil.rotulo_reputacao;
  return (
    <dl className="dados-lista">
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
        <dd>{nota}</dd>
      </div>
    </dl>
  );
}

function Vendedor({ anuncio }: { anuncio: DetalheAnuncio }) {
  const v = anuncio.vendedor;
  const { estado: perfil } = useCargaPublica(v.id, (api, sinal) => api.chamar<Perfil>('GET /perfis/:id', { params: { id: v.id }, sinal }));
  return (
    <section className="detalhe__secao" aria-labelledby="vendedor-titulo">
      <h2 id="vendedor-titulo">Vendedor</h2>
      <p className="vendedor__nome">
        <Link href={`/perfil/${v.id}`}>{v.nome}</Link>
        <span className="vendedor__uf">{v.uf}</span>
      </p>
      {perfil.fase === 'ok' && <Reputacao perfil={perfil.dados} />}
      {perfil.fase === 'carregando' && <p className="detalhe__nota">Carregando os dados do vendedor…</p>}
      {perfil.fase === 'erro' && <p className="detalhe__nota">Não deu para carregar os dados do vendedor agora.</p>}
    </section>
  );
}

function Acoes({ codigo }: { codigo: string }) {
  const { estado } = useSessao();
  const voltar = encodeURIComponent(`/anuncio/${codigo.slice(1)}`);
  const visitante = estado.fase !== 'pronta' || estado.sessao.visitante;
  return (
    <div className="acoes">
      {visitante ? (
        <>
          <Link href={`/entrar?voltar=${voltar}`} className="botao botao--primario botao--cheio">
            Ver contato
          </Link>
          <p className="acoes__ajuda">Entre para ver o contato.</p>
        </>
      ) : (
        <Botao cheio motivoDesabilitado="A revelação do contato chega no próximo lote.">
          Ver contato
        </Botao>
      )}
      {visitante ? (
        <Link href={`/entrar?voltar=${voltar}`} className="botao botao--secundario botao--cheio acoes__denunciar">
          Denunciar
        </Link>
      ) : (
        <Botao variante="secundario" cheio motivoDesabilitado="A denúncia chega no próximo lote.">
          Denunciar
        </Botao>
      )}
    </div>
  );
}

function NaoDisponivel() {
  return (
    <div className="simples">
      <h1>Este anúncio não está disponível</h1>
      <p>Esta página não existe ou não está disponível. O anúncio pode ter sido removido ou estar em análise.</p>
      <Link href="/" className="botao botao--primario">
        Ver outras peças
      </Link>
    </div>
  );
}

function Esqueleto() {
  return (
    <div className="detalhe" aria-busy="true">
      <p className="carregando__texto" role="status">
        Abrindo o anúncio…
      </p>
      <div className="detalhe__grade">
        <div className="esqueleto__foto detalhe__esqueleto">
          <div className="esqueleto__janela" />
        </div>
        <div className="detalhe__info">
          <div className="esqueleto__linha" />
          <div className="esqueleto__linha esqueleto__linha--curta" />
        </div>
      </div>
    </div>
  );
}

export default function Detalhe() {
  const caminho = useCaminho();
  const codigo = parametros('/anuncio/:codigo', caminho)?.codigo ?? '';
  const { estado, recarregar } = useCargaPublica(codigo, (api, sinal) => api.chamar<DetalheAnuncio>('GET /anuncios/:codigo', { params: { codigo }, sinal }));
  const tipos = useCargaPublica('tipos', (api, sinal) => api.chamar<Tipos>('GET /tipos-peca', { sinal }));

  useEffect(() => {
    if (estado.fase === 'ok') document.title = `${estado.dados.titulo} · Balcão`;
  }, [estado]);

  if (estado.fase === 'carregando') return <Esqueleto />;
  if (estado.fase === 'erro') {
    if (ehNaoEncontrado(estado.erro)) return <NaoDisponivel />;
    return (
      <div className="detalhe">
        <Aviso
          tom="erro"
          viva
          acoes={
            <button type="button" className="botao botao--secundario botao--compacto" onClick={recarregar}>
              Tentar de novo
            </button>
          }
        >
          Não deu para abrir o anúncio. Confira a conexão e tente de novo.
        </Aviso>
        <p className="detalhe__volta">
          <Link href="/">Voltar para as peças</Link>
        </p>
      </div>
    );
  }

  const a = estado.dados;
  const vendida = a.faixa === 'vendida' || a.estado === 'vendido';
  return (
    <article className="detalhe" aria-labelledby="anuncio-titulo">
      <p className="detalhe__volta">
        <Link href="/" className="voltar">
          <Icone nome="voltar" tamanho={20} />
          Todas as peças
        </Link>
      </p>
      {vendida && (
        <div className="detalhe__faixa">
          <FaixaEstado estado="vendida">. Esta peça não está mais à venda.</FaixaEstado>
        </div>
      )}
      <div className="detalhe__grade">
        <Galeria fotos={a.fotos} />
        <div className="detalhe__info">
          <header className="detalhe__cabeca">
            <div className="detalhe__etiquetas">
              <EtiquetaTipo tipo={a.tipo} />
              {a.replica && <EtiquetaReplica />}
              <span className="codigo detalhe__codigo">{a.codigo}</span>
            </div>
            <h1 id="anuncio-titulo">{a.titulo}</h1>
            <div className="detalhe__preco">
              <span className="etiqueta-preco-grande">
                <EtiquetaPreco centavos={a.preco_centavos} />
              </span>
              {a.preco_por_peca && <span className="detalhe__por-peca medida">{formatarReais(a.preco_por_peca.centavos)} {a.preco_por_peca.rotulo}</span>}
            </div>
          </header>
          {!vendida && <Acoes codigo={a.codigo} />}
          <p className="aviso-fixo">
            <Icone nome="info" tamanho={20} />
            <span>O Balcão não recebe pagamento nem garante a negociação.</span>
          </p>
          <Medidas anuncio={a} tipos={tipos.estado.fase === 'ok' ? tipos.estado.dados : null} />
          {a.descricao && (
            <section className="detalhe__secao" aria-labelledby="descricao-titulo">
              <h2 id="descricao-titulo">Descrição</h2>
              <p className="detalhe__descricao">{a.descricao}</p>
            </section>
          )}
          <Vendedor anuncio={a} />
        </div>
      </div>
    </article>
  );
}
