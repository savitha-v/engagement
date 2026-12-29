'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, cleanSettings } = require('../lib/store');
const { Runner } = require('../lib/runner');
const { parseContacts } = require('../lib/contacts');

const TEMPLATE = 'Dear {name},\n\nPlease join us.';

function setup(listText, opts) {
  const o = opts || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-test-'));
  const store = o.store || new Store(dir);
  const state = { contacts: parseContacts(listText).contacts, message: o.message || TEMPLATE, settings: cleanSettings(o.settings) };
  const wa = {
    status: 'ready',
    sent: [],
    lookups: [],
    async lookup(d) {
      this.lookups.push(d);
      if (o.lookup) {
        const r = await o.lookup(d);
        if (r !== undefined) return r;
      }
      return { id: d + '@c.us', digits: d };
    },
    async send(id, image, caption) {
      if (o.send) {
        const r = await o.send(id, this);
        if (r !== undefined) return r;
      }
      this.sent.push({ id, image, caption });
      return { messageId: 'm' + this.sent.length, to: id, ack: 1 };
    },
  };
  const runner = new Runner(
    Object.assign(
      {
        wa,
        store,
        getContacts: () => state.contacts,
        getMessage: () => state.message,
        getImage: () => ({ path: '/tmp/evite.jpg' }),
        getSettings: () => state.settings,
        timeScale: 1e7, // every wait is over at once
      },
      o.deps || {}
    )
  );
  return { dir, store, wa, runner, state };
}

async function idle(runner) {
  for (let i = 0; i < 2000 && runner.busy(); i++) await new Promise((r) => setTimeout(r, 2));
  assert.equal(runner.busy(), false, 'the runner should have stopped');
}

const phones = (runner) => runner.nextBatch().map((c) => c.phone);
const results = (store) => [...store.statuses().values()].map((e) => `${e.name}:${e.result}`);
const FIVE = 'Name,Phone\nAsha,2565550101\nBala,2565550102\nChitra,2565550103\nDev,2565550104\nEsha,2565550105\n';

test('a batch: everyone gets the picture with their own name, and the log shows it', async () => {
  const t = setup('Name,Phone\nAsha Rao,2565550101\nBala Iyer,2565550102\nChitra Nair,+91 98765 43210\n');
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.id), ['12565550101@c.us', '12565550102@c.us', '919876543210@c.us']);
  assert.equal(t.wa.sent[0].caption, 'Dear Asha Rao,\n\nPlease join us.');
  assert.equal(t.wa.sent[0].image, '/tmp/evite.jpg');
  assert.deepEqual(results(t.store), ['Asha Rao:sent', 'Bala Iyer:sent', 'Chitra Nair:sent']);
  assert.equal(t.runner.notice.kind, 'done');
  assert.match(t.runner.notice.text, /3 sent.*Everyone on the list now has a result/);
  const log = fs.readFileSync(t.store.files.log, 'utf8');
  assert.match(log, /When,Name,Phone,Message,Result,Details/);
  assert.equal((log.match(/,Evite,Sent,/g) || []).length, 3);
  assert.match(log, /Asha Rao,\+1 \(256\) 555-0101,Evite,Sent/);
  assert.throws(() => t.runner.sendBatch([]), /nobody left/);
});

test('nobody is sent to twice, even after the sender is closed and opened again', async () => {
  const t = setup(FIVE, { settings: { batchSize: 2 } });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.id), ['12565550101@c.us', '12565550102@c.us']);

  // A new sender on the same folder remembers.
  const again = setup(FIVE, { settings: { batchSize: 2 }, store: new Store(t.dir) });
  assert.deepEqual(phones(again.runner), ['12565550103', '12565550104']);
  again.runner.sendBatch(phones(again.runner));
  await idle(again.runner);
  assert.deepEqual(again.wa.sent.map((m) => m.id), ['12565550103@c.us', '12565550104@c.us']);
});

test('only the batch that was shown can be sent', async () => {
  const t = setup(FIVE, { settings: { batchSize: 2 } });
  assert.throws(() => t.runner.sendBatch(['12565550101', '12565550103']), /list changed/);
  assert.throws(() => t.runner.sendBatch(['12565550101']), /list changed/);
  assert.equal(t.wa.sent.length, 0);
});

