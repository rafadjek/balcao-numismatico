import {
  AnuncioCompleto,
  WhatsAppInbound,
  contemCodigoNum,
  extrairCodigoNum,
  formatarBRL,
  gerarLinkWhatsApp,
  gerarPHashDeterministico
} from '@balcao/shared';
import { store } from '../store/memory-store';
import { DebounceBuffer, WhatsAppDebounceService } from './debounce';
import { analisarOfertaComVisaoIA } from './vision-ai';
import { gerarRecortesCarrossel } from './image-cropper';
import { EvolutionClient } from './evolution-client';

export interface OutboundWhatsAppMessage {
  to: string;
  text: string;
  buttons?: Array<{ id: string; title: string }>;
  silent?: boolean;
}

export interface BotProcessResult {
  ignored?: boolean;
  reason?: string;
  buffered?: boolean;
  outbound: OutboundWhatsAppMessage[];
  anuncioCriado?: AnuncioCompleto;
  radaresNotificados?: number;
}

export class WhatsAppBotFSM {
  constructor(
    private readonly debounce = new WhatsAppDebounceService(120_000),
    private readonly evolution = new EvolutionClient()
  ) {}

  async handleInbound(msg: WhatsAppInbound): Promise<BotProcessResult> {
    if (msg.fromMe) {
      return { ignored: true, reason: 'Mensagem própria (anti-loop)', outbound: [] };
    }

    const texto = (msg.text ?? '').trim();

    if (contemCodigoNum(texto) && !/^vendido\s+#NUM-\d+/i.test(texto)) {
      return { ignored: true, reason: 'Mensagem já contém código #NUM-XXXX (anti-loop)', outbound: [] };
    }

    if (msg.isGroup) {
      if (!store.isGrupoParceiro(msg.chatId)) {
        return { ignored: true, reason: 'Grupo não autorizado para captação', outbound: [] };
      }
      const { count } = this.debounce.enqueue(msg, async (buf) => {
        await this.processarBufferMidia(buf);
        await store.aguardarPersistencia();
      });
      return {
        buffered: true,
        reason: `Grupo silencioso: mensagem #${count} adicionada ao debounce de 120s`,
        outbound: []
      };
    }

    // Fluxo Privado: comandos imediatos sem debounce
    if (/^(oi|ol[áa]|menu|ajuda)$/i.test(texto)) {
      store.atualizarSessao(msg.senderPhone, { estado_atual: 'MENU_INICIAL' });
      return {
        outbound: [
          {
            to: msg.senderPhone,
            text: '🏛️ *Balcão Numismático Omnichannel*\nEscolha uma opção abaixo ou envie foto/áudio diretamente:',
            buttons: [
              { id: 'MENU_COMPRAR', title: '1. Comprar / Pesquisar' },
              { id: 'MENU_ANUNCIAR', title: '2. Anunciar Peças' },
              { id: 'MENU_REVENDA', title: '3. Lotes para Revenda' },
              { id: 'MENU_RADAR', title: '4. Meu Radar de Peças' },
              { id: 'MENU_PDF', title: '5. Catálogo PDF do Dia' }
            ]
          }
        ]
      };
    }

    if (/^meus\s+an[úu]ncios$/i.test(texto)) {
      const ativos = store.buscarPorVendedor(msg.senderPhone);
      if (ativos.length === 0) {
        return {
          outbound: [{ to: msg.senderPhone, text: 'Você não possui anúncios ativos no momento.' }]
        };
      }
      const lista = ativos
        .map((a) => `• *${a.codigo_num}* — ${a.titulo} (${formatarBRL(a.preco_total_centavos)})`)
        .join('\n');
      return {
        outbound: [
          {
            to: msg.senderPhone,
            text: `📋 *Seus Anúncios Ativos:*\n${lista}\n\nPara dar baixa imediata, envie: *Vendido #NUM-XXXX*`
          }
        ]
      };
    }

    if (/^vendido\s+#NUM-\d+/i.test(texto)) {
      const codigo = extrairCodigoNum(texto)!;
      const res = store.marcarVendido(codigo, msg.senderPhone);
      if (!res.ok) {
        return { outbound: [{ to: msg.senderPhone, text: `❌ ${res.erro}` }] };
      }
      return {
        outbound: [
          {
            to: msg.senderPhone,
            text: `✅ *${codigo}* marcado como *VENDIDO*! Baixa aplicada no WhatsApp, Web App e Facebook.`
          }
        ]
      };
    }

    // Respostas de botões de confirmação do vendedor
    if (msg.buttonReplyId && ['BTN_PUBLICAR', 'BTN_CORRIGIR', 'BTN_CANCELAR'].includes(msg.buttonReplyId)) {
      return this.tratarBotaoVendedor(msg);
    }

    // Menu interativo
    if (msg.buttonReplyId === 'MENU_REVENDA') {
      const lotes = store.listarAnuncios({ categoria: 'lote_revenda' }).slice(0, 5);
      return this.formatarResultadosBusca(msg.senderPhone, 'Lotes para Revenda', lotes);
    }

    if (msg.buttonReplyId === 'MENU_RADAR') {
      store.atualizarSessao(msg.senderPhone, { estado_atual: 'FLUXO_RADAR_CONFIG' });
      return {
        outbound: [
          {
            to: msg.senderPhone,
            text: '🎯 *Radar de Peças (Wantlist)*\nEnvie o nome/ano da peça desejada (ex: `960 Réis 1868`) ou digite *REVENDEDOR* para ativar alertas de todos os Lotes para Revenda.'
          }
        ]
      };
    }

    const sessao = store.obterSessao(msg.senderPhone);
    if (sessao.estado_atual === 'FLUXO_RADAR_CONFIG' && texto) {
      const ehRevenda = /revendedor|lote/i.test(texto);
      store.adicionarRadar({
        id: `radar-${Date.now()}`,
        usuario_telefone: msg.senderPhone,
        tipo_alerta: ehRevenda ? 'lote_revenda' : 'peca_especifica',
        palavra_chave: ehRevenda ? null : texto,
        apenas_oportunidades: false,
        ativo: true,
        criado_em: new Date().toISOString()
      });
      store.atualizarSessao(msg.senderPhone, { estado_atual: 'MENU_INICIAL' });
      return {
        outbound: [
          {
            to: msg.senderPhone,
            text: `🔔 Alerta ativado! Você receberá notificação instantânea no privado para: *${
              ehRevenda ? 'Novos Lotes para Revenda' : texto
            }*.`
          }
        ]
      };
    }

    // Se tem imagem -> fluxo vendedor (com debounce 120s)
    if (msg.imageUrl || msg.imageBase64) {
      const { count } = this.debounce.enqueue(msg, async (buf) => {
        const res = await this.processarBufferMidia(buf);
        await store.aguardarPersistencia();
        await this.evolution.sendOutbound(res.outbound);
      });
      return {
        buffered: true,
        reason: `Aguardando complemento por 120s (${count} item(ns) no buffer)`,
        outbound: []
      };
    }

    // Texto/áudio livre -> busca de comprador/revendedor
    if (texto) {
      const resultados = store.listarAnuncios({ q: texto }).slice(0, 5);
      return this.formatarResultadosBusca(msg.senderPhone, texto, resultados);
    }

    return { outbound: [] };
  }

