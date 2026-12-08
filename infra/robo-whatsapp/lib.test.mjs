import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { Enquetes, FOTO_MAX_BYTES, Lotes, assinar, digitosDoJid, ehImagem, ehVazia, esperaS, filaUnica, midiaDe, numeroDe, textoDe, webpParaJpeg } from './lib.mjs';

test('assinatura no formato do site (versão 1, base64url, valor único)', () => {
  const c = assinar({ chave: 'k'.repeat(40), caminho: '/api/interno/robo/estado', corpo: '{}', agora: 0, nonce: 'n'.repeat(22) });
  assert.equal(c['x-balcao-versao'], '1');
  assert.equal(c['x-balcao-horario'], '1970-01-01T00:00:00.000Z');
  assert.match(c['x-balcao-assinatura'], /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(assinar({ chave: 'k'.repeat(40), caminho: '/x', corpo: '{}' })['x-balcao-nonce'], assinar({ chave: 'k'.repeat(40), caminho: '/x', corpo: '{}' })['x-balcao-nonce']);
});

test('número: telefone, LID com alternativo, LID pelo mapa; grupo, status e canal ficam de fora', async () => {
  assert.equal(digitosDoJid('5561999990000:3@s.whatsapp.net'), '5561999990000');
  assert.equal(await numeroDe({ remoteJid: '5561999990000@s.whatsapp.net' }), '5561999990000');
  assert.equal(await numeroDe({ remoteJid: '123@lid', remoteJidAlt: '5511988887777@s.whatsapp.net' }), '5511988887777');
  assert.equal(await numeroDe({ remoteJid: '123@lid' }, async () => '5521977776666@s.whatsapp.net'), '5521977776666');
  assert.equal(await numeroDe({ remoteJid: '123@lid' }, async () => { throw new Error('x'); }), null);
  for (const jid of ['1203630@g.us', 'status@broadcast', '1@newsletter', 'abc']) assert.equal(await numeroDe({ remoteJid: jid }), null);
});

test('texto: conversa, texto longo, legenda, mensagem temporária; outros tipos viram vazio', () => {
  assert.equal(textoDe({ message: { conversation: 'oi' } }), 'oi');
  assert.equal(textoDe({ message: { extendedTextMessage: { text: 'VINCULAR 123456' } } }), 'VINCULAR 123456');
  assert.equal(textoDe({ message: { imageMessage: { caption: 'moeda' } } }), 'moeda');
  assert.equal(textoDe({ message: { ephemeralMessage: { message: { conversation: 'sair' } } } }), 'sair');
  assert.equal(textoDe({ message: { stickerMessage: {} } }), '');
  assert.equal(textoDe({ message: { conversation: 'x'.repeat(3000) } }).length, 2000);
});

test('espera fica entre 1 s e 5 min', () => {
  assert.equal(esperaS(0), 1);
  assert.equal(esperaS(9999), 300);
  assert.equal(esperaS(undefined, 7), 7);
});

test('mídia: foto aceita (temporária e visualização única também); grande, figurinha, vídeo, áudio e documento viram categoria', () => {
  const img = (mimetype, fileLength) => ({ imageMessage: { mimetype, fileLength } });
  assert.deepEqual(midiaDe({ message: img('image/jpeg', 120000) }), { tipo: 'imagem', mime: 'image/jpeg', bytes: 120000 });
  assert.deepEqual(midiaDe({ message: { ephemeralMessage: { message: img('image/png; x=1', 10) } } }), { tipo: 'imagem', mime: 'image/png', bytes: 10 });
  assert.deepEqual(midiaDe({ message: { viewOnceMessageV2: { message: img('image/webp', 10) } } }), { tipo: 'imagem', mime: 'image/webp', bytes: 10 });
  assert.deepEqual(midiaDe({ message: img('image/jpeg', FOTO_MAX_BYTES + 1) }), { tipo: 'imagem_grande' });
  assert.deepEqual(midiaDe({ message: img('image/gif', 10) }), { tipo: 'outro' });
  assert.deepEqual(midiaDe({ message: { stickerMessage: {} } }), { tipo: 'outro' });
  assert.deepEqual(midiaDe({ message: { videoMessage: {} } }), { tipo: 'video' });
  assert.deepEqual(midiaDe({ message: { audioMessage: {} } }), { tipo: 'audio' });
  assert.deepEqual(midiaDe({ message: { documentMessage: {} } }), { tipo: 'documento' });
  assert.equal(midiaDe({ message: { conversation: 'oi' } }), null);
  assert.equal(midiaDe({ message: { extendedTextMessage: { text: 'PRONTO' } } }), null);
});

test('fila de uma pista: tarefas em ordem, uma falha não trava as próximas', async () => {
  const ordem = [];
  const falhas = [];
  const fila = filaUnica((e) => falhas.push(e.message));
  const a = fila(async () => { await new Promise((r) => setTimeout(r, 20)); ordem.push(1); });
  const b = fila(async () => { ordem.push(2); throw new Error('x'); });
  const c = fila(async () => { ordem.push(3); });
  await a; await assert.rejects(b); await c;
  assert.deepEqual(ordem, [1, 2, 3]);
  assert.deepEqual(falhas, ['x']);
});

test('WebP vira JPEG sem metadados, de pé pela orientação, transparência em branco; lixo dá erro', async () => {
  // Foto "deitada" 300x200 com EXIF orientação 6 (girar 90°): deve sair 200x300.
  const webp = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#a08040' } })
    .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: 'segredo' } } }).webp().toBuffer();
  const jpg = await webpParaJpeg(webp);
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  const meta = await sharp(jpg).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.deepEqual([meta.width, meta.height], [200, 300]);
  assert.equal(meta.exif, undefined);
  assert.ok(!jpg.includes(Buffer.from('segredo')));
  // Transparência vira fundo branco.
  const transp = await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).webp().toBuffer();
  const { data } = await sharp(await webpParaJpeg(transp)).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 240);
  await assert.rejects(webpParaJpeg(Buffer.from('não é imagem')));
});

