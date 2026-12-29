'use strict';

/*
 * Sends the evite, or one of the reminders, to one batch of people at a time.
 *
 * For every person it: asks WhatsApp whether the number is on WhatsApp, checks
 * that WhatsApp's number is the number on the list, sends the message (with
 * the evite picture when that send has one), and records the result. Anything
 * unexpected ends the batch. Nothing is retried by itself, and nobody who has
 * a result for a send is sent that same thing again.
 */

const { renderMessage, leftovers, normalizePhone, formatPhone } = require('./contacts');

const CAPTION_LIMIT = 1024; // WhatsApp's limit for the words under a picture
const TEXT_LIMIT = 4096; //    plenty for a message with no picture

const EVITE = { id: 'evite', group: 'evite', label: 'Evite', picture: true };

function userError(message) {
  const e = new Error(message);
  e.forUser = true;
  return e;
}

function text(err) {
  if (!err) return 'unknown error';
  return String(err.message || err).split('\n')[0].slice(0, 300);
}

function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function who(c) {
  return c.name ? `${c.name} (${formatPhone(c.phone)})` : formatPhone(c.phone);
}

class Runner {
  constructor(deps) {
    this.wa = deps.wa;
    this.store = deps.store;
    this.getContacts = deps.getContacts; // () => the people this send goes to: [{ name, phone, display }]
    this.getEveryone = deps.getEveryone || deps.getContacts; // () => the whole list, for the name in a test
    this.getMessage = deps.getMessage; //   () => the message, with {name} still in it
    this.getImage = deps.getImage; //       () => { path } or { error }
    this.getSettings = deps.getSettings; // () => the pace settings
    // What is being sent: the evite, or a reminder. { id, group, label, picture, sample }
    this.getSend = deps.getSend || (() => EVITE);
    this.getExtras = deps.getExtras || (() => ({})); // () => { eventDate, rsvpBy } for the message
    this.getBlock = deps.getBlock || (() => ''); //     () => why this send cannot go out today, or ''
    // async () => whatever has to be brought up to date before a batch that starts by itself
    // (the latest RSVP replies, for a reminder). It never throws; getBlock says how it went.
    this.prepare = deps.prepare || (async () => {});
    this.timeScale = deps.timeScale || 1; // above 1 shortens every wait (practice runs and tests only)
    this.random = deps.random || Math.random;
    this.now = deps.now || Date.now;
    this.onChange = deps.onChange || (() => {});

    this.phase = 'idle'; // idle | sending | waiting | break | testing
    this.current = null; // { phone, name, step: 'checking' | 'sending' }
    this.batch = []; //     the phone numbers in the batch being sent
    this.until = 0; //      when the current wait ends
    this.stopRequested = false;
    this.keepGoing = false; // go on to the next batch without asking
    this.notice = null; //   { kind: 'done' | 'stopped' | 'test', text, at }
    this.nextAllowedAt = 0;
    this._wake = null;
  }

  busy() {
    return this.phase !== 'idle';
  }

  /** People this send goes to who have no result for it yet, in the order of the list. */
  queue() {
    const done = this.store.statuses(this.getSend().id);
    return this.getContacts().filter((c) => !done.has(c.phone));
  }

  nextBatch() {
    return this.queue().slice(0, this.getSettings().batchSize);
  }

  /**
   * Why nothing can be sent right now, or '' if all is well.
   * A test goes only to the numbers typed for it, so it does not wait for the
   * replies file or for the planned day.
   */
  whyNot(isTest) {
    if (this.store.damaged) return this.store.damaged;
    if (this.wa.status !== 'ready') return 'WhatsApp is not connected yet.';
    if (this.getSend().picture) {
      const image = this.getImage();
      if (image.error) return image.error;
    }
    if (!String(this.getMessage() || '').trim()) return 'The message is empty.';
    return isTest ? '' : this.getBlock() || '';
  }

  _render(template, c) {
    return renderMessage(template, c, this.getExtras());
  }

  /** Why this message cannot go to these people as it is written, or ''. */
  _problem(list, template) {
    const picture = this.getSend().picture;
    const limit = picture ? CAPTION_LIMIT : TEXT_LIMIT;
    for (const c of list) {
      const words = this._render(template, c);
      if (words.length > limit) {
        return picture
          ? `The message is too long to go under a picture (${words.length} characters for ${who(c)}; WhatsApp allows ${CAPTION_LIMIT}).`
          : `The message is too long (${words.length} characters for ${who(c)}; the sender allows ${TEXT_LIMIT}).`;
      }
      const left = leftovers(words);
      if (left.length) {
        return left[0].startsWith('[')
          ? `The message still has ${left[0]} in it. Replace it with the real words first.`
          : `The message has ${left[0]} in it, which the sender cannot fill in for ${who(c)}. Take it out or correct it.`;
      }
    }
    return '';
  }

