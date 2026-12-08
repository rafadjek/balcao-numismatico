/**
 * "Anunciar pelo WhatsApp" (opção do menu): a conversa, sem banco e sem rede.
 * Fotos (2 a 8, todas de uma vez; a 1ª é a capa) → Continuar → IA pela 1ª foto (se a conta aceitou e a IA respondeu) → título →
 * preço → descrição → resumo → Publicar. Cada etapa tem Voltar e Cancelar; as escolhas chegam como opções de enquete (comOpcoes).
 * Tipo, país, denominação e os outros dados da peça não são perguntados (decisão do Rafael, 07/12/2026): a IA os preenche quando
 * reconhece a peça; sem ela, o tipo sai do título (tipoPeloTitulo). Cancelar (ou MENU) apaga as fotos.
 * O que precisa de banco (foto, IA, publicar, cancelar, refazer fotos) volta como "ação" para a rota (rotas-m3.ts) executar.
 * O contexto vai para balcao.wa_sessao (até 2000 bytes, 2 h): só ids de foto e o que a pessoa respondeu para o anúncio.
 */
import { textoPublico } from '@balcao/shared/contratos';
import { tipoPeloTitulo, type SugestaoIa } from '@balcao/shared/dominio';
import { formatarPreco } from './rotas-negociacao.ts';
import { TIPOS_PECA } from './rotas-anuncios.ts';
import { comOpcoes } from './robo-menu.ts';

export type TipoPeca = 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outro';
type Campos = Record<string, string | number>;

/** Contexto da conversa de anúncio (chaves curtas: cabe nos 2000 bytes da wa_sessao). */
export interface CtxAnunciar {
  /** ids das fotos, na ordem (a 1ª é a capa) */
  f: string[];
  /** 1 = uma foto do último lote não chegou; 2 = o espaço de fotos do Balcão está cheio (trava de 95%). O resumo das fotos avisa. */
  e?: 1 | 2;
  /** tipo e campos do item (só da IA; sem ela o tipo sai do título), título, título sugerido pela IA */
  t?: TipoPeca;
  c?: Campos;
  ti?: string;
  s?: string;
  /** preço em centavos (null = a combinar), descrição, réplica */
  p?: number | null;
  d?: string;
  r?: boolean;
  /** 1 = a IA rodou na foto (a conferência é obrigatória ao publicar, A55); campos que vieram dela */
  g?: 1;
  ia?: string[];
  /** várias peças na foto (IA): quantas e a lista numerada ("1. ...\n2. ..."); o anúncio vira lote de coleção */
  q?: number;
  lp?: string;
}

export const FOTOS_MIN = 2;
export const FOTOS_MAX = 8;
const DESCRICAO_MAX = 500;
const LISTA_MAX = 400;
const CONTEXTO_MAX = 1900; // a wa_sessao aceita 2000 bytes no texto do jsonb (que tem espaços a mais)

/** Rótulos das opções (o toque na enquete volta como este texto; digitado também vale). */
export const OP = {
  continuar: 'Continuar', refazer: 'Refazer as fotos', voltar: 'Voltar', cancelar: 'Cancelar anúncio', usarTitulo: 'Usar este título',
  combinar: 'A combinar', pular: 'Pular', usarDescricao: 'Usar a descrição sugerida', publicar: 'Publicar',
  apagarIa: 'Apagar os dados da IA', umaPeca: 'É uma peça só'
} as const;

