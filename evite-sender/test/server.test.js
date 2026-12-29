'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const dates = require('../lib/dates');

/*
 * The whole sender in practice mode (a stand-in for WhatsApp, so nothing is
 * sent to anyone), driven the way its page drives it. Everyone is made up.
 */

const LIST =
  'Name,Phone\nAsha Rao,(256) 555-0101\nBala Iyer,256-555-0102\nChitra Nair,+91 98765 43210\nDev Menon,2565550104\n' +
  'Esha Pillai,2565550105\nFarid Khan,2565550106\nHari Das,2565550107\nNo WhatsApp,2565550199\n';
const TITLES = 'Timestamp,Full name,Mobile phone,Will you join us?,Adults in party,Children (under 12),Food allergies,Note for the couple';
const REPLIES =
  TITLES +
  '\n3/1/2027 10:00:00,Asha Rao,256-555-0101,Joyfully accepts,2,1,,\n3/2/2027 9:30:00,Bala Iyer,2565550102,Regretfully declines,,,,\n' +
  '3/3/2027 8:00:00,Chitra Nair,9876543210,Joyfully accepts,1,0,,\n3/5/2027 8:00:00,Gita Varma,256-555-0170,Joyfully accepts,2,0,,\n';

const day = (offset) => dates.today(Date.now() + offset * 86400000);
function datesFile(change) {
  const d = Object.assign(
    {
      EVENT_DAY: day(30),
      RSVP_LAST_DAY: day(20),
      YES_REMINDER_1: day(5),
      YES_REMINDER_2: day(-1),
      YES_REMINDER_3: day(28),
      RSVP_REMINDER_1: day(10),
      RSVP_REMINDER_2: day(0),
      RSVP_REMINDER_3: day(18),
    },
    change || {}
  );
  return Object.keys(d).map((k) => `${k} = ${d[k]}`).join('\r\n') + '\r\n';
}

