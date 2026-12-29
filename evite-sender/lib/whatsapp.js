'use strict';

/*
 * The link to WhatsApp.
 *
 * It opens WhatsApp Web in its own Chrome window and, through the
 * whatsapp-web.js library, hands WhatsApp a phone number, the message, and
 * the picture (when the message has one) directly. Nothing is clicked or
 * typed on the screen, so there is no pointer that could land on the wrong
 * thing.
 *
 * Status: off | starting | scan | loading | ready | closed | error
 */

const { EventEmitter } = require('events');
const { findBrowser } = require('./system');

const LOOKUP_TIMEOUT_MS = 45 * 1000;
const SEND_TIMEOUT_MS = 150 * 1000;

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function idText(wid) {
  if (!wid) return '';
  if (typeof wid === 'string') return wid;
  return wid._serialized || wid.$1 || (wid.user && wid.server ? `${wid.user}@${wid.server}` : '');
}

function firstLine(err) {
  return String((err && err.message) || err || 'unknown error').split('\n')[0].slice(0, 300);
}

class WhatsApp extends EventEmitter {
  constructor(options) {
    super();
    this.linkDir = options.linkDir; // where the link to her WhatsApp is kept, on this computer only
    this.headless = !!options.headless;
    this.extraArgs = options.extraArgs || [];
    this.status = 'off';
    this.detail = '';
    this.me = ''; // her own number, once connected
    this.helperVersion = '';
    this.browser = 'Chrome'; // or Edge, when Chrome is not on this computer
    this.client = null;
    this.lib = null;
  }

  _set(status, detail) {
    this.status = status;
    this.detail = detail || '';
    this.emit('change');
  }

  async connect() {
    if (['starting', 'scan', 'loading', 'ready'].includes(this.status)) return;

    let lib;
    try {
      lib = require('whatsapp-web.js');
      this.helperVersion = require('whatsapp-web.js/package.json').version;
    } catch (e) {
      this._set('error', 'The WhatsApp helper is not installed. Close the sender, connect to the internet, and start it again.');
      return;
    }
    const usable =
      lib.Client &&
      lib.LocalAuth &&
      lib.MessageMedia &&
      typeof lib.MessageMedia.fromFilePath === 'function' &&
      typeof lib.Client.prototype.getNumberId === 'function' &&
      typeof lib.Client.prototype.sendMessage === 'function';
    if (!usable) {
      this._set('error', `The WhatsApp helper (version ${this.helperVersion}) has changed in a way this sender does not know. Nothing can be sent until the sender is updated.`);
      return;
    }
    const browser = findBrowser();
    if (!browser) {
      this._set('error', 'Neither Google Chrome nor Microsoft Edge was found on this computer. Install Chrome, then start the sender again.');
      return;
    }

    this.lib = lib;
    this.me = '';
    this.browser = /edge/i.test(browser) ? 'Edge' : 'Chrome';
    this._set('starting', `Opening WhatsApp in its own ${this.browser} window.`);

    const options = {
      authStrategy: new lib.LocalAuth({ dataPath: this.linkDir }),
      puppeteer: {
        headless: this.headless,
        executablePath: browser,
        defaultViewport: null,
        args: ['--no-first-run', '--no-default-browser-check', '--window-size=1100,820', ...this.extraArgs],
      },
      webVersionCache: { type: 'none' },
      authTimeoutMs: 120000,
    };
    // A window she can see is a real Chrome, so it says so. (The helper's stand-in name is for hidden windows.)
    if (!this.headless) options.userAgent = false;

    const client = new lib.Client(options);
    this.client = client;
    const mine = () => this.client === client;

    client.on('qr', () => mine() && this._set('scan', ''));
    client.on('loading_screen', (percent) => mine() && this.status !== 'ready' && this._set('loading', `Loading your chats (${percent}%).`));
    client.on('authenticated', () => {
      if (!mine() || this.status === 'ready') return;
      this._set('loading', 'Linked. Loading your chats.');
      // The first link copies her recent chats to this computer, which can take a few minutes.
      const slow = setTimeout(() => {
        if (mine() && this.status === 'loading') {
          this._set('loading', 'Still loading your chats. If this goes on for more than five minutes, press Quit and start the sender again.');
        }
      }, 180000);
      if (slow.unref) slow.unref();
    });
    client.on('auth_failure', (message) => mine() && this._set('error', 'WhatsApp could not link this computer: ' + firstLine(message)));
    client.on('ready', () => {
      if (!mine()) return;
      const [user, server] = idText(client.info && client.info.wid).split('@');
      this.me = server === 'c.us' && /^\d+$/.test(user || '') ? user : '';
      this._set('ready', '');
    });
    client.on('disconnected', (reason) => {
      if (!mine()) return;
      this.client = null;
      client.destroy().catch(() => {});
      this._set(
        'closed',
        reason === 'LOGOUT'
          ? 'This computer was unlinked from WhatsApp.'
          : `WhatsApp disconnected (${firstLine(reason)}).`
      );
    });

    try {
      await client.initialize();
    } catch (e) {
      if (!mine()) return;
      this.client = null;
      client.destroy().catch(() => {});
      const why = firstLine(e);
      let say = `WhatsApp Web could not be opened (${why}). Check the internet connection, then press Connect.`;
      if (/already running/i.test(why)) {
        say = `A WhatsApp window from an earlier start of the sender is still open. Close that ${this.browser} window, then press Connect.`;
      } else if (/timeout/i.test(why)) {
        say = 'WhatsApp Web did not finish loading. Check the internet connection, then press Connect.';
      }
      this._set('error', say);
      return;
    }

    // If she closes the WhatsApp window by hand, say so instead of failing later.
    if (client.pupBrowser && typeof client.pupBrowser.on === 'function') {
      client.pupBrowser.on('disconnected', () => {
        if (!mine()) return;
        this.client = null;
        this._set('closed', 'The WhatsApp window was closed.');
      });
    }
  }