test('a pause is enforced between batches', async () => {
  const t = setup(FIVE, { settings: { batchSize: 2, breakMinMin: 5 } });
  t.runner.timeScale = 1e7;
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  t.runner.nextAllowedAt = Date.now() + 60000;
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /next batch can start in 1:00|0:59/);
  t.runner.nextAllowedAt = 0;
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 4);
});

test('someone who is not on WhatsApp is recorded, and the batch goes on', async () => {
  const t = setup(FIVE, { lookup: (d) => (d === '12565550102' ? null : undefined) });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 4);
  assert.equal(t.store.statuses().get('12565550102').result, 'not_on_whatsapp');
  assert.match(t.runner.notice.text, /4 sent, 1 not on WhatsApp/);
  assert.match(fs.readFileSync(t.store.files.log, 'utf8'), /Bala,\+1 \(256\) 555-0102,Evite,Not on WhatsApp/);
});

test('if WhatsApp has a different number for someone, they are skipped, not sent to', async () => {
  const t = setup(FIVE, { lookup: (d) => (d === '12565550103' ? { id: '12565550999@c.us', digits: '12565550999' } : undefined) });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.some((m) => m.id.startsWith('12565550999')), false);
  assert.equal(t.wa.sent.length, 4);
  const e = t.store.statuses().get('12565550103');
  assert.equal(e.result, 'skipped');
  assert.match(e.detail, /\+1 \(256\) 555-0999/);
});

test('if a number cannot be checked, the batch stops and the rest are left untouched', async () => {
  const t = setup(FIVE, {
    lookup: (d) => {
      if (d === '12565550103') throw new Error('WhatsApp did not answer in time');
    },
  });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.id), ['12565550101@c.us', '12565550102@c.us']);
  assert.deepEqual(t.wa.lookups, ['12565550101', '12565550102', '12565550103']);
  assert.deepEqual(results(t.store), ['Asha:sent', 'Bala:sent', 'Chitra:failed']);
  assert.equal(t.runner.notice.kind, 'stopped');
  assert.match(t.runner.notice.text, /could not check the number for Chitra.*Nothing was sent to them/);
  // Not retried by itself: Chitra is out of the queue until she is put back by hand.
  assert.deepEqual(phones(t.runner), ['12565550104', '12565550105']);
  t.runner.clear('12565550103');
  assert.deepEqual(phones(t.runner), ['12565550103', '12565550104', '12565550105']);
});

test('if a send does not finish cleanly, the batch stops and that person is marked unsure, never resent', async () => {
  const t = setup(FIVE, {
    send: (id) => {
      if (id.startsWith('12565550102')) throw new Error('WhatsApp did not confirm the message in time');
    },
  });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.id), ['12565550101@c.us']);
  assert.deepEqual(results(t.store), ['Asha:sent', 'Bala:unsure']);
  assert.match(t.runner.notice.text, /send to Bala.*did not finish cleanly.*Check that chat/);
  assert.deepEqual(phones(t.runner), ['12565550103', '12565550104', '12565550105']);
  // She looks at the chat and the evite is there.
  t.runner.markSent('12565550102');
  assert.equal(t.store.statuses().get('12565550102').result, 'sent');
  assert.throws(() => t.runner.markSent('12565550101'), /Only someone marked "Unsure"/);
});

test('if WhatsApp reports another chat than the one asked for, the batch stops', async () => {
  const t = setup(FIVE, { send: (id) => (id.startsWith('12565550101') ? { messageId: 'x', to: '19990000000@c.us', ack: 1 } : undefined) });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(results(t.store), ['Asha:unsure']);
  assert.match(t.runner.notice.text, /different chat/);
});

test('WhatsApp answering with its own internal chat id still counts as sent', async () => {
  const t = setup(FIVE, { send: () => ({ messageId: 'x', to: '98765432101234@lid', ack: 1 }) });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(results(t.store), ['Asha:sent', 'Bala:sent', 'Chitra:sent', 'Dev:sent', 'Esha:sent']);
});

