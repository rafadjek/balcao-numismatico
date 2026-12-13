/** Regras do formulário de anúncio (lógica pura, testada no vitest): validação por etapa e montagem do corpo. */
import { PRECO_MINIMO_CENTAVOS, formatarReais, lerReais, precoPorPeca } from '@balcao/shared/formatos';
import { tipoPeloTitulo } from '@balcao/shared/dominio';
import { validarTextoPublico } from '@balcao/shared/texto';
import { pecaDoTitulo } from '../anuncios/peca';
import { FOTOS_MAX } from './fotos';

export type Papel = 'anverso' | 'reverso' | 'detalhe';
export type TipoPeca = 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outro';
export type Categoria = 'peca_avulsa' | 'lote_colecao' | 'lote';

export interface FotoForm {
  chave: string;
  papel: Papel;
  estado: 'preparando' | 'enviando' | 'ok' | 'erro';
  id?: string;
  /** Prévia: endereço local (blob) ou a url privada devolvida pela API. */
  url?: string;
  erro?: string;
}

export interface CampoCatalogo {
  chave: string;
  rotulo: string;
  tipo: 'texto' | 'numero' | 'lista';
  obrigatorio: boolean;
  unidade?: string;
  opcoes?: string[];
}
export interface TipoCatalogo {
  tipo: TipoPeca;
  rotulo: string;
  fotos_minimas: number;
  campos: CampoCatalogo[];
}

export interface Formulario {
  fotos: FotoForm[];
  tipo: TipoPeca | '';
  categoria: Categoria;
  titulo: string;
  descricao: string;
  quantidade: string;
  replica: 'sim' | 'nao' | '';
  conservacao: string;
  campos: Record<string, string>;
  precoModo: 'valor' | 'combinar' | '';
  preco: string;
  declaracao: boolean;
}

export const FORM_VAZIO: Formulario = {
  fotos: [],
  tipo: '',
  categoria: 'peca_avulsa',
  titulo: '',
  descricao: '',
  quantidade: '1',
  replica: 'nao',
  conservacao: '',
  campos: {},
  precoModo: 'valor',
  preco: '',
  declaracao: false,
};

/**
 * Título completo ("Moeda 2000 réis 1935 SOB") preenche denominação, ano e conservação da peça avulsa (0510): é o que a pessoa vê e
 * edita, então vale mais que o dado antigo ou o da IA. Incompleto, não muda nada.
 */
function completarPeloTitulo(f: Formulario): Formulario {
  const tipo = tipoFinal(f);
  const p = !ehLote(f.categoria) && (tipo === 'moeda' || tipo === 'cedula') ? pecaDoTitulo(f.titulo) : null;
  if (!p) return f;
  return { ...f, tipo, conservacao: p.conservacao, campos: { ...f.campos, denominacao: p.denominacao, ano: String(p.ano), ...(p.pais && !f.campos.pais?.trim() ? { pais: p.pais } : {}) } };
}

/** Consulta da faixa de mercado a partir do formulário; null quando falta dado ou a peça não tem referência (lote, réplica). */
export function consultaDeMercado(form: Formulario): { tipo: string; denominacao: string; ano: number; conservacao: string; pais?: string; titulo?: string } | null {
  const f = completarPeloTitulo(form);
  const t = (k: string): string => (f.campos[k] ?? '').trim();
  const ano = Number(t('ano'));
  if (f.categoria !== 'peca_avulsa' || f.replica === 'sim' || (f.tipo !== 'moeda' && f.tipo !== 'cedula') || !t('denominacao') || t('denominacao').length > 60) return null;
  if (!Number.isInteger(ano) || ano < 1 || ano > 2100 || !(CONSERVACOES as readonly string[]).includes(f.conservacao) || t('certificadora')) return null;
  const titulo = f.titulo.trim().slice(0, 160);
  const pais = t('pais').slice(0, 60);
  return { tipo: f.tipo, denominacao: t('denominacao'), ano, conservacao: f.conservacao, ...(pais ? { pais } : {}), ...(titulo ? { titulo } : {}) };
}

export const ROTULO_CATEGORIA: Record<Categoria, string> = {
  peca_avulsa: 'Peça avulsa',
  lote_colecao: 'Lote de coleção',
  lote: 'Lote',
};
export const CONSERVACOES = ['FDC', 'SOB', 'MBC', 'BC', 'R'] as const;
export const ETAPAS = ['Fotos', 'Descrição e preço', 'Publicar'] as const;
export type Erros = Record<string, string>;

