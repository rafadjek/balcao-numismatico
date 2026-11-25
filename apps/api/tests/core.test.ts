import { describe, it, expect, beforeEach } from 'vitest';
import {
  calcularCustoMedioUnitario,
  contemCodigoNum,
  extrairCodigoNum,
  gerarLinkWhatsApp
} from '@balcao/shared';
import { WhatsAppDebounceService } from '../src/services/debounce';
import { WhatsAppBotFSM } from '../src/services/whatsapp-fsm';
import { parseEvolutionWebhook } from '../src/services/evolution-client';
import { processarComentarioGatilhoFacebook } from '../src/services/facebook-mirror';
import { store } from '../src/store/memory-store';

describe('Balcão Numismático — Regras Críticas', () => {
  it('detecta e extrai código #NUM-XXXX corretamente para anti-loop', () => {
    expect(contemCodigoNum('Confira #NUM-1001 disponível!')).toBe(true);
    expect(contemCodigoNum('Moeda 960 Réis 1868')).toBe(false);
    expect(extrairCodigoNum('Vendido #num-1042 hoje')).toBe('#NUM-1042');
  });

  it('calcula custo médio unitário de lotes para revenda', () => {
    expect(calcularCustoMedioUnitario(125000, 4)).toBe(31250);
    expect(calcularCustoMedioUnitario(null, 4)).toBeNull();
  });

  it('gera link wa.me codificado com código do anúncio', () => {
    const url = gerarLinkWhatsApp('+55 (11) 99999-1001', '#NUM-1001', '960 Réis');
    expect(url).toContain('https://wa.me/5511999991001?text=');
    expect(url).toContain('%23NUM-1001');
  });

  it('agrupa múltiplas mensagens no debounce e dispara uma única vez no flush', async () => {
    const debounce = new WhatsAppDebounceService(5000);
    let flushedCount = 0;

    debounce.enqueue(
      { messageId: '1', chatId: 'chat1', senderPhone: '+5511911111111', isGroup: false, fromMe: false, imageUrl: 'img1.jpg' },
      () => {}
    );
    debounce.enqueue(
      { messageId: '2', chatId: 'chat1', senderPhone: '+5511911111111', isGroup: false, fromMe: false, text: 'R$ 500' },
      () => {}
    );

    expect(debounce.getPendingCount('chat1', '+5511911111111')).toBe(2);

    await debounce.flush('chat1:+5511911111111', (buf) => {
      flushedCount = buf.messages.length;
    });

    expect(flushedCount).toBe(2);
    expect(debounce.getPendingCount('chat1', '+5511911111111')).toBe(0);
    debounce.clearAll();
  });

  describe('Máquina de Estados WhatsApp', () => {
    let bot: WhatsAppBotFSM;

    beforeEach(() => {
      bot = new WhatsAppBotFSM(new WhatsAppDebounceService(10_000));
    });

    it('ignora mensagens próprias e mensagens com #NUM- para evitar loop', async () => {
      const r1 = await bot.handleInbound({
        messageId: 'm1',
        chatId: 'c1',
        senderPhone: '+5511999990000',
        isGroup: false,
        fromMe: true,
        text: 'Oi'
      });
      expect(r1.ignored).toBe(true);

      const r2 = await bot.handleInbound({
        messageId: 'm2',
        chatId: '120363000000001@g.us',
        senderPhone: '+5511999990000',
        isGroup: true,
        fromMe: false,
        text: 'Oferta #NUM-1001'
      });
      expect(r2.ignored).toBe(true);
    });

    it('responde menu interativo no privado com as 5 opções', async () => {
      const res = await bot.handleInbound({
        messageId: 'm3',
        chatId: 'priv1',
        senderPhone: '+5511999990001',
        isGroup: false,
        fromMe: false,
        text: 'Oi'
      });
      expect(res.outbound).toHaveLength(1);
      expect(res.outbound[0].buttons).toHaveLength(5);
    });

    it('dispara Messenger automático ao detectar comentário-gatilho no Facebook', () => {
      const anuncio = store.buscarPorCodigo('#NUM-1001')!;
      const res = processarComentarioGatilhoFacebook('Tenho interesse, qual o valor?', anuncio);
      expect(res.dispararMessenger).toBe(true);
      expect(res.mensagemMessenger).toContain('#NUM-1001');
    });

    it('traduz webhook messages.upsert da Evolution API v2 (privado e grupo)', () => {
      const privado = parseEvolutionWebhook({
        event: 'messages.upsert',
        data: {
          key: { id: 'ev-1', remoteJid: '5511999991001@s.whatsapp.net', fromMe: false },
          pushName: 'Rafael',
          message: { conversation: 'Oi' }
        }
      });
      expect(privado?.isGroup).toBe(false);
      expect(privado?.senderPhone).toBe('+5511999991001');
      expect(privado?.text).toBe('Oi');

      const grupo = parseEvolutionWebhook({
        event: 'messages.upsert',
        data: {
          key: {
            id: 'ev-2',
            remoteJid: '120363000000001@g.us',
            participant: '5521988882002@s.whatsapp.net',
            fromMe: false
          },
          message: { imageMessage: { caption: '960 Réis 1868 R$ 1200', url: 'https://cdn/img.jpg' } }
        }
      });
      expect(grupo?.isGroup).toBe(true);
      expect(grupo?.chatId).toBe('120363000000001@g.us');
      expect(grupo?.senderPhone).toBe('+5521988882002');
      expect(grupo?.imageUrl).toBe('https://cdn/img.jpg');
    });
  });
});
