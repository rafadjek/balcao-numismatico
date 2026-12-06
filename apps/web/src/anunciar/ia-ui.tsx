/** Peças de tela da IA por foto (M2), usadas no Anunciar e na busca: consentimento, espera, "O que a IA não sabe" e pinos de lote. */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { IA_CONSENTIMENTO_VERSAO, IA_MSG_LIMITE, IA_TEXTO_CONSENTIMENTO, type PecaIa } from '@balcao/shared/dominio';
import { Botao } from '../ui/Botao';
import { Aviso } from '../ui/Faixas';
import { Icone } from '../ui/Icone';
import { carregarApi } from '../conta/comum';
import { centroPino, consentimentoIaVigente, falhaIa, moverCaixa, type FalhaIa } from './ia';

type Indisponivel = { disponivel: false; motivo: string };
type Comum = { disponivel: true; rotulo: string; nao_sabe: string[]; usos_restantes: number };

export type EstadoIa<T> =
  | { fase: 'ocioso' }
  | { fase: 'consentir'; fotoId: string; denovo: boolean; enviando: boolean; erro: string | null }
  | { fase: 'esperando'; fotoId: string; lento: boolean }
  | { fase: 'pronto'; fotoId: string; dados: T & Comum }
  | { fase: 'indisponivel'; motivo: string }
  | { fase: 'falha'; falha: FalhaIa; fotoId: string };

/** Ciclo da identificação: confere o consentimento (A52), pede se faltar, chama a IA e permite cancelar. */
export function useIa<T>(rota: 'POST /ia/anuncio' | 'POST /ia/busca') {
  const [estado, setEstado] = useState<EstadoIa<T>>({ fase: 'ocioso' });
  const consentido = useRef<boolean | null>(null);
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => () => ctl.current?.abort(), []);

  async function chamar(fotoId: string) {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setEstado({ fase: 'esperando', fotoId, lento: false });
    const lento = window.setTimeout(() => setEstado((s) => (s.fase === 'esperando' ? { ...s, lento: true } : s)), 6000);
    // O servidor responde em até 10 s; passado bem disso, a tela desiste e segue manual.
    const teto = window.setTimeout(() => c.abort('teto'), 25_000);
    try {
      const api = await carregarApi();
      const r = await api.chamar<Indisponivel | (T & Comum)>(rota, { corpo: { foto_id: fotoId, consentimento_versao: IA_CONSENTIMENTO_VERSAO }, sinal: c.signal });
      if (ctl.current !== c) return;
      if (r.ok) {
        const d = r.dados;
        return setEstado(d.disponivel ? { fase: 'pronto', fotoId, dados: d } : { fase: 'indisponivel', motivo: d.motivo });
      }
      if (r.erro.tipo === 'cancelada') return setEstado(c.signal.reason === 'teto' ? { fase: 'indisponivel', motivo: '' } : { fase: 'ocioso' });
      const f = falhaIa(r.erro, IA_MSG_LIMITE);
      if (f?.tipo === 'consentimento') {
        consentido.current = false;
        return setEstado({ fase: 'consentir', fotoId, denovo: true, enviando: false, erro: null });
      }
      if (f) setEstado({ fase: 'falha', falha: f, fotoId });
    } finally {
      window.clearTimeout(lento);
      window.clearTimeout(teto);
    }
  }

  async function identificar(fotoId: string) {
    if (consentido.current === null) {
      setEstado({ fase: 'esperando', fotoId, lento: false });
      const api = await carregarApi();
      const r = await api.chamar<{ itens: { tipo: string; versao: string; acao: 'aceitou' | 'revogou'; em: string }[] }>('GET /conta/consentimentos');
      // Sem conseguir ler, pergunta: nenhuma foto sai sem o aceite registrado.
      consentido.current = r.ok ? consentimentoIaVigente(r.dados.itens) : false;
    }
    if (!consentido.current) return setEstado({ fase: 'consentir', fotoId, denovo: false, enviando: false, erro: null });
    return chamar(fotoId);
  }

  async function aceitar() {
    if (estado.fase !== 'consentir' || estado.enviando) return;
    const fotoId = estado.fotoId;
    setEstado({ ...estado, enviando: true, erro: null });
    const api = await carregarApi();
    const r = await api.chamar('POST /conta/consentimentos', { corpo: { tipo: 'ia', versao: IA_CONSENTIMENTO_VERSAO, acao: 'aceitou' }, idempotencyKey: crypto.randomUUID() });
    if (!r.ok) {
      return setEstado((s) => (s.fase === 'consentir' ? { ...s, enviando: false, erro: 'Não deu para registrar o aceite agora. Confira a conexão e tente de novo.' } : s));
    }
    consentido.current = true;
    return chamar(fotoId);
  }

  return {
    estado,
    identificar: (fotoId: string) => void identificar(fotoId),
    aceitar: () => void aceitar(),
    recusar: () => setEstado({ fase: 'ocioso' }),
    cancelar: () => {
      ctl.current?.abort();
      ctl.current = null;
      setEstado({ fase: 'ocioso' });
    },
    limpar: () => setEstado({ fase: 'ocioso' }),
  };
}

