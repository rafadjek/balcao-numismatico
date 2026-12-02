/**
 * Filtro de contato e link (plano seção 9; spec 6.8 e A14). Mesma função no site e no BFF,
 * aplicada a todo texto público (título, descrição, nome de exibição, avaliação etc.).
 *
 * O QUE FAZ: normaliza (NFKC, sem acentos, minúsculas, sem caracteres invisíveis nem de controle,
 * espaços colapsados) e procura telefone (com separadores, +55, dígitos por extenso ou misturados),
 * e-mail, URL, wa.me e similares, domínios ofuscados ("site ponto com", "[.]") e, se pedido, @usuário.
 * Devolve os trechos com posições no TEXTO ORIGINAL, para mensagem e mascaramento.
 *
 * O QUE NÃO FAZ (a moderação é a barreira, nada disso é promessa):
 *  - número escrito de forma que um humano entende e a regra não: "onze nove oito oito..." com
 *    erros de grafia, "nove-nove-9", dígitos trocados por letras (o/O por zero, l por 1), números
 *    quebrados em frases ("meu número termina em 7788, o começo é 1199"), imagens;
 *  - telefone antecedido de rótulo de catálogo ("série 11999998888"): o rótulo vence, porque
 *    números de série legítimos existem. Rótulo de telefone ("tel", "zap") vence o de catálogo;
 *  - telefone sem DDD de 8 dígitos sem rótulo ("3333-4444") e números estrangeiros sem "+";
 *  - redes sociais sem domínio nem arroba ("me acha no insta fulano"), @usuário (desligado por padrão);
 *  - domínios com TLD fora da lista, ou escritos com espaço ("meusite . com");
 *  - falsos positivos residuais: número de 10 ou 11 dígitos solto com formato de telefone
 *    (DDD válido e 9 na terceira posição, ou 2 a 5 em fixo) sem rótulo de série/certificado.
 * Linear no tamanho do texto: sem repetição aninhada; o colapso de espaços evita varreduras
 * quadráticas.
 */
import { normalizarComMapa, substituirComMapa, type TextoNormalizado } from './normalizar';

export type TipoContato = 'telefone' | 'email' | 'url' | 'whatsapp' | 'arroba';

export interface AchadoContato {
  tipo: TipoContato;
  /** Posições no texto original (UTF-16), fim exclusivo. */
  inicio: number;
  fim: number;
  trecho: string;
}

export interface ResultadoFiltroContato {
  bloqueado: boolean;
  achados: AchadoContato[];
  tipos: TipoContato[];
}

export interface OpcoesFiltroContato {
  /** Também barra @usuário. Padrão: false (o plano não pede; moderação cobre). */
  arroba?: boolean;
}

export const MENSAGEM_CONTATO =
  'Não coloque telefone, e-mail, link ou usuário de rede social no texto. Use o botão "Ver contato" do anúncio.';
export const MARCA_MASCARA = '[contato removido]';

const TLDS = 'com|net|org|br|me|io|ly|gl|app|link|xyz|info|shop|store|site|online|gov|edu|co|dev|page|click|top|biz';
const HOSTS_ESPECIAIS =
  '(?:wa\\.me|wa\\.link|api\\.whatsapp\\.com|chat\\.whatsapp\\.com|whatsapp\\.com|t\\.me|telegram\\.me|telegram\\.org|bit\\.ly|youtu\\.be|instagr\\.am)';

const RE_AT = /\s?[[({]\s?(?:at|arroba)\s?[\])}]\s?/g;
const RE_ARROBA_PALAVRA = /(?<=[a-z0-9]) arroba (?=[a-z0-9])/g;
const RE_DOT_COLCHETE = /\s?[[({]\s?(?:dot|ponto|\.)\s?[\])}]\s?/g;
const RE_PONTO_TLD = new RegExp(
  ` (?:ponto|dot) (?=(?:${TLDS})(?: br| ponto br)?(?:$|[.,;:!?)\\]"']))`,
  'g'
);

