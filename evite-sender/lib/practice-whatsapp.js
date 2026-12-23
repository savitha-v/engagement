'use strict';

/*
 * A stand-in for WhatsApp, used by practice mode and by the tests.
 * It sends nothing to anyone. Numbers that end in certain digits act out the
 * cases that are hard to produce on purpose:
 *
 *   ...99  is not on WhatsApp
 *   ...98  WhatsApp has a different number for it (skipped)
 *   ...97  WhatsApp cannot check the number (the batch stops)
 *   ...96  the send does not finish cleanly (marked unsure, the batch stops)
 */

const { EventEmitter } = require('events');

class PracticeWhatsApp extends EventEmitter {
  constructor(options) {
    super();
    const o = options || {};
    this.speed = o.speed || 1;
    this.status = 'off';
    this.detail = '';
    this.me = '';
    this.myNumber = o.me || '12565550100';
    this.helperVersion = 'practice';
    this.sent = []; // { to, imagePath, caption }
  }

  _set(status, detail) {
    this.status = status;
    this.detail = detail || '';
    this.emit('change');
  }

  _wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms / this.speed));
  }

  async connect() {
    if (['starting', 'scan', 'loading', 'ready'].includes(this.status)) return;
    this._set('starting', 'Practice mode: pretending to open WhatsApp.');
    await this._wait(500);
    this._set('scan', '');
    await this._wait(1500);
    this._set('loading', 'Linked. Loading your chats.');
    await this._wait(500);
    this.me = this.myNumber;
    this._set('ready', '');
  }

  async lookup(digits) {
    if (this.status !== 'ready') throw new Error('WhatsApp is not connected');
    await this._wait(400);
    const d = String(digits);
    if (d.endsWith('99')) return null;
    if (d.endsWith('98')) return { id: d.slice(0, -1) + '0@c.us', digits: d.slice(0, -1) + '0' };
    if (d.endsWith('97')) throw new Error('practice: WhatsApp did not answer in time');
    return { id: d + '@c.us', digits: d };
  }

  async send(chatId, imagePath, caption) {
    if (this.status !== 'ready') throw new Error('WhatsApp is not connected');
    await this._wait(900);
    if (chatId.startsWith('0') || /96@c\.us$/.test(chatId)) throw new Error('practice: WhatsApp did not confirm the message in time');
    this.sent.push({ to: chatId, imagePath, caption });
    return { messageId: 'practice-' + this.sent.length, to: chatId, ack: 1 };
  }

  async close() {
    this._set('off', '');
  }

  async unlink() {
    this.me = '';
    this._set('off', 'This computer is no longer linked to your WhatsApp.');
  }
}

module.exports = { PracticeWhatsApp };
