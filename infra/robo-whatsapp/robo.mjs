// Robô do WhatsApp do Balcão (M3), para a VM e2-micro do Google Cloud.
// Só faz a ponte: o WhatsApp (Baileys) de um lado e as rotas internas assinadas do site do outro.
// Quem decide o que responder, quando enviar e se pode enviar é o site e o banco. Nada de número ou texto vai para o log.
import { mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import makeWASocket, { Browsers, DisconnectReason, downloadMediaMessage, useMultiFileAuthState } from 'baileys';
import { FOTO_MAX_BYTES, assinar, esperaS, filaUnica, midiaDe, numeroDe, textoDe, webpParaJpeg } from './lib.mjs';

const SITE = (process.env.SITE_URL ?? '').replace(/\/+$/, '');
const CHAVE = process.env.ROBO_HMAC ?? '';
const PASTA = process.env.AUTH_DIR ?? '/var/lib/balcao-robo/auth';
const EXECUTOR = (process.env.EXECUTOR ?? hostname()).replace(/[^A-Za-z0-9_.:-]/g, '-').slice(0, 64);
if (!/^https:\/\//.test(SITE) || CHAVE.length < 32) {
  console.error('configuração incompleta: SITE_URL (https) e ROBO_HMAC são obrigatórios');
  process.exit(2);
}
mkdirSync(PASTA, { recursive: true, mode: 0o700 });

const log = (evento, extra = {}) => console.log(JSON.stringify({ em: new Date().toISOString(), evento, ...extra }));
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** POST assinado para o site. Devolve {status, json}; falha de rede = status 0. */
async function chamar(caminho, corpo, prazoMs = 20_000) {
  const txt = JSON.stringify(corpo);
  try {
    const r = await fetch(`${SITE}${caminho}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...assinar({ chave: CHAVE, caminho, corpo: txt }) },
      body: txt,
      signal: AbortSignal.timeout(prazoMs),
    });
    let json = {};
    try {
      json = await r.json();
    } catch {
      /* sem corpo */
    }
    return { status: r.status, json };
  } catch {
    return { status: 0, json: {} };
  }
}

let sock = null;
let conectado = false;
let estadoAtual = 'desconectado';
let ultimaMensagem = 0;
let acordar = null; // a fila dorme até o prazo ou até chegar mensagem

async function informar(estado, qr) {
  estadoAtual = estado;
  const r = await chamar('/api/interno/robo/estado', qr ? { estado, qr } : { estado });
  if (r.status !== 200) log('estado_nao_aceito', { status: r.status });
}

async function conectar() {
  const { state, saveCreds } = await useMultiFileAuthState(PASTA);
  sock = makeWASocket({
    auth: state,
    browser: Browsers.ubuntu('Balcao Numismatico'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    logger: (await import('pino')).default({ level: 'silent' }),
  });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.qr) {
      log('qr_novo');
      await informar('aguardando_qr', u.qr);
    }
    if (u.connection === 'open') {
      conectado = true;
      log('conectado');
      await informar('conectado');
      acordar?.();
    }
    if (u.connection === 'close') {
      conectado = false;
      const codigo = u.lastDisconnect?.error?.output?.statusCode;
      log('desconectado', { codigo });
      if (codigo === DisconnectReason.loggedOut) {
        // Saiu pelo celular: a sessão não vale mais. Apaga e volta a pedir QR.
        await informar('desconectado');
        const { rmSync } = await import('node:fs');
        rmSync(PASTA, { recursive: true, force: true });
        mkdirSync(PASTA, { recursive: true, mode: 0o700 });
      } else if (codigo === DisconnectReason.forbidden) {
        await informar('banido');
        log('banido_parando');
        await dormir(60 * 60_000); // não insiste: o admin vê "banido" e decide
      } else {
        await informar('desconectado');
      }
      await dormir(codigo === DisconnectReason.restartRequired ? 500 : 5_000);
      conectar().catch((e) => log('erro_reconectar', { erro: String(e?.message ?? e).slice(0, 120) }));
    }
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      if (m.key?.fromMe || !m.message) continue;
      // Uma por vez, na ordem de chegada: as fotos de um anúncio não disputam o mesmo rascunho.
      emOrdem(() => tratar(m, sock));
    }
  });
}

const emOrdem = filaUnica((e) => log('erro_mensagem', { erro: String(e?.message ?? e).slice(0, 120) }));

/** Uma mensagem recebida: foto vai para a rota da foto; texto e outras mídias para a rota da mensagem. Nada dela vai para o log. */
async function tratar(m, s) {
  const de = await numeroDe(m.key, (lid) => s.signalRepository?.lidMapping?.getPNForLID?.(lid));
  if (!de) return;
  const id = String(m.key.id).slice(0, 120);
  const midia = midiaDe(m);
  let r;
  if (midia?.tipo === 'imagem') {
    let img;
    try {
      img = await downloadMediaMessage(m, 'buffer', {}, { logger: s.logger, reuploadRequest: s.updateMediaMessage });
    } catch (e) {
      log('foto_nao_baixou', { erro: String(e?.message ?? e).slice(0, 80) });
      img = null;
    }
    let tipo = midia.mime;
    if (img && img.length <= FOTO_MAX_BYTES && tipo === 'image/webp') {
      try {
        img = await webpParaJpeg(img);
        tipo = 'image/jpeg';
      } catch (e) {
        log('webp_nao_converteu', { erro: String(e?.message ?? e).slice(0, 80) });
        img = null;
      }
    }
    if (img && img.length > 0 && img.length <= FOTO_MAX_BYTES) {
      r = await chamar('/api/interno/robo/foto', { mensagem_id: id, de, tipo, imagem_b64: Buffer.from(img).toString('base64') }, 60_000);
      if (r.status !== 200) log('foto_nao_aceita', { status: r.status });
    }
    // Não baixou, grande demais ou o site não respondeu: avisa a pessoa pela rota da mensagem (id próprio, para não ser "repetida").
    if (!r || r.status === 0 || r.status >= 500) {
      const tipo = img && img.length > FOTO_MAX_BYTES ? 'imagem_grande' : 'imagem_falhou';
      r = await chamar('/api/interno/robo/mensagem', { mensagem_id: `${id}-f`, de, texto: '', midia: tipo });
    }
  } else {
    r = await chamar('/api/interno/robo/mensagem', { mensagem_id: id, de, texto: textoDe(m), ...(midia ? { midia: midia.tipo } : {}) });
  }
  if (r.status !== 200) log('mensagem_nao_aceita', { status: r.status });
  try {
    await s.readMessages([m.key]);
  } catch {
    /* marcar como lida é só cortesia */
  }
  ultimaMensagem = Date.now();
  acordar?.();
}

/** Fila: pede o próximo envio ao site; o banco confere tudo (tetos, espaço entre envios, SAIR, anúncio ainda ativo). */
async function fila() {
  for (;;) {
    let espera = 30;
    if (conectado) {
      const r = await chamar('/api/interno/robo/reservar', { executor: EXECUTOR });
      const job = r.status === 200 ? r.json.job : null;
      if (job) {
        let resultado = 'enviado';
        let codigo;
        try {
          const jid = `${job.para}@s.whatsapp.net`;
          await sock.sendPresenceUpdate('composing', jid).catch(() => undefined);
          await dormir(800 + Math.floor(Math.random() * 1200));
          await sock.sendMessage(jid, { text: job.texto });
        } catch (e) {
          // Sem conexão, nada saiu: tenta de novo depois. Outro erro pode ter saído: "incerto" (não repete).
          resultado = conectado ? 'incerto' : 'falhou';
          codigo = conectado ? 'ERRO_ENVIO' : 'SEM_CONEXAO';
          log('envio_falhou', { erro: String(e?.message ?? e).slice(0, 80) });
        }
        await chamar('/api/interno/robo/resultado', { id: job.id, executor: EXECUTOR, resultado, ...(codigo ? { codigo } : {}) });
        espera = 0;
      } else if (r.status === 200) {
        // Conversa em andamento: olha a fila no ritmo que o banco pedir; parado, a cada 30 s.
        espera = Date.now() - ultimaMensagem < 120_000 ? esperaS(r.json.espera_s, 5) : Math.max(30, esperaS(r.json.espera_s));
      } else {
        log('reservar_falhou', { status: r.status });
        espera = 60;
      }
    }
    if (espera > 0) await new Promise((ok) => {
      const t = setTimeout(ok, espera * 1000);
      acordar = () => {
        clearTimeout(t);
        acordar = null;
        setTimeout(ok, 1500); // dá tempo de o site enfileirar a resposta
      };
    });
  }
}

/** Pulsação a cada 5 min: o painel do admin vê o "último sinal" e o banco roda a limpeza do M3. */
async function pulsacao() {
  for (;;) {
    await dormir(5 * 60_000);
    if (estadoAtual !== 'aguardando_qr') await informar(conectado ? 'conectado' : estadoAtual);
  }
}

log('iniciando', { executor: EXECUTOR });
await conectar();
fila().catch((e) => {
  log('fila_parou', { erro: String(e?.message ?? e).slice(0, 120) });
  process.exit(1); // o systemd reinicia
});
pulsacao().catch(() => process.exit(1));