  // ---- what the buttons call ----------------------------------------------

  /** Starts the batch that is on the screen. phones must be exactly that batch. */
  sendBatch(phones) {
    if (this.busy()) throw userError('The sender is already working.');
    const why = this.whyNot();
    if (why) throw userError(why);
    const wait = this.nextAllowedAt - this.now();
    if (wait > 0) throw userError(`The next batch can start in ${clock(wait)}.`);
    const list = this.nextBatch();
    if (!list.length) throw userError('There is nobody left to send to.');
    const same =
      Array.isArray(phones) && phones.length === list.length && phones.every((p, i) => p === list[i].phone);
    if (!same) throw userError('The list changed since this batch was shown. Look at the batch again, then send it.');
    const template = this.getMessage();
    const problem = this._problem(list, template);
    if (problem) throw userError(problem);

    this.stopRequested = false;
    this.notice = null;
    this.phase = 'sending';
    this.batch = list.map((c) => c.phone);
    this._run(list, template, this.getSend()).catch((e) => this._crashed(e));
  }

  /** Sends the message to one to three numbers as a test. Tests never count as sent. */
  sendTest(rawNumbers) {
    if (this.busy()) throw userError('The sender is already working.');
    const why = this.whyNot(true);
    if (why) throw userError(why);
    const settings = this.getSettings();
    const contacts = this.getContacts();
    const everyone = this.getEveryone();
    const send = this.getSend();
    const list = [];
    for (const raw of rawNumbers || []) {
      if (!String(raw).trim()) continue;
      const p = normalizePhone(raw, settings.defaultCountry);
      if (!p.ok) throw userError(`"${String(raw).trim()}": ${p.problem}.`);
      if (list.some((c) => c.phone === p.digits)) continue;
      const known = contacts.find((c) => c.phone === p.digits);
      const listed = known || everyone.find((c) => c.phone === p.digits);
      // A number that is not among the people this goes to is filled in with made-up details.
      list.push(
        Object.assign({}, send.sample || {}, known || {}, {
          phone: p.digits,
          name: listed ? listed.name : 'Test',
          display: formatPhone(p.digits),
        })
      );
    }
    if (!list.length) throw userError('Type a phone number for the test.');
    if (list.length > 3) throw userError('A test goes to three numbers at most.');
    const template = this.getMessage();
    const problem = this._problem(list, template);
    if (problem) throw userError(problem);

    this.stopRequested = false;
    this.notice = null;
    this.phase = 'testing';
    this.batch = list.map((c) => c.phone);
    this._runTest(list, template, send).catch((e) => this._crashed(e));
  }

  /** Stops after the message that is going out right now. */
  stop() {
    if (!this.busy()) return;
    this.stopRequested = true;
    if (this._wake) this._wake();
    this.onChange();
  }

  setKeepGoing(on) {
    this.keepGoing = !!on;
    if (!this.keepGoing && this.phase === 'break') this.stop();
    this.onChange();
  }

  /** Puts someone who has a result back on the list, to be tried again in a later batch. */
  clear(phone) {
    if (this.busy()) throw userError('Wait until the sender has stopped.');
    const send = this.getSend();
    const last = this.store.statuses(send.id).get(phone);
    if (!last) throw userError('That person is already waiting to be sent to.');
    this.store.addEvent(this._event(send, { phone, name: last.name || '', result: 'cleared', detail: 'Put back on the list by you' }));
    this.onChange();
  }

  /** A result, marked with the send it belongs to. The evite's results carry no mark, as before. */
  _event(send, event) {
    return send.id === 'evite' ? event : Object.assign({ send: send.id }, event);
  }

  /** For someone marked unsure: she looked at the chat and the evite is there. */
  markSent(phone) {
    if (this.busy()) throw userError('Wait until the sender has stopped.');
    const send = this.getSend();
    const last = this.store.statuses(send.id).get(phone);
    if (!last || (last.result !== 'unsure' && last.result !== 'started')) {
      throw userError('Only someone marked "Unsure" can be marked as sent.');
    }
    this.store.addEvent(this._event(send, { phone, name: last.name || '', result: 'sent', detail: 'Marked as sent by you' }));
    this.onChange();
  }

  /** Leaves someone out who has not been sent to yet. */
  skip(phone) {
    if (this.busy()) throw userError('Wait until the sender has stopped.');
    const send = this.getSend();
    if (this.store.statuses(send.id).has(phone)) throw userError('That person already has a result.');
    const c = this.getContacts().find((x) => x.phone === phone);
    if (!c) throw userError('That person is not on the list.');
    this.store.addEvent(this._event(send, { phone, name: c.name || '', result: 'skipped', detail: 'Left out by you' }));
    this.onChange();
  }

