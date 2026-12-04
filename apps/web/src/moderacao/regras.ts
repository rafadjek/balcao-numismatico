/** Regras puras da moderação (sem tela): idade do caso, prioridade, prazo de suspensão e texto dos erros. */

export const MOTIVOS = [
  ['item_proibido', 'Item proibido'],
  ['fotos_insuficientes', 'Fotos insuficientes'],
  ['informacao_enganosa', 'Informação enganosa'],
  ['contato_no_texto', 'Contato no texto'],
  ['replica_sem_marca', 'Réplica sem marcação'],
  ['fora_do_tema', 'Fora do tema'],
  ['abuso', 'Abuso'],
  ['fraude', 'Fraude'],
  ['outro', 'Outro'],
] as const;
export type MotivoId = (typeof MOTIVOS)[number][0];
export const ROTULO_MOTIVO: Record<string, string> = Object.fromEntries(MOTIVOS);

export const ITENS_CHECKLIST = [
  ['fotos', 'Fotos da peça, frente e verso, e são próprias'],
  ['texto', 'Título e descrição batem com as fotos'],
  ['itens_proibidos', 'Não é item proibido nem roubado'],
  ['replica', 'Réplica está marcada'],
  ['sem_contato', 'Sem telefone, e-mail ou link'],
] as const;
export type ChaveChecklist = (typeof ITENS_CHECKLIST)[number][0];

export const TEXTO_PAUSA: Record<string, string> = {
  dono: 'Pausa do vendedor',
  inatividade: 'Pausa por inatividade',
  denuncia: 'Pausa por denúncias',
  moderador: 'Pausa da moderação',
  suspensao: 'Conta suspensa',
  exclusao: 'Exclusão da conta pedida',
};

/** Pausas que o moderador pode encerrar ao aprovar, só com confirmação explícita. */
export const PAUSAS_CONFIRMAVEIS = ['denuncia', 'moderador'];
/** Pausas que sempre bloqueiam a aprovação. */
export const PAUSAS_BLOQUEANTES = ['suspensao', 'exclusao'];

export interface Idade {
  texto: string;
  /** Mais de 24 horas esperando. */
  atrasado: boolean;
  /** Para leitor de tela e para o atributo title. */
  extenso: string;
}

/** "3 d 4 h", "5 h 20 min", "12 min", "agora". */
export function idadeDe(desde: string, agora: number): Idade {
  const min = Math.max(0, Math.floor((agora - new Date(desde).getTime()) / 60_000));
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  let texto: string;
  let extenso: string;
  if (min < 1) {
    texto = 'agora';
    extenso = 'enviado agora';
  } else if (d > 0) {
    texto = `${d} d ${h} h`;
    extenso = `esperando há ${d} ${d === 1 ? 'dia' : 'dias'} e ${h} ${h === 1 ? 'hora' : 'horas'}`;
  } else if (h > 0) {
    texto = `${h} h ${String(m).padStart(2, '0')} min`;
    extenso = `esperando há ${h} ${h === 1 ? 'hora' : 'horas'} e ${m} min`;
  } else {
    texto = `${m} min`;
    extenso = `esperando há ${m} min`;
  }
  return { texto, atrasado: min >= 1440, extenso };
}

/** Prioridade da fila de denúncias: 3 denunciantes distintos ou mais no alvo (campo `denuncias_no_alvo` do contrato v3). */
export const LIMITE_PRIORIDADE = 3;

/** Alvos com 3 ou mais denunciantes vêm primeiro (a 3ª pausa o anúncio); dentro de cada grupo, o mais antigo primeiro. */
export function ordenarDenuncias<T extends { denuncias_no_alvo: number; criada_em: string }>(itens: T[]): T[] {
  const grave = (i: T) => i.denuncias_no_alvo >= LIMITE_PRIORIDADE;
  return [...itens].sort((a, b) => Number(grave(b)) - Number(grave(a)) || new Date(a.criada_em).getTime() - new Date(b.criada_em).getTime());
}