export const TEXTO_ANUNCIAR_INICIO = comOpcoes([
  'Vamos anunciar! Mande de *2 a 8 fotos* da peça, *todas de uma vez* (pode selecionar várias na galeria).'
].join('\n'), [OP.cancelar, 'Voltar ao menu']);
export const TEXTO_ANUNCIAR_CANCELADO = 'Pronto, cancelei o anúncio e apaguei as fotos.';
/** Resumo das fotos recebidas (depois do lote, ou quando a pessoa escreve algo na etapa das fotos). */
export function textoFotos(x: CtxAnunciar): string {
  const n = x.f.length;
  const falhou = x.e === 2 ? '\nO espaço para fotos do Balcão está cheio por agora: não consegui guardar todas. Tente de novo mais tarde.'
    : x.e ? '\nUma das fotos não chegou. Se faltou alguma, mande de novo.' : '';
  if (n === 0) return comOpcoes(`Mande as fotos da peça (de 2 a 8, todas de uma vez).${falhou}`, [OP.cancelar, 'Voltar ao menu']);
  if (n < FOTOS_MIN) return comOpcoes(`Recebi ${n} foto. Mande pelo menos mais uma.${falhou}`, [OP.refazer, OP.cancelar]);
  const mais = n >= FOTOS_MAX ? 'Esse é o máximo.' : 'Se quiser, mande mais.';
  return comOpcoes(`Recebi ${n} fotos. ${mais}${falhou}\n\nToque em *Continuar* para seguir.`, [OP.continuar, OP.refazer, OP.cancelar]);
}
export const TEXTO_FOTO_FORA = 'Para anunciar uma peça, escolha *Anunciar uma peça* (ou *Quero vender também*) no menu e mande as fotos depois.';
export const TEXTO_SO_FOTO = 'Para o anúncio eu só consigo usar fotos (JPEG, PNG ou WebP). Mande a foto da peça.';
export const TEXTO_FOTO_GRANDE = 'Essa foto passou de 8 MB. Mande uma foto menor (pela câmera do WhatsApp ela já sai no tamanho certo).';
export const TEXTO_FOTO_FALHOU = 'Não consegui receber essa foto. Mande de novo, por favor.';
export const TEXTO_MIDIA_FORA = 'Por aqui eu leio texto e, para anunciar, fotos. Escolha uma opção:';
export const TEXTO_FOTOS_DEPOIS = 'Já recebi as fotos. Responda a pergunta anterior ou toque em *Voltar* para mexer nas fotos.';
const PERGUNTA_TITULO = 'Escreva o *título* do anúncio. Exemplo: *960 Réis 1868 Império*';
const PERGUNTA_PRECO = 'Qual é o *preço*? Escreva o valor em reais (exemplo: *35* ou *35,90*) ou toque em *A combinar*.';
const PERGUNTA_DESCRICAO = `Escreva uma *descrição* curta (estado da peça, detalhes, até ${DESCRICAO_MAX} letras) ou toque numa opção.`;
/** Descrição de quem tocou em Pular: honesta e com o mínimo de 10 letras que o envio exige. */
export const DESCRICAO_PADRAO = 'Anúncio feito pelo WhatsApp. O estado de conservação é o que aparece nas fotos.';

const ROTULO_TIPO: Record<TipoPeca, string> = { moeda: 'Moeda', cedula: 'Cédula', selo: 'Selo', medalha: 'Medalha', outro: 'Outros' };
/** Campos que a IA pode preencher (lista branca do item, item_campo_ok); período de moeda só da lista. */
const CAMPOS_IA_ITEM = ['pais', 'denominacao', 'periodo', 'ano', 'material'] as const;

type DefCampo = { chave: string; rotulo: string; tipo: string; obrigatorio: boolean; opcoes?: string[] };
const camposDo = (t: TipoPeca): DefCampo[] => (TIPOS_PECA.tipos.find((x) => x.tipo === t)?.campos ?? []) as DefCampo[];
const rotuloDo = (t: TipoPeca | undefined, chave: string): string => (t ? camposDo(t).find((c) => c.chave === chave)?.rotulo : undefined) ?? chave;
/** O que ainda falta para publicar: só o título (o preço e a descrição sempre têm resposta antes do resumo). */
export const faltando = (x: CtxAnunciar): string[] => (x.ti ? [] : ['titulo']);

const norm = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim().replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, '');
const limpo = (t: string): string => t.replace(/\s+/g, ' ').trim();
const ehOp = (n: string, ...ops: string[]): boolean => ops.some((o) => norm(o) === n);

/** "35", "35,90", "R$ 1.250,00", "1250.5" → centavos; "A COMBINAR" → null; outra coisa → 'invalido'. Mínimo R$ 1,00. */
export function lerPreco(texto: string): number | null | 'invalido' {
  const n = norm(texto);
  if (n === 'A COMBINAR' || n === 'COMBINAR' || n === 'ACOMBINAR') return null;
  let t = texto.replace(/r\$/i, '').replace(/\s+/g, '');
  if (!/^\d[\d.,]*$/.test(t)) return 'invalido';
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');          // 1.250,90
  else if (!(/\.\d{1,2}$/.test(t) && !t.includes(','))) t = t.replace(/[.,]/g, ''); // 1.250 ou 1,250 (1250.90 fica como está)
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return 'invalido';
  const centavos = Math.round(Number(t) * 100);
  return Number.isSafeInteger(centavos) && centavos >= 100 && centavos <= 1_000_000_000 ? centavos : 'invalido';
}