/** O papel vem da ordem: a 1ª foto é a frente (capa), a 2ª o verso, as demais detalhes. A pessoa só vê "Foto 1, 2, 3…". */
export const papelDaOrdem = (i: number): Papel => (i === 0 ? 'anverso' : i === 1 ? 'reverso' : 'detalhe');
export const fotoDe = (f: Formulario, papel: Papel) => f.fotos.find((_, i) => papelDaOrdem(i) === papel);
export const detalhes = (f: Formulario) => f.fotos.slice(2);
export const ehLote = (c: Categoria) => c !== 'peca_avulsa';

/** "9,5", "9.50" ou "28": número decimal com até 2 casas, ou null. */
export function lerNumero(s: string): number | null {
  const t = s.trim();
  if (!/^\d{1,9}([.,]\d{1,2})?$/.test(t)) return null;
  return Number(t.replace(',', '.'));
}

export function precoCentavos(f: Formulario): number | null | 'invalido' {
  if (f.precoModo === 'combinar') return null;
  const c = lerReais(f.preco);
  return c === null || c < PRECO_MINIMO_CENTAVOS || c > 1_000_000_000 ? 'invalido' : c;
}

export function quantidadeNum(f: Formulario): number {
  if (!ehLote(f.categoria)) return 1;
  const n = Number(f.quantidade.trim());
  return Number.isInteger(n) ? n : NaN;
}

export function textoPrecoPorPeca(f: Formulario): string | null {
  const c = precoCentavos(f);
  const q = quantidadeNum(f);
  if (!ehLote(f.categoria) || typeof c !== 'number' || !Number.isInteger(q) || q < 2) return null;
  return precoPorPeca(c, q)?.rotulo ?? null;
}

export function validarFotos(f: Formulario, tipo?: TipoCatalogo): Erros {
  const e: Erros = {};
  // 0500 (08/12/2026): uma foto já basta (frente e verso juntos); o catálogo do tipo pode pedir mais.
  const minimas = Math.max(1, tipo?.fotos_minimas ?? 1);
  if (f.fotos.some((x) => x.estado === 'preparando' || x.estado === 'enviando')) e['fotos.geral'] = 'Espere as fotos terminarem de enviar.';
  else if (f.fotos.some((x) => x.estado === 'erro')) e['fotos.geral'] = 'Uma foto não foi enviada. Remova ou troque a foto marcada.';
  else if (f.fotos.length < minimas) e['fotos.geral'] = f.fotos.length === 0 ? (minimas === 1 ? 'Adicione pelo menos uma foto da peça.' : `Adicione pelo menos ${minimas} fotos da peça.`) : `Falta${minimas - f.fotos.length > 1 ? 'm' : ''} ${minimas - f.fotos.length} foto${minimas - f.fotos.length > 1 ? 's' : ''}: o mínimo é ${minimas}.`;
  if (f.fotos.length > FOTOS_MAX) e['fotos.geral'] = `O limite é de ${FOTOS_MAX} fotos por anúncio.`;
  return e;
}

/**
 * Tipo gravado no anúncio (07/12/2026: a tela não pergunta mais o tipo). As palavras do título mandam ("cédula", "selo", "réis"...);
 * sem pista no título, fica o que a IA achou ou o que o anúncio já tinha; sem nada, "outro".
 */
export function tipoFinal(f: Pick<Formulario, 'tipo' | 'titulo'>): TipoPeca {
  const t = tipoPeloTitulo(f.titulo);
  return t !== 'outro' ? t : f.tipo || 'outro';
}

/** Dado da peça (vindo da IA ou de um anúncio antigo) que o servidor aceita; o que não serve fica de fora em silêncio (a tela não o mostra). */
function campoValido(c: CampoCatalogo, v: string): boolean {
  if (c.tipo === 'numero') return lerNumero(v) !== null;
  if (c.tipo === 'lista') return !c.opcoes || c.opcoes.includes(v);
  return v.length <= 200 && validarTextoPublico(v).ok;
}

export function validarPeca(f: Formulario): Erros {
  const e: Erros = {};
  const titulo = f.titulo.trim();
  if (titulo.length < 5) e.titulo = 'O título precisa de pelo menos 5 letras. Diga o tipo, o país, o valor e o ano.';
  else if (titulo.length > 120) e.titulo = 'O título pode ter até 120 caracteres. Encurte um pouco.';
  else {
    const r = validarTextoPublico(titulo);
    if (!r.ok) e.titulo = r.mensagem;
  }
  return e;
}

export function validarDescricao(f: Formulario): Erros {
  const e: Erros = {};
  const desc = f.descricao.trim();
  if (desc.length < 10) e.descricao = 'Escreva pelo menos 10 letras sobre a peça.';
  else if (desc.length > 2000) e.descricao = 'A descrição pode ter até 2.000 caracteres. Encurte um pouco.';
  else {
    const r = validarTextoPublico(desc);
    if (!r.ok) e.descricao = r.mensagem;
  }
  return e;
}

