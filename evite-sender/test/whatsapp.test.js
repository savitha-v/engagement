'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { WhatsApp, idText } = require('../lib/whatsapp');

// These checks use a pretend helper client: the answers WhatsApp Web gives, without WhatsApp.
function linked(client) {
  const wa = new WhatsApp({ linkDir: '/tmp/none' });
  wa.status = 'ready';
  wa.client = client;
  wa.lib = { MessageMedia: { fromFilePath: (p) => ({ file: p }) } };
  return wa;
}

test('an id is read whichever way WhatsApp Web spells it', () => {
  assert.equal(idText({ _serialized: '12565550101@c.us' }), '12565550101@c.us');
  assert.equal(idText({ $1: '12565550101@c.us' }), '12565550101@c.us');
  assert.equal(idText({ user: '12565550101', server: 'c.us' }), '12565550101@c.us');
  assert.equal(idText('12565550101@c.us'), '12565550101@c.us');
  assert.equal(idText(null), '');
});

test('lookup: a number on WhatsApp, a number that is not, and an answer in the new spelling', async () => {
  const asked = [];
  const wa = linked({
    getNumberId: async (n) => {
      asked.push(n);
      if (n === '12565550199') return null;
      if (n === '12565550102') return { $1: '12565550102@c.us', user: '12565550102', server: 'c.us' };
      return { _serialized: n + '@c.us', user: n, server: 'c.us' };
    },
  });
  assert.deepEqual(await wa.lookup('12565550101'), { id: '12565550101@c.us', digits: '12565550101' });
  assert.deepEqual(await wa.lookup('12565550102'), { id: '12565550102@c.us', digits: '12565550102' });
  assert.equal(await wa.lookup('12565550199'), null);
  assert.deepEqual(asked, ['12565550101', '12565550102', '12565550199']);
});

test('lookup: an internal id is traced back to its phone number, or refused', async () => {
  const wa = linked({
    getNumberId: async () => ({ _serialized: '555000111222@lid', user: '555000111222', server: 'lid' }),
    getContactLidAndPhone: async (ids) => [{ lid: ids[0], pn: '12565550103@c.us' }],
  });
  assert.deepEqual(await wa.lookup('12565550103'), { id: '12565550103@c.us', digits: '12565550103' });

  const stuck = linked({
    getNumberId: async () => ({ _serialized: '555000111222@lid' }),
    getContactLidAndPhone: async () => [{}],
  });
  await assert.rejects(() => stuck.lookup('12565550103'), /does not expect/);

  const odd = linked({ getNumberId: async () => ({ _serialized: '120363000000000000@g.us' }) });
  await assert.rejects(() => odd.lookup('12565550103'), /does not expect/);
});

test('send: the picture goes with the message under it, HD, without marking chats as read', async () => {
  const calls = [];
  const wa = linked({
    sendMessage: async (chatId, media, options) => {
      calls.push({ chatId, media, options });
      return { id: { $1: 'true_12565550101@c.us_ABC' }, to: '12565550101@c.us', ack: 1 };
    },
  });
  const r = await wa.send('12565550101@c.us', '/x/evite.jpg', 'Dear Asha,');
  assert.deepEqual(r, { messageId: 'true_12565550101@c.us_ABC', to: '12565550101@c.us', ack: 1 });
  assert.equal(calls[0].chatId, '12565550101@c.us');
  assert.deepEqual(calls[0].media, { file: '/x/evite.jpg' });
  assert.deepEqual(calls[0].options, { caption: 'Dear Asha,', sendSeen: false, sendMediaAsHd: true, waitUntilMsgSent: true });
});

test('send: a reminder with no picture goes as a plain message', async () => {
  const calls = [];
  const wa = linked({
    sendMessage: async (chatId, content, options) => {
      calls.push({ chatId, content, options });
      return { id: { _serialized: 'true_12565550101@c.us_DEF' }, to: { _serialized: '12565550101@c.us' }, ack: 1 };
    },
  });
  wa.lib = { MessageMedia: { fromFilePath: () => assert.fail('no picture should be read') } };
  for (const noPicture of [null, undefined, '']) {
    const r = await wa.send('12565550101@c.us', noPicture, 'Dear Asha,\n\nSee you on Sunday.');
    assert.deepEqual(r, { messageId: 'true_12565550101@c.us_DEF', to: '12565550101@c.us', ack: 1 });
  }
  assert.equal(calls.length, 3);
  assert.equal(calls[0].content, 'Dear Asha,\n\nSee you on Sunday.');
  assert.deepEqual(calls[0].options, { sendSeen: false, parseVCards: false, linkPreview: false, waitUntilMsgSent: true });
});

test('send: no message back, or a message marked failed, is an error', async () => {
  await assert.rejects(() => linked({ sendMessage: async () => undefined }).send('1@c.us', '/x.jpg', 'hi'), /gave no message back/);
  await assert.rejects(
    () => linked({ sendMessage: async () => ({ id: { _serialized: 'm' }, to: '1@c.us', ack: -1 }) }).send('1@c.us', '/x.jpg', 'hi'),
    /marked the message as failed/
  );
});

test('nothing is asked of WhatsApp when it is not connected', async () => {
  const wa = new WhatsApp({ linkDir: '/tmp/none' });
  await assert.rejects(() => wa.lookup('12565550101'), /not connected/);
  await assert.rejects(() => wa.send('12565550101@c.us', '/x.jpg', 'hi'), /not connected/);
});
