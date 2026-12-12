/**
 * Portas do BFF para o que fica fora dele (L2B1b). O app não conhece driver de banco nem cliente de Auth:
 * recebe estas interfaces. Reais: banco-rest.ts, auth-supabase.ts e armazenamento-supabase.ts; simulados nos testes.
 */
export type FuncaoRpc =
  | 'resolver_sessao' | 'sessao_conta' | 'abrir_sessao' | 'abrir_sessao_restrita' | 'encerrar_sessao' | 'revogar_sessoes_da_conta'
  | 'reautenticar_sessao' | 'reservar_tentativa' | 'concluir_tentativa' | 'concluir_recuperacao'
  | 'iniciar_cadastro' | 'vincular_auth_cadastro' | 'iniciar_conclusao' | 'concluir_cadastro'
  | 'versoes_vigentes' | 'revisao_cadastro' | 'reservar_email' | 'caso_recuperacao' | 'gravar_email_cifrado'
  | 'verificar_acao' | 'texto_vigente' | 'conta_ler' | 'conta_atualizar' | 'consentimentos_listar' | 'consentimento_registrar'
  | 'anuncios_publicos' | 'anuncio_publico' | 'anuncio_criar' | 'anuncio_editar' | 'anuncio_preco' | 'anuncio_acao' | 'anuncio_dono' | 'anuncios_dono'
  | 'foto_reservar' | 'foto_concluir' | 'foto_apagar' | 'foto_recusar' | 'fotos_apagar_listar' | 'fotos_apagar_concluir' | 'midia_conferir'
  | 'moderacao_fila' | 'moderacao_detalhe' | 'moderacao_decidir' | 'denuncia_criar' | 'denuncia_decidir' | 'contestacao_criar' | 'contestacao_decidir'
  | 'decisoes_minhas' | 'contestacoes_minhas' | 'sancao_aplicar' | 'sancoes_listar' | 'sancao_encerrar' | 'notificacoes_listar' | 'notificacoes_lidas'
  | 'papel_conceder' | 'papel_retirar' | 'papeis_listar'
  | 'favorito_definir' | 'favoritos_listar' | 'interesse_registrar' | 'interesse_remover' | 'interesses_listar' | 'bloqueio_definir' | 'bloqueios_listar'
  | 'contato_revelar' | 'negociacao_confirmar' | 'negociacoes_minhas' | 'avaliacao_criar' | 'perfil_reputacao'
  | 'contato_definir' | 'contato_remover' | 'email_troca_pedir' | 'email_troca_confirmar' | 'reservar_confirmacao' | 'canal_email_resultado'
  | 'exportacao_criar' | 'exportacao_ler' | 'exclusao_pedir' | 'exclusao_cancelar' | 'admin_saude' | 'canal_definir'
  | 'auditoria_listar' | 'config_definir' | 'dados_contato_pedir'
  | 'ia_reservar' | 'ia_concluir' | 'ia_conferir'
  | 'alertas_listar' | 'alerta_criar' | 'alerta_excluir' | 'whatsapp_situacao' | 'whatsapp_codigo' | 'whatsapp_desvincular' | 'whatsapp_admin' | 'whatsapp_chip'
  | 'referencia_preco' | 'catalogo_hoje' | 'facebook_situacao' | 'facebook_consentir' | 'facebook_admin' | 'facebook_verificado'
  | 'garimpo_publicos' | 'anuncio_garimpo' | 'anuncio_indicio_ler' | 'anuncio_indicio_mostrar' | 'album_listar' | 'album_adicionar' | 'album_remover'
  | 'admin_contas' | 'admin_conta_dado' | 'lista_espera_ler' | 'lista_espera_marcar' | 'admin_planos'
  | FuncaoInterna;

/**
 * RPCs internas (L6B2): assinatura `api.<fn>(ctx, dados)`, SEM sessão. Só o BFF as chama, depois de conferir a assinatura HMAC
 * da chamada interna (tick) ou por conta própria. O adaptador do banco usa a forma de dois argumentos para estas.
 */
export const RPC_INTERNAS = ['tick_interno', 'nonce_usar', 'outbox_reservar', 'outbox_concluir', 'outbox_falhar',
  'backup_iniciar', 'backup_diario', 'backup_objetos', 'backup_foto_conferir', 'backup_concluir',
  'robo_receber', 'robo_responder', 'robo_vincular', 'robo_meus', 'robo_vendido', 'robo_alerta', 'robo_alertas', 'robo_reservar', 'robo_resultado', 'robo_estado',
  'robo_sessao_abrir', 'robo_sessao_fechar', 'robo_conversa',
  'catalogo_enfileirar', 'robo_catalogo', 'fb_reservar', 'fb_resultado', 'canal_checagem',
  'fb_vitrine_reservar', 'fb_vitrine_resultado', 'fb_comentarios_reservar', 'fb_comentario_marcar', 'fb_comentario_resultado', 'fb_rotina_fim',
  'numista_pendentes', 'numista_gravar', 'metal_pendente', 'metal_gravar', 'uso_medir', 'cota_verificar'] as const;