  /**
   * Asks WhatsApp about a number.
   * Returns null if the number is not on WhatsApp, or { id, digits } where
   * digits is the phone number WhatsApp has for it.
   */
  async lookup(digits) {
    if (this.status !== 'ready' || !this.client) throw new Error('WhatsApp is not connected');
    const wid = await withTimeout(
      this.client.getNumberId(String(digits)),
      LOOKUP_TIMEOUT_MS,
      'WhatsApp did not answer in time'
    );
    if (!wid) return null;
    let [user, server] = idText(wid).split('@');
    if (server === 'lid' && typeof this.client.getContactLidAndPhone === 'function') {
      // WhatsApp answered with its own internal id. Ask it for the phone number behind that id.
      const pairs = await withTimeout(
        this.client.getContactLidAndPhone([`${user}@lid`]),
        LOOKUP_TIMEOUT_MS,
        'WhatsApp did not answer in time'
      );
      [user, server] = String((pairs && pairs[0] && pairs[0].pn) || '').split('@');
    }
    if (server !== 'c.us' || !/^\d+$/.test(user || '')) {
      throw new Error('WhatsApp answered in a way this sender does not expect');
    }
    return { id: `${user}@c.us`, digits: user };
  }

  /**
   * Sends one message to one chat and waits for WhatsApp to take it: the
   * picture with the words under it, or, when imagePath is empty, the words alone.
   */
  async send(chatId, imagePath, caption) {
    if (this.status !== 'ready' || !this.client) throw new Error('WhatsApp is not connected');
    const sending = imagePath
      ? this.client.sendMessage(chatId, this.lib.MessageMedia.fromFilePath(imagePath), {
          caption,
          sendSeen: false, //        do not mark her unread chats as read
          sendMediaAsHd: true, //    keep the tall evite sharp
          waitUntilMsgSent: true, // come back only when WhatsApp has taken the message
        })
      : this.client.sendMessage(chatId, String(caption), {
          sendSeen: false,
          parseVCards: false, //     the words are a message, never a contact card
          linkPreview: false, //     no preview card: building one is a step that can fail before the send
          waitUntilMsgSent: true,
        });
    const message = await withTimeout(sending, SEND_TIMEOUT_MS, 'WhatsApp did not confirm the message in time');
    if (!message) throw new Error('WhatsApp gave no message back');
    if (message.ack === -1) throw new Error('WhatsApp marked the message as failed');
    return {
      messageId: idText(message.id),
      to: typeof message.to === 'string' ? message.to : idText(message.to),
      ack: typeof message.ack === 'number' ? message.ack : null,
    };
  }

  /** Closes the WhatsApp window. The link stays, so no code is needed next time. */
  async close() {
    const client = this.client;
    this.client = null;
    if (client) await client.destroy().catch(() => {});
    if (this.status !== 'error') this._set('off', '');
  }

  /** Unlinks this computer from her WhatsApp. The next start asks for the code again. */
  async unlink() {
    const client = this.client;
    if (!client || this.status !== 'ready') throw new Error('WhatsApp is not connected');
    this.client = null;
    try {
      await client.logout();
    } finally {
      this.me = '';
      this._set('off', 'This computer is no longer linked to your WhatsApp.');
    }
  }
}

module.exports = { WhatsApp, withTimeout, idText };
