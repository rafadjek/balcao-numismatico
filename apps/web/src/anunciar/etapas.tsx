import { useRef, type ChangeEvent, type ReactNode } from 'react';
import { AreaTexto } from '../ui/AreaTexto';
import { Campo } from '../ui/Campo';
import { Caixa } from '../ui/Caixa';
import { Icone } from '../ui/Icone';
import { GrupoOpcoes, Opcao } from '../ui/Opcoes';
import { Selecao } from '../ui/Selecao';
import { Aviso } from '../ui/Faixas';
import { TEXTO_MARCA_IA, marcadoIa, temMarcaIa, type AplicadosIa } from './ia';
import { ROTULO_CONSERVACAO } from '../anuncios/dados';
import { FOTOS_MAX } from './fotos';
import {
  CONSERVACOES,
  ETAPAS,
  ROTULO_CATEGORIA,
  detalhes,
  ehLote,
  fotoDe,
  nomePapel,
  resumoPreco,
  textoPrecoPorPeca,
  type Categoria,
  type Erros,
  type FotoForm,
  type Formulario,
  type Papel,
  type TipoCatalogo,
} from './regras';

const TIPOS_ACEITOS = 'image/jpeg,image/png,image/webp';
export const MAX_DETALHES = FOTOS_MAX - 2;