  view() {
    return {
      phase: this.phase,
      current: this.current,
      batch: this.batch,
      until: this.until,
      stopRequested: this.stopRequested,
      keepGoing: this.keepGoing,
      notice: this.notice,
      nextAllowedAt: this.nextAllowedAt,
    };
  }

  // ---- the work -----------------------------------------------------------

  _between(low, high) {
    return low + this.random() * (high - low);
  }

  /** Waits, but ends early when Stop is pressed. */
  _sleep(ms) {
    const real = Math.max(0, ms / this.timeScale);
    this.until = this.now() + real;
    this.onChange();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this._wake = null;
        this.until = 0;
        resolve();
      };
      const timer = setTimeout(done, real);
      this._wake = done;
    });
  }

  _idle(kind, message) {
    this.phase = 'idle';
    this.current = null;
    this.batch = [];
    this.until = 0;
    this.stopRequested = false;
    this.notice = { kind, text: message, at: this.now() };
    this.onChange();
  }

  _crashed(err) {
    this._idle('stopped', 'The sender stopped because of an error it did not expect: ' + text(err) + ' Nothing more was sent.');
  }

  async _run(list, template, send) {
    let total = { sent: 0, notOnWhatsApp: 0, skipped: 0 };
    for (;;) {
      const image = send.picture ? this.getImage().path : null;
      const out = await this._batch(list, template, image, send);
      total = {
        sent: total.sent + out.sent,
        notOnWhatsApp: total.notOnWhatsApp + out.notOnWhatsApp,
        skipped: total.skipped + out.skipped,
      };
      const settings = this.getSettings();
      // The fuller the batch, the longer the pause before the next one may start.
      const share = Math.min(1, out.sent / settings.batchSize);
      // In whole milliseconds: a pause shorter than the clock can measure (sped-up practice runs and tests) is no pause.
      this.nextAllowedAt = this.now() + Math.floor((settings.breakMinMin * 60000 * share) / this.timeScale);

      const summary = this._summary(total);
      if (out.stopReason) return this._idle('stopped', `${out.stopReason} ${summary}`);
      if (this.stopRequested) return this._idle('stopped', `Stopped by you. ${summary}`);
      if (this.getSend().id !== send.id) return this._idle('stopped', `Stopped: what is being sent was changed. ${summary}`);
      if (!this.nextBatch().length) return this._idle('done', `${summary} ${this._allDone(send)}`);
      if (!this.keepGoing) return this._idle('done', `Batch finished. ${summary}`);

      // Keep going: a longer break, then the next batch without asking.
      this.phase = 'break';
      this.current = null;
      this.batch = this.nextBatch().map((c) => c.phone);
      await this._sleep(this._between(settings.breakMinMin, settings.breakMaxMin) * 60000);
      if (this.stopRequested || !this.keepGoing) return this._idle('stopped', `Stopped by you before the next batch. ${summary}`);
      await this.prepare();
      if (this.stopRequested || !this.keepGoing) return this._idle('stopped', `Stopped by you before the next batch. ${summary}`);
      const why = this.whyNot();
      if (why) return this._idle('stopped', `${why} ${summary}`);
      if (this.getSend().id !== send.id) return this._idle('stopped', `Stopped: what is being sent was changed. ${summary}`);
      list = this.nextBatch();
      if (!list.length) return this._idle('done', `${summary} ${this._allDone(send)}`);
      template = this.getMessage();
      const problem = this._problem(list, template);
      if (problem) return this._idle('stopped', `${problem} ${summary}`);
      this.phase = 'sending';
      this.batch = list.map((c) => c.phone);
    }
  }

  _allDone(send) {
    return send.group === 'evite' ? 'Everyone on the list now has a result.' : 'Everyone this reminder goes to now has a result.';
  }

  _summary(t) {
    const parts = [`${t.sent} sent`];
    if (t.notOnWhatsApp) parts.push(`${t.notOnWhatsApp} not on WhatsApp`);
    if (t.skipped) parts.push(`${t.skipped} skipped`);
    return parts.join(', ') + '.';
  }

  async _batch(list, template, image, send) {
    const settings = this.getSettings();
    const out = { sent: 0, notOnWhatsApp: 0, skipped: 0, stopReason: '' };
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (this.stopRequested) break;
      if (this.wa.status !== 'ready') {
        out.stopReason = 'Stopped: WhatsApp is no longer connected.';
        break;
      }
      if (this.store.statuses(send.id).has(c.phone)) continue; // got a result some other way in the meantime
      this.phase = 'sending';
      const r = await this._deliver(c, this._render(template, c), image, false, send);
      if (r.result === 'sent') out.sent++;
      if (r.result === 'not_on_whatsapp') out.notOnWhatsApp++;
      if (r.result === 'skipped') out.skipped++;
      if (r.stopReason) {
        out.stopReason = r.stopReason;
        break;
      }
      const done = this.store.statuses(send.id);
      const more = list.slice(i + 1).some((x) => !done.has(x.phone));
      if (more && !this.stopRequested) {
        this.phase = 'waiting';
        this.current = null;
        const ms =
          r.result === 'sent'
            ? this._between(settings.gapMinSec, settings.gapMaxSec) * 1000
            : this._between(3, 6) * 1000;
        await this._sleep(ms);
      }
    }
    this.current = null;
    return out;
  }

  async _runTest(list, template, send) {
    const image = send.picture ? this.getImage().path : null;
    const lines = [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (this.stopRequested) break;
      if (this.wa.status !== 'ready') {
        lines.push('WhatsApp is no longer connected.');
        break;
      }
      const r = await this._deliver(c, this._render(template, c), image, true, send);
      if (r.result === 'sent') lines.push(`Test sent to ${c.display}.`);
      else if (r.result === 'not_on_whatsapp') lines.push(`${c.display} is not on WhatsApp.`);
      else if (r.result === 'skipped') lines.push(`${c.display} was skipped: WhatsApp has a different number for it.`);
      if (r.stopReason) {
        lines.push(r.stopReason);
        break;
      }
      if (i < list.length - 1 && !this.stopRequested) await this._sleep(this._between(4, 8) * 1000);
    }
    this._idle('test', lines.join(' ') || 'Test stopped.');
  }

  /**
   * One person: look the number up, check it, send, record.
   * image is the picture's path, or null for a message with no picture.
   * Returns { result } and, when the batch must end, { stopReason }.
   */
  async _deliver(c, caption, image, isTest, send) {
    const what = send.group === 'evite' ? 'evite' : 'reminder';
    const base = this._event(send, { phone: c.phone, name: c.name || '' });
    const record = (result, detail, extra, keep) =>
      this.store.addEvent(
        Object.assign({}, base, { result: (isTest ? 'test_' : '') + result, detail: detail || '' }, extra || {}),
        keep
      );
    const cannotSave = (e, sentAlready) => ({
      result: sentAlready ? 'sent' : 'failed',
      stopReason:
        `Stopped: ${text(e)}. ` +
        (sentAlready
          ? `The ${what} DID go to ${who(c)}, but that could not be written down. Do not close the sender; fix the folder problem first.`
          : `Nothing was sent to ${who(c)}.`),
    });

    this.current = { phone: c.phone, name: c.name || '', step: 'checking' };
    this.onChange();

    // 1. Is this number on WhatsApp?
    let found;
    try {
      found = await this.wa.lookup(c.phone);
    } catch (e) {
      try {
        record('failed', 'Could not check this number with WhatsApp: ' + text(e));
      } catch (saveError) {
        return cannotSave(saveError, false);
      }
      return { result: 'failed', stopReason: `Stopped: WhatsApp could not check the number for ${who(c)} (${text(e)}). Nothing was sent to them.` };
    }

    try {
      if (!found) {
        record('not_on_whatsapp');
        return { result: 'not_on_whatsapp' };
      }
      // 2. Is WhatsApp's number the number on the list?
      if (found.digits !== c.phone) {
        record('skipped', `WhatsApp has this number as ${formatPhone(found.digits)}, not the number on your list, so nothing was sent`);
        return { result: 'skipped' };
      }
      // Written down before sending: if the computer dies mid-send, this person is not sent the same thing again later.
      if (!isTest) record('started');
    } catch (saveError) {
      return cannotSave(saveError, false);
    }

    // 3. Send the message, with the picture when there is one.
    this.current = { phone: c.phone, name: c.name || '', step: 'sending' };
    this.onChange();
    let sent;
    let problem = '';
    try {
      sent = await this.wa.send(found.id, image, caption);
      // WhatsApp may answer with its own internal id for the chat (it ends in @lid), which is fine.
      // A different phone number is not.
      if (sent && /@c\.us$/.test(sent.to || '') && sent.to !== found.id) {
        problem = 'WhatsApp reported a different chat than the one asked for';
      }
    } catch (e) {
      problem = text(e);
    }

    // 4. Record what happened.
    try {
      if (problem) {
        record('unsure', `The send did not finish cleanly (${problem}). Check the chat in WhatsApp`, null, true);
        return {
          result: 'unsure',
          stopReason: `Stopped: the send to ${who(c)} did not finish cleanly (${problem}). Check that chat in WhatsApp to see whether the ${what} is there.`,
        };
      }
      record('sent', sent.ack === 0 ? 'Handed to WhatsApp, which had not confirmed it yet' : '', { messageId: sent.messageId || '' }, true);
      return { result: 'sent' };
    } catch (saveError) {
      return cannotSave(saveError, !problem);
    }
  }
}

module.exports = { Runner, CAPTION_LIMIT, TEXT_LIMIT, clock };
