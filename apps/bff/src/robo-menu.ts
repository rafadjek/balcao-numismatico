/**
 * Menu do robô do WhatsApp (M3): entende o que a pessoa escreveu e monta os textos de resposta.
 * Sem banco e sem rede: a rota (rotas-m3.ts) chama o banco conforme o comando e usa estes textos.
 * Nenhum texto aqui leva telefone de ninguém: só links do site e códigos #NUM.
 */

/** Versão do texto de consentimento dos alertas pelo WhatsApp (guardada no opt-in). */
export const TEXTO_VERSAO_ALERTAS = 'wa-2026-12-06';
/** Versão do texto de consentimento do catálogo diário pelo WhatsApp (A93). */
export const TEXTO_VERSAO_CATALOGO = 'wa-cat-2026-12-06';

/**
 * Opções para tocar (M3, 07/12/2026): o texto da resposta leva no fim a lista "⟦A|B|C⟧"; a rota /interno/robo/reservar a separa e a VM
 * manda as opções como enquete do WhatsApp (o botão de verdade só existe na API oficial, paga). O toque volta como texto da opção,
 * então cada rótulo precisa ser entendido aqui também quando digitado. Mínimo 2 e máximo 12 opções (limite da enquete).
 */
/** Tira "⟦" e "⟧" de texto vindo de fora (mensagem, título), para ninguém montar opções falsas na enquete. */
export const semMarca = (t: string): string => t.replace(/[⟦⟧]/g, '');
export const comOpcoes = (texto: string, opcoes: readonly string[]): string => (opcoes.length >= 2 ? `${semMarca(texto)}\n\n⟦${opcoes.slice(0, 12).join('|')}⟧` : texto);
export function separarOpcoes(t: string): { texto: string; opcoes?: string[] } {
  const m = /\n\n⟦([^⟦⟧]{1,1300})⟧$/.exec(t);
  if (!m) return { texto: t };
  const opcoes = (m[1] as string).split('|').map((o) => o.trim().slice(0, 100)).filter(Boolean).slice(0, 12);
  const texto = t.slice(0, m.index).trim();
  return opcoes.length >= 2 && texto ? { texto, opcoes } : { texto: texto || t };
}

/** Maiúsculas, sem acento, sem pontuação nas pontas e com espaços simples. */
export function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^A-Z0-9#]+|[^A-Z0-9]+$/g, '');
}

const PALAVRAS_SAIR = new Set(['SAIR', 'PARAR', 'PARE', 'STOP', 'CANCELAR', 'DESCADASTRAR', 'SAIR DA LISTA', 'NAO QUERO MAIS']);
/** SAIR em qualquer caixa, com ou sem acento e pontuação (A70). Vale em qualquer momento da conversa. */
export const ehSair = (texto: string): boolean => PALAVRAS_SAIR.has(normalizar(texto));

const SAUDACOES = new Set(['OI', 'OLA', 'OIE', 'MENU', 'AJUDA', 'INICIO', '0', 'BOM DIA', 'BOA TARDE', 'BOA NOITE', 'VOLTAR', 'HELLO', 'VOLTAR AO MENU']);
const SIM = new Set(['SIM', 'S', 'QUERO', 'PODE', 'OK', 'CLARO', 'SIM, ME AVISE']);
const NAO = new Set(['NAO', 'N', 'NAO QUERO', 'AGORA NAO', 'NAO, OBRIGADO']);

export type Comando =
  | { tipo: 'menu'; naoEntendi: boolean }
  | { tipo: 'buscar_pedir' }
  | { tipo: 'buscar'; q: string }
  | { tipo: 'meus' }
  | { tipo: 'alertas' }
  | { tipo: 'vincular_ajuda' }
  | { tipo: 'vincular'; codigo: string }
  | { tipo: 'vendido'; numero: number }
  | { tipo: 'sim'; q: string }
  | { tipo: 'catalogo'; ligar: boolean }
  | { tipo: 'nao' }
  | { tipo: 'anunciar' }
  | { tipo: 'anunciar_cancelar' }
  | { tipo: 'anunciar_passo'; texto: string }
  | { tipo: 'midia'; midia: string };

/** CANCELAR, MENU ou 0 dentro do anúncio: desiste e apaga as fotos. VOLTAR volta uma etapa (robo-anunciar.ts). */
const SAIR_DO_ANUNCIO = new Set(['CANCELAR', 'CANCELAR ANUNCIO', 'MENU', 'VOLTAR AO MENU', 'INICIO', '0']);
export const emAnuncio = (estado: string): boolean => estado.startsWith('anunciar_');
/** CANCELAR é palavra de SAIR (A70), mas dentro do anúncio só desiste do anúncio. */
export const ehCancelar = (texto: string): boolean => normalizar(texto) === 'CANCELAR';

