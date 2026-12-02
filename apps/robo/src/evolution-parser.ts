import { EntradaWhatsApp } from './tipos';

const MAX_TEXTO = 4000;
const MAX_ID = 128;
const MAX_URL = 2048;
const JID_PRIVADO = /^(\d{8,15})@s\.whatsapp\.net$/;
const JID_GRUPO = /^[\d-]{5,40}@g\.us$/;

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined;
}

function txt(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length === 0) return undefined;
  return v.slice(0, MAX_TEXTO);
}

/**
 * Traduz o webhook messages.upsert da Evolution v2. Não confia no formato:
 * qualquer coisa fora do esperado, de status ou sem conteúdo útil devolve null.
 */
export function parseEvolutionWebhook(payload: unknown): EntradaWhatsApp | null {
  const raiz = obj(payload);
  if (!raiz) return null;

  if (raiz.event !== undefined) {
    if (typeof raiz.event !== 'string') return null;
    if (raiz.event.toLowerCase().replace('_', '.') !== 'messages.upsert') return null;
  }

  const data = obj(raiz.data);
  const key = obj(data?.key);
  const id = str(key?.id, MAX_ID);
  const remoteJid = str(key?.remoteJid, MAX_ID);
  if (!data || !key || !id || !remoteJid || remoteJid === 'status@broadcast') return null;

  const isGroup = JID_GRUPO.test(remoteJid);
  let senderPhone: string;
  if (isGroup) {
    const participante = str(key.participant, MAX_ID);
    const m = participante ? JID_PRIVADO.exec(participante) : null;
    if (!m) return null;
    senderPhone = `+${m[1]}`;
  } else {
    const m = JID_PRIVADO.exec(remoteJid);
    if (!m) return null;
    senderPhone = `+${m[1]}`;
  }

  const msg = obj(data.message);
  const botoes = obj(msg?.buttonsResponseMessage);
  const lista = obj(msg?.listResponseMessage);
  const imagem = obj(msg?.imageMessage);
  const audio = obj(msg?.audioMessage);

  const text =
    txt(msg?.conversation) ??
    txt(obj(msg?.extendedTextMessage)?.text) ??
    txt(imagem?.caption) ??
    txt(botoes?.selectedDisplayText) ??
    txt(lista?.title);

  const buttonReplyId =
    str(botoes?.selectedButtonId, MAX_ID) ?? str(obj(lista?.singleSelectReply)?.selectedRowId, MAX_ID);

  const imageUrl = str(imagem?.url, MAX_URL);
  const audioUrl = str(audio?.url, MAX_URL);

  if (!text && !buttonReplyId && !imageUrl && !audioUrl && !imagem && !audio) return null;

  const ts = data.messageTimestamp;

  return {
    messageId: id,
    chatId: remoteJid,
    senderPhone,
    senderName: str(data.pushName, 100),
    isGroup,
    fromMe: key.fromMe === true,
    text,
    buttonReplyId,
    imageUrl,
    audioUrl,
    timestamp: typeof ts === 'number' && Number.isFinite(ts) ? ts : undefined
  };
}

/** Para logs: nunca registrar o número completo. */
export function mascararNumero(numero: string): string {
  const d = numero.replace(/\D/g, '');
  if (d.length < 6) return '***';
  return `+${d.slice(0, 2)}*****${d.slice(-2)}`;
}
