/** Regras do formulário de anúncio (lógica pura, testada no vitest): validação por etapa e montagem do corpo. */
import { PRECO_MINIMO_CENTAVOS, formatarReais, lerReais, precoPorPeca } from '@balcao/shared/formatos';
import { validarTextoPublico } from '@balcao/shared/texto';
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
  replica: '',
  conservacao: '',
  campos: {},
  precoModo: '',
  preco: '',
  declaracao: false,
};

export const ROTULO_CATEGORIA: Record<Categoria, string> = {
  peca_avulsa: 'Peça avulsa',
  lote_colecao: 'Lote de coleção',
  lote: 'Lote',
};
export const CONSERVACOES = ['FDC', 'SOB', 'MBC', 'BC', 'R'] as const;
export const ETAPAS = ['Fotos', 'Peça', 'Preço', 'Revisar'] as const;
export type Erros = Record<string, string>;

export const fotoDe = (f: Formulario, papel: Papel) => f.fotos.find((x) => x.papel === papel);
export const detalhes = (f: Formulario) => f.fotos.filter((x) => x.papel === 'detalhe');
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
  const ok = (p: Papel) => fotoDe(f, p)?.estado === 'ok';
  if (!ok('anverso')) e['fotos.anverso'] = fotoDe(f, 'anverso') ? 'Esta foto ainda não foi enviada. Espere terminar ou tire de novo.' : 'Falta a frente da peça. Tire a foto do anverso.';
  if (!ok('reverso')) e['fotos.reverso'] = fotoDe(f, 'reverso') ? 'Esta foto ainda não foi enviada. Espere terminar ou tire de novo.' : 'Falta o verso da peça. Tire a foto do reverso.';
  if (f.fotos.some((x) => x.estado === 'preparando' || x.estado === 'enviando')) e['fotos.geral'] = 'Espere as fotos terminarem de enviar.';
  const minimas = tipo?.fotos_minimas ?? 2;
  if (f.fotos.filter((x) => x.estado === 'ok').length < Math.max(2, minimas) && !e['fotos.anverso'] && !e['fotos.reverso']) e['fotos.geral'] = `Este tipo de peça pede ao menos ${minimas} fotos.`;
  if (f.fotos.length > FOTOS_MAX) e['fotos.geral'] = 'O limite é de 8 fotos por anúncio.';
  return e;
}

export function validarPeca(f: Formulario, catalogo: TipoCatalogo | undefined): Erros {
  const e: Erros = {};
  if (!f.tipo) e.tipo = 'Escolha o tipo da peça.';
  const titulo = f.titulo.trim();
  if (titulo.length < 5) e.titulo = 'O título precisa de pelo menos 5 letras. Diga o tipo, o país, o valor e o ano.';
  else if (titulo.length > 120) e.titulo = 'O título pode ter até 120 caracteres. Encurte um pouco.';
  else {
    const r = validarTextoPublico(titulo);
    if (!r.ok) e.titulo = r.mensagem;
  }
  const desc = f.descricao.trim();
  if (desc.length < 10) e.descricao = 'Descreva a peça em pelo menos 10 letras: estado, marcas de uso, o que aparece nas fotos.';
  else if (desc.length > 2000) e.descricao = 'A descrição pode ter até 2.000 caracteres. Encurte um pouco.';
  else {
    const r = validarTextoPublico(desc);
    if (!r.ok) e.descricao = r.mensagem;
  }
  if (ehLote(f.categoria)) {
    const q = quantidadeNum(f);
    if (!Number.isInteger(q) || q < 2 || q > 9999) e.quantidade = 'Informe quantas peças tem o lote, de 2 a 9.999.';
  }
  for (const c of catalogo?.campos ?? []) {
    const v = (f.campos[c.chave] ?? '').trim();
    if (!v) {
      if (c.obrigatorio) e[`campo.${c.chave}`] = c.tipo === 'lista' ? `Escolha ${c.rotulo.toLowerCase()}.` : `Preencha ${c.rotulo.toLowerCase()}.`;
      continue;
    }
    if (c.tipo === 'numero' && lerNumero(v) === null) e[`campo.${c.chave}`] = `${c.rotulo}: use só números, com até 2 casas depois da vírgula.`;
    else if (c.tipo === 'texto') {
      if (v.length > 200) e[`campo.${c.chave}`] = 'Use até 200 caracteres.';
      else {
        const r = validarTextoPublico(v);
        if (!r.ok) e[`campo.${c.chave}`] = r.mensagem;
      }
    }
  }
  if (!f.replica) e.replica = 'Diga se a peça é uma réplica: Sim ou Não.';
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
  const e = { ...validarFotos(f, catalogo), ...validarPeca(f, catalogo), ...validarPrecoEtapa(f) };
  if (!f.declaracao) e.declaracao = 'Marque a declaração para enviar o anúncio para análise.';
  return e;
}

/** Etapa (1 a 4) a que o erro pertence, pela chave do campo. */
export function etapaDoErro(chave: string): 1 | 2 | 3 | 4 {
  const k = chave.replace(/^corpo\./, '');
  if (k.startsWith('fotos')) return 1;
  if (k.startsWith('preco')) return 3;
  if (k === 'declaracao' || k.startsWith('declaracao')) return 4;
  if (/^(tipo|categoria|titulo|descricao|quantidade|replica|conservacao|campo\.|campos_dominio)/.test(k)) return 2;
  return 4;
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

export function nomePapel(p: Papel): string {
  return p === 'anverso' ? 'Frente' : p === 'reverso' ? 'Verso' : 'Detalhe';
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
export function montarCorpo(f: Formulario, catalogo: TipoCatalogo | undefined, versao: number): CorpoCompleto {
  const campos: Record<string, string | number> = {};
  for (const c of catalogo?.campos ?? []) {
    const v = (f.campos[c.chave] ?? '').trim();
    if (!v) continue;
    campos[c.chave] = c.tipo === 'numero' ? (lerNumero(v) ?? 0) : v;
  }
  if (f.conservacao) campos.conservacao = f.conservacao;
  const ordenadas = [fotoDe(f, 'anverso'), fotoDe(f, 'reverso'), ...detalhes(f)].filter((x): x is FotoForm => Boolean(x && x.id));
  const titulo = f.titulo.trim();
  const preco = precoCentavos(f);
  return {
    tipo: f.tipo as TipoPeca,
    categoria: f.categoria,
    titulo,
    descricao: f.descricao.trim(),
    preco_centavos: preco === 'invalido' ? null : preco,
    quantidade: quantidadeNum(f) || 1,
    replica: f.replica === 'sim',
    campos_dominio: campos,
    fotos: ordenadas.slice(0, FOTOS_MAX).map((x, i) => ({
      id: x.id as string,
      papel: x.papel,
      ordem: i,
      alt: `${x.papel === 'anverso' ? 'Frente' : x.papel === 'reverso' ? 'Verso' : 'Detalhe'} da peça: ${titulo}`.slice(0, 200),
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