test('enquete: só a última de cada número vale, uma vez; voto vazio ou opção estranha é ignorado; sobrevive ao disco', () => {
  let t = 0;
  const e = new Enquetes(() => t);
  const h = (o) => createHash('sha256').update(o, 'utf8').digest();
  e.guardar('A', { x: 1 }, '5561999990000', ['Continuar', 'Cancelar']);
  e.guardar('B', { x: 2 }, '5561999990000', ['Publicar', 'Voltar']); // substitui a A
  e.guardar('C', { x: 3 }, '5511988887777', ['Sim', 'Não']);
  assert.equal(e.mensagem('A'), undefined);
  assert.equal(e.votar('A', [h('Continuar')]), null);
  assert.equal(e.votar('B', []), null);
  assert.equal(e.votar('B', [h('Outra')]), null);
  assert.deepEqual(e.votar('B', [new Uint8Array(h('Voltar'))]), { para: '5561999990000', opcao: 'Voltar' });
  assert.equal(e.votar('B', [h('Voltar')]), null); // uma vez só
  const copia = new Enquetes(() => t);
  copia.carregar(e.json());
  assert.deepEqual(copia.mensagem('C'), { x: 3 });
  copia.carregar('{estragado');
  t += 3600_000;
  copia.limpar();
  assert.deepEqual(copia.mensagem('C'), { x: 3 }); // 1 h: ainda vale
  t += 3600_000 + 1;
  copia.limpar();
  assert.equal(copia.mensagem('C'), undefined);
});

test('lote de fotos: o fim sai uma vez, depois da última foto, e uma foto nova adia', async () => {
  const l = new Lotes(30);
  let fins = 0;
  l.chegou('j'); l.chegou('j');
  l.terminou('j', () => fins++);
  await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(fins, 0); // ainda falta uma
  l.chegou('j'); // chegou outra antes da última terminar
  l.terminou('j', () => fins++);
  await new Promise((ok) => setTimeout(ok, 10));
  l.terminou('j', () => fins++); // todas tratadas, mas a última chegada foi há 10 ms: espera o resto do prazo
  assert.equal(fins, 0);
  await new Promise((ok) => setTimeout(ok, 60));
  assert.equal(fins, 1);
});

test('lote de fotos: 1ª foto avisa lote novo; a espera conta da última chegada (tratamento demorado não soma espera)', async () => {
  let t = 0;
  const l = new Lotes(1000, () => t);
  let fins = 0;
  assert.equal(l.chegou('j'), true);   // lote novo: o "aguarde" sai já
  assert.equal(l.chegou('j'), false);  // mesma leva
  t = 400; l.terminou('j', () => fins++);
  t = 5000; l.terminou('j', () => fins++);   // já passou 1 s da última chegada: sai sem esperar mais
  await new Promise((ok) => setTimeout(ok, 5));
  assert.equal(fins, 1);
  assert.equal(l.chegou('j'), true);   // depois do fim, é um lote novo
});

test('mensagem vazia (voto cifrado, reação) não vai ao site; imagem conta para o lote', () => {
  assert.equal(ehVazia({ message: { pollUpdateMessage: { vote: {} } } }), true);
  assert.equal(ehVazia({ message: { reactionMessage: { text: '👍' } } }), true);
  assert.equal(ehVazia({ message: { conversation: 'oi' } }), false);
  assert.equal(ehImagem({ message: { imageMessage: { mimetype: 'image/jpeg' } } }), true);
  assert.equal(ehImagem({ message: { conversation: 'oi' } }), false);
});
