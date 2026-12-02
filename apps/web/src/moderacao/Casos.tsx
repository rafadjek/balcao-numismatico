import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { AreaTexto } from '../ui/AreaTexto';
import { Selecao } from '../ui/Selecao';
import { GrupoOpcoes, Opcao } from '../ui/Opcoes';
import { Link } from '../ui/Link';
import { dataHoraBr, useEnvio, type Falha } from '../conta/comum';
import { AvisoMod, VERSAO_CASO_PROVISORIA, resultadoDe, curto, type Decisao, type DetalheContestacao, type DetalheDenuncia, type Sessao } from './base';
import { PainelSancao } from './Sancao';
import { MOTIVOS } from './regras';

export interface PropsCaso<D> {
  d: D;
  eu: Sessao;
  /** Decisão aceita: a fila tira o caso e passa ao próximo. */
  aoDecidir: (mensagem: string) => void;
  /** O servidor disse que o caso já foi decidido ou mudou. */
  aoConflito: (fila: boolean) => void;
}

const ALVO: Record<string, string> = { anuncio: 'Anúncio', conta: 'Conta', avaliacao: 'Avaliação' };

function Historico({ itens }: { itens: { em: string; tipo: string; resumo: string }[] }) {
  return (
    <section className="mod-bloco" aria-labelledby="mod-hist">
      <h3 id="mod-hist">Histórico</h3>
      {itens.length === 0 ? (
        <p className="mod-mudo">Nenhum registro anterior.</p>
      ) : (
        <ol className="mod-historico">
          {itens.map((h) => (
            <li key={`${h.em}-${h.tipo}-${h.resumo}`}>
              <time dateTime={h.em}>{dataHoraBr(h.em)}</time>
              <span>{h.resumo}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function SelMotivo({ valor, aoMudar, erro }: { valor: string; aoMudar: (v: string) => void; erro?: string }) {
  return (
    <Selecao rotulo="Motivo" value={valor} onChange={(e) => aoMudar(e.target.value)} erro={erro}>
      <option value="">Escolha o motivo</option>
      {MOTIVOS.map(([v, r]) => (
        <option key={v} value={v}>
          {r}
        </option>
      ))}
    </Selecao>
  );
}

/** Corpo comum das decisões de denúncia e de contestação: resultado, ação, motivo e justificativa. */
function useDecidir(rota: string, id: string, aoDecidir: (m: string) => void, aoConflito: (fila: boolean) => void, msgOk: string) {
  const { enviando, executar } = useEnvio();
  const [falha, setFalha] = useState<Falha | null>(null);
  async function enviar(corpo: Record<string, unknown>) {
    setFalha(null);
    const r = await executar((api) => api.chamar<Decisao>(rota, { params: { id }, corpo }));
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo === 'cancelada') return;
      const res = resultadoDe(r.erro);
      setFalha(res.falha);
      if (res.texto?.fila) aoConflito(true);
      return;
    }
    aoDecidir(r.dados.revisao_sem_segundo_moderador ? `${msgOk} Revisão sem segundo moderador registrada e auditada.` : msgOk);
  }
  return { enviando, falha, enviar };
}

export function CasoDenuncia({ d, eu, aoDecidir, aoConflito }: PropsCaso<DetalheDenuncia>) {
  const it = d.item;
  const [resultado, setResultado] = useState<'procedente' | 'improcedente' | ''>('');
  const [acao, setAcao] = useState('nenhuma');
  const [motivo, setMotivo] = useState('');
  const [just, setJust] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const { enviando, falha, enviar } = useDecidir('POST /moderacao/denuncias/:id/decisao', it.id, aoDecidir, aoConflito, 'Denúncia decidida.');
  const acoes: [string, string][] =
    it.alvo_tipo === 'anuncio' ? [['nenhuma', 'Só registrar'], ['pausar_anuncio', 'Pausar o anúncio'], ['remover_anuncio', 'Remover o anúncio']] : it.alvo_tipo === 'conta' ? [['nenhuma', 'Só registrar'], ['suspender_conta', 'Suspender a conta']] : [['nenhuma', 'Só registrar']];

  function decidir() {
    const e: Record<string, string> = {};
    if (!resultado) e.resultado = 'Diga se a denúncia procede.';
    if (!motivo) e.motivo = 'Escolha o motivo.';
    if (just.trim().length < 10) e.just = 'Escreva a justificativa, com pelo menos 10 letras.';
    setErros(e);
    if (Object.keys(e).length) return;
    void enviar({ resultado, acao: resultado === 'procedente' ? acao : undefined, motivo, justificativa: just.trim(), versao: VERSAO_CASO_PROVISORIA });
  }

  return (
    <div className="mod-detalhe">
      <header className="mod-detalhe__topo">
        <p className="mod-codigo">Denúncia {curto(it.id)}</p>
        <h2 tabIndex={-1} id="mod-titulo">
          {ALVO[it.alvo_tipo] ?? it.alvo_tipo} denunciado: {it.motivo}
        </h2>
        <p className="mod-mudo">Enviada em {dataHoraBr(it.criada_em)}. Quem denunciou não aparece para a moderação.</p>
      </header>
      <section className="mod-bloco" aria-labelledby="mod-texto">
        <h3 id="mod-texto">O que foi escrito</h3>
        {d.texto ? <p className="mod-texto">{d.texto}</p> : <p className="mod-mudo">A pessoa não escreveu nada além do motivo.</p>}
        {it.alvo_tipo === 'anuncio' && (
          <p>
            <Link href={`/moderacao?aba=anuncios&caso=${it.alvo_id}`} className="botao botao--secundario botao--compacto">
              Ver o anúncio denunciado
            </Link>
          </p>
        )}
      </section>
      {it.alvo_tipo === 'conta' && (
        <section className="mod-bloco" aria-labelledby="mod-conta">
          <h3 id="mod-conta">Conta denunciada</h3>
          <PainelSancao contaId={it.alvo_id} nome="esta conta" ehAdmin={eu.papeis.includes('admin')} />
        </section>
      )}
      <Historico itens={d.historico} />
      <form
        className="mod-barra"
        noValidate
        aria-labelledby="mod-decisao"
        onSubmit={(e) => {
          e.preventDefault();
          decidir();
        }}
      >
        <h3 id="mod-decisao">Sua decisão</h3>
        <GrupoOpcoes legenda="A denúncia procede?" colunas={2} erro={erros.resultado}>
          <Opcao nome="den-res" valor="procedente" marcado={resultado === 'procedente'} aoMarcar={() => setResultado('procedente')}>
            Procede
          </Opcao>
          <Opcao nome="den-res" valor="improcedente" marcado={resultado === 'improcedente'} aoMarcar={() => setResultado('improcedente')}>
            Não procede
          </Opcao>
        </GrupoOpcoes>
        <div className="mod-linha">
          {resultado === 'procedente' && (
            <Selecao rotulo="O que fazer" value={acao} onChange={(e) => setAcao(e.target.value)}>
              {acoes.map(([v, r]) => (
                <option key={v} value={v}>
                  {r}
                </option>
              ))}
            </Selecao>
          )}
          <SelMotivo valor={motivo} aoMudar={setMotivo} erro={erros.motivo} />
        </div>
        <AreaTexto rotulo="Justificativa" ajuda="Fica no registro de auditoria." rows={2} value={just} onChange={(e) => setJust(e.target.value)} erro={erros.just} maxLength={1000} />
        <AvisoMod falha={falha} />
        <div className="acoes-linha">
          <Botao type="submit" carregando={enviando} textoCarregando="Registrando…">
            Registrar decisão
          </Botao>
        </div>
      </form>
    </div>
  );
}

export function CasoContestacao({ d, aoDecidir, aoConflito }: PropsCaso<DetalheContestacao>) {
  const c = d.item;
  const dec = d.decisao;
  const [resultado, setResultado] = useState<'procedente' | 'improcedente' | ''>('');
  const [motivo, setMotivo] = useState('');
  const [just, setJust] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const { enviando, falha, enviar } = useDecidir('POST /moderacao/contestacoes/:id/decisao', c.id, aoDecidir, aoConflito, 'Contestação decidida.');
  const voce = d.decisor_anterior_e_voce;

  function decidir() {
    const e: Record<string, string> = {};
    if (!resultado) e.resultado = 'Diga se a contestação procede.';
    if (!motivo) e.motivo = 'Escolha o motivo.';
    if (just.trim().length < 10) e.just = voce ? 'Escreva a nova justificativa, com pelo menos 10 letras.' : 'Escreva a justificativa, com pelo menos 10 letras.';
    setErros(e);
    if (Object.keys(e).length) return;
    void enviar({ resultado, acao: resultado === 'procedente' ? 'restaurar' : 'manter', motivo, justificativa: just.trim(), versao: VERSAO_CASO_PROVISORIA });
  }

  return (
    <div className="mod-detalhe">
      <header className="mod-detalhe__topo">
        <p className="mod-codigo">Contestação {curto(c.id)}</p>
        <h2 tabIndex={-1} id="mod-titulo">
          Contestação de {dec.tipo === 'recusa' ? 'uma recusa' : dec.tipo === 'remocao' ? 'uma remoção' : 'uma suspensão'}
        </h2>
        <p className="mod-mudo">Aberta em {dataHoraBr(c.criada_em)}.</p>
      </header>
      {voce && (
        <Aviso tom="aviso">
          Você tomou a decisão contestada. Se houver outro moderador disponível, ele precisa revisar. Se você for o único, a revisão só vale 24 horas depois da decisão e com uma nova justificativa.
        </Aviso>
      )}
      <section className="mod-bloco" aria-labelledby="mod-dec">
        <h3 id="mod-dec">Decisão contestada</h3>
        <dl className="mod-campos">
          <div>
            <dt>Sobre</dt>
            <dd>{dec.alvo_resumo}</dd>
          </div>
          <div>
            <dt>Motivo dado</dt>
            <dd>{dec.motivo}</dd>
          </div>
          <div>
            <dt>Decidida em</dt>
            <dd>{dataHoraBr(dec.em)}</dd>
          </div>
        </dl>
      </section>
      <section className="mod-bloco" aria-labelledby="mod-just">
        <h3 id="mod-just">O que a pessoa escreveu</h3>
        <p className="mod-texto">{c.texto}</p>
      </section>
      <Historico itens={d.historico} />
      <form
        className="mod-barra"
        noValidate
        aria-labelledby="mod-decisao"
        onSubmit={(e) => {
          e.preventDefault();
          decidir();
        }}
      >
        <h3 id="mod-decisao">Sua decisão</h3>
        <GrupoOpcoes legenda="A contestação procede?" colunas={2} erro={erros.resultado} ajuda={resultado === 'procedente' ? 'A decisão anterior é desfeita e o anúncio volta.' : undefined}>
          <Opcao nome="con-res" valor="procedente" marcado={resultado === 'procedente'} aoMarcar={() => setResultado('procedente')}>
            Procede
          </Opcao>
          <Opcao nome="con-res" valor="improcedente" marcado={resultado === 'improcedente'} aoMarcar={() => setResultado('improcedente')}>
            Não procede
          </Opcao>
        </GrupoOpcoes>
        <SelMotivo valor={motivo} aoMudar={setMotivo} erro={erros.motivo} />
        <AreaTexto rotulo={voce ? 'Nova justificativa' : 'Justificativa'} ajuda="Fica no registro de auditoria." rows={2} value={just} onChange={(e) => setJust(e.target.value)} erro={erros.just} maxLength={1000} />
        <AvisoMod falha={falha} />
        <div className="acoes-linha">
          <Botao type="submit" carregando={enviando} textoCarregando="Registrando…">
            Registrar decisão
          </Botao>
        </div>
      </form>
    </div>
  );
}
