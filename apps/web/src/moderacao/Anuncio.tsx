import { useState } from 'react';
import { Aviso } from '../ui/Faixas';
import { Botao } from '../ui/Botao';
import { Caixa } from '../ui/Caixa';
import { AreaTexto } from '../ui/AreaTexto';
import { Selecao } from '../ui/Selecao';
import { EtiquetaPreco, EtiquetaReplica, EtiquetaTipo } from '../ui/Etiqueta';
import { dataHoraBr, useEnvio, type Falha } from '../conta/comum';
import { AvisoMod, resultadoDe, type Decisao, type DetalheAnuncio } from './base';
import { PainelSancao } from './Sancao';
import { ITENS_CHECKLIST, MOTIVOS, PAUSAS_BLOQUEANTES, PAUSAS_CONFIRMAVEIS, TEXTO_PAUSA, type ChaveChecklist } from './regras';
import { ROTULO_CAMPO } from '../anuncios/dados';
import type { PropsCaso } from './Casos';
import { Icone } from '../ui/Icone';
import { ROTULO_CAMPO_IA } from '../anunciar/ia';

/** Canal pelo qual o anúncio foi criado. */
const ORIGEM: Record<string, string> = { web: 'Site', ia: 'Assistente de IA', robo: 'Robô do WhatsApp' };
const CATEGORIA: Record<string, string> = { peca_avulsa: 'Peça avulsa', lote_colecao: 'Lote de coleção', lote: 'Lote' };
const PAPEL_FOTO: Record<string, string> = { anverso: 'Frente', reverso: 'Verso', detalhe: 'Detalhe' };
const ESTADO: Record<string, string> = { rascunho: 'rascunho', pendente: 'em análise', ativo: 'ativo', recusado: 'recusado', pausado: 'pausado', vendido: 'vendido', removido: 'removido' };
const VAZIO = { fotos: false, texto: false, itens_proibidos: false, replica: false, sem_contato: false } satisfies Record<ChaveChecklist, boolean>;

