import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { GarimpoAnuncio, IndicioDono as IndicioDonoS, TiposPeca } from '@balcao/shared/contratos';
import { carregarApi } from '../conta/comum';
import { formatarFaixa, formatarReais } from '@balcao/shared/formatos';
import { Aviso, FaixaEstado } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { EtiquetaPreco, EtiquetaReplica, EtiquetaTipo } from '../ui/Etiqueta';
import { parametros } from '../rotas';
import { useCaminho } from '../roteador';
import { Denunciar } from '../usuario/Denunciar';
import { RemoverModeracao } from '../moderacao/Remover';
import { Galeria } from './Galeria';
import { Contato } from '../negocio/Contato';
import { Favoritar } from '../negocio/Favoritar';
import { Interesse } from '../negocio/Interesse';
import { Reputacao } from '../negocio/Reputacao';
import { useVisao, type Visao } from '../negocio/util';
import { pecaDoTitulo } from './peca';
import { ehNaoEncontrado, ROTULO_CAMPO, ROTULO_CONSERVACAO, useCargaPublica, type DetalheAnuncio, type Perfil } from './dados';

type Tipos = z.infer<typeof TiposPeca>;

const UNIDADE_CAMPO: Record<string, string> = { peso: 'g', diametro: 'mm', espessura: 'mm', largura: 'mm', altura: 'mm', peso_g: 'g', diametro_mm: 'mm', espessura_mm: 'mm' };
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
  // 0480: o que o vendedor deixou em branco e veio do catálogo Numista (sem link, pedido do Rafael).
  const daNumista = new Set<string>(anuncio.ficha_numista ?? []);
  const linhas = Object.entries(anuncio.campos_dominio).map(([chave, valor]) => {
    const c = catalogo.get(chave);
    const { texto, medida } = formatarValor(chave, valor);
    const unidade = c?.unidade ?? UNIDADE_CAMPO[chave];
    return { chave, rotulo: c?.rotulo ?? ROTULO_CAMPO[chave] ?? humanizar(chave), texto: medida && unidade ? `${texto} ${unidade}` : texto, medida, numista: daNumista.has(chave) };
  });
  const extras: { rotulo: string; texto: string; medida: boolean; numista?: boolean }[] = [];
  if (anuncio.quantidade > 1) extras.push({ rotulo: 'Quantidade', texto: `${anuncio.quantidade} peças`, medida: true });
  if (linhas.length === 0 && extras.length === 0) return null;
  return (
    <section className="detalhe__secao" aria-labelledby="medidas-titulo">
      <h2 id="medidas-titulo">Dados da peça</h2>
      <p className="detalhe__nota">
        {daNumista.size > 0 ? 'Informado pelo vendedor; os dados marcados com "Numista" vêm do catálogo Numista para esta moeda.' : 'Informado pelo vendedor.'}{' '}
        O Balcão não confere nem atesta estes dados.
      </p>
      <table className="medidas">
        <caption className="so-leitor">{daNumista.size > 0 ? 'Dados da peça, informados pelo vendedor e completados pelo catálogo Numista' : 'Dados da peça, informados pelo vendedor'}</caption>
        <tbody>
          {[...linhas, ...extras].map((l) => (
            <tr key={l.rotulo}>
              <th scope="row">{l.rotulo}</th>
              <td className={l.medida ? 'medida' : undefined}>
                {l.texto}
                {l.numista && <span className="medidas__fonte">Numista</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

interface Referencia {
  suficiente: boolean;
  estimativa: Mercado | null;
  n: number;
  minimo: number;
  menor_centavos?: number;
  maior_centavos?: number;
  medio_centavos?: number;
  de?: string;
  ate?: string;
}
type Garimpo = z.infer<typeof GarimpoAnuncio>;
type Mercado = NonNullable<Garimpo['mercado']>;
type IndicioDono = z.infer<typeof IndicioDonoS>;
const CONSERVACOES = new Set(['FDC', 'SOB', 'MBC', 'BC', 'R']);
const mesAno = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric', timeZone: 'America/Sao_Paulo' });

/** Ponto do preço na régua do termômetro, de 0 a 100. Fora da faixa fica encostado na ponta (com folga para o rótulo). */
export function posicaoNaFaixa(valor: number, menor: number, maior: number): number {
  if (maior <= menor) return 50;
  return Math.min(100, Math.max(0, ((valor - menor) / (maior - menor)) * 100));
}

/** A régua do termômetro: faixa das vendas, a média e onde está o preço deste anúncio. Posições por variável CSS (CSP). */
function Regua({ menor, medio, maior, preco }: { menor: number; medio: number | null; maior: number; preco: number | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (medio !== null) el.style.setProperty('--medio', `${posicaoNaFaixa(medio, menor, maior)}%`);
    if (preco !== null) el.style.setProperty('--preco', `${posicaoNaFaixa(preco, menor, maior)}%`);
  }, [menor, medio, maior, preco]);
  const lado = preco === null ? '' : preco < menor ? ' termometro__preco--abaixo' : preco > maior ? ' termometro__preco--acima' : '';
  return (
    <div ref={ref} className="termometro__regua" aria-hidden="true">
      <span className="termometro__faixa" />
      {medio !== null && <span className="termometro__medio" />}
      {preco !== null && <span className={`termometro__preco${lado}`} />}
    </div>
  );
}

/**
 * Termômetro de preços (M4, A94; 0460): mínimo, médio e máximo das vendas confirmadas pelas duas partes. Só peça avulsa, não
 * réplica, com denominação, ano e conservação. Abaixo de 5 vendas mostra só a contagem. Nunca "preço justo" nem avaliação.
 */
/** Sem 5 vendas aqui: a faixa estimada do mercado (0510) e, em prata ou ouro, quanto vale o metal. */
function FaixaMercado({ m, preco, peca }: { m: Mercado; preco: number | null; peca: string }) {
  const alto = m.alto_centavos;
  return (
    <>
      <dl className="termometro__valores termometro__valores--faixa">
        {alto !== null && (
          <div>
            <dt>Mercado</dt>
            <dd className="medida">{formatarFaixa(m.baixo_centavos, alto)}</dd>
          </div>
        )}
        {m.metal && m.metal_centavos !== null && (
          <div>
            <dt>{m.metal === 'prata' ? 'Só a prata' : 'Só o ouro'}</dt>
            <dd className="medida">{formatarFaixa(m.metal_centavos, m.metal_centavos).split(' a ')[0]}</dd>
          </div>
        )}
      </dl>
      {alto !== null && <Regua menor={m.baixo_centavos} medio={null} maior={alto} preco={preco} />}
      {alto !== null && preco !== null && (
        <p className="termometro__este">
          <span className="termometro__marca" aria-hidden="true" />
          <span>
            Este anúncio: <strong className="medida">{formatarReais(preco)}</strong>
            {preco < m.baixo_centavos ? ', abaixo da faixa' : preco > alto ? ', acima da faixa' : ', dentro da faixa'}
          </span>
        </p>
      )}
      <p className="detalhe__nota">Estimativa para {peca}. Não é avaliação.</p>
    </>
  );
}

/** Sem os dados da peça preenchidos, lê denominação, ano e conservação do título. */
function doTitulo(a: DetalheAnuncio, c: Record<string, unknown>) {
  const p = a.quantidade === 1 && !c.denominacao && !c.ano && !c.certificadora && (a.tipo === 'moeda' || a.tipo === 'cedula') ? pecaDoTitulo(a.titulo) : null;
  return p && { tipo: a.tipo, titulo: a.titulo, ...p };
}

export function ReferenciaPreco({ anuncio }: { anuncio: DetalheAnuncio }) {
  const c = anuncio.campos_dominio as Record<string, unknown>;
  const avulsa = anuncio.categoria === 'peca_avulsa' && !anuncio.replica;
  const ok = avulsa && typeof c.denominacao === 'string' && typeof c.ano === 'number' && typeof c.conservacao === 'string' && CONSERVACOES.has(c.conservacao);
  const query = ok ? { tipo: anuncio.tipo, denominacao: c.denominacao as string, ano: c.ano as number, conservacao: c.conservacao as string, titulo: anuncio.titulo, ...(typeof c.pais === 'string' ? { pais: c.pais } : {}) } : avulsa ? doTitulo(anuncio, c) : null;
  const { estado } = useCargaPublica<Referencia>(query ? JSON.stringify(query) : null, (api, sinal) => api.chamar<Referencia>('GET /referencias-preco', { query: query ?? {}, sinal }));
  if (!query || estado.fase !== 'ok') return null;
  const r = estado.dados;
  const peca = `${query.denominacao} ${query.ano}, ${ROTULO_CONSERVACAO[query.conservacao] ?? query.conservacao}`;
  const completo = r.suficiente && r.menor_centavos !== undefined && r.maior_centavos !== undefined;
  const medio = r.medio_centavos ?? (completo ? Math.round((r.menor_centavos! + r.maior_centavos!) / 2) : 0);
  const preco = anuncio.preco_centavos ?? null;
  return (
    <section className="detalhe__secao referencia termometro" aria-labelledby="referencia-titulo">
      <h2 id="referencia-titulo">
        <Icone nome="termometro" tamanho={20} />
        Termômetro de preços
      </h2>
      {completo ? (
        <>
          <dl className="termometro__valores">
            <div>
              <dt>Mínimo</dt>
              <dd className="medida">{formatarReais(r.menor_centavos!)}</dd>
            </div>
            <div className="termometro__valor-medio">
              <dt>Médio</dt>
              <dd className="medida">{formatarReais(medio)}</dd>
            </div>
            <div>
              <dt>Máximo</dt>
              <dd className="medida">{formatarReais(r.maior_centavos!)}</dd>
            </div>
          </dl>
          <Regua menor={r.menor_centavos!} medio={medio} maior={r.maior_centavos!} preco={preco} />
          {preco !== null && (
            <p className="termometro__este">
              <span className="termometro__marca" aria-hidden="true" />
              <span>
                Este anúncio: <strong className="medida">{formatarReais(preco)}</strong>
                {preco < r.menor_centavos! ? ', abaixo de todas as vendas' : preco > r.maior_centavos! ? ', acima de todas as vendas' : ''}
              </span>
            </p>
          )}
          <p className="detalhe__nota">
            {r.n} vendas confirmadas de {peca}
            {r.de && r.ate ? `, de ${mesAno(r.de)} a ${mesAno(r.ate)}` : ''}. Referência desta plataforma, não é avaliação.
          </p>
        </>
      ) : r.estimativa ? (
        <FaixaMercado m={r.estimativa} preco={preco} peca={peca} />
      ) : (
        <p className="detalhe__nota">
          Sem amostras suficientes ({r.n} de {r.minimo}) de {peca}. O termômetro aparece quando houver {r.minimo} vendas confirmadas pelas duas partes.
        </p>
      )}
    </section>
  );
}

/**
 * Só o vendedor vê: o indício que a IA apontou nas fotos dele. Ele confere e decide se mostra aos compradores (F7: a IA só
 * sugere ao vendedor). Sem a escolha dele, o indício não aparece para ninguém.
 */
function IndicioDoVendedor({ anuncioId, aoMudar }: { anuncioId: string; aoMudar: () => void }) {
  const [dados, setDados] = useState<IndicioDono | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [falhou, setFalhou] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    void carregarApi().then(async (api) => {
      const r = await api.chamar<IndicioDono>('GET /meus-anuncios/:id/indicio', { params: { id: anuncioId }, sinal: ctl.signal });
      if (r.ok) setDados(r.dados);
    });
    return () => ctl.abort();
  }, [anuncioId]);
  if (!dados?.indicio) return null;
  async function decidir(mostrar: boolean) {
    setEnviando(true);
    setFalhou(false);
    const api = await carregarApi();
    const r = await api.chamar<IndicioDono>('PUT /meus-anuncios/:id/indicio', { params: { id: anuncioId }, corpo: { mostrar } });
    setEnviando(false);
    if (!r.ok) return setFalhou(true);
    setDados(r.dados);
    aoMudar();
  }
  return (
    <section className="detalhe__secao garimpo-detalhe garimpo-dono" aria-labelledby="indicio-dono-titulo">
      <h2 id="indicio-dono-titulo">
        <Icone nome="garimpo" tamanho={20} />
        Indício da IA nas suas fotos
      </h2>
      <p>
        A IA viu um possível indício na foto {dados.indicio.ordem + 1}: <strong>{dados.indicio.texto}</strong>.
      </p>
      <p className="detalhe__nota">
        {dados.mostrar
          ? 'Os compradores veem este indício (ponto dourado na foto e no Garimpo), sempre como “indício, confira”.'
          : 'Só você vê. Confira na peça: se fizer sentido, mostre aos compradores com um ponto dourado na foto e no Garimpo.'}
      </p>
      {falhou && <Aviso tom="erro">Não deu para salvar. Tente de novo.</Aviso>}
      <div className="acoes-linha">
        <button type="button" className={`botao ${dados.mostrar ? 'botao--secundario' : 'botao--primario'}`} disabled={enviando} onClick={() => void decidir(!dados.mostrar)}>
          {dados.mostrar ? 'Não mostrar mais' : 'Mostrar no anúncio'}
        </button>
      </div>
    </section>
  );
}

/** Radar de garimpo no anúncio: indício da IA e preço abaixo da média. Sempre "indício, confira". */
function SinaisGarimpo({ g }: { g: Garimpo }) {
  if (!g.indicio && !g.abaixo) return null;
  return (
    <section className="detalhe__secao garimpo-detalhe" aria-labelledby="garimpo-titulo">
      <h2 id="garimpo-titulo">
        <Icone nome="garimpo" tamanho={20} />
        Radar de garimpo
      </h2>
      <ul className="garimpo-detalhe__lista">
        {g.indicio && (
          <li>
            <strong>Indício da IA:</strong> {g.indicio.texto}
            {g.indicio.caixa ? '. O ponto dourado na foto mostra onde.' : '.'}
          </li>
        )}
        {g.abaixo && (
          <li>
            <strong>{g.abaixo.percentual}% abaixo</strong>{' '}
            {g.abaixo.base === 'vendas' ? 'da média de ' : g.abaixo.base === 'metal' ? 'do valor do metal, ' : 'da faixa de mercado, que começa em '}
            <span className="medida">{formatarReais(g.abaixo.medio_centavos)}</span>
            {g.abaixo.base === 'vendas' ? ` em ${g.abaixo.n} vendas confirmadas aqui.` : '.'}
          </li>
        )}
      </ul>
      <p className="detalhe__nota">É um indício, confira. Peça fotos de perto e o peso ao vendedor antes de negociar.</p>
    </section>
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
      {perfil.fase === 'ok' && <Reputacao perfil={perfil.dados} compacto />}
      {perfil.fase === 'carregando' && <p className="detalhe__nota">Carregando os dados do vendedor…</p>}
      {perfil.fase === 'erro' && <p className="detalhe__nota">Não deu para carregar os dados do vendedor agora.</p>}
    </section>
  );
}

function Acoes({ a, visao }: { a: DetalheAnuncio; visao: Visao }) {
  if (visao.fase === 'conta' && visao.id === a.vendedor.id) {
    return (
      <div className="acoes">
        <p className="acoes__ajuda">Este anúncio é seu.</p>
        <Link href="/meus-anuncios" className="botao botao--secundario botao--cheio">
          Ver interessados em Meus anúncios
        </Link>
      </div>
    );
  }
  return (
    <div className="acoes" id="contato" tabIndex={-1}>
      <Contato visao={visao} anuncioId={a.id} codigo={a.codigo} vendedor={a.vendedor.nome} />
      <Interesse visao={visao} anuncioId={a.id} codigo={a.codigo} />
      <Denunciar alvoTipo="anuncio" alvoId={a.id} rotulo="Denunciar este anúncio" voltar={`/anuncio/${a.codigo.slice(1)}`} className="botao--cheio acoes__denunciar" />
    </div>
  );
}

function NaoDisponivel() {
  return (
    <div className="simples">
      <h1>Este anúncio não está disponível</h1>
      <p>Esta página não existe ou não está disponível. O anúncio pode ter sido removido ou pausado.</p>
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
  const visao = useVisao();
  const tipos = useCargaPublica('tipos', (api, sinal) => api.chamar<Tipos>('GET /tipos-peca', { sinal }));
  const [removido, setRemovido] = useState(false);
  const garimpo = useCargaPublica<Garimpo>(`garimpo:${codigo}`, (api, sinal) => api.chamar<Garimpo>('GET /anuncios/:codigo/garimpo', { params: { codigo }, sinal }));

  useEffect(() => {
    if (estado.fase !== 'ok') return;
    document.title = `${estado.dados.titulo} · Balcão`;
    // Vindo do "Falar com o vendedor" da lista: leva direto ao bloco do contato.
    if (window.location.hash === '#contato') {
      const alvo = document.getElementById('contato');
      alvo?.scrollIntoView({ block: 'center' });
      alvo?.focus({ preventScroll: true });
    }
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
        <Galeria fotos={a.fotos} codigo={a.codigo} indicio={garimpo.estado.fase === 'ok' ? garimpo.estado.dados.indicio : null} />
        <div className="detalhe__info">
          <header className="detalhe__cabeca">
            <div className="detalhe__etiquetas">
              <EtiquetaTipo tipo={a.tipo} />
              {a.replica && <EtiquetaReplica />}
              <span className="codigo detalhe__codigo">{a.codigo}</span>
            </div>
            <div className="detalhe__titulo-linha">
              <h1 id="anuncio-titulo">{a.titulo}</h1>
              {!(visao.fase === 'conta' && visao.id === a.vendedor.id) && !vendida && <Favoritar visao={visao} anuncioId={a.id} codigo={a.codigo} titulo={a.titulo} />}
            </div>
            <div className="detalhe__preco">
              <span className="etiqueta-preco-grande">
                <EtiquetaPreco centavos={a.preco_centavos} />
              </span>
              {a.preco_por_peca && <span className="detalhe__por-peca medida">{formatarReais(a.preco_por_peca.centavos)} {a.preco_por_peca.rotulo}</span>}
            </div>
          </header>
          {!vendida && !removido && <Acoes a={a} visao={visao} />}
          <RemoverModeracao anuncioId={a.id} donoId={a.vendedor.id} onRemovido={() => setRemovido(true)} />
          <p className="aviso-fixo">
            <Icone nome="info" tamanho={20} />
            <span>O Balcão não recebe pagamento nem garante a negociação.</span>
          </p>
          <Medidas anuncio={a} tipos={tipos.estado.fase === 'ok' ? tipos.estado.dados : null} />
          {visao.fase === 'conta' && visao.id === a.vendedor.id && <IndicioDoVendedor anuncioId={a.id} aoMudar={garimpo.recarregar} />}
          {garimpo.estado.fase === 'ok' && <SinaisGarimpo g={garimpo.estado.dados} />}
          <ReferenciaPreco anuncio={a} />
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
