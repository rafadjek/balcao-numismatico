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
  /**
   * Texto do anúncio escrito pela IA (robô do WhatsApp, 08/12/2026: todas as fotos de uma vez, no jeito dos anúncios de colecionador).
   * Linha a linha pelo mesmo filtro (linha com preço, raridade ou autenticidade cai). Só no pedido 'anuncio_texto'.
   */
  texto?: string;
}

/** Tamanho máximo do texto do anúncio escrito pela IA (o anúncio aceita 2000; a conversa do robô guarda até 2000 bytes no total). */
export const IA_TEXTO_MAX = 900;

/** Palavras que denunciam valor, raridade, oportunidade ou autenticidade (A56): texto com elas é descartado. */
const PROIBIDO =
  /(r\$|\bus\$|\$\s?\d|\bpre[çc]o|\bvalor|\bvale\b|\bvalios|\bcar[ao]s?\b|\bbarat|\braro|\brara|\brar[íi]ssim|\braridade|\bescass|\boportunidade|\binvest|\blucro|\baut[eê]ntic|\boriginal\b|\bverdadeir|\bfals[ao]|\bfalsifica|\bgarant|\bcertificad|\bmercado|\bcota[çc][ãa]o|\bavalia[çc])/i;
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
/**
 * Texto do anúncio (várias linhas): cada linha passa pelo filtro; a que tiver palavra proibida (A56) ou caractere estranho some, as outras
 * ficam. Linhas vazias seguidas viram uma. Menos de 10 letras no fim = sem texto.
 */
export function filtrarTextoIa(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const linhas: string[] = [];
  for (const bruta of v.replace(/\r/g, '').split('\n').slice(0, 60)) {
    const l = bruta.replace(/[\t ]+/g, ' ').trim();
    if (!l) { if (linhas.length && linhas[linhas.length - 1] !== '') linhas.push(''); continue; }
    if (l.length > 200 || CONTROLE.test(l) || PROIBIDO.test(l)) continue;
    linhas.push(l);
  }
  while (linhas.length && linhas[linhas.length - 1] === '') linhas.pop();
  let t = '';
  for (const l of linhas) {
    const mais = t ? `${t}\n${l}` : l;
    if (mais.length > IA_TEXTO_MAX) break;
    t = mais;
  }
  return t.replace(/\s/g, '').length >= 10 ? t : undefined;
}

/** O modelo às vezes escreve "Desconhecida", o tema ou só o ano no lugar do valor: melhor vazio do que errado. */
const DENOMINACAO_VAZIA = /^(?:undefined|null|n\/?[ad]|desconhecid[ao]|n[ãa]o (?:identificad[ao]|leg[íi]vel|vis[íi]vel)|1[5-9]\d\d|20[0-4]\d)$|anivers[áa]rio|cinq[uü]enten[áa]rio|centen[áa]rio|declara[çc][ãa]o/i;