export function validarPrecoEtapa(f: Formulario): Erros {
  const e: Erros = {};
  if (!f.precoModo) e.precoModo = 'Escolha: informar o valor ou deixar a combinar.';
  else if (f.precoModo === 'valor') {
    const c = lerReais(f.preco);
    if (!f.preco.trim()) e.preco = 'Informe o valor em reais. O mínimo é R$ 1,00.';
    else if (c === null) e.preco = 'Não entendemos este valor. Use números, por exemplo 25,90.';
    else if (c < PRECO_MINIMO_CENTAVOS) e.preco = 'O valor mínimo é R$ 1,00. Se não quer informar, escolha "A combinar".';
    else if (c > 1_000_000_000) e.preco = 'Este valor é alto demais. Confira os zeros.';
  }
  return e;
}

export function validarTudo(f: Formulario, catalogo: TipoCatalogo | undefined): Erros {
  const e = { ...validarFotos(f, catalogo), ...validarPeca(f), ...validarDescricao(f), ...validarPrecoEtapa(f) };
  if (!f.declaracao) e.declaracao = 'Marque a declaração para publicar.';
  return e;
}

/** Etapa (1 a 3) a que o erro pertence, pela chave do campo. */
export function etapaDoErro(chave: string): 1 | 2 | 3 {
  const k = chave.replace(/^corpo\./, '');
  if (k.startsWith('fotos')) return 1;
  if (k.startsWith('preco') || k.startsWith('descricao')) return 2;
  if (/^(tipo|categoria|titulo|quantidade|replica|conservacao|campo\.|campos_dominio)/.test(k)) return 1;
  return 3;
}

/** Chaves do servidor (`campos_dominio.pais`, `preco_centavos`) viram as chaves da tela. */
export function campoDaTela(chave: string): string {
  const k = chave.replace(/^corpo\./, '');
  if (k.startsWith('campos_dominio.')) return `campo.${k.slice('campos_dominio.'.length)}`;
  if (k === 'campos_dominio') return 'campo.geral';
  if (k.startsWith('preco_centavos')) return 'preco';
  if (k.startsWith('declaracao_itens_proibidos')) return 'declaracao';
  return k;
}


export interface CorpoCompleto {
  tipo: TipoPeca;
  categoria: Categoria;
  titulo: string;
  descricao: string;
  preco_centavos: number | null;
  quantidade: number;
  replica: boolean;
  campos_dominio: Record<string, string | number>;
  fotos: { id: string; papel: Papel; ordem: number; alt: string }[];
  declaracao_itens_proibidos: boolean;
  versao: number;
}

/** Corpo do PUT /meus-anuncios/:id. Só vale com tipo, preço e fotos em ordem; o chamador valida antes. */
export function montarCorpo(form: Formulario, catalogo: TipoCatalogo | undefined, versao: number): CorpoCompleto {
  const f = completarPeloTitulo(form);
  const campos: Record<string, string | number> = {};
  for (const c of catalogo?.campos ?? []) {
    const v = (f.campos[c.chave] ?? '').trim();
    if (!v || !campoValido(c, v)) continue;
    campos[c.chave] = c.tipo === 'numero' ? (lerNumero(v) ?? 0) : v;
  }
  if (f.conservacao) campos.conservacao = f.conservacao;
  const ordenadas = f.fotos.filter((x): x is FotoForm & { id: string } => Boolean(x.id) && x.estado === 'ok');
  const titulo = f.titulo.trim();
  const preco = precoCentavos(f);
  // A tela não mostra mais lote: um rascunho antigo de lote com quantidade inválida vai como peça avulsa.
  const q = quantidadeNum(f);
  const lote = ehLote(f.categoria) && Number.isInteger(q) && q >= 2 && q <= 9999;
  return {
    tipo: tipoFinal(f),
    categoria: lote ? f.categoria : 'peca_avulsa',
    titulo,
    descricao: f.descricao.trim(),
    preco_centavos: preco === 'invalido' ? null : preco,
    quantidade: lote ? q : 1,
    replica: f.replica === 'sim',
    campos_dominio: campos,
    fotos: ordenadas.slice(0, FOTOS_MAX).map((x, i) => ({
      id: x.id,
      papel: papelDaOrdem(i),
      ordem: i,
      alt: `Foto ${i + 1} da peça: ${titulo}`.slice(0, 200),
    })),
    declaracao_itens_proibidos: f.declaracao,
    versao,
  };
}

export const resumoPreco = (f: Formulario): string => {
  const c = precoCentavos(f);
  if (f.precoModo === 'combinar') return 'A combinar';
  return typeof c === 'number' ? formatarReais(c) : 'Não informado';
};
