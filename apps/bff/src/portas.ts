/**
 * Portas do BFF para o que fica fora dele (L2B1b). O app não conhece driver de banco nem cliente de Auth:
 * recebe estas interfaces. Banco real (REST do Supabase) e Auth real entram na L2B2; aqui só simulador e testes.
 */
export type FuncaoRpc =
  | 'resolver_sessao' | 'sessao_conta' | 'abrir_sessao' | 'abrir_sessao_restrita' | 'encerrar_sessao' | 'revogar_sessoes_da_conta'
  | 'reautenticar_sessao' | 'reservar_tentativa' | 'concluir_tentativa' | 'concluir_recuperacao'
  | 'iniciar_cadastro' | 'vincular_auth_cadastro' | 'iniciar_conclusao' | 'concluir_cadastro'
  | 'versoes_vigentes' | 'revisao_cadastro' | 'reservar_email' | 'caso_recuperacao' | 'gravar_email_cifrado'
  | 'verificar_acao' | 'texto_vigente' | 'conta_ler' | 'conta_atualizar' | 'consentimentos_listar' | 'consentimento_registrar'
  | 'contato_definir' | 'contato_remover' | 'email_troca_pedir' | 'email_troca_confirmar' | 'reservar_confirmacao' | 'canal_email_resultado';

/** Envelope devolvido pelas RPCs do schema api: {status, corpo}. */
export interface RespostaRpc {
  status: number;
  corpo: Record<string, unknown>;
}

export interface Banco {
  /** Chama api.<fn>(sessao_hash, ctx, dados). Lança se o banco não responder. */
  chamar(fn: FuncaoRpc, sessaoHash: string | null, ctx: Record<string, unknown>, dados: Record<string, unknown>): Promise<RespostaRpc>;
}

/**
 * Resultado da senha no Auth. Só `recusada` (4xx, exceto 429) conta como falha nos limites.
 * 429, 5xx, timeout e resposta malformada são `indefinido`: 503, sem contar.
 */
export type ResultadoEntrada =
  | { tipo: 'ok'; userId: string; acesso: string }
  | { tipo: 'recusada'; http: number }
  | { tipo: 'indefinido'; http?: number };

export type ResultadoLink = { tipo: 'ok'; userId: string } | { tipo: 'invalido' } | { tipo: 'indisponivel' };

/** Adaptador do Auth. O token de acesso do Auth nunca sai do BFF: vive só entre `entrar` e `sair`. */
export interface AuthPort {
  entrar(email: string, senha: string): Promise<ResultadoEntrada>;
  /** Encerra a sessão aberta no Auth. false = não foi possível confirmar. */
  sair(acesso: string): Promise<boolean>;
  convidar(email: string): Promise<{ userId: string } | null>;
  recuperar(email: string): Promise<boolean>;
  verificarLink(tokenHash: string, tipo: string): Promise<ResultadoLink>;
  usuario(userId: string): Promise<{ email: string } | null>;
  definirSenha(userId: string, senha: string): Promise<boolean>;
  /** Pede ao Auth o link de confirmação NO ENDEREÇO NOVO. false = não foi possível enviar. */
  trocarEmail(userId: string, novoEmail: string): Promise<boolean>;
}