/** Texto livre para o anúncio: tamanho e o filtro de contato do site (sem telefone, e-mail ou link). */
function textoOk(t: string, min: number, max: number, nome: string): { ok: true; v: string } | { ok: false; msg: string } {
  const v = limpo(t);
  if (v.length < min || v.length > max) return { ok: false, msg: `${nome} precisa ter de ${min} a ${max} letras.` };
  if (!textoPublico(min, max).safeParse(v).success) return { ok: false, msg: `${nome} não pode ter telefone, e-mail, link ou @usuário. O contato acontece pelo site.` };
  return { ok: true, v };
}

/** Descrição montada com os dados que a IA achou (país, valor, ano, material). Null se ela não achou nada útil. */
export function descricaoSugerida(x: CtxAnunciar): string | null {
  const temCampos = Boolean(x.t && x.c && Object.keys(x.c).length > 0);
  if (!temCampos && !x.lp) return null;
  const partes = temCampos ? Object.entries(x.c as Campos).map(([k, v]) => `${rotuloDo(x.t, k)}: ${v}`) : [];
  const cabeca = x.lp ? `Lote com ${x.q} peças.` : `${ROTULO_TIPO[x.t as TipoPeca]}.`;
  const base = `${cabeca}${partes.length ? ` ${partes.join('. ')}.` : ''} Estado de conservação conforme as fotos.`;
  const d = x.lp ? `${base}\n\nPeças na foto:\n${x.lp}` : base;
  // textoOk junta espaços: a lista é conferida linha a linha e montada de novo com as quebras.
  const ok = d.split('\n').every((l) => !l.trim() || textoOk(l, 1, DESCRICAO_MAX, 'A descrição').ok) && d.length <= DESCRICAO_MAX;
  return ok ? d : textoOk(base, 10, DESCRICAO_MAX, 'A descrição').ok ? base : null;
}

export type Passo =
  | { acao: 'responder'; textos: string[]; estado: string; contexto: Record<string, unknown> }
  | { acao: 'identificar'; contexto: CtxAnunciar }
  | { acao: 'publicar'; contexto: CtxAnunciar }
  | { acao: 'refazer'; contexto: CtxAnunciar }
  | { acao: 'cancelar'; contexto: CtxAnunciar };

const responder = (textos: string[], estado: string, contexto: CtxAnunciar | Record<string, never>): Passo => ({ acao: 'responder', textos: textos.slice(-3), estado, contexto: caber(contexto as CtxAnunciar) as unknown as Record<string, unknown> });

/** Tamanho do contexto como o banco mede (o texto do jsonb tem um espaço depois de cada ":" e ","). */
const bytesCtx = (x: unknown): number => { const s = JSON.stringify(x); return new TextEncoder().encode(s).length + (s.match(/[:,]/g)?.length ?? 0); };
/** Encurta a descrição até caber (as fotos e os campos curtos sempre cabem). */
function caber(x: CtxAnunciar): CtxAnunciar {
  if (!x || typeof x !== 'object' || !('f' in x)) return x;
  const y = { ...x };
  // Corta linhas inteiras do fim (a lista de peças não fica com linha pela metade); só depois letras.
  while (y.d && y.d.includes('\n') && bytesCtx(y) > CONTEXTO_MAX) y.d = y.d.slice(0, y.d.lastIndexOf('\n')).trim();
  while (y.d && y.d.length > 10 && bytesCtx(y) > CONTEXTO_MAX) y.d = y.d.slice(0, Math.max(10, y.d.length - 40)).trim();
  return y;
}

