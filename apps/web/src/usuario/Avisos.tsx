import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { Notificacao } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Link } from '../ui/Link';
import { ErroCarga, PedeEntrar, carregarApi, dataHoraBr, traduzirErro, useEnvio, type Falha } from '../conta/comum';

type Item = z.infer<typeof Notificacao>;
type Estado = { fase: 'carregando' } | { fase: 'visitante' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; itens: Item[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

/** Avisos: lista com cursor; marcar como lida (uma ou todas). */
export default function Avisos() {
  const [s, setS] = useState<Estado>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  useEffect(() => {
    const ctl = new AbortController();
    setS({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /notificacoes', { query: { limite: 50 }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setS({ fase: 'ok', itens: r.dados.itens, cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_AUTENTICADO') return setS({ fase: 'visitante' });
        const f = traduzirErro(r.erro);
        if (f) setS({ fase: 'erro', falha: f });
      })
      .catch(() => setS({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar os avisos. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);

  async function mais() {
    if (s.fase !== 'ok' || !s.cursor || s.carregandoMais) return;
    setS({ ...s, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /notificacoes', { query: { limite: 50, cursor: s.cursor } });
    setS((x) => {
      if (x.fase !== 'ok') return x;
      if (r.ok) return { ...x, itens: [...x.itens, ...r.dados.itens], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...x, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }

  async function marcar(ids: string[]) {
    setFalha(null);
    const r = await executar((api) => api.chamar('POST /notificacoes/lidas', { corpo: { ids } }));
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo !== 'cancelada') setFalha(traduzirErro(r.erro));
      return;
    }
    setS((x) => (x.fase === 'ok' ? { ...x, itens: x.itens.map((i) => (ids.includes(i.id) ? { ...i, lida: true } : i)) } : x));
  }

  if (s.fase === 'visitante') return <PedeEntrar texto="Entre para ver os seus avisos." />;
  const novas = s.fase === 'ok' ? s.itens.filter((i) => !i.lida) : [];

  return (
    <section className="avisos" aria-labelledby="avisos-titulo">
      <header className="avisos__topo">
        <h1 id="avisos-titulo">Avisos</h1>
        <p className="avisos__acoes">
          <Link href="/negociacoes" className="botao botao--secundario botao--compacto">
            Negociações
          </Link>
          <Link href="/contestacoes" className="botao botao--secundario botao--compacto">
            Decisões e contestações
          </Link>
          {novas.length > 0 && (
            <button type="button" className="botao botao--secundario botao--compacto" disabled={enviando} onClick={() => void marcar(novas.slice(0, 50).map((i) => i.id))}>
              {enviando ? 'Marcando…' : 'Marcar todos como lidos'}
            </button>
          )}
        </p>
      </header>
      {falha && (
        <Aviso tom="erro" viva>
          {falha.tipo === 'rede' ? 'Não deu para marcar. Confira a conexão e tente de novo.' : falha.mensagem}
        </Aviso>
      )}
      {s.fase === 'carregando' && (
        <div role="status" className="mod-esqueleto">
          <span className="so-leitor">Carregando os avisos…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="mod-esqueleto__item" aria-hidden="true" />
          ))}
        </div>
      )}
      {s.fase === 'erro' && <ErroCarga falha={s.falha} aoTentar={() => setN((x) => x + 1)} />}
      {s.fase === 'ok' && s.itens.length === 0 && <EstadoVazio titulo="Nenhum aviso por enquanto" texto="Quando a moderação decidir algo sobre um anúncio ou a sua conta, o aviso aparece aqui." />}
      {s.fase === 'ok' && s.itens.length > 0 && (
        <>
          <p className="mod-mudo" role="status">
            {novas.length === 0 ? 'Todos os avisos foram lidos.' : `${novas.length} ${novas.length === 1 ? 'aviso novo' : 'avisos novos'}.`}
          </p>
          <ul className="avisos__lista">
            {s.itens.map((i) => (
              <li key={i.id} className="aviso-item" data-nova={!i.lida || undefined}>
                <div className="aviso-item__corpo">
                  <h2>
                    {!i.lida && <span className="mod-chip aviso-item__nova">Novo</span>}
                    {i.titulo}
                  </h2>
                  <p>{i.texto}</p>
                  <p className="mod-mudo">
                    <time dateTime={i.em}>{dataHoraBr(i.em)}</time>
                  </p>
                </div>
                {!i.lida && (
                  <button type="button" className="botao botao--secundario botao--compacto" disabled={enviando} onClick={() => void marcar([i.id])} aria-label={`Marcar como lido: ${i.titulo}`}>
                    Marcar como lido
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {s.fase === 'ok' && s.falhaMais && <ErroCarga falha={s.falhaMais} aoTentar={() => void mais()} />}
      {s.fase === 'ok' && s.cursor && (
        <button type="button" className="botao botao--secundario botao--compacto" disabled={s.carregandoMais} onClick={() => void mais()}>
          {s.carregandoMais ? 'Carregando…' : 'Mostrar mais avisos'}
        </button>
      )}
    </section>
  );
}