test('if the computer dies mid-send, that person is not sent a second evite later', async () => {
  const t = setup(FIVE);
  t.store.addEvent({ phone: '12565550101', name: 'Asha', result: 'started', detail: '' });
  const again = setup(FIVE, { store: new Store(t.dir) });
  assert.deepEqual(phones(again.runner), ['12565550102', '12565550103', '12565550104', '12565550105']);
  assert.match(fs.readFileSync(again.store.files.log, 'utf8'), /Asha,.*Started, no result recorded/);
});

test('Stop ends the batch after the message that is going out', async () => {
  let t;
  t = setup(FIVE, {
    send: (id) => {
      if (id.startsWith('12565550102')) t.runner.stop();
    },
  });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.id), ['12565550101@c.us', '12565550102@c.us']);
  assert.match(t.runner.notice.text, /Stopped by you. 2 sent/);
  assert.deepEqual(phones(t.runner), ['12565550103', '12565550104', '12565550105']);
});

test('a test goes only to the numbers typed, and never counts as sent', async () => {
  const t = setup(FIVE);
  t.runner.sendTest(['256-555-0100', '(256) 555-0101']);
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.id), ['12565550100@c.us', '12565550101@c.us']);
  assert.equal(t.wa.sent[0].caption, 'Dear Test,\n\nPlease join us.');
  assert.equal(t.wa.sent[1].caption, 'Dear Asha,\n\nPlease join us.');
  assert.equal(t.store.statuses().size, 0);
  assert.equal(phones(t.runner).length, 5);
  assert.match(t.runner.notice.text, /Test sent to \+1 \(256\) 555-0100\. Test sent to \+1 \(256\) 555-0101\./);
  assert.match(fs.readFileSync(t.store.files.log, 'utf8'), /Test sent/);
  assert.throws(() => t.runner.sendTest(['555-0100']), /Too short/);
  assert.throws(() => t.runner.sendTest([]), /Type a phone number/);
  assert.throws(() => t.runner.sendTest(['2565550101', '2565550102', '2565550103', '2565550104']), /three numbers at most/);
});

test('with "keep going" on, batches follow each other until everyone has a result', async () => {
  const t = setup(FIVE, { settings: { batchSize: 2 } });
  t.runner.setKeepGoing(true);
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 5);
  assert.match(t.runner.notice.text, /5 sent.*Everyone on the list now has a result/);
});

test('nothing is sent when WhatsApp is not connected, the message is empty, or the message is too long', () => {
  const t = setup(FIVE);
  t.wa.status = 'scan';
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /not connected/);
  t.wa.status = 'ready';
  t.state.message = '   ';
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /message is empty/);
  t.state.message = 'x'.repeat(1100);
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /too long/);
  assert.equal(t.wa.sent.length, 0);
});

test('a damaged memory file blocks sending instead of starting over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-test-'));
  fs.writeFileSync(path.join(dir, 'sender-memory.json'), '{"events": [ oops');
  const store = new Store(dir);
  assert.match(store.damaged, /could not be read/);
  const t = setup(FIVE, { store });
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /could not be read/);
  assert.equal(fs.readFileSync(path.join(dir, 'sender-memory.json'), 'utf8'), '{"events": [ oops');
});

test('if a result cannot be saved after a send, the batch stops and this session still remembers', async () => {
  const t = setup(FIVE);
  const realWrite = t.store._writeAtomic.bind(t.store);
  let block = false;
  t.store._writeAtomic = (file, text) => {
    if (block && file === t.store.files.memory) throw new Error('disk full');
    return realWrite(file, text);
  };
  t.wa.send = async function (id) {
    block = true;
    this.sent.push({ id });
    return { messageId: 'm', to: id, ack: 1 };
  };
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 1);
  assert.match(t.runner.notice.text, /DID go to Asha/);
  assert.equal(t.store.statuses().get('12565550101').result, 'sent');
  assert.deepEqual(phones(t.runner), ['12565550102', '12565550103', '12565550104', '12565550105']);
});

test('she can leave someone out before sending', async () => {
  const t = setup(FIVE);
  t.runner.skip('12565550101');
  assert.deepEqual(phones(t.runner).slice(0, 1), ['12565550102']);
  assert.throws(() => t.runner.skip('12565550101'), /already has a result/);
  assert.throws(() => t.runner.skip('19999999999'), /not on the list/);
});