/** O que a pessoa pediu, a partir do texto e do ponto da conversa (estado guardado no banco por 2 h). */
export function interpretar(texto: string, estado: string, contexto: Record<string, unknown>, primeira = false, midia?: string): Comando {
  const n = normalizar(texto);
  if (emAnuncio(estado)) {
    // Dentro do anúncio (opção 6) cada resposta é um passo; só CANCELAR/MENU saem. Vídeo, áudio e documento: resposta educada.
    if (SAIR_DO_ANUNCIO.has(n)) return { tipo: 'anunciar_cancelar' };
    if (midia) return { tipo: 'midia', midia };
    return { tipo: 'anunciar_passo', texto };
  }
  if (midia) return { tipo: 'midia', midia };
  // Toque numa enquete velha do anúncio (a conversa de 2 h já expirou): só o menu, nunca SAIR.
  if (n === 'CANCELAR ANUNCIO') return { tipo: 'menu', naoEntendi: false };
  const vinc = /^VINCULAR\s*(\d{6})$/.exec(n) ?? (estado === 'vincular' ? /^(\d{6})$/.exec(n) : null);
  if (vinc) return { tipo: 'vincular', codigo: vinc[1] as string };
  const vend = /^VENDIDO\s*#?\s*(?:NUM\s*-?\s*)?(\d{1,9})$/.exec(n);
  if (vend) return { tipo: 'vendido', numero: Number(vend[1]) };
  if (primeira || SAUDACOES.has(n)) return { tipo: 'menu', naoEntendi: false };
  if (estado === 'alerta_oferta' && typeof contexto.q === 'string') {
    if (SIM.has(n)) return { tipo: 'sim', q: contexto.q };
    if (NAO.has(n)) return { tipo: 'nao' };
  }
  if (n === '1' || n === 'BUSCAR' || n === 'BUSCAR PECAS') return { tipo: 'buscar_pedir' };
  if (n === '2' || n === 'MEUS ANUNCIOS') return { tipo: 'meus' };
  if (n === '3' || n === 'ALERTAS' || n === 'MEUS ALERTAS') return { tipo: 'alertas' };
  if (n === '4' || n === 'VINCULAR' || n === 'LIGAR MEU WHATSAPP AO SITE' || n === 'QUERO VENDER' || n === 'QUERO VENDER TAMBEM') return { tipo: 'vincular_ajuda' };
  if (n === 'CATALOGO PARAR' || n === 'PARAR CATALOGO' || n === 'SAIR CATALOGO' || n === 'SAIR DO CATALOGO') return { tipo: 'catalogo', ligar: false };
  if (n === '5' || n === 'CATALOGO' || n === 'CATALOGO DO DIA') return { tipo: 'catalogo', ligar: true };
  if (n === '6' || n === 'ANUNCIAR' || n === 'ANUNCIAR UMA PECA' || n === 'VENDER') return { tipo: 'anunciar' };
  const q = texto.replace(/\s+/g, ' ').trim();
  if ((estado === 'buscar' || estado === 'alerta_oferta') && q.length >= 2 && q.length <= 100) return { tipo: 'buscar', q };
  return { tipo: 'menu', naoEntendi: true };
}

/**
 * Rótulos do menu (enquete). Os números de antes (1 a 6) continuam valendo quando digitados.
 * Dois menus (pedido do Rafael, 07/12/2026): quem só compra não vê Anunciar nem Meus anúncios. As opções de vendedor aparecem
 * para o número ligado a uma conta do site; o comprador vê "Quero vender também", que explica como ligar o número.
 */
export const OPCOES_MENU = ['Anunciar uma peça', 'Buscar peças', 'Meus anúncios', 'Meus alertas', 'Catálogo do dia'] as const;
export const OPCOES_MENU_COMPRADOR = ['Buscar peças', 'Meus alertas', 'Catálogo do dia', 'Quero vender também'] as const;
const corpoMenu = [
  'Olá! Aqui é o *Balcão Numismático*, o classificado de moedas, cédulas e selos entre colecionadores.',
  '',
  'O que você quer fazer? Toque numa opção abaixo.',
  '(*Catálogo do dia*: uma mensagem por dia com as peças novas.)',
  '',
  'Para não receber mais mensagens, responda *SAIR*.'
].join('\n');
/** Menu de quem tem o número ligado a uma conta (pode vender). */
export const TEXTO_MENU = comOpcoes(corpoMenu, OPCOES_MENU);
/** Menu de quem só compra (número sem conta ligada). */
export const TEXTO_MENU_COMPRADOR = comOpcoes(corpoMenu, OPCOES_MENU_COMPRADOR);

export const TEXTO_NAO_ENTENDI = 'Não entendi. Escolha uma opção do menu:';
export const TEXTO_BUSCAR = comOpcoes('O que você procura? Escreva, por exemplo: *960 réis 1868* ou *cédula cruzeiro*.', ['Voltar ao menu', 'Meus alertas']);
export const TEXTO_VINCULAR = (site: string) =>
  [
    'Para vender pelo WhatsApp, ligue este número à sua conta do site:',
    `1. Entre no site ${site}/conta (se ainda não tem conta, toque em *Criar conta*; é grátis)`,
    '2. Em *WhatsApp*, toque em *Gerar código*',
    '3. Mande aqui: *VINCULAR* e o código de 6 números (exemplo: VINCULAR 123456)'
  ].join('\n');
