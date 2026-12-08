import type { ReactNode } from 'react';
import { Icone, type NomeIcone } from './Icone';
import { Link } from './Link';
import { navegar, useConsulta } from '../roteador';
import { useEffect, useState, type FormEvent } from 'react';
import type { DadosSessao } from '../api/cliente';
import { FaixaSuspensa } from '../conta/comum';

/** Sessão para a casca: carrega o cliente da API depois da primeira tela e acompanha entradas e saídas. Sem resposta, vale como visitante. */
type SessaoCasca = Extract<DadosSessao, { visitante: false }> | null;
/** `ia`: a busca por foto só aparece quando o servidor diz que a IA está disponível (M2). */
function useSessaoCasca(): { sessao: SessaoCasca; ia: boolean } {
  const [s, setS] = useState<{ sessao: SessaoCasca; ia: boolean }>({
    sessao: null,
    ia: false,
  });
  useEffect(() => {
    let vivo = true;
    let sair = () => {};
    const aplicar = (d: DadosSessao | null) =>
      vivo &&
      setS({
        sessao: d && !d.visitante ? d : null,
        ia: d?.ia_disponivel === true,
      });
    import('../api/cliente')
      .then(async (api) => {
        if (!vivo) return;
        sair = api.aoMudarSessao(aplicar);
        const atual = api.sessaoEmMemoria();
        if (atual) return aplicar(atual);
        await api.sessao();
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
      sair();
    };
  }, []);
  return s;
}
const ehAdmin = (s: SessaoCasca) => Boolean(s && s.papeis.includes('admin'));
const ehModerador = (s: SessaoCasca) => Boolean(s && (s.papeis.includes('moderador') || s.papeis.includes('admin')));

/** Marca: o emblema em círculo (aperto de mãos sobre a moeda) e o nome em capitulares. */
export function Marca() {
  return (
    <Link href="/" className="marca" title="Página inicial">
      <img
        className="marca__emblema"
        src="/marca/emblema-96.webp"
        srcSet="/marca/emblema-96.webp 96w, /marca/emblema-256.webp 256w"
        sizes="(min-width: 768px) 72px, 44px"
        width={72}
        height={72}
        alt=""
      />
      <span className="marca__texto">
        <span className="marca__nome">Balcão</span> <span className="marca__sobrenome">Numismático</span> <span className="marca__lema">Colecione · Negocie · Preserve</span>
      </span>
    </Link>
  );
}

interface ItemNav {
  href: string;
  rotulo: string;
  icone: NomeIcone;
}

/** Barra inferior no celular: Explorar, Anunciar, Alertas (Radar, M3) e Conta. */
const ITENS: ItemNav[] = [
  { href: '/', rotulo: 'Explorar', icone: 'bussola' },
  { href: '/anunciar', rotulo: 'Anunciar', icone: 'mais' },
  { href: '/alertas', rotulo: 'Alertas', icone: 'radar' },
  { href: '/entrar', rotulo: 'Conta', icone: 'usuario' },
];

/** Períodos da barra (filtro por ano das peças) e os dois atalhos: Radar (alertas do usuário) e Lotes (preço por peça). */
export const PERIODOS = [
  {
    chave: 'imperio',
    rotulo: 'Império',
    anos: '1822–1889',
    ano_min: 1822,
    ano_max: 1889,
    icone: 'coroa',
  },
  {
    chave: 'republica',
    rotulo: 'República',
    anos: '1889–1942',
    ano_min: 1889,
    ano_max: 1942,
    icone: 'colunas',
  },
  {
    chave: 'cruzeiro',
    rotulo: 'Cruzeiro',
    anos: '1942–1967',
    ano_min: 1942,
    ano_max: 1967,
    icone: 'moedas',
  },
  {
    chave: 'real',
    rotulo: 'Plano Real',
    anos: '1994–hoje',
    ano_min: 1994,
    ano_max: null,
    icone: 'estrela',
  },
] as const satisfies readonly {
  chave: string;
  rotulo: string;
  anos: string;
  ano_min: number;
  ano_max: number | null;
  icone: NomeIcone;
}[];

export function hrefPeriodo(p: (typeof PERIODOS)[number]): string {
  const q = new URLSearchParams({ ano_min: String(p.ano_min) });
  if (p.ano_max) q.set('ano_max', String(p.ano_max));
  return `/?${q}`;
}

function atual(href: string, caminho: string): 'page' | undefined {
  return (href === '/' ? caminho === '/' : caminho === href || caminho.startsWith(`${href}/`)) ? 'page' : undefined;
}

/** Campo de busca do cabeçalho. Na página inicial a busca troca só a URL (sem recarregar) e mantém os filtros; fora dela é um GET comum. */
function FormBusca({ interceptar, ia }: { interceptar: boolean; ia: boolean }) {
  const consulta = useConsulta();
  const atualQ = new URLSearchParams(consulta).get('q') ?? '';
  const [texto, setTexto] = useState(atualQ);
  useEffect(() => setTexto(atualQ), [atualQ]);

  // Busca por foto (M2): abre o painel na página inicial, mantendo a busca atual.
  const linkFoto = (() => {
    const p = interceptar ? new URLSearchParams(consulta) : new URLSearchParams();
    p.delete('cursor');
    p.set('por_foto', '1');
    return `/?${p}`;
  })();

  function enviar(e: FormEvent) {
    if (!interceptar) return;
    e.preventDefault();
    const p = new URLSearchParams(consulta);
    p.delete('cursor');
    if (texto.trim()) p.set('q', texto.trim());
    else p.delete('q');
    const q = p.toString();
    navegar(q ? `/?${q}` : '/');
  }

  return (
    <form className="busca" role="search" action="/" method="get" onSubmit={enviar}>
      <label className="so-leitor" htmlFor="busca-principal">
        Buscar peças
      </label>
      <span className="busca__caixa">
        <input
          id="busca-principal"
          className="busca__campo"
          type="search"
          name="q"
          autoComplete="off"
          enterKeyHint="search"
          maxLength={100}
          placeholder="Buscar por país, valor ou ano…"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <button type="submit" className="busca__botao" aria-label="Buscar">
          <Icone nome="busca" tamanho={22} />
        </button>
      </span>
      {ia && (
        <Link id="busca-foto-abrir" href={linkFoto} className="busca__foto" aria-label="Buscar por foto" title="Buscar por foto">
          <Icone nome="camera" />
        </Link>
      )}
    </form>
  );
}

function AcaoTopo({ href, rotulo, icone, caminho, classe = '' }: { href: string; rotulo: string; icone: NomeIcone; caminho: string; classe?: string }) {
  return (
    <Link href={href} className={`acao-topo ${classe}`} aria-current={atual(href, caminho)}>
      <Icone nome={icone} tamanho={26} />
      <span className="acao-topo__rotulo">{rotulo}</span>
    </Link>
  );
}

/** Faixa dos períodos: Império, República, Cruzeiro, Plano Real, Radar, Lotes, Garimpo e Meu álbum. Marca o item ativo pela URL. */
function BarraPeriodos({ caminho }: { caminho: string }) {
  const p = new URLSearchParams(useConsulta());
  const emInicio = caminho === '/';
  const ativoPeriodo = (x: (typeof PERIODOS)[number]) => emInicio && p.get('ano_min') === String(x.ano_min) && (p.get('ano_max') ?? '') === (x.ano_max ? String(x.ano_max) : '');
  const lotes = emInicio && p.get('categoria') === 'lote';
  return (
    <nav className="periodos" aria-label="Períodos e atalhos">
      <ul className="pagina periodos__lista">
        {PERIODOS.map((x) => (
          <li key={x.chave}>
            <Link href={hrefPeriodo(x)} className="periodo" aria-current={ativoPeriodo(x) ? 'page' : undefined}>
              <Icone nome={x.icone} tamanho={30} />
              <span className="periodo__texto">
                <span className="periodo__nome">{x.rotulo}</span>
                <span className="periodo__anos">{x.anos}</span>
              </span>
            </Link>
          </li>
        ))}
        <li>
          <Link href="/alertas" className="periodo" aria-current={atual('/alertas', caminho)}>
            <Icone nome="radar" tamanho={30} />
            <span className="periodo__texto">
              <span className="periodo__nome">Radar</span>
              <span className="periodo__anos">Seus alertas</span>
            </span>
          </Link>
        </li>
        <li>
          <Link href="/?categoria=lote" className="periodo" aria-current={lotes ? 'page' : undefined}>
            <Icone nome="maos" tamanho={30} />
            <span className="periodo__texto">
              <span className="periodo__nome">Lotes</span>
              <span className="periodo__anos">Preço por peça</span>
            </span>
          </Link>
        </li>
        <li>
          <Link href="/garimpo" className="periodo" aria-current={atual('/garimpo', caminho)}>
            <Icone nome="garimpo" tamanho={30} />
            <span className="periodo__texto">
              <span className="periodo__nome">Garimpo</span>
              <span className="periodo__anos">Indícios</span>
            </span>
          </Link>
        </li>
        <li>
          <Link href="/album" className="periodo" aria-current={atual('/album', caminho)}>
            <Icone nome="album" tamanho={30} />
            <span className="periodo__texto">
              <span className="periodo__nome">Meu álbum</span>
              <span className="periodo__anos">O que falta</span>
            </span>
          </Link>
        </li>
      </ul>
    </nav>
  );
}

export function Cabecalho({ caminho, sessao = null, ia = false }: { caminho: string; faixaBusca?: boolean; sessao?: SessaoCasca; ia?: boolean }) {
  return (
    <header className="topo">
      <div className="cabecalho">
        <div className="pagina cabecalho__linha">
          <Marca />
          <div className="cabecalho__busca">
            <FormBusca interceptar={caminho === '/'} ia={ia} />
          </div>
          <nav className="cabecalho__acoes" aria-label="Sua conta">
            <Link href="/anunciar" className="botao botao--primario botao--compacto cabecalho__anunciar">
              <Icone nome="mais" tamanho={20} />
              Anunciar
            </Link>
            <AcaoTopo href="/avisos" rotulo="Avisos" icone="sino" caminho={caminho} />
            <AcaoTopo href="/favoritos" rotulo="Favoritos" icone="coracao" caminho={caminho} classe="acao-topo--largo" />
            {sessao ? <AcaoTopo href="/conta" rotulo="Minha conta" icone="usuario" caminho={caminho} /> : <AcaoTopo href="/entrar" rotulo="Entrar" icone="usuario" caminho={caminho} />}
          </nav>
        </div>
        {(ehModerador(sessao) || ehAdmin(sessao)) && (
          <nav className="pagina cabecalho__equipe" aria-label="Principal">
            {ehModerador(sessao) && (
              <Link href="/moderacao" className="nav-link" aria-current={atual('/moderacao', caminho)}>
                Moderação
              </Link>
            )}
            {ehAdmin(sessao) && (
              <Link href="/admin" className="nav-link" aria-current={atual('/admin', caminho)}>
                Administração
              </Link>
            )}
          </nav>
        )}
      </div>
      <BarraPeriodos caminho={caminho} />
    </header>
  );
}

export function BarraInferior({ caminho, sessao = null }: { caminho: string; sessao?: SessaoCasca }) {
  return (
    <nav className="barra-inferior" aria-label="Principal no celular">
      <ul>
        {ITENS.map((i) => (i.href === '/entrar' && sessao ? { ...i, href: '/conta' } : i))
          .concat(
            ehAdmin(sessao)
              ? [
                  {
                    href: '/admin',
                    rotulo: 'Admin',
                    icone: 'chave' as NomeIcone,
                  },
                ]
              : ehModerador(sessao)
                ? [
                    {
                      href: '/moderacao',
                      rotulo: 'Moderação',
                      icone: 'escudo' as NomeIcone,
                    },
                  ]
                : [],
          )
          .map((i) => (
            <li key={i.href}>
              <Link href={i.href} aria-current={atual(i.href, caminho)}>
                <Icone nome={i.icone} />
                {i.rotulo}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}

const GARANTIAS: { icone: NomeIcone; titulo: string; texto: string }[] = [
  {
    icone: 'escudoCerto',
    titulo: 'Publicação na hora',
    texto: 'Seu anúncio entra no ar assim que você publica',
  },
  {
    icone: 'maos',
    titulo: 'Negociação direta',
    texto: 'Você combina tudo com o vendedor',
  },
  {
    icone: 'bandeira',
    titulo: 'Denúncia e bloqueio',
    texto: 'Viu algo errado? Avise a moderação',
  },
  {
    icone: 'sino',
    titulo: 'Alertas no WhatsApp',
    texto: 'Receba aviso quando a peça aparecer',
  },
];

export function Rodape() {
  return (
    <footer className="rodape">
      <div className="garantias">
        <ul className="pagina garantias__lista">
          {GARANTIAS.map((g) => (
            <li key={g.titulo} className="garantia">
              <Icone nome={g.icone} tamanho={34} />
              <span>
                <strong>{g.titulo}</strong>
                <span>{g.texto}</span>
              </span>
            </li>
          ))}
          <li className="garantias__lema" aria-hidden="true">
            Mais que moedas, uma história para colecionar.
          </li>
        </ul>
      </div>
      <div className="pagina rodape__base">
        <ul className="rodape__links">
          <li>
            <Link href="/catalogo">Catálogo do dia</Link>
          </li>
          <li>
            <Link href="/termos">Termos</Link>
          </li>
          <li>
            <Link href="/politica-de-privacidade">Privacidade</Link>
          </li>
          <li>
            <Link href="/regras">Regras de anúncio</Link>
          </li>
          <li>
            <Link href="/como-funciona">Como funciona</Link>
          </li>
          <li>
            <Link href="/planos">Planos</Link>
          </li>
        </ul>
        <p>O Balcão não recebe pagamento nem garante a negociação.</p>
      </div>
    </footer>
  );
}

interface PropsCasca {
  caminho: string;
  faixaBusca?: boolean;
  children: ReactNode;
}

export function Casca({ caminho, children }: PropsCasca) {
  const { sessao, ia } = useSessaoCasca();
  return (
    <div className="app">
      <a className="pular" href="#conteudo">
        Pular para o conteúdo
      </a>
      <Cabecalho caminho={caminho} sessao={sessao} ia={ia} />
      <main id="conteudo" className="app__conteudo" tabIndex={-1}>
        <div className="pagina">
          {sessao?.suspensao && !['/anunciar', '/conta'].includes(caminho) && (
            <div className="faixa-suspensa">
              <FaixaSuspensa motivo={sessao.suspensao.motivo} fim={sessao.suspensao.fim} />
            </div>
          )}
          {children}
        </div>
      </main>
      <Rodape />
      <BarraInferior caminho={caminho} sessao={sessao} />
    </div>
  );
}
