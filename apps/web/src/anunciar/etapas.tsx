import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { AreaTexto } from '../ui/AreaTexto';
import { Campo } from '../ui/Campo';
import { Caixa } from '../ui/Caixa';
import { Icone } from '../ui/Icone';
import { formatarFaixa } from '@balcao/shared/formatos';
import { useCargaPublica } from '../anuncios/dados';
import { FOTOS_MAX } from './fotos';
import {
  ETAPAS,
  ROTULO_CATEGORIA,
  ehLote,
  consultaDeMercado,
  resumoPreco,
  textoPrecoPorPeca,
  tipoFinal,
  type Erros,
  type FotoForm,
  type Formulario,
  type TipoCatalogo,
} from './regras';

const TIPOS_ACEITOS = 'image/jpeg,image/png,image/webp';

/** Progresso em texto ("Etapa 2 de 3") mais as janelas redondas da cartela. */
export function Progresso({ etapa }: { etapa: number }) {
  return (
    <div className="progresso">
      <p className="progresso__texto so-leitor" aria-live="polite">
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

/* ------------------------------------------------------------------ Etapa 1: fotos */
function FotoNumerada({ foto, n, aoRemover }: { foto: FotoForm; n: number; aoRemover: (chave: string) => void }) {
  const ocupado = foto.estado === 'preparando' || foto.estado === 'enviando';
  return (
    <li className={`foto-n${foto.estado === 'erro' ? ' foto-n--erro' : ''}`} data-foto={n} data-estado={foto.estado}>
      <div className="foto-n__quadro">
        {foto.url ? <img src={foto.url} alt={`Foto ${n}`} /> : <Icone nome="semFoto" tamanho={32} />}
        <span className="foto-n__numero" aria-hidden="true">{n}</span>
        {ocupado && (
          <span className="foto-n__estado" role="status">
            {foto.estado === 'preparando' ? 'Reduzindo…' : 'Enviando…'}
          </span>
        )}
        <button type="button" className="foto-n__remover" onClick={() => aoRemover(foto.chave)} aria-label={`Remover a foto ${n}`}>
          <Icone nome="fechar" tamanho={18} />
        </button>
      </div>
      {foto.estado === 'erro' && (
        <p className="campo__erro foto-n__erro">
          <Icone nome="alertaCirculo" tamanho={18} />
          <span>{foto.erro}</span>
        </p>
      )}
    </li>
  );
}

interface PropsFotos {
  f: Formulario;
  erros: Erros;
  aoAdicionar: (arqs: File[]) => void;
  aoRemover: (chave: string) => void;
  /** Bloco "Identificar pela foto" (M2), depois que a foto 1 subiu. */
  ia?: ReactNode;
  /** Lista dos dados da peça, com edição na própria linha. */
  dados: ReactNode;
}

export function EtapaFotos({ f, erros, aoAdicionar, aoRemover, ia, dados }: PropsFotos) {
  const entrada = useRef<HTMLInputElement>(null);
  const cheio = f.fotos.length >= FOTOS_MAX;
  function mudou(e: ChangeEvent<HTMLInputElement>) {
    const arqs = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (arqs.length) aoAdicionar(arqs);
  }
  return (
    <div className="formulario">
      <section className="fotos-anuncio" aria-label="Fotos" data-invalido={erros['fotos.geral'] ? 'true' : undefined} tabIndex={erros['fotos.geral'] ? -1 : undefined}>
        <ol className="fotos-grade">
          {f.fotos.map((x, i) => (
            <FotoNumerada key={x.chave} foto={x} n={i + 1} aoRemover={aoRemover} />
          ))}
          {!cheio && (
            <li>
              <button type="button" className="foto-mais" onClick={() => entrada.current?.click()}>
                <Icone nome="camera" tamanho={28} />
                <span>{f.fotos.length ? 'Mais fotos' : 'Adicionar fotos'}</span>
              </button>
            </li>
          )}
        </ol>
        <input ref={entrada} hidden type="file" multiple accept={TIPOS_ACEITOS} data-slot="fotos" onChange={mudou} />
        <p className="campo__ajuda">{cheio ? `Limite de ${FOTOS_MAX} fotos.` : `De 1 a ${FOTOS_MAX} fotos. A foto 1 é a capa.`}</p>
        {erros['fotos.geral'] && (
          <p className="campo__erro">
            <Icone nome="alertaCirculo" tamanho={20} />
            <span>{erros['fotos.geral']}</span>
          </p>
        )}
      </section>
      {ia}
      {dados}
    </div>
  );
}

/* ------------------------------------------------------------------ Dados da peça (edição na linha) */
interface PropsLinha {
  rotulo: string;
  valor: string;
  erro?: string;
  /** Linha vazia abre já em edição. */
  vazio: boolean;
  editor: ReactNode;
}

function LinhaDado({ rotulo, valor, erro, vazio, editor }: PropsLinha) {
  // Vazia abre em edição e continua aberta enquanto a pessoa digita; fecha no ✓, no Enter ou no Escape.
  const [aberta, setAberta] = useState(vazio);
  const [focar, setFocar] = useState(false);
  const caixa = useRef<HTMLDivElement>(null);
  const lapis = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (vazio) setAberta(true);
  }, [vazio]);
  const editando = aberta || vazio || Boolean(erro);
  useEffect(() => {
    if (!focar) return;
    caixa.current?.querySelector<HTMLElement>('input, select')?.focus();
    setFocar(false);
  }, [focar]);
  const fechar = () => {
    setAberta(false);
    requestAnimationFrame(() => lapis.current?.focus());
  };
  const tecla = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter confirma só esta linha (não envia o formulário); Escape também fecha.
    if ((e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') || e.key === 'Escape') {
      e.preventDefault();
      if (!vazio) fechar();
    }
  };
  if (!editando) {
    return (
      <div className="dado-linha">
        <div className="dado-linha__texto">
          <span className="dado-linha__rotulo">{rotulo}</span>
          <span className="dado-linha__valor">{valor}</span>
        </div>
        <button ref={lapis} type="button" className="dado-linha__lapis" onClick={() => {
            setAberta(true);
            setFocar(true);
          }} aria-label={`Editar ${rotulo.toLowerCase()}`}>
          <Icone nome="lapis" tamanho={20} />
        </button>
      </div>
    );
  }
  return (
    <div className="dado-linha dado-linha--editando" ref={caixa} onKeyDown={tecla}>
      <div className="dado-linha__editor">{editor}</div>
      {!vazio && (
        <button type="button" className="dado-linha__ok" onClick={fechar} aria-label={`Concluir ${rotulo.toLowerCase()}`}>
          <Icone nome="certo" tamanho={20} />
        </button>
      )}
    </div>
  );
}

