/**
 * Esquemas de entidades. Saídas separadas por audiência: PÚBLICO (sem nenhum dado pessoal),
 * DONO (a própria pessoa) e MODERADOR (nunca e-mail nem telefone: só a rota de dados de
 * contato, com reautenticação e auditoria, devolve o dado pedido).
 */
import { z } from 'zod';
import { ESTADOS } from '../dominio';
import {
  Centavos, CodigoAnuncio, Cursor, Dia, Email, Id, Instante, PrecoFormatado, Telefone, Uf,
  VersaoTexto, pagina, textoPublico
} from './base';

export const Estado = z.enum(ESTADOS);
export const TipoPeca = z.enum(['moeda', 'cedula', 'selo', 'medalha', 'outro']);
export const Categoria = z.enum(['peca_avulsa', 'lote_colecao', 'lote']);
export const Conservacao = z.enum(['FDC', 'SOB', 'MBC', 'BC', 'R']);
export const PapelFoto = z.enum(['anverso', 'reverso', 'detalhe']);
export const OrigemPausaS = z.enum(['dono', 'inatividade', 'denuncia', 'moderador', 'suspensao', 'exclusao']);
export const Aceito = z.strictObject({ aceito: z.literal(true) });

export const CamposDominio = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  z.union([textoPublico(1, 200), z.number(), z.boolean(), z.array(textoPublico(1, 60)).max(12)])
);