  private async tratarBotaoVendedor(msg: WhatsAppInbound): Promise<BotProcessResult> {
    const sessao = store.obterSessao(msg.senderPhone);
    const rascunho = sessao.anuncio_rascunho_id ? store.buscarPorId(sessao.anuncio_rascunho_id) : undefined;
    if (!rascunho) {
      return { outbound: [{ to: msg.senderPhone, text: 'Nenhum rascunho pendente encontrado.' }] };
    }

    if (msg.buttonReplyId === 'BTN_CANCELAR') {
      rascunho.status = 'cancelado';
      store.salvarAnuncio(rascunho);
      store.atualizarSessao(msg.senderPhone, { estado_atual: 'MENU_INICIAL', anuncio_rascunho_id: null });
      return { outbound: [{ to: msg.senderPhone, text: `❌ Rascunho ${rascunho.codigo_num} cancelado.` }] };
    }

    if (msg.buttonReplyId === 'BTN_CORRIGIR') {
      store.atualizarSessao(msg.senderPhone, { estado_atual: 'FLUXO_VENDEDOR_CORRECAO' });
      return {
        outbound: [{ to: msg.senderPhone, text: '✏️ Envie o novo título ou preço corrigido para atualizar o anúncio.' }]
      };
    }

    rascunho.status = 'ativo';
    rascunho.publicado_em = new Date().toISOString();
    store.salvarAnuncio(rascunho);
    store.atualizarSessao(msg.senderPhone, { estado_atual: 'MENU_INICIAL', anuncio_rascunho_id: null });

    const radares = store.casarRadaresParaAnuncio(rascunho);
    const notificacoesRadar: OutboundWhatsAppMessage[] = radares.map((r) => ({
      to: r.usuario_telefone,
      text: `🔔 *Alerta do Radar (${rascunho.codigo_num})!*\n${rascunho.titulo}\nValor: ${formatarBRL(
        rascunho.preco_total_centavos
      )}\n👉 ${gerarLinkWhatsApp(rascunho.vendedor.telefone_e164, rascunho.codigo_num, rascunho.titulo)}`
    }));

    return {
      anuncioCriado: rascunho,
      radaresNotificados: radares.length,
      outbound: [
        {
          to: msg.senderPhone,
          text: `✅ *${rascunho.codigo_num} publicado nos 3 canais!*\n• Web App (Mesa de Exposição)\n• Catálogo PDF do Dia\n• Carrossel Facebook\n\n🔔 ${radares.length} alerta(s) de Radar disparados.`
        },
        ...notificacoesRadar
      ]
    };
  }

