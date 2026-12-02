/** Mensagem já validada e reduzida ao mínimo (saída do parser). */
export interface EntradaWhatsApp {
  messageId: string;
  chatId: string;
  senderPhone: string;
  senderName?: string;
  isGroup: boolean;
  fromMe: boolean;
  text?: string;
  buttonReplyId?: string;
  imageUrl?: string;
  audioUrl?: string;
  timestamp?: number;
}

export type EstadoRobo =
  | 'INICIAL'
  | 'MENU_INICIAL'
  | 'AGUARDANDO_BUSCA'
  | 'AGUARDANDO_FOTOS'
  | 'AGUARDANDO_ALERTA_TERMO'
  | 'AGUARDANDO_SIM_ALERTA';

/** Estado e fatos conhecidos, entregues por parâmetro (o M3 os lê do banco). */
export interface ContextoRobo {
  estado: EstadoRobo;
  /** Remetente tem conta vinculada (A73). */
  vinculado: boolean;
  /** Grupo foi autorizado por um admin (A76). Ignorado para privado. */
  grupoAutorizado: boolean;
  /** O robô já respondeu uma vez neste grupo para esta captação (A77). */
  captacaoRespondida: boolean;
  /** Termo de alerta aguardando o SIM do usuário (A69). */
  termoPendente?: string;
  /** Endereço do site, sem telefone. */
  linkSite: string;
}

export interface Botao {
  id: string;
  title: string;
}

export interface Resposta {
  /** Destino: telefone (privado) ou chatId (grupo). Não deve ser registrado em log. */
  para: string;
  texto: string;
  botoes?: Botao[];
}

/** Ações pretendidas. A FSM não executa nada; o M3 decide como cumprir. */
export type Acao =
  | { tipo: 'pedir_vinculo' }
  | { tipo: 'vincular_conta'; codigo: string }
  | { tipo: 'buscar'; termo: string }
  | { tipo: 'listar_meus_anuncios' }
  | { tipo: 'marcar_vendido'; codigo: string }
  | { tipo: 'agrupar_midia'; chatId: string }
  | { tipo: 'criar_alerta'; termo: string; versaoTexto: string }
  | { tipo: 'desativar_alertas' }
  | { tipo: 'captacao_pendente'; chatId: string; autor: string; messageId: string };

export interface ResultadoFsm {
  ignorado: boolean;
  motivo?: string;
  respostas: Resposta[];
  acoes: Acao[];
  contexto: ContextoRobo;
}