function request(port, method, pathname, token, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { host: `127.0.0.1:${port}` };
    if (token) headers['x-evite-sender'] = token;
    if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) });
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function startSender(folder) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--practice', '--no-open', '--port', '0', '--folder', folder], {
    env: Object.assign({}, process.env, { EVITE_SENDER_SPEED: '400' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  let port = 0;
  for (let i = 0; i < 400 && !port; i++) {
    await new Promise((r) => setTimeout(r, 25));
    port = Number((/127\.0\.0\.1:(\d+)\//.exec(out) || [])[1]) || 0;
  }
  assert.ok(port, 'the sender should say where its page is:\n' + out);
  const page = await request(port, 'GET', '/');
  const token = (/var KEY = '([0-9a-f]+)'/.exec(page.text) || [])[1];
  assert.ok(token, 'the page carries its key');
  const api = async (name, body) => {
    const r = await request(port, body === undefined ? 'GET' : 'POST', '/api/' + name, token, body);
    const json = JSON.parse(r.text);
    if (r.status !== 200) throw new Error(json.error || 'status ' + r.status);
    return body === undefined ? json : json.state;
  };
  const until = async (check, what) => {
    for (let i = 0; i < 600; i++) {
      const s = await api('state');
      if (check(s)) return s;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail('timed out waiting for ' + what);
  };
  // The pause the sender keeps between batches (very short here, because practice mode is sped up).
  const rested = () => until((x) => x.run.phase === 'idle' && x.run.nextAllowedAt <= Date.now(), 'the pause between batches');
  return { child, port, token, page: page.text, api, until, rested, stop: () => new Promise((r) => (child.once('exit', r), child.kill())) };
}

const sendOf = (s, id) => s.sends.find((x) => x.id === id);
const names = (s) => s.people.map((p) => p.name);

test('the whole round: the evite, the replies, and each kind of reminder', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), datesFile());
  const sender = await startSender(folder);
  const { api, until, rested } = sender;
  try {
    let s = await until((x) => x.whatsapp.status === 'ready', 'WhatsApp');
    assert.equal(s.practice, true);
    assert.deepEqual(s.sends.map((x) => x.id), ['evite', 'rsvp-1', 'rsvp-2', 'rsvp-3', 'yes-1', 'yes-2', 'yes-3']);
    assert.equal(s.send.id, 'evite');
    assert.deepEqual(s.dates.problems, []);

    // ---- the evite, as before
    s = await api('list', { text: LIST });
    assert.equal(s.list.count, 8);
    assert.equal(sendOf(s, 'evite').people, 8);
    assert.equal(sendOf(s, 'rsvp-1').needsReplies, true);
    assert.equal(sendOf(s, 'rsvp-1').people, 0);
    assert.match(s.message.preview, /^Dear Asha Rao,/);
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone) });
    s = await until((x) => x.run.phase === 'idle', 'the evite batch');
    assert.match(s.run.notice.text, /7 sent, 1 not on WhatsApp/);
    assert.deepEqual([sendOf(s, 'evite').sent, sendOf(s, 'evite').waiting], [7, 0]);

    // ---- a reminder needs the replies file; a test of it does not
    s = await api('choose-send', { id: 'rsvp-1' });
    assert.equal(s.send.id, 'rsvp-1');
    assert.equal(s.send.picture, true);
    assert.deepEqual(s.people, []);
    assert.match(s.run.whyNot, /Choose the replies file first/);
    assert.equal(s.run.whyNotTest, '');
    assert.match(s.message.preview, /^Dear Asha,\n\nWe hope you received our invitation/, 'with nobody to show yet, a made-up guest is shown');

    // ---- the wrong file in the wrong place is refused, and nothing changes
    await assert.rejects(() => api('list', { text: REPLIES }), /looks like the RSVP replies sheet/);
    await assert.rejects(() => api('replies', { text: LIST }), /does not look like the RSVP replies sheet/);
    assert.equal((await api('state')).list.count, 8);

    // ---- the replies
    s = await api('replies', { text: REPLIES, modified: Date.now() - 3600 * 1000 });
    assert.equal(s.replies.loaded, true);
    assert.equal(s.replies.stale, false);
    assert.equal(s.replies.age, 'less than a minute');
    assert.equal(s.replies.oldWhenChosen, '');
    assert.deepEqual(s.replies.counts, { rows: 4, yes: 3, no: 1, unclear: 0, onList: 3, repeated: 0 });
    assert.deepEqual(s.replies.unmatched.map((u) => [u.name, u.reply]), [['Gita Varma', 'Yes, 2 adults']]);
    assert.equal(s.run.whyNot, '');

    // Guests with no reply, whom the evite reached. Not the ones who replied, and not the one without WhatsApp.
    assert.deepEqual(names(s), ['Dev Menon', 'Esha Pillai', 'Farid Khan', 'Hari Das']);
    assert.equal(s.send.leftOut, '2 said yes, 1 declined, 1 is not on WhatsApp');
    assert.deepEqual(s.people.map((p) => p.reply), ['No reply yet', 'No reply yet', 'No reply yet', 'No reply yet']);
    assert.match(s.message.preview, /^Dear Dev Menon,/);
    assert.match(s.message.preview, new RegExp('on ' + dates.longDate(day(30), true).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ', at 9:00 in the morning'));
    assert.match(s.message.preview, new RegExp('replies by ' + dates.longDate(day(20))));

    // ---- before its planned day, a reminder goes only when she confirms that day
    assert.deepEqual([s.send.state, s.send.away, s.send.plannedDay], ['future', 10, day(10)]);
    const batch = s.run.nextBatch.map((p) => p.phone);
    await rested(); // the pause between batches holds for reminders too
    await assert.rejects(() => api('send', { phones: batch }), /planned for .*has not come yet/);
    await assert.rejects(() => api('send', { phones: batch, early: day(9) }), /has not come yet/);
    assert.equal((await api('state')).run.phase, 'idle');
    await api('send', { phones: batch, early: day(10) });
    s = await until((x) => x.run.phase === 'idle', 'the first reminder to RSVP');
    assert.match(s.run.notice.text, /4 sent\. Everyone this reminder goes to now has a result/);
    assert.deepEqual([sendOf(s, 'rsvp-1').sent, sendOf(s, 'rsvp-1').waiting], [4, 0]);
    assert.deepEqual([sendOf(s, 'rsvp-2').sent, sendOf(s, 'rsvp-2').waiting], [0, 4], 'the second reminder is still theirs to get');
    assert.deepEqual([sendOf(s, 'evite').sent, sendOf(s, 'evite').waiting], [7, 0]);

    // ---- on its planned day, no extra question
    s = await api('choose-send', { id: 'rsvp-2' });
    assert.equal(s.send.state, 'today');
    await api('skip', { phone: s.people[0].phone }); // she leaves Dev out by hand
    s = await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone) });
    s = await until((x) => x.run.phase === 'idle', 'the second reminder to RSVP');
    assert.match(s.run.notice.text, /3 sent/);

    // ---- guests who said yes
    s = await api('choose-send', { id: 'yes-1' });
    assert.deepEqual(names(s), ['Asha Rao', 'Chitra Nair']);
    assert.deepEqual(s.people.map((p) => p.reply), ['Yes, 2 adults and 1 child', 'Yes, 1 adult']);
    assert.equal(s.send.picture, false);
    assert.equal(s.message.limit, 4096);
    assert.match(s.message.preview, /^\*RSVP confirmed\*\n\nDear Asha Rao,\n\nThank you for your reply\. Your RSVP for 2 adults and 1 child is confirmed/);
    assert.deepEqual(s.message.leftovers, []);
    assert.equal(s.send.leftOut, '1 declined, 5 have not replied');
    s = await api('picture', { on: true });
    assert.deepEqual([s.send.picture, s.message.limit], [true, 1024]);
    s = await api('picture', { on: false });
    assert.equal(s.send.picture, false);
    await api('test', { numbers: '256-555-0100' });
    s = await until((x) => x.run.phase === 'idle', 'a test');
    assert.match(s.run.notice.text, /Test sent to \+1 \(256\) 555-0100/);
    assert.equal(s.tests.length, 1);
    s = await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), early: s.send.plannedDay });
    s = await until((x) => x.run.phase === 'idle', 'the first yes reminder');
    assert.deepEqual([sendOf(s, 'yes-1').sent, sendOf(s, 'yes-1').waiting], [2, 0]);

    // ---- each message is her own to change, and is kept apart from the others
    await api('message', { send: 'yes-2', text: 'Dear {name}, see {party} soon at [venue].' });
    assert.equal(fs.readFileSync(path.join(folder, 'message-yes-2.txt'), 'utf8'), 'Dear {name}, see {party} soon at [venue].');
    assert.equal(fs.existsSync(path.join(folder, 'message-yes-1.txt')), false);
    s = await api('choose-send', { id: 'yes-2' });
    assert.equal(s.message.preview, 'Dear Asha Rao, see you and your 2 guests soon at [venue].');
    assert.deepEqual(s.message.leftovers, ['[venue]']);
    assert.equal(s.send.state, 'past');
    await rested();
    await assert.rejects(() => api('send', { phones: s.run.nextBatch.map((p) => p.phone) }), /still has \[venue\] in it/);

    // ---- the log names each message
    const log = fs.readFileSync(path.join(folder, 'send-log.csv'), 'utf8');
    assert.match(log, /When,Name,Phone,Message,Result,Details/);
    assert.equal((log.match(/,Evite,Sent,/g) || []).length, 7);
    assert.equal((log.match(/,RSVP reminder 1,Sent,/g) || []).length, 4);
    assert.equal((log.match(/,RSVP reminder 2,Sent,/g) || []).length, 3);
    assert.match(log, /Dev Menon,\+1 \(256\) 555-0104,RSVP reminder 2,Skipped,Left out by you/);
    assert.equal((log.match(/,Yes reminder 1,Sent,/g) || []).length, 2);
    assert.match(log, /,Yes reminder 1,Test sent,/);
    assert.doesNotMatch(log, /Bala Iyer,[^\n]*reminder/, 'the guest who declined got no reminder');
    assert.doesNotMatch(log, /No WhatsApp,[^\n]*reminder/);

    // ---- old replies are not trusted
    const old = new Date(Date.now() - 13 * 3600 * 1000);
    fs.utimesSync(path.join(folder, 'replies.csv'), old, old);
    s = await until((x) => x.replies.stale, 'the replies to count as old');
    assert.match(s.run.whyNot, /replies file was chosen 13 hours ago/);
    assert.equal(s.run.whyNotTest, '');
    // An old download chosen today is let through, with a warning for her to read.
    s = await api('replies', { text: REPLIES + '3/6/2027 8:00:00,Esha Pillai,2565550105,Joyfully accepts,2,2,,\n', modified: Date.now() - 3 * 86400000 });
    assert.equal(s.replies.stale, false);
    assert.equal(s.replies.oldWhenChosen, '3 days');
    await api('message', { send: 'yes-2', text: 'Dear {name}, see {party} soon.' });
    s = await api('state');
    assert.deepEqual(names(s), ['Asha Rao', 'Chitra Nair', 'Esha Pillai'], 'a guest who has said yes since then now gets the yes reminders');
    assert.equal(s.run.whyNot, '');
    assert.equal(sendOf(s, 'rsvp-3').people, 3, 'and no longer gets reminders to RSVP');

    // ---- a reply from another phone: she says whose it is, once
    assert.deepEqual(s.replies.unmatched.map((u) => [u.name, u.key]), [['Gita Varma', '2565550170']]);
    assert.deepEqual(s.replies.noReply.map((g) => g.name), ['Dev Menon', 'Farid Khan', 'Hari Das', 'No WhatsApp']);
    await assert.rejects(() => api('link-reply', { key: '2565550170', phone: '12565550101' }), /Asha Rao already has a reply/);
    await assert.rejects(() => api('link-reply', { key: '2565550170', phone: '19999999999' }), /not on the list/);
    await assert.rejects(() => api('link-reply', { key: '2565550101', phone: '12565550107' }), /no longer waiting to be matched/);
    s = await api('link-reply', { key: '2565550170', phone: '12565550107' });
    assert.deepEqual(s.replies.unmatched, []);
    assert.deepEqual(s.replies.linked.map((u) => [u.name, u.replyName, u.by, u.reply]), [['Hari Das', 'Gita Varma', 'hand', 'Yes, 2 adults']]);
    assert.deepEqual(names(s), ['Asha Rao', 'Chitra Nair', 'Esha Pillai', 'Hari Das'], 'Hari now gets the yes reminders');
    assert.equal(s.people[3].reply, 'Yes, 2 adults');
    assert.equal(sendOf(s, 'rsvp-3').people, 2, 'and no more reminders to RSVP');
    assert.equal(s.replies.counts.onList, 5);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'reply-links.json'), 'utf8')), { 2565550170: '12565550107' });
    s = await api('unlink-reply', { key: '2565550170' });
    assert.deepEqual(s.replies.unmatched.map((u) => u.name), ['Gita Varma']);
    assert.equal(sendOf(s, 'rsvp-3').people, 3);
    await assert.rejects(() => api('unlink-reply', { key: '2565550170' }), /not matched by you/);

    // ---- she changes a date in the file, and the page follows
    fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), datesFile({ YES_REMINDER_2: day(0), RSVP_LAST_DAY: day(-1), RSVP_REMINDER_3: 'Marhc 3, 2027' }));
    s = await until((x) => x.send.state === 'today', 'the changed date');
    assert.match(sendOf(s, 'rsvp-1').off, /last day to RSVP .* has passed/);
    assert.equal(sendOf(s, 'rsvp-3').state, 'unreadable');
    assert.match(s.dates.problems.join('\n'), /RSVP_REMINDER_3: "Marhc 3, 2027" is not a date/);
    s = await api('choose-send', { id: 'rsvp-3' });
    assert.match(s.run.whyNot, /cannot be read/);
    await rested();
    await assert.rejects(() => api('send', { phones: s.run.nextBatch.map((p) => p.phone) }), /cannot be read/);

    // ---- the page will not talk to anything but itself
    assert.equal((await request(sender.port, 'GET', '/api/state', 'wrong')).status, 403);
    assert.equal((await request(sender.port, 'POST', '/api/choose-send', sender.token, { id: 'nonsense' })).status, 400);
  } finally {
    await sender.stop();
  }
});

