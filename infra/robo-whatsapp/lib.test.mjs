import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assinar, digitosDoJid, esperaS, numeroDe, textoDe } from './lib.mjs';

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
