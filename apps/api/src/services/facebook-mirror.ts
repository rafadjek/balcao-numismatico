import { AnuncioCompleto, formatarBRL, gerarLinkWhatsApp } from '@balcao/shared';

export interface FacebookCarouselPayload {
  pageId: string;
  caption: string;
  slides: Array<{ order: number; imageUrl: string; label: string }>;
}

export function montarCarrosselFacebook(anuncio: AnuncioCompleto): FacebookCarouselPayload {
  const pageId = process.env.META_PAGE_ID || 'PAGE_DEMO_BALCAO';
  const linkWa = gerarLinkWhatsApp(anuncio.vendedor.telefone_e164, anuncio.codigo_num, anuncio.titulo);
  const slides = [
    {
      order: 1,
      imageUrl: anuncio.imagem_overview_numerada_url ?? anuncio.imagem_principal_url,
      label: `Visão Geral Numerada (${anuncio.codigo_num})`
    },
    ...anuncio.itens.map((item, idx) => ({
      order: idx + 2,
      imageUrl: item.imagem_recortada_url ?? anuncio.imagem_principal_url,
      label: `Peça #${item.ordem_pino}: ${item.valor_facial ?? ''} ${item.ano ?? ''} (${item.conservacao_estimada})`
    }))
  ];

  const caption = [
    `🪙 ${anuncio.titulo} [${anuncio.codigo_num}]`,
    `💰 Valor: ${formatarBRL(anuncio.preco_total_centavos)}`,
    anuncio.categoria_oferta === 'lote_revenda' && anuncio.custo_medio_unitario_centavos
      ? `🤝 Lote para Revenda — Custo médio: ${formatarBRL(anuncio.custo_medio_unitario_centavos)}/un`
      : null,
    `📲 Falar direto com o vendedor: ${linkWa}`,
    anuncio.hashtags.join(' ')
  ]
    .filter(Boolean)
    .join('\n');

  return { pageId, caption, slides };
}

export function processarComentarioGatilhoFacebook(
  comentarioTexto: string,
  anuncio: AnuncioCompleto
): { dispararMessenger: boolean; mensagemMessenger?: string } {
  const gatilho = /\b(tenho interesse|valor\??|quero|pre[çc]o|dispon[íi]vel)\b/i.test(comentarioTexto);
  if (!gatilho || anuncio.status !== 'ativo') {
    return { dispararMessenger: false };
  }

  const linkWa = gerarLinkWhatsApp(anuncio.vendedor.telefone_e164, anuncio.codigo_num, anuncio.titulo);
  return {
    dispararMessenger: true,
    mensagemMessenger: `Olá! O anúncio ${anuncio.codigo_num} (${anuncio.titulo}) está disponível por ${formatarBRL(
      anuncio.preco_total_centavos
    )}. Fale direto com o vendedor no WhatsApp: ${linkWa}`
  };
}