/** Contexto lido do banco: só o que tem a forma certa passa (o banco guarda o que o próprio BFF escreveu, mas sem confiar). */
export function lerCtx(v: Record<string, unknown>): CtxAnunciar {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const f = Array.isArray(v.f) ? v.f.filter((x): x is string => typeof x === 'string' && UUID.test(x)).slice(0, FOTOS_MAX) : [];
  const x: CtxAnunciar = { f };
  if (v.e === 1 || v.e === 2) x.e = v.e;
  if (typeof v.t === 'string' && v.t in ROTULO_TIPO) x.t = v.t as TipoPeca;
  if (typeof v.ti === 'string') x.ti = v.ti.slice(0, 120);
  if (typeof v.s === 'string') x.s = v.s.slice(0, 120);
  if (v.c && typeof v.c === 'object' && !Array.isArray(v.c)) {
    x.c = Object.fromEntries(Object.entries(v.c as Record<string, unknown>).filter(([k, y]) => /^[a-z_]{1,20}$/.test(k) && (typeof y === 'string' || typeof y === 'number')).slice(0, 10)) as Campos;
  }
  if (Array.isArray(v.ia)) x.ia = v.ia.filter((z): z is string => typeof z === 'string' && /^[a-z_]{1,20}$/.test(z)).slice(0, 10);
  if (v.p === null || (typeof v.p === 'number' && Number.isSafeInteger(v.p))) x.p = v.p as number | null;
  if (typeof v.d === 'string') x.d = v.d.slice(0, DESCRICAO_MAX);
  if (v.r === true) x.r = true;
  if (v.g === 1) x.g = 1;
  if (typeof v.q === 'number' && Number.isInteger(v.q) && v.q >= 2 && v.q <= 20 && typeof v.lp === 'string') { x.q = v.q; x.lp = v.lp.slice(0, LISTA_MAX); }
  return x;
}

/* ------------------------------------------------------------------ perguntas de cada etapa */
function perguntaTitulo(x: CtxAnunciar, pre: string[] = []): Passo {
  const sug = x.ti ?? x.s;
  if (sug) {
    const de = x.ti ? 'O título está assim' : 'Pela foto, a IA sugeriu este título (confira)';
    return responder([...pre, comOpcoes(`${de}:\n*${sug}*\n\nToque em *Usar este título* ou escreva outro.`, [OP.usarTitulo, OP.voltar, OP.cancelar])], 'anunciar_titulo', x);
  }
  return responder([...pre, comOpcoes(PERGUNTA_TITULO, [OP.voltar, OP.cancelar])], 'anunciar_titulo', x);
}
const perguntaPreco = (x: CtxAnunciar, pre: string[] = []): Passo =>
  responder([...pre, comOpcoes(x.p !== undefined ? `${PERGUNTA_PRECO}\nAgora está: *${formatarPreco(x.p)}*.` : PERGUNTA_PRECO, [OP.combinar, OP.voltar, OP.cancelar])], 'anunciar_preco', x);
function perguntaDescricao(x: CtxAnunciar, pre: string[] = []): Passo {
  const sug = descricaoSugerida(x);
  const texto = sug ? `${PERGUNTA_DESCRICAO}\n\nSugestão com os dados da foto:\n_${sug}_` : PERGUNTA_DESCRICAO;
  return responder([...pre, comOpcoes(texto, [...(sug ? [OP.usarDescricao] : []), OP.pular, OP.voltar, OP.cancelar])], 'anunciar_descricao', x);
}
const perguntaResumo = (x: CtxAnunciar, pre: string[] = []): Passo => responder([...pre, textoResumo(x)], 'anunciar_confirmar', x);

/** Resumo antes de publicar. */
export function textoResumo(x: CtxAnunciar): string {
  const linhas = [`*Título:* ${x.ti ?? '(falta)'}`, `*Preço:* ${formatarPreco(x.p ?? null)}`, `*Descrição:* ${x.d ?? DESCRICAO_PADRAO}`, `*Fotos:* ${x.f.length}`,
    ...(x.q ? [`*Peças:* ${x.q} (lote de coleção)`] : [])];
  const daIa = x.g && x.t && x.ia?.includes('tipo')
    ? `\n\nPela foto, a IA também preencheu (aparece no anúncio): ${[ROTULO_TIPO[x.t], ...Object.entries(x.c ?? {}).map(([k, v]) => `${rotuloDo(x.t, k)} ${v}`)].join(' · ')}.`
    : '';
  const fim = '\n\nTocando em *Publicar*, você confirma que a peça é sua e não é item proibido.';
  const ops = [OP.publicar, ...(x.q ? [OP.umaPeca] : []), ...(daIa ? [OP.apagarIa] : []), OP.voltar, OP.cancelar];
  return comOpcoes(`Confira o anúncio:\n\n${linhas.join('\n')}${daIa}${fim}`, ops);
}

