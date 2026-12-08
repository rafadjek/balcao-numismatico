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

/** Teto da foto do anúncio (o mesmo do site: 8 MiB) e os formatos que o site aceita. */
export const FOTO_MAX_BYTES = 8 * 1024 * 1024;
const TIPOS_FOTO = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Que mídia veio na mensagem (abrindo mensagem temporária e de visualização única). Texto puro: null.
 * Imagem: { tipo: 'imagem', mime, bytes } se o formato e o tamanho servem; senão a categoria que o site responde com educação
 * ('imagem_grande' ou 'outro'). Figurinha conta como 'outro' (não é foto da peça).
 */
export function midiaDe(m) {
  const x = m?.message ?? {};
  const msg = x.ephemeralMessage?.message ?? x.viewOnceMessage?.message ?? x.viewOnceMessageV2?.message ?? x;
  if (msg.imageMessage) {
    const mime = String(msg.imageMessage.mimetype ?? '').split(';')[0].trim().toLowerCase();
    const bytes = Number(msg.imageMessage.fileLength ?? 0);
    if (!TIPOS_FOTO.has(mime)) return { tipo: 'outro' };
    if (bytes > FOTO_MAX_BYTES) return { tipo: 'imagem_grande' };
    return { tipo: 'imagem', mime, bytes };
  }
  if (msg.videoMessage || msg.ptvMessage) return { tipo: 'video' };
  if (msg.audioMessage) return { tipo: 'audio' };
  if (msg.documentMessage || msg.documentWithCaptionMessage) return { tipo: 'documento' };
  if (typeof msg.conversation === 'string' || msg.extendedTextMessage || msg.buttonsResponseMessage || msg.listResponseMessage) return null;
  if (msg.stickerMessage || msg.locationMessage || msg.contactMessage || msg.contactsArrayMessage || msg.liveLocationMessage) return { tipo: 'outro' };
  return null;
}

/**
 * WebP vira JPEG aqui na VM: o site só aceita JPEG e PNG (o processador de fotos estoura a memória com WebP; no site,
 * quem converte é o navegador). Gira pela orientação da câmera, fica só a 1ª imagem de um WebP animado e sai sem metadados.
 * Imagem ilegível ou gigante (mais de 4096 x 4096, o maior tamanho HD do WhatsApp): lança erro, e o robô avisa a pessoa que a foto falhou.
 */
export async function webpParaJpeg(buf) {
  const { default: sharp } = await import('sharp');
  sharp.cache(false);
  sharp.concurrency(1); // e2-micro: 1 GB de memória
  return sharp(buf, { limitInputPixels: 4096 * 4096, failOn: 'error' }).rotate().flatten({ background: '#ffffff' }).jpeg({ quality: 90 }).toBuffer();
}

/** A mensagem traz uma imagem (aceita ou não): conta para o lote de fotos. */
export function ehImagem(m) {
  const x = m?.message ?? {};
  const msg = x.ephemeralMessage?.message ?? x.viewOnceMessage?.message ?? x.viewOnceMessageV2?.message ?? x;
  return Boolean(msg.imageMessage);
}

/** Nada para o site: voto de enquete (chega cifrado e é lido à parte), reação, aviso do sistema, mensagem apagada. */
export const ehVazia = (m) => textoDe(m) === '' && midiaDe(m) === null;

/**
 * Enquetes enviadas (as opções para tocar). O WhatsApp manda o voto cifrado com o segredo da enquete: o Baileys precisa da mensagem
 * original (getMessage) para abri-lo. Só a ÚLTIMA enquete de cada número vale, e uma vez só (voto trocado depois é ignorado: a
 * conversa já andou). Guarda até 500 enquetes por 2 h; `json`/`carregar` levam a lista para o disco (sobrevive a reinício).
 * O número fica só aqui, na memória e no arquivo da pasta protegida do robô (a mesma da sessão do WhatsApp).
 */