const RE_EMAIL_LOCAL = /[a-z0-9._%+-]/;
const RE_EMAIL_DOMINIO = /[a-z0-9.-]/;
const RE_URL_ESQUEMA = /(?<![a-z0-9])(?:https?:\/\/|ftp:\/\/|www\.)[^\s]+/g;
const RE_HOST_ESPECIAL = new RegExp(`(?<![a-z0-9.-])${HOSTS_ESPECIAIS}(?![a-z0-9-])(?:\\/[^\\s]*)?`, 'g');
const RE_DOMINIO = new RegExp(
  `(?<![a-z0-9.@-])[a-z0-9][a-z0-9-]{0,62}(?:\\.[a-z0-9-]{1,63}){0,3}\\.(?:${TLDS})(?![a-z0-9-])(?:\\/[^\\s]*)?`,
  'g'
);
const RE_ARROBA_USUARIO = /(?<![a-z0-9._%+@-])@[a-z0-9_.]{3,30}/g;
const RE_CERTIFICADO = /(?<![a-z0-9])(?:ngc|pmg|pcgs)\b[^a-z0-9]{0,6}(?:\d{7}-\d{3}|\d{7,8})(?![0-9])/g;

const PALAVRAS_DIGITO: Record<string, string> = {
  zero: '0', um: '1', uma: '1', dois: '2', duas: '2', tres: '3', quatro: '4', cinco: '5',
  seis: '6', meia: '6', sete: '7', oito: '8', nove: '9', onze: '11'
};
const RE_PALAVRA_DIGITO = /(?:zero|uma|um|dois|duas|tres|quatro|cinco|seis|meia|sete|oito|nove|onze)(?![a-z])/y;
const RE_ROTULO_TELEFONE =
  /(?<![a-z])(?:tel|telefone|zap|zapzap|fone|wpp|whats|whatsapp|cel|celular|contato|ligue|ligar|liga|chama|chamar|fale|call|wa|ddd)[^a-z0-9]{0,5}$/;
const RE_ROTULO_CATALOGO =
  /(?<![a-z])(?:serie|certificado|cert|codigo|cod|catalogo|pick|km|rhm|bentes|amato|lote|ref|sku)[^a-z0-9]{0,6}$/;

const SEPARADORES = new Set([' ', '.', '-', '(', ')', '/', '_', '*']);

interface Corrida {
  digitos: string;
  inicio: number; // índice no texto normalizado
  fim: number; // exclusivo
  grupos: number[]; // tamanho de cada grupo de dígitos escritos como algarismos
  separadores: string;
  comPalavras: boolean;
  mais: boolean;
}

const ehDigito = (c: string) => c >= '0' && c <= '9';
const ehLetra = (c: string) => c >= 'a' && c <= 'z';

/** Percorre o texto uma única vez e reúne corridas de dígitos (algarismos ou por extenso). */
function corridasDeDigitos(t: string): Corrida[] {
  const corridas: Corrida[] = [];
  const n = t.length;
  let i = 0;
  const palavraEm = (pos: number): string | null => {
    if (pos > 0 && ehLetra(t[pos - 1])) return null;
    if (!ehLetra(t[pos] ?? '')) return null;
    RE_PALAVRA_DIGITO.lastIndex = pos;
    const m = RE_PALAVRA_DIGITO.exec(t);
    return m ? m[0] : null;
  };
  while (i < n) {
    const inicioDigito = ehDigito(t[i]) || palavraEm(i) !== null;
    if (!inicioDigito) {
      i++;
      continue;
    }
    const c: Corrida = { digitos: '', inicio: i, fim: i, grupos: [], separadores: '', comPalavras: false, mais: false };
    // '+' imediatamente antes (aceita "+ 55" e "+(55)")
    let b = i - 1;
    while (b >= 0 && (t[b] === ' ' || t[b] === '(')) b--;
    if (b >= 0 && t[b] === '+') {
      c.mais = true;
      c.inicio = b;
    } else if (i > 0 && t[i - 1] === '(') {
      c.inicio = i - 1;
    }
    let pos = i;
    let grupoAtual = 0;
    for (;;) {
      if (pos < n && ehDigito(t[pos])) {
        c.digitos += t[pos];
        grupoAtual++;
        pos++;
        c.fim = pos;
        continue;
      }
      const w = pos < n ? palavraEm(pos) : null;
      if (w !== null) {
        c.digitos += PALAVRAS_DIGITO[w];
        c.comPalavras = true;
        if (grupoAtual > 0) c.grupos.push(grupoAtual);
        grupoAtual = 0;
        c.grupos.push(0);
        pos += w.length;
        c.fim = pos;
        continue;
      }
      // separador (até 3 caracteres) seguido de outro dígito ou palavra-dígito
      let q = pos;
      while (q < n && q - pos < 3 && SEPARADORES.has(t[q])) q++;
      if (q > pos && q < n && (ehDigito(t[q]) || palavraEm(q) !== null)) {
        if (grupoAtual > 0) c.grupos.push(grupoAtual);
        grupoAtual = 0;
        c.separadores += t.slice(pos, q);
        pos = q;
        continue;
      }
      break;
    }
    if (grupoAtual > 0) c.grupos.push(grupoAtual);
    corridas.push(c);
    i = Math.max(pos, i + 1);
  }
  return corridas;
}