/** Diálogo do primeiro uso (A52): o texto do consentimento, "Aceitar e identificar" e "Agora não". */
export function ModalConsentimentoIa({ denovo, enviando, erro, aoAceitar, aoRecusar }: { denovo: boolean; enviando: boolean; erro: string | null; aoAceitar: () => void; aoRecusar: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} className="modal modal-ia" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`} onClose={aoRecusar} onCancel={aoRecusar}>
      <h2 id={`${id}-t`}>Identificar pela foto</h2>
      <div id={`${id}-d`} className="modal-ia__texto">
        {denovo && <p className="modal-ia__nota">O seu aceite não está valendo agora. Para continuar, aceite de novo.</p>}
        <ul>
          {IA_TEXTO_CONSENTIMENTO.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
      {erro && (
        <Aviso tom="erro" viva>
          {erro}
        </Aviso>
      )}
      <div className="modal-ia__acoes">
        <Botao carregando={enviando} textoCarregando="Registrando…" onClick={aoAceitar}>
          Aceitar e identificar
        </Botao>
        <Botao variante="secundario" onClick={aoRecusar}>
          Agora não
        </Botao>
      </div>
    </dialog>
  );
}

/** Espera da identificação, com cancelar. Sem círculo girando: a janela da cartela respira. */
export function EsperaIa({ lento, aoCancelar, texto = 'Identificando a peça…' }: { lento: boolean; aoCancelar: () => void; texto?: string }) {
  return (
    <div className="ia-espera">
      <span className="ia-espera__janela" aria-hidden="true" />
      <p role="status" className="ia-espera__texto">
        <strong>{texto}</strong>
        <span>{lento ? 'Está demorando mais que o normal. Você pode esperar ou cancelar e preencher à mão.' : 'Leva até 10 segundos.'}</span>
      </p>
      <button type="button" className="botao-texto" onClick={aoCancelar}>
        Cancelar
      </button>
    </div>
  );
}

/** Rótulo "Estimativa" e a lista "O que a IA não sabe" (A57). */
export function CabecaEstimativa({ rotulo }: { rotulo: string }) {
  return (
    <p className="estimativa__rotulo">
      <Icone nome="info" tamanho={20} />
      <span>{rotulo}</span>
    </p>
  );
}
export function NaoSabeIa({ itens }: { itens: readonly string[] }) {
  const id = useId();
  return (
    <section className="nao-sabe" aria-labelledby={id}>
      <h4 id={id}>O que a IA não sabe</h4>
      <ul>
        {itens.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </section>
  );
}

/** Lê largura e altura reais da foto para os pinos caírem no lugar certo. */
function useDimensoes(src: string | undefined) {
  const [d, setD] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    if (!src) return;
    let vivo = true;
    const img = new Image();
    img.onload = () => vivo && setD({ w: img.naturalWidth || 1000, h: img.naturalHeight || 1000 });
    img.onerror = () => vivo && setD({ w: 1000, h: 1000 });
    img.src = src;
    return () => {
      vivo = false;
    };
  }, [src]);
  return d;
}

/** Lote (A61): foto com pinos numerados e a lista equivalente, acessível. A pessoa ajusta a posição ou remove o que não for peça. */
export function PinosLote({ src, pecas, aoRemover, aoMover, aoUsarLista, usada }: {
  src?: string; pecas: PecaIa[]; aoRemover: (n: number) => void; aoMover: (n: number, caixa: [number, number, number, number]) => void; aoUsarLista: () => void; usada: boolean;
}) {
  const d = useDimensoes(src);
  const id = useId();
  const [movendo, setMovendo] = useState<number | null>(null);
  const quadro = useRef<HTMLDivElement>(null);
  const botoes = useRef(new Map<number, HTMLButtonElement>());
  const semPosicao = pecas.filter((p) => !centroPino(p.caixa)).length;
  const r = d ? Math.max(d.w, d.h) * 0.04 : 0;
  /* Arrastar o número com o dedo ou o mouse (o jeito mais direto); "Ajustar" + setas continua para o teclado. */
  const arrastando = useRef<number | null>(null);
  const arrastou = useRef(false);
  const indice = movendo === null ? -1 : pecas.findIndex((p) => p.n === movendo);
  const alvo = indice >= 0 ? pecas[indice] : undefined;
  useEffect(() => {
    if (movendo !== null) quadro.current?.focus();
  }, [movendo]);
  useEffect(() => {
    if (movendo !== null && !alvo) setMovendo(null);   // a peça em ajuste foi removida
  }, [movendo, alvo]);
  const concluir = () => {
    const n = movendo;
    setMovendo(null);
    if (n !== null) requestAnimationFrame(() => botoes.current.get(n)?.focus());
  };
  const levarPara = (x: number, y: number) => {
    if (alvo) aoMover(alvo.n, moverCaixa(alvo.caixa, x, y));
  };
  const posicao = (clientX: number, clientY: number) => {
    const q = quadro.current?.querySelector('svg')?.getBoundingClientRect();
    if (!q || q.width <= 0 || q.height <= 0) return null;
    return { x: (clientX - q.left) / q.width, y: (clientY - q.top) / q.height };
  };
  const aoClicar = (e: MouseEvent<HTMLDivElement>) => {
    if (arrastou.current) {
      arrastou.current = false;
      return;
    }
    if (!alvo) return;
    const pos = posicao(e.clientX, e.clientY);
    if (pos) levarPara(pos.x, pos.y);
  };
  const aoApertar = (e: PointerEvent<HTMLDivElement>) => {
    const g = (e.target as Element).closest?.('[data-pino]');
    if (!g) return;
    e.preventDefault();
    arrastando.current = Number(g.getAttribute('data-pino'));
    arrastou.current = false;
    quadro.current?.setPointerCapture(e.pointerId);
  };
  const aoArrastar = (e: PointerEvent<HTMLDivElement>) => {
    const n = arrastando.current;
    if (n === null) return;
    const peca = pecas.find((p) => p.n === n);
    const pos = posicao(e.clientX, e.clientY);
    if (!peca || !pos) return;
    arrastou.current = true;
    aoMover(n, moverCaixa(peca.caixa, pos.x, pos.y));
  };
  const aoSoltar = () => {
    arrastando.current = null;
  };
  const aoTecla = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!alvo) return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      concluir();
      return;
    }
    const passo = e.shiftKey ? 0.1 : 0.02;
    const dx = e.key === 'ArrowLeft' ? -passo : e.key === 'ArrowRight' ? passo : 0;
    const dy = e.key === 'ArrowUp' ? -passo : e.key === 'ArrowDown' ? passo : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const c = centroPino(alvo.caixa) ?? { x: 0.5, y: 0.5 };
    levarPara(c.x + dx, c.y + dy);
  };
  return (
    <section className="lote-ia" aria-labelledby={`${id}-t`}>
      <h4 id={`${id}-t`}>Peças encontradas na foto ({pecas.length})</h4>
      <p className="campo__ajuda">Arraste cada número até a peça. Remova o que não for peça.</p>
      {alvo && (
        <p className="lote-ia__dica" id={`${id}-dica`} role="status">
          Peça {indice + 1}: toque na foto onde ela está ou use as setas (com Shift, passo maior). Enter ou “Concluir” termina.
        </p>
      )}
      <p className="so-leitor" aria-live="polite">
        {alvo && centroPino(alvo.caixa)
          ? `Peça ${indice + 1} a ${Math.round((centroPino(alvo.caixa)?.x ?? 0) * 100)}% da esquerda e ${Math.round((centroPino(alvo.caixa)?.y ?? 0) * 100)}% do alto.`
          : ''}
      </p>
      {src && d && (
        <div
          ref={quadro}
          className={`lote-ia__quadro${alvo ? ' lote-ia__quadro--ajuste' : ''}`}
          tabIndex={alvo ? 0 : undefined}
          aria-label={alvo ? `Posição da peça ${indice + 1} na foto` : undefined}
          aria-describedby={alvo ? `${id}-dica` : undefined}
          role={alvo ? 'group' : undefined}
          onClick={aoClicar}
          onKeyDown={aoTecla}
          onPointerDown={aoApertar}
          onPointerMove={aoArrastar}
          onPointerUp={aoSoltar}
          onPointerCancel={aoSoltar}
        >
          <svg className="lote-ia__foto" viewBox={`0 0 ${d.w} ${d.h}`} role="img" aria-label={`Foto do lote com ${pecas.length - semPosicao} pinos numerados. A lista abaixo traz as mesmas peças.`}>
            <image href={src} width={d.w} height={d.h} />
            {pecas.map((p, i) => {
              const c = centroPino(p.caixa);
              if (!c) return null;
              // o disco inteiro fica dentro da foto, mesmo com a peça encostada na borda
              const x = Math.min(d.w - r, Math.max(r, c.x * d.w));
              const y = Math.min(d.h - r, Math.max(r, c.y * d.h));
              return (
                <g key={p.n} data-pino={p.n} className={`pino${p.n === movendo ? ' pino--ativo' : ''}`} transform={`translate(${x} ${y})`}>
                  <circle r={r * 1.8} className="pino__alvo" />
                  <circle r={r} className="pino__disco" strokeWidth={r * 0.18} />
                  <text className="pino__numero" textAnchor="middle" dominantBaseline="central" fontSize={r * 1.05}>
                    {i + 1}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
      {pecas.length === 0 ? (
        <p className="campo__ajuda">Você removeu todas as peças da lista.</p>
      ) : (
        <ol className="lote-ia__lista">
          {pecas.map((p, i) => (
            <li key={p.n}>
              <span className="lote-ia__n" aria-hidden="true">
                {i + 1}
              </span>
              <span className="lote-ia__desc">
                <span className="so-leitor">Peça {i + 1}: </span>
                {p.descricao}
                {!centroPino(p.caixa) && <span className="lote-ia__sem"> Sem posição marcada: vale a foto inteira.</span>}
              </span>
              <span className="lote-ia__botoes">
                {src && d && (
                  <button
                    type="button"
                    className="botao-texto"
                    ref={(b) => {
                      if (b) botoes.current.set(p.n, b);
                      else botoes.current.delete(p.n);
                    }}
                    onClick={() => (p.n === movendo ? concluir() : setMovendo(p.n))}
                  >
                    {p.n === movendo ? 'Concluir' : centroPino(p.caixa) ? 'Ajustar' : 'Marcar na foto'}
                    <span className="so-leitor"> a posição da peça {i + 1}</span>
                  </button>
                )}
                <button type="button" className="botao-texto" onClick={() => aoRemover(p.n)}>
                  Remover<span className="so-leitor"> a peça {i + 1}</span>
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {pecas.length > 0 && (
        <div className="lote-ia__acoes">
          {usada ? (
            <p className="lote-ia__ok" role="status">
              <Icone nome="marcado" tamanho={20} />
              Lista colocada no fim da descrição.
            </p>
          ) : (
            <Botao variante="secundario" onClick={aoUsarLista}>
              Usar lista na descrição
            </Botao>
          )}
        </div>
      )}
    </section>
  );
}