/** Progresso em texto ("Etapa 2 de 4") mais as quatro janelas redondas da cartela. */
export function Progresso({ etapa }: { etapa: number }) {
  return (
    <div className="progresso">
      <p className="progresso__texto" aria-live="polite">
        Etapa {etapa} de {ETAPAS.length}: {ETAPAS[etapa - 1]}
      </p>
      <ol className="etapas" aria-label="Etapas do anúncio">
        {ETAPAS.map((nome, i) => {
          const n = i + 1;
          const estado = n < etapa ? 'feita' : n === etapa ? 'atual' : 'futura';
          return (
            <li key={nome} className={`etapas__item etapas__item--${estado}`} aria-current={estado === 'atual' ? 'step' : undefined}>
              <span className="etapas__janela" aria-hidden="true">
                {estado === 'feita' ? <Icone nome="marcado" tamanho={18} /> : n}
              </span>
              <span className="etapas__nome">
                {nome}
                {estado === 'feita' && <span className="so-leitor"> (concluída)</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* ------------------------------------------------------------------ Etapa 1 */
function JanelaVazia() {
  return (
    <svg className="slot__vazio" viewBox="0 0 96 96" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true" focusable="false">
      <circle cx="48" cy="48" r="26" />
      <circle cx="48" cy="48" r="17" strokeDasharray="3 4" />
    </svg>
  );
}

interface PropsSlot {
  papel: Papel;
  titulo: string;
  obrigatoria?: boolean;
  foto?: FotoForm;
  erro?: string;
  aoEscolher: (papel: Papel, arq: File) => void;
  aoRemover: (chave: string) => void;
}

function SlotFoto({ papel, titulo, obrigatoria = false, foto, erro, aoEscolher, aoRemover }: PropsSlot) {
  const camera = useRef<HTMLInputElement>(null);
  const arquivo = useRef<HTMLInputElement>(null);
  const msg = foto?.estado === 'erro' ? foto.erro : erro;
  const ocupado = foto?.estado === 'preparando' || foto?.estado === 'enviando';

  function mudou(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) aoEscolher(papel, f);
  }

  return (
    <div className="slot" data-slot={papel} data-invalido={msg ? 'true' : undefined} tabIndex={msg ? -1 : undefined}>
      <div className={`slot__foto${foto?.url ? ' slot__foto--cheio' : ''}`}>
        {foto?.url ? <img src={foto.url} alt={`Prévia da foto: ${titulo.toLowerCase()}`} /> : <JanelaVazia />}
        {ocupado && (
          <span className="slot__estado" role="status">
            {foto?.estado === 'preparando' ? 'Reduzindo…' : 'Enviando…'}
          </span>
        )}
        {foto?.estado === 'ok' && (
          <span className="slot__pronta">
            <Icone nome="marcado" tamanho={16} />
            Enviada
          </span>
        )}
      </div>
      <p className="slot__titulo">
        {titulo}
        {obrigatoria && <span className="slot__obrig"> (obrigatória)</span>}
      </p>
      {msg && (
        <p className="campo__erro">
          <Icone nome="alertaCirculo" tamanho={20} />
          <span>{msg}</span>
        </p>
      )}
      <div className="slot__botoes">
        {papel !== 'detalhe' && (
          <>
            <button type="button" className="botao botao--secundario botao--compacto" onClick={() => camera.current?.click()}>
              <Icone nome="camera" tamanho={20} />
              {foto && foto.estado !== 'erro' ? 'Tirar outra' : 'Tirar foto'}
            </button>
            <button type="button" className="botao botao--secundario botao--compacto" onClick={() => arquivo.current?.click()}>
              <Icone nome="pasta" tamanho={20} />
              Da galeria
            </button>
          </>
        )}
        {foto && (
          <button type="button" className="botao-texto" onClick={() => aoRemover(foto.chave)}>
            Remover<span className="so-leitor"> foto: {titulo.toLowerCase()}</span>
          </button>
        )}
      </div>
      {papel !== 'detalhe' && (
        <>
          <input ref={camera} hidden type="file" accept={TIPOS_ACEITOS} capture="environment" data-slot={`${papel}-camera`} onChange={mudou} />
          <input ref={arquivo} hidden type="file" accept={TIPOS_ACEITOS} data-slot={`${papel}-arquivo`} onChange={mudou} />
        </>
      )}
    </div>
  );
}

interface PropsFotos {
  f: Formulario;
  erros: Erros;
  aoEscolher: (papel: Papel, arq: File) => void;
  aoRemover: (chave: string) => void;
  /** Bloco "Identificar pela foto" (M2), só depois que a frente terminou de subir. */
  ia?: ReactNode;
}

export function EtapaFotos({ f, erros, aoEscolher, aoRemover, ia }: PropsFotos) {
  const det = detalhes(f);
  const cheio = det.length >= MAX_DETALHES;
  return (
    <div className="formulario">
      <p>Comece pela frente e pelo verso da peça, sobre fundo liso e sem reflexo. As fotos são reduzidas no seu aparelho para enviar mais rápido, e o servidor confere de novo.</p>
      <div className="slots">
        <SlotFoto papel="anverso" titulo="Frente (anverso)" obrigatoria foto={fotoDe(f, 'anverso')} erro={erros['fotos.anverso']} aoEscolher={aoEscolher} aoRemover={aoRemover} />
        <SlotFoto papel="reverso" titulo="Verso (reverso)" obrigatoria foto={fotoDe(f, 'reverso')} erro={erros['fotos.reverso']} aoEscolher={aoEscolher} aoRemover={aoRemover} />
      </div>
      {ia}
      <section className="detalhes-fotos" aria-labelledby="det-titulo">
        <h3 id="det-titulo">
          Fotos de detalhe <span className="campo__opcional">(opcional, até {MAX_DETALHES})</span>
        </h3>
        <p className="campo__ajuda">Mostre a borda, a data, marcas de uso ou defeitos. Quem compra confia mais com mais fotos.</p>
        {det.length > 0 && (
          <ul className="slots slots--detalhes">
            {det.map((d, i) => (
              <li key={d.chave}>
                <SlotFoto papel="detalhe" titulo={`Detalhe ${i + 1}`} foto={d} aoEscolher={() => undefined} aoRemover={aoRemover} />
              </li>
            ))}
          </ul>
        )}
        {!cheio && (
          <SlotAdicionar aoEscolher={aoEscolher} />
        )}
        {cheio && <p className="campo__ajuda">Você chegou ao limite de 8 fotos.</p>}
      </section>
      {erros['fotos.geral'] && (
        <p className="campo__erro" data-invalido="true" tabIndex={-1}>
          <Icone nome="alertaCirculo" tamanho={20} />
          <span>{erros['fotos.geral']}</span>
        </p>
      )}
    </div>
  );
}

function SlotAdicionar({ aoEscolher }: { aoEscolher: (papel: Papel, arq: File) => void }) {
  const camera = useRef<HTMLInputElement>(null);
  const arquivo = useRef<HTMLInputElement>(null);
  function mudou(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) aoEscolher('detalhe', f);
  }
  return (
    <div className="slot-adicionar">
      <button type="button" className="botao botao--secundario botao--compacto" onClick={() => camera.current?.click()}>
        <Icone nome="camera" tamanho={20} />
        Tirar foto de detalhe
      </button>
      <button type="button" className="botao botao--secundario botao--compacto" onClick={() => arquivo.current?.click()}>
        <Icone nome="pasta" tamanho={20} />
        Da galeria
      </button>
      <input ref={camera} hidden type="file" accept={TIPOS_ACEITOS} capture="environment" data-slot="detalhe-camera" onChange={mudou} />
      <input ref={arquivo} hidden type="file" accept={TIPOS_ACEITOS} data-slot="detalhe-arquivo" onChange={mudou} />
    </div>
  );
}

/* ------------------------------------------------------------------ Etapa 2 */
interface PropsPeca {
  f: Formulario;
  erros: Erros;
  catalogo: TipoCatalogo[];
  set: (p: Partial<Formulario>) => void;
  /** Campos que vieram da IA: ficam marcados até a pessoa editar (A55). */
  aplicados?: AplicadosIa | null;
}

export function EtapaPeca({ f, erros, catalogo, set, aplicados = null }: PropsPeca) {
  const tipoAtual = catalogo.find((t) => t.tipo === f.tipo);
  const marca = (c: Parameters<typeof marcadoIa>[2]) => (aplicados && marcadoIa(f, aplicados, c) ? TEXTO_MARCA_IA : undefined);
  return (
    <div className="formulario">
      {aplicados && temMarcaIa(f, aplicados) && (
        <Aviso tom="info">Os campos marcados vieram da identificação por foto. Confira cada um: a IA pode errar. A marca some quando você edita o campo.</Aviso>
      )}
      <GrupoOpcoes legenda="Tipo da peça" erro={erros.tipo} colunas={2} marca={marca('tipo')}>
        {catalogo.map((t) => (
          <Opcao key={t.tipo} nome="tipo" valor={t.tipo} marcado={f.tipo === t.tipo} aoMarcar={(v) => set({ tipo: v as Formulario['tipo'], campos: f.tipo === v ? f.campos : {} })}>
            {t.rotulo}
          </Opcao>
        ))}
      </GrupoOpcoes>

      <GrupoOpcoes legenda="O que você está anunciando" ajuda="Lote de coleção reúne peças diferentes. Lote reúne várias peças parecidas." colunas={3}>
        {(Object.keys(ROTULO_CATEGORIA) as Categoria[]).map((c) => (
          <Opcao key={c} nome="categoria" valor={c} marcado={f.categoria === c} aoMarcar={(v) => set({ categoria: v as Categoria })}>
            {ROTULO_CATEGORIA[c]}
          </Opcao>
        ))}
      </GrupoOpcoes>

      <Campo
        rotulo="Título"
        name="titulo"
        autoComplete="off"
        maxLength={140}
        marca={marca('titulo')}
        value={f.titulo}
        onChange={(e) => set({ titulo: e.target.value })}
        erro={erros.titulo}
        ajuda="Tipo, país, valor ou tema, ano ou período, material. Exemplo: Moeda Brasil 1000 réis 1925 prata."
      />
      <AreaTexto rotulo="Descrição" name="descricao" rows={5} maxLength={2100} value={f.descricao} onChange={(e) => set({ descricao: e.target.value })} erro={erros.descricao} ajuda="Estado da peça, marcas de uso e o que aparece nas fotos. Não escreva telefone, e-mail nem link: o contato é pelo Balcão." />

      {ehLote(f.categoria) && (
        <Campo rotulo="Quantidade de peças no lote" name="quantidade" inputMode="numeric" autoComplete="off" value={f.quantidade} onChange={(e) => set({ quantidade: e.target.value })} erro={erros.quantidade} />
      )}

      {f.tipo && (
        <fieldset className="grupo grupo--dados">
          <legend className="campo__rotulo">Dados da peça</legend>
          <p className="campo__ajuda">Tudo o que você preenche aqui aparece no anúncio como "informado pelo vendedor".</p>
          {tipoAtual?.campos.map((c) => {
            const rotulo = `${c.rotulo}${c.unidade ? ` (${c.unidade})` : ''}`;
            const valor = f.campos[c.chave] ?? '';
            const mudar = (v: string) => set({ campos: { ...f.campos, [c.chave]: v } });
            const m = (['pais', 'periodo', 'denominacao', 'ano', 'material'] as const).find((k) => k === c.chave);
            const mc = m ? marca(m) : undefined;
            if (c.tipo === 'lista') {
              return (
                <Selecao key={c.chave} rotulo={`${rotulo}${c.obrigatorio ? '' : ' (opcional)'}`} marca={mc} name={c.chave} value={valor} onChange={(e) => mudar(e.target.value)} erro={erros[`campo.${c.chave}`]}>
                  <option value="">Escolha…</option>
                  {c.opcoes?.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </Selecao>
              );
            }
            return <Campo key={c.chave} rotulo={rotulo} opcional={!c.obrigatorio} marca={mc} name={c.chave} autoComplete="off" inputMode={c.tipo === 'numero' ? 'decimal' : undefined} value={valor} onChange={(e) => mudar(e.target.value)} erro={erros[`campo.${c.chave}`]} />;
          })}
          <Selecao rotulo="Conservação (opcional)" marca={marca('conservacao') ? 'Estimativa da IA, confira' : undefined} name="conservacao" value={f.conservacao} onChange={(e) => set({ conservacao: e.target.value })} ajuda="Escolha a que mais se aproxima. Quem compra vê pelas fotos.">
            <option value="">Não informar</option>
            {CONSERVACOES.map((c) => (
              <option key={c} value={c}>
                {ROTULO_CONSERVACAO[c]}
              </option>
            ))}
          </Selecao>
        </fieldset>
      )}

      <GrupoOpcoes legenda="A peça é uma réplica?" ajuda="Réplica é cópia ou reprodução. O anúncio leva a etiqueta Réplica, e isso precisa estar claro nas fotos e no texto." erro={erros.replica} colunas={2}>
        <Opcao nome="replica" valor="nao" marcado={f.replica === 'nao'} aoMarcar={() => set({ replica: 'nao' })}>
          Não, é original
        </Opcao>
        <Opcao nome="replica" valor="sim" marcado={f.replica === 'sim'} aoMarcar={() => set({ replica: 'sim' })}>
          Sim, é réplica
        </Opcao>
      </GrupoOpcoes>
    </div>
  );
}

/* ------------------------------------------------------------------ Etapa 3 */
interface PropsPreco {
  f: Formulario;
  erros: Erros;
  set: (p: Partial<Formulario>) => void;
}

export function EtapaPreco({ f, erros, set }: PropsPreco) {
  const porPeca = textoPrecoPorPeca(f);
  return (
    <div className="formulario">
      <GrupoOpcoes legenda="Preço" erro={erros.precoModo} colunas={2}>
        <Opcao nome="precoModo" valor="valor" marcado={f.precoModo === 'valor'} aoMarcar={() => set({ precoModo: 'valor' })}>
          Informar o valor
        </Opcao>
        <Opcao nome="precoModo" valor="combinar" marcado={f.precoModo === 'combinar'} aoMarcar={() => set({ precoModo: 'combinar' })}>
          A combinar
        </Opcao>
      </GrupoOpcoes>
      {f.precoModo === 'valor' && (
        <Campo
          rotulo={ehLote(f.categoria) ? 'Valor do lote inteiro, em reais (R$)' : 'Valor em reais (R$)'}
          name="preco"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          value={f.preco}
          onChange={(e) => set({ preco: e.target.value })}
          erro={erros.preco}
          ajuda="O valor mínimo é R$ 1,00. Use vírgula para os centavos."
        />
      )}
      {f.precoModo === 'combinar' && <p className="campo__ajuda">O anúncio aparece com "A combinar". Quem tiver interesse fala com você para acertar o valor.</p>}
      {porPeca && (
        <p className="preco-por-peca" role="status">
          <strong>Preço por peça:</strong> {porPeca}
        </p>
      )}
      <p className="campo__ajuda">O Balcão não recebe pagamento nem calcula frete. O pagamento e o envio são combinados direto entre você e o interessado.</p>
      <details className="dica">
        <summary>Dicas de guarda e envio</summary>
        <ul>
          <li>Nunca guarde em PVC: ele solta ácido e mancha a peça. Prefira Mylar ou PET, polipropileno, polietileno, acrílico ou cartão de pH neutro.</li>
          <li>Papel e selos ficam bem em envelope glassine ou em cartão pH neutro.</li>
          <li>No envio, use embalagem rígida ou anti-dobra, principalmente para cédulas e selos.</li>
          <li>Isto é uma dica de cuidado, não uma regra do Balcão.</li>
        </ul>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ Etapa 4 */
const PROIBIDOS_PADRAO = [
  'Cédula ou moeda falsificada apresentada como genuína.',
  'Réplica ou reprodução sem a marca "Réplica" no anúncio e na foto.',
  'Bem cultural ou arqueológico de origem duvidosa.',
  'Peça roubada ou sob disputa.',
  'Itens fora do tema, como armas e drogas.',
  'Anúncio que peça pagamento adiantado a terceiros.',
  'Dados pessoais no texto: telefone, e-mail ou link externo.',
];

interface PropsRevisar {
  f: Formulario;
  erros: Erros;
  catalogo: TipoCatalogo[];
  proibidos: string | null;
  set: (p: Partial<Formulario>) => void;
  irPara: (etapa: number) => void;
  /** A IA sugeriu campos para uma foto deste anúncio: a conferência é obrigatória (A55). */
  iaExigida?: boolean;
  conferidoIa?: boolean;
  aoConferir?: (v: boolean) => void;
}

function Bloco({ titulo, etapa, irPara, children }: { titulo: string; etapa: number; irPara: (e: number) => void; children: React.ReactNode }) {
  return (
    <section className="revisao__bloco">
      <div className="revisao__topo">
        <h3>{titulo}</h3>
        <button type="button" className="botao botao--secundario botao--compacto" onClick={() => irPara(etapa)}>
          Alterar<span className="so-leitor">: {titulo.toLowerCase()}</span>
        </button>
      </div>
      {children}
    </section>
  );
}

function Dado({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <div className="dado">
      <dt>{rotulo}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function EtapaRevisar({ f, erros, catalogo, proibidos, set, irPara, iaExigida = false, conferidoIa = false, aoConferir }: PropsRevisar) {
  const tipo = catalogo.find((t) => t.tipo === f.tipo);
  const porPeca = textoPrecoPorPeca(f);
  return (
    <div className="formulario">
      <p>Confira tudo antes de enviar. A moderação analisa o anúncio, e ele só aparece no site depois de aprovado.</p>
      <Bloco titulo="Fotos" etapa={1} irPara={irPara}>
        <ul className="revisao__fotos">
          {f.fotos.map((x) => (
            <li key={x.chave}>
              {x.url && <img src={x.url} alt={`${nomePapel(x.papel)} da peça`} />}
              <span>{nomePapel(x.papel)}</span>
            </li>
          ))}
        </ul>
      </Bloco>
      <Bloco titulo="Peça" etapa={2} irPara={irPara}>
        <dl className="dados">
          <Dado rotulo="Tipo">{tipo?.rotulo ?? 'Não informado'}</Dado>
          <Dado rotulo="Anúncio">{ROTULO_CATEGORIA[f.categoria]}{ehLote(f.categoria) ? `, ${f.quantidade} peças` : ''}</Dado>
          <Dado rotulo="Título">
            <span className="quebra">{f.titulo.trim()}</span>
          </Dado>
          <Dado rotulo="Descrição">
            <span className="quebra revisao__descricao">{f.descricao.trim()}</span>
          </Dado>
          {tipo?.campos.map((c) => {
            const v = (f.campos[c.chave] ?? '').trim();
            return v ? (
              <Dado key={c.chave} rotulo={c.rotulo}>
                <span className="quebra">{v}{c.unidade ? ` ${c.unidade}` : ''}</span>
              </Dado>
            ) : null;
          })}
          {f.conservacao && <Dado rotulo="Conservação">{ROTULO_CONSERVACAO[f.conservacao]}</Dado>}
          <Dado rotulo="Réplica">{f.replica === 'sim' ? 'Sim, é réplica' : f.replica === 'nao' ? 'Não' : 'Não informado'}</Dado>
        </dl>
      </Bloco>
      <Bloco titulo="Preço" etapa={3} irPara={irPara}>
        <dl className="dados">
          <Dado rotulo={ehLote(f.categoria) ? 'Valor do lote' : 'Valor'}>{resumoPreco(f)}</Dado>
          {porPeca && <Dado rotulo="Preço por peça">{porPeca}</Dado>}
        </dl>
      </Bloco>

      {iaExigida && (
        <fieldset className="grupo grupo--declaracao grupo--ia">
          <legend className="campo__rotulo">Identificação por foto</legend>
          <p className="campo__ajuda">A IA só sugere. Antes de enviar, confira na etapa Peça cada campo que ela preencheu: tipo, título, dados e conservação.</p>
          <Caixa name="conferencia_ia" checked={conferidoIa} onChange={(e) => aoConferir?.(e.target.checked)} erro={erros.conferencia_ia}>
            Conferi todos os campos sugeridos pela IA
          </Caixa>
        </fieldset>
      )}

      <fieldset className="grupo grupo--declaracao">
        <legend className="campo__rotulo">Declaração</legend>
        <details className="dica">
          <summary>Ver a lista de itens proibidos</summary>
          {proibidos ? (
            <p className="proibidos-texto">{proibidos}</p>
          ) : (
            <ul>
              {PROIBIDOS_PADRAO.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </details>
        <Caixa name="declaracao" checked={f.declaracao} onChange={(e) => set({ declaracao: e.target.checked })} erro={erros.declaracao}>
          Declaro que esta peça não é um item proibido e que as informações são verdadeiras. Se for réplica, está dito no anúncio.
        </Caixa>
      </fieldset>
    </div>
  );
}
