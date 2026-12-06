import { useEffect, useRef, useState, type FormEvent } from 'react';
import { lerReais } from '@balcao/shared/formatos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { Cartela } from '../ui/Cartela';
import { ListaCarregando } from '../ui/Carregando';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { Selecao } from '../ui/Selecao';
import { navegar, useConsulta } from '../roteador';
import { UFS } from '../conta/ufs';
import { AvisoFalha, carregarApi, traduzirErro, type Falha } from '../conta/comum';
import { ROTULO_CONSERVACAO, type CartaoAnuncio } from './dados';
import { BuscaPorFoto } from './BuscaPorFoto';
import { Link } from '../ui/Link';
import { PERIODOS } from '../ui/Casca';

const POR_PAGINA = 12;
const TIPOS = [
  { valor: '', rotulo: 'Tudo' },
  { valor: 'moeda', rotulo: 'Moedas' },
  { valor: 'cedula', rotulo: 'Cédulas' },
  { valor: 'selo', rotulo: 'Selos' },
  { valor: 'medalha', rotulo: 'Medalhas' },
  { valor: 'outro', rotulo: 'Outros' },
] as const;
/** Filtros que moram no painel (o tipo tem os chips; a busca tem a faixa azul). */
const CAMPOS_PAINEL = ['pais', 'periodo', 'material', 'conservacao', 'uf', 'preco_min', 'preco_max', 'ano_min', 'ano_max', 'categoria'] as const;
const MATERIAIS = ['Ouro', 'Prata', 'Bronze', 'Cobre', 'Níquel', 'Cuproníquel', 'Aço', 'Papel'] as const;
const CATEGORIAS = [
  { valor: 'peca_avulsa', rotulo: 'Peça avulsa' },
  { valor: 'lote_colecao', rotulo: 'Lote de coleção' },
  { valor: 'lote', rotulo: 'Lote (preço por peça)' },
] as const;

/** A URL guarda os filtros como a pessoa os vê (preço em reais). A API recebe centavos. */
function paraApi(p: URLSearchParams, cursor?: string): Record<string, unknown> {
  const q: Record<string, unknown> = { limite: POR_PAGINA };
  for (const k of ['q', 'tipo', 'pais', 'periodo', 'material', 'conservacao', 'uf', 'categoria'] as const) {
    const v = p.get(k)?.trim();
    if (v) q[k] = v;
  }
  for (const k of ['preco_min', 'preco_max'] as const) {
    const c = lerReais(p.get(k) ?? '');
    if (c !== null) q[k] = c;
  }
  for (const k of ['ano_min', 'ano_max'] as const) {
    const v = p.get(k)?.trim();
    if (v && /^\d{1,4}$/.test(v)) q[k] = Number(v);
  }
  if (cursor) q.cursor = cursor;
  return q;
}

function contarFiltros(p: URLSearchParams): number {
  const n = CAMPOS_PAINEL.filter((k) => p.get(k)?.trim()).length;
  return p.get('ano_min')?.trim() && p.get('ano_max')?.trim() ? n - 1 : n;
}

function irPara(p: URLSearchParams) {
  p.delete('cursor');
  const s = p.toString();
  navegar(s ? `/?${s}` : '/');
}

/* ------------------------------------------------------------------ Painel */
/** Lista de escolha única com cara de caixinha (como no modelo), mas semântica de rádio: um valor por filtro. */
function Escolhas({
  legenda,
  nome,
  valor,
  opcoes,
  aoEscolher,
}: {
  legenda: string;
  nome: string;
  valor: string;
  opcoes: readonly { valor: string; rotulo: string }[];
  aoEscolher?: (v: string) => void;
}) {
  const [v, setV] = useState(valor);
  return (
    <fieldset className="filtros__grupo">
      <legend>{legenda}</legend>
      {[{ valor: '', rotulo: 'Qualquer' }, ...opcoes].map((o) => (
        <label key={o.valor || 'qualquer'} className="filtros__opcao">
          <input
            type="radio"
            name={nome}
            value={o.valor}
            checked={v.toLowerCase() === o.valor.toLowerCase()}
            onChange={() => {
              setV(o.valor);
              aoEscolher?.(o.valor);
            }}
          />
          <span>{o.rotulo}</span>
        </label>
      ))}
    </fieldset>
  );
}

