// Robô do WhatsApp do Balcão (M3), para a VM e2-micro do Google Cloud.
// Só faz a ponte: o WhatsApp (Baileys) de um lado e as rotas internas assinadas do site do outro.
// Quem decide o que responder, quando enviar e se pode enviar é o site e o banco. Nada de número ou texto vai para o log.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import makeWASocket, { Browsers, BufferJSON, DisconnectReason, downloadMediaMessage, useMultiFileAuthState } from 'baileys';
import { Enquetes, FOTO_MAX_BYTES, Lotes, assinar, ehImagem, ehVazia, esperaS, filaUnica, midiaDe, numeroDe, textoDe, webpParaJpeg } from './lib.mjs';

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

// Enquetes enviadas (opções para tocar), guardadas no disco junto da sessão para o voto ser lido mesmo depois de um reinício.
const ARQ_ENQUETES = `${PASTA}/enquetes.json`;
const enquetes = new Enquetes();
try {
  enquetes.carregar(readFileSync(ARQ_ENQUETES, 'utf8'), BufferJSON.reviver);
} catch {
  /* primeira vez */
}
let gravarEnquetes = null;
const salvarEnquetes = () => {
  clearTimeout(gravarEnquetes);
  gravarEnquetes = setTimeout(() => {
    try {
      writeFileSync(ARQ_ENQUETES, enquetes.json(BufferJSON.replacer), { mode: 0o600 });
    } catch (e) {
      log('enquetes_nao_gravou', { erro: String(e?.message ?? e).slice(0, 80) });
    }
  }, 1000);
};
const lotes = new Lotes(3000); // 08/12/2026: 3 s contados da última chegada (antes 2,5 s depois do tratamento; folga para celular lento)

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
    // O voto da enquete vem cifrado com o segredo da enquete original: o Baileys pede a mensagem aqui.
    getMessage: async (key) => enquetes.mensagem(key?.id),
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
      if (ehImagem(m)) {
        // 08/12/2026 (Rafael: "demora com várias fotos"): a 1ª foto do lote já pede o "aguarde" ao site, antes de qualquer download,
        // e todas as fotos começam a baixar na hora, em paralelo; a fila só espera o download que ainda não terminou.
        const pos = lotes.chegou(m.key.remoteJid);
        if (pos === 1) emOrdem(() => avisarInicio(m, sock));
        // Baixa antes só o que o site vai usar: conversa direta, imagem aceita, até a 5ª do lote, no máximo 5 ao mesmo tempo
        // (revisão de 08/12/2026: a e2-micro tem 1 GB). O resto segue o caminho antigo, um por vez, dentro da fila.
        if (pos <= FOTOS_ANUNCIO && baixandoAgora < FOTOS_ANUNCIO && midiaDe(m)?.tipo === 'imagem' && /@(s\.whatsapp\.net|lid)$/.test(m.key.remoteJid ?? '')) {
          baixandoAgora += 1;
          const p = baixarFoto(m, sock);
          p.finally(() => { baixandoAgora -= 1; });
          baixando.set(m, p);
        }
      }
      emOrdem(() => tratar(m, sock));
    }
  });
  // Toque numa opção da enquete: vira a mensagem de texto da opção (o site entende o rótulo como se fosse digitado).
  sock.ev.on('messages.update', (atualizacoes) => {
    for (const { key, update } of atualizacoes) {
      for (const voto of update?.pollUpdates ?? []) {
        const v = enquetes.votar(key?.id, voto?.vote?.selectedOptions);
        if (!v) continue;
        salvarEnquetes();
        const id = String(voto.pollUpdateMessageKey?.id ?? `${key.id}-v`).slice(0, 120);
        emOrdem(async () => {
          const r = await chamar('/api/interno/robo/mensagem', { mensagem_id: id, de: v.para, texto: v.opcao });
          if (r.status !== 200) log('mensagem_nao_aceita', { status: r.status });
          ultimaMensagem = Date.now();
          acordar?.();
        });
      }
    }
  });
}

