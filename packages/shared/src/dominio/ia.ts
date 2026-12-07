/**
 * IA por foto (M2, F7, A51 a A63): regras puras, iguais no BFF, na tela e nos testes.
 * A IA só SUGERE campos de identificação. Nunca preço, valor, raridade, oportunidade ou autenticidade (A56):
 * a resposta passa por uma lista branca de campos; o que não está nela é descartado, sem exceção.
 */

/** Versão do texto de consentimento da IA (A52/A59). Mudou o texto = nova versão = pede de novo. */
export const IA_CONSENTIMENTO_VERSAO = 'ia-2026-12-05';
/** Versão do texto da autorização de divulgação na página do Facebook (M4, Conta > Divulgação no Facebook). */
export const FACEBOOK_CONSENTIMENTO_VERSAO = 'fb-2026-12-06';

/** Texto mostrado antes do primeiro uso (A52, A59). Hipótese de redação: a validar (jurídico). */
export const IA_TEXTO_CONSENTIMENTO = [
  'A identificação por foto envia só a foto escolhida, já reduzida e sem dados do aparelho (como localização), ao Google Gemini.',
  'Nas cotas gratuitas, o Google pode usar e revisar o que recebe para melhorar os serviços dele. Não envie foto com pessoas, documentos ou endereço.',
  'Seu nome, e-mail, telefone e localização nunca são enviados.',
  'Você pode desligar quando quiser em Privacidade. O que já foi enviado ao Google não pode ser retirado por nós.'
] as const;

/** Rótulo e lista "O que a IA não sabe" (A57). Conservação é sempre estimativa. */
export const IA_ROTULO = 'Estimativa da IA: confira tudo';
export const IA_NAO_SABE = [
  'Se a peça é autêntica ou réplica',
  'Peso e medidas',
  'O estado real da peça (a conservação é só estimativa)',
  'Se uma variante ou erro de cunhagem é real (ela só aponta indícios)',
  'Quanto a peça vale'
] as const;
export const IA_MSG_INDISPONIVEL = 'Identificação por foto indisponível agora. Preencha os campos à mão.';
export const IA_MSG_LIMITE = 'Você chegou ao limite de identificações por foto de hoje. Amanhã libera de novo.';

/** Campos que a IA pode sugerir (lista branca). `conservacao` é estimativa. Tudo o mais é descartado. */
export const CAMPOS_IA = ['tipo', 'titulo', 'pais', 'periodo', 'denominacao', 'ano', 'material', 'conservacao'] as const;
export type CampoIa = (typeof CAMPOS_IA)[number];
const TIPOS = ['moeda', 'cedula', 'selo', 'medalha', 'outro'] as const;
const CONSERVACOES = ['FDC', 'SOB', 'MBC', 'BC', 'R'] as const;
export type TipoPecaIa = (typeof TIPOS)[number];

export interface PecaIa {
  /** Número do pino (1 a 20), na ordem em que a IA listou. */
  n: number;
  descricao: string;
  /** [ymin, xmin, ymax, xmax] de 0 a 1000 (A61). null = sem recorte: usa a foto inteira. */
  caixa: [number, number, number, number] | null;
}
export interface SugestaoIa {
  tipo?: TipoPecaIa;
  titulo?: string;
  campos: { pais?: string; periodo?: string; denominacao?: string; ano?: number; material?: string };
  conservacao?: (typeof CONSERVACOES)[number];
  /** Lote: peças encontradas na foto, com pinos numerados. Vazio = uma peça só. */
  pecas: PecaIa[];
  /**
   * Radar de Garimpo (0460): indício de variante ou erro de cunhagem que a IA viu (sobredata, letra monetária, reverso invertido,
   * cunho descentralizado). Sempre "indício, confira": o texto passa pelo mesmo filtro (sem valor, raridade ou autenticidade).
   */
  variante?: { texto: string; caixa: PecaIa['caixa'] };
}

/** Palavras que denunciam valor, raridade, oportunidade ou autenticidade (A56): texto com elas é descartado. */
const PROIBIDO =
  /(r\$|\bus\$|\$\s?\d|\bpre[çc]o|\bvalor|\bvale\b|\bvalios|\bcar[ao]s?\b|\bbarat|\braro|\brara|\braridade|\bescass|\boportunidade|\binvest|\blucro|\baut[eê]ntic|\boriginal\b|\bverdadeir|\bfals[ao]|\bfalsifica|\bgarant|\bcertificad|\bmercado|\bcota[çc][ãa]o|\bavalia[çc])/i;
