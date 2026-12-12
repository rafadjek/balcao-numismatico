/**
 * "Anunciar pelo WhatsApp" (opção do menu): a conversa, sem banco e sem rede.
 * 08/12/2026 (pedido do Rafael depois de testar): fotos (1 a 5, todas de uma vez) → "aguarde" → a IA olha TODAS as fotos e escreve o
 * texto do anúncio, no jeito dos vendedores de numismática → a pessoa confere e manda o preço (ou escreve outro texto) → resumo → Publicar.
 * Sem pergunta de título: o título do site sai da 1ª linha do texto (tituloDe). Sem a IA (sem consentimento, fora do ar, limite),
 * a pessoa escreve o texto. Tipo, país, denominação e os outros dados da peça não são perguntados: a IA os preenche por baixo quando
 * reconhece a peça; sem ela, o tipo sai do título (tipoPeloTitulo). Cancelar (ou MENU) apaga as fotos.
 * O que precisa de banco (foto, IA, publicar, cancelar, refazer fotos) volta como "ação" para a rota (rotas-m3.ts) executar.
 * O contexto vai para balcao.wa_sessao (até 2000 bytes, 2 h): só ids de foto e o que a pessoa respondeu para o anúncio.
 */
import { textoPublico } from '@balcao/shared/contratos';
import { tipoPeloTitulo, type SugestaoIa } from '@balcao/shared/dominio';
import { formatarPreco } from './rotas-negociacao.ts';
import { TIPOS_PECA } from './rotas-anuncios.ts';
import { comOpcoes, semMarca } from './robo-menu.ts';

export type TipoPeca = 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outro';
type Campos = Record<string, string | number>;

/** Contexto da conversa de anúncio (chaves curtas: cabe nos 2000 bytes da wa_sessao). */
export interface CtxAnunciar {
  /** ids das fotos, na ordem (a 1ª é a capa) */
  f: string[];
  /** 1 = uma foto do último lote não chegou; 2 = o espaço de fotos do Balcão está cheio (trava de 95%). O fim do lote avisa. */
  e?: 1 | 2;
  /** 1 = um lote de fotos está chegando e o "aguarde" já foi (não repete a cada foto) */
  b?: 1;
  /** texto do anúncio (vai inteiro para a descrição; a 1ª linha vira o título do site); m = 1: escrito pela pessoa (fotos novas não o trocam) */
  d?: string;
  m?: 1;
  /** tipo e campos do item (só da IA; sem ela o tipo sai do título) */
  t?: TipoPeca;
  c?: Campos;
  /** preço em centavos (null = a combinar), réplica */
  p?: number | null;
  r?: boolean;
  /** 1 = a IA rodou nas fotos (a conferência é obrigatória ao publicar, A55); campos que vieram dela */
  g?: 1;
  ia?: string[];
  /** faixa de mercado da peça, pronta para mostrar ("R$ 73 a R$ 94", 0510); some quando a pessoa troca o texto */
  v?: string;
  /** várias peças nas fotos (IA): quantas; o anúncio vira lote de coleção */
  q?: number;
}

export const FOTOS_MIN = 1;
export const FOTOS_MAX = 5; // 08/12/2026: era 8 (Rafael: menos fotos, anúncio mais rápido)
export const DESCRICAO_MAX = 1000;
const CONTEXTO_MAX = 1900; // a wa_sessao aceita 2000 bytes no texto do jsonb (que tem espaços a mais)

/** Rótulos das opções (o toque na enquete volta como este texto; digitado também vale). */
export const OP = {
  continuar: 'Continuar', refazer: 'Refazer as fotos', voltar: 'Voltar', cancelar: 'Cancelar anúncio',
  combinar: 'A combinar', publicar: 'Publicar', mudar: 'Mudar texto ou preço', apagarIa: 'Apagar os dados da IA', umaPeca: 'É uma peça só'
} as const;

