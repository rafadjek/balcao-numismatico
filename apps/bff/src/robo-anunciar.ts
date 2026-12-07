/**
 * "Anunciar pelo WhatsApp" (opção 6 do robô): a conversa, sem banco e sem rede.
 * Fotos (2 a 8, a 1ª é a capa) → PRONTO → IA pela 1ª foto (se a conta aceitou e a IA respondeu) ou tipo, título e campos obrigatórios
 * um por um → preço → descrição (ou PULAR) → resumo → PUBLICAR. CANCELAR (ou MENU) em qualquer ponto apaga as fotos.
 * O que precisa de banco (foto, IA, publicar, cancelar) volta como "ação" para a rota (rotas-m3.ts) executar.
 * O contexto vai para balcao.wa_sessao (até 2000 bytes, 2 h): só ids de foto e o que a pessoa respondeu para o anúncio.
 */
import { textoPublico } from '@balcao/shared/contratos';
import type { SugestaoIa } from '@balcao/shared/dominio';
import { formatarPreco } from './rotas-negociacao.ts';
import { TIPOS_PECA } from './rotas-anuncios.ts';

export type TipoPeca = 'moeda' | 'cedula' | 'selo' | 'medalha' | 'outro';
type Campos = Record<string, string | number>;

/** Contexto da conversa de anúncio (chaves curtas: cabe nos 2000 bytes da wa_sessao). */
export interface CtxAnunciar {
  /** ids das fotos, na ordem (a 1ª é a capa) */
  f: string[];
  /** tipo, título, campos do item */
  t?: TipoPeca;
  ti?: string;
  c?: Campos;
  /** campos obrigatórios ainda por perguntar (o 1º é a pergunta atual) e os pulados */
  q?: string[];
  x?: string[];
  /** preço em centavos (null = a combinar), descrição, réplica */
  p?: number | null;
  d?: string;
  r?: boolean;
  /** 1 = a IA sugeriu pela foto (a conferência é obrigatória ao publicar, A55); campos que vieram dela */
  g?: 1;
  ia?: string[];
}

export const FOTOS_MIN = 2;
export const FOTOS_MAX = 8;
const DESCRICAO_MAX = 500;
const CONTEXTO_MAX = 1900; // a wa_sessao aceita 2000 bytes no texto do jsonb (que tem espaços a mais)

export const TEXTO_ANUNCIAR_INICIO = [
  'Vamos anunciar! Mande de *2 a 8 fotos* da peça, uma por mensagem.',
  'A 1ª foto é a capa (a frente da peça) e a 2ª, o verso.',
  '',
  'Quando terminar, escreva *PRONTO*. Para desistir, *CANCELAR*.'
].join('\n');
export const TEXTO_ANUNCIAR_CANCELADO = 'Pronto, cancelei o anúncio e apaguei as fotos.';
export const TEXTO_FOTOS_PEDIR = (n: number) =>
  n === 0 ? 'Mande as fotos da peça (de 2 a 8, uma por mensagem). A 1ª é a capa.'
    : n < FOTOS_MIN ? `Recebi ${n} foto. Mande pelo menos mais uma (o verso da peça).`
      : `Recebi ${n} fotos. Mande mais ou escreva *PRONTO*.`;
export const TEXTO_FOTO_RECEBIDA = (n: number) =>
  n === 1 ? 'Foto 1 recebida (vai ser a capa). Mande a próxima.'
    : n >= FOTOS_MAX ? `Foto ${n} recebida. Esse é o máximo: escreva *PRONTO* para continuar.`
      : `Foto ${n} recebida. Mande mais ou escreva *PRONTO*.`;
