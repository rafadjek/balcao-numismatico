import { useCallback, useEffect, useState } from 'react';
import type { z } from 'zod';
import type { ItemSancao } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { AreaTexto } from '../ui/AreaTexto';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Icone } from '../ui/Icone';
import { ErroCarga, carregarApi, dataBr, dataHoraBr, traduzirErro, useEnvio, type Falha } from '../conta/comum';
import { AvisoMod, resultadoDe, type Sancao } from './base';
import { ROTULO_MOTIVO } from './regras';

type Item = z.infer<typeof ItemSancao>;
type Filtro = 'todas' | 'ativa' | 'encerrada';
const FILTROS: [Filtro, string][] = [
  ['todas', 'Todas'],
  ['ativa', 'Ativas'],
  ['encerrada', 'Encerradas'],
];
const VAZIO: Record<Filtro, [string, string]> = {
  todas: ['Nenhuma sanção registrada', 'Quando uma conta for suspensa ou banida, o registro aparece aqui.'],
  ativa: ['Nenhuma sanção em vigor', 'Todas as contas estão liberadas agora.'],
  encerrada: ['Nenhuma sanção encerrada', 'As sanções encerradas ou vencidas aparecem aqui.'],
};

type Lista = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; itens: Item[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

const motivoDe = (m: string) => ROTULO_MOTIVO[m] ?? m;
const vigente = (i: Item) => i.encerrada_em === null;

function Linha({ item, aoEncerrada, aoConflito }: { item: Item; aoEncerrada: (id: string, versao: number, fim: string | null) => void; aoConflito: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [erro, setErro] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const ativa = vigente(item);

  async function encerrar() {
    if (motivo.trim().length < 5) return setErro('Explique o motivo em pelo menos 5 letras.');
    setErro('');
    setFalha(null);
    const r = await executar((api) => api.chamar<Sancao>('POST /moderacao/sancoes/:id/encerrar', { params: { id: item.id }, corpo: { motivo: motivo.trim(), versao: item.versao } }));
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo === 'cancelada') return;
      if (r.erro.tipo === 'api' && (r.erro.codigo === 'JA_DECIDIDO' || r.erro.codigo === 'VERSAO_ALTERADA')) {
        setFalha({ tipo: 'geral', codigo: r.erro.codigo, mensagem: 'Esta sanção mudou depois que você abriu a lista. Atualizamos a lista: confira antes de encerrar.', campos: {} });
        aoConflito();
        return;
      }
      setFalha(resultadoDe(r.erro).falha);
      return;
    }
    aoEncerrada(item.id, r.dados.versao, r.dados.fim);
  }

  return (
    <li className="sancao-linha" data-ativa={ativa || undefined}>
      <div className="sancao-linha__quem">
        <p className="sancao-linha__nome">{item.conta_nome}</p>
        <p className="sancao-linha__tipo">
          <span className={`mod-chip${item.tipo === 'banimento' ? ' mod-chip--grave' : ''}`}>{item.tipo === 'banimento' ? 'Banimento' : 'Suspensão'}</span>
          <span className="mod-chip">
            <Icone nome={ativa ? 'pausa' : 'certo'} tamanho={14} />
            {ativa ? 'Em vigor' : 'Encerrada'}
          </span>
        </p>
      </div>
      <dl className="sancao-linha__dados">
        <div>
          <dt>Motivo</dt>
          <dd>{motivoDe(item.motivo)}</dd>
        </div>
        <div>
          <dt>Prazo</dt>
          <dd>
            {item.fim ? `De ${dataBr(item.inicio)} até ${dataBr(item.fim)}` : `Desde ${dataBr(item.inicio)}, sem prazo`}
          </dd>
        </div>
        {!ativa && item.encerrada_em && (
          <div>
            <dt>Encerrada</dt>
            <dd>
              {dataHoraBr(item.encerrada_em)}
              {item.encerrada_motivo ? `: ${motivoDe(item.encerrada_motivo)}` : ''}
            </dd>
          </div>
        )}
      </dl>
      {ativa && !aberto && (
        <div className="sancao-linha__acao">
          <button type="button" className="botao botao--secundario botao--compacto" onClick={() => setAberto(true)} aria-label={`Encerrar a sanção de ${item.conta_nome}`}>
            Encerrar…
          </button>
        </div>
      )}
      {ativa && aberto && (
        <form
          className="sancao-linha__form"
          noValidate
          aria-label={`Encerrar a sanção de ${item.conta_nome}`}
          onSubmit={(e) => {
            e.preventDefault();
            void encerrar();
          }}
        >
          <Aviso tom="aviso">Encerrar libera a conta agora. O motivo fica no registro de auditoria.</Aviso>
          <AreaTexto rotulo="Motivo do encerramento" rows={2} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} erro={erro} />
          <AvisoMod falha={falha} />
          <div className="acoes-linha">
            <Botao type="submit" variante="perigo" carregando={enviando} textoCarregando="Encerrando…">
              Confirmar o encerramento
            </Botao>
            <button type="button" className="botao-texto" onClick={() => setAberto(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** Aba "Sanções" da moderação: lista com cursor, filtro ativa/encerrada e encerramento com confirmação. */
export function AbaSancoes({ aoAviso }: { aoAviso: (m: string) => void }) {
  const [filtro, setFiltro] = useState<Filtro>('todas');
  const [lista, setLista] = useState<Lista>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const [conflito, setConflito] = useState(false);
  const query = useCallback((cursor?: string) => ({ limite: 50, ...(filtro !== 'todas' ? { estado: filtro } : {}), ...(cursor ? { cursor } : {}) }), [filtro]);

  useEffect(() => {
    const ctl = new AbortController();
    setLista({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /moderacao/sancoes', { query: query(), sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setLista({ fase: 'ok', itens: r.dados.itens, cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        const f = traduzirErro(r.erro);
        if (f) setLista({ fase: 'erro', falha: f });
      })
      .catch(() => setLista({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar as sanções. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [query, n]);

  async function mais() {
    if (lista.fase !== 'ok' || !lista.cursor || lista.carregandoMais) return;
    setLista({ ...lista, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /moderacao/sancoes', { query: query(lista.cursor) });
    setLista((s) => {
      if (s.fase !== 'ok') return s;
      if (r.ok) return { ...s, itens: [...s.itens, ...r.dados.itens], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...s, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }

  function encerrada(id: string) {
    aoAviso('Sanção encerrada. A conta volta ao normal.');
    // Recarrega: a versão e o estado vêm do servidor, nunca de um palpite local.
    setLista((s) => (s.fase === 'ok' && filtro === 'ativa' ? { ...s, itens: s.itens.filter((i) => i.id !== id) } : s));
    if (filtro !== 'ativa') setN((x) => x + 1);
  }

  return (
    <section className="sancoes" aria-labelledby="sancoes-titulo">
      <div className="sancoes__topo">
        <h2 id="sancoes-titulo">Sanções das contas</h2>
        <div className="mod-filtro" role="group" aria-label="Filtrar sanções">
          {FILTROS.map(([id, rotulo]) => (
            <button key={id} type="button" className="mod-filtro__botao" aria-pressed={filtro === id} onClick={() => {
                setConflito(false);
                setFiltro(id);
              }}>
              {rotulo}
            </button>
          ))}
        </div>
      </div>
      {conflito && (
        <Aviso tom="aviso" viva>
          Esta sanção mudou depois que você abriu a lista. Atualizamos a lista: confira antes de encerrar.
        </Aviso>
      )}
      <p className="mod-mudo">Mais recentes primeiro. A lista não mostra quem decidiu.</p>
      {lista.fase === 'carregando' && (
        <div role="status" className="mod-esqueleto">
          <span className="so-leitor">Carregando as sanções…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="mod-esqueleto__item" aria-hidden="true" />
          ))}
        </div>
      )}
      {lista.fase === 'erro' && <ErroCarga falha={lista.falha} aoTentar={() => setN((x) => x + 1)} />}
      {lista.fase === 'ok' && lista.itens.length === 0 && <EstadoVazio nivel={3} titulo={VAZIO[filtro][0]} texto={VAZIO[filtro][1]} />}
      {lista.fase === 'ok' && lista.itens.length > 0 && (
        <ul className="sancoes__lista">
          {lista.itens.map((i) => (
            <Linha key={`${i.id}-${i.versao}-${i.encerrada_em ?? ''}`} item={i} aoEncerrada={encerrada} aoConflito={() => {
                setConflito(true);
                setN((x) => x + 1);
              }} />
          ))}
        </ul>
      )}
      {lista.fase === 'ok' && lista.falhaMais && <ErroCarga falha={lista.falhaMais} aoTentar={() => void mais()} />}
      {lista.fase === 'ok' && lista.cursor && (
        <button type="button" className="botao botao--secundario botao--compacto" disabled={lista.carregandoMais} onClick={() => void mais()}>
          {lista.carregandoMais ? 'Carregando…' : 'Mostrar mais sanções'}
        </button>
      )}
    </section>
  );
}