/** Um passo da conversa de anúncio (estado "anunciar_*"). CANCELAR e MENU são tratados antes, no interpretar. */
export function passoAnunciar(estado: string, x: CtxAnunciar, texto: string): Passo {
  const n = norm(texto);
  const voltar = ehOp(n, OP.voltar, 'VOLTAR ETAPA', 'ANTERIOR');
  switch (estado) {
    case 'anunciar_fotos': {
      if (ehOp(n, OP.refazer, 'REFAZER', 'REFAZER FOTOS', 'NOVAS FOTOS')) return { acao: 'refazer', contexto: x };
      const y = { ...x }; delete y.e;
      if (ehOp(n, OP.continuar, 'PRONTO', 'PRONTA', 'FIM', 'SEGUIR')) {
        if (x.f.length < FOTOS_MIN) return responder([`Preciso de pelo menos ${FOTOS_MIN} fotos.`, textoFotos(y)], estado, y);
        // Voltou das etapas seguintes: segue com o que já tinha (a IA não roda de novo).
        return x.g || x.ti ? perguntaTitulo(y) : { acao: 'identificar', contexto: y };
      }
      return responder([textoFotos(x)], estado, y);
    }
    case 'anunciar_titulo': {
      if (voltar) return responder([textoFotos(x)], 'anunciar_fotos', x);
      const sug = x.ti ?? x.s;
      let ti: string;
      if (ehOp(n, OP.usarTitulo, 'USAR', 'SIM', 'OK') && sug) ti = sug;
      else {
        const v = textoOk(texto, 5, 120, 'O título');
        if (!v.ok) return perguntaTitulo(x, [v.msg]);
        ti = v.v;
      }
      const daIa = x.s !== undefined && ti === x.s;
      const ia = (x.ia ?? []).filter((k) => k !== 'titulo');
      const y: CtxAnunciar = { ...x, ti, ...(x.g ? { ia: daIa ? [...ia, 'titulo'] : ia } : {}) };
      if (!x.ia?.includes('tipo')) y.t = tipoPeloTitulo(ti);
      return perguntaPreco(y);
    }
    case 'anunciar_preco': {
      if (voltar) return perguntaTitulo(x);
      const p = lerPreco(texto);
      if (p === 'invalido') return perguntaPreco(x, ['Não entendi o preço (mínimo R$ 1,00).']);
      return perguntaDescricao({ ...x, p });
    }
    case 'anunciar_descricao': {
      if (voltar) return perguntaPreco(x);
      // Pular num lote guarda pelo menos a lista das peças que a IA viu.
      if (ehOp(n, OP.pular, 'NAO', 'SEM DESCRICAO')) return perguntaResumo({ ...x, d: (x.lp && descricaoSugerida(x)) || DESCRICAO_PADRAO });
      if (ehOp(n, OP.usarDescricao, 'USAR A SUGESTAO', 'USAR SUGESTAO')) {
        const sug = descricaoSugerida(x);
        if (sug) return perguntaResumo({ ...x, d: sug });
      }
      const v = textoOk(texto, 10, DESCRICAO_MAX, 'A descrição');
      if (!v.ok) return perguntaDescricao(x, [v.msg]);
      return perguntaResumo({ ...x, d: v.v });
    }
    case 'anunciar_confirmar': {
      if (voltar) return perguntaDescricao(x);
      if (ehOp(n, OP.publicar, 'SALVAR', 'CONFIRMAR')) return faltando(x).length ? perguntaTitulo(x, ['Falta o título.']) : { acao: 'publicar', contexto: x };
      if (ehOp(n, OP.umaPeca, 'UMA PECA', 'PECA AVULSA') && x.q) {
        const y: CtxAnunciar = { ...x }; delete y.q; delete y.lp;
        // A descrição sugerida do lote (ou a do Pular) vira a da peça avulsa; a escrita pela pessoa fica como está.
        if (x.d && x.d === descricaoSugerida(x)) y.d = descricaoSugerida(y) ?? DESCRICAO_PADRAO;
        return perguntaResumo(y, ['Pronto, o anúncio fica como peça avulsa.']);
      }
      if (ehOp(n, OP.apagarIa) && x.ti) {
        // Some o que a IA preencheu por baixo; o tipo volta a sair do título. A IA rodou: a conferência (sem campos) continua.
        const y: CtxAnunciar = { ...x, t: tipoPeloTitulo(x.ti), c: {}, ia: [] };
        return perguntaResumo(y, ['Pronto, apaguei os dados que a IA tinha preenchido.']);
      }
      return perguntaResumo(x, ['Toque numa opção abaixo.']);
    }
    default:
      return responder([textoFotos(x)], 'anunciar_fotos', x);
  }
}