export const TEXTO_FOTOS_MAXIMO = `Já recebi ${FOTOS_MAX} fotos, o máximo. Escreva *PRONTO* para continuar ou *CANCELAR* para desistir.`;
export const TEXTO_FOTO_FORA = 'Para anunciar uma peça, escolha *6* no menu e mande as fotos depois.';
export const TEXTO_SO_FOTO = 'Para o anúncio eu só consigo usar fotos (JPEG ou PNG). Mande a foto da peça.';
export const TEXTO_FOTO_GRANDE = 'Essa foto passou de 8 MB. Mande uma foto menor (pela câmera do WhatsApp ela já sai no tamanho certo).';
export const TEXTO_FOTO_FALHOU = 'Não consegui receber essa foto. Mande de novo, por favor.';
export const TEXTO_MIDIA_FORA = 'Por aqui eu leio texto e, para anunciar (opção *6*), fotos. Escolha uma opção:';
const TEXTO_TIPO = 'Qual é o tipo da peça? Responda com o número:\n*1* Moeda\n*2* Cédula\n*3* Selo\n*4* Medalha\n*5* Outros';
const TEXTO_TITULO = 'Qual é o título do anúncio? Exemplo: *960 Réis 1868 Império*';
const TEXTO_PRECO = 'Qual é o preço? Escreva o valor em reais (exemplo: *35* ou *35,90*) ou *A COMBINAR*.';
const TEXTO_DESCRICAO = `Escreva uma descrição curta (estado da peça, detalhes, até ${DESCRICAO_MAX} letras) ou *PULAR*.`;
/** Descrição de quem escreveu PULAR: honesta e com o mínimo de 10 letras que o envio exige. */
export const DESCRICAO_PADRAO = 'Anúncio feito pelo WhatsApp. O estado de conservação é o que aparece nas fotos.';

const ROTULO_TIPO: Record<TipoPeca, string> = { moeda: 'Moeda', cedula: 'Cédula', selo: 'Selo', medalha: 'Medalha', outro: 'Outros' };
const TIPO_POR_TEXTO: Record<string, TipoPeca> = {
  '1': 'moeda', MOEDA: 'moeda', '2': 'cedula', CEDULA: 'cedula', NOTA: 'cedula', '3': 'selo', SELO: 'selo', '4': 'medalha', MEDALHA: 'medalha',
  '5': 'outro', OUTRO: 'outro', OUTROS: 'outro'
};
/** Campos que a IA pode preencher (lista branca do item, item_campo_ok); período de moeda só da lista. */
const CAMPOS_IA_ITEM = ['pais', 'denominacao', 'periodo', 'ano', 'material'] as const;

type DefCampo = { chave: string; rotulo: string; tipo: string; obrigatorio: boolean; opcoes?: string[] };
const camposDo = (t: TipoPeca): DefCampo[] => (TIPOS_PECA.tipos.find((x) => x.tipo === t)?.campos ?? []) as DefCampo[];
export const obrigatoriosDo = (t: TipoPeca): string[] => camposDo(t).filter((c) => c.obrigatorio).map((c) => c.chave);
const rotuloDo = (t: TipoPeca | undefined, chave: string): string => (t ? camposDo(t).find((c) => c.chave === chave)?.rotulo : undefined) ?? chave;
/** Obrigatórios do tipo que ainda faltam (pulados ou não respondidos). */
export const faltando = (x: CtxAnunciar): string[] => (x.t ? obrigatoriosDo(x.t).filter((k) => x.c?.[k] === undefined) : ['tipo']);

const norm = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim().replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, '');
const limpo = (t: string): string => t.replace(/\s+/g, ' ').trim();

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

export const lerTipo = (texto: string): TipoPeca | null => TIPO_POR_TEXTO[norm(texto)] ?? null;

/** Texto livre para o anúncio: tamanho e o filtro de contato do site (sem telefone, e-mail ou link). */
function textoOk(t: string, min: number, max: number, nome: string): { ok: true; v: string } | { ok: false; msg: string } {
  const v = limpo(t);
  if (v.length < min || v.length > max) return { ok: false, msg: `${nome} precisa ter de ${min} a ${max} letras.` };
  if (!textoPublico(min, max).safeParse(v).success) return { ok: false, msg: `${nome} não pode ter telefone, e-mail, link ou @usuário. O contato acontece pelo site.` };
  return { ok: true, v };
}

/** Pergunta de um campo do tipo. */
function perguntaCampo(t: TipoPeca, chave: string): string {
  const r = rotuloDo(t, chave);
  const ex: Record<string, string> = { pais: 'Brasil', denominacao: t === 'cedula' ? '1 Cruzeiro' : t === 'selo' ? '100 Réis' : '960 Réis' };
  return `${r}?${ex[chave] ? ` Exemplo: *${ex[chave]}*.` : ''} Se não souber, *PULAR*.`;
}

