import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import type { DetalheAnuncio } from './dados';

type Foto = DetalheAnuncio['fotos'][number];
/** Indício de variante da IA (Radar de Garimpo) numa das fotos: a caixa [ymin, xmin, ymax, xmax] vai de 0 a 1000. */
export interface IndicioFoto {
  ordem: number;
  texto: string;
  caixa: [number, number, number, number] | null;
}

const ZOOM = 2.5;
const PASSO_TECLA = 0.12;
const ARRASTO_TROCA = 48;

/**
 * Onde fica o centro da caixa no quadro quadrado (a foto aparece inteira, "contain"): em % do quadro.
 * Só depende do tamanho original da foto, então não precisa medir a tela.
 */
export function pontoNoQuadro(largura: number, altura: number, caixa: [number, number, number, number]): { x: number; y: number } {
  const [y0, x0, y1, x1] = caixa;
  const w = largura >= altura ? 100 : (largura / altura) * 100;
  const h = altura >= largura ? 100 : (altura / largura) * 100;
  return { x: (100 - w) / 2 + ((x0 + x1) / 2000) * w, y: (100 - h) / 2 + ((y0 + y1) / 2000) * h };
}

/** Pino dourado do indício: toque mostra o motivo. Posição por variável CSS (a CSP proíbe atributo style). */
function PinoIndicio({ foto, indicio }: { foto: Foto; indicio: IndicioFoto }) {
  const ref = useRef<HTMLDivElement>(null);
  const [aberto, setAberto] = useState(false);
  // O balão fica na largura da foto (não sai pela borda no celular): embaixo, ou em cima se o pino estiver embaixo.
  const acima = indicio.caixa ? pontoNoQuadro(foto.largura, foto.altura, indicio.caixa).y > 55 : false;
  useEffect(() => {
    if (!indicio.caixa || !ref.current) return;
    const p = pontoNoQuadro(foto.largura, foto.altura, indicio.caixa);
    ref.current.style.setProperty('--px', `${p.x}%`);
    ref.current.style.setProperty('--py', `${p.y}%`);
  }, [foto, indicio]);
  return (
    <>
    <div ref={ref} className={`pino-indicio${indicio.caixa ? '' : ' pino-indicio--canto'}`}>
      <button
        type="button"
        className="pino-indicio__botao"
        aria-expanded={aberto}
        aria-label={`Indício da IA nesta foto: ${indicio.texto}`}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={() => setAberto((v) => !v)}
      >
        <span className="pino-indicio__miolo" aria-hidden="true" />
      </button>
    </div>
    {aberto && (
      <p className={`pino-indicio__balao${acima ? ' pino-indicio__balao--acima' : ''}`} role="status">
        <strong>Indício da IA:</strong> {indicio.texto}. Confira com o vendedor: a IA pode errar.
      </p>
    )}
    </>
  );
}

/**
 * A foto grande, com a lupa (A50): toque ou clique amplia no ponto tocado; arrastar move; no teclado,
 * o botão "Ampliar a foto" liga a lupa e as setas movem a imagem; Esc volta ao tamanho normal.
 * Sem a lupa, deslizar o dedo para o lado troca de foto.
 */