/** Fotos baixadas (e WebP já em JPEG) desde a chegada: a fila pega daqui. */
const baixando = new Map();
const FOTOS_ANUNCIO = 5; // o site usa no máximo 5 fotos por anúncio
let baixandoAgora = 0;
async function baixarFoto(m, s) {
  const midia = midiaDe(m);
  let img;
  let prazo;
  try {
    // Download travado não pode parar a fila: 30 s e desiste (vira "foto não chegou").
    img = await Promise.race([
      downloadMediaMessage(m, 'buffer', {}, { logger: s.logger, reuploadRequest: s.updateMediaMessage }),
      new Promise((_, nao) => { prazo = setTimeout(() => nao(new Error('prazo do download')), 30_000); }),
    ]);
  } catch (e) {
    log('foto_nao_baixou', { erro: String(e?.message ?? e).slice(0, 80) });
    return { img: null, tipo: midia?.mime };
  } finally {
    clearTimeout(prazo);
  }
  if (img && img.length <= FOTO_MAX_BYTES && midia?.mime === 'image/webp') {
    try {
      return { img: await webpParaJpeg(img), tipo: 'image/jpeg' };
    } catch (e) {
      log('webp_nao_converteu', { erro: String(e?.message ?? e).slice(0, 80) });
      return { img: null, tipo: midia.mime };
    }
  }
  return { img, tipo: midia?.mime };
}

/** 1ª foto de um lote: o site manda o "aguarde" já (só se a conversa estiver na etapa das fotos; senão não diz nada). */
async function avisarInicio(m, s) {
  const de = await numeroDe(m.key, (lid) => s.signalRepository?.lidMapping?.getPNForLID?.(lid));
  if (!de) return;
  const r = await chamar('/api/interno/robo/mensagem', { mensagem_id: `${String(m.key.id).slice(0, 110)}-i`, de, texto: '', midia: 'fotos_inicio' });
  if (r.status !== 200) log('mensagem_nao_aceita', { status: r.status });
  ultimaMensagem = Date.now();
  acordar?.();
}

const emOrdem = filaUnica((e) => log('erro_mensagem', { erro: String(e?.message ?? e).slice(0, 120) }));

/** Uma mensagem recebida: foto vai para a rota da foto; texto e outras mídias para a rota da mensagem. Nada dela vai para o log. */
async function tratar(m, s) {
  const imagem = ehImagem(m);
  const de = await numeroDe(m.key, (lid) => s.signalRepository?.lidMapping?.getPNForLID?.(lid));
  const foto = imagem ? baixando.get(m) : null;
  baixando.delete(m);
  if (!de) {
    if (imagem) lotes.terminou(m.key.remoteJid, () => {});
    return;
  }
  const id = String(m.key.id).slice(0, 120);
  const midia = midiaDe(m);
  if (!imagem && ehVazia(m)) return; // voto cifrado, reação, aviso do sistema: nada para o site
  let r;
  if (midia?.tipo === 'imagem') {
    const { img, tipo } = (await (foto ?? baixarFoto(m, s))) ?? { img: null, tipo: midia.mime };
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
  // Última foto do lote tratada e 2,5 s sem foto nova (contados da chegada): o site escreve o anúncio com todas as fotos (a 1ª foto já levou o "aguarde").
  if (imagem) {
    lotes.terminou(m.key.remoteJid, () =>
      emOrdem(async () => {
        // O site escreve o anúncio com a IA nessa hora (até ~20 s): prazo maior que o das outras chamadas.
        const f = await chamar('/api/interno/robo/mensagem', { mensagem_id: `${id}-fim`, de, texto: '', midia: 'fotos_fim' }, 30_000);
        if (f.status !== 200) log('mensagem_nao_aceita', { status: f.status });
        ultimaMensagem = Date.now();
        acordar?.();
      })
    );
  }
  // Marcar como lida é só cortesia: não segura a fila (cada uma levava uma ida ao WhatsApp).
  s.readMessages([m.key]).catch(() => undefined);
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
          await dormir(300 + Math.floor(Math.random() * 400)); // 07/12/2026: resposta mais rápida (era 0,8 a 2 s)
          await sock.sendMessage(jid, { text: job.texto });
          if (Array.isArray(job.opcoes) && job.opcoes.length >= 2) {
            // Opções para tocar: enquete de uma escolha. Se a enquete falhar, o texto já saiu; as opções vão escritas.
            try {
              const e = await sock.sendMessage(jid, { poll: { name: 'Toque numa opção:', values: job.opcoes, selectableCount: 1 } });
              if (e?.key?.id && e.message) {
                enquetes.guardar(e.key.id, e.message, job.para, job.opcoes);
                salvarEnquetes();
              }
            } catch (err) {
              log('enquete_falhou', { erro: String(err?.message ?? err).slice(0, 80) });
              await sock.sendMessage(jid, { text: `Responda com uma destas opções: ${job.opcoes.map((o) => `*${o}*`).join(' · ')}` });
            }
          }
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
        setTimeout(ok, 100); // o site já enfileirou a resposta antes de devolver o 200 (era 1,5 s)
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