export const TEXTO_NAO_VINCULADO = (site: string) => `Este WhatsApp ainda não está ligado a uma conta do site.\n\n${TEXTO_VINCULAR(site)}`;

export interface ItemBusca {
  codigo: string;
  titulo: string;
  preco_formatado: string;
}
export const linkAnuncio = (site: string, codigo: string) => `${site}/anuncio/${codigo.replace(/^#/, '')}`;

/** Resultado da busca: até 5 peças com link do site (nunca telefone) e a oferta do alerta. */
export function textoBusca(site: string, q: string, itens: ItemBusca[], mais: boolean): string {
  if (itens.length === 0) {
    return comOpcoes(`Não achei peças com “${q}” agora.\n\nQuer que eu avise aqui quando aparecer? Ou escreva outra busca.`, ['Sim, me avise', 'Não, obrigado', 'Voltar ao menu']);
  }
  const linhas = itens.map((i) => `• ${i.titulo} (${i.preco_formatado})\n${linkAnuncio(site, i.codigo)}`);
  const verMais = mais ? `\n\nVer todas: ${site}/?q=${encodeURIComponent(q)}` : '';
  return comOpcoes(`Achei estas peças com “${q}”:\n\n${linhas.join('\n\n')}${verMais}\n\nQuer que eu avise aqui quando aparecer peça nova assim? Ou escreva outra busca.`, ['Sim, me avise', 'Não, obrigado', 'Voltar ao menu']);
}

export const TEXTO_ALERTA_CRIADO = (resumo: string) =>
  `Pronto! Vou avisar aqui quando aparecer: ${resumo}.\nNo máximo 5 avisos por dia. Para parar, responda *SAIR*.`;
export const TEXTO_ALERTA_LIMITE = 'Você já tem o máximo de alertas. Apague algum no site, em Alertas, e tente de novo.';

export function textoMeus(site: string, itens: { codigo: string; titulo: string; estado: string; preco: string }[]): string {
  if (itens.length === 0) return `Você ainda não tem anúncios. Para anunciar, entre em ${site}/anunciar`;
  const EST: Record<string, string> = {
    ativo: 'publicado', pausado: 'pausado', vendido: 'vendido', rascunho: 'rascunho', pendente: 'em análise', recusado: 'recusado', removido: 'removido'
  };
  const linhas = itens.map((i) => `• ${i.codigo} ${i.titulo} (${i.preco}), ${EST[i.estado] ?? i.estado}`);
  return `Seus anúncios:\n\n${linhas.join('\n')}\n\nVendeu alguma peça? Responda *VENDIDO* e o código (exemplo: VENDIDO #NUM-1234).`;
}

export function textoAlertas(site: string, itens: { resumo: string; whatsapp: boolean }[]): string {
  if (itens.length === 0) return 'Você não tem alertas. Escolha *1*, busque a peça e responda *SIM* para criar um.';
  const linhas = itens.map((i) => `• ${i.resumo}${i.whatsapp ? '' : ' (só no site)'}`);
  return `Seus alertas:\n\n${linhas.join('\n')}\n\nPara apagar um alerta, entre em ${site}/alertas. Para parar todos aqui, responda *SAIR*.`;
}

export const TEXTO_VINCULADO = (nome: string | null) => `Pronto${nome ? `, ${nome.split(' ')[0]}` : ''}! Este WhatsApp está ligado à sua conta do site.\n\n${TEXTO_MENU}`;
export const TEXTO_CODIGO_INVALIDO = 'Código inválido ou vencido. Gere um novo no site, em Minha conta > WhatsApp. O código vale 10 minutos.';
export const TEXTO_CODIGO_LIMITE = 'Muitas tentativas. Espere uma hora e gere um código novo no site.';
export const TEXTO_VENDIDO = (codigo: string, titulo: string) => `Pronto! ${codigo} ${titulo} foi marcado como vendido e saiu da vitrine.`;
export const TEXTO_CATALOGO_LIGADO = (site: string) =>
  `Pronto! Todo dia, a partir das 19h, mando aqui uma mensagem curta com o link das peças novas (só nos dias em que houver).
Para ver agora: ${site}/catalogo
Para parar só o catálogo, responda *CATALOGO PARAR*. Para parar tudo, *SAIR*.`;
export const TEXTO_CATALOGO_DESLIGADO = 'Pronto, você não recebe mais o catálogo do dia. Os seus alertas continuam.';
export const TEXTO_VENDIDO_NAO = 'Não achei esse anúncio entre os seus publicados ou pausados. Confira o código em *2* Meus anúncios.';
