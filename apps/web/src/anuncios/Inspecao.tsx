import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { Aviso } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { parametros } from '../rotas';
import { useCaminho } from '../roteador';
import { carregarApi } from '../conta/comum';
import { ehNaoEncontrado, useCargaPublica, type CartaoAnuncio, type DetalheAnuncio, type PaginaAnuncios } from './dados';

type Foto = DetalheAnuncio['fotos'][number];
/** Como as duas fotos estão sendo vistas. x e y (0 a 1) são o ponto da foto que fica parado ao ampliar. */
interface Vista {
  zoom: number;
  x: number;
  y: number;
}
/** Lupa redonda: posição relativa (0 a 1) no quadro e se o dedo está em cima (aí a lupa sobe para não ficar escondida). */
interface Lupa {
  x: number;
  y: number;
  toque: boolean;
}

const ZOOM_MAX = 4;
const PASSO = 0.1;
const limitar = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * Um quadro da mesa: a foto com zoom e a lupa redonda de 4x. O que acontece num quadro (zoom, arrasto, lupa) é
 * repassado ao outro quando "Mover juntos" está ligado, porque a comparação é ponto a ponto.
 */
function QuadroMesa({ rotulo, foto, vista, lupa, ferramenta, aoVista, aoLupa }: { rotulo: string; foto: Foto; vista: Vista; lupa: Lupa | null; ferramenta: 'lupa' | 'mover'; aoVista: (v: Vista) => void; aoLupa: (l: Lupa | null) => void }) {
  const quadro = useRef<HTMLDivElement>(null);
  const palco = useRef<HTMLDivElement>(null);
  const caixa = useRef<HTMLDivElement>(null);
  const arrasto = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    quadro.current?.style.setProperty('--z', String(vista.zoom));
    quadro.current?.style.setProperty('--ox', `${vista.x * 100}%`);
    quadro.current?.style.setProperty('--oy', `${vista.y * 100}%`);
  }, [vista]);
  useEffect(() => {
    const el = caixa.current;
    const r = palco.current?.getBoundingClientRect();
    if (!el || !lupa || !r) return;
    const px = lupa.x * r.width;
    const py = lupa.y * r.height;
    el.style.setProperty('--lx', `${px}px`);
    el.style.setProperty('--ly', `${py}px`);
    el.style.setProperty('--lw', `${r.width}px`);
    el.style.setProperty('--lh', `${r.height}px`);
  }, [lupa]);

  function relativo(e: PointerEvent<HTMLDivElement>): { x: number; y: number } {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: limitar((e.clientX - r.left) / r.width, 0, 1), y: limitar((e.clientY - r.top) / r.height, 0, 1) };
  }
  function aoApertar(e: PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    arrasto.current = { x: e.clientX, y: e.clientY };
    if (ferramenta === 'lupa') aoLupa({ ...relativo(e), toque: e.pointerType !== 'mouse' });
  }
  function aoMover(e: PointerEvent<HTMLDivElement>) {
    if (ferramenta === 'lupa') {
      if (e.pointerType === 'mouse' || arrasto.current) aoLupa({ ...relativo(e), toque: e.pointerType !== 'mouse' });
      return;
    }
    const a = arrasto.current;
    if (!a || vista.zoom <= 1) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - a.x) / (r.width * (vista.zoom - 1));
    const dy = (e.clientY - a.y) / (r.height * (vista.zoom - 1));
    arrasto.current = { x: e.clientX, y: e.clientY };
    aoVista({ ...vista, x: limitar(vista.x - dx, 0, 1), y: limitar(vista.y - dy, 0, 1) });
  }
  function aoSoltar(e: PointerEvent<HTMLDivElement>) {
    arrasto.current = null;
    if (ferramenta === 'lupa' && e.pointerType !== 'mouse') aoLupa(null);
  }
  function aoTeclar(e: KeyboardEvent<HTMLDivElement>) {
    const { zoom, x, y } = vista;
    if (e.key === '+' || e.key === '=') aoVista({ ...vista, zoom: limitar(zoom + 0.5, 1, ZOOM_MAX) });
    else if (e.key === '-') aoVista({ ...vista, zoom: limitar(zoom - 0.5, 1, ZOOM_MAX) });
    else if (e.key === 'ArrowLeft') aoVista({ ...vista, x: limitar(x - PASSO, 0, 1) });
    else if (e.key === 'ArrowRight') aoVista({ ...vista, x: limitar(x + PASSO, 0, 1) });
    else if (e.key === 'ArrowUp') aoVista({ ...vista, y: limitar(y - PASSO, 0, 1) });
    else if (e.key === 'ArrowDown') aoVista({ ...vista, y: limitar(y + PASSO, 0, 1) });
    else return;
    e.preventDefault();
  }

  const imagem = <img src={foto.url} alt="" width={foto.largura} height={foto.altura} decoding="async" draggable={false} />;
  return (
    <div ref={quadro} className="mesa__quadro">
      <div
        ref={palco}
        className={`mesa__palco mesa__palco--${ferramenta}`}
        role="img"
        tabIndex={0}
        aria-label={`${rotulo}: ${foto.alt}. Mais e menos ampliam; as setas movem a foto.`}
        onPointerDown={aoApertar}
        onPointerMove={aoMover}
        onPointerUp={aoSoltar}
        onPointerCancel={aoSoltar}
        onPointerLeave={(e) => e.pointerType === 'mouse' && ferramenta === 'lupa' && aoLupa(null)}
        onKeyDown={aoTeclar}
      >
        <div className="mesa__imagem">{imagem}</div>
      </div>
      {lupa && (
        <div ref={caixa} className={`mesa__lupa${lupa.toque ? ' mesa__lupa--toque' : ''}`} aria-hidden="true">
          <div className="mesa__lupa-palco">
            <div className="mesa__imagem">{imagem}</div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Miniaturas para escolher a foto de um lado da mesa. */
function EscolhaFoto({ fotos, atual, rotulo, aoEscolher }: { fotos: Foto[]; atual: number; rotulo: string; aoEscolher: (i: number) => void }) {
  if (fotos.length < 2) return null;
  return (
    <div className="miniaturas miniaturas--mesa" role="group" aria-label={`Fotos de ${rotulo}`}>
      {fotos.map((f, i) => (
        <button key={f.id} type="button" className="miniatura" aria-pressed={i === atual} aria-label={`Foto ${i + 1} de ${fotos.length}`} onClick={() => aoEscolher(i)}>
          <img src={f.url} alt="" width={f.largura} height={f.altura} loading="lazy" decoding="async" draggable={false} />
        </button>
      ))}
    </div>
  );
}

/** Texto inicial da procura de comparação: denominação e ano, quando o anúncio tem; senão o título. */
function procuraInicial(a: DetalheAnuncio): string {
  const c = a.campos_dominio as Record<string, unknown>;
  if (typeof c.denominacao === 'string' && typeof c.ano === 'number') return `${c.denominacao} ${c.ano}`;
  return a.titulo.slice(0, 60);
}

/** Escolhe outro anúncio do Balcão para pôr ao lado. Só anúncios do site: foto de catálogo tem direito autoral. */
function EscolherComparacao({ anuncio, aoEscolher }: { anuncio: DetalheAnuncio; aoEscolher: (codigo: string) => void }) {
  const [texto, setTexto] = useState(() => procuraInicial(anuncio));
  const [achados, setAchados] = useState<CartaoAnuncio[] | null>(null);
  const [falhou, setFalhou] = useState(false);
  const ctl = useRef<AbortController | null>(null);

  async function procurar(q: string) {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setFalhou(false);
    setAchados(null);
    const codigo = /^#?(NUM-\d{4,9})$/i.exec(q.trim());
    if (codigo) return aoEscolher(codigo[1]!.toUpperCase());
    const api = await carregarApi();
    const r = await api.chamar<PaginaAnuncios>('GET /anuncios', { query: { q: q.trim(), limite: 12 }, sinal: c.signal });
    if (c.signal.aborted) return;
    if (r.ok) setAchados(r.dados.itens.filter((i) => i.codigo !== anuncio.codigo));
    else setFalhou(true);
  }
  useEffect(() => {
    void procurar(texto);
    return () => ctl.current?.abort();
    // Só na abertura; depois, a procura é pelo botão.
  }, []);

  function aoEnviar(e: FormEvent) {
    e.preventDefault();
    if (texto.trim().length >= 2) void procurar(texto);
  }
  return (
    <div className="mesa__escolha">
      <form className="mesa__procura" onSubmit={aoEnviar} role="search">
        <label htmlFor="mesa-procura">Comparar com outro anúncio da mesma peça</label>
        <div className="mesa__procura-linha">
          <input id="mesa-procura" className="campo__entrada" type="search" value={texto} maxLength={80} onChange={(e) => setTexto(e.target.value)} autoComplete="off" />
          <button type="submit" className="botao botao--secundario">
            <Icone nome="busca" tamanho={20} />
            Procurar
          </button>
        </div>
      </form>
      {achados === null && !falhou && (
        <p className="detalhe__nota" role="status">
          Procurando…
        </p>
      )}
      {falhou && <p className="detalhe__nota">Não deu para procurar agora. Tente de novo.</p>}
      {achados !== null && achados.length === 0 && <p className="detalhe__nota">Nenhum outro anúncio com esse nome. Tente só a denominação ou o ano.</p>}
      {achados !== null && achados.length > 0 && (
        <ul className="mesa__achados" aria-label="Anúncios para comparar">
          {achados.map((c) => (
            <li key={c.codigo}>
              <button type="button" className="mesa__achado" onClick={() => aoEscolher(c.codigo.slice(1))}>
                {c.foto ? <img src={c.foto.url} alt="" width={c.foto.largura} height={c.foto.altura} loading="lazy" decoding="async" /> : <Icone nome="semFoto" tamanho={24} />}
                <span className="mesa__achado-texto">
                  <span className="mesa__achado-titulo">{c.titulo}</span>
                  <span className="codigo">{c.codigo}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ordenar(a: DetalheAnuncio): Foto[] {
  return [...a.fotos].sort((x, y) => x.ordem - y.ordem);
}

/**
 * Mesa de inspeção (0460): a foto do anúncio grande, com lupa redonda de 4x, zoom até 4x, brilho e contraste, e outro
 * anúncio da mesma peça ao lado com o zoom e a lupa andando juntos. Só fotos do Balcão (sem foto de catálogo).
 */
export default function Inspecao() {
  const caminho = useCaminho();
  const codigo = parametros('/inspecao/:codigo', caminho)?.codigo ?? '';
  const { estado, recarregar } = useCargaPublica(codigo, (api, sinal) => api.chamar<DetalheAnuncio>('GET /anuncios/:codigo', { params: { codigo }, sinal }));
  const [outro, setOutro] = useState<string | null>(null);
  const comparacao = useCargaPublica(outro, (api, sinal) => api.chamar<DetalheAnuncio>('GET /anuncios/:codigo', { params: { codigo: outro ?? '' }, sinal }));
  const [fotoA, setFotoA] = useState(() => {
    const n = Number(new URLSearchParams(window.location.search).get('foto'));
    return Number.isInteger(n) && n >= 1 && n <= 8 ? n - 1 : 0;
  });
  const [fotoB, setFotoB] = useState(0);
  const [vistaA, setVistaA] = useState<Vista>({ zoom: 1, x: 0.5, y: 0.5 });
  const [vistaB, setVistaB] = useState<Vista>({ zoom: 1, x: 0.5, y: 0.5 });
  const [lupaA, setLupaA] = useState<Lupa | null>(null);
  const [lupaB, setLupaB] = useState<Lupa | null>(null);
  const [juntos, setJuntos] = useState(true);
  const [ferramenta, setFerramenta] = useState<'lupa' | 'mover'>('lupa');
  const [brilho, setBrilho] = useState(100);
  const [contraste, setContraste] = useState(100);
  const mesa = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mesa.current?.style.setProperty('--brilho', String(brilho / 100));
    mesa.current?.style.setProperty('--contraste', String(contraste / 100));
  });
  useEffect(() => {
    if (estado.fase === 'ok') document.title = `Mesa de inspeção: ${estado.dados.titulo} · Balcão`;
  }, [estado]);

  const temOutro = outro !== null && comparacao.estado.fase === 'ok';
  function mudarVista(lado: 'a' | 'b', v: Vista) {
    if (lado === 'a' || (juntos && temOutro)) setVistaA(v);
    if (lado === 'b' || (juntos && temOutro)) setVistaB(v);
  }
  function mudarLupa(lado: 'a' | 'b', l: Lupa | null) {
    if (lado === 'a' || (juntos && temOutro)) setLupaA(l);
    if (lado === 'b' || (juntos && temOutro)) setLupaB(l);
  }
  function mudarZoom(z: number) {
    const zoom = limitar(Math.round(z * 2) / 2, 1, ZOOM_MAX);
    setVistaA((v) => ({ ...v, zoom }));
    setVistaB((v) => ({ ...v, zoom }));
  }
  function escolherOutro(c: string) {
    setOutro(c);
    setFotoB(0);
    setVistaB(vistaA);
  }

  if (estado.fase === 'carregando') {
    return (
      <div className="mesa">
        <p className="carregando__texto" role="status">
          Preparando a mesa…
        </p>
      </div>
    );
  }
  if (estado.fase === 'erro') {
    return (
      <div className="mesa">
        <Aviso
          tom="erro"
          viva
          acoes={
            ehNaoEncontrado(estado.erro) ? undefined : (
              <button type="button" className="botao botao--secundario botao--compacto" onClick={recarregar}>
                Tentar de novo
              </button>
            )
          }
        >
          {ehNaoEncontrado(estado.erro) ? 'Este anúncio não está disponível.' : 'Não deu para abrir o anúncio. Confira a conexão e tente de novo.'}
        </Aviso>
        <p className="detalhe__volta">
          <Link href="/">Voltar para as peças</Link>
        </p>
      </div>
    );
  }

  const a = estado.dados;
  const fotos = ordenar(a);
  const b = temOutro && comparacao.estado.fase === 'ok' ? comparacao.estado.dados : null;
  const fotosB = b ? ordenar(b) : [];
  const fA = fotos[Math.min(fotoA, fotos.length - 1)];
  const fB = fotosB[Math.min(fotoB, fotosB.length - 1)];
  const zoom = vistaA.zoom;

  return (
    <article className="mesa" aria-labelledby="mesa-titulo">
      <p className="detalhe__volta">
        <Link href={`/anuncio/${a.codigo.slice(1)}`} className="voltar">
          <Icone nome="voltar" tamanho={20} />
          Voltar ao anúncio
        </Link>
      </p>
      <header className="mesa__cabeca">
        <h1 id="mesa-titulo">
          <Icone nome="mesa" tamanho={28} />
          Mesa de inspeção
        </h1>
        <p className="mesa__sub">
          {a.titulo} <span className="codigo">{a.codigo}</span>
        </p>
      </header>

      <div className="mesa__ferramentas" role="toolbar" aria-label="Ferramentas da mesa">
        <div className="mesa__grupo" role="radiogroup" aria-label="O que o dedo ou o mouse faz na foto">
          <button type="button" role="radio" aria-checked={ferramenta === 'lupa'} className="mesa__modo" onClick={() => setFerramenta('lupa')}>
            <Icone nome="lupaMais" tamanho={20} />
            Lupa 4x
          </button>
          <button type="button" role="radio" aria-checked={ferramenta === 'mover'} className="mesa__modo" onClick={() => setFerramenta('mover')}>
            <Icone nome="mesa" tamanho={20} />
            Arrastar
          </button>
        </div>
        <div className="mesa__zoom">
          <button type="button" className="botao botao--secundario botao--compacto mesa__zoom-botao" aria-label="Diminuir o zoom" disabled={zoom <= 1} onClick={() => mudarZoom(zoom - 0.5)}>
            <Icone nome="lupaMenos" tamanho={20} />
          </button>
          <span className="mesa__zoom-valor medida" aria-live="polite">
            Zoom {zoom.toLocaleString('pt-BR')}x
          </span>
          <button type="button" className="botao botao--secundario botao--compacto mesa__zoom-botao" aria-label="Aumentar o zoom" disabled={zoom >= ZOOM_MAX} onClick={() => mudarZoom(zoom + 0.5)}>
            <Icone nome="lupaMais" tamanho={20} />
          </button>
        </div>
        <label className="mesa__ajuste">
          <span>
            <Icone nome="sol" tamanho={20} />
            Brilho <span className="medida">{brilho}%</span>
          </span>
          <input type="range" min={50} max={200} step={5} value={brilho} onChange={(e) => setBrilho(Number(e.target.value))} />
        </label>
        <label className="mesa__ajuste">
          <span>
            <Icone nome="contraste" tamanho={20} />
            Contraste <span className="medida">{contraste}%</span>
          </span>
          <input type="range" min={50} max={250} step={5} value={contraste} onChange={(e) => setContraste(Number(e.target.value))} />
        </label>
        {(brilho !== 100 || contraste !== 100 || zoom !== 1) && (
          <button
            type="button"
            className="botao botao--secundario botao--compacto"
            onClick={() => {
              setBrilho(100);
              setContraste(100);
              setVistaA({ zoom: 1, x: 0.5, y: 0.5 });
              setVistaB({ zoom: 1, x: 0.5, y: 0.5 });
            }}
          >
            Voltar ao normal
          </button>
        )}
      </div>

      <div ref={mesa} className={`mesa__lados${b ? ' mesa__lados--dois' : ''}`}>
        <section className="mesa__lado" aria-label="Este anúncio">
          <h2 className="mesa__rotulo">Este anúncio</h2>
          {fA ? (
            <>
              <QuadroMesa key={fA.id} rotulo="Este anúncio" foto={fA} vista={vistaA} lupa={lupaA} ferramenta={ferramenta} aoVista={(v) => mudarVista('a', v)} aoLupa={(l) => mudarLupa('a', l)} />
              <EscolhaFoto fotos={fotos} atual={fotoA} rotulo="este anúncio" aoEscolher={setFotoA} />
            </>
          ) : (
            <p className="detalhe__nota">Este anúncio não tem foto.</p>
          )}
        </section>
        <section className="mesa__lado mesa__lado--outro" aria-label="Comparação">
          {b && fB ? (
            <>
              <div className="mesa__rotulo-linha">
                <h2 className="mesa__rotulo">
                  <Link href={`/anuncio/${b.codigo.slice(1)}`}>{b.titulo}</Link> <span className="codigo">{b.codigo}</span>
                </h2>
                <button type="button" className="botao botao--secundario botao--compacto" onClick={() => setOutro(null)}>
                  Trocar
                </button>
              </div>
              <QuadroMesa key={fB.id} rotulo={b.titulo} foto={fB} vista={vistaB} lupa={lupaB} ferramenta={ferramenta} aoVista={(v) => mudarVista('b', v)} aoLupa={(l) => mudarLupa('b', l)} />
              <EscolhaFoto fotos={fotosB} atual={fotoB} rotulo={b.titulo} aoEscolher={setFotoB} />
            </>
          ) : (
            <>
              {outro !== null && comparacao.estado.fase === 'carregando' && (
                <p className="detalhe__nota" role="status">
                  Abrindo o outro anúncio…
                </p>
              )}
              {outro !== null && comparacao.estado.fase === 'erro' && <Aviso tom="erro">Não deu para abrir esse anúncio. Escolha outro.</Aviso>}
              <EscolherComparacao anuncio={a} aoEscolher={escolherOutro} />
            </>
          )}
        </section>
      </div>

      {b && (
        <label className="mesa__juntos">
          <input type="checkbox" checked={juntos} onChange={(e) => setJuntos(e.target.checked)} />
          Mover as duas fotos juntas (zoom, arrasto e lupa)
        </label>
      )}
      <p className="aviso-fixo">
        <Icone nome="info" tamanho={20} />
        <span>Compare só com fotos de anúncios do Balcão. Brilho e contraste mudam só a sua tela, não a foto do vendedor.</span>
      </p>
    </article>
  );
}