export function filtrarSugestaoIa(bruto: unknown, opcoes: { texto?: boolean } = {}): SugestaoIa | null {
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
  if (den && !DENOMINACAO_VAZIA.test(den)) s.campos.denominacao = den;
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
  if (opcoes.texto) {
    const t = filtrarTextoIa(b.texto);
    if (t) s.texto = t;
  }
  // a IA não manda título (ver ESQUEMA_GEMINI_ANUNCIO): monta "1 Real 1994 Brasil" com o que veio
  if (!s.titulo) {
    const t = [s.campos.denominacao, s.campos.ano, s.campos.pais].filter((x) => x !== undefined).join(' ').slice(0, 120).trim();
    if (t) s.titulo = t;
  }
  const util = s.tipo || s.titulo || Object.keys(s.campos).length > 0 || s.conservacao || s.pecas.length > 0 || s.texto;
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

/**
 * O que olhar na peça (0510): conservação pelo desgaste e os detalhes que separam uma variante da moeda comum. Vem dos catálogos e da
 * pesquisa de 12/12/2026 (skill numismatica). Só o que dá para VER numa foto parada: giro do reverso, peso e ímã ficam de fora.
 */
export const INSTRUCAO_OLHAR_PECA = [
  'Conservação, SÓ pelo desgaste dos pontos altos do relevo (cabelo, coroa, folhas, letras). Pátina, tom escuro, falta de brilho na foto e marquinhas de contato NÃO baixam o estado. FDC = relevo cheio e nítido, sem nenhum ponto alto achatado; SOB = pontos mais altos levemente achatados, o resto nítido; MBC = desgaste visível em todo o relevo, detalhes finos sumindo, tudo legível; BC = muito gasta, só o contorno e a data legível; R = quase lisa. Moeda do dia a dia riscada por todo lado é MBC ou BC. Cédula: FDC = sem nenhuma dobra; SOB = uma dobra leve; MBC = várias dobras e papel firme; BC = mole, suja ou com rasgo pequeno.',
  'Leia a data dígito por dígito e a letra ao lado dela. Não troque 1998 por 1999, nem 3 por 8. Conte os zeros do valor: 200 não é 2000. Se não der para ler, deixe o ano de fora. Na moeda, a denominação é o número GRANDE e a unidade escritos nela (réis, centavos, cruzeiros, cruzados, real).',
  'Detalhes que podem ser variante ou erro em moeda: letra, data, mapa ou globo com contorno duplo; disco descentrado com uma meia-lua lisa na borda (boné); linha em relevo cortando o desenho (cunho trincado); número ou letra por baixo de outro (sobredata); 50 centavos de 2012 em que se lê só "5"; letra A perto da data em 2019.',
  'Comemorativa: escreva no texto o tema que se lê ou se reconhece na peça (ex.: Direitos Humanos, FAO, Entrega da Bandeira, Santos Dumont, Independência).',
  'Detalhes em cédula: asterisco antes do número de série; falta da frase "DEUS SEJA LOUVADO" no Real; assinatura à mão; carimbo com outro valor; impressão ou corte fora do lugar; número de série muito baixo ou que se lê igual nos dois sentidos.',
  'Não é variante: risco, mancha, sujeira, oxidação, batida, furo, reflexo da luz, sombra, plástico da embalagem ou desgaste comum. Nunca diga que o reverso está invertido ou inclinado: a foto não mostra o giro da peça.'
] as const;

/** Instrução fixa (A53): nada do usuário entra no pedido além da imagem. */
export const INSTRUCAO_IA_ANUNCIO = [
  'Você ajuda a preencher um anúncio de numismática (moedas, cédulas, selos, medalhas).',
  'Olhe a foto e responda SÓ com JSON no esquema pedido. Preencha apenas o que dá para ler ou reconhecer na imagem; deixe de fora o que não souber.',
  'tipo: moeda, cedula, selo, medalha ou outro.',
  'campos: pais, periodo (ex.: República, Império), denominacao (só número e unidade, ex.: 1 Real; nunca o tema nem o ano), ano (número), material (ex.: aço inoxidável, papel).',
  'conservacao: só uma estimativa entre FDC, SOB, MBC, BC e R.',
  'Se houver várias peças na foto, liste cada uma em pecas com uma descricao curta e a caixa [ymin, xmin, ymax, xmax] de 0 a 1000.',
  ...INSTRUCAO_OLHAR_PECA,
  'variante: SÓ se você enxergar um indício concreto da lista acima. texto: o que se vê, curto e técnico (ex.: "Possível sobredata: 6 sobre 5 no ano"); caixa: a área do indício. Na dúvida, não preencha.',
  'NUNCA fale de preço, valor, raridade, oportunidade, autenticidade ou falsificação.'
].join('\n');

/**
 * Robô do WhatsApp (08/12/2026, pedido do Rafael): a IA olha TODAS as fotos do anúncio de uma vez e escreve o texto do anúncio, no jeito
 * dos vendedores de numismática (1ª linha com a identificação, detalhes em linhas curtas, lote peça por peça, estado em sigla no fim).
 * Exemplos inventados (sem dado de ninguém). Sem número de catálogo, peso ou medida: a foto não dá certeza (a ficha do Numista completa).
 */
export const INSTRUCAO_IA_ANUNCIO_TEXTO = [
  'Você escreve anúncios de numismática (moedas, cédulas, selos, medalhas, fichas) para um site brasileiro de compra e venda entre colecionadores.',
  'Você recebe de 1 a 5 fotos do MESMO anúncio. Olhe TODAS. A mesma peça pode aparecer de frente e de verso, em fotos separadas ou lado a lado na mesma foto: é UMA peça só. Peças com outro valor, ano ou país são peças diferentes.',
  'Responda SÓ com JSON no esquema pedido.',
  'fotos: PRIMEIRO, uma entrada por foto, na ordem em que vieram, dizendo o que aparece nela (ex.: "frente de uma moeda de 1 Real com um golfista", "verso da mesma moeda", "três moedas lado a lado"). Não pule nenhuma foto.',
  'texto: depois, o anúncio pronto para publicar, em português do Brasil, como os colecionadores anunciam. Ele cobre TODAS as peças de TODAS as fotos (confira com a lista de fotos):',
  '- 1ª linha: tipo e identificação, curta. Ex.: "Moeda 2000 Réis 1939", "Cédula 5000 Cruzeiros Reais 1993", "Lote com 8 moedas do Cruzeiro".',
  '- Lote: a 1ª linha diz quantas peças e de que tipo (moedas, cédulas), com o país ou período que elas têm em comum quando der para ler. Nunca use termos vagos como "itens variados", "diversos" ou "de numismática".',
  '- Depois, linhas curtas só com o que se vê: país e período; material; personagem, tema ou evento da comemorativa; letra ou marca visível; detalhes (carimbo, furo, mancha, dobra, oxidação, cartela ou embalagem).',
  '- Lote (2 ou mais peças diferentes): uma linha por peça começando com "• " (valor, ano e país quando der para ler), na ordem das fotos.',
  '- Última linha: "Estado: " e a sigla estimada (FDC, FE, SOB, MBC, BC ou UTG); em lote com estados diferentes, "Estado: de BC a MBC".',
  '- Sem emoji, hashtag, preço, frete, contato, número de catálogo (KM, Amato, Bentes, Pick), peso ou medida. Até 900 letras.',
  '- Não invente: escreva só o que dá para ler ou reconhecer com segurança. Na dúvida sobre ano, valor ou país, deixe de fora.',
  'Os exemplos abaixo mostram só o formato: não copie nada deles.',
  'Exemplo de peça única:',
  'Moeda 5 Francos 1960\nFrança, Quinta República\nPrata\nSemeadora no anverso\nEstado: SOB',
  'Exemplo de cédula:',
  'Cédula 10 Pesos 1970\nMéxico\nRetrato de Miguel Hidalgo\nDobra no centro\nEstado: MBC',
  'Exemplo de lote (fotos de peças diferentes):',
  'Lote com 3 moedas de Portugal\n• 1 Escudo 1969\n• 2,5 Escudos 1977\n• 10 Escudos 1987 Ano Europeu do Ambiente\nEstado: de BC a MBC',
  'tipo: moeda, cedula, selo, medalha ou outro (da peça, ou do que mais aparece no lote).',
  'campos: da peça (num lote, da 1ª): pais, periodo (ex.: República, Império), denominacao (só número e unidade, ex.: 1 Real; nunca o tema nem o ano), ano (número), material.',
  'conservacao: estimativa entre FDC, SOB, MBC, BC e R.',
  'pecas: num lote, uma descricao curta por peça; peça única = lista vazia.',
  ...INSTRUCAO_OLHAR_PECA,
  'variante: SÓ com indício concreto da lista acima. texto curto e técnico. Na dúvida, não preencha.',
  'NUNCA fale de preço, valor de mercado, raridade, oportunidade, investimento, autenticidade ou falsificação. Não use as palavras "valor", "raro", "original", "garantia" nem "certificado".'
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
/** Esquema do robô (várias fotos): o mesmo do anúncio + texto, sem caixas (com várias fotos, a caixa não diria de qual foto é). */
export const ESQUEMA_GEMINI_ANUNCIO_TEXTO = {
  type: 'object',
  properties: {
    // Primeiro a lista do que há em cada foto: obriga a olhar todas (prova de 08/12/2026: sem ela, num lote de 3 fotos só uma entrou).
    fotos: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 140 } },
    texto: { type: 'string', maxLength: IA_TEXTO_MAX },
    tipo: { type: 'string', enum: [...TIPOS] },
    campos: ESQUEMA_GEMINI_ANUNCIO.properties.campos,
    conservacao: { type: 'string', enum: [...CONSERVACOES] },
    variante: { type: 'object', properties: { texto: { type: 'string', maxLength: 160 } }, required: ['texto'] },
    pecas: { type: 'array', maxItems: 20, items: { type: 'object', properties: { descricao: { type: 'string', maxLength: 120 } }, required: ['descricao'] } }
  },
  required: ['fotos', 'texto', 'tipo', 'campos']
} as const;
export const ESQUEMA_GEMINI_BUSCA = {
  type: 'object', properties: { termos: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 60 } } }, required: ['termos']
} as const;

/** Limites (A58): por conta e por dia (horário de Brasília) e teto global. Valores iniciais; o admin ajusta em config. */
export const IA_LIMITE_DIA_CONTA = 10;
export const IA_TETO_GLOBAL_DIA = 200;
/** Tempo total de uma identificação (A51), somando as tentativas. */
export const IA_TEMPO_TOTAL_MS = 10_000;
/**
 * Robô do WhatsApp (todas as fotos e o texto do anúncio): prova de 08/12/2026 com o flash-lite deu de 2 a 10 s, com picos de 18 a 24 s
 * (Google ocupado). A VM espera 30 s pela resposta do fim do lote.
 */
export const IA_TEMPO_ROBO_MS = 18_000;
/** Tentativas com resposta inválida (A54). */
export const IA_TENTATIVAS = 2;