/** Fim da suspensão: o dia escolhido (aaaa-mm-dd) vale até 23:59:59 em Brasília (UTC-3, sem horário de verão). Devolve null se a data não existe ou já passou. */
export function fimDaSuspensao(dia: string, agora: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  if (!m) return null;
  const [a, me, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(a, me - 1, d, 23 + 3, 59, 59);
  const conf = new Date(t);
  if (new Date(Date.UTC(a, me - 1, d)).getUTCDate() !== d) return null;
  if (t <= agora) return null;
  return conf.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Texto do erro da decisão, pelo código. `recarregar` pede atualizar o caso; `fila` pede atualizar a fila. */
export interface TextoErro {
  mensagem: string;
  recarregar?: boolean;
  fila?: boolean;
}
export function textoErroDecisao(codigo: string): TextoErro | null {
  switch (codigo) {
    case 'JA_DECIDIDO':
      return { mensagem: 'Outro moderador já decidiu este caso. Nada foi alterado pela sua ação.', fila: true };
    case 'VERSAO_ALTERADA':
      return { mensagem: 'O anúncio mudou depois que você abriu. Recarregamos os dados: confira de novo antes de decidir.', recarregar: true };
    case 'CASO_PROPRIO':
      return { mensagem: 'Você não pode decidir um caso seu. Outro moderador precisa assumir.' };
    case 'TRANSICAO_INVALIDA':
      return { mensagem: 'O estado do anúncio mudou e esta ação não vale mais.', recarregar: true };
    case 'CHECKLIST_PENDENTE':
      return { mensagem: 'Marque todos os itens da lista antes de aprovar.' };
    case 'MOTIVO_OBRIGATORIO':
      return { mensagem: 'Escolha o motivo da recusa.' };
    case 'PAUSA_BLOQUEIA_APROVACAO':
      return { mensagem: 'A conta está suspensa ou pediu a exclusão. O anúncio não pode ser aprovado agora.', recarregar: true };
    case 'PAUSA_EXCLUSAO_BLOQUEIA':
      return { mensagem: 'A conta pediu a exclusão. Enquanto o pedido valer, nada é liberado.', recarregar: true };
    case 'CONFIRMACAO_EXPLICITA_OBRIGATORIA':
      return { mensagem: 'Há pausa de denúncia ou da moderação. Confirme que quer encerrá-la ao aprovar.', recarregar: true };
    case 'CONTA_INATIVA':
      return { mensagem: 'A conta do vendedor não está ativa. O anúncio não pode ser aprovado.' };
    case 'LIMITE_ANUNCIOS':
      return { mensagem: 'O vendedor já está no limite de 30 anúncios ativos e em análise. Só uma contestação procedente passa disso.' };
    case 'MODERADOR_DIFERENTE_OBRIGATORIO':
      return { mensagem: 'Há outro moderador disponível, e ele precisa revisar esta decisão. Deixe o caso para ele.' };
    case 'ESPERA_24H':
      return { mensagem: 'Você é o único moderador que pode revisar. A revisão só vale 24 horas depois da decisão e com uma nova justificativa.' };
    case 'JUSTIFICATIVA_OBRIGATORIA':
      return { mensagem: 'Escreva a justificativa (pelo menos 10 letras).' };
    case 'FOTO_REPETIDA':
      return { mensagem: 'O vendedor já usa a mesma foto em outro anúncio aberto. O anúncio só volta quando aquele for encerrado.' };
    case 'CONTESTACAO_NAO_PROCEDENTE':
      return { mensagem: 'Só uma contestação procedente passa do limite de anúncios.' };
    case 'CONFLITO':
      return { mensagem: 'Esta conta já tem uma sanção em vigor. Encerre a atual antes de aplicar outra.' };
    case 'ORIGEM_PAUSA_INVALIDA':
      return { mensagem: 'Esta pausa não pode ser encerrada por aqui.', recarregar: true };
    default:
      return null;
  }
}
