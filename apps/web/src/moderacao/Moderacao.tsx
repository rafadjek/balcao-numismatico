import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Aviso } from '../ui/Faixas';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { Link } from '../ui/Link';
import { navegar, useConsulta } from '../roteador';
import { ErroCarga, PedeEntrar, carregarApi, traduzirErro, useSessao, type Falha } from '../conta/comum';
import { curto, useReservaBarraDecisao, type Detalhe, type Sessao } from './base';
import { CasoAnuncio } from './Anuncio';
import { CasoContestacao, CasoDenuncia } from './Casos';
import { AbaSancoes } from './Sancoes';
import { LIMITE_PRIORIDADE, TEXTO_PAUSA, idadeDe, ordenarDenuncias } from './regras';

type Aba = 'anuncios' | 'denuncias' | 'contestacoes' | 'sancoes';
type AbaFila = Exclude<Aba, 'sancoes'>;
const ABAS: { id: Aba; rotulo: string }[] = [
  { id: 'anuncios', rotulo: 'Anúncios' },
  { id: 'denuncias', rotulo: 'Denúncias' },
  { id: 'contestacoes', rotulo: 'Contestações' },
  { id: 'sancoes', rotulo: 'Sanções' },
];
const ABA_OK = (v: string | null): v is Aba => v === 'anuncios' || v === 'denuncias' || v === 'contestacoes' || v === 'sancoes';

interface ItemFila {
  id: string;
  /** Desde quando espera. */
  desde: string;
  titulo: string;
  meta: string;
  pausas: string[];
  grave: boolean;
  alvoId?: string;
}