export const TEXTO_ANUNCIAR_INICIO = comOpcoes([
  'Vamos anunciar! Mande as *fotos* da peça (de 1 a 5), *todas de uma vez* (pode selecionar várias na galeria).',
  'Eu olho as fotos e escrevo o anúncio para você conferir.'
].join('\n'), [OP.cancelar, 'Voltar ao menu']);
export const TEXTO_ANUNCIAR_CANCELADO = 'Pronto, cancelei o anúncio e apaguei as fotos.';
/** Sai na 1ª foto de cada lote, para a pessoa saber que está andando (pedido do Rafael, 08/12/2026). */
export const TEXTO_AGUARDE = 'Recebi as fotos! Aguarde um instante, estou processando as fotos e já te mando o anúncio pronto.';
/** Aviso de foto que faltou no lote (vai junto com o anúncio). */
export const avisoFotos = (x: Pick<CtxAnunciar, 'e'>): string | null =>
  x.e === 2 ? 'O espaço para fotos do Balcão está cheio por agora: não consegui guardar todas. Tente de novo mais tarde.'
    : x.e ? 'Uma das fotos não chegou. Se faltou alguma, mande de novo.' : null;
/** Resumo das fotos (quando a pessoa escreve algo na etapa das fotos, ou quando nenhuma foto do lote chegou). */
export function textoFotos(x: CtxAnunciar): string {
  const n = x.f.length;
  const falhou = avisoFotos(x);
  const fim = falhou ? `\n${falhou}` : '';
  if (n === 0) return comOpcoes(`Mande as fotos da peça (de 1 a 5, todas de uma vez).${fim}`, [OP.cancelar, 'Voltar ao menu']);
  const mais = n >= FOTOS_MAX ? 'Esse é o máximo.' : 'Se quiser, mande mais.';
  return comOpcoes(`Recebi ${n} foto${n > 1 ? 's' : ''}. ${mais}${fim}\n\nToque em *Continuar* para seguir.`, [OP.continuar, OP.refazer, OP.cancelar]);
}
export const TEXTO_FOTO_FORA = 'Para anunciar uma peça, escolha *Anunciar uma peça* (ou *Quero vender também*) no menu e mande as fotos depois.';
export const TEXTO_SO_FOTO = 'Para o anúncio eu só consigo usar fotos (JPEG, PNG ou WebP). Mande a foto da peça.';
export const TEXTO_FOTO_GRANDE = 'Essa foto passou de 8 MB. Mande uma foto menor (pela câmera do WhatsApp ela já sai no tamanho certo).';
export const TEXTO_FOTO_FALHOU = 'Não consegui receber essa foto. Mande de novo, por favor.';
export const TEXTO_MIDIA_FORA = 'Por aqui eu leio texto e, para anunciar, fotos. Escolha uma opção:';
export const TEXTO_FOTOS_DEPOIS = 'Já recebi as fotos. Para juntar mais, toque em *Mudar texto ou preço* e mande as fotos.';
const EXEMPLO_TEXTO = 'Moeda 1 Cruzeiro 1945\nBrasil, República\nBronze-alumínio\nEstado: MBC';
/** Descrição de quem não escreveu nada além do mínimo (não deveria acontecer: o texto é obrigatório). */
export const DESCRICAO_PADRAO = 'Anúncio feito pelo WhatsApp. O estado de conservação é o que aparece nas fotos.';

const ROTULO_TIPO: Record<TipoPeca, string> = { moeda: 'Moeda', cedula: 'Cédula', selo: 'Selo', medalha: 'Medalha', outro: 'Outros' };
/** Campos que a IA pode preencher (lista branca do item, item_campo_ok); período de moeda só da lista. */
const CAMPOS_IA_ITEM = ['pais', 'denominacao', 'periodo', 'ano', 'material'] as const;

type DefCampo = { chave: string; rotulo: string; tipo: string; obrigatorio: boolean; opcoes?: string[] };
const camposDo = (t: TipoPeca): DefCampo[] => (TIPOS_PECA.tipos.find((x) => x.tipo === t)?.campos ?? []) as DefCampo[];
/** O que ainda falta para publicar: só o texto (o preço sempre tem resposta antes do resumo). */
export const faltando = (x: CtxAnunciar): string[] => (x.d ? [] : ['texto']);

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