/* ---------- Público ---------- */
export const FotoPublica = z.strictObject({
  id: Id,
  url: z.string().regex(/^\/midia\//).max(300),
  alt: z.string().min(1).max(200),
  largura: z.number().int().positive(),
  altura: z.number().int().positive()
});
export const VendedorPublico = z.strictObject({ id: Id, nome: z.string().min(2).max(60), uf: Uf });
export const CartaoAnuncio = z.strictObject({
  codigo: CodigoAnuncio,
  titulo: z.string().min(1).max(120),
  tipo: TipoPeca,
  categoria: Categoria,
  preco_centavos: Centavos.nullable(),
  preco_formatado: PrecoFormatado,
  replica: z.boolean(),
  estado: z.enum(['ativo', 'vendido']),
  foto: FotoPublica.nullable(),
  vendedor: VendedorPublico
});
export const ListaAnuncios = pagina(CartaoAnuncio);
export const DetalheAnuncioPublico = CartaoAnuncio.extend({
  id: Id,
  descricao: z.string().max(2000),
  quantidade: z.number().int().positive(),
  campos_dominio: CamposDominio,
  /** 0480: chaves de campos_dominio que vieram do catálogo Numista (o vendedor deixou em branco). */
  ficha_numista: z.array(z.enum(['diametro_mm', 'material', 'peso_g'])).min(1).max(3).nullable().optional(),
  fotos: z.array(FotoPublica.extend({ papel: PapelFoto, ordem: z.number().int().min(0).max(7) })).max(8),
  preco_por_peca: z.strictObject({ centavos: z.number().int().min(1), formatado: PrecoFormatado, rotulo: z.literal('por peça') }).nullable(),
  publicado_em: Instante,
  faixa: z.enum(['vendida']).nullable()
});
export const PerfilPublico = z.strictObject({
  id: Id,
  nome: z.string().min(2).max(60),
  uf: Uf,
  membro_desde: Dia,
  negociacoes_confirmadas: z.number().int().min(0),
  avaliacoes: z.strictObject({ quantidade: z.number().int().min(0), nota_media: z.number().min(1).max(5).nullable() }),
  rotulo_reputacao: z.string().min(1).max(80)
});
export const UrlsMidia = z.strictObject({
  urls: z.array(z.strictObject({ id: Id, url: z.string().regex(/^\/midia\//).max(300), expira_em: Instante })).max(24)
});
const CampoTipo = z.strictObject({
  chave: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  rotulo: z.string().min(1).max(80),
  tipo: z.enum(['texto', 'numero', 'lista']),
  obrigatorio: z.boolean(),
  unidade: z.string().max(10).optional(),
  opcoes: z.array(z.string().min(1).max(60)).max(40).optional()
});
export const TiposPeca = z.strictObject({
  tipos: z.array(z.strictObject({ tipo: TipoPeca, rotulo: z.string().max(40), fotos_minimas: z.number().int().min(0).max(8), campos: z.array(CampoTipo).max(40) })).max(5)
});
export const TipoTexto = z.enum(['termos', 'privacidade', 'regras', 'como-funciona', 'itens-proibidos']);
export const TextoVigente = z.strictObject({
  tipo: TipoTexto, versao: VersaoTexto, vigente_desde: Dia, titulo: z.string().max(120), conteudo: z.string().max(50_000)
});
export const Saude = z.strictObject({ estado: z.enum(['ok', 'degradado']), versao: z.string().min(1).max(40) });

/* ---------- Sessão e conta (própria pessoa) ---------- */
/** A28: motivo e prazo visíveis à própria pessoa; nunca quem decidiu. */
export const Suspensao = z.strictObject({ motivo: z.string().min(1).max(500), fim: Instante.nullable() });
export const EstadoConta = z.enum(['ativa', 'suspensa', 'banida', 'em_exclusao']);
export const ContaResumo = z.strictObject({
  id: Id, nome: z.string().min(2).max(60), uf: Uf, email: Email, email_confirmado: z.boolean(), estado: EstadoConta
});
export const PapelConta = z.enum(['usuario', 'moderador', 'admin']);
export const Escopo = z.enum(['completo', 'cadastro', 'recuperacao']);
export const Sessao = z.discriminatedUnion('visitante', [
  /** v10 (M2): `ia_disponivel` = a IA por foto pode ser oferecida (chave no servidor e, logado, canal ligado). Ausente = não. */
  z.strictObject({ visitante: z.literal(true), ia_disponivel: z.boolean().optional() }),
  z.strictObject({
    visitante: z.literal(false),
    ia_disponivel: z.boolean().optional(),
    conta: ContaResumo,
    suspensao: Suspensao.nullable(),
    papeis: z.array(PapelConta).min(1).max(3),
    escopo: Escopo,
    csrf: z.string().min(20).max(200),
    reautenticado_ate: Instante.nullable()
  })
]);
/** v5 (C1): o vendedor escolhe telefone OU e-mail de contato, com as mesmas proteções da revelação. */
export const TipoContato = z.enum(['telefone', 'email']);
/** O contato da própria conta, sempre mascarado (o valor completo só sai na revelação a outra pessoa). */
export const ContatoProprio = z.strictObject({ tipo: TipoContato, mascarado: z.string().min(3).max(260) });
export const ContaPropria = ContaResumo.extend({
  cidade: z.string().max(80).nullable(),
  criada_em: Instante,
  contato: ContatoProprio.nullable(),
  suspensao: Suspensao.nullable()
});
export const Consentimento = z.strictObject({
  tipo: z.enum(['termos', 'privacidade', 'contato', 'ia', 'facebook']), versao: VersaoTexto, acao: z.enum(['aceitou', 'revogou']), em: Instante
});
export const Consentimentos = z.strictObject({ itens: z.array(Consentimento).max(200) });
export const NegocioPendenteRevisao = z.strictObject({
  escopo: z.enum(['cadastro', 'recuperacao']),
  expira_em: Instante,
  revisao: z.strictObject({ nome: z.string().max(60).nullable(), uf: Uf.nullable() }),
  versoes_vigentes: z.strictObject({ termos: VersaoTexto, privacidade: VersaoTexto })
});
/** v2: saída própria de POST /auth/confirmar com tipo=troca_email. Neutra: não abre sessão nem devolve e-mail. */
export const TrocaEmailConfirmada = z.strictObject({ escopo: z.literal('troca_email'), confirmado: z.literal(true) });
/** União discriminada por `escopo`: cadastro/recuperação (revisão) ou troca de e-mail. */
export const ConfirmacaoLink = z.discriminatedUnion('escopo', [
  NegocioPendenteRevisao.extend({ escopo: z.literal('cadastro') }),
  NegocioPendenteRevisao.extend({ escopo: z.literal('recuperacao') }),
  TrocaEmailConfirmada
]);
export const ReautenticacaoOk = z.strictObject({ reautenticado_ate: Instante, csrf: z.string().min(20).max(200) });
/** v5 (C1): telefone (com link https do WhatsApp) ou e-mail (a tela monta o mailto). */
export const ContatoRevelado = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('telefone'), telefone: Telefone, link_externo: z.string().url().max(300) }),
  z.strictObject({ tipo: z.literal('email'), email: Email })
]);

/* ---------- Anúncio do dono ---------- */
export const FotoDono = z.strictObject({
  id: Id, papel: PapelFoto, ordem: z.number().int().min(0).max(7), alt: z.string().max(200),
  url_privada: z.string().regex(/^\/midia\//).max(300), largura: z.number().int().positive(), altura: z.number().int().positive()
});
export const FotoUpload = z.strictObject({
  id: Id, largura: z.number().int().positive(), altura: z.number().int().positive(), url_privada: z.string().regex(/^\/midia\//).max(300)
});
export const AnuncioDono = z.strictObject({
  id: Id,
  codigo: CodigoAnuncio.nullable(),
  estado: Estado,
  tipo: TipoPeca,
  categoria: Categoria,
  titulo: z.string().max(120),
  descricao: z.string().max(2000),
  preco_centavos: Centavos.nullable(),
  preco_formatado: PrecoFormatado,
  quantidade: z.number().int().positive(),
  replica: z.boolean(),
  campos_dominio: CamposDominio,
  fotos: z.array(FotoDono).max(8),
  pausas_abertas: z.array(z.strictObject({ origem: OrigemPausaS, desde: Instante })).max(6),
  decisao_recente: z.strictObject({ tipo: z.enum(['recusa', 'remocao']), motivo: z.string().max(500), em: Instante }).nullable(),
  versao: z.number().int().min(1),
  criado_em: Instante,
  atualizado_em: Instante
});
export const ListaAnunciosDono = pagina(
  AnuncioDono.pick({ id: true, codigo: true, estado: true, titulo: true, preco_formatado: true, versao: true, atualizado_em: true, pausas_abertas: true, decisao_recente: true })
);
export const ResultadoAcao = z.strictObject({ id: Id, estado: Estado, versao: z.number().int().min(1) });
export const Interessados = z.strictObject({
  itens: z.array(z.strictObject({ conta_id: Id, nome: z.string().min(2).max(60), desde: Instante })).max(50)
});
export const ListaContasBloqueadas = Interessados;

/* ---------- Negociações, denúncias, decisões ---------- */
export const Negociacao = z.strictObject({
  id: Id,
  anuncio: z.strictObject({ codigo: CodigoAnuncio, titulo: z.string().max(120) }),
  papel: z.enum(['vendedor', 'comprador']),
  outra_parte: z.strictObject({ id: Id, nome: z.string().min(2).max(60) }),
  estado: z.enum(['aguardando_confirmacao', 'confirmada', 'desfeita']),
  valor_centavos: Centavos.nullable(),
  criada_em: Instante,
  confirmada_em: Instante.nullable(),
  avaliada: z.boolean()
});
export const ListaNegociacoes = pagina(Negociacao);
export const Avaliacao = z.strictObject({ id: Id, nota: z.number().int().min(1).max(5), comentario: z.string().max(300).nullable(), em: Instante });
export const Decisao = z.strictObject({
  id: Id, alvo_tipo: z.enum(['anuncio', 'conta']), alvo_resumo: z.string().max(200),
  tipo: z.enum(['recusa', 'remocao', 'suspensao']), motivo: z.string().max(500), em: Instante,
  contestavel_ate: Instante, contestada: z.boolean()
});
export const ListaDecisoes = pagina(Decisao);
export const Contestacao = z.strictObject({
  id: Id, decisao_id: Id, texto: z.string().max(1000), estado: z.enum(['aberta', 'procedente', 'improcedente']),
  criada_em: Instante, resultado_em: Instante.nullable()
});
export const ListaContestacoes = pagina(Contestacao);
export const Notificacao = z.strictObject({
  id: Id, tipo: z.string().regex(/^[a-z_]{3,40}$/), titulo: z.string().max(120), texto: z.string().max(300), lida: z.boolean(), em: Instante
});
export const ListaNotificacoes = pagina(Notificacao);
export const Exclusao = z.strictObject({ executar_em: Instante });
/** Sugestão já filtrada (A56: lista branca de `@balcao/shared/dominio` filtrarSugestaoIa). Caixa [ymin,xmin,ymax,xmax] de 0 a 1000 (A61). */
export const SugestaoIaS = z.strictObject({
  tipo: TipoPeca.optional(),
  titulo: z.string().min(1).max(120).optional(),
  campos: z.strictObject({
    pais: z.string().min(1).max(60).optional(), periodo: z.string().min(1).max(60).optional(), denominacao: z.string().min(1).max(80).optional(),
    ano: z.number().int().min(1).max(2100).optional(), material: z.string().min(1).max(60).optional()
  }),
  conservacao: Conservacao.optional(),
  pecas: z.array(z.strictObject({
    n: z.number().int().min(1).max(20), descricao: z.string().min(1).max(120),
    caixa: z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000)]).nullable()
  })).max(20),
  /** Radar de Garimpo (0460): indício de variante apontado pela IA. Sempre "indício, confira". */
  variante: z.strictObject({
    texto: z.string().min(3).max(160),
    caixa: z.tuple([z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000), z.number().int().min(0).max(1000)]).nullable()
  }).optional()
});
/** Filtros de um alerta (M3), sem a regra de "ao menos um" (que vale só ao criar). */
export const FiltrosAlertaBase = z.strictObject({
  q: z.string().trim().min(2).max(100).optional(), tipo: TipoPeca.optional(), pais: z.string().trim().min(2).max(60).optional(),
  material: z.string().trim().min(2).max(60).optional(), conservacao: z.string().max(10).optional(), uf: z.string().regex(/^[A-Z]{2}$/).optional(),
  categoria: z.enum(['peca_avulsa', 'lote_colecao', 'lote']).optional(), preco_min: z.number().int().min(0).optional(), preco_max: z.number().int().min(0).optional(),
  ano_min: z.number().int().min(1).max(2100).optional(), ano_max: z.number().int().min(1).max(2100).optional()
});

