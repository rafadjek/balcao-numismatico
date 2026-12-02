import { Acao, Botao, ContextoRobo, EntradaWhatsApp, Resposta, ResultadoFsm } from './tipos';

export const VERSAO_TEXTO_ALERTA = 'alerta-v1';
export const RODAPE_SAIR = 'Para parar, responda SAIR';
const MAX_TERMO = 80;
const CODIGO_NUM = /#NUM-\d+/i;

export const OPCOES_MENU: Botao[] = [
  { id: 'MENU_BUSCAR', title: 'Buscar peças' },
  { id: 'MENU_ANUNCIAR', title: 'Anunciar peças' },
  { id: 'MENU_MEUS', title: 'Meus anúncios' },
  { id: 'MENU_ALERTA', title: 'Criar alerta' },
  { id: 'MENU_SAIR', title: 'Sair dos alertas' }
];

/** Texto da mensagem com botões + lista numerada equivalente (A72). */
export function comListaNumerada(texto: string, botoes: Botao[]): Resposta['texto'] {
  const linhas = botoes.map((b, i) => `${i + 1}. ${b.title}`).join('\n');
  return `${texto}\n\n${linhas}\n\nResponda com o número da opção.`;
}

function normalizar(t: string): string {
  return t
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9#\- ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ehSair(texto: string, botaoId?: string): boolean {
  if (botaoId === 'MENU_SAIR') return true;
  const n = normalizar(texto);
  return n === 'SAIR' || n === 'PARAR';
}

export function contemCodigoNum(texto: string): boolean {
  return CODIGO_NUM.test(texto);
}

function limparTermo(t: string): string {
  // eslint-disable-next-line no-control-regex
  return t.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TERMO);
}

function menu(para: string): Resposta {
  return {
    para,
    texto: comListaNumerada('Balcão Numismático. Escolha uma opção ou envie fotos da peça:', OPCOES_MENU),
    botoes: OPCOES_MENU
  };
}

function resultado(
  ctx: ContextoRobo,
  parcial: Omit<Partial<ResultadoFsm>, 'contexto'> & { contexto?: Partial<ContextoRobo> }
): ResultadoFsm {
  return {
    ignorado: parcial.ignorado ?? false,
    motivo: parcial.motivo,
    respostas: parcial.respostas ?? [],
    acoes: parcial.acoes ?? [],
    contexto: { ...ctx, ...parcial.contexto }
  };
}

const ignorar = (ctx: ContextoRobo, motivo: string): ResultadoFsm => resultado(ctx, { ignorado: true, motivo });

function pedirVinculo(ctx: ContextoRobo, para: string): ResultadoFsm {
  return resultado(ctx, {
    respostas: [
      {
        para,
        texto: `Para usar esta função, vincule sua conta no site: ${ctx.linkSite}\nDepois envie: vincular CODIGO`
      }
    ],
    acoes: [{ tipo: 'pedir_vinculo' }]
  });
}

function processarSair(msg: EntradaWhatsApp, ctx: ContextoRobo): ResultadoFsm {
  return resultado(ctx, {
    respostas: [
      { para: msg.senderPhone, texto: 'Pronto. Os alertas foram desativados e nada mais será enviado até você ativar de novo.' }
    ],
    acoes: [{ tipo: 'desativar_alertas' }],
    contexto: { estado: 'MENU_INICIAL', termoPendente: undefined }
  });
}

function opcaoMenu(id: string, msg: EntradaWhatsApp, ctx: ContextoRobo): ResultadoFsm {
  const para = msg.senderPhone;
  switch (id) {
    case 'MENU_BUSCAR':
      return resultado(ctx, {
        respostas: [{ para, texto: 'Envie o nome, ano ou valor da peça que procura.' }],
        contexto: { estado: 'AGUARDANDO_BUSCA' }
      });
    case 'MENU_ANUNCIAR':
      if (!ctx.vinculado) return pedirVinculo(ctx, para);
      return resultado(ctx, {
        respostas: [
          {
            para,
            texto:
              'Envie as fotos e a descrição. O anúncio fica pendente e só vai ao ar depois da moderação.'
          }
        ],
        contexto: { estado: 'AGUARDANDO_FOTOS' }
      });
    case 'MENU_MEUS':
      if (!ctx.vinculado) return pedirVinculo(ctx, para);
      return resultado(ctx, { acoes: [{ tipo: 'listar_meus_anuncios' }], contexto: { estado: 'MENU_INICIAL' } });
    case 'MENU_ALERTA':
      if (!ctx.vinculado) return pedirVinculo(ctx, para);
      return resultado(ctx, {
        respostas: [{ para, texto: 'Envie o nome ou ano da peça que quer acompanhar.' }],
        contexto: { estado: 'AGUARDANDO_ALERTA_TERMO' }
      });
    case 'MENU_SAIR':
      return processarSair(msg, ctx);
    default:
      return resultado(ctx, { respostas: [menu(para)], contexto: { estado: 'MENU_INICIAL' } });
  }
}

/**
 * FSM pura: mesma entrada e mesmo contexto dão sempre o mesmo resultado.
 * Não grava, não envia, não consulta nada. Devolve respostas e ações pretendidas.
 */