test('the log guards cells that a spreadsheet would read as formulas', async () => {
  const t = setup('Name,Phone\n"=HYPERLINK(""http://x"")",2565550101\n');
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.match(fs.readFileSync(t.store.files.log, 'utf8'), /"'=HYPERLINK\(""http:\/\/x""\)"/);
});

// ---- reminders ---------------------------------------------------------------

const YES_1 = { id: 'yes-1', group: 'yes', label: 'Yes reminder 1', picture: false, sample: { rsvp: { adults: 2, children: 1 } } };
const RSVP_1 = { id: 'rsvp-1', group: 'rsvp', label: 'RSVP reminder 1', picture: true, sample: {} };
const EXTRAS = { eventDate: 'Sunday, April 11, 2027', rsvpBy: 'March 28, 2027' };

test('a reminder for a guest who said yes: no picture, their own party, and its own record', async () => {
  let send = YES_1;
  const t = setup(FIVE, {
    message: 'Dear {name},\n\nWe cannot wait to see {party} on {event_date}. Your RSVP is for {count}.',
    deps: { getSend: () => send, getExtras: () => EXTRAS },
  });
  t.state.contacts = t.state.contacts.slice(0, 2).map((c, i) => Object.assign({}, c, { rsvp: i ? { adults: 1, children: 0 } : { adults: 2, children: 1 } }));
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 2);
  assert.equal(t.wa.sent[0].image, null, 'a reminder for guests who said yes goes without the picture');
  assert.equal(t.wa.sent[0].caption, 'Dear Asha,\n\nWe cannot wait to see you and your 2 guests on Sunday, April 11, 2027. Your RSVP is for 2 adults and 1 child.');
  assert.equal(t.wa.sent[1].caption, 'Dear Bala,\n\nWe cannot wait to see you on Sunday, April 11, 2027. Your RSVP is for 1 adult.');
  assert.match(t.runner.notice.text, /2 sent.*Everyone this reminder goes to now has a result/);

  // The reminder has its own record: it does not count as the evite, or as another reminder.
  assert.equal(t.store.statuses('yes-1').size, 2);
  assert.equal(t.store.statuses('evite').size, 0);
  assert.equal(t.store.statuses('yes-2').size, 0);
  assert.match(fs.readFileSync(t.store.files.log, 'utf8'), /Asha,\+1 \(256\) 555-0101,Yes reminder 1,Sent/);

  // Nobody gets the same reminder twice, but the next reminder is still theirs to get.
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /nobody left/);
  send = Object.assign({}, YES_1, { id: 'yes-2', label: 'Yes reminder 2' });
  assert.equal(phones(t.runner).length, 2);
});

test('a reminder to RSVP goes with the picture when that is switched on, and is kept apart from the evite', async () => {
  const t = setup(FIVE, { message: 'Dear {name},\n\nPlease reply by {rsvp_by}.', deps: { getSend: () => RSVP_1, getExtras: () => EXTRAS } });
  // The evite went out earlier; that must not stop the reminder.
  for (const c of t.state.contacts) t.store.addEvent({ phone: c.phone, name: c.name, result: 'sent' });
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 5);
  assert.equal(t.wa.sent[0].image, '/tmp/evite.jpg');
  assert.equal(t.wa.sent[0].caption, 'Dear Asha,\n\nPlease reply by March 28, 2027.');
  assert.equal(t.store.statuses('rsvp-1').get('12565550101').send, 'rsvp-1');
  assert.equal(t.store.statuses('evite').get('12565550101').send, undefined, 'the evite keeps its plain record');
});

test('a reminder waits for its reason to clear, but a test of it does not', async () => {
  let block = 'Choose the replies file first, so the sender knows who has replied.';
  const t = setup(FIVE, { message: 'Dear {name}, see you on {event_date}.', deps: { getSend: () => RSVP_1, getExtras: () => EXTRAS, getBlock: () => block } });
  assert.equal(t.runner.whyNot(), block);
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /Choose the replies file first/);
  assert.equal(t.runner.whyNot(true), '');
  t.runner.sendTest(['256-555-0100']);
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 1);
  assert.equal(t.store.statuses('rsvp-1').size, 0, 'a test never counts as sent');
  assert.equal(t.store.tests('rsvp-1').length, 1);
  assert.equal(t.store.tests('evite').length, 0);
  block = '';
  t.runner.sendBatch(phones(t.runner));
  await idle(t.runner);
  assert.equal(t.wa.sent.length, 6);
});

