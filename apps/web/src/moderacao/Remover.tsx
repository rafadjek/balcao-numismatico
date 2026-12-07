import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Selecao } from '../ui/Selecao';
import { useEnvio, useSessao } from '../conta/comum';
import { resultadoDe, type Decisao, type DetalheAnuncio } from './base';
import { MOTIVOS, type MotivoId } from './regras';

/**
 * Remover um anúncio de qualquer pessoa pela própria página do anúncio (07/12/2026, pedido do Rafael). Só aparece para moderador
 * ou admin, e não no anúncio da própria conta (esse se remove em Meus anúncios). É a mesma decisão "remover" da moderação:
 * o servidor confere o papel, registra quem decidiu e o motivo, avisa o vendedor e o anúncio sai do site na hora; a página do
 * Facebook retira o post no próximo minuto (o agendador concilia).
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
  if (!(s.papeis.includes('moderador') || s.papeis.includes('admin')) || s.conta.id === donoId) return null;

  async function remover() {
    setErro(null);
    // A versão atual vem da ficha da moderação (a página pública não a traz); a decisão confere se nada mudou no meio.
    const r = await executar(async (api) => {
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
        Anúncio removido. Ele já saiu do site e sai da página do Facebook em até 1 minuto. O vendedor recebe o aviso com o motivo.
      </Aviso>
    );
  }
  return (
    <section className="remover-mod" aria-label="Moderação">
      {!aberto ? (
        <Botao variante="perigo" cheio onClick={() => setAberto(true)}>
          Remover anúncio (moderação)
        </Botao>
      ) : (
        <div className="formulario">
          <p>
            <strong>Remover este anúncio?</strong> Ele sai do site e do Facebook, e o vendedor é avisado com o motivo.
          </p>
          <Selecao rotulo="Motivo" name="motivo" value={motivo} onChange={(e) => setMotivo(e.target.value as MotivoId)}>
            {MOTIVOS.map(([v, rotulo]) => (
              <option key={v} value={v}>
                {rotulo}
              </option>
            ))}
          </Selecao>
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
