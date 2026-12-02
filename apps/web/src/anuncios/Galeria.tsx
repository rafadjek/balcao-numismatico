import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Icone } from '../ui/Icone';
import type { DetalheAnuncio } from './dados';

type Foto = DetalheAnuncio['fotos'][number];

const ZOOM = 2.5;
const PASSO_TECLA = 0.12;
const ROTULO_PAPEL = { anverso: 'Anverso', reverso: 'Reverso', detalhe: 'Detalhe' } as const;

function rotulos(fotos: Foto[]): string[] {
  const total: Record<string, number> = {};
  fotos.forEach((f) => (total[f.papel] = (total[f.papel] ?? 0) + 1));
  const visto: Record<string, number> = {};
  return fotos.map((f) => {
    visto[f.papel] = (visto[f.papel] ?? 0) + 1;
    return total[f.papel]! > 1 ? `${ROTULO_PAPEL[f.papel]} ${visto[f.papel]}` : ROTULO_PAPEL[f.papel];
  });
}

/**
 * A foto grande, com a lupa (A50): toque ou clique amplia no ponto tocado; arrastar move; no teclado,
 * o botão "Ampliar a foto" liga a lupa e as setas movem a imagem; Esc volta ao tamanho normal.
 * A posição vai por variáveis CSS (nunca atributo style no HTML: a CSP do BFF proíbe).
 */
function Quadro({ foto, ampliada, aoAlternar, prioridade }: { foto: Foto; ampliada: boolean; aoAlternar: (v: boolean) => void; prioridade: boolean }) {
  const quadro = useRef<HTMLDivElement>(null);
  const pos = useRef({ x: 0.5, y: 0.5 });
  const arrasto = useRef<{ x: number; y: number; moveu: boolean } | null>(null);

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
    arrasto.current = { x: e.clientX, y: e.clientY, moveu: false };
    if (ampliada) e.currentTarget.setPointerCapture(e.pointerId);
  }
  function aoMover(e: PointerEvent<HTMLDivElement>) {
    const a = arrasto.current;
    if (!a || !ampliada) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - a.x;
    const dy = e.clientY - a.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) a.moveu = true;
    if (!a.moveu) return;
    a.x = e.clientX;
    a.y = e.clientY;
    aplicar(pos.current.x - dx / (r.width * (ZOOM - 1)), pos.current.y - dy / (r.height * (ZOOM - 1)));
  }
  function aoSoltar(e: PointerEvent<HTMLDivElement>) {
    const a = arrasto.current;
    arrasto.current = null;
    if (!a || a.moveu) return;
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

export function Galeria({ fotos }: { fotos: DetalheAnuncio['fotos'] }) {
  const ordenadas = [...fotos].sort((a, b) => a.ordem - b.ordem);
  const nomes = rotulos(ordenadas);
  const [atual, setAtual] = useState(0);
  const [ampliada, setAmpliada] = useState(false);
  const abas = useRef<(HTMLButtonElement | null)[]>([]);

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

  function escolher(i: number, focar = false) {
    setAtual(i);
    setAmpliada(false);
    if (focar) abas.current[i]?.focus();
  }
  function aoTeclarAba(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const n = ordenadas.length;
    const alvo = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (alvo < 0) return;
    e.preventDefault();
    escolher(alvo, true);
  }

  const foto = ordenadas[atual]!;
  return (
    <div className="galeria">
      <div className="galeria__moldura" role="tabpanel" id="foto-painel" aria-labelledby={`foto-aba-${atual}`}>
        <Quadro key={foto.id} foto={foto} ampliada={ampliada} aoAlternar={setAmpliada} prioridade />
      </div>
      <div className="galeria__barra">
        {ordenadas.length > 1 && (
          <div className="abas" role="tablist" aria-label="Fotos da peça">
            {ordenadas.map((f, i) => (
              <button
                key={f.id}
                ref={(el) => {
                  abas.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`foto-aba-${i}`}
                className="aba"
                aria-selected={i === atual}
                aria-controls="foto-painel"
                tabIndex={i === atual ? 0 : -1}
                onClick={() => escolher(i)}
                onKeyDown={(e) => aoTeclarAba(e, i)}
              >
                {nomes[i]}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="botao botao--secundario botao--compacto galeria__lupa" aria-label={ampliada ? 'Reduzir a foto' : 'Ampliar a foto'} aria-pressed={ampliada} onClick={() => setAmpliada((a) => !a)}>
          <Icone nome={ampliada ? 'lupaMenos' : 'lupaMais'} tamanho={20} />
          {ampliada ? 'Reduzir' : 'Ampliar'}
        </button>
      </div>
    </div>
  );
}
