import { useEffect, useRef, useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { carregarApi, traduzirErro, useEnvio } from '../conta/comum';
import type { Visao } from './util';

interface Props {
  visao: Visao;
  contaId: string;
  nome: string;
}

type Fase = 'carregando' | 'livre' | 'confirmando' | 'bloqueada' | 'erro';

/** Bloquear e desbloquear no perfil. O estado vem de GET /bloqueios (lista própria, só nome e id). */
export function Bloquear({ visao, contaId, nome }: Props) {
  const [fase, setFase] = useState<Fase>('carregando');
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const { enviando, executar } = useEnvio();
  const painel = useRef<HTMLDivElement>(null);
  const logado = visao.fase === 'conta';

  useEffect(() => {
    if (!logado) return;
    const ctl = new AbortController();
    carregarApi()
      .then((api) => api.chamar<{ itens: { conta_id: string }[] }>('GET /bloqueios', { sinal: ctl.signal }))
      .then((r) => {
        if (r.ok) setFase(r.dados.itens.some((i) => i.conta_id === contaId) ? 'bloqueada' : 'livre');
        else if (r.erro.tipo !== 'cancelada') setFase('erro');
      })
      .catch(() => setFase('erro'));
    return () => ctl.abort();
  }, [logado, contaId]);

  useEffect(() => {
    if (fase === 'confirmando') painel.current?.focus();
  }, [fase]);

  if (visao.fase !== 'conta' || visao.id === contaId || fase === 'carregando') return null;
  if (fase === 'erro') return <p className="bloqueio__mudo">Não deu para conferir os seus bloqueios agora.</p>;

  async function mudar(bloquear: boolean) {
    setErro('');
    const r = await executar((api) => api.chamar(bloquear ? 'PUT /bloqueios/:contaId' : 'DELETE /bloqueios/:contaId', { params: { contaId } }));
    if (!r) return;
    if (r.ok) {
      setFase(bloquear ? 'bloqueada' : 'livre');
      setAviso(bloquear ? `${nome} bloqueado.` : `${nome} desbloqueado.`);
      return;
    }
    if (r.erro.tipo === 'cancelada') return;
    const f = traduzirErro(r.erro);
    setErro(f?.mensagem ?? 'Não deu para concluir agora. Tente de novo.');
  }

  return (
    <div className="bloqueio">
      <p className="so-leitor" role="status">
        {aviso}
      </p>
      {fase === 'livre' && (
        <button type="button" className="botao botao--secundario" onClick={() => setFase('confirmando')}>
          Bloquear {nome}
        </button>
      )}
      {fase === 'confirmando' && (
        <div className="contato" role="group" aria-labelledby="bloqueio-pergunta" tabIndex={-1} ref={painel}>
          <h2 id="bloqueio-pergunta">Bloquear {nome}?</h2>
          <p>Você deixa de ver os anúncios dele. Ele não consegue registrar interesse nem ver o seu contato nos seus anúncios. Dá para desbloquear quando quiser.</p>
          <div className="acoes-linha">
            <Botao variante="perigo" carregando={enviando} textoCarregando="Bloqueando…" onClick={() => void mudar(true)}>
              Sim, bloquear
            </Botao>
            <button type="button" className="botao botao--secundario" onClick={() => setFase('livre')}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {fase === 'bloqueada' && (
        <Aviso
          tom="info"
          acoes={
            <Botao variante="secundario" carregando={enviando} textoCarregando="Desbloqueando…" onClick={() => void mudar(false)}>
              Desbloquear
            </Botao>
          }
        >
          Você bloqueou {nome}. Os anúncios dele não aparecem para você.
        </Aviso>
      )}
      {erro && (
        <Aviso tom="erro" viva>
          {erro}
        </Aviso>
      )}
    </div>
  );
}