export class Enquetes {
  constructor(agora = () => Date.now()) {
    this.agora = agora;
    this.itens = new Map(); // id -> { msg, para, opcoes, em }
  }
  guardar(id, msg, para, opcoes) {
    for (const [k, v] of this.itens) if (v.para === para) this.itens.delete(k); // a nova substitui a anterior do mesmo número
    this.itens.set(id, { msg, para, opcoes, em: this.agora() });
    this.limpar();
  }
  limpar() {
    const limite = this.agora() - 2 * 3600_000; // igual à conversa no banco (wa_sessao, 2 h): voto em enquete mais velha não vale
    for (const [k, v] of this.itens) if (v.em < limite) this.itens.delete(k);
    while (this.itens.size > 500) this.itens.delete(this.itens.keys().next().value);
  }
  mensagem(id) {
    return this.itens.get(id)?.msg;
  }
  /** Voto numa enquete: devolve { para, opcao } e a apaga; voto vazio (desmarcou), em enquete velha ou que não é nossa: null. */
  votar(id, selecionadas) {
    const e = this.itens.get(id);
    if (!e || !Array.isArray(selecionadas) || selecionadas.length !== 1) return null;
    const alvo = Buffer.from(selecionadas[0]);
    const opcao = e.opcoes.find((o) => createHash('sha256').update(Buffer.from(o, 'utf8')).digest().equals(alvo));
    if (!opcao) return null;
    this.itens.delete(id);
    return { para: e.para, opcao };
  }
  json(replacer) {
    return JSON.stringify([...this.itens.entries()], replacer);
  }
  carregar(texto, reviver) {
    try {
      const lista = JSON.parse(texto, reviver);
      if (Array.isArray(lista)) for (const [k, v] of lista) if (typeof k === 'string' && v?.msg && /^\d{10,15}$/.test(v.para) && Array.isArray(v.opcoes)) this.itens.set(k, v);
      this.limpar();
    } catch {
      /* arquivo estragado: começa vazio */
    }
  }
}

/**
 * Lote de fotos (a pessoa manda várias de uma vez): conta as que chegaram e ainda estão sendo tratadas, por conversa; quando a
 * última termina e já se passaram `esperaMs` desde a última CHEGADA, chama `fim` (uma vez por lote). Assim o site responde um
 * resumo só. A espera conta da chegada (08/12/2026): o tratamento das fotos já cobre a espera, sem somar mais 2,5 s no fim.
 */
export class Lotes {
  constructor(esperaMs = 3500, agora = () => Date.now()) {
    this.esperaMs = esperaMs;
    this.agora = agora;
    this.abertos = new Map(); // chave -> { n, timer, ultima }
  }
  /** Devolve a posição da foto no lote (1 = lote novo). */
  chegou(chave) {
    const l = this.abertos.get(chave) ?? { n: 0, timer: null, ultima: 0, total: 0 };
    clearTimeout(l.timer);
    l.n += 1;
    l.total += 1;
    l.timer = null;
    l.ultima = this.agora();
    this.abertos.set(chave, l);
    return l.total;
  }
  terminou(chave, fim) {
    const l = this.abertos.get(chave);
    if (!l) return;
    l.n = Math.max(0, l.n - 1);
    if (l.n > 0) return;
    clearTimeout(l.timer);
    const falta = Math.max(0, this.esperaMs - (this.agora() - l.ultima));
    l.timer = setTimeout(() => {
      this.abertos.delete(chave);
      fim();
    }, falta);
  }
}

/** Fila de uma pista só: cada mensagem é tratada depois da anterior (fotos em sequência não disputam o mesmo anúncio). */
export function filaUnica(aoFalhar = () => {}) {
  let cauda = Promise.resolve();
  return (tarefa) => {
    const p = cauda.then(tarefa);
    cauda = p.catch(aoFalhar);
    return p;
  };
}
