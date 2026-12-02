import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Campo } from '../ui/Campo';
import { AreaTexto } from '../ui/AreaTexto';
import { Selecao } from '../ui/Selecao';
import { GrupoOpcoes, Opcao } from '../ui/Opcoes';
import { dataBr, useEnvio, type Falha } from '../conta/comum';
import { AvisoMod, resultadoDe, type Sancao as SancaoT } from './base';
import { MOTIVOS, fimDaSuspensao } from './regras';

interface Props {
  contaId: string;
  nome: string;
  /** Banimento só admin; moderador não pune admin nem a si. */
  ehAdmin: boolean;
}

type Passo = { p: 'form' } | { p: 'confirmar'; tipo: 'suspensao' | 'banimento'; motivo: string; fim: string | null; dia: string } | { p: 'feita'; sancao: SancaoT; encerrada: boolean };

const amanha = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

/** Sanção de conta: suspender (motivo e prazo) ou banir (sem prazo), sempre com confirmação. */
export function PainelSancao({ contaId, nome, ehAdmin }: Props) {
  const [aberto, setAberto] = useState(false);
  const [tipo, setTipo] = useState<'suspensao' | 'banimento'>('suspensao');
  const [motivo, setMotivo] = useState('');
  const [dia, setDia] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [passo, setPasso] = useState<Passo>({ p: 'form' });
  const [falha, setFalha] = useState<Falha | null>(null);
  const [motivoFim, setMotivoFim] = useState('');
  const [erroFim, setErroFim] = useState('');
  const { enviando, executar } = useEnvio();

  function revisar() {
    const e: Record<string, string> = {};
    if (!motivo) e.motivo = 'Escolha o motivo da sanção.';
    let fim: string | null = null;
    if (tipo === 'suspensao') {
      if (!dia) e.dia = 'Informe até quando a suspensão vale.';
      else {
        fim = fimDaSuspensao(dia, Date.now());
        if (!fim) e.dia = 'Use uma data futura e válida.';
      }
    }
    setErros(e);
    if (Object.keys(e).length) return;
    setFalha(null);
    setPasso({ p: 'confirmar', tipo, motivo, fim, dia });
  }

  async function aplicar(p: Extract<Passo, { p: 'confirmar' }>) {
    const corpo = p.tipo === 'suspensao' ? { tipo: p.tipo, motivo: p.motivo, fim: p.fim } : { tipo: p.tipo, motivo: p.motivo };
    const r = await executar((api) => api.chamar<SancaoT>('POST /moderacao/contas/:id/sancoes', { params: { id: contaId }, corpo }));
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo !== 'cancelada') setFalha(resultadoDe(r.erro).falha);
      return;
    }
    setFalha(null);
    setPasso({ p: 'feita', sancao: r.dados, encerrada: false });
  }

  async function encerrar(s: SancaoT) {
    if (motivoFim.trim().length < 5) return setErroFim('Explique o motivo em pelo menos 5 letras.');
    setErroFim('');
    const r = await executar((api) => api.chamar<SancaoT>('POST /moderacao/sancoes/:id/encerrar', { params: { id: s.sancao_id }, corpo: { motivo: motivoFim.trim(), versao: s.versao } }));
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo !== 'cancelada') setFalha(resultadoDe(r.erro).falha);
      return;
    }
    setFalha(null);
    setPasso({ p: 'feita', sancao: r.dados, encerrada: true });
  }

  if (!aberto) {
    return (
      <button type="button" className="botao botao--secundario botao--compacto" onClick={() => setAberto(true)}>
        Sancionar a conta…
      </button>
    );
  }

  return (
    <section className="mod-sancao" aria-label={`Sanção da conta de ${nome}`}>
      <h3>Sanção da conta de {nome}</h3>
      {passo.p === 'form' && (
        <form
          className="mod-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            revisar();
          }}
        >
          <GrupoOpcoes legenda="Tipo" colunas={2} ajuda={ehAdmin ? undefined : 'O banimento é só do administrador.'}>
            <Opcao nome="sancao-tipo" valor="suspensao" marcado={tipo === 'suspensao'} aoMarcar={() => setTipo('suspensao')}>
              Suspender, com prazo
            </Opcao>
            {ehAdmin && (
              <Opcao nome="sancao-tipo" valor="banimento" marcado={tipo === 'banimento'} aoMarcar={() => setTipo('banimento')}>
                Banir, sem prazo
              </Opcao>
            )}
          </GrupoOpcoes>
          <Selecao rotulo="Motivo" value={motivo} onChange={(e) => setMotivo(e.target.value)} erro={erros.motivo}>
            <option value="">Escolha o motivo</option>
            {MOTIVOS.map(([v, r]) => (
              <option key={v} value={v}>
                {r}
              </option>
            ))}
          </Selecao>
          {tipo === 'suspensao' && <Campo rotulo="Suspensa até (inclusive)" type="date" min={amanha()} value={dia} onChange={(e) => setDia(e.target.value)} erro={erros.dia} ajuda="Vale até o fim desse dia, no horário de Brasília." />}
          <AvisoMod falha={falha} />
          <div className="acoes-linha">
            <Botao type="submit" variante="perigo">
              {tipo === 'suspensao' ? 'Revisar suspensão' : 'Revisar banimento'}
            </Botao>
            <button type="button" className="botao-texto" onClick={() => setAberto(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
      {passo.p === 'confirmar' && (
        <div className="mod-form" role="group" aria-label="Confirmação da sanção">
          <Aviso tom="aviso">
            {passo.tipo === 'suspensao'
              ? `Suspender ${nome} até ${dataBr(passo.fim ?? '')}? A conta perde o acesso às ações e todos os anúncios dela ficam pausados.`
              : `Banir ${nome}, sem prazo? A conta perde o acesso e todos os anúncios dela saem do ar.`}
          </Aviso>
          <AvisoMod falha={falha} />
          <div className="acoes-linha">
            <Botao variante="perigo" carregando={enviando} onClick={() => void aplicar(passo)}>
              {passo.tipo === 'suspensao' ? 'Suspender a conta' : 'Banir a conta'}
            </Botao>
            <button type="button" className="botao-texto" onClick={() => setPasso({ p: 'form' })}>
              Voltar
            </button>
          </div>
        </div>
      )}
      {passo.p === 'feita' && (
        <div className="mod-form">
          <Aviso tom="sucesso" viva>
            {passo.encerrada
              ? 'Sanção encerrada. A conta volta ao normal.'
              : passo.sancao.fim
                ? `Conta suspensa até ${dataBr(passo.sancao.fim)}. O motivo e o prazo aparecem para ela e para a moderação.`
                : 'Conta banida, sem prazo.'}
          </Aviso>
          {!passo.encerrada && (
            <>
              <AreaTexto rotulo="Encerrar esta sanção (opcional)" ajuda="Foi um engano ou a pessoa já se explicou? Escreva o motivo para registrar." rows={2} value={motivoFim} onChange={(e) => setMotivoFim(e.target.value)} erro={erroFim} />
              <AvisoMod falha={falha} />
              <div className="acoes-linha">
                <Botao variante="secundario" carregando={enviando} onClick={() => void encerrar(passo.sancao)}>
                  Encerrar a sanção
                </Botao>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
