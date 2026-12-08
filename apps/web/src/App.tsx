import { Suspense, lazy, useEffect, useRef } from 'react';
import { Casca } from './ui/Casca';
import { Link } from './ui/Link';
import { acharTela, parametros } from './rotas';
import { useCaminho } from './roteador';

// A vitrine só existe no desenvolvimento e na compilação de teste (`--mode vitrine`).
// No pacote de produção esta linha some, junto com a página e as imagens de demonstração.
const TELAS_CONTA = {
  '/entrar': lazy(() => import('./conta/Entrar')),
  '/cadastro': lazy(() => import('./conta/Cadastrar')),
  '/confirmar': lazy(() => import('./conta/Confirmar')),
  '/concluir': lazy(() => import('./conta/Concluir')),
  '/recuperar': lazy(() => import('./conta/Recuperar')),
  '/nova-senha': lazy(() => import('./conta/NovaSenha')),
  '/reautenticar': lazy(() => import('./conta/Reautenticar')),
  '/conta': lazy(() => import('./conta/Conta')),
  '/privacidade': lazy(() => import('./conta/Privacidade')),
  '/conta/seguranca': lazy(() => import('./conta/Seguranca')),
  '/admin': lazy(() => import('./admin/Admin')),
  '/admin/pessoas': lazy(() => import('./admin/Pessoas')),
} as const;
type CaminhoConta = keyof typeof TELAS_CONTA;
const ehConta = (c: string): c is CaminhoConta => Object.prototype.hasOwnProperty.call(TELAS_CONTA, c);

const Inicio = lazy(() => import('./anuncios/Inicio'));
const Detalhe = lazy(() => import('./anuncios/Detalhe'));
const Perfil = lazy(() => import('./anuncios/Perfil'));
const Anunciar = lazy(() => import('./anunciar/Anunciar'));
const MeusAnuncios = lazy(() => import('./anuncios/MeusAnuncios'));
const Avisos = lazy(() => import('./usuario/Avisos'));
const Alertas = lazy(() => import('./usuario/Alertas'));
const Catalogo = lazy(() => import('./anuncios/Catalogo'));
const Garimpo = lazy(() => import('./anuncios/Garimpo'));
const Inspecao = lazy(() => import('./anuncios/Inspecao'));
const Album = lazy(() => import('./negocio/Album'));
const Decisoes = lazy(() => import('./usuario/Decisoes'));
const Favoritos = lazy(() => import('./negocio/Favoritos'));
const Negociacoes = lazy(() => import('./negocio/Negociacoes'));
const Moderacao = lazy(() => import('./moderacao/Moderacao'));
const Termos = lazy(() => import('./paginas/TextoLegal').then((m) => ({ default: m.Termos })));
const PoliticaPrivacidade = lazy(() => import('./paginas/TextoLegal').then((m) => ({ default: m.PoliticaPrivacidade })));
const Regras = lazy(() => import('./paginas/Informativas').then((m) => ({ default: m.Regras })));
const Planos = lazy(() => import('./paginas/Planos'));
const ComoFunciona = lazy(() => import('./paginas/Informativas').then((m) => ({ default: m.ComoFunciona })));
const LEITURAS: Record<string, typeof Termos> = { '/termos': Termos, '/politica-de-privacidade': PoliticaPrivacidade, '/regras': Regras, '/como-funciona': ComoFunciona };

const Vitrine = __VITRINE__ ? lazy(() => import('./vitrine/Vitrine')) : null;

function Pendente({ titulo }: { titulo: string }) {
  return (
    <div className="simples">
      <h1>{titulo}</h1>
      <p>Esta tela ainda não está pronta. Volte em alguns dias.</p>
      <Link href="/" className="botao botao--secundario">
        Ir para o início
      </Link>
    </div>
  );
}

function NaoEncontrada() {
  return (
    <div className="simples">
      <h1>Página não encontrada</h1>
      <p>Esta página não existe ou não está disponível.</p>
      <Link href="/" className="botao botao--primario">
        Voltar para o início
      </Link>
    </div>
  );
}

function Manutencao() {
  return (
    <div className="simples">
      <h1>Manutenção</h1>
      <p>Estamos em manutenção rápida. Voltamos já.</p>
    </div>
  );
}

export function App() {
  const caminho = useCaminho();
  const primeira = useRef(true);
  const tela = acharTela(caminho);
  const ehVitrine = Vitrine !== null && caminho === '/vitrine';

  const titulo = ehVitrine ? 'Vitrine de componentes' : caminho === '/' ? 'Balcão' : tela ? tela.titulo : 'Página não encontrada';

  useEffect(() => {
    document.title = caminho === '/' && !ehVitrine ? 'Balcão Numismático: compre e venda entre colecionadores' : `${titulo} · Balcão`;
    // Em troca de tela, o foco vai para o conteúdo (o leitor de tela anuncia a nova página).
    if (primeira.current) {
      primeira.current = false;
      return;
    }
    document.getElementById('conteudo')?.focus({ preventScroll: true });
  }, [caminho, titulo, ehVitrine]);

  let corpo;
  if (ehVitrine && Vitrine) {
    corpo = (
      <Suspense fallback={<p>Carregando a vitrine…</p>}>
        <Vitrine />
      </Suspense>
    );
  } else if (caminho === '/') {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Inicio />
      </Suspense>
    );
  } else if (parametros('/anuncio/:codigo', caminho)) {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Detalhe />
      </Suspense>
    );
  } else if (parametros('/perfil/:id', caminho)) {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Perfil />
      </Suspense>
    );
  }
  else if (caminho === '/anunciar' || parametros('/anunciar/:id', caminho)) {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Anunciar />
      </Suspense>
    );
  } else if (caminho === '/meus-anuncios') {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <MeusAnuncios />
      </Suspense>
    );
  }
  else if (caminho === '/catalogo' || caminho === '/garimpo' || caminho === '/album' || parametros('/inspecao/:codigo', caminho)) {
    const Tela = caminho === '/catalogo' ? Catalogo : caminho === '/garimpo' ? Garimpo : caminho === '/album' ? Album : Inspecao;
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Tela />
      </Suspense>
    );
  }
  else if (caminho === '/avisos' || caminho === '/contestacoes' || caminho === '/alertas') {
    const Tela = caminho === '/avisos' ? Avisos : caminho === '/alertas' ? Alertas : Decisoes;
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Tela />
      </Suspense>
    );
  }
  else if (caminho === '/favoritos' || caminho === '/negociacoes') {
    const Tela = caminho === '/favoritos' ? Favoritos : Negociacoes;
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Tela />
      </Suspense>
    );
  }
  else if (caminho === '/planos') {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Planos />
      </Suspense>
    );
  }
  else if (caminho === '/moderacao') {
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Moderacao />
      </Suspense>
    );
  }
  else if (Object.prototype.hasOwnProperty.call(LEITURAS, caminho)) {
    const Pagina = LEITURAS[caminho] as typeof Termos;
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Pagina />
      </Suspense>
    );
  }
  else if (caminho === '/manutencao') corpo = <Manutencao />;
  else if (ehConta(caminho)) {
    const Conta = TELAS_CONTA[caminho];
    corpo = (
      <Suspense fallback={<p className="carregando__texto" role="status">Carregando…</p>}>
        <Conta />
      </Suspense>
    );
  }
  else if (tela) corpo = <Pendente titulo={tela.titulo} />;
  else corpo = <NaoEncontrada />;

  return (
    <Casca caminho={caminho} faixaBusca={ehVitrine || caminho === '/'}>
      {corpo}
    </Casca>
  );
}
