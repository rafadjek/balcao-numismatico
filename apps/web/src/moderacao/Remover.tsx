import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Selecao } from '../ui/Selecao';
import { useEnvio, useSessao } from '../conta/comum';
import { resultadoDe, type Decisao, type DetalheAnuncio } from './base';
import { MOTIVOS, type MotivoId } from './regras';

/**
 * Remover o anúncio pela própria página dele (07/12/2026, pedido do Rafael). Aparece para o dono (mesma ação "remover" de Meus
 * anúncios, sem motivo) e para moderador/admin no anúncio de outra pessoa (decisão "remover" da moderação: o servidor confere o
 * papel, registra quem decidiu e o motivo e avisa o vendedor). O anúncio sai do site na hora; a página do Facebook retira o post
 * no próximo minuto (o agendador concilia: só anúncio ativo fica lá).
 */
export function RemoverModeracao({ anuncioId, donoId, onRemovido }: { anuncioId: string; donoId: string; onRemovido?: () => void }) {
  const { estado } = useSessao();
  const { enviando, executar } = useEnvio();
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState<MotivoId>('outro');
  const [erro, setErro] = useState<string | null>(null);
  const [feito, setFeito] = useState(false);

  if (estado.fase !== 'pronta' || estado.sessao.visitante) return null;
  const s = estado.sessao;
  const dono = s.conta.id === donoId;
  if (!dono && !(s.papeis.includes('moderador') || s.papeis.includes('admin'))) return null;

  async function remover() {
    setErro(null);
    // A versão atual vem de Meus anúncios (dono) ou da ficha da moderação (a página pública não a traz); a decisão confere se nada mudou no meio.
    const r = await executar(async (api) => {
      if (dono) {
        const m = await api.chamar<{ versao: number }>('GET /meus-anuncios/:id', { params: { id: anuncioId } });
        if (!m.ok) return m;
        return api.chamar('POST /meus-anuncios/:id/acoes', { params: { id: anuncioId }, corpo: { acao: 'remover', versao: m.dados.versao } });
      }
      const d = await api.chamar<{ tipo: 'anuncios'; anuncio: DetalheAnuncio['anuncio'] }>('GET /moderacao/:tipo/:id', { params: { tipo: 'anuncios', id: anuncioId } });
      if (!d.ok) return d;
      return api.chamar<Decisao>('POST /moderacao/anuncios/:id/decisao', { params: { id: anuncioId }, corpo: { acao: 'remover', motivo, versao: d.dados.anuncio.versao } });
    });
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo === 'cancelada') return;
      setErro(resultadoDe(r.erro).falha?.mensagem ?? 'Não deu para remover agora. Tente de novo.');
      return;
    }
    setFeito(true);
    onRemovido?.();
  }

  if (feito) {
    return (
      <Aviso tom="sucesso" viva>
        Anúncio removido. Ele já saiu do site e sai da página do Facebook em até 1 minuto.{dono ? '' : ' O vendedor recebe o aviso com o motivo.'}
      </Aviso>
    );
  }
  return (
    <section className="remover-mod" aria-label={dono ? 'Remover anúncio' : 'Moderação'}>
      {!aberto ? (
        <Botao variante="perigo" cheio onClick={() => setAberto(true)}>
          {dono ? 'Remover anúncio' : 'Remover anúncio (moderação)'}
        </Botao>
      ) : (
        <div className="formulario">
          <p>
            <strong>Remover este anúncio?</strong>{' '}
            {dono ? 'Ele sai do site e do Facebook. Não dá para desfazer.' : 'Ele sai do site e do Facebook, e o vendedor é avisado com o motivo.'}
          </p>
          {!dono && (
            <Selecao rotulo="Motivo" name="motivo" value={motivo} onChange={(e) => setMotivo(e.target.value as MotivoId)}>
              {MOTIVOS.map(([v, rotulo]) => (
                <option key={v} value={v}>
                  {rotulo}
                </option>
              ))}
            </Selecao>
          )}
          {erro && (
            <Aviso tom="erro" viva>
              {erro}
            </Aviso>
          )}
          <div className="acoes-linha">
            <Botao variante="perigo" onClick={() => void remover()} carregando={enviando} textoCarregando="Removendo…">
              Sim, remover
            </Botao>
            <Botao variante="secundario" onClick={() => setAberto(false)}>
              Cancelar
            </Botao>
          </div>
        </div>
      )}
    </section>
  );
}
