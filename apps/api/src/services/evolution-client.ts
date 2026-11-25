import { WhatsAppInbound } from '@balcao/shared';
import { OutboundWhatsAppMessage } from './whatsapp-fsm';

export interface EvolutionConfig {
  apiUrl: string;
  apiKey: string;
  instance: string;
}

export function getEvolutionConfig(): EvolutionConfig | null {
  const apiUrl = process.env.WHATSAPP_API_URL?.replace(/\/$/, '');
  const apiKey = process.env.WHATSAPP_API_KEY;
  const instance = process.env.WHATSAPP_INSTANCE || 'balcao-numismatico';
  if (!apiUrl || !apiKey) return null;
  return { apiUrl, apiKey, instance };
}

export interface EvolutionWebhookPayload {
  event?: string;
  instance?: string;
  data?: {
    key?: {
      id?: string;
      remoteJid?: string;
      fromMe?: boolean;
      participant?: string;
    };
    pushName?: string;
    messageType?: string;
    messageTimestamp?: number;
    message?: {
      conversation?: string;
      extendedTextMessage?: { text?: string };
      imageMessage?: { caption?: string; url?: string; mimetype?: string };
      audioMessage?: { url?: string; mimetype?: string };
      buttonsResponseMessage?: { selectedButtonId?: string; selectedDisplayText?: string };
      listResponseMessage?: { singleSelectReply?: { selectedRowId?: string }; title?: string };
    };
  };
}

export function parseEvolutionWebhook(payload: EvolutionWebhookPayload): WhatsAppInbound | null {
  if (payload.event && payload.event !== 'messages.upsert') {
    return null;
  }

  const data = payload.data;
  const remoteJid = data?.key?.remoteJid;
  if (!data?.key?.id || !remoteJid || remoteJid === 'status@broadcast') {
    return null;
  }

  const isGroup = remoteJid.endsWith('@g.us');
  const rawSender = isGroup ? data.key.participant || remoteJid : remoteJid;
  const digits = rawSender.split('@')[0].replace(/\D/g, '');
  const senderPhone = digits ? `+${digits}` : rawSender;

  const msg = data.message;
  const text =
    msg?.conversation ??
    msg?.extendedTextMessage?.text ??
    msg?.imageMessage?.caption ??
    msg?.buttonsResponseMessage?.selectedDisplayText ??
    msg?.listResponseMessage?.title ??
    undefined;

  const buttonReplyId =
    msg?.buttonsResponseMessage?.selectedButtonId ??
    msg?.listResponseMessage?.singleSelectReply?.selectedRowId ??
    undefined;

  return {
    messageId: data.key.id,
    chatId: remoteJid,
    senderPhone,
    senderName: data.pushName,
    isGroup,
    fromMe: Boolean(data.key.fromMe),
    text,
    buttonReplyId,
    imageUrl: msg?.imageMessage?.url,
    audioUrl: msg?.audioMessage?.url,
    timestamp: data.messageTimestamp
  };
}

export class EvolutionClient {
  async sendOutbound(messages: OutboundWhatsAppMessage[]): Promise<void> {
    const cfg = getEvolutionConfig();
    if (!cfg || messages.length === 0) return;

    for (const msg of messages) {
      if (msg.silent) continue;
      const number = msg.to.replace(/\D/g, '');

      if (msg.buttons && msg.buttons.length > 0) {
        const res = await fetch(`${cfg.apiUrl}/message/sendButtons/${cfg.instance}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.apiKey
          },
          body: JSON.stringify({
            number,
            title: 'Balcão Numismático',
            description: msg.text,
            buttons: msg.buttons.map((b) => ({
              type: 'reply',
              displayText: b.title,
              id: b.id
            }))
          })
        });

        if (res.ok) continue;
        // Fallback para texto numerado se a instância não suportar botões interativos
      }

      const textoFallback =
        msg.buttons && msg.buttons.length > 0
          ? `${msg.text}\n\n${msg.buttons.map((b) => `• ${b.title}`).join('\n')}`
          : msg.text;

      await fetch(`${cfg.apiUrl}/message/sendText/${cfg.instance}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.apiKey
        },
        body: JSON.stringify({
          number,
          text: textoFallback
        })
      });
    }
  }

  async getConnectionState(): Promise<{ configured: boolean; state?: string; instance?: string }> {
    const cfg = getEvolutionConfig();
    if (!cfg) return { configured: false };
    try {
      const res = await fetch(`${cfg.apiUrl}/instance/connectionState/${cfg.instance}`, {
        headers: { apikey: cfg.apiKey }
      });
      if (!res.ok) return { configured: true, instance: cfg.instance, state: `http_${res.status}` };
      const json = (await res.json()) as { instance?: { state?: string } };
      return { configured: true, instance: cfg.instance, state: json.instance?.state ?? 'unknown' };
    } catch {
      return { configured: true, instance: cfg.instance, state: 'unreachable' };
    }
  }
}
