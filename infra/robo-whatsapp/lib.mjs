// Partes puras do robô (testáveis sem WhatsApp): assinatura das chamadas, número e texto da mensagem.
import { createHash, createHmac, randomBytes } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Cabeçalhos da chamada interna assinada, no mesmo formato de apps/agendador/src/assinatura.ts (versão 1). */
export function assinar({ chave, metodo = 'POST', caminho, corpo, agora = Date.now(), nonce = b64url(randomBytes(16)) }) {
  const horario = new Date(agora).toISOString();
  const sha = createHash('sha256').update(corpo, 'utf8').digest('hex');
  const msg = ['1', metodo.toUpperCase(), caminho, horario, nonce, sha].join('\n');
  const assinatura = b64url(createHmac('sha256', Buffer.from(chave, 'utf8')).update(msg, 'utf8').digest());
  return { 'x-balcao-versao': '1', 'x-balcao-horario': horario, 'x-balcao-nonce': nonce, 'x-balcao-assinatura': assinatura };
}

/** Só dígitos de um JID de telefone ("5561999990000@s.whatsapp.net" ou "5561999990000:12@s.whatsapp.net"). */
export function digitosDoJid(jid) {
  if (typeof jid !== 'string' || !jid.endsWith('@s.whatsapp.net')) return null;
  const d = jid.split('@')[0].split(':')[0];
  return /^\d{10,15}$/.test(d) ? d : null;
}

/**
 * Número de quem escreveu. Desde 2025 o WhatsApp pode mandar o remetente como LID ("…@lid"): aí vale o JID alternativo
 * (remoteJidAlt) ou o mapa LID→telefone do próprio Baileys. Grupo, status, transmissão e canal: null (o robô só fala no privado).
 */
export async function numeroDe(key, lidParaPn) {
  const jid = key?.remoteJid;
  if (typeof jid !== 'string') return null;
  if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return null;
  if (jid.endsWith('@s.whatsapp.net')) return digitosDoJid(jid);
  if (jid.endsWith('@lid')) {
    const alt = digitosDoJid(key.remoteJidAlt);
    if (alt) return alt;
    try {
      return digitosDoJid(lidParaPn ? await lidParaPn(jid) : null);
    } catch {
      return null;
    }
  }
  return null;
}

/** Texto da mensagem (conversa, texto com link, legenda de foto ou vídeo, resposta de lista). Outros tipos: ''. */
export function textoDe(m) {
  const x = m?.message ?? {};
  const msg = x.ephemeralMessage?.message ?? x.viewOnceMessage?.message ?? x;
  const t =
    msg.conversation ??
    msg.extendedTextMessage?.text ??
    msg.imageMessage?.caption ??
    msg.videoMessage?.caption ??
    msg.buttonsResponseMessage?.selectedDisplayText ??
    msg.listResponseMessage?.title ??
    '';
  return String(t).slice(0, 2000);
}

/** Espera com teto: nunca menos de 1 s nem mais de 5 min. */
export const esperaS = (s, padrao = 30) => Math.min(300, Math.max(1, Number.isFinite(s) ? s : padrao));