/** Texto curto de uma linha: tamanho e o filtro de contato do site (sem telefone, e-mail ou link). */
function textoOk(t: string, min: number, max: number, nome: string): { ok: true; v: string } | { ok: false; msg: string } {
  const v = limpo(t);
  if (v.length < min || v.length > max) return { ok: false, msg: `${nome} precisa ter de ${min} a ${max} letras.` };
  if (!textoPublico(min, max).safeParse(v).success) return { ok: false, msg: `${nome} não pode ter telefone, e-mail, link ou @usuário. O contato acontece pelo site.` };
  return { ok: true, v };
}

/** Texto do anúncio (várias linhas): as quebras ficam, os espaços de cada linha são juntados; mesmo filtro de contato do site. */
export function textoAnuncioOk(t: string): { ok: true; v: string } | { ok: false; msg: string } {
  const v = t.replace(/\r/g, '').split('\n').map((l) => l.replace(/[\t ]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (v.replace(/\s/g, '').length < 10 || v.length > DESCRICAO_MAX) return { ok: false, msg: `O texto do anúncio precisa ter de 10 a ${DESCRICAO_MAX} letras.` };
  if (!textoPublico(10, DESCRICAO_MAX).safeParse(v).success) return { ok: false, msg: 'O texto não pode ter telefone, e-mail, link ou @usuário. O contato acontece pelo site.' };
  return { ok: true, v };
}

/** Título do site: a 1ª linha do texto (sem marcador de lista), até 120 letras, cortada no fim de uma palavra. */
export function tituloDe(d: string): string {
  const linha = d.split('\n').map((l) => l.replace(/^[\s•*\-–·]+/, '').trim()).find((l) => l.length > 0) ?? '';
  const base = linha.length >= 5 ? linha : limpo(d);
  if (base.length <= 120) return base;
  const corte = base.slice(0, 120);
  const i = corte.lastIndexOf(' ');
  return (i >= 60 ? corte.slice(0, i) : corte).replace(/[\s,;:–-]+$/, '');
}

/** Texto montado com os campos da IA, quando ela reconheceu a peça mas não escreveu o texto. Null se não achou nada útil. */
export function textoDosCampos(s: SugestaoIa | null): string | null {
  if (!s?.tipo) return null;
  const c = s.campos;
  const linhas = [
    [ROTULO_TIPO[s.tipo] === 'Outros' ? 'Peça' : ROTULO_TIPO[s.tipo], c.denominacao, c.ano].filter((v) => v !== undefined).join(' '),
    [c.pais, c.periodo].filter(Boolean).join(', '),
    c.material ?? '',
    s.conservacao ? `Estado: ${s.conservacao}` : ''
  ].filter((l) => l.trim().length > 0);
  const v = textoAnuncioOk(linhas.join('\n'));
  return v.ok ? v.v : null;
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
/** Encurta o texto até caber (as fotos e os campos curtos sempre cabem): primeiro os campos da IA, depois linhas do fim do texto. */
export function caber(x: CtxAnunciar): CtxAnunciar {
  if (!x || typeof x !== 'object' || !('f' in x)) return x;
  const y = { ...x };
  if (bytesCtx(y) > CONTEXTO_MAX && y.c && Object.keys(y.c).length) { y.c = {}; y.ia = (y.ia ?? []).filter((k) => k === 'tipo'); }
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
  if (v.b === 1) x.b = 1;
  if (typeof v.t === 'string' && v.t in ROTULO_TIPO) x.t = v.t as TipoPeca;
  if (typeof v.d === 'string') { const d = textoAnuncioOk(v.d.slice(0, DESCRICAO_MAX)); if (d.ok) x.d = d.v; }
  if (v.m === 1 && x.d) x.m = 1;
  if (v.c && typeof v.c === 'object' && !Array.isArray(v.c)) {
    x.c = Object.fromEntries(Object.entries(v.c as Record<string, unknown>).filter(([k, y]) => /^[a-z_]{1,20}$/.test(k) && (typeof y === 'string' || typeof y === 'number')).slice(0, 10)) as Campos;
  }
  if (Array.isArray(v.ia)) x.ia = v.ia.filter((z): z is string => typeof z === 'string' && /^[a-z_]{1,20}$/.test(z)).slice(0, 10);
  if (v.p === null || (typeof v.p === 'number' && Number.isSafeInteger(v.p))) x.p = v.p as number | null;
  if (v.r === true) x.r = true;
  if (v.g === 1) x.g = 1;
  if (typeof v.v === 'string' && /^(a partir de )?R\$ [\d.]{1,12}( a R\$ [\d.]{1,12})?$/.test(v.v)) x.v = v.v;
  if (typeof v.q === 'number' && Number.isInteger(v.q) && v.q >= 2 && v.q <= 20) x.q = v.q;
  return x;
}

/* ------------------------------------------------------------------ perguntas de cada etapa */
const PERGUNTA_PRECO = 'Está certo? Mande o *valor* em reais (exemplo: *35* ou *35,90*) ou toque em *A combinar*.\nPara mudar o texto, copie, edite e mande de volta.';
/** O que a etapa do texto aceita (quando a pessoa escreve algo que não dá para usar: só isso, sem repetir o anúncio). */
const ACEITO_TEXTO = 'Aqui eu aceito o *valor* em reais (exemplo: *35* ou *35,90*), *A combinar* ou o texto do anúncio inteiro, já editado (pelo menos 10 letras).';
const OPS_TEXTO = [OP.combinar, OP.refazer, OP.cancelar];
/**
 * Com o texto pronto: o texto sozinho numa mensagem (para copiar e editar) e, na seguinte, só a pergunta do valor (pedido do Rafael,
 * 08/12/2026: sem explicar lote/peça avulsa nem o que a IA viu). Os avisos de antes vão juntos numa mensagem. Sem texto, pede o texto.
 */
export function perguntaTexto(x: CtxAnunciar, pre: string[] = []): Passo {
  if (!x.d) {
    return responder([...pre, comOpcoes(`Escreva o *texto do anúncio*: o que é a peça, ano, país, detalhes e estado. Por exemplo:\n\n${EXEMPLO_TEXTO}`, [OP.refazer, OP.cancelar])], 'anunciar_texto', x);
  }
  const agora = x.p !== undefined ? `\nValor agora: *${formatarPreco(x.p)}*.` : '';
  return responder([...(pre.length ? [pre.join('\n')] : []), semMarca(x.d), comOpcoes(`${x.v && !x.q ? `Mercado (estimativa): *${x.v}*\n` : ''}${PERGUNTA_PRECO}${agora}`, OPS_TEXTO)], 'anunciar_texto', x);
}
/** Resposta que não deu para usar na etapa do texto: o motivo e o que é aceito, sem mostrar o anúncio de novo. */
const naoEntendiTexto = (x: CtxAnunciar, motivo: string): Passo => responder([comOpcoes(`${motivo}\n${ACEITO_TEXTO}`, OPS_TEXTO)], 'anunciar_texto', x);
const perguntaResumo = (x: CtxAnunciar, pre: string[] = []): Passo => responder([...pre, textoResumo(x)], 'anunciar_confirmar', x);

const OPS_RESUMO = [OP.publicar, OP.mudar, OP.cancelar];
/**
 * Resumo antes de publicar: valor e fotos, sem repetir o texto (a pessoa acabou de vê-lo) nem explicar lote ou o que a IA preencheu por
 * baixo (pedido do Rafael, 08/12/2026). "É uma peça só" e "Apagar os dados da IA" seguem valendo se forem escritos.
 */
export function textoResumo(x: CtxAnunciar): string {
  return comOpcoes(`Tudo pronto para publicar:\n*Valor:* ${formatarPreco(x.p ?? null)}\n*Fotos:* ${x.f.length}\n\nTocando em *Publicar*, você confirma que a peça é sua e não é item proibido.`, OPS_RESUMO);
}

/** Um passo da conversa de anúncio (estado "anunciar_*"). CANCELAR e MENU são tratados antes, no interpretar. */
export function passoAnunciar(estado: string, x: CtxAnunciar, texto: string): Passo {
  const n = norm(texto);
  const voltar = ehOp(n, OP.voltar, OP.mudar, 'VOLTAR ETAPA', 'ANTERIOR', 'MUDAR', 'EDITAR');
  const refazer = ehOp(n, OP.refazer, 'REFAZER', 'REFAZER FOTOS', 'NOVAS FOTOS');
  switch (estado) {
    case 'anunciar_fotos': {
      if (refazer) return { acao: 'refazer', contexto: x };
      const y = { ...x }; delete y.e;
      if (ehOp(n, OP.continuar, 'PRONTO', 'PRONTA', 'FIM', 'SEGUIR')) {
        if (x.f.length < FOTOS_MIN) return responder(['Mande pelo menos uma foto da peça.', textoFotos(y)], estado, y);
        return { acao: 'identificar', contexto: y };
      }
      return responder([textoFotos(x)], estado, y);
    }
    case 'anunciar_texto': {
      if (refazer) return { acao: 'refazer', contexto: x };
      if (voltar) return perguntaTexto(x);
      const p = lerPreco(texto);
      if (p !== 'invalido') {
        if (!x.d) return perguntaTexto(x, ['Primeiro o texto do anúncio; o valor vem depois.']);
        return perguntaResumo({ ...x, p });
      }
      const v = textoAnuncioOk(texto);
      // Com o texto pronto, o que não deu para usar recebe só o motivo e o que é aceito (sem repetir o anúncio); sem texto, pede o texto.
      if (!v.ok) {
        if (!x.d) return perguntaTexto(x, [v.msg]);
        return naoEntendiTexto(x, texto.replace(/\s/g, '').length < 10 ? 'Não entendi o valor (mínimo R$ 1,00).' : v.msg);
      }
      // Texto novo da pessoa: com preço já dado (voltou do resumo), vai direto ao resumo.
      const y: CtxAnunciar = { ...x, d: v.v, m: 1 }; delete y.v;
      if (!x.ia?.includes('tipo')) y.t = tipoPeloTitulo(tituloDe(v.v));
      return x.p !== undefined ? perguntaResumo(y, ['Texto trocado.']) : perguntaTexto(y);
    }
    case 'anunciar_confirmar': {
      if (voltar) return perguntaTexto(x);
      if (ehOp(n, OP.publicar, 'SALVAR', 'CONFIRMAR')) return faltando(x).length ? perguntaTexto(x, ['Falta o texto do anúncio.']) : { acao: 'publicar', contexto: x };
      if (ehOp(n, OP.umaPeca, 'UMA PECA', 'PECA AVULSA') && x.q) {
        const y: CtxAnunciar = { ...x }; delete y.q;
        return perguntaResumo(y, ['Pronto, o anúncio fica como peça avulsa.']);
      }
      if (ehOp(n, OP.apagarIa) && x.d) {
        // Some o que a IA preencheu por baixo; o tipo volta a sair do título. A IA rodou: a conferência (sem campos) continua.
        const y: CtxAnunciar = { ...x, t: tipoPeloTitulo(tituloDe(x.d)), c: {}, ia: [] };
        return perguntaResumo(y, ['Pronto, apaguei os dados que a IA tinha preenchido por baixo. O texto fica como está.']);
      }
      // Não entendeu: só o que é aceito, sem repetir o resumo.
      return responder([comOpcoes('Não entendi. Toque em *Publicar* para pôr o anúncio no ar, em *Mudar texto ou preço* para mudar, ou em *Cancelar anúncio*.', OPS_RESUMO)], estado, x);
    }
    default:
      return responder([textoFotos(x)], 'anunciar_fotos', x);
  }
}

/**
 * Depois das fotos: com a sugestão da IA, guarda tipo e dados da peça (por baixo) e mostra o texto que ela escreveu (ou, sem texto, um
 * montado com os campos); sem ela (sem consentimento, IA fora, limite), pede o texto. `iaRodou`: a sugestão ficou gravada (A55).
 * Fotos novas depois do texto: a IA escreve de novo, a menos que a pessoa já tenha escrito o texto dela (m) — aí só soma as fotos.
 */
export function aposIdentificar(x: CtxAnunciar, s: SugestaoIa | null, iaRodou: boolean, pre: string[] = [], mercado?: string): Passo {
  // Fotos a mais depois do texto e a IA não respondeu desta vez (limite, tempo, resposta inválida): fica tudo como estava (texto, dados
  // e a marca de que a IA já rodou, senão a conferência obrigatória da 1ª rodada travaria o Publicar); só as fotos novas entram.
  if ((!iaRodou || !s || (!s.tipo && !s.texto)) && x.d) {
    const y: CtxAnunciar = { ...x }; delete y.b; delete y.e;
    return perguntaTexto(y, [...pre, `Juntei as fotos: agora são ${x.f.length}.`]);
  }
  const base: CtxAnunciar = { f: x.f, ...(x.r ? { r: true } : {}), ...(x.p !== undefined ? { p: x.p } : {}), ...(iaRodou || x.g ? { g: 1 as const } : {}), ...(mercado ? { v: mercado } : {}) };
  const q = contarPecas(s);
  if (q) base.q = q;
  const texto = s?.texto ? textoAnuncioOk(s.texto) : null;
  const d = texto?.ok ? texto.v : textoDosCampos(s);
  if (d) base.d = d;
  if (!s?.tipo) {
    const aviso = iaRodou && !d ? ['Não consegui reconhecer a peça pelas fotos. Sem problema:'] : [];
    return perguntaTexto(base, [...pre, ...aviso]);
  }
  const t = s.tipo;
  const c: Campos = {};
  const usados: string[] = ['tipo'];
  for (const k of CAMPOS_IA_ITEM) {
    const def = camposDo(t).find((dd) => dd.chave === k);
    const v = s.campos[k];
    if (!def || v === undefined) continue;
    if (def.opcoes && !def.opcoes.includes(String(v))) continue;
    if (typeof v === 'string' && !textoOk(v, 1, k === 'denominacao' ? 80 : 60, k).ok) continue;
    c[k] = v;
    usados.push(k);
  }
  return perguntaTexto({ ...base, t, c, ia: usados }, pre);
}

/** Peças diferentes que a IA listou (2 ou mais = lote de coleção). */
export function contarPecas(s: SugestaoIa | null): number | null {
  const n = (s?.pecas ?? []).filter((p) => textoOk(p.descricao, 1, 120, 'A peça').ok).length;
  return n >= 2 ? Math.min(n, 20) : null;
}

/** Várias peças nas fotos: lote de coleção (vendido junto); senão, peça avulsa. */
export const categoriaDe = (x: CtxAnunciar): 'lote_colecao' | 'peca_avulsa' => (x.q ? 'lote_colecao' : 'peca_avulsa');

/** Papel de cada foto: 1 foto só = anverso (0500: ela basta); com 2 ou mais, anverso, reverso e detalhes. */
const papelDa = (i: number): 'anverso' | 'reverso' | 'detalhe' => (i === 0 ? 'anverso' : i === 1 ? 'reverso' : 'detalhe');

/** Corpo do anúncio (PUT /meus-anuncios/:id) a partir da conversa. */
export function corpoAnuncio(x: CtxAnunciar, versao: number, comFotos: boolean): Record<string, unknown> {
  const descricao = x.d ?? DESCRICAO_PADRAO;
  const titulo = tituloDe(descricao);
  return {
    tipo: x.t ?? tipoPeloTitulo(titulo), categoria: categoriaDe(x), titulo, descricao, preco_centavos: x.p ?? null, quantidade: x.q ?? 1, replica: x.r === true,
    campos_dominio: x.c ?? {}, declaracao_itens_proibidos: true, versao,
    ...(comFotos ? {
      fotos: x.f.slice(0, FOTOS_MAX).map((id, i) => ({ id, papel: papelDa(i), ordem: i, alt: `Foto ${i + 1} da peça: ${titulo}`.slice(0, 180) }))
    } : {})
  };
}