test('a message with words the sender cannot fill in, or a note in square brackets, is not sent', async () => {
  const t = setup(FIVE, { message: 'Dear {name}, we will see {party} at [venue].', deps: { getSend: () => RSVP_1, getExtras: () => EXTRAS } });
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /has \{party\} in it, which the sender cannot fill in for Asha/);
  t.state.message = 'Dear {name}, we will see you at [venue].';
  assert.throws(() => t.runner.sendBatch(phones(t.runner)), /still has \[venue\] in it/);
  assert.throws(() => t.runner.sendTest(['256-555-0100']), /still has \[venue\] in it/);
  t.state.message = 'Dear {name}, reply by {rsvp_by}.';
  const noDates = setup(FIVE, { message: t.state.message, deps: { getSend: () => RSVP_1, getExtras: () => ({ eventDate: '', rsvpBy: '' }) } });
  assert.throws(() => noDates.runner.sendBatch(phones(noDates.runner)), /\{rsvp_by\}/);
  assert.equal(t.wa.sent.length + noDates.wa.sent.length, 0);
});

test('a test of a reminder: a made-up party for a stranger, the real name for someone on the list', async () => {
  const everyone = parseContacts(FIVE).contacts;
  const t = setup(FIVE, {
    message: 'Dear {name}, we cannot wait to see {party}.',
    deps: { getSend: () => YES_1, getExtras: () => EXTRAS, getEveryone: () => everyone },
  });
  // Only Asha said yes; Bala is on the list but has not replied.
  t.state.contacts = [Object.assign({}, everyone[0], { rsvp: { adults: 1, children: 0 } })];
  t.runner.sendTest(['256-555-0101', '256-555-0102', '256-555-0177']);
  await idle(t.runner);
  assert.deepEqual(t.wa.sent.map((m) => m.caption), [
    'Dear Asha, we cannot wait to see you.',
    'Dear Bala, we cannot wait to see you and your 2 guests.',
    'Dear Test, we cannot wait to see you and your 2 guests.',
  ]);
  assert.equal(t.store.statuses('yes-1').size, 0);
});

test('a text with no picture may be longer than a caption, up to its own limit', async () => {
  const long = 'Dear {name},\n' + 'x'.repeat(1500);
  const text = setup(FIVE, { message: long, deps: { getSend: () => YES_1 } });
  text.state.contacts = text.state.contacts.slice(0, 1).map((c) => Object.assign({}, c, { rsvp: { adults: 1, children: 0 } }));
  text.runner.sendBatch(phones(text.runner));
  await idle(text.runner);
  assert.equal(text.wa.sent.length, 1);
  const picture = setup(FIVE, { message: long, deps: { getSend: () => RSVP_1 } });
  assert.throws(() => picture.runner.sendBatch(phones(picture.runner)), /too long to go under a picture/);
  const huge = setup(FIVE, { message: 'x'.repeat(5000), deps: { getSend: () => YES_1 } });
  assert.throws(() => huge.runner.sendBatch(phones(huge.runner)), /too long \(5000 characters/);
});

test('results from before there were reminders still count as the evite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-test-'));
  fs.writeFileSync(
    path.join(dir, 'sender-memory.json'),
    JSON.stringify({ version: 1, events: [{ at: '2027-01-05T15:00:00.000Z', phone: '12565550101', name: 'Asha', result: 'sent', detail: '' }] })
  );
  const t = setup(FIVE, { store: new Store(dir) });
  assert.deepEqual(phones(t.runner).slice(0, 1), ['12565550102']);
  assert.equal(t.store.statuses('evite').size, 1);
  assert.equal(t.store.statuses('rsvp-1').size, 0);
  assert.match(t.store.logRows()[1].join('|'), /Asha\|\+1 \(256\) 555-0101\|Evite\|Sent/);
});