test('a folder from before there were reminders opens as it was', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  fs.writeFileSync(path.join(folder, 'contacts.csv'), LIST);
  fs.writeFileSync(path.join(folder, 'message.txt'), 'Dear {name},\r\n\r\nHer own evite wording.\r\n');
  fs.writeFileSync(path.join(folder, 'settings.json'), JSON.stringify({ batchSize: 4, gapMinSec: 20, gapMaxSec: 50, breakMinMin: 5, breakMaxMin: 10, defaultCountry: '1' }));
  fs.writeFileSync(
    path.join(folder, 'sender-memory.json'),
    JSON.stringify({ version: 1, events: [{ at: '2027-01-05T15:00:00.000Z', phone: '12565550101', name: 'Asha Rao', result: 'sent', detail: '' }] })
  );
  const sender = await startSender(folder);
  try {
    const s = await sender.until((x) => x.whatsapp.status === 'ready', 'WhatsApp');
    assert.equal(s.message.text, 'Dear {name},\n\nHer own evite wording.\n');
    assert.equal(s.settings.batchSize, 4);
    assert.equal(s.settings.pictures['rsvp-1'], true);
    assert.deepEqual([s.sends[0].sent, s.sends[0].waiting], [1, 7]);
    assert.equal(s.run.nextBatch[0].name, 'Bala Iyer');
    // The dates file was made, with the dates she agreed to.
    const made = fs.readFileSync(path.join(folder, 'reminder-dates.txt'), 'utf8');
    assert.match(made, /YES_REMINDER_1 = March 28, 2027\r\nYES_REMINDER_2 = April 4, 2027\r\nYES_REMINDER_3 = April 9, 2027/);
    assert.match(made, /RSVP_REMINDER_1 = March 14, 2027\r\nRSVP_REMINDER_2 = March 21, 2027\r\nRSVP_REMINDER_3 = March 26, 2027/);
    assert.deepEqual(s.sends.slice(1).map((x) => x.planned), ['March 14, 2027', 'March 21, 2027', 'March 26, 2027', 'March 28, 2027', 'April 4, 2027', 'April 9, 2027']);
    assert.equal(s.dates.eventDay, 'Sunday, April 11, 2027');
    assert.equal(s.dates.rsvpLastDay, 'March 28, 2027');
  } finally {
    await sender.stop();
  }
});