export type FuncaoInterna = (typeof RPC_INTERNAS)[number];
export const ehInterna = (fn: FuncaoRpc): fn is FuncaoInterna => (RPC_INTERNAS as readonly string[]).includes(fn);

/** Envelope devolvido pelas RPCs do schema api: {status, corpo}. */
export interface RespostaRpc {
  status: number;
  corpo: Record<string, unknown>;
}

export interface Banco {
  /** Chama api.<fn>(sessao_hash, ctx, dados); para as de RPC_INTERNAS, api.<fn>(ctx, dados) (sessaoHash é ignorado). Lança se o banco não responder. */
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
  /** `ip`: IP da pessoa (CF-Connecting-IP), repassado ao Auth para o limite por IP (R3). */
  entrar(email: string, senha: string, ip?: string | null): Promise<ResultadoEntrada>;
  /** Encerra a sessão aberta no Auth. false = não foi possível confirmar. */
  sair(acesso: string): Promise<boolean>;
  convidar(email: string, ip?: string | null): Promise<{ userId: string } | null>;
  recuperar(email: string, ip?: string | null): Promise<boolean>;
  verificarLink(tokenHash: string, tipo: string, ip?: string | null): Promise<ResultadoLink>;
  usuario(userId: string): Promise<{ email: string } | null>;
  definirSenha(userId: string, senha: string): Promise<boolean>;
  /**
   * Pede ao Auth o link de confirmação NO ENDEREÇO NOVO. false = não foi possível enviar. `acesso`: token da sessão do Auth
   * que a rota acabou de abrir com a senha da pessoa (o Auth real só envia a partir dela) e encerra logo depois.
   */
  trocarEmail(userId: string, novoEmail: string, acesso: string, ip?: string | null): Promise<boolean>;
  /** Apaga o usuário no Auth (exclusão da conta, plano 12 etapa 4). true = não existe mais (apagado agora ou já ausente). */
  apagarUsuario(userId: string): Promise<boolean>;
}

/**
 * Resultado do processador de fotos (plano 8). 'ok' = os dois WebP (recodificados, sem metadados) JÁ ESTÃO no bucket privado
 * em `{fotoId}/1600.webp` e `{fotoId}/480.webp` (L3B2: a função grava ela mesma); `bytes` = soma dos dois.
 * 'indisponivel' pode ter deixado um dos dois arquivos: a rota apaga os dois antes de liberar a vaga.
 */
export type ResultadoProcessador =
  | { tipo: 'ok'; largura: number; altura: number; assinatura: string; shaPixels: string; bytes: number }
  | { tipo: 'invalida' }
  | { tipo: 'indisponivel' };
export interface ProcessadorPort {
  /**
   * O corpo chega em FLUXO, nunca lido no BFF (plano B de D1): o processador confere assinatura, tamanho real e conteúdo.
   * `tamanho` é o Content-Length já conferido (≤ 8 MiB). `tipo` declarado pelo navegador é só informativo (vai assinado).
   */
  processar(corpo: ReadableStream<Uint8Array<ArrayBuffer>>, tamanho: number, fotoId: string, tipo?: string): Promise<ResultadoProcessador>;
}
/** Bucket privado de fotos. `ler`: bytes, null se não existe, 'erro' se o Storage falhou. `apagar`: true se o arquivo não existe mais. */
export interface ArmazenamentoPort {
  gravar(chave: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean>;
  ler(chave: string): Promise<Uint8Array<ArrayBuffer> | null | 'erro'>;
  apagar(chave: string): Promise<boolean>;
}

/**
 * IA por foto (M2, F7). O adaptador recebe SÓ a imagem já recodificada (WebP sem metadados) e o tipo do pedido; a instrução é
 * fixa (packages/shared/src/dominio/ia.ts). Nenhum id, nome, e-mail, telefone ou localização entra aqui (A53).
 * 'ok' = JSON já interpretado (ainda NÃO filtrado: quem filtra é a rota, pela lista branca); 'invalida' = resposta fora do JSON;
 * 'indisponivel' = sem resposta útil (tecnica: timeout, 429, 5xx, rede; conta para o circuito do canal).
 * 'nao_enviado' = nada saiu para a IA (imagem com metadados): não conta em limite nenhum (0241).
 */
export type ResultadoIa = { tipo: 'ok'; dados: unknown } | { tipo: 'invalida' } | { tipo: 'indisponivel'; tecnica: boolean } | { tipo: 'nao_enviado' };
export type PedidoIa = 'anuncio' | 'busca' | 'anuncio_texto';
export interface IaPort {
  /** 'anuncio_texto' (robô do WhatsApp): todas as fotos do anúncio num pedido só, com o texto do anúncio na resposta. */
  identificar(imagem: Uint8Array | Uint8Array[], pedido: PedidoIa, sinal: AbortSignal): Promise<ResultadoIa>;
}