const DDD_VALIDO = (d: string) => d[0] >= '1' && d[0] <= '9' && d[1] >= '1' && d[1] <= '9';

function formaDeTelefone(c: Corrida, comRotulo: boolean): boolean {
  let d = c.digitos;
  if (comRotulo) return d.length >= 8 && d.length <= 13;
  if (c.mais) return d.length >= 9 && d.length <= 15;
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  else if (d.length >= 11 && d[0] === '0') d = d.slice(1); // 0 + DDD
  if (d.length === 11) return DDD_VALIDO(d) && d[2] === '9';
  if (d.length === 10) return DDD_VALIDO(d) && d[2] >= '2' && d[2] <= '5';
  if (d.length === 9) return d[0] === '9' && c.grupos.length === 2 && c.grupos[0] === 5 && c.grupos[1] === 4;
  return false;
}

function pareceAno(g: number, texto: string): boolean {
  return g === 4 && texto >= '1000' && texto <= '2099';
}

function ehMilhar(c: Corrida): boolean {
  return /^\.+$/.test(c.separadores) && c.grupos.length >= 2 && c.grupos[0] <= 3 && c.grupos.slice(1).every((g) => g === 3);
}

function telefones(t: TextoNormalizado, mascaras: Array<[number, number]>): Array<[number, number]> {
  const achados: Array<[number, number]> = [];
  const dentroDeMascara = (a: number) => mascaras.some(([x, y]) => a >= x && a < y);
  for (const c0 of corridasDeDigitos(t.texto)) {
    let c = c0;
    if (dentroDeMascara(c.inicio)) continue;
    // "um" ou "uma" solto nas pontas, ao lado de algarismos, é artigo ("uma 1868 ..."): aparar.
    if (c.comPalavras) {
      const m = /^uma? (?=[0-9])/.exec(t.texto.slice(c.inicio, c.fim));
      if (m) c = { ...c, digitos: c.digitos.slice(1), inicio: c.inicio + m[0].length, grupos: c.grupos.slice(1) };
    }
    const antes = t.texto.slice(Math.max(0, c.inicio - 24), c.inicio);
    const comRotulo = RE_ROTULO_TELEFONE.test(antes);
    if (!comRotulo) {
      if (RE_ROTULO_CATALOGO.test(antes)) continue;
      const ant = c.inicio > 0 ? t.texto[c.inicio - 1] : '';
      const dep = c.fim < t.texto.length ? t.texto[c.fim] : '';
      if (!c.comPalavras && (ehLetra(ant) || ehLetra(dep))) continue; // colado em letra: série, lote, sigla
      if (!c.comPalavras && !c.mais) {
        if (c.grupos.length > 1 && c.grupos.every((g) => g === 4)) {
          const grupos = c.digitos.match(/.{4}/g) ?? [];
          if (grupos.every((g) => pareceAno(4, g))) continue; // anos em sequência
        }
        if (ehMilhar(c) && !(c.digitos.length === 11 && c.digitos[2] === '9' && c.grupos[0] === 2 && c.separadores === '...')) continue;
      }
    }
    if (formaDeTelefone(c, comRotulo)) achados.push([c.inicio, c.fim]);
  }
  return achados;
}