export type Passo =
  | { acao: 'responder'; textos: string[]; estado: string; contexto: Record<string, unknown> }
  | { acao: 'identificar'; contexto: CtxAnunciar }
  | { acao: 'publicar'; contexto: CtxAnunciar }
  | { acao: 'cancelar'; contexto: CtxAnunciar };

const responder = (textos: string[], estado: string, contexto: CtxAnunciar | Record<string, never>): Passo => ({ acao: 'responder', textos, estado, contexto: caber(contexto as CtxAnunciar) as unknown as Record<string, unknown> });

/** Tamanho do contexto como o banco mede (o texto do jsonb tem um espaço depois de cada ":" e ","). */
const bytesCtx = (x: unknown): number => { const s = JSON.stringify(x); return new TextEncoder().encode(s).length + (s.match(/[:,]/g)?.length ?? 0); };
/** Encurta a descrição até caber (as fotos e os campos curtos sempre cabem). */
function caber(x: CtxAnunciar): CtxAnunciar {
  if (!x || typeof x !== 'object' || !('f' in x)) return x;
  const y = { ...x };
  while (y.d && y.d.length > 10 && bytesCtx(y) > CONTEXTO_MAX) y.d = y.d.slice(0, Math.max(10, y.d.length - 40)).trim();
  return y;
}

/** Contexto lido do banco: só o que tem a forma certa passa (o banco guarda o que o próprio BFF escreveu, mas sem confiar). */
export function lerCtx(v: Record<string, unknown>): CtxAnunciar {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const f = Array.isArray(v.f) ? v.f.filter((x): x is string => typeof x === 'string' && UUID.test(x)).slice(0, FOTOS_MAX) : [];
  const x: CtxAnunciar = { f };
  if (typeof v.t === 'string' && v.t in ROTULO_TIPO) x.t = v.t as TipoPeca;
  if (typeof v.ti === 'string') x.ti = v.ti.slice(0, 120);
  if (v.c && typeof v.c === 'object' && !Array.isArray(v.c)) {
    x.c = Object.fromEntries(Object.entries(v.c as Record<string, unknown>).filter(([k, y]) => /^[a-z_]{1,20}$/.test(k) && (typeof y === 'string' || typeof y === 'number')).slice(0, 10)) as Campos;
  }
  const lista = (y: unknown): string[] | undefined => (Array.isArray(y) ? y.filter((z): z is string => typeof z === 'string' && /^[a-z_]{1,20}$/.test(z)).slice(0, 10) : undefined);
  const q = lista(v.q); if (q) x.q = q;
  const xx = lista(v.x); if (xx) x.x = xx;
  const ia = lista(v.ia); if (ia) x.ia = ia;
  if (v.p === null || (typeof v.p === 'number' && Number.isSafeInteger(v.p))) x.p = v.p as number | null;
  if (typeof v.d === 'string') x.d = v.d.slice(0, DESCRICAO_MAX);
  if (v.r === true) x.r = true;
  if (v.g === 1) x.g = 1;
  return x;
}

/** Próxima pergunta depois de cada resposta: campos obrigatórios que faltam, preço, descrição, resumo. */
function seguir(x: CtxAnunciar, pre: string[] = []): Passo {
  if (!x.t) return responder([...pre, TEXTO_TIPO].slice(-3), 'anunciar_tipo', x);
  if (!x.ti) return responder([...pre, TEXTO_TITULO].slice(-3), 'anunciar_titulo', x);
  const q = (x.q ?? []).filter((k) => x.c?.[k] === undefined);
  if (q.length) return responder([...pre, perguntaCampo(x.t, q[0] as string)].slice(-3), 'anunciar_campo', { ...x, q });
  const y = { ...x }; delete y.q;
  if (y.p === undefined) return responder([...pre, TEXTO_PRECO].slice(-3), 'anunciar_preco', y);
  if (y.d === undefined) return responder([...pre, TEXTO_DESCRICAO].slice(-3), 'anunciar_descricao', y);
  return responder([...pre, textoResumo(y)].slice(-3), 'anunciar_confirmar', y);
}

