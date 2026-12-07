/**
 * IA por foto (M2, F7) na tela: regras puras, testadas no vitest. A filtragem do que a IA pode dizer (A56) é do servidor
 * (`@balcao/shared/dominio`); aqui só se decide o que a tela mostra e como a sugestão entra no formulário.
 */
import { IA_CONSENTIMENTO_VERSAO, type CampoIa, type PecaIa, type SugestaoIa } from '@balcao/shared/dominio';
import type { ErroApi } from '../api/cliente';
import { ROTULO_CONSERVACAO } from '../anuncios/dados';
import type { Formulario, TipoCatalogo, TipoPeca } from './regras';

export const TEXTO_MARCA_IA = 'Sugestão da IA, confira';
export const DESCRICAO_MAX = 2000;
const CAMPOS_DOMINIO = ['pais', 'periodo', 'denominacao', 'ano', 'material'] as const;
const ROTULO_TIPO: Record<TipoPeca, string> = { moeda: 'Moeda', cedula: 'Cédula', selo: 'Selo', medalha: 'Medalha', outro: 'Outros' };
export const ROTULO_CAMPO_IA: Record<CampoIa, string> = {
  tipo: 'Tipo',
  titulo: 'Título',
  pais: 'País',
  periodo: 'Período',
  denominacao: 'Denominação',
  ano: 'Ano',
  material: 'Material',
  conservacao: 'Conservação (estimativa)',
};

/** Valores que a IA colocou no formulário, por campo (texto exatamente como entrou). */
export type AplicadosIa = Partial<Record<CampoIa, string>>;

interface ItemConsentimento {
  tipo: string;
  versao: string;
  acao: 'aceitou' | 'revogou';
  em: string;
}

/** O último registro do tipo "ia" é um aceite da versão vigente do texto? (A52: sem isso nenhuma foto sai.) */
export function consentimentoIaVigente(itens: readonly ItemConsentimento[]): boolean {
  let ultimo: ItemConsentimento | undefined;
  for (const i of itens) if (i.tipo === 'ia' && (!ultimo || i.em >= ultimo.em)) ultimo = i;
  return ultimo?.acao === 'aceitou' && ultimo.versao === IA_CONSENTIMENTO_VERSAO;
}

const normalizar = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

/** Valor atual do campo no formulário (o que a pessoa vê). */
export function valorNoForm(f: Formulario, campo: CampoIa): string {
  if (campo === 'tipo') return f.tipo;
  if (campo === 'titulo') return f.titulo;
  if (campo === 'conservacao') return f.conservacao;
  return f.campos[campo] ?? '';
}

/**
 * Põe a sugestão no formulário. Só preenche campo vazio: o que a pessoa já digitou fica como está (`mantidos` conta).
 * Campos do catálogo só entram se o tipo da peça tiver esse campo; em lista, só se o valor for uma das opções.
 */
export function aplicarSugestao(f: Formulario, s: SugestaoIa, catalogo: readonly TipoCatalogo[]): { form: Formulario; aplicados: AplicadosIa; mantidos: number } {
  const aplicados: AplicadosIa = {};
  let mantidos = 0;
  const novo: Formulario = { ...f, campos: { ...f.campos } };
  if (s.tipo) {
    if (!f.tipo) {
      novo.tipo = s.tipo;
      novo.campos = {};
      aplicados.tipo = s.tipo;
    } else if (f.tipo !== s.tipo) mantidos++;
  }
  if (s.titulo) {
    if (!f.titulo.trim()) {
      novo.titulo = s.titulo;
      aplicados.titulo = s.titulo;
    } else if (f.titulo.trim() !== s.titulo) mantidos++;
  }
  const tipo = catalogo.find((t) => t.tipo === novo.tipo);
  for (const chave of CAMPOS_DOMINIO) {
    const bruto = s.campos[chave];
    if (bruto === undefined) continue;
    const def = tipo?.campos.find((c) => c.chave === chave);
    if (!def) continue;
    let valor = String(bruto);
    if (def.tipo === 'lista') {
      const op = def.opcoes?.find((o) => normalizar(o) === normalizar(valor));
      if (!op) continue;
      valor = op;
    }
    if ((novo.campos[chave] ?? '').trim()) {
      if (novo.campos[chave] !== valor) mantidos++;
      continue;
    }
    novo.campos[chave] = valor;
    aplicados[chave] = valor;
  }
  if (s.conservacao) {
    if (!f.conservacao) {
      novo.conservacao = s.conservacao;
      aplicados.conservacao = s.conservacao;
    } else if (f.conservacao !== s.conservacao) mantidos++;
  }
  return { form: novo, aplicados, mantidos };
}

