import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { Decisao } from '@balcao/shared/contratos';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { AreaTexto } from '../ui/AreaTexto';
import { EstadoVazio } from '../ui/EstadoVazio';
import { Link } from '../ui/Link';
import { AvisoFalha, ErroCarga, PedeEntrar, carregarApi, dataBr, dataHoraBr, traduzirErro, useEnvio, type Falha } from '../conta/comum';
import { useConsulta } from '../roteador';

type Item = z.infer<typeof Decisao>;
type Estado = { fase: 'carregando' } | { fase: 'visitante' } | { fase: 'erro'; falha: Falha } | { fase: 'ok'; itens: Item[]; cursor: string | null; carregandoMais: boolean; falhaMais: Falha | null };

const TIPO: Record<string, string> = { recusa: 'Anúncio recusado', remocao: 'Anúncio removido', suspensao: 'Conta suspensa' };

function Contestar({ item, aoEnviada, aoFechar }: { item: Item; aoEnviada: () => void; aoFechar: () => void }) {
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const chave = useRef(crypto.randomUUID());
  const { enviando, executar } = useEnvio();
  const campo = useRef<HTMLDivElement>(null);
  useEffect(() => campo.current?.querySelector('textarea')?.focus(), []);

  async function enviar() {
    const t = texto.trim();
    if (t.length < 10) return setErro('Escreva pelo menos 10 letras para explicar o seu lado.');
    setErro('');
    setFalha(null);
    const r = await executar((api) => api.chamar('POST /contestacoes', { corpo: { decisao_id: item.id, texto: t }, idempotencyKey: chave.current }));
    if (!r) return;
    if (r.ok) return aoEnviada();
    if (r.erro.tipo === 'cancelada') return;
    if (r.erro.tipo === 'api' && r.erro.codigo === 'CONTESTACAO_DUPLICADA') return setFalha({ tipo: 'geral', mensagem: 'Você já contestou esta decisão. Aguarde a revisão.', campos: {} });
    if (r.erro.tipo === 'api' && r.erro.codigo === 'PRAZO_CONTESTACAO_EXPIRADO') return setFalha({ tipo: 'geral', mensagem: 'O prazo de 30 dias para contestar esta decisão terminou.', campos: {} });
    setFalha(traduzirErro(r.erro));
  }
  return (
    <form
      className="contestar"
      noValidate
      aria-label="Contestar a decisão"
      onSubmit={(e) => {
        e.preventDefault();
        void enviar();
      }}
    >
      <div ref={campo}>
        <AreaTexto rotulo="Por que a decisão está errada?" rows={4} maxLength={1000} value={texto} onChange={(e) => setTexto(e.target.value)} erro={erro} ajuda="De 10 a 1000 letras. Outro moderador revisa. Cada decisão só pode ser contestada uma vez." />
      </div>
      <AvisoFalha falha={falha} contagem textoLimite="Muitas contestações em pouco tempo. Por segurança, pedimos uma pausa." />
      <div className="acoes-linha">
        <Botao type="submit" carregando={enviando} textoCarregando="Enviando…">
          Enviar contestação
        </Botao>
        <button type="button" className="botao-texto" onClick={aoFechar}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** Decisões da moderação sobre o usuário, com contestação (uma por decisão, até 30 dias). */
export default function Decisoes() {
  const consulta = useConsulta();
  const alvoQ = new URLSearchParams(consulta).get('decisao');
  const [s, setS] = useState<Estado>({ fase: 'carregando' });
  const [n, setN] = useState(0);
  const [aberta, setAberta] = useState<string | null>(alvoQ);
  const [info, setInfo] = useState('');

  useEffect(() => {
    const ctl = new AbortController();
    setS({ fase: 'carregando' });
    carregarApi()
      .then((api) => api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /decisoes', { query: { limite: 50 }, sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) return setS({ fase: 'ok', itens: r.dados.itens, cursor: r.dados.proximo_cursor, carregandoMais: false, falhaMais: null });
        if (r.erro.tipo === 'api' && r.erro.codigo === 'NAO_AUTENTICADO') return setS({ fase: 'visitante' });
        const f = traduzirErro(r.erro);
        if (f) setS({ fase: 'erro', falha: f });
      })
      .catch(() => setS({ fase: 'erro', falha: { tipo: 'servidor', mensagem: 'Não deu para carregar as decisões. Tente de novo.', campos: {} } }));
    return () => ctl.abort();
  }, [n]);

  async function mais() {
    if (s.fase !== 'ok' || !s.cursor || s.carregandoMais) return;
    setS({ ...s, carregandoMais: true, falhaMais: null });
    const api = await carregarApi();
    const r = await api.chamar<{ itens: Item[]; proximo_cursor: string | null }>('GET /decisoes', { query: { limite: 50, cursor: s.cursor } });
    setS((x) => {
      if (x.fase !== 'ok') return x;
      if (r.ok) return { ...x, itens: [...x.itens, ...r.dados.itens], cursor: r.dados.proximo_cursor, carregandoMais: false };
      return { ...x, carregandoMais: false, falhaMais: r.erro.tipo === 'cancelada' ? null : traduzirErro(r.erro) };
    });
  }

  if (s.fase === 'visitante') return <PedeEntrar texto="Entre para ver as decisões sobre os seus anúncios e a sua conta." />;
  const agora = Date.now();

  return (
    <section className="avisos" aria-labelledby="dec-titulo">
      <header className="avisos__topo">
        <h1 id="dec-titulo">Decisões e contestações</h1>
        <p className="avisos__acoes">
          <Link href="/avisos" className="botao botao--secundario botao--compacto">
            Voltar aos avisos
          </Link>
        </p>
      </header>
      <p className="mod-mudo">Quando a moderação recusa ou remove um anúncio, ou suspende a conta, a decisão aparece aqui. Você tem 30 dias para contestar.</p>
      <div aria-live="polite">{info && <Aviso tom="sucesso">{info}</Aviso>}</div>
      {s.fase === 'carregando' && (
        <div role="status" className="mod-esqueleto">
          <span className="so-leitor">Carregando as decisões…</span>
          {[0, 1].map((i) => (
            <div key={i} className="mod-esqueleto__item" aria-hidden="true" />
          ))}
        </div>
      )}
      {s.fase === 'erro' && <ErroCarga falha={s.falha} aoTentar={() => setN((x) => x + 1)} />}
      {s.fase === 'ok' && s.itens.length === 0 && <EstadoVazio titulo="Nenhuma decisão sobre você" texto="Se um anúncio seu for recusado ou removido, a decisão e o motivo aparecem aqui." />}
      {s.fase === 'ok' && s.itens.length > 0 && (
        <ul className="avisos__lista">
          {s.itens.map((i) => {
            const prazo = new Date(i.contestavel_ate).getTime() > agora;
            return (
              <li key={i.id} className="aviso-item aviso-item--coluna">
                <div className="aviso-item__corpo">
                  <h2>{TIPO[i.tipo] ?? i.tipo}</h2>
                  <p>{i.alvo_resumo}</p>
                  <p>
                    <strong>Motivo:</strong> {i.motivo}
                  </p>
                  <p className="mod-mudo">
                    Decidido em <time dateTime={i.em}>{dataHoraBr(i.em)}</time>.{' '}
                    {i.contestada ? 'Você já contestou. Aguarde a revisão.' : prazo ? `Dá para contestar até ${dataBr(i.contestavel_ate)}.` : 'O prazo para contestar terminou.'}
                  </p>
                </div>
                {!i.contestada && prazo && aberta !== i.id && (
                  <div>
                    <button type="button" className="botao botao--secundario botao--compacto" onClick={() => setAberta(i.id)} aria-label={`Contestar: ${i.alvo_resumo}`}>
                      Contestar…
                    </button>
                  </div>
                )}
                {!i.contestada && prazo && aberta === i.id && (
                  <Contestar
                    item={i}
                    aoFechar={() => setAberta(null)}
                    aoEnviada={() => {
                      setAberta(null);
                      setInfo('Contestação enviada. Outro moderador vai revisar e você recebe o resultado nos avisos.');
                      setS((x) => (x.fase === 'ok' ? { ...x, itens: x.itens.map((y) => (y.id === i.id ? { ...y, contestada: true } : y)) } : x));
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {s.fase === 'ok' && s.falhaMais && <ErroCarga falha={s.falhaMais} aoTentar={() => void mais()} />}
      {s.fase === 'ok' && s.cursor && (
        <button type="button" className="botao botao--secundario botao--compacto" disabled={s.carregandoMais} onClick={() => void mais()}>
          {s.carregandoMais ? 'Carregando…' : 'Mostrar mais decisões'}
        </button>
      )}
    </section>
  );
}