/** Resumo antes de publicar. */
export function textoResumo(x: CtxAnunciar): string {
  const linhas = [`*Tipo:* ${x.t ? ROTULO_TIPO[x.t] : '(falta)'}`, `*Título:* ${x.ti ?? '(falta)'}`];
  for (const c of x.t ? camposDo(x.t) : []) {
    const v = x.c?.[c.chave];
    if (v !== undefined) linhas.push(`*${c.rotulo}:* ${v}`);
    else if (c.obrigatorio) linhas.push(`*${c.rotulo}:* (falta)`);
  }
  linhas.push(`*Preço:* ${formatarPreco(x.p ?? null)}`);
  linhas.push(`*Descrição:* ${x.d ?? DESCRICAO_PADRAO}`);
  linhas.push(`*Fotos:* ${x.f.length} (a 1ª é a capa)`);
  linhas.push(`*Réplica:* ${x.r ? 'sim' : 'não'}`);
  const falta = faltando(x);
  const ia = x.g ? '\n\nAlguns campos foram sugeridos pela IA a partir da foto: confira.' : '';
  const fim = falta.length
    ? `\n\nFalta: ${falta.map((k) => rotuloDo(x.t, k)).join(', ')}. Responda *PUBLICAR* para guardar como rascunho e completar no site.`
    : '\n\nResponda *PUBLICAR* para confirmar que a peça é sua e não é item proibido.';
  const extra = `${x.r ? '' : '\nSe a peça for réplica, responda *REPLICA*.'}\nPara corrigir os dados, *CORRIGIR*. Para desistir, *CANCELAR*.`;
  return `Confira o anúncio:\n\n${linhas.join('\n')}${ia}${fim}${extra}`;
}

/** Começa de novo à mão (CORRIGIR): fica com as fotos, a réplica e a marca da IA (a conferência continua obrigatória). */
const recomecar = (x: CtxAnunciar): CtxAnunciar => ({ f: x.f, ...(x.r ? { r: true } : {}), ...(x.g ? { g: 1 as const } : {}) });

/** Um passo da conversa de anúncio (estado "anunciar_*"). CANCELAR e MENU são tratados antes, no interpretar. */
export function passoAnunciar(estado: string, x: CtxAnunciar, texto: string): Passo {
  const n = norm(texto);
  if (estado === 'anunciar_fotos') {
    if (n === 'PRONTO' || n === 'PRONTA' || n === 'FIM') {
      if (x.f.length < FOTOS_MIN) return responder([`Preciso de pelo menos ${FOTOS_MIN} fotos (frente e verso). ${TEXTO_FOTOS_PEDIR(x.f.length)}`], estado, x);
      return { acao: 'identificar', contexto: x };
    }
    return responder([TEXTO_FOTOS_PEDIR(x.f.length)], estado, x);
  }
  if (n === 'CORRIGIR' && estado !== 'anunciar_tipo') return responder(['Tudo bem, vamos preencher à mão.', TEXTO_TIPO], 'anunciar_tipo', recomecar(x));
  switch (estado) {
    case 'anunciar_tipo': {
      const t = lerTipo(texto);
      if (!t) return responder([`Não entendi. ${TEXTO_TIPO}`], estado, x);
      const c = Object.fromEntries(Object.entries(x.c ?? {}).filter(([k]) => camposDo(t).some((d) => d.chave === k)));
      return seguir({ ...x, t, c, q: obrigatoriosDo(t) });
    }
    case 'anunciar_titulo': {
      const v = textoOk(texto, 5, 120, 'O título');
      if (!v.ok) return responder([`${v.msg} ${TEXTO_TITULO}`], estado, x);
      return seguir({ ...x, ti: v.v, q: x.q ?? obrigatoriosDo(x.t ?? 'outro') });
    }
    case 'anunciar_campo': {
      const k = x.q?.[0];
      if (!k || !x.t) return seguir(x);
      if (n === 'PULAR' || n === 'NAO SEI') return seguir({ ...x, q: (x.q ?? []).slice(1), x: [...new Set([...(x.x ?? []), k])] });
      const max = k === 'denominacao' ? 80 : 60;
      const v = textoOk(texto, 1, max, rotuloDo(x.t, k));
      if (!v.ok) return responder([`${v.msg} ${perguntaCampo(x.t, k)}`], estado, x);
      return seguir({ ...x, c: { ...(x.c ?? {}), [k]: v.v }, q: (x.q ?? []).slice(1) });
    }
    case 'anunciar_preco': {
      const p = lerPreco(texto);
      if (p === 'invalido') return responder([`Não entendi o preço (mínimo R$ 1,00). ${TEXTO_PRECO}`], estado, x);
      return seguir({ ...x, p });
    }
    case 'anunciar_descricao': {
      if (n === 'PULAR' || n === 'NAO') return seguir({ ...x, d: DESCRICAO_PADRAO });
      const v = textoOk(texto, 10, DESCRICAO_MAX, 'A descrição');
      if (!v.ok) return responder([`${v.msg} ${TEXTO_DESCRICAO}`], estado, x);
      return seguir({ ...x, d: v.v });
    }
    case 'anunciar_confirmar': {
      if (n === 'PUBLICAR' || n === 'SALVAR' || n === 'CONFIRMAR') return { acao: 'publicar', contexto: x };
      if (n === 'REPLICA' || n === 'E REPLICA') return responder([textoResumo({ ...x, r: true })], estado, { ...x, r: true });
      if (n === 'NAO E REPLICA' || n === 'ORIGINAL') return responder([textoResumo({ ...x, r: false })], estado, { ...x, r: false });
      return responder(['Responda *PUBLICAR* para publicar, *CORRIGIR* para mudar os dados ou *CANCELAR* para desistir.'], estado, x);
    }
    default:
      return seguir(x);
  }
}