/** O campo ainda mostra o valor que veio da IA? Se a pessoa editou, a marca some (A55). */
export function marcadoIa(f: Formulario, aplicados: AplicadosIa, campo: CampoIa): boolean {
  const v = aplicados[campo];
  return v !== undefined && valorNoForm(f, campo) === v;
}

/** Algum campo ainda está com a marca "Sugestão da IA, confira"? */
export function temMarcaIa(f: Formulario, aplicados: AplicadosIa): boolean {
  return (Object.keys(aplicados) as CampoIa[]).some((c) => marcadoIa(f, aplicados, c));
}

/**
 * Campos enviados na conferência (PUT conferencia-ia): os que a IA preencheu nesta tela. Sem esse registro
 * (rascunho reaberto), vão os campos da lista permitida que estão preenchidos, para o servidor comparar.
 */
export function camposParaConferencia(f: Formulario, aplicados: AplicadosIa | null): CampoIa[] {
  if (aplicados) return Object.keys(aplicados) as CampoIa[];
  const todos: CampoIa[] = ['tipo', 'titulo', ...CAMPOS_DOMINIO, 'conservacao'];
  return todos.filter((c) => valorNoForm(f, c).trim());
}

/** Linhas do painel "Estimativa": rótulo e valor legível de cada campo sugerido. */
export function linhasSugestao(s: SugestaoIa): { campo: CampoIa; rotulo: string; valor: string }[] {
  const out: { campo: CampoIa; rotulo: string; valor: string }[] = [];
  if (s.tipo) out.push({ campo: 'tipo', rotulo: ROTULO_CAMPO_IA.tipo, valor: ROTULO_TIPO[s.tipo] });
  if (s.titulo) out.push({ campo: 'titulo', rotulo: ROTULO_CAMPO_IA.titulo, valor: s.titulo });
  for (const c of CAMPOS_DOMINIO) {
    const v = s.campos[c];
    if (v !== undefined) out.push({ campo: c, rotulo: ROTULO_CAMPO_IA[c], valor: String(v) });
  }
  if (s.conservacao) out.push({ campo: 'conservacao', rotulo: ROTULO_CAMPO_IA.conservacao, valor: ROTULO_CONSERVACAO[s.conservacao] ?? s.conservacao });
  return out;
}

/** Centro do pino em fração da imagem (0 a 1). Caixa null ou fora de 0 a 1000 = sem pino na foto (A61: usa a foto inteira). */
export function centroPino(caixa: PecaIa['caixa']): { x: number; y: number } | null {
  if (!caixa) return null;
  const [y0, x0, y1, x1] = caixa;
  if (![y0, x0, y1, x1].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) || y1 <= y0 || x1 <= x0) return null;
  return { x: (x0 + x1) / 2000, y: (y0 + y1) / 2000 };
}

/**
 * A61: o vendedor ajusta o pino. Caixa nova com o centro em (x, y) (fração da imagem, 0 a 1), mantendo o tamanho da caixa antiga
 * (sem caixa válida: 12% da foto) e sempre inteira dentro de 0 a 1000.
 */