type Fila = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; itens: ItemFila[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

/* eslint-disable @typescript-eslint/no-explicit-any */
function paraItens(aba: AbaFila, brutos: any[]): ItemFila[] {
  if (aba === 'anuncios') {
    return brutos.map((i) => ({ id: i.id, desde: i.enviado_em, titulo: i.titulo || 'Sem título', meta: i.codigo ?? 'Sem código', pausas: i.pausas_abertas, grave: false }));
  }
  if (aba === 'denuncias') {
    return ordenarDenuncias(brutos).map((i) => ({
      id: i.id,
      desde: i.criada_em,
      titulo: i.motivo,
      meta: `${i.alvo_tipo === 'anuncio' ? 'Anúncio' : i.alvo_tipo === 'conta' ? 'Conta' : 'Avaliação'} ${curto(i.alvo_id)}`,
      pausas: [],
      grave: i.denuncias_no_alvo >= LIMITE_PRIORIDADE,
      alvoId: i.alvo_id,
    }));
  }
  return brutos.map((i) => ({ id: i.id, desde: i.criada_em, titulo: 'Contestação de decisão', meta: `Caso ${curto(i.id)}`, pausas: [], grave: false }));
}

function useFila(aba: AbaFila, ativo: boolean) {
  const [fila, setFila] = useState<Fila>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!ativo) return;
    const ctl = new AbortController();
    setFila({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: any[]; proximo_cursor: string | null }>(`GET /moderacao/${aba}`, { query: { limite: 50 }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setFila({ fase: 'ok', itens: paraItens(aba, r.dados.itens), cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        const f = traduzirErro(r.erro);
        if (f) setFila({ fase: 'erro', falha: f });
      })
      .catch(() => setFila({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [aba, ativo, n]);

  async function mais() {
    if (fila.fase !== 'ok' || !fila.cursor || fila.carregandoMais) return;
    setFila({ ...fila, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: any[]; proximo_cursor: string | null }>(`GET /moderacao/${aba}`, { query: { limite: 50, cursor: fila.cursor } });
    setFila((s) => {
      if (s.fase !== 'ok') return s;
      if (r.ok) return { ...s, itens: [...s.itens, ...paraItens(aba, r.dados.itens)], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...s, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }
  const tirar = useCallback((id: string) => setFila((s) => (s.fase === 'ok' ? { ...s, itens: s.itens.filter((i) => i.id !== id) } : s)), []);
  return { fila, recarregar: () => setN((x) => x + 1), mais, tirar };
}

function useAgora() {
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setAgora(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return agora;
}

function ItemDaFila({ item, selecionado, agora, aoEscolher }: { item: ItemFila; selecionado: boolean; agora: number; aoEscolher: () => void }) {
  const idade = idadeDe(item.desde, agora);
  return (
    <li>
      <button type="button" className="mod-item" aria-current={selecionado ? 'true' : undefined} data-atrasado={idade.atrasado || undefined} onClick={aoEscolher}>
        <span className="mod-item__idade">
          <Icone nome="relogio" tamanho={16} />
          <span aria-hidden="true">{idade.texto}</span>
          <span className="so-leitor">{idade.extenso}. </span>
        </span>
        <span className="mod-item__corpo">
          <span className="mod-item__titulo">{item.titulo}</span>
          <span className="mod-item__meta">
            {item.meta}
            {item.grave && <span className="mod-chip mod-chip--grave">3 denúncias ou mais</span>}
            {item.pausas.map((p) => (
              <span key={p} className="mod-chip">
                {TEXTO_PAUSA[p] ?? p}
              </span>
            ))}
          </span>
        </span>
      </button>
    </li>
  );
}

function setaNaLista(e: KeyboardEvent<HTMLUListElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const botoes = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button.mod-item'));
  const i = botoes.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0) return;
  e.preventDefault();
  botoes[Math.min(botoes.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
}

const VAZIOS: Record<AbaFila, [string, string]> = {
  anuncios: ['Nenhum anúncio esperando', 'A fila está em dia. Os anúncios novos aparecem aqui, do mais antigo para o mais novo.'],
  denuncias: ['Nenhuma denúncia aberta', 'Quando alguém denunciar um anúncio ou uma conta, o caso entra aqui.'],
  contestacoes: ['Nenhuma contestação aberta', 'Quando um vendedor contestar uma recusa ou remoção, o caso entra aqui.'],
};

function Painel({ sessao }: { sessao: Sessao }) {
  const consulta = useConsulta();
  const params = new URLSearchParams(consulta);
  const abaQ = params.get('aba');
  const aba: Aba = ABA_OK(abaQ) ? abaQ : 'anuncios';
  const caso = params.get('caso') ?? '';
  const agora = useAgora();
  const f = { anuncios: useFila('anuncios', true), denuncias: useFila('denuncias', true), contestacoes: useFila('contestacoes', true) };
  const abaFila: AbaFila = aba === 'sancoes' ? 'anuncios' : aba;
  const atual = f[abaFila];
  const [aviso, setAviso] = useState('');
  const [conflito, setConflito] = useState(false);
  const [releitura, setReleitura] = useState('');
  const titulo = useRef<HTMLHeadingElement>(null);
  const focarDetalhe = useRef(false);
  // a seção do caso some na aba Sanções e volta: o estado acompanha cada montagem (ref por callback)
  const [painel, setPainel] = useState<HTMLElement | null>(null);
  useReservaBarraDecisao(painel);
  const [det, setDet] = useState<{ fase: 'carregando' } | { fase: 'erro'; falha: Falha; sumiu: boolean } | { fase: 'ok'; d: Detalhe }>({ fase: 'carregando' });
  const [nDet, setNDet] = useState(0);

  const ir = (a: Aba, c?: string) => navegar(`/moderacao?aba=${a}${c ? `&caso=${encodeURIComponent(c)}` : ''}`);

  useEffect(() => {
    if (!caso || aba === 'sancoes') return;
    const ctl = new AbortController();
    setDet({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<Detalhe>('GET /moderacao/:tipo/:id', { params: { tipo: aba as AbaFila, id: caso }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setDet({ fase: 'ok', d: r.dados });
        const fa = traduzirErro(r.erro);
        if (fa) setDet({ fase: 'erro', falha: fa, sumiu: r.erro.tipo === 'api' && r.erro.status === 404 });
      })
      .catch(() => setDet({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar o caso. Tente de novo.', campos: {} }, sumiu: false }));
    return () => ctl.abort();
  }, [aba, caso, nDet]);

  useEffect(() => {
    if (det.fase === 'ok' && focarDetalhe.current) {
      focarDetalhe.current = false;
      document.getElementById('mod-titulo')?.focus({ preventScroll: true });
    }
  }, [det]);

  function escolher(a: Aba, id: string) {
    focarDetalhe.current = true;
    setAviso('');
    setConflito(false);
    setReleitura('');
    ir(a, id);
  }

  function decidido(mensagem: string) {
    const itens = atual.fila.fase === 'ok' ? atual.fila.itens : [];
    const i = itens.findIndex((x) => x.id === caso);
    const proximo = itens[i + 1] ?? itens[i - 1];
    atual.tirar(caso);
    setAviso(mensagem);
    setConflito(false);
    setReleitura('');
    if (proximo) {
      focarDetalhe.current = true;
      ir(aba, proximo.id);
    } else {
      ir(aba);
      window.setTimeout(() => titulo.current?.focus(), 0);
    }
  }

  const contagem = (a: Aba) => {
    if (a === 'sancoes') return '';
    const fi = f[a].fila;
    return fi.fase === 'ok' ? `${fi.itens.length}${fi.cursor ? '+' : ''}` : '';
  };

  const vista = caso ? 'detalhe' : 'lista';
  const itens = atual.fila.fase === 'ok' ? atual.fila.itens : [];

  return (
    <div className="mod" data-vista={vista}>
      <div className="mod__topo">
        <h1 ref={titulo} tabIndex={-1}>
          Moderação
        </h1>
        <div className="mod-abas" role="group" aria-label="Filas">
          {ABAS.map((x) => (
            <Link key={x.id} href={`/moderacao?aba=${x.id}`} className="mod-aba" aria-current={x.id === aba ? 'page' : undefined} onClick={() => { setAviso(''); setConflito(false); }}>
              {x.rotulo}
              {contagem(x.id) && <span className="mod-aba__n"> {contagem(x.id)}</span>}
            </Link>
          ))}
        </div>
      </div>

      <div className="mod-avisos" aria-live="polite">
        {aviso && <Aviso tom="sucesso">{aviso}</Aviso>}
        {releitura && <Aviso tom="aviso">{releitura}</Aviso>}
        {conflito && (
          <Aviso
            tom="aviso"
            acoes={
              <button
                type="button"
                className="botao botao--secundario botao--compacto"
                onClick={() => {
                  setConflito(false);
                  atual.recarregar();
                  ir(aba);
                }}
              >
                Atualizar a fila
              </button>
            }
          >
            Este caso já foi decidido por outro moderador. A fila está desatualizada.
          </Aviso>
        )}
      </div>

      {aba === 'sancoes' && <AbaSancoes aoAviso={setAviso} />}
      {aba !== 'sancoes' && (
      <div className="mod__grade">
        <nav className="mod-fila" aria-label={`Fila de ${ABAS.find((x) => x.id === aba)?.rotulo.toLowerCase()}`}>
          <p className="mod-fila__regra">{aba === 'denuncias' ? 'Três denúncias ou mais primeiro; depois o mais antigo.' : 'O mais antigo primeiro.'}</p>
          {atual.fila.fase === 'carregando' && (
            <div role="status" className="mod-esqueleto">
              <span className="so-leitor">Carregando a fila…</span>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="mod-esqueleto__item" aria-hidden="true" />
              ))}
            </div>
          )}
          {atual.fila.fase === 'erro' && <ErroCarga falha={atual.fila.falha} aoTentar={atual.recarregar} />}
          {atual.fila.fase === 'ok' && itens.length === 0 && <EstadoVazio nivel={3} titulo={VAZIOS[abaFila][0]} texto={VAZIOS[abaFila][1]} />}
          {itens.length > 0 && (
            <ul className="mod-lista" onKeyDown={setaNaLista}>
              {itens.map((it) => (
                <ItemDaFila key={it.id} item={it} agora={agora} selecionado={it.id === caso} aoEscolher={() => escolher(aba, it.id)} />
              ))}
            </ul>
          )}
          {atual.fila.fase === 'ok' && atual.fila.falhaMais && <ErroCarga falha={atual.fila.falhaMais} aoTentar={() => void atual.mais()} />}
          {atual.fila.fase === 'ok' && atual.fila.cursor && (
            <button type="button" className="botao botao--secundario botao--compacto" disabled={atual.fila.carregandoMais} onClick={() => void atual.mais()}>
              {atual.fila.carregandoMais ? 'Carregando…' : 'Mostrar mais casos'}
            </button>
          )}
        </nav>

        <section ref={setPainel} className="mod-painel" aria-label="Caso aberto">
          <button type="button" className="botao-texto mod-voltar" onClick={() => ir(aba)}>
            <Icone nome="voltar" tamanho={18} /> Voltar à fila
          </button>
          {!caso && (
            <div className="mod-escolha">
              <EstadoVazio nivel={2} titulo="Escolha um caso na fila" texto="As fotos, os dados e os botões de decisão aparecem aqui." />
            </div>
          )}
          {caso && det.fase === 'carregando' && (
            <div role="status" className="mod-esqueleto mod-esqueleto--grande">
              <span className="so-leitor">Carregando o caso…</span>
              <div className="mod-esqueleto__item" aria-hidden="true" />
            </div>
          )}
          {caso && det.fase === 'erro' &&
            (det.sumiu ? (
              <EstadoVazio nivel={2} titulo="Este caso não está mais aqui" texto="Ele foi decidido ou removido. Volte à fila e escolha outro." acoes={<button type="button" className="botao botao--primario" onClick={() => ir(aba)}>Voltar à fila</button>} />
            ) : (
              <ErroCarga falha={det.falha} aoTentar={() => setNDet((x) => x + 1)} />
            ))}
          {caso && det.fase === 'ok' && det.d.tipo === 'anuncios' && aba === 'anuncios' && (
            <CasoAnuncio key={`${det.d.anuncio.id}-${det.d.anuncio.versao}`} d={det.d} eu={sessao} aoDecidir={decidido} aoConflito={() => setConflito(true)} aoRecarregar={(m) => { setReleitura(m); setNDet((x) => x + 1); }} />
          )}
          {caso && det.fase === 'ok' && det.d.tipo === 'denuncias' && aba === 'denuncias' && <CasoDenuncia key={det.d.item.id} d={det.d} eu={sessao} aoDecidir={decidido} aoConflito={() => setConflito(true)} />}
          {caso && det.fase === 'ok' && det.d.tipo === 'contestacoes' && aba === 'contestacoes' && <CasoContestacao key={det.d.item.id} d={det.d} eu={sessao} aoDecidir={decidido} aoConflito={() => setConflito(true)} />}
        </section>
      </div>
      )}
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

export default function Moderacao() {
  const { estado, recarregar } = useSessao();
  if (estado.fase === 'carregando') return <p className="carregando__texto" role="status">Carregando…</p>;
  if (estado.fase === 'erro') return <ErroCarga falha={estado.falha} aoTentar={recarregar} />;
  if (estado.sessao.visitante) return <PedeEntrar texto="Entre com a sua conta de moderação para continuar." />;
  const s = estado.sessao;
  if (!s.papeis.includes('moderador') && !s.papeis.includes('admin')) return <NaoEncontrada />;
  return <Painel sessao={s} />;
}