/**
 * Depois do PRONTO: com a sugestão da IA (tipo e título válidos), preenche tipo, título e os campos do item e pergunta só o que falta;
 * sem ela (sem consentimento, IA fora, limite), pergunta o tipo. `iaRodou`: a sugestão ficou gravada na foto (A55: conferir ao publicar).
 */
export function aposIdentificar(x: CtxAnunciar, s: SugestaoIa | null, iaRodou: boolean): Passo {
  const base: CtxAnunciar = { f: x.f, ...(x.r ? { r: true } : {}), ...(iaRodou ? { g: 1 as const } : {}) };
  const titulo = s?.titulo ? textoOk(s.titulo, 5, 120, 'O título') : null;
  if (!s?.tipo || !titulo?.ok) {
    const pre = iaRodou ? 'A IA não conseguiu identificar a peça pela foto. Vamos preencher juntos.' : 'Fotos recebidas. Agora alguns dados da peça.';
    return responder([pre, TEXTO_TIPO], 'anunciar_tipo', base);
  }
  const t = s.tipo;
  const c: Campos = {};
  const usados: string[] = ['tipo', 'titulo'];
  for (const k of CAMPOS_IA_ITEM) {
    const def = camposDo(t).find((d) => d.chave === k);
    const v = s.campos[k];
    if (!def || v === undefined) continue;
    if (def.opcoes && !def.opcoes.includes(String(v))) continue;
    if (typeof v === 'string' && !textoOk(v, 1, k === 'denominacao' ? 80 : 60, k).ok) continue;
    c[k] = v;
    usados.push(k);
  }
  const y: CtxAnunciar = { ...base, t, ti: titulo.v, c, ia: usados, q: obrigatoriosDo(t) };
  const linhas = [`*Tipo:* ${ROTULO_TIPO[t]}`, `*Título:* ${titulo.v}`, ...Object.entries(c).map(([k, v]) => `*${rotuloDo(t, k)}:* ${v}`)];
  return seguir(y, [`Pela foto, a IA sugeriu (confira):\n${linhas.join('\n')}\n\nSe algo estiver errado, responda *CORRIGIR*.`]);
}

/** Corpo do anúncio (PUT /meus-anuncios/:id) a partir da conversa. */
export function corpoAnuncio(x: CtxAnunciar, versao: number, comFotos: boolean): Record<string, unknown> {
  const titulo = x.ti ?? '';
  return {
    tipo: x.t ?? 'outro', categoria: 'peca_avulsa', titulo, descricao: x.d ?? DESCRICAO_PADRAO, preco_centavos: x.p ?? null, quantidade: 1, replica: x.r === true,
    campos_dominio: x.c ?? {}, declaracao_itens_proibidos: true, versao,
    ...(comFotos ? {
      fotos: x.f.slice(0, FOTOS_MAX).map((id, i) => ({ id, papel: i === 0 ? 'anverso' : i === 1 ? 'reverso' : 'detalhe', ordem: i, alt: `Foto ${i + 1} da peça: ${titulo}`.slice(0, 180) }))
    } : {})
  };
}