// eslint-disable-next-line no-control-regex -- recusar caracteres de controle é o objetivo
const CONTROLE = /[\u0000-\u001f\u007f-\u009f<>]/;

function texto(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim();
  if (!t || t.length > max || CONTROLE.test(t) || PROIBIDO.test(t)) return undefined;
  return t;
}

function caixa(v: unknown): PecaIa['caixa'] {
  if (!Array.isArray(v) || v.length !== 4) return null;
  if (!v.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 1000)) return null;
  const [y0, x0, y1, x1] = v as [number, number, number, number];
  // Caixa degenerada ou minúscula (menos de 2% do lado) não serve de recorte: foto inteira.
  if (y1 - y0 < 20 || x1 - x0 < 20) return null;
  return [y0, x0, y1, x1];
}

/**
 * Converte a resposta crua da IA (já em objeto) na sugestão permitida. Só copia campos da lista branca, com tipo e tamanho
 * conferidos; o resto some (A56). Devolve null se não sobrar nada útil (conta como resposta inválida, A54).
 */
export function filtrarSugestaoIa(bruto: unknown): SugestaoIa | null {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return null;
  const b = bruto as Record<string, unknown>;
  const s: SugestaoIa = { campos: {}, pecas: [] };
  if (typeof b.tipo === 'string' && (TIPOS as readonly string[]).includes(b.tipo)) s.tipo = b.tipo as TipoPecaIa;
  const titulo = texto(b.titulo, 120);
  if (titulo) s.titulo = titulo;
  const c = b.campos && typeof b.campos === 'object' && !Array.isArray(b.campos) ? (b.campos as Record<string, unknown>) : b;
  const pais = texto(c.pais, 60);
  if (pais) s.campos.pais = pais;
  const periodo = texto(c.periodo, 60);
  if (periodo) s.campos.periodo = periodo;
  const den = texto(c.denominacao, 80);
  if (den) s.campos.denominacao = den;
  const mat = texto(c.material, 60);
  if (mat) s.campos.material = mat;
  const ano = typeof c.ano === 'string' && /^\d{3,4}$/.test(c.ano.trim()) ? Number(c.ano.trim()) : c.ano;
  if (typeof ano === 'number' && Number.isInteger(ano) && ano >= 1 && ano <= 2100) s.campos.ano = ano;
  if (typeof b.conservacao === 'string' && (CONSERVACOES as readonly string[]).includes(b.conservacao)) s.conservacao = b.conservacao as SugestaoIa['conservacao'];
  if (Array.isArray(b.pecas)) {
    for (const p of b.pecas.slice(0, 20)) {
      if (!p || typeof p !== 'object') continue;
      const d = texto((p as Record<string, unknown>).descricao, 120);
      if (!d) continue;
      s.pecas.push({ n: s.pecas.length + 1, descricao: d, caixa: caixa((p as Record<string, unknown>).caixa) });
    }
  }
  if (s.pecas.length === 1) s.pecas = []; // uma peça só não precisa de pino
  const v = b.variante && typeof b.variante === 'object' && !Array.isArray(b.variante) ? (b.variante as Record<string, unknown>) : null;
  const vt = v ? texto(v.texto, 160) : undefined;
  if (v && vt && vt.length >= 3) s.variante = { texto: vt, caixa: caixa(v.caixa) };
  // a IA não manda título (ver ESQUEMA_GEMINI_ANUNCIO): monta "1 Real 1994 Brasil" com o que veio
  if (!s.titulo) {
    const t = [s.campos.denominacao, s.campos.ano, s.campos.pais].filter((x) => x !== undefined).join(' ').slice(0, 120).trim();
    if (t) s.titulo = t;
  }
  const util = s.tipo || s.titulo || Object.keys(s.campos).length > 0 || s.conservacao || s.pecas.length > 0;
  return util ? s : null;
}

