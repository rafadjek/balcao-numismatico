import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { ListaNegociacoes } from '@balcao/shared/contratos';
import { formatarReais } from '@balcao/shared/formatos';
import { Botao } from '../ui/Botao';
import { EstadoVazio } from '../ui/EstadoVazio';
import { ListaCarregando } from '../ui/Carregando';
import { Aviso } from '../ui/Faixas';
import { Link } from '../ui/Link';
import { AvisoFalha, ErroCarga, PedeEntrar, carregarApi, dataBr, traduzirErro, useEnvio, type Falha } from '../conta/comum';
import { Avaliar } from './Avaliar';

type Item = z.infer<typeof ListaNegociacoes>['itens'][number];
type Estado =
  | { fase: 'carregando' }
  | { fase: 'visitante' }
  | { fase: 'erro'; falha: Falha }
  | { fase: 'ok'; itens: Item[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

function Cartao({ item, aoMudar }: { item: Item; aoMudar: (novo: Item, aviso: string) => void }) {
  const [avaliando, setAvaliando] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();
  const comprador = item.papel === 'comprador';
  const outra = item.outra_parte.nome;
  const idTitulo = `neg-${item.id}`;

  async function confirmar() {
    setFalha(null);
    const r = await executar((api) => api.chamar<Item>('POST /negociacoes/:id/confirmar', { params: { id: item.id } }));
    if (!r) return;
    if (r.ok) return aoMudar(r.dados, 'Compra confirmada. Agora você pode avaliar o vendedor.');
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && r.erro.codigo === 'CONFLITO') return setFalha({ tipo: 'geral', mensagem: 'Esta negociação mudou desde que você abriu a lista. Recarregue a página e confira.', campos: {} });
    setFalha(traduzirErro(r.erro));
  }

  return (
    <li className="negoc" aria-labelledby={idTitulo} data-estado={item.estado}>
      <div className="negoc__topo">
        <p className="negoc__papel">{comprador ? 'Você comprou de' : 'Você vendeu para'} {outra}</p>
        <h2 id={idTitulo} className="negoc__titulo">
          <Link href={`/anuncio/${item.anuncio.codigo.replace('#', '')}`}>{item.anuncio.titulo}</Link>
        </h2>
        <p className="negoc__linha">
          <span className="codigo">{item.anuncio.codigo}</span>
          {item.valor_centavos !== null && <span className="etiqueta-preco">{formatarReais(item.valor_centavos)}</span>}
        </p>
      </div>

      {item.estado === 'aguardando_confirmacao' && comprador && (
        <div className="negoc__pedido">
          <p>
            <strong>{outra}</strong> marcou esta peça como vendida para você. Foi você que comprou?
          </p>
          <div className="acoes-linha">
            <Botao carregando={enviando} textoCarregando="Confirmando…" onClick={() => void confirmar()}>
              Sim, comprei
            </Botao>
          </div>
        </div>
      )}
      {item.estado === 'aguardando_confirmacao' && !comprador && <p className="negoc__estado">Aguardando {outra} confirmar a compra.</p>}
      {item.estado === 'confirmada' && (
        <p className="negoc__estado negoc__estado--ok">
          Negociação confirmada pelas duas partes{item.confirmada_em ? ` em ${dataBr(item.confirmada_em)}` : ''}.
        </p>
      )}
      {item.estado === 'desfeita' && <p className="negoc__estado">O vendedor desfez esta venda.</p>}

      {item.estado === 'confirmada' && comprador && item.avaliada && <p className="negoc__nota">Você já avaliou {outra}.</p>}
      {item.estado === 'confirmada' && comprador && !item.avaliada && !avaliando && (
        <div className="acoes-linha negoc__acoes">
          <button type="button" className="botao botao--primario" onClick={() => setAvaliando(true)}>
            Avaliar {outra}
          </button>
        </div>
      )}
      {avaliando && (
        <Avaliar
          negociacaoId={item.id}
          vendedor={outra}
          aoCancelar={() => setAvaliando(false)}
          aoEnviar={() => {
            setAvaliando(false);
            aoMudar({ ...item, avaliada: true }, 'Avaliação enviada. Obrigado por contar como foi.');
          }}
        />
      )}
      {falha && (
        <div className="negoc__falha">
          <AvisoFalha falha={falha} contagem />
        </div>
      )}
    </li>
  );
}

/** /negociacoes: o comprador confirma ("Sim, comprei") e avalia; o vendedor acompanha. */
export default function Negociacoes() {
  const [s, setS] = useState<Estado>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const [aviso, setAviso] = useState('');

  useEffect(() => {
    const ctl = new AbortController();
    setS({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /negociacoes', { query: { limite: 20 }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setS({ fase: 'ok', itens: r.dados.itens, cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_AUTENTICADO') return setS({ fase: 'visitante' });
        const f = traduzirErro(r.erro);
        if (f) setS({ fase: 'erro', falha: f });
      })
      .catch(() => setS({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);

  async function mais() {
    if (s.fase !== 'ok' || !s.cursor || s.carregandoMais) return;
    setS({ ...s, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /negociacoes', { query: { limite: 20, cursor: s.cursor } });
    setS((x) => {
      if (x.fase !== 'ok') return x;
      if (r.ok) return { ...x, itens: [...x.itens, ...r.dados.itens], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...x, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }

  if (s.fase === 'visitante') return <PedeEntrar texto="Entre para ver as suas negociações." />;
  const pedidos = s.fase === 'ok' ? s.itens.filter((i) => i.papel === 'comprador' && i.estado === 'aguardando_confirmacao').length : 0;

  return (
    <div className="negocs">
      <header className="negocs__topo">
        <h1>Negociações</h1>
        <p>Vendas e compras entre colecionadores. Uma negociação só vale quando as duas partes confirmam.</p>
      </header>
      {aviso && (
        <Aviso tom="sucesso" viva>
          {aviso}
        </Aviso>
      )}
      {pedidos > 0 && (
        <Aviso tom="info">
          {pedidos === 1 ? 'Um vendedor marcou uma peça como vendida para você.' : `${pedidos} vendedores marcaram peças como vendidas para você.`} Confirme abaixo.
        </Aviso>
      )}
      {s.fase === 'carregando' && <ListaCarregando quantidade={2} />}
      {s.fase === 'erro' && <ErroCarga falha={s.falha} aoTentar={() => setN((x) => x + 1)} />}
      {s.fase === 'ok' && s.itens.length === 0 && (
        <EstadoVazio
          titulo="Nenhuma negociação ainda"
          texto="Quando um vendedor marcar uma peça como vendida para você, ela aparece aqui para você confirmar e avaliar."
          acoes={
            <Link href="/" className="botao botao--primario">
              Ver as peças
            </Link>
          }
        />
      )}
      {s.fase === 'ok' && s.itens.length > 0 && (
        <>
          <ul className="negocs__lista">
            {s.itens.map((i) => (
              <Cartao
                key={i.id}
                item={i}
                aoMudar={(novo, msg) => {
                  setAviso(msg);
                  setS((x) => (x.fase === 'ok' ? { ...x, itens: x.itens.map((y) => (y.id === novo.id ? novo : y)) } : x));
                }}
              />
            ))}
          </ul>
          {s.falhaMais && <AvisoFalha falha={s.falhaMais} />}
          {s.cursor && (
            <div className="acoes-linha">
              <Botao variante="secundario" carregando={s.carregandoMais} textoCarregando="Carregando…" onClick={() => void mais()}>
                Mostrar mais negociações
              </Botao>
            </div>
          )}
        </>
      )}
    </div>
  );
}