export function moverCaixa(caixa: PecaIa['caixa'], x: number, y: number): [number, number, number, number] {
  const valida = centroPino(caixa) && caixa ? caixa : null;
  const meiaA = valida ? Math.max(1, Math.round((valida[2] - valida[0]) / 2)) : 60;
  const meiaL = valida ? Math.max(1, Math.round((valida[3] - valida[1]) / 2)) : 60;
  const limita = (v: number, meia: number) => Math.min(1000 - meia, Math.max(meia, Math.round((Number.isFinite(v) ? v : 0.5) * 1000)));
  const cy = limita(y, meiaA);
  const cx = limita(x, meiaL);
  return [cy - meiaA, cx - meiaL, cy + meiaA, cx + meiaL];
}

/** Lista numerada do lote para a descrição, cortada para caber no limite junto do texto que já existe. */
export function descricaoComLista(descricao: string, pecas: readonly { descricao: string }[]): string {
  const base = descricao.trimEnd();
  const cabeca = `${base ? `${base}\n\n` : ''}Peças na foto:`;
  let texto = cabeca;
  pecas.forEach((p, i) => {
    const linha = `\n${i + 1}. ${p.descricao}`;
    if (texto.length + linha.length <= DESCRICAO_MAX) texto += linha;
  });
  return texto === cabeca ? base : texto;
}

export type FalhaIa = { tipo: 'limite' | 'consentimento' | 'foto' | 'erro'; mensagem: string };

/** Erro da chamada à IA em texto para a pessoa. `null` = cancelada por ela. */
export function falhaIa(e: ErroApi, msgLimite: string): FalhaIa | null {
  if (e.tipo === 'cancelada') return null;
  if (e.tipo === 'api') {
    if (e.codigo === 'LIMITE_ATINGIDO') return { tipo: 'limite', mensagem: msgLimite };
    if (e.codigo === 'CONSENTIMENTO_NECESSARIO') return { tipo: 'consentimento', mensagem: 'Antes de usar, é preciso aceitar o aviso da identificação por foto.' };
    if (e.status === 404) return { tipo: 'foto', mensagem: 'A foto não foi encontrada no servidor. Envie a foto de novo e tente outra vez.' };
  }
  if (e.tipo === 'resposta_invalida' && e.status === 429) return { tipo: 'limite', mensagem: msgLimite };
  if (e.tipo === 'rede') return { tipo: 'erro', mensagem: 'Não deu para falar com o servidor. Confira a conexão e tente de novo. Os campos continuam como estavam.' };
  return { tipo: 'erro', mensagem: 'A identificação falhou desta vez. Tente de novo ou preencha à mão.' };
}

/** "Restam 3 identificações hoje." */
export function textoUsosRestantes(n: number): string {
  if (n <= 0) return 'Esta foi a última identificação por foto de hoje.';
  return n === 1 ? 'Resta 1 identificação por foto hoje.' : `Restam ${n} identificações por foto hoje.`;
}

/**
 * Descrição inicial com os dados que a IA achou (07/12/2026: país, valor, ano e material não aparecem mais como campos na tela,
 * mas vão para o anúncio). Ex.: "Moeda. País: Brasil. Denominação: 960 Réis. Ano: 1868. Estado de conservação conforme as fotos."
 * Sem dado nenhum: null (a descrição fica vazia para a pessoa escrever).
 */
export function descricaoDaIa(f: Formulario, catalogo: readonly TipoCatalogo[]): string | null {
  const tipo = catalogo.find((t) => t.tipo === f.tipo);
  if (!tipo) return null;
  const partes = tipo.campos.filter((c) => (f.campos[c.chave] ?? '').trim()).map((c) => `${c.rotulo}: ${(f.campos[c.chave] ?? '').trim()}${c.unidade ? ` ${c.unidade}` : ''}`);
  if (f.conservacao) partes.push(`Conservação: ${ROTULO_CONSERVACAO[f.conservacao] ?? f.conservacao}`);
  if (!partes.length) return null;
  return `${ROTULO_TIPO[tipo.tipo]}. ${partes.join('. ')}.${f.conservacao ? '' : ' Estado de conservação conforme as fotos.'}`;
}
