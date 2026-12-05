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
  const [s, setS] = useState<{ sessao: SessaoCasca; ia: boolean }>({ sessao: null, ia: false });
  useEffect(() => {
    let vivo = true;
    let sair = () => {};
    const aplicar = (d: DadosSessao | null) => vivo && setS({ sessao: d && !d.visitante ? d : null, ia: d?.ia_disponivel === true });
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

/** Marca tipográfica: "balcão" minúsculo, com a janela redonda da cartela no lugar do miolo do último "o". */
export function Marca() {
  return (
    <Link href="/" className="marca" aria-label="Balcão, página inicial">
      <span className="marca__texto" aria-hidden="true">
        balcã<span className="marca__janela" />
      </span>
    </Link>
  );
}

interface ItemNav {
  href: string;
  rotulo: string;
  icone: NomeIcone;
}

/** Antes do M3 o terceiro item é Favoritos; "Alertas" entra com o M3. */
const ITENS: ItemNav[] = [
  { href: '/', rotulo: 'Explorar', icone: 'bussola' },
  { href: '/anunciar', rotulo: 'Anunciar', icone: 'mais' },
  { href: '/favoritos', rotulo: 'Favoritos', icone: 'coracao' },
  { href: '/entrar', rotulo: 'Conta', icone: 'usuario' },
];

function atual(href: string, caminho: string): 'page' | undefined {
  return (href === '/' ? caminho === '/' : caminho === href || caminho.startsWith(`${href}/`)) ? 'page' : undefined;
}

/** Campo de busca da faixa azul. Na página inicial a busca troca só a URL (sem recarregar) e mantém os filtros; fora dela é um GET comum. */
function FormBusca({ interceptar, ia }: { interceptar: boolean; ia: boolean }) {
  const consulta = useConsulta();
  const atual = new URLSearchParams(consulta).get('q') ?? '';
  const [texto, setTexto] = useState(atual);
  useEffect(() => setTexto(atual), [atual]);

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
      <input
        id="busca-principal"
        className="busca__campo"
        type="search"
        name="q"
        autoComplete="off"
        enterKeyHint="search"
        maxLength={100}
        placeholder="País, valor, ano ou código…"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      {ia && (
        <Link id="busca-foto-abrir" href={linkFoto} className="busca__foto" aria-label="Buscar por foto" title="Buscar por foto">
          <Icone nome="camera" />
        </Link>
      )}
      <button type="submit" className="busca__botao" aria-label="Buscar">
        <Icone nome="busca" />
      </button>
    </form>
  );
}

export function Cabecalho({ caminho, faixaBusca = false, sessao = null, ia = false }: { caminho: string; faixaBusca?: boolean; sessao?: SessaoCasca; ia?: boolean }) {
  return (
    <header>
      <div className="cabecalho">
        <div className="pagina cabecalho__linha">
          <Marca />
          <nav className="cabecalho__nav" aria-label="Principal">
            {ITENS.slice(0, 3).map((i) => (
              <Link key={i.href} href={i.href} className="nav-link" aria-current={atual(i.href, caminho)}>
                {i.rotulo}
              </Link>
            ))}
            {sessao && (
              <Link href="/avisos" className="nav-link" aria-current={atual('/avisos', caminho)}>
                Avisos
              </Link>
            )}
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
          {sessao ? (
            <Link href="/conta" className="botao botao--secundario botao--compacto">
              Minha conta
            </Link>
          ) : (
            <Link href="/entrar" className="botao botao--secundario botao--compacto">
              Entrar
            </Link>
          )}
        </div>
      </div>
      {faixaBusca && (
        <div className="faixa-busca">
          <div className="pagina">
            <FormBusca interceptar={caminho === '/'} ia={ia} />
            <p className="faixa-busca__apoio">Compre e venda entre colecionadores. A negociação é direta.</p>
          </div>
        </div>
      )}
    </header>
  );
}

export function BarraInferior({ caminho, sessao = null }: { caminho: string; sessao?: SessaoCasca }) {
  return (
    <nav className="barra-inferior" aria-label="Principal no celular">
      <ul>
        {ITENS.map((i) => (i.href === '/entrar' && sessao ? { ...i, href: '/conta' } : i)).concat(ehAdmin(sessao) ? [{ href: '/admin', rotulo: 'Admin', icone: 'chave' as NomeIcone }] : ehModerador(sessao) ? [{ href: '/moderacao', rotulo: 'Moderação', icone: 'escudo' as NomeIcone }] : []).map((i) => (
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

export function Rodape() {
  return (
    <footer className="rodape">
      <div className="pagina">
        <ul className="rodape__links">
          <li><Link href="/termos">Termos</Link></li>
          <li><Link href="/politica-de-privacidade">Privacidade</Link></li>
          <li><Link href="/regras">Regras de anúncio</Link></li>
          <li><Link href="/como-funciona">Como funciona</Link></li>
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

export function Casca({ caminho, faixaBusca, children }: PropsCasca) {
  const { sessao, ia } = useSessaoCasca();
  return (
    <div className="app">
      <a className="pular" href="#conteudo">
        Pular para o conteúdo
      </a>
      <Cabecalho caminho={caminho} faixaBusca={faixaBusca} sessao={sessao} ia={ia} />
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
