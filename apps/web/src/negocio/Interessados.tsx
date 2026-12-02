import { useEffect, useState } from 'react';
import { lerReais } from '@balcao/shared/formatos';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { Aviso } from '../ui/Faixas';
import { ErroCarga, carregarApi, dataBr, traduzirErro, type Falha } from '../conta/comum';

export interface Interessado {
  conta_id: string;
  nome: string;
  desde: string;
}
type Carga = { fase: 'carregando' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; itens: Interessado[] };

function useInteressados(anuncioId: string) {
  const [c, setC] = useState<Carga>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setC({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: Interessado[] }>('GET /meus-anuncios/:id/interessados', { params: { id: anuncioId }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setC({ fase: 'ok', itens: r.dados.itens });
        const f = traduzirErro(r.erro);
        if (f) setC({ fase: 'erro', falha: f });
      })
      .catch(() => setC({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [anuncioId, n]);
  return { c, tentar: () => setN((x) => x + 1) };
}

/** Quem registrou interesse: só o nome de exibição e a data. Nunca e-mail nem telefone. */
export function ListaInteressados({ anuncioId, aoFechar }: { anuncioId: string; aoFechar: () => void }) {
  const { c, tentar } = useInteressados(anuncioId);
  return (
    <div className="meu__confirma interessados" role="group" aria-labelledby={`int-${anuncioId}`}>
      <h3 id={`int-${anuncioId}`}>Interessados</h3>
      {c.fase === 'carregando' && (
        <p className="carregando__texto" role="status">
          Buscando os interessados…
        </p>
      )}
      {c.fase === 'erro' && <ErroCarga falha={c.falha} aoTentar={tentar} />}
      {c.fase === 'ok' && c.itens.length === 0 && <p>Ninguém registrou interesse ainda. Quando alguém tocar em "Tenho interesse", o nome aparece aqui.</p>}
      {c.fase === 'ok' && c.itens.length > 0 && (
        <>
          <p className="campo__ajuda">Você vê só o nome de exibição. O contato é combinado fora do Balcão.</p>
          <ul className="interessados__lista">
            {c.itens.map((i) => (
              <li key={i.conta_id}>
                <span className="interessados__nome">{i.nome}</span>
                <span className="interessados__data">desde {dataBr(i.desde)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="acoes-linha">
        <button type="button" className="botao botao--secundario" onClick={aoFechar}>
          Fechar
        </button>
      </div>
    </div>
  );
}

interface PropsVenda {
  anuncioId: string;
  carregando: boolean;
  aoConfirmar: (extra: { comprador_id?: string; valor?: number }, comprador: string | null) => void;
  aoCancelar: () => void;
}

/** "Marcar como vendida": comprador (opcional, entre os interessados) e valor (opcional). */
export function FormVenda({ anuncioId, carregando, aoConfirmar, aoCancelar }: PropsVenda) {
  const { c, tentar } = useInteressados(anuncioId);
  const [comprador, setComprador] = useState('');
  const [valor, setValor] = useState('');
  const [erro, setErro] = useState('');

  function confirmar() {
    const t = valor.trim();
    let centavos: number | undefined;
    if (t) {
      const v = lerReais(t);
      if (v === null || v < 1) return setErro('Digite o valor em reais, por exemplo 120,50.');
      centavos = v;
    }
    setErro('');
    const escolhido = c.fase === 'ok' ? c.itens.find((i) => i.conta_id === comprador) : undefined;
    aoConfirmar({ ...(comprador ? { comprador_id: comprador } : {}), ...(centavos !== undefined ? { valor: centavos } : {}) }, escolhido?.nome ?? null);
  }

  return (
    <div className="meu__confirma venda" role="group" aria-labelledby={`venda-${anuncioId}`}>
      <h3 id={`venda-${anuncioId}`}>Marcar como vendida</h3>
      <p>O anúncio sai da lista do site. Você pode desfazer por 7 dias, se o comprador ainda não confirmou.</p>
      <fieldset className="venda__comprador">
        <legend>Quem comprou? (opcional)</legend>
        {c.fase === 'carregando' && (
          <p className="carregando__texto" role="status">
            Buscando os interessados…
          </p>
        )}
        {c.fase === 'erro' && <ErroCarga falha={c.falha} aoTentar={tentar} />}
        {c.fase === 'ok' && (
          <>
            <label className="venda__opcao">
              <input type="radio" name={`comprador-${anuncioId}`} value="" checked={comprador === ''} onChange={() => setComprador('')} />
              <span>Não indicar comprador</span>
            </label>
            {c.itens.map((i) => (
              <label key={i.conta_id} className="venda__opcao">
                <input type="radio" name={`comprador-${anuncioId}`} value={i.conta_id} checked={comprador === i.conta_id} onChange={() => setComprador(i.conta_id)} />
                <span>{i.nome}</span>
              </label>
            ))}
            {c.itens.length === 0 && <p className="campo__ajuda">Ninguém registrou interesse. Dá para marcar como vendida sem indicar comprador.</p>}
            {comprador && <p className="campo__ajuda">Ele recebe um aviso para confirmar a compra. Só depois disso a negociação conta e ele pode avaliar você.</p>}
          </>
        )}
      </fieldset>
      <Campo rotulo="Valor da venda" opcional inputMode="decimal" autoComplete="off" placeholder="120,50" value={valor} onChange={(e) => setValor(e.target.value)} erro={erro} ajuda="Em reais. Fica só na negociação, não aparece no anúncio." />
      <div className="acoes-linha">
        <Botao carregando={carregando} textoCarregando="Aguarde…" onClick={confirmar}>
          Sim, marcar como vendida
        </Botao>
        <Botao variante="secundario" onClick={aoCancelar}>
          Cancelar
        </Botao>
      </div>
      {c.fase === 'ok' && c.itens.length > 0 && <Aviso tom="info">Você escolhe só entre quem registrou interesse neste anúncio.</Aviso>}
    </div>
  );
}