/**
 * Depois do Continuar: com a sugestão da IA, guarda tipo e dados da peça (por baixo) e oferece o título dela; sem ela (sem consentimento,
 * IA fora, limite), pede o título. `iaRodou`: a sugestão ficou gravada na foto (A55: conferir ao publicar).
 */
export function aposIdentificar(x: CtxAnunciar, s: SugestaoIa | null, iaRodou: boolean): Passo {
  const base: CtxAnunciar = { f: x.f, ...(x.r ? { r: true } : {}), ...(iaRodou ? { g: 1 as const } : {}) };
  // Várias peças na mesma foto (07/12/2026): o anúncio vira lote de coleção e a lista entra na descrição sugerida.
  const lista = listaPecas(s);
  if (lista) Object.assign(base, lista);
  const avisoLote = lista ? [`Pela foto, a IA viu *${lista.q} peças*:\n${lista.lp}\n\nVou anunciar como *lote* (no resumo dá para mudar para peça avulsa).`] : [];
  if (!s?.tipo) {
    const pre = iaRodou ? (lista ? 'Fotos recebidas!' : 'A IA não reconheceu a peça pela foto. Sem problema:') : 'Fotos recebidas!';
    return perguntaTitulo(base, [pre, ...avisoLote]);
  }
  const t = s.tipo;
  const c: Campos = {};
  const usados: string[] = ['tipo'];
  for (const k of CAMPOS_IA_ITEM) {
    const def = camposDo(t).find((d) => d.chave === k);
    const v = s.campos[k];
    if (!def || v === undefined) continue;
    if (def.opcoes && !def.opcoes.includes(String(v))) continue;
    if (typeof v === 'string' && !textoOk(v, 1, k === 'denominacao' ? 80 : 60, k).ok) continue;
    c[k] = v;
    usados.push(k);
  }
  const titulo = s.titulo ? textoOk(s.titulo, 5, 120, 'O título') : null;
  return perguntaTitulo({ ...base, t, c, ia: usados, ...(titulo?.ok ? { s: titulo.v } : {}) }, avisoLote);
}

/** Peças que a IA listou (2 ou mais), numeradas e conferidas pelo filtro de contato; a lista cabe em LISTA_MAX. */
export function listaPecas(s: SugestaoIa | null): { q: number; lp: string } | null {
  const pecas = (s?.pecas ?? []).map((p) => textoOk(p.descricao, 1, 120, 'A peça')).filter((v): v is { ok: true; v: string } => v.ok).map((v) => v.v);
  if (pecas.length < 2) return null;
  let lp = '';
  pecas.forEach((d, i) => {
    const linha = `${lp ? '\n' : ''}${i + 1}. ${d}`;
    if (lp.length + linha.length <= LISTA_MAX) lp += linha;
  });
  return { q: pecas.length, lp };
}

/** Várias peças na foto: lote de coleção (vendido junto); senão, peça avulsa. */
export const categoriaDe = (x: CtxAnunciar): 'lote_colecao' | 'peca_avulsa' => (x.q ? 'lote_colecao' : 'peca_avulsa');

/** Corpo do anúncio (PUT /meus-anuncios/:id) a partir da conversa. */
export function corpoAnuncio(x: CtxAnunciar, versao: number, comFotos: boolean): Record<string, unknown> {
  const titulo = x.ti ?? '';
  return {
    tipo: x.t ?? tipoPeloTitulo(titulo), categoria: categoriaDe(x), titulo, descricao: x.d ?? DESCRICAO_PADRAO, preco_centavos: x.p ?? null, quantidade: x.q ?? 1, replica: x.r === true,
    campos_dominio: x.c ?? {}, declaracao_itens_proibidos: true, versao,
    ...(comFotos ? {
      fotos: x.f.slice(0, FOTOS_MAX).map((id, i) => ({ id, papel: i === 0 ? 'anverso' : i === 1 ? 'reverso' : 'detalhe', ordem: i, alt: `Foto ${i + 1} da peça: ${titulo}`.slice(0, 180) }))
    } : {})
  };
}