function PainelFiltros({ params, aoFechar, lateral }: { params: URLSearchParams; aoFechar: () => void; lateral: boolean }) {
  const [erros, setErros] = useState<Record<string, string>>({});
  const ref = useRef<HTMLFormElement>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (n) ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [n]);
  const v = (k: string) => params.get(k) ?? '';
  const [anos, setAnos] = useState({ min: v('ano_min'), max: v('ano_max') });
  const periodoAtual = PERIODOS.find((x) => String(x.ano_min) === anos.min && (x.ano_max ? String(x.ano_max) : '') === anos.max)?.chave ?? (anos.min || anos.max ? 'outro' : '');

  function aplicar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const dados = new FormData(e.currentTarget);
    const lido = (k: string) => String(dados.get(k) ?? '').trim();
    const novo: Record<string, string> = {};
    for (const k of ['pais'] as const) {
      if (lido(k) && lido(k).length < 2) novo[k] = 'Use ao menos 2 letras, ou deixe em branco.';
    }
    for (const k of ['preco_min', 'preco_max'] as const) {
      if (lido(k) && lerReais(lido(k)) === null) novo[k] = 'Digite em reais, como 150 ou 150,50.';
    }
    if (!novo.preco_min && !novo.preco_max && lido('preco_min') && lido('preco_max') && lerReais(lido('preco_min'))! > lerReais(lido('preco_max'))!) {
      novo.preco_min = 'O menor preço passou do maior. Troque os dois valores.';
    }
    for (const k of ['ano_min', 'ano_max'] as const) {
      if (lido(k) && !/^\d{1,4}$/.test(lido(k))) novo[k] = 'Digite o ano com até 4 números, como 1889.';
    }
    if (!novo.ano_min && !novo.ano_max && lido('ano_min') && lido('ano_max') && Number(lido('ano_min')) > Number(lido('ano_max'))) {
      novo.ano_min = 'O ano inicial passou do final. Troque os dois.';
    }
    setErros(novo);
    if (Object.keys(novo).length) return setN((x) => x + 1);
    const p = new URLSearchParams(params);
    for (const k of CAMPOS_PAINEL) {
      if (lido(k)) p.set(k, lido(k));
      else p.delete(k);
    }
    irPara(p);
    aoFechar();
  }

  function limpar() {
    const p = new URLSearchParams(params);
    for (const k of CAMPOS_PAINEL) p.delete(k);
    irPara(p);
    aoFechar();
  }

  return (
    <form id="painel-filtros" ref={ref} className={`filtros${lateral ? ' filtros--lateral' : ''}`} onSubmit={aplicar} noValidate aria-label="Filtros da busca">
      <h2 className="filtros__titulo">
        <Icone nome="filtro" tamanho={22} />
        Filtros avançados
      </h2>
      <fieldset className="filtros__grupo">
        <legend>Período histórico</legend>
        {[{ chave: '', rotulo: 'Qualquer', anos: '' }, ...PERIODOS].map((x) => (
          <label key={x.chave || 'qualquer'} className="filtros__opcao">
            <input
              type="radio"
              name="periodo_atalho"
              checked={periodoAtual === x.chave}
              onChange={() => {
                const per = PERIODOS.find((y) => y.chave === x.chave);
                setAnos(
                  per
                    ? {
                        min: String(per.ano_min),
                        max: per.ano_max ? String(per.ano_max) : '',
                      }
                    : { min: '', max: '' },
                );
              }}
            />
            <span>
              {x.rotulo}
              {x.anos && <span className="filtros__anos"> ({x.anos})</span>}
            </span>
          </label>
        ))}
        <div className="filtros__dupla">
          <Campo
            rotulo="Ano de"
            name="ano_min"
            value={anos.min}
            onChange={(e) => setAnos((a) => ({ ...a, min: e.target.value }))}
            erro={erros.ano_min}
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
          />
          <Campo
            rotulo="até"
            name="ano_max"
            value={anos.max}
            onChange={(e) => setAnos((a) => ({ ...a, max: e.target.value }))}
            erro={erros.ano_max}
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
          />
        </div>
      </fieldset>
      <Escolhas legenda="Tipo de anúncio" nome="categoria" valor={v('categoria')} opcoes={CATEGORIAS} />
      <Escolhas legenda="Material" nome="material" valor={v('material')} opcoes={MATERIAIS.map((m) => ({ valor: m.toLowerCase(), rotulo: m }))} />
      <Escolhas
        legenda="Estado de conservação"
        nome="conservacao"
        valor={v('conservacao')}
        opcoes={Object.entries(ROTULO_CONSERVACAO).map(([k, r]) => ({
          valor: k,
          rotulo: r,
        }))}
      />
      <fieldset className="filtros__grupo">
        <legend>Preço (R$)</legend>
        <div className="filtros__dupla">
          <Campo rotulo="Mínimo" name="preco_min" defaultValue={v('preco_min')} erro={erros.preco_min} inputMode="decimal" autoComplete="off" />
          <Campo rotulo="Máximo" name="preco_max" defaultValue={v('preco_max')} erro={erros.preco_max} inputMode="decimal" autoComplete="off" />
        </div>
      </fieldset>
      <div className="filtros__grupo filtros__grupo--campos">
        <Campo rotulo="País" name="pais" defaultValue={v('pais')} erro={erros.pais} autoComplete="off" maxLength={60} />
        <Selecao rotulo="Estado do vendedor" name="uf" defaultValue={v('uf')}>
          <option value="">Todos</option>
          {UFS.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </Selecao>
      </div>
      {v('periodo') && <input type="hidden" name="periodo" value={v('periodo')} />}
      <div className="filtros__acoes">
        <Botao type="submit" cheio>
          <Icone nome="busca" tamanho={20} />
          Aplicar filtros
        </Botao>
        <Botao variante="secundario" cheio onClick={limpar}>
          Limpar filtros
        </Botao>
      </div>
    </form>
  );
}