function emails(t: string): Array<[number, number]> {
  const achados: Array<[number, number]> = [];
  let p = t.indexOf('@');
  while (p !== -1) {
    let a = p;
    while (a > 0 && RE_EMAIL_LOCAL.test(t[a - 1])) a--;
    let b = p + 1;
    while (b < t.length && RE_EMAIL_DOMINIO.test(t[b])) b++;
    const dominio = t.slice(p + 1, b).replace(/\.+$/, '');
    if (a < p && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(dominio)) {
      achados.push([a, p + 1 + dominio.length]);
      p = t.indexOf('@', p + 1 + dominio.length);
    } else {
      p = t.indexOf('@', p + 1);
    }
  }
  return achados;
}

function porRegex(t: string, re: RegExp): Array<[number, number]> {
  re.lastIndex = 0;
  const out: Array<[number, number]> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    if (m[0].length === 0) re.lastIndex++;
    else out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

export function detectarContato(texto: string, opcoes: OpcoesFiltroContato = {}): ResultadoFiltroContato {
  if (typeof texto !== 'string' || texto.length === 0) return { bloqueado: false, achados: [], tipos: [] };
  let t: TextoNormalizado = normalizarComMapa(texto);
  t = substituirComMapa(t, RE_AT, '@');
  t = substituirComMapa(t, RE_ARROBA_PALAVRA, '@');
  t = substituirComMapa(t, RE_DOT_COLCHETE, '.');
  t = substituirComMapa(t, RE_PONTO_TLD, '.');

  const brutos: Array<{ tipo: TipoContato; a: number; b: number }> = [];
  const add = (tipo: TipoContato, pares: Array<[number, number]>) => pares.forEach(([a, b]) => brutos.push({ tipo, a, b }));

  const mascaras = porRegex(t.texto, RE_CERTIFICADO);
  add('email', emails(t.texto));
  for (const [a, b] of porRegex(t.texto, RE_HOST_ESPECIAL)) {
    const host = t.texto.slice(a, b);
    brutos.push({ tipo: /^(?:wa\.|api\.whatsapp|chat\.whatsapp|whatsapp)/.test(host) ? 'whatsapp' : 'url', a, b });
  }
  add('url', porRegex(t.texto, RE_URL_ESQUEMA));
  add('url', porRegex(t.texto, RE_DOMINIO));
  add('telefone', telefones(t, mascaras));
  if (opcoes.arroba) add('arroba', porRegex(t.texto, RE_ARROBA_USUARIO));

  // Mapeia para o texto original e junta sobreposições (prioridade: email > whatsapp > url > telefone > arroba).
  const prioridade: Record<TipoContato, number> = { email: 0, whatsapp: 1, url: 2, telefone: 3, arroba: 4 };
  const mapeados = brutos
    .map((x) => ({ tipo: x.tipo, inicio: t.ini[x.a], fim: t.fim[x.b - 1] }))
    .sort((x, y) => x.inicio - y.inicio || y.fim - x.fim);
  const achados: AchadoContato[] = [];
  for (const m of mapeados) {
    const ult = achados[achados.length - 1];
    if (ult && m.inicio < ult.fim) {
      if (m.fim > ult.fim) ult.fim = m.fim;
      if (prioridade[m.tipo] < prioridade[ult.tipo]) ult.tipo = m.tipo;
    } else {
      achados.push({ tipo: m.tipo, inicio: m.inicio, fim: m.fim, trecho: '' });
    }
  }
  for (const a of achados) a.trecho = texto.slice(a.inicio, a.fim);
  return { bloqueado: achados.length > 0, achados, tipos: [...new Set(achados.map((a) => a.tipo))] };
}

/** Troca cada trecho achado por uma marca. Sem `achados`, detecta antes. */
export function mascararContato(texto: string, achados?: readonly AchadoContato[], marca = MARCA_MASCARA): string {
  const lista = achados ?? detectarContato(texto).achados;
  let saida = '';
  let pos = 0;
  for (const a of lista) {
    saida += texto.slice(pos, a.inicio) + marca;
    pos = a.fim;
  }
  return saida + texto.slice(pos);
}

/** Resultado pronto para validação de formulário e do BFF. */
export function validarTextoPublico(texto: string, opcoes?: OpcoesFiltroContato):
  | { ok: true }
  | { ok: false; mensagem: string; achados: AchadoContato[] } {
  const r = detectarContato(texto, opcoes);
  return r.bloqueado ? { ok: false, mensagem: MENSAGEM_CONTATO, achados: r.achados } : { ok: true };
}