export const LinkExportacao = z.strictObject({ link: z.string().regex(/^\/api\/conta\/exportacoes\//).max(300), expira_em: Instante });
export const Exportacao = z.strictObject({
  gerada_em: Instante,
  perfil: ContaPropria,
  anuncios: z.array(AnuncioDono),
  interesses: z.array(z.strictObject({ anuncio_codigo: CodigoAnuncio, desde: Instante })),
  avaliacoes: z.array(Avaliacao),
  consentimentos: z.array(Consentimento),
  /** v10 (M2): o que a IA guardou da pessoa (30 dias). A foto enviada nunca é guardada. Sugestão = a já filtrada pela lista branca. */
  ia: z.strictObject({
    usos: z.array(z.strictObject({
      dia: Dia, tipo: z.enum(['anuncio', 'busca']), resultado: z.enum(['reservado', 'ok', 'falhou', 'nao_enviado']), em: Instante
    })),
    sugestoes: z.array(z.strictObject({ foto_id: Id, sugestao: SugestaoIaS, em: Instante }))
  }),
  /** v12 (M3): alertas da conta e do número vinculado, com os filtros salvos. */
  alertas: z.array(z.strictObject({ id: Id, filtros: FiltrosAlertaBase, site: z.boolean(), whatsapp: z.boolean(), ativo: z.boolean(), criado_em: Instante })),
  /** v12 (M3): vínculo com o robô do WhatsApp (o número fica cifrado e não sai) e os pedidos de receber mensagens. */
  whatsapp: z.strictObject({
    vinculado_em: Instante,
    optins: z.array(z.strictObject({ tipo: z.enum(['alertas', 'catalogo']), versao: z.string().max(20), aceito_em: Instante, saida_em: Instante.nullable() }))
  }).nullable(),
  /** 0460: Meu Álbum (peças que faltam na coleção). */
  album: z.array(z.strictObject({ id: Id, texto: z.string().min(2).max(80), criado_em: Instante })).optional(),
  /** 0490: lista de espera dos planos (nula se a pessoa não entrou). */
  lista_espera: z.strictObject({ vendedor: z.boolean(), radar: z.boolean(), desde: Instante }).nullable().optional(),
  /** v12 (M4): anúncios da pessoa que foram para a página do Facebook. */
  facebook: z.strictObject({
    posts: z.array(z.strictObject({
      anuncio_codigo: CodigoAnuncio, estado: z.enum(['publicado', 'retirar', 'retirado', 'incerto']), publicado_em: Instante.nullable(), retirado_em: Instante.nullable()
    }))
  })
});

/* ---------- Moderação ---------- */
export const ItemFilaAnuncio = z.strictObject({
  id: Id, codigo: CodigoAnuncio.nullable(), titulo: z.string().max(120), estado: Estado, enviado_em: Instante,
  pausas_abertas: z.array(OrigemPausaS).max(6)
});
/** Alvos da spec F6: anúncio, conta (perfil) e avaliação. No banco (0130) só `anuncio` existe; ver nota de POST /denuncias. */
export const ItemDenuncia = z.strictObject({
  id: Id, alvo_tipo: z.enum(['anuncio', 'conta', 'avaliacao']), alvo_id: Id, motivo: z.string().max(80), criada_em: Instante
});
/** v3: `denuncias_no_alvo` = denunciantes distintos do ciclo aberto do alvo (a tela prioriza 3 ou mais). */
export const ItemFilaDenuncia = ItemDenuncia.extend({ denuncias_no_alvo: z.number().int().min(1).max(10_000) });
/** Canal de origem do anúncio (coluna `anuncio.origem` da 0120). */
export const OrigemAnuncio = z.enum(['web', 'ia', 'robo']);
export const CampoIa = z.enum(['tipo', 'titulo', 'pais', 'periodo', 'denominacao', 'ano', 'material', 'conservacao']);
export const IaConferida = z.strictObject({
  campos: z.array(z.strictObject({ campo: CampoIa, sugerido: z.string().max(200), alterado: z.boolean() })).max(8),
  conferido_em: Instante
});
export const ItemFilaContestacao = z.strictObject({ id: Id, decisao_id: Id, criada_em: Instante });
export const FilaAnuncios = pagina(ItemFilaAnuncio);
export const FilaDenuncias = pagina(ItemFilaDenuncia);
export const FilaContestacoes = pagina(ItemFilaContestacao);
const EventoHistorico = z.strictObject({ em: Instante, tipo: z.string().max(60), resumo: z.string().max(300) });
export const DetalheModeracao = z.discriminatedUnion('tipo', [
  z.strictObject({
    tipo: z.literal('anuncios'),
    anuncio: AnuncioDono,
    origem: OrigemAnuncio,
    dono: z.strictObject({ id: Id, nome: z.string().max(60), uf: Uf, conta_nova: z.boolean() }),
    historico: z.array(EventoHistorico).max(100),
    historico_preco: z.array(z.strictObject({ em: Instante, preco_centavos: Centavos.nullable() })).max(100),
    /** v8 (A20): anúncios de OUTRAS contas com a mesma foto (até 5). Só avisa o moderador; não bloqueia. */
    fotos_em_outras_contas: z.array(CodigoAnuncio).max(5),
    /** v9 (M2, A62): campos que vieram de sugestão da IA e se o vendedor os alterou. null = anúncio sem IA. */
    ia: IaConferida.nullable()
  }),
  z.strictObject({
    tipo: z.literal('denuncias'), item: ItemDenuncia, texto: z.string().max(1000).nullable(), versao: z.number().int().min(1), historico: z.array(EventoHistorico).max(100)
  }),
  z.strictObject({
    tipo: z.literal('contestacoes'), item: Contestacao, decisao: Decisao, decisor_anterior_e_voce: z.boolean(), versao: z.number().int().min(1), historico: z.array(EventoHistorico).max(100)
  })
]);
export const DecisaoRegistrada = z.strictObject({
  decisao_id: Id, estado: z.string().min(1).max(40), versao: z.number().int().min(1), revisao_sem_segundo_moderador: z.boolean()
});
export const SancaoRegistrada = z.strictObject({
  sancao_id: Id, tipo: z.enum(['suspensao', 'banimento']), fim: Instante.nullable(), encerrada: z.boolean(), versao: z.number().int().min(1)
});
/** v3: item da lista de sanções. Nunca revela quem decidiu. `versao` é a que POST /moderacao/sancoes/:id/encerrar exige (a da conta, como em conta_moderacao). */
export const ItemSancao = z.strictObject({
  id: Id, conta_id: Id, conta_nome: z.string().max(60), tipo: z.enum(['suspensao', 'banimento']), motivo: z.string().min(1).max(200),
  inicio: Instante, fim: Instante.nullable(), encerrada_em: Instante.nullable(), encerrada_motivo: z.string().max(60).nullable(),
  versao: z.number().int().min(1)
});
export const ListaSancoes = pagina(ItemSancao);
export const DadoContatoPedido = z.strictObject({
  dado: z.enum(['email', 'telefone']), valor: z.string().min(3).max(254), restantes_hoje: z.number().int().min(0)
});

/* ---------- Admin e interno ---------- */
export const Canal = z.enum(['whatsapp', 'ia', 'facebook', 'email']);
export const EstadoCanal = z.enum(['ligado', 'desligado', 'aguardando_credencial', 'degradado', 'sem_dado']);
export const Auditoria = pagina(
  z.strictObject({
    id: Id, em: Instante, ator_id: Id, acao: z.string().max(80), alvo_tipo: z.string().max(40), alvo_id: z.string().max(80),
    antes: z.record(z.string(), z.json()).nullable(), depois: z.record(z.string(), z.json()).nullable()
  })
);
export const SaudeAdmin = z.strictObject({
  /** v6: `versao` para o PATCH (antes a tela mandava 1 e o 2º ajuste dava conflito para sempre); erro só como código da lista do banco, nunca texto livre. */
  canais: z.array(z.strictObject({
    nome: Canal, estado: EstadoCanal, versao: z.number().int().min(1),
    ultima_checagem: Instante.nullable(), erro_codigo: z.string().regex(/^[A-Z0-9_]{1,40}$/).nullable()
  })).max(10),
  uso: z.strictObject({ banco_percentual: z.number().min(0).max(100).nullable(), arquivos_percentual: z.number().min(0).max(100).nullable() }),
  ultimo_backup: z.strictObject({ estado: z.enum(['ok', 'falhou', 'sem_dado']), em: Instante.nullable() }),
  /** v4 (L7): prazos das credenciais do backup (aviso 30/14/7/1 dias; sem data = sem_dado) e estado da operação. */
  prazos: z.array(z.strictObject({
    nome: z.enum(['oauth_drive', 'disparo']),
    alerta: z.enum(['ok', '30', '14', '7', '1', 'vencido', 'sem_dado']),
    vence_em: Instante.nullable()
  })).max(5),
  operacao: z.strictObject({ restaurado: z.boolean(), cadastro_fechado: z.boolean() }),
  /** v10 (M2): chamadas à IA hoje (dia de Brasília; ok, falha e reserva aberta, como o teto global) contra o teto do dia. null = banco ainda sem a 0242 (sem dado). */
  ia: z.strictObject({ chamadas_hoje: z.number().int().min(0), teto_dia: z.number().int().min(0) }).nullable()
});
export const PapelAdmin = z.enum(['moderador', 'admin']);
export const PapelConcedido = z.strictObject({ conta_id: Id, papel: PapelAdmin, concedido: z.boolean(), concedido_em: Instante.nullable() });
export const CanalAtualizado = z.strictObject({ nome: Canal, estado: EstadoCanal, versao: z.number().int().min(1) });
export const ConfigAtualizada = z.strictObject({ nome: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/), valor: z.json(), versao: z.number().int().min(1) });
export const ContagensTick = z.strictObject({ contagens: z.record(z.string().regex(/^[a-z_]{2,40}$/), z.number().int().min(0)) });
export const PlanoBackup = z.strictObject({
  execucao_id: Id, modo: z.enum(['completo', 'diario', 'limpeza']),
  plano: z.array(z.strictObject({ etapa: z.string().max(40), total: z.number().int().min(0) })).max(20)
});
export const LinhasDiario = z.strictObject({
  linhas: z.array(z.strictObject({ tabela: z.string().regex(/^[a-z_]{2,60}$/), id: Id, hmac: z.string().regex(/^[0-9a-f]{64}$/).nullable(), metadados: z.record(z.string(), z.json()) })).max(500),
  proximo_cursor: Cursor.nullable()
});
export const ObjetosBackup = z.strictObject({
  /** v4 (L7): `nome` = HMAC(BACKUP_NOMES_HMAC, id + tamanho), calculado só no BFF; é o nome da cópia no destino. */
  objetos: z.array(z.strictObject({ id: Id, nome: z.string().regex(/^[0-9a-f]{64}$/), url: z.string().url().max(500), expira_em: Instante })).max(100)
});
export const BackupConcluido = z.strictObject({ confirmado: z.boolean() });
export { Cursor };