/** Faixa de abertura da página inicial: o palácio e as moedas do modelo, com os dois caminhos que o Balcão oferece. */
function Banner() {
  return (
    <section className="banner" aria-labelledby="banner-titulo">
      <img
        className="banner__imagem"
        src="/marca/banner-1200.webp"
        srcSet="/marca/banner-800.webp 800w, /marca/banner-1200.webp 1200w"
        sizes="(min-width: 1100px) 900px, 100vw"
        width={1200}
        height={362}
        alt=""
        fetchPriority="high"
      />
      <div className="banner__texto">
        <h2 id="banner-titulo" className="banner__titulo">
          Balcão Numismático
        </h2>
        <p className="banner__lema">História em suas mãos</p>
        <div className="banner__acoes">
          <Link href="/anunciar" className="botao botao--primario">
            Anunciar grátis
          </Link>
          <Link href="/como-funciona" className="botao botao--claro">
            Como funciona
          </Link>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------- Lista */
interface Estado {
  itens: CartaoAnuncio[];
  cursor: string | null;
  fase: 'carregando' | 'pronta' | 'erro';
  falha: Falha | null;
  /** Erro ao carregar a página seguinte: a lista continua na tela. */
  falhaMais: Falha | null;
  carregandoMais: boolean;
}
const INICIAL: Estado = {
  itens: [],
  cursor: null,
  fase: 'carregando',
  falha: null,
  falhaMais: null,
  carregandoMais: false,
};

function AvisoLista({ falha, aoTentar }: { falha: Falha; aoTentar: () => void }) {
  if (falha.tipo === 'limite') {
    return (
      <AvisoFalha
        falha={falha}
        contagem
        textoLimite="Você fez muitas buscas seguidas. Sua busca continua aqui."
        acoes={
          <button type="button" className="botao botao--secundario botao--compacto" onClick={aoTentar}>
            Tentar de novo
          </button>
        }
      />
    );
  }
  return (
    <Aviso
      tom="erro"
      viva
      acoes={
        <button type="button" className="botao botao--secundario botao--compacto" onClick={aoTentar}>
          Tentar de novo
        </button>
      }
    >
      {falha.tipo === 'indisponivel' ? 'O serviço está fora do ar agora. Sua busca continua aqui.' : 'Não deu para carregar. Sua busca continua aqui.'}
    </Aviso>
  );
}

/** Tela larga (1100 px ou mais): os filtros ficam fixos à esquerda, como no modelo. */
function useTelaLarga(): boolean {
  const consulta = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 1100px)') : null;
  const [larga, setLarga] = useState(() => consulta?.matches ?? false);
  useEffect(() => {
    if (!consulta) return;
    const aoMudar = () => setLarga(consulta.matches);
    consulta.addEventListener('change', aoMudar);
    return () => consulta.removeEventListener('change', aoMudar);
  }, [consulta]);
  return larga;
}

export default function Inicio() {
  const consulta = useConsulta();
  const params = new URLSearchParams(consulta);
  const chave = (() => {
    const p = new URLSearchParams(consulta);
    p.delete('cursor');
    p.delete('por_foto'); // abrir a busca por foto não refaz a busca
    return p.toString();
  })();
  const porFoto = params.get('por_foto') === '1';
  const nFiltros = contarFiltros(params);
  const tipo = params.get('tipo') ?? '';
  const q = params.get('q')?.trim() ?? '';
  const temBusca = Boolean(q || nFiltros || tipo);
  // Radar (M3): a busca atual vira alerta; cursor e o painel da foto não fazem parte dela.
  const hrefAlerta = (() => {
    const p = new URLSearchParams(params);
    p.delete('cursor');
    p.delete('por_foto');
    return `/alertas?${p}`;
  })();

  const [estado, setEstado] = useState<Estado>(INICIAL);
  const [aberto, setAberto] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const botaoFiltros = useRef<HTMLButtonElement>(null);
  const larga = useTelaLarga();

  useEffect(() => {
    const ctl = new AbortController();
    setEstado(INICIAL);
    carregarApi()
      .then((api) => api.chamar<{ itens: CartaoAnuncio[]; proximo_cursor: string | null }>('GET /anuncios', { query: paraApi(new URLSearchParams(chave)), sinal: ctl.signal }))
      .then((r) => {
        if (r.ok)
          return setEstado({
            ...INICIAL,
            fase: 'pronta',
            itens: r.dados.itens,
            cursor: r.dados.proximo_cursor,
          });
        const f = traduzirErro(r.erro);
        if (f) setEstado({ ...INICIAL, fase: 'erro', falha: f });
      })
      .catch(() =>
        setEstado({
          ...INICIAL,
          fase: 'erro',
          falha: { tipo: 'rede', mensagem: '', campos: {} },
        }),
      );
    return () => ctl.abort();
  }, [chave, tentativa]);

  async function carregarMais() {
    if (!estado.cursor || estado.carregandoMais) return;
    const cursor = estado.cursor;
    setEstado((s) => ({ ...s, carregandoMais: true, falhaMais: null }));
    const api = await carregarApi();
    const r = await api.chamar<{
      itens: CartaoAnuncio[];
      proximo_cursor: string | null;
    }>('GET /anuncios', { query: paraApi(new URLSearchParams(chave), cursor) });
    if (r.ok) {
      setEstado((s) => {
        const vistos = new Set(s.itens.map((i) => i.codigo));
        return {
          ...s,
          carregandoMais: false,
          itens: [...s.itens, ...r.dados.itens.filter((i) => !vistos.has(i.codigo))],
          cursor: r.dados.proximo_cursor,
        };
      });
    } else {
      setEstado((s) => ({
        ...s,
        carregandoMais: false,
        falhaMais: traduzirErro(r.erro) ?? {
          tipo: 'rede',
          mensagem: '',
          campos: {},
        },
      }));
    }
  }

  function escolherTipo(valor: string) {
    const p = new URLSearchParams(consulta);
    if (valor) p.set('tipo', valor);
    else p.delete('tipo');
    irPara(p);
  }

  function limparTudo() {
    setAberto(false);
    navegar('/');
  }

  const { itens, fase } = estado;
  const rotuloFiltros = nFiltros ? `Filtros (${nFiltros})` : 'Filtros';

  return (
    <div className="inicio">
      <h1 className="so-leitor">Explorar peças</h1>

      {!temBusca && !porFoto && <Banner />}

      {porFoto && (
        <BuscaPorFoto
          aoFechar={() => {
            const p = new URLSearchParams(consulta);
            p.delete('por_foto');
            irPara(p);
            document.getElementById('busca-foto-abrir')?.focus();
          }}
          aoEscolherTermo={(t) => {
            const p = new URLSearchParams(consulta);
            p.delete('por_foto');
            p.set('q', t);
            irPara(p);
          }}
        />
      )}

      <div className="inicio__layout">
        {larga && (
          <aside className="inicio__lateral" aria-label="Filtros">
            <PainelFiltros key={chave} params={params} lateral aoFechar={() => undefined} />
          </aside>
        )}
        <div className="inicio__principal">
          <div className="inicio__barra">
            <div className="chips" role="group" aria-label="Tipo de peça">
              {TIPOS.map((t) => {
                const ativo = tipo === t.valor;
                return (
                  <button key={t.valor} type="button" className={`chip${t.valor ? ` chip--${t.valor}` : ''}`} aria-pressed={ativo} onClick={() => escolherTipo(t.valor)}>
                    {ativo ? <Icone nome="marcado" tamanho={18} /> : t.valor ? <span className="chip__cor" aria-hidden="true" /> : null}
                    {t.rotulo}
                  </button>
                );
              })}
            </div>
            <div className="inicio__linha">
              {!larga && (
                <button
                  ref={botaoFiltros}
                  type="button"
                  className="botao botao--secundario botao--filtros"
                  aria-expanded={aberto}
                  aria-controls={aberto ? 'painel-filtros' : undefined}
                  onClick={() => setAberto((x) => !x)}
                >
                  <Icone nome="filtro" tamanho={20} />
                  {rotuloFiltros}
                  <span className={`botao__seta${aberto ? ' botao__seta--aberta' : ''}`}>
                    <Icone nome="baixo" tamanho={18} />
                  </span>
                </button>
              )}
              <p className="inicio__resumo" role="status" aria-live="polite">
                {fase === 'pronta' && itens.length > 0 && `${itens.length} ${itens.length === 1 ? 'peça' : 'peças'}${q ? ` para “${q}”` : ''}`}
                {fase === 'pronta' && itens.length === 0 && q && `Nada para “${q}”`}
              </p>
              {temBusca && (
                <Link href={hrefAlerta} className="inicio__avisar">
                  <Icone nome="radar" tamanho={18} />
                  Avisar quando aparecer
                </Link>
              )}
              {temBusca && (
                <button type="button" className="inicio__limpar" onClick={limparTudo}>
                  Limpar busca
                </button>
              )}
            </div>
            {!larga && aberto && (
              <PainelFiltros
                key={chave}
                params={params}
                lateral={false}
                aoFechar={() => {
                  setAberto(false);
                  botaoFiltros.current?.focus();
                }}
              />
            )}
          </div>

          {fase === 'carregando' && <ListaCarregando quantidade={6} />}

          {fase === 'erro' && estado.falha && (
            <div className="inicio__aviso">
              <AvisoLista falha={estado.falha} aoTentar={() => setTentativa((x) => x + 1)} />
            </div>
          )}

          {fase === 'pronta' && itens.length === 0 && (
            <EstadoVazio
              titulo={temBusca ? 'Nenhuma peça com esses filtros.' : 'O Balcão está sendo montado'}
              texto={temBusca ? 'Tire um filtro ou procure por outra palavra.' : 'Quando os primeiros anúncios forem aprovados, eles aparecem aqui.'}
              acoes={
                temBusca ? (
                  <>
                    <Link href={hrefAlerta} className="botao botao--primario">
                      <Icone nome="radar" tamanho={20} />
                      Avisar quando aparecer
                    </Link>
                    <Botao variante="secundario" onClick={limparTudo}>
                      Limpar filtros
                    </Botao>
                  </>
                ) : (
                  <a href="/como-funciona" className="botao botao--secundario">
                    Ver como funciona
                  </a>
                )
              }
            />
          )}

          {fase === 'pronta' && itens.length > 0 && (
            <>
              <ul className={`grade-cartelas${larga ? ' grade-cartelas--com-filtros' : ''}`} aria-label="Anúncios">
                {itens.map((c, i) => (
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
                    vendida={c.estado === 'vendido'}
                    prioridade={i < 2}
                  />
                ))}
              </ul>
              <div className="inicio__mais">
                {estado.falhaMais && <AvisoLista falha={estado.falhaMais} aoTentar={carregarMais} />}
                {estado.cursor ? (
                  <Botao variante="secundario" cheio carregando={estado.carregandoMais} textoCarregando="Buscando mais peças…" onClick={carregarMais}>
                    Carregar mais
                  </Botao>
                ) : (
                  <p className="inicio__fim">Você viu todas as peças desta busca.</p>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