function Quadro({ foto, ampliada, aoAlternar, aoPassar, prioridade }: { foto: Foto; ampliada: boolean; aoAlternar: (v: boolean) => void; aoPassar: (d: 1 | -1) => void; prioridade: boolean }) {
  const quadro = useRef<HTMLDivElement>(null);
  const pos = useRef({ x: 0.5, y: 0.5 });
  const arrasto = useRef<{ x: number; y: number; x0: number; y0: number; moveu: boolean } | null>(null);

  function aplicar(x: number, y: number) {
    pos.current = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    quadro.current?.style.setProperty('--ox', `${pos.current.x * 100}%`);
    quadro.current?.style.setProperty('--oy', `${pos.current.y * 100}%`);
  }
  useEffect(() => {
    if (!ampliada) aplicar(0.5, 0.5);
  }, [ampliada]);
  useEffect(() => {
    if (ampliada) quadro.current?.focus({ preventScroll: true });
  }, [ampliada]);

  function aoApertar(e: PointerEvent<HTMLDivElement>) {
    arrasto.current = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, moveu: false };
    if (ampliada) e.currentTarget.setPointerCapture(e.pointerId);
  }
  function aoMover(e: PointerEvent<HTMLDivElement>) {
    const a = arrasto.current;
    if (!a) return;
    const dx = e.clientX - a.x;
    const dy = e.clientY - a.y;
    if (Math.abs(e.clientX - a.x0) + Math.abs(e.clientY - a.y0) > 6) a.moveu = true;
    if (!a.moveu || !ampliada) return;
    const r = e.currentTarget.getBoundingClientRect();
    a.x = e.clientX;
    a.y = e.clientY;
    aplicar(pos.current.x - dx / (r.width * (ZOOM - 1)), pos.current.y - dy / (r.height * (ZOOM - 1)));
  }
  function aoSoltar(e: PointerEvent<HTMLDivElement>) {
    const a = arrasto.current;
    arrasto.current = null;
    if (!a) return;
    if (a.moveu) {
      const dx = e.clientX - a.x0;
      if (!ampliada && Math.abs(dx) >= ARRASTO_TROCA && Math.abs(dx) > Math.abs(e.clientY - a.y0)) aoPassar(dx < 0 ? 1 : -1);
      return;
    }
    // Toque sem arrastar: liga ou desliga a lupa. Ao ligar, o ponto tocado fica no lugar.
    if (!ampliada) {
      const r = e.currentTarget.getBoundingClientRect();
      aplicar((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    }
    aoAlternar(!ampliada);
  }
  function aoTeclar(e: KeyboardEvent<HTMLDivElement>) {
    if (!ampliada) return;
    const { x, y } = pos.current;
    if (e.key === 'Escape') aoAlternar(false);
    else if (e.key === 'ArrowLeft') aplicar(x - PASSO_TECLA, y);
    else if (e.key === 'ArrowRight') aplicar(x + PASSO_TECLA, y);
    else if (e.key === 'ArrowUp') aplicar(x, y - PASSO_TECLA);
    else if (e.key === 'ArrowDown') aplicar(x, y + PASSO_TECLA);
    else return;
    e.preventDefault();
  }

  const aria = ampliada ? { role: 'group', tabIndex: 0, 'aria-label': 'Foto ampliada. As setas movem a imagem. Esc volta ao tamanho normal.' } : {};
  return (
    <div
      ref={quadro}
      className={`quadro${ampliada ? ' quadro--ampliada' : ''}`}
      onPointerDown={aoApertar}
      onPointerMove={aoMover}
      onPointerUp={aoSoltar}
      onPointerCancel={() => (arrasto.current = null)}
      onKeyDown={aoTeclar}
      {...aria}
    >
      <img src={foto.url} alt={foto.alt} width={foto.largura} height={foto.altura} fetchPriority={prioridade ? 'high' : undefined} decoding="async" draggable={false} />
      {!ampliada && (
        <span className="quadro__dica" aria-hidden="true">
          <Icone nome="lupaMais" tamanho={20} />
        </span>
      )}
    </div>
  );
}

export function Galeria({ fotos, codigo, indicio }: { fotos: DetalheAnuncio['fotos']; codigo?: string; indicio?: IndicioFoto | null }) {
  const ordenadas = [...fotos].sort((a, b) => a.ordem - b.ordem);
  const [atual, setAtual] = useState(0);
  const [ampliada, setAmpliada] = useState(false);
  const miniaturas = useRef<(HTMLButtonElement | null)[]>([]);

  if (ordenadas.length === 0) {
    return (
      <div className="galeria">
        <div className="quadro quadro--vazio">
          <Icone nome="semFoto" tamanho={40} />
          <p>Este anúncio não tem foto.</p>
        </div>
      </div>
    );
  }

  const n = ordenadas.length;
  function escolher(i: number, focar = false) {
    const alvo = (i + n) % n;
    setAtual(alvo);
    setAmpliada(false);
    if (focar) miniaturas.current[alvo]?.focus();
  }
  function aoTeclarMiniatura(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const alvo = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (alvo === null) return;
    e.preventDefault();
    escolher(alvo, true);
  }

  const foto = ordenadas[atual]!;
  const indicioAqui = indicio && indicio.ordem === foto.ordem ? indicio : null;
  return (
    <div className="galeria">
      <div className="galeria__moldura" role="tabpanel" id="foto-painel" aria-labelledby={n > 1 ? `foto-miniatura-${atual}` : undefined} aria-label={n > 1 ? undefined : 'Foto da peça'}>
        <Quadro key={foto.id} foto={foto} ampliada={ampliada} aoAlternar={setAmpliada} aoPassar={(d) => escolher(atual + d)} prioridade />
        {indicioAqui && !ampliada && <PinoIndicio foto={foto} indicio={indicioAqui} />}
        {n > 1 && !ampliada && (
          <>
            <button type="button" className="galeria__seta galeria__seta--antes" aria-label={`Foto anterior (${((atual - 1 + n) % n) + 1} de ${n})`} onClick={() => escolher(atual - 1)}>
              <Icone nome="esquerda" tamanho={28} />
            </button>
            <button type="button" className="galeria__seta galeria__seta--depois" aria-label={`Próxima foto (${((atual + 1) % n) + 1} de ${n})`} onClick={() => escolher(atual + 1)}>
              <Icone nome="direita" tamanho={28} />
            </button>
            <span className="galeria__contador" aria-live="polite">
              {atual + 1} de {n}
            </span>
          </>
        )}
      </div>
      {n > 1 && (
        <div className="miniaturas" role="tablist" aria-label="Fotos da peça">
          {ordenadas.map((f, i) => (
            <button
              key={f.id}
              ref={(el) => {
                miniaturas.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`foto-miniatura-${i}`}
              className="miniatura"
              aria-selected={i === atual}
              aria-controls="foto-painel"
              aria-label={`Foto ${i + 1} de ${n}${indicio && indicio.ordem === f.ordem ? ', com indício da IA' : ''}`}
              tabIndex={i === atual ? 0 : -1}
              onClick={() => escolher(i)}
              onKeyDown={(e) => aoTeclarMiniatura(e, i)}
            >
              <img src={f.url} alt="" width={f.largura} height={f.altura} loading="lazy" decoding="async" draggable={false} />
              {indicio && indicio.ordem === f.ordem && <span className="miniatura__indicio" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      <div className="galeria__barra">
        <button type="button" className="botao botao--secundario botao--compacto galeria__lupa" aria-label={ampliada ? 'Reduzir a foto' : 'Ampliar a foto'} aria-pressed={ampliada} onClick={() => setAmpliada((a) => !a)}>
          <Icone nome={ampliada ? 'lupaMenos' : 'lupaMais'} tamanho={20} />
          {ampliada ? 'Reduzir' : 'Ampliar'}
        </button>
        {codigo && (
          <Link href={`/inspecao/${codigo.replace(/^#/, '')}${atual ? `?foto=${atual + 1}` : ''}`} className="botao botao--secundario botao--compacto galeria__mesa">
            <Icone nome="mesa" tamanho={20} />
            Mesa de inspeção
          </Link>
        )}
      </div>
    </div>
  );
}