const rotuloCampo = (k: string) => ROTULO_CAMPO[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ');

export function CasoAnuncio({ d, eu, aoDecidir, aoConflito, aoRecarregar }: PropsCaso<DetalheAnuncio> & { aoRecarregar: (mensagem: string) => void }) {
  const a = d.anuncio;
  const [foto, setFoto] = useState(0);
  const [lista, setLista] = useState<Record<ChaveChecklist, boolean>>(VAZIO);
  const [confirmaPausa, setConfirmaPausa] = useState(false);
  const [recusando, setRecusando] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [nota, setNota] = useState('');
  const [erroMotivo, setErroMotivo] = useState('');
  const [falha, setFalha] = useState<Falha | null>(null);
  const { enviando, executar } = useEnvio();

  const proprio = d.dono.id === eu.conta.id;
  const origens = a.pausas_abertas.map((p) => p.origem);
  const bloqueada = origens.some((o) => PAUSAS_BLOQUEANTES.includes(o));
  const confirmaveis = origens.filter((o) => PAUSAS_CONFIRMAVEIS.includes(o));
  const completo = ITENS_CHECKLIST.every(([k]) => lista[k]);

  let semAprovar = '';
  if (proprio) semAprovar = 'Este anúncio é seu. Outro moderador precisa decidir.';
  else if (a.estado !== 'pendente') semAprovar = `Este anúncio está ${ESTADO[a.estado]}, não em análise.`;
  else if (bloqueada) semAprovar = 'A conta está suspensa ou pediu a exclusão. Não dá para aprovar agora.';
  else if (!completo) semAprovar = 'Marque os cinco itens da lista.';
  else if (confirmaveis.length && !confirmaPausa) semAprovar = 'Confirme que quer encerrar a pausa ao aprovar.';
  const semRecusar = proprio ? 'Este anúncio é seu. Outro moderador precisa decidir.' : a.estado !== 'pendente' ? `Este anúncio está ${ESTADO[a.estado]}, não em análise.` : '';

  async function enviar(corpo: Record<string, unknown>, ok: string) {
    setFalha(null);
    const r = await executar((api) => api.chamar<Decisao>('POST /moderacao/anuncios/:id/decisao', { params: { id: a.id }, corpo }));
    if (!r) return;
    if (!r.ok) {
      if (r.erro.tipo === 'cancelada') return;
      const res = resultadoDe(r.erro);
      // Releitura: o aviso fica só no topo da página (a falha local duplicava o texto até o caso remontar,
      // e para sempre quando a versão não mudava).
      if (res.texto?.recarregar) return aoRecarregar(res.texto.mensagem);
      setFalha(res.falha);
      if (res.texto?.fila) aoConflito(true);
      return;
    }
    aoDecidir(ok);
  }

  function aprovar() {
    void enviar({ acao: 'aprovar', versao: a.versao, checklist: lista, ...(confirmaveis.length ? { encerrar_pausas: true } : {}) }, `Anúncio ${a.codigo ?? ''} aprovado. Já aparece no site.`.replace('  ', ' '));
  }
  function recusar() {
    if (!motivo) return setErroMotivo('Escolha o motivo da recusa.');
    setErroMotivo('');
    void enviar({ acao: 'recusar', motivo, versao: a.versao, ...(nota.trim() ? { nota: nota.trim() } : {}) }, 'Anúncio recusado. O vendedor vê o motivo.');
  }

  const principal = a.fotos[foto] ?? a.fotos[0];

  return (
    <div className="mod-detalhe">
      <header className="mod-detalhe__topo">
        <p className="mod-codigo">{a.codigo ?? 'Sem código'} · versão {a.versao}</p>
        <h2 tabIndex={-1} id="mod-titulo">
          {a.titulo}
        </h2>
        <p className="mod-etiquetas">
          <EtiquetaTipo tipo={a.tipo} />
          <EtiquetaPreco centavos={a.preco_centavos} />
          {a.replica && <EtiquetaReplica />}
        </p>
      </header>

      {origens.length > 0 && (
        <Aviso tom="aviso">
          Pausas abertas: {origens.map((o) => TEXTO_PAUSA[o] ?? o).join(', ')}.{' '}
          {bloqueada ? 'Suspensão e exclusão sempre bloqueiam a aprovação.' : 'Para aprovar, você confirma o encerramento delas.'}
        </Aviso>
      )}
      {d.fotos_em_outras_contas.length > 0 && (
        <Aviso tom="aviso">
          Foto igual em anúncio de outra conta: {d.fotos_em_outras_contas.join(', ')}. Confira se a foto é do vendedor antes de aprovar.
        </Aviso>
      )}
      {a.decisao_recente && (
        <Aviso tom="info">
          Última decisão: {a.decisao_recente.tipo === 'recusa' ? 'recusa' : 'remoção'} em {dataHoraBr(a.decisao_recente.em)}. Motivo: {a.decisao_recente.motivo}
        </Aviso>
      )}

      <div className="mod-corpo">
        <section className="mod-fotos" aria-labelledby="mod-fotos-t">
          <h3 id="mod-fotos-t" className="so-leitor">
            Fotos
          </h3>
          {principal ? (
            <figure className="mod-foto">
              <img src={principal.url_privada} alt={principal.alt} width={principal.largura} height={principal.altura} />
              <figcaption>
                {PAPEL_FOTO[principal.papel] ?? principal.papel}: {principal.alt}
              </figcaption>
            </figure>
          ) : (
            <p className="mod-mudo">Este anúncio não tem fotos.</p>
          )}
          {a.fotos.length > 1 && (
            <ul className="mod-miniaturas" aria-label="Escolher a foto">
              {a.fotos.map((f, i) => (
                <li key={f.id}>
                  <button type="button" className="mod-miniatura" aria-pressed={i === foto} onClick={() => setFoto(i)} aria-label={`${PAPEL_FOTO[f.papel] ?? f.papel}, foto ${i + 1} de ${a.fotos.length}`}>
                    <img src={f.url_privada} alt="" width={f.largura} height={f.altura} />
                    <span>{PAPEL_FOTO[f.papel] ?? f.papel}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="mod-info">
          <section className="mod-bloco" aria-labelledby="mod-campos-t">
            <h3 id="mod-campos-t">Dados da peça</h3>
            <dl className="mod-campos">
              <div>
                <dt>Origem do anúncio</dt>
                <dd>{ORIGEM[d.origem] ?? d.origem}</dd>
              </div>
              <div>
                <dt>Categoria</dt>
                <dd>{CATEGORIA[a.categoria] ?? a.categoria}</dd>
              </div>
              <div>
                <dt>Quantidade</dt>
                <dd>{a.quantidade}</dd>
              </div>
              {Object.entries(a.campos_dominio).map(([k, v]) => (
                <div key={k}>
                  <dt>{rotuloCampo(k)}</dt>
                  <dd>{String(v)}</dd>
                </div>
              ))}
            </dl>
            <p className="mod-texto">{a.descricao}</p>
          </section>

          {d.ia && (
            <section className="mod-bloco" aria-labelledby="mod-ia-t">
              <h3 id="mod-ia-t">Sugestões da IA</h3>
              <p className="mod-mudo">
                O vendedor usou a identificação por foto e marcou que conferiu os campos em {dataHoraBr(d.ia.conferido_em)}. A IA só sugere: confira a peça pelas fotos.
              </p>
              {d.ia.campos.length === 0 ? (
                <p className="mod-mudo">Nenhum campo sugerido ficou no anúncio.</p>
              ) : (
                <table className="mod-ia">
                  <thead>
                    <tr>
                      <th scope="col">Campo</th>
                      <th scope="col">Sugerido pela IA</th>
                      <th scope="col">Vendedor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.ia.campos.map((c) => (
                      <tr key={c.campo}>
                        <th scope="row">{ROTULO_CAMPO_IA[c.campo]}</th>
                        <td className="quebra">{c.sugerido}</td>
                        <td>
                          <span className={`mod-ia__sit${c.alterado ? ' mod-ia__sit--alterado' : ''}`}>
                            <Icone nome={c.alterado ? 'lapis' : 'marcado'} tamanho={18} />
                            {c.alterado ? 'Alterado pelo vendedor' : 'Mantido'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          <section className="mod-bloco" aria-labelledby="mod-dono-t">
            <h3 id="mod-dono-t">Conta do vendedor</h3>
            <p className="mod-dono">
              <span><strong>{d.dono.nome}</strong>, {d.dono.uf}</span>
              {d.dono.conta_nova && <span className="mod-selo">Conta nova</span>}
            </p>
            <p className="mod-mudo">Anúncio criado em {dataHoraBr(a.criado_em)}.</p>
            {d.historico.length === 0 ? (
              <p className="mod-mudo">Nenhum registro anterior nesta conta.</p>
            ) : (
              <ol className="mod-historico" aria-label="Histórico da conta">
                {d.historico.map((h) => (
                  <li key={`${h.em}-${h.tipo}-${h.resumo}`}>
                    <time dateTime={h.em}>{dataHoraBr(h.em)}</time>
                    <span>{h.resumo}</span>
                  </li>
                ))}
              </ol>
            )}
            {d.historico_preco.length > 1 && (
              <p className="mod-mudo">
                Preços anteriores: {d.historico_preco.map((p) => (p.preco_centavos === null ? 'a combinar' : `R$ ${(p.preco_centavos / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`)).join(' → ')}
              </p>
            )}
            {proprio ? <p className="mod-mudo">Esta é a sua conta: outro moderador precisa tratar dela.</p> : <PainelSancao contaId={d.dono.id} nome={d.dono.nome} ehAdmin={eu.papeis.includes('admin')} />}
          </section>
        </div>
      </div>

      <form
        className="mod-barra"
        noValidate
        aria-labelledby="mod-decisao"
        onSubmit={(e) => {
          e.preventDefault();
        }}
      >
        <h3 id="mod-decisao" className="so-leitor">
          Decisão
        </h3>
        <div className="mod-barra__grade">
          <div className="mod-barra__campos">
            {!recusando ? (
              <>
        <fieldset className="mod-checklist">
          <legend>Antes de aprovar, confira</legend>
          <div className="mod-checklist__grade">
            {ITENS_CHECKLIST.map(([k, r]) => (
              <Caixa key={k} checked={lista[k]} onChange={(e) => setLista({ ...lista, [k]: e.target.checked })}>
                {r}
              </Caixa>
            ))}
          </div>
        </fieldset>
        {confirmaveis.length > 0 && !bloqueada && (
          <Caixa checked={confirmaPausa} onChange={(e) => setConfirmaPausa(e.target.checked)}>
            Encerrar a pausa ({confirmaveis.map((o) => TEXTO_PAUSA[o]?.toLowerCase()).join(' e ')}) ao aprovar
          </Caixa>
        )}
              </>
            ) : (
              <>
        {(
          <div className="mod-recusa">
            <Selecao rotulo="Motivo da recusa" value={motivo} onChange={(e) => setMotivo(e.target.value)} erro={erroMotivo}>
              <option value="">Escolha o motivo</option>
              {MOTIVOS.map(([v, r]) => (
                <option key={v} value={v}>
                  {r}
                </option>
              ))}
            </Selecao>
            <AreaTexto rotulo="Nota para o vendedor" opcional rows={2} value={nota} onChange={(e) => setNota(e.target.value)} maxLength={1000} ajuda="O vendedor lê o motivo e esta nota." />
          </div>
        )}
              </>
            )}
          </div>
        <div className="mod-acoes">
          {!recusando ? (
            <>
              <Botao cheio carregando={enviando} textoCarregando="Aprovando…" motivoDesabilitado={semAprovar || undefined} onClick={aprovar}>
                Aprovar
              </Botao>
              <Botao cheio variante="perigo" motivoDesabilitado={semRecusar || undefined} onClick={() => setRecusando(true)}>
                Recusar…
              </Botao>
            </>
          ) : (
            <>
              <Botao cheio variante="perigo" carregando={enviando} textoCarregando="Recusando…" onClick={recusar}>
                Confirmar recusa
              </Botao>
              <button type="button" className="botao-texto" onClick={() => setRecusando(false)}>
                Voltar
              </button>
            </>
          )}
        </div>
        </div>
        <AvisoMod falha={falha} />
      </form>
    </div>
  );
}