  async processarBufferMidia(buffer: DebounceBuffer): Promise<BotProcessResult> {
    const textos = buffer.messages.map((m) => m.text).filter(Boolean).join(' ');
    const imagens = buffer.messages.map((m) => m.imageUrl).filter((u): u is string => Boolean(u));
    const imagemPrincipal = imagens[0] ?? '/coins/960-reis-1868.svg';
    const phash = gerarPHashDeterministico(`${imagemPrincipal}:${buffer.senderPhone}:${textos.slice(0, 20)}`);

    const duplicado = store.verificarDuplicidadePHash(buffer.senderPhone, phash);
    if (duplicado) {
      return {
        ignored: true,
        reason: `Duplicidade detectada por pHash (${duplicado.codigo_num})`,
        outbound: []
      };
    }

    const ia = await analisarOfertaComVisaoIA({
      textoConsolidado: textos || 'Moeda brasileira para venda',
      imagensUrls: imagens
    });

    const codigoNum = store.proximoCodigoNum();
    const { overviewUrl, crops } = await gerarRecortesCarrossel(codigoNum, imagemPrincipal, ia.itens);

    const anuncioId = `anuncio-${Date.now()}`;
    const novoAnuncio: AnuncioCompleto = {
      id: anuncioId,
      codigo_num: codigoNum,
      vendedor: {
        id: `vend-${buffer.senderPhone}`,
        telefone_e164: buffer.senderPhone,
        nome_exibicao: buffer.messages[0]?.senderName ?? 'Colecionador Parceiro',
        vendas_concluidas: 1,
        avaliacao_media: 5.0,
        grupos_em_comum_count: 2,
        selo_reputacao: 'BRONZE_ATIVO'
      },
      canal_origem: buffer.isGroup ? 'whatsapp_grupo' : 'whatsapp_privado',
      categoria_oferta: ia.categoria_oferta,
      status: buffer.isGroup ? 'ativo' : 'aguardando_confirmacao',
      titulo: ia.titulo_sugerido,
      descricao_original: textos,
      preco_total_centavos: ia.preco_total_centavos,
      qtd_itens_detectados: ia.itens.length,
      custo_medio_unitario_centavos: null,
      oportunidade_ia: ia.oportunidade_ia,
      tipo_oportunidade: ia.tipo_oportunidade ?? null,
      motivo_oportunidade: ia.motivo_oportunidade ?? null,
      phash_imagem_principal: phash,
      imagem_principal_url: imagemPrincipal,
      imagem_overview_numerada_url: overviewUrl,
      visualizacoes: 1,
      curtidas: 0,
      hashtags: ia.hashtags_sugeridas,
      publicado_em: new Date().toISOString(),
      itens: ia.itens.map((it, idx) => ({
        ...it,
        id: `${anuncioId}-item-${idx + 1}`,
        anuncio_id: anuncioId,
        imagem_recortada_url: crops[idx]?.cropUrl ?? imagemPrincipal
      }))
    };

    store.salvarAnuncio(novoAnuncio);

    if (buffer.isGroup) {
      const radares = store.casarRadaresParaAnuncio(novoAnuncio);
      return {
        anuncioCriado: novoAnuncio,
        radaresNotificados: radares.length,
        outbound: [] // Grupo é sempre silencioso
      };
    }

    store.atualizarSessao(buffer.senderPhone, {
      estado_atual: 'FLUXO_VENDEDOR_CONFIRMACAO',
      anuncio_rascunho_id: novoAnuncio.id
    });

    return {
      anuncioCriado: novoAnuncio,
      outbound: [
        {
          to: buffer.senderPhone,
          text: `🪙 *Ficha Identificada (${codigoNum})*\n*Título:* ${novoAnuncio.titulo}\n*Categoria:* ${
            novoAnuncio.categoria_oferta
          }\n*Peças:* ${novoAnuncio.qtd_itens_detectados}\n*Valor:* ${formatarBRL(
            novoAnuncio.preco_total_centavos
          )}\n\nDeseja publicar agora?`,
          buttons: [
            { id: 'BTN_PUBLICAR', title: '✅ Publicar' },
            { id: 'BTN_CORRIGIR', title: '✏️ Corrigir' },
            { id: 'BTN_CANCELAR', title: '❌ Cancelar' }
          ]
        }
      ]
    };
  }

  private formatarResultadosBusca(to: string, termo: string, resultados: AnuncioCompleto[]): BotProcessResult {
    if (resultados.length === 0) {
      return {
        outbound: [
          {
            to,
            text: `🔍 Nenhum anúncio ativo encontrado para *"${termo}"*.\nDeseja ativar um alerta no Radar de Peças? Envie *Menu* e escolha opção 4.`
          }
        ]
      };
    }

    const linhas = resultados.map((a) => {
      const unitario =
        a.categoria_oferta === 'lote_revenda' && a.custo_medio_unitario_centavos
          ? ` | Unit: ${formatarBRL(a.custo_medio_unitario_centavos)}`
          : '';
      return `• *${a.codigo_num}* — ${a.titulo}\n  💰 ${formatarBRL(a.preco_total_centavos)}${unitario} | ⭐ ${
        a.vendedor.selo_reputacao
      }\n  👉 ${gerarLinkWhatsApp(a.vendedor.telefone_e164, a.codigo_num, a.titulo)}`;
    });

    return {
      outbound: [{ to, text: `🔎 *Resultados para "${termo}":*\n\n${linhas.join('\n\n')}` }]
    };
  }
}