export function processarMensagem(msg: EntradaWhatsApp, ctx: ContextoRobo): ResultadoFsm {
  // Anti-loop 1: mensagem do próprio robô.
  if (msg.fromMe) return ignorar(ctx, 'Mensagem própria (anti-loop)');

  const texto = (msg.text ?? '').trim().slice(0, 1000);
  const para = msg.senderPhone;

  // A70: SAIR/PARAR tem prioridade sobre qualquer estado (privado).
  if (!msg.isGroup && ehSair(texto, msg.buttonReplyId)) return processarSair(msg, ctx);

  // Anti-loop 2: código #NUM- na mensagem (exceto o comando "vendido #NUM-x" no privado).
  const ehVendido = !msg.isGroup && /^vendido\s+#NUM-\d+$/i.test(texto);
  if (contemCodigoNum(texto) && !ehVendido) {
    return ignorar(ctx, 'Mensagem já contém #NUM- (anti-loop)');
  }

  if (msg.isGroup) return processarGrupo(msg, texto, ctx);

  // Comandos imediatos
  if (/^(oi|ol[aá]|menu|ajuda)$/i.test(texto)) {
    return resultado(ctx, { respostas: [menu(para)], contexto: { estado: 'MENU_INICIAL' } });
  }

  const vincular = /^vincular\s+([A-Za-z0-9]{6,12})$/i.exec(texto);
  if (vincular) {
    return resultado(ctx, { acoes: [{ tipo: 'vincular_conta', codigo: vincular[1].toUpperCase() }] });
  }

  if (/^meus\s+an[uú]ncios$/i.test(texto)) return opcaoMenu('MENU_MEUS', msg, ctx);

  if (ehVendido) {
    if (!ctx.vinculado) return pedirVinculo(ctx, para);
    const codigo = /#NUM-\d+/i.exec(texto)![0].toUpperCase();
    return resultado(ctx, { acoes: [{ tipo: 'marcar_vendido', codigo }] });
  }

  // Botões do menu (A72: o número digitado equivale ao botão, só no estado de menu)
  if (msg.buttonReplyId && OPCOES_MENU.some((o) => o.id === msg.buttonReplyId)) {
    return opcaoMenu(msg.buttonReplyId, msg, ctx);
  }
  if (ctx.estado === 'MENU_INICIAL' && /^[1-5]$/.test(texto)) {
    return opcaoMenu(OPCOES_MENU[Number(texto) - 1].id, msg, ctx);
  }

  // Alerta: termo e depois SIM explícito (A69)
  if (ctx.estado === 'AGUARDANDO_ALERTA_TERMO' && texto) {
    const termo = limparTermo(texto);
    if (!termo) return resultado(ctx, { respostas: [menu(para)], contexto: { estado: 'MENU_INICIAL' } });
    return resultado(ctx, {
      respostas: [
        {
          para,
          texto: `Vou avisar quando surgir "${termo}". Você receberá no máximo 5 alertas por dia. ${RODAPE_SAIR}.\nResponda SIM para ativar.`
        }
      ],
      contexto: { estado: 'AGUARDANDO_SIM_ALERTA', termoPendente: termo }
    });
  }
  if (ctx.estado === 'AGUARDANDO_SIM_ALERTA') {
    if (normalizar(texto) === 'SIM' && ctx.termoPendente) {
      return resultado(ctx, {
        respostas: [{ para, texto: `Alerta ativado. ${RODAPE_SAIR}.` }],
        acoes: [{ tipo: 'criar_alerta', termo: ctx.termoPendente, versaoTexto: VERSAO_TEXTO_ALERTA }],
        contexto: { estado: 'MENU_INICIAL', termoPendente: undefined }
      });
    }
    return resultado(ctx, {
      respostas: [{ para, texto: 'Alerta não ativado. Envie "menu" para ver as opções.' }],
      contexto: { estado: 'MENU_INICIAL', termoPendente: undefined }
    });
  }

  // Fotos: rascunho só com conta vinculada; nunca vai direto ao ar (A73)
  if (msg.imageUrl) {
    if (!ctx.vinculado) return pedirVinculo(ctx, para);
    return resultado(ctx, {
      acoes: [{ tipo: 'agrupar_midia', chatId: msg.chatId }],
      contexto: { estado: 'AGUARDANDO_FOTOS' }
    });
  }

  if (msg.audioUrl && !texto) {
    return resultado(ctx, { respostas: [{ para, texto: 'Por enquanto só entendo texto e fotos. Envie "menu" para ver as opções.' }] });
  }

  // Texto livre: busca (a resposta traz link do anúncio no site, nunca telefone: A74)
  if (texto) {
    const termo = limparTermo(texto);
    const acoes: Acao[] = termo ? [{ tipo: 'buscar', termo }] : [];
    return resultado(ctx, { acoes, contexto: { estado: 'MENU_INICIAL' } });
  }

  return resultado(ctx, {});
}

const GATILHO_GRUPO = /(^|\s)[#@]balcao\b/i;

function processarGrupo(msg: EntradaWhatsApp, texto: string, ctx: ContextoRobo): ResultadoFsm {
  if (!ctx.grupoAutorizado) return ignorar(ctx, 'Grupo não autorizado');
  if (!GATILHO_GRUPO.test(texto)) return ignorar(ctx, 'Sem gatilho explícito (descartada)');

  // Única ação possível em grupo: captação pendente. Nada é publicado (A76 a A78).
  const respostas: Resposta[] = ctx.captacaoRespondida
    ? []
    : [
        {
          para: msg.chatId,
          texto:
            'Recebi o pedido. Para continuar, confirme no privado comigo (inicie a conversa por lá). Nada foi publicado.'
        }
      ];
  return resultado(ctx, {
    respostas,
    acoes: [{ tipo: 'captacao_pendente', chatId: msg.chatId, autor: msg.senderPhone, messageId: msg.messageId }],
    contexto: { captacaoRespondida: true }
  });
}