/** Termos de busca vindos da foto (A60): só termos, nunca "peça igual". Até 10, cada um até 60 caracteres. */
export function filtrarTermosIa(bruto: unknown): string[] | null {
  const lista = bruto && typeof bruto === 'object' && !Array.isArray(bruto) ? (bruto as Record<string, unknown>).termos : bruto;
  if (!Array.isArray(lista)) return null;
  const vistos = new Set<string>();
  const termos: string[] = [];
  for (const t of lista) {
    const v = texto(t, 60);
    if (!v || vistos.has(v.toLowerCase())) continue;
    vistos.add(v.toLowerCase());
    termos.push(v);
    if (termos.length === 10) break;
  }
  return termos.length ? termos : null;
}

/** Instrução fixa (A53): nada do usuário entra no pedido além da imagem. */
export const INSTRUCAO_IA_ANUNCIO = [
  'Você ajuda a preencher um anúncio de numismática (moedas, cédulas, selos, medalhas).',
  'Olhe a foto e responda SÓ com JSON no esquema pedido. Preencha apenas o que dá para ler ou reconhecer na imagem; deixe de fora o que não souber.',
  'tipo: moeda, cedula, selo, medalha ou outro.',
  'campos: pais, periodo (ex.: República, Império), denominacao (ex.: 1 Real), ano (número), material (ex.: aço inoxidável, papel).',
  'conservacao: só uma estimativa entre FDC, SOB, MBC, BC e R.',
  'Se houver várias peças na foto, liste cada uma em pecas com uma descricao curta e a caixa [ymin, xmin, ymax, xmax] de 0 a 1000.',
  'variante: SÓ se você enxergar um indício concreto de variante ou erro de cunhagem (sobredata, data repintada, letra monetária diferente, reverso invertido, cunho descentralizado, cunho trincado). texto: o que se vê, curto e técnico (ex.: "Possível sobredata: 6 sobre 5 no ano"); caixa: a área do indício. Na dúvida, não preencha.',
  'NUNCA fale de preço, valor, raridade, oportunidade, autenticidade ou falsificação.'
].join('\n');

export const INSTRUCAO_IA_BUSCA = [
  'Você ajuda alguém a procurar uma peça de numismática num site de anúncios.',
  'Olhe a foto e responda SÓ com JSON {"termos": [...]}: até 6 termos de busca curtos em português (país, denominação, ano, tipo).',
  'NUNCA fale de preço, valor, raridade, oportunidade ou autenticidade.'
].join('\n');

/**
 * Esquema de resposta pedido ao Gemini (responseJsonSchema, JSON Schema com limites de tamanho). Sem `titulo`: na prova real
 * (05/12/2026, gemini-flash-lite) o modelo às vezes despejava tudo o que via no título até estourar a resposta (2 a 117 s);
 * sem ele, 5 de 5 respostas válidas em 1,5 a 1,8 s. O título é montado por filtrarSugestaoIa (denominação, ano e país).
 */
export const ESQUEMA_GEMINI_ANUNCIO = {
  type: 'object',
  properties: {
    tipo: { type: 'string', enum: [...TIPOS] },
    campos: {
      type: 'object',
      properties: {
        pais: { type: 'string', maxLength: 60 }, denominacao: { type: 'string', maxLength: 80 }, ano: { type: 'integer' },
        periodo: { type: 'string', maxLength: 60 }, material: { type: 'string', maxLength: 60 }
      }
    },
    conservacao: { type: 'string', enum: [...CONSERVACOES] },
    variante: {
      type: 'object',
      properties: { texto: { type: 'string', maxLength: 160 }, caixa: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 } },
      required: ['texto']
    },
    pecas: {
      type: 'array', maxItems: 20,
      items: { type: 'object', properties: { descricao: { type: 'string', maxLength: 120 }, caixa: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 } }, required: ['descricao'] }
    }
  },
  required: ['tipo', 'campos']
} as const;
export const ESQUEMA_GEMINI_BUSCA = {
  type: 'object', properties: { termos: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 60 } } }, required: ['termos']
} as const;

/** Limites (A58): por conta e por dia (horário de Brasília) e teto global. Valores iniciais; o admin ajusta em config. */
export const IA_LIMITE_DIA_CONTA = 10;
export const IA_TETO_GLOBAL_DIA = 200;
/** Tempo total de uma identificação (A51), somando as tentativas. */
export const IA_TEMPO_TOTAL_MS = 10_000;
/** Tentativas com resposta inválida (A54). */
export const IA_TENTATIVAS = 2;