/**
 * Dados da peça: só o título (07/12/2026, pedido do Rafael). Tipo, país, denominação e os outros dados não são mais perguntados:
 * a IA os preenche por baixo quando reconhece a peça (e eles entram na descrição sugerida); sem ela, o tipo sai do título.
 * `rodada` muda quando a IA preenche: a linha remonta fechada, mostrando o valor com o lápis ao lado.
 */
export function DadosPeca({ f, erros, set, rodada = 0 }: { f: Formulario; erros: Erros; catalogo?: TipoCatalogo[]; set: (p: Partial<Formulario>) => void; rodada?: number }) {
  return (
    <section className="dados-peca" aria-labelledby="dados-titulo" key={rodada}>
      <h3 id="dados-titulo">Dados da peça</h3>
      <LinhaDado
        rotulo="Título"
        valor={f.titulo}
        vazio={!f.titulo.trim()}
        erro={erros.titulo}
        editor={<Campo rotulo="Título" name="titulo" autoComplete="off" maxLength={140} placeholder="Ex.: 1000 réis 1925 prata" value={f.titulo} onChange={(e) => set({ titulo: e.target.value })} erro={erros.titulo} />}
      />
    </section>
  );
}

/** Faixa de mercado da peça (0510), só quando há referência: peça avulsa do Brasil com denominação, ano e conservação. */
function FaixaDaPeca({ f }: { f: Formulario }) {
  const q = consultaDeMercado(f);
  const { estado } = useCargaPublica<{ estimativa: { baixo_centavos: number; alto_centavos: number | null } | null }>(q ? JSON.stringify(q) : null, (api, sinal) =>
    api.chamar('GET /referencias-preco', { query: q ?? {}, sinal }),
  );
  if (!q || estado.fase !== 'ok' || !estado.dados.estimativa) return null;
  const e = estado.dados.estimativa;
  return (
    <p className="preco-por-peca faixa-mercado" role="status">
      <Icone nome="termometro" tamanho={20} />
      <span>
        <strong>Mercado:</strong> <span className="medida">{formatarFaixa(e.baixo_centavos, e.alto_centavos)}</span> <small>estimativa, {q.conservacao}</small>
      </span>
    </p>
  );
}

/* ------------------------------------------------------------------ Etapa 2: descrição e preço */
export function EtapaDescricaoPreco({ f, erros, set }: { f: Formulario; erros: Erros; set: (p: Partial<Formulario>) => void }) {
  const porPeca = textoPrecoPorPeca(f);
  const combinar = f.precoModo === 'combinar';
  return (
    <div className="formulario">
      <AreaTexto rotulo="Descrição" name="descricao" rows={5} maxLength={2100} placeholder="Estado da peça, marcas de uso, detalhes." value={f.descricao} onChange={(e) => set({ descricao: e.target.value })} erro={erros.descricao} />
      <div className="preco-linha">
        <Campo
          rotulo={ehLote(f.categoria) ? 'Preço do lote (R$)' : 'Preço (R$)'}
          name="preco"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          disabled={combinar}
          value={combinar ? '' : f.preco}
          onChange={(e) => set({ preco: e.target.value, precoModo: 'valor' })}
          erro={erros.preco ?? erros.precoModo}
        />
        <Caixa name="combinar" checked={combinar} onChange={(e) => set({ precoModo: e.target.checked ? 'combinar' : 'valor' })}>
          A combinar
        </Caixa>
      </div>
      <FaixaDaPeca f={f} />
      {porPeca && (
        <p className="preco-por-peca" role="status">
          <strong>Por peça:</strong> {porPeca}
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Etapa 3: publicar */
interface PropsPublicar {
  f: Formulario;
  erros: Erros;
  catalogo: TipoCatalogo[];
  proibidos: string | null;
  set: (p: Partial<Formulario>) => void;
  irPara: (etapa: number) => void;
}

const PROIBIDOS_PADRAO = [
  'Cédula ou moeda falsificada apresentada como genuína.',
  'Réplica sem a palavra "Réplica" no anúncio.',
  'Bem cultural ou arqueológico de origem duvidosa.',
  'Peça roubada ou sob disputa.',
  'Itens fora do tema, como armas e drogas.',
  'Telefone, e-mail ou link no texto.',
];

export function EtapaPublicar({ f, erros, catalogo, proibidos, set, irPara }: PropsPublicar) {
  const tipo = catalogo.find((t) => t.tipo === tipoFinal(f));
  const porPeca = textoPrecoPorPeca(f);
  const capa = f.fotos[0];
  return (
    <div className="formulario">
      <article className="previa-anuncio">
        {capa?.url && <img className="previa-anuncio__capa" src={capa.url} alt="Foto 1" />}
        <div className="previa-anuncio__corpo">
          <p className="previa-anuncio__tipo">
            {tipo?.rotulo ?? ''}
            {ehLote(f.categoria) ? ` · ${ROTULO_CATEGORIA[f.categoria]}, ${f.quantidade} peças` : ''}
            {f.replica === 'sim' ? ' · Réplica' : ''}
          </p>
          <h3 className="previa-anuncio__titulo quebra">{f.titulo.trim()}</h3>
          <p className="previa-anuncio__preco">
            {resumoPreco(f)}
            {porPeca && <span className="previa-anuncio__por-peca"> ({porPeca} por peça)</span>}
          </p>
          <p className="previa-anuncio__desc quebra">{f.descricao.trim()}</p>
          <p className="previa-anuncio__fotos">{f.fotos.length} fotos</p>
        </div>
      </article>
      <div className="previa-anuncio__alterar">
        <button type="button" className="botao-texto" onClick={() => irPara(1)}>
          <Icone nome="lapis" tamanho={18} />
          Fotos e título
        </button>
        <button type="button" className="botao-texto" onClick={() => irPara(2)}>
          <Icone nome="lapis" tamanho={18} />
          Descrição e preço
        </button>
      </div>

      <div className="declaracao">
        <Caixa name="replica" checked={f.replica === 'sim'} onChange={(e) => set({ replica: e.target.checked ? 'sim' : 'nao' })} erro={erros.replica}>
          Esta peça é uma réplica (cópia, não é original).
        </Caixa>
        <Caixa name="declaracao" checked={f.declaracao} onChange={(e) => set({ declaracao: e.target.checked })} erro={erros.declaracao ?? erros.conferencia_ia}>
          Conferi os dados e declaro que a peça não é um item proibido.
        </Caixa>
        <details className="dica">
          <summary>Itens proibidos</summary>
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
      </div>
    </div>
  );
}
