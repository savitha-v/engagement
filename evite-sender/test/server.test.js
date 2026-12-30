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
      RSVP_REMINDER_1: day(10),
      RSVP_REMINDER_2: day(0),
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

async function startSender(folder, env) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--practice', '--no-open', '--port', '0', '--folder', folder], {
    env: Object.assign({}, process.env, { EVITE_SENDER_SPEED: '400' }, env || {}),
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
    assert.deepEqual(s.sends.map((x) => x.id), ['evite', 'rsvp-1', 'rsvp-2', 'yes-1', 'yes-2']);
    assert.deepEqual(s.sends.map((x) => x.title), ['The evite', 'First reminder to RSVP', 'Second reminder to RSVP', 'First reminder for guests who said yes', 'Second reminder for guests who said yes']);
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
    assert.match(s.run.whyNot, /Connect your RSVP sheet in step 3 first/);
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
    assert.equal(s.message.preview, 'Dear Asha Rao, see you and your family soon at [venue].');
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
    assert.equal(sendOf(s, 'rsvp-2').people, 3, 'and no longer gets reminders to RSVP');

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
    assert.equal(sendOf(s, 'rsvp-2').people, 2, 'and no more reminders to RSVP');
    assert.equal(s.replies.counts.onList, 5);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'reply-links.json'), 'utf8')), { 2565550170: '12565550107' });
    s = await api('unlink-reply', { key: '2565550170' });
    assert.deepEqual(s.replies.unmatched.map((u) => u.name), ['Gita Varma']);
    assert.equal(sendOf(s, 'rsvp-2').people, 3);
    await assert.rejects(() => api('unlink-reply', { key: '2565550170' }), /not matched by you/);

    // ---- she changes a date in the file, and the page follows
    fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), datesFile({ YES_REMINDER_2: day(0), RSVP_LAST_DAY: day(-1), YES_REMINDER_1: 'Marhc 3, 2027' }));
    s = await until((x) => x.send.state === 'today', 'the changed date');
    assert.match(sendOf(s, 'rsvp-1').off, /last day to RSVP .* has passed/);
    assert.equal(sendOf(s, 'yes-1').state, 'unreadable');
    assert.match(s.dates.problems.join('\n'), /YES_REMINDER_1: "Marhc 3, 2027" is not a date/);
    s = await api('choose-send', { id: 'yes-1' });
    assert.deepEqual(s.run.nextBatch.map((p) => p.name), ['Esha Pillai'], 'the guest who said yes after the first batch is still waiting for it');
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
    assert.match(made, /RSVP_REMINDER_1 = March 16, 2027\r\nRSVP_REMINDER_2 = March 26, 2027\r\n/);
    assert.match(made, /YES_REMINDER_1 = March 28, 2027\r\nYES_REMINDER_2 = April 4, 2027\r\n/);
    assert.doesNotMatch(made, /REMINDER_3/);
    assert.deepEqual(s.sends.slice(1).map((x) => x.planned), ['March 16, 2027', 'March 26, 2027', 'March 28, 2027', 'April 4, 2027']);
    assert.equal(s.dates.eventDay, 'Sunday, April 11, 2027');
    assert.equal(s.dates.rsvpLastDay, 'March 28, 2027');
  } finally {
    await sender.stop();
  }
});

/*
 * The RSVP sheet, connected. Practice mode has a stand-in sheet on this computer, whose
 * made-up replies are the rows of practice-replies.csv in the folder. Nothing here talks to Google.
 */
const reply = (when, name, phone, yes, adults, children) =>
  `${when},${name},${phone},${yes ? 'Joyfully accepts' : 'Regretfully declines'},${yes ? adults : ''},${yes ? children : ''},,\n`;
const ASHA = reply('3/1/2027 10:00:00', 'Asha Rao', '256-555-0101', true, 2, 1);
const BALA = reply('3/2/2027 9:30:00', 'Bala Iyer', '2565550102', false);
const CHITRA = reply('3/3/2027 8:00:00', 'Chitra Nair', '9876543210', true, 1, 0);
const HARI = reply('3/4/2027 8:00:00', 'Hari Das', '256-555-0107', true, 2, 0);

test('the RSVP sheet, connected: the sender gets the replies by itself, and never sends from old ones without saying so', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), datesFile());
  const sheetFile = path.join(folder, 'practice-replies.csv');
  const sheetHas = (...rows) => fs.writeFileSync(sheetFile, TITLES + '\n' + rows.join(''));
  let sender = await startSender(folder);
  try {
    let { api, until, rested } = sender;
    let s = await until((x) => x.whatsapp.status === 'ready' && x.replies.sheet.practiceLink, 'WhatsApp and the practice sheet');
    const link = s.replies.sheet.practiceLink;
    assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/macros\/s\/[\w-]+\/exec$/);
    assert.deepEqual([s.replies.sheet.connected, s.replies.loaded, s.replies.from], [false, false, '']);

    s = await api('list', { text: LIST });
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'evite' });
    s = await until((x) => x.run.phase === 'idle', 'the evite batch');
    assert.match(s.run.notice.text, /7 sent, 1 not on WhatsApp/);
    s = await api('choose-send', { id: 'rsvp-2' }); // planned for today
    assert.match(s.run.whyNot, /Connect your RSVP sheet in step 3 first/);

    // ---- connecting: a practice run never reaches a real sheet, and a wrong link changes nothing
    await assert.rejects(() => api('sheet-connect', { link: 'https://script.google.com/macros/s/AKfycbx_made-up_0123456789abcdefghijklmnop/exec' }), /Practice mode uses the practice sheet only/);
    s = await api('state');
    assert.deepEqual([s.replies.sheet.connected, /practice sheet only/.test(s.replies.sheet.connectError)], [false, true]);
    assert.equal(fs.existsSync(path.join(folder, 'rsvp-sheet-link.json')), false);

    sheetHas(ASHA, BALA);
    s = await api('sheet-connect', { link });
    assert.deepEqual([s.replies.sheet.connected, s.replies.sheet.has, s.replies.sheet.error, s.replies.sheet.connectError, s.replies.from, s.replies.loaded], [true, true, '', '', 'sheet', true]);
    assert.equal(s.replies.sheet.age, 'less than a minute');
    assert.deepEqual(s.replies.counts, { rows: 2, yes: 1, no: 1, unclear: 0, onList: 2, repeated: 0 });
    assert.equal(s.run.whyNot, '');
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon', 'Esha Pillai', 'Farid Khan', 'Hari Das']);
    assert.equal(s.send.leftOut, '1 said yes, 1 declined, 1 is not on WhatsApp');
    // What is kept: the link and this computer's key, and nothing about any guest. The page is told neither.
    const kept = JSON.parse(fs.readFileSync(path.join(folder, 'rsvp-sheet-link.json'), 'utf8'));
    assert.deepEqual(Object.keys(kept).sort(), ['key', 'url']);
    assert.equal(kept.url, link);
    assert.match(kept.key, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(s), new RegExp(kept.key), 'the key never goes to the page');
    assert.equal(JSON.stringify(s.replies).split(link).length - 1, 1, 'the page gets the practice link once, for its button, and no other link');
    assert.deepEqual(['replies.csv', 'replies.xlsx', 'replies-info.json'].filter((f) => fs.existsSync(path.join(folder, f))), [], 'the replies are not saved in any file');

    // ---- while the sheet answers, a downloaded copy is not taken
    await assert.rejects(() => api('replies', { text: REPLIES }), /connected to your RSVP sheet and gets the replies by itself/);

    // ---- a guest replies after the batch was shown: the sender finds out right before sending
    const shown = s.run.nextBatch.map((p) => p.phone);
    assert.equal(shown.length, 5);
    sheetHas(ASHA, BALA, CHITRA);
    await rested();
    await assert.rejects(() => api('send', { phones: shown, send: 'rsvp-1' }), /What is being sent was changed/);
    await assert.rejects(() => api('send', { phones: shown, send: 'rsvp-2' }), /list changed since this batch was shown/);
    s = await api('state');
    assert.equal(s.run.phase, 'idle');
    assert.equal(s.run.preparing, false);
    assert.deepEqual(names(s), ['Dev Menon', 'Esha Pillai', 'Farid Khan', 'Hari Das'], 'Chitra has replied, so she is off the batch');
    assert.equal(s.replies.counts.yes, 2);
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'rsvp-2' });
    s = await until((x) => x.run.phase === 'idle', 'the reminder');
    assert.match(s.run.notice.text, /4 sent\. Everyone this reminder goes to now has a result/);
    assert.doesNotMatch(fs.readFileSync(path.join(folder, 'send-log.csv'), 'utf8'), /Chitra Nair,[^\n]*reminder/, 'the guest who had just replied got no reminder');

    // ---- the sheet cannot be read: nothing goes out from the older replies, and the page says why
    s = await api('choose-send', { id: 'yes-2' }); // planned for yesterday, so it can go today
    assert.deepEqual(names(s), ['Asha Rao', 'Chitra Nair']);
    const third = s.run.nextBatch.map((p) => p.phone);
    fs.writeFileSync(sheetFile, (TITLES + '\n' + ASHA + BALA + CHITRA).replace('Mobile phone', 'Cell'));
    await rested();
    await assert.rejects(() => api('send', { phones: third, send: 'yes-2' }), /could not get the latest RSVPs from your sheet, and no reminder goes out from older replies\. Your RSVP script could not read the responses sheet/);
    s = await api('state');
    assert.equal(s.run.phase, 'idle');
    assert.deepEqual([sendOf(s, 'yes-2').sent, sendOf(s, 'yes-2').waiting], [0, 2], 'nobody was sent the reminder');
    assert.deepEqual([s.replies.sheet.connected, s.replies.sheet.code, s.replies.from, s.replies.loaded], [true, 'sheet', 'sheet', true], 'the older replies are still shown');
    assert.match(s.replies.sheet.error, /Mobile phone/);
    assert.match(s.run.whyNot, /could not get the latest RSVPs/);
    assert.equal(s.run.whyNotTest, '', 'a test needs no replies');
    await assert.rejects(() => api('sheet-refresh', {}), /could not read the responses sheet/);

    // ---- her way around it: a copy she downloads and chooses after the trouble began
    s = await api('replies', { text: REPLIES + '3/6/2027 8:00:00,Dev Menon,2565550104,Joyfully accepts,2,0,,\n', modified: Date.now() });
    assert.deepEqual([s.replies.from, s.replies.sheet.connected, s.replies.sheet.code], ['file', true, 'sheet']);
    assert.equal(s.run.whyNot, '');
    assert.deepEqual(names(s), ['Asha Rao', 'Chitra Nair', 'Dev Menon'], 'by the downloaded copy, Dev has said yes');
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'yes-2' });
    s = await until((x) => x.run.phase === 'idle', 'the reminder sent from the downloaded copy');
    assert.match(s.run.notice.text, /3 sent/);
    // A downloaded copy from before the trouble began would not have counted.
    const before = new Date(Date.now() - 3600 * 1000);
    fs.utimesSync(path.join(folder, 'replies.csv'), before, before);
    s = await until((x) => x.replies.from !== 'file', 'the older download to be set aside');
    assert.equal(s.replies.from, 'sheet');
    assert.match(s.run.whyNot, /could not get the latest RSVPs/);

    // ---- the sheet answers again, and the sender goes back to it
    sheetHas(ASHA, BALA, CHITRA);
    s = await api('sheet-refresh', {});
    assert.deepEqual([s.replies.from, s.replies.sheet.error, s.replies.sheet.code, s.replies.counts.yes], ['sheet', '', '', 2]);
    assert.equal(s.run.whyNot, '');

    // ---- keep going: the replies are fetched again before every batch that starts by itself
    await api('settings', { batchSize: 2 });
    s = await api('choose-send', { id: 'rsvp-1' });
    assert.deepEqual(names(s), ['Dev Menon', 'Esha Pillai', 'Farid Khan', 'Hari Das']);
    await api('keep-going', { on: true });
    await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), early: s.send.plannedDay, send: 'rsvp-1' });
    sheetHas(ASHA, BALA, CHITRA, HARI); // Hari replies while the first batch is going out
    s = await until((x) => x.run.phase === 'idle', 'both batches');
    assert.match(s.run.notice.text, /3 sent\. Everyone this reminder goes to now has a result/);
    const log = fs.readFileSync(path.join(folder, 'send-log.csv'), 'utf8');
    assert.equal((log.match(/,RSVP reminder 1,Sent,/g) || []).length, 3);
    assert.doesNotMatch(log, /Hari Das,[^\n]*RSVP reminder 1/, 'Hari replied before his batch, so he was not reminded');

    // ---- and if the sheet cannot be read by then, the next batch does not start
    s = await api('choose-send', { id: 'yes-1' });
    assert.deepEqual(names(s), ['Asha Rao', 'Chitra Nair', 'Hari Das']);
    await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), early: s.send.plannedDay, send: 'yes-1' });
    fs.rmSync(sheetFile);
    s = await until((x) => x.run.phase === 'idle', 'the run to stop');
    assert.equal(s.run.notice.kind, 'stopped');
    assert.match(s.run.notice.text, /could not get the latest RSVPs from your sheet.* 2 sent\./);
    assert.deepEqual([sendOf(s, 'yes-1').sent, sendOf(s, 'yes-1').waiting], [2, 1]);
    await api('keep-going', { on: false });

    // ---- the connection is remembered: the next time the sender opens, it gets the replies by itself
    await sender.stop();
    sheetHas(ASHA, BALA, CHITRA, HARI);
    sender = await startSender(folder);
    ({ api, until, rested } = sender);
    s = await until((x) => x.replies.sheet.connected && x.replies.from === 'sheet', 'the replies, fetched at the start');
    assert.equal(s.replies.counts.yes, 3);
    assert.notEqual(s.replies.sheet.practiceLink, link, 'the stand-in has a new address each time, and the sender follows it');

    // ---- disconnecting keeps the key, so that connecting again needs nothing else
    s = await api('sheet-disconnect', {});
    assert.deepEqual([s.replies.sheet.connected, s.replies.sheet.has, s.replies.sheet.error], [false, false, '']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'rsvp-sheet-link.json'), 'utf8')), { url: '', key: kept.key });
    s = await api('sheet-connect', { link: s.replies.sheet.practiceLink });
    assert.deepEqual([s.replies.sheet.connected, s.replies.from, s.replies.counts.yes], [true, 'sheet', 3]);
    // Another copy of the sender, with another key, is turned away until the connection is cut in the script.
    fs.writeFileSync(path.join(folder, 'rsvp-sheet-link.json'), JSON.stringify({ url: '', key: 'f'.repeat(64) }));
    await sender.stop();
    sender = await startSender(folder);
    ({ api, until, rested } = sender);
    s = await until((x) => x.replies.sheet.practiceLink, 'the practice sheet');
    await assert.rejects(() => api('sheet-connect', { link: s.replies.sheet.practiceLink }), /already connected to another copy of the sender.*disconnectSender/);
    s = await api('state');
    assert.deepEqual([s.replies.sheet.connected, /disconnectSender/.test(s.replies.sheet.connectError)], [false, true]);
  } finally {
    await sender.stop();
  }
});

test('while its page is open, the sender looks at the sheet again by itself', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  const sheetFile = path.join(folder, 'practice-replies.csv');
  const sender = await startSender(folder, { EVITE_SENDER_SHEET_EVERY_MS: '150' });
  try {
    const { api, until } = sender;
    let s = await until((x) => x.replies.sheet.practiceLink, 'the practice sheet');
    await api('list', { text: LIST });
    s = await api('sheet-connect', { link: s.replies.sheet.practiceLink });
    assert.deepEqual([s.replies.loaded, s.replies.counts.rows], [true, 0], 'a sheet with no RSVPs yet is fine');
    fs.writeFileSync(sheetFile, TITLES + '\n' + ASHA + BALA);
    s = await until((x) => x.replies.counts && x.replies.counts.rows === 2, 'the new replies to show by themselves');
    assert.deepEqual([s.replies.counts.yes, s.replies.counts.no], [1, 1]);
    // A sheet that stops answering is noticed the same way, and so is its return.
    fs.rmSync(sheetFile);
    s = await until((x) => x.replies.sheet.error, 'the trouble to show');
    assert.equal(s.replies.sheet.code, 'sheet');
    fs.writeFileSync(sheetFile, TITLES + '\n' + ASHA + BALA + CHITRA);
    s = await until((x) => !x.replies.sheet.error && x.replies.counts.rows === 3, 'the sheet to be back');
    assert.equal(s.replies.from, 'sheet');
  } finally {
    await sender.stop();
  }
});

test('two guests who RSVP together: one RSVP counts for both, follows its changes, and is undone as easily', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), datesFile());
  const sheetFile = path.join(folder, 'practice-replies.csv');
  const sheetHas = (...rows) => fs.writeFileSync(sheetFile, TITLES + '\n' + rows.join(''));
  const kept = () => JSON.parse(fs.readFileSync(path.join(folder, 'rsvp-together.json'), 'utf8'));
  const [asha, esha, farid, hari] = ['12565550101', '12565550105', '12565550106', '12565550107'];
  const replyOf = (s, name) => s.people.find((p) => p.name === name).reply;
  let sender = await startSender(folder);
  try {
    let { api, until, rested } = sender;
    let s = await until((x) => x.whatsapp.status === 'ready' && x.replies.sheet.practiceLink, 'WhatsApp and the practice sheet');
    const link = s.replies.sheet.practiceLink;
    assert.deepEqual([s.replies.everyone, s.replies.together], [[], []], 'nothing to choose from before there is a list');

    s = await api('list', { text: LIST });
    assert.equal(s.replies.everyone.length, 8);
    assert.deepEqual(s.replies.everyone.slice(0, 2), [
      { phone: asha, label: 'Asha Rao, +1 (256) 555-0101' },
      { phone: '12565550102', label: 'Bala Iyer, +1 (256) 555-0102' },
    ]);
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'evite' });
    s = await until((x) => x.run.phase === 'idle', 'the evite batch');
    sheetHas(ASHA, BALA);
    await api('sheet-connect', { link });
    s = await api('choose-send', { id: 'rsvp-2' }); // planned for today
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon', 'Esha Pillai', 'Farid Khan', 'Hari Das']);

    // ---- what is turned away, with nothing changed
    await assert.rejects(() => api('pair-add', { a: esha, b: esha }), /Choose two different guests/);
    await assert.rejects(() => api('pair-add', { a: esha, b: '19999999999' }), /Choose two guests from your list/);
    await assert.rejects(() => api('pair-add', { a: '', b: asha }), /Choose two guests from your list/);
    await assert.rejects(() => api('pair-remove', { a: esha, b: asha }), /not marked as RSVPing together/);
    assert.equal(fs.existsSync(path.join(folder, 'rsvp-together.json')), false);

    // ---- Esha and Asha RSVP together, and Asha said yes for 2 adults and 1 child
    s = await api('pair-add', { a: esha, b: asha });
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon', 'Farid Khan', 'Hari Das'], 'no more reminder to RSVP for Esha');
    assert.equal(s.send.leftOut, '2 said yes, 1 declined, 1 is not on WhatsApp');
    assert.deepEqual(s.replies.counts, { rows: 2, yes: 1, no: 1, unclear: 0, onList: 2, repeated: 0 }, 'the count of RSVPs is as it was');
    assert.deepEqual(s.replies.together, [
      {
        a: { phone: esha, name: 'Esha Pillai', display: '+1 (256) 555-0105' },
        b: { phone: asha, name: 'Asha Rao', display: '+1 (256) 555-0101' },
        words: 'Asha Rao sent it: Yes, 2 adults and 1 child',
      },
    ]);
    assert.deepEqual(kept(), [[esha, asha]]);
    assert.deepEqual(s.replies.linked, [], 'she is not listed as a reply from another phone');
    await assert.rejects(() => api('pair-add', { a: asha, b: esha }), /Esha Pillai are already marked as RSVPing together|Asha Rao and Esha Pillai are already marked/);

    // After a yes, both get the reminders for guests who said yes, each with the party on the RSVP.
    s = await api('choose-send', { id: 'yes-2' }); // planned for yesterday, so it can go today
    assert.deepEqual(names(s), ['Asha Rao', 'Esha Pillai']);
    assert.equal(replyOf(s, 'Asha Rao'), 'Yes, 2 adults and 1 child');
    assert.equal(replyOf(s, 'Esha Pillai'), "Yes, 2 adults and 1 child (Asha Rao's RSVP)");
    await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'yes-2' });
    s = await until((x) => x.run.phase === 'idle', 'the reminder for guests who said yes');
    assert.match(s.run.notice.text, /2 sent/);
    assert.deepEqual(s.people.map((p) => [p.name, p.status]), [['Asha Rao', 'sent'], ['Esha Pillai', 'sent']]);

    // ---- the RSVP changes: both follow
    sheetHas(ASHA, BALA, reply('3/6/2027 9:00:00', 'Asha Rao', '256-555-0101', false));
    s = await api('sheet-refresh', {});
    s = await api('choose-send', { id: 'yes-1' });
    assert.deepEqual(names(s), [], 'after the decline, neither gets a reminder');
    assert.equal(s.replies.together[0].words, 'Asha Rao sent it: Declined');
    s = await api('choose-send', { id: 'rsvp-2' });
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon', 'Farid Khan', 'Hari Das']);

    // ---- Esha sends an RSVP of her own: she goes by her own
    sheetHas(ASHA, BALA, reply('3/6/2027 9:00:00', 'Asha Rao', '256-555-0101', false), reply('3/7/2027 9:00:00', 'Esha Pillai', '256-555-0105', true, 1, 0));
    s = await api('sheet-refresh', {});
    s = await api('choose-send', { id: 'yes-1' });
    assert.deepEqual(names(s), ['Esha Pillai']);
    assert.equal(replyOf(s, 'Esha Pillai'), 'Yes, 1 adult');
    assert.equal(s.replies.together[0].words, 'Each sent an RSVP, so each goes by their own');

    // ---- two guests of whom neither has replied
    s = await api('pair-add', { a: farid, b: hari });
    assert.equal(s.replies.together[1].words, 'No RSVP from either yet');
    s = await api('choose-send', { id: 'rsvp-2' });
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon', 'Farid Khan', 'Hari Das'], 'both still get the reminder to RSVP');
    // A reply from a phone that is on nobody's line can still be given to a guest who goes by a shared RSVP.
    sheetHas(ASHA, BALA, reply('3/8/2027 9:00:00', 'Hari Das', '256-555-0107', true, 2, 0), reply('3/9/2027 9:00:00', 'F. Khan', '256-555-0170', false));
    s = await api('sheet-refresh', {});
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon'], 'Hari\'s yes counts for Farid, and Asha\'s for Esha again');
    assert.deepEqual(s.replies.noReply.map((g) => g.name).includes('Farid Khan'), true, 'Farid can still be chosen for a reply of his own');
    s = await api('link-reply', { key: '2565550170', phone: farid });
    s = await api('choose-send', { id: 'yes-1' });
    assert.deepEqual(names(s), ['Asha Rao', 'Esha Pillai', 'Hari Das'], 'Farid goes by the decline that is his own');
    assert.equal(s.replies.together[1].words, 'Each sent an RSVP, so each goes by their own');
    assert.deepEqual(s.replies.counts, { rows: 4, yes: 2, no: 2, unclear: 0, onList: 4, repeated: 0 });

    // ---- it is remembered when the sender is started again, and undone in either order
    await sender.stop();
    sender = await startSender(folder);
    ({ api, until, rested } = sender);
    s = await until((x) => x.whatsapp.status === 'ready' && x.replies.sheet.connected && x.replies.loaded, 'the sender to be back');
    assert.deepEqual(s.replies.together.map((p) => [p.a.name, p.b.name]), [['Esha Pillai', 'Asha Rao'], ['Farid Khan', 'Hari Das']]);
    s = await api('pair-remove', { a: asha, b: esha });
    assert.deepEqual(s.replies.together.map((p) => [p.a.name, p.b.name]), [['Farid Khan', 'Hari Das']]);
    assert.deepEqual(kept(), [[farid, hari]]);
    s = await api('choose-send', { id: 'rsvp-2' });
    assert.deepEqual(names(s), ['Chitra Nair', 'Dev Menon', 'Esha Pillai'], 'Esha is back to having no reply');

    // A pair stays in the folder while one of the two is not on the list, and returns with them.
    s = await api('list', { text: 'Name,Phone\nFarid Khan,2565550106\nAsha Rao,(256) 555-0101\n' });
    assert.deepEqual(s.replies.together, []);
    assert.deepEqual(kept(), [[farid, hari]]);
    s = await api('list', { text: LIST });
    assert.deepEqual(s.replies.together.map((p) => [p.a.name, p.b.name]), [['Farid Khan', 'Hari Das']]);
  } finally {
    await sender.stop();
  }
});

/*
 * Her folder as it was on her laptop before her father's changes: the dates file with three
 * reminders of each kind, and reminder messages saved by the page with the wording of that time.
 */
const LINK = 'https://savitha-v.github.io/engagement/';
const SIGNED = '\n\nWith warm regards,\nMr. & Mrs. Venkatesh\n';
const WAS = {
  'rsvp-1':
    'Dear {name},\n\nWe hope you received our invitation to the Nischitartham (engagement ceremony) of Savitha and Naveen on {event_date}, at 9:00 in the morning, with lunch to follow. It would mean so much to us to have you there.\n\n' +
    `When you have a moment, please let us know whether you can join us: ${LINK}\n\n` +
    'We kindly ask for replies by {rsvp_by}. If you have already replied, thank you, and please disregard this note.' +
    SIGNED,
  'rsvp-2':
    'Dear {name},\n\nA gentle reminder about the Nischitartham (engagement ceremony) of Savitha and Naveen on {event_date}. We would love to have you with us, and we are getting ready to plan the seating and lunch.\n\n' +
    `Could you let us know by {rsvp_by}, whether you can join us? It takes only a minute: ${LINK}\n\n` +
    'If you have already replied, thank you, and please disregard this note.' +
    SIGNED,
  'yes-2':
    'Dear {name},\n\nThe Nischitartham (engagement ceremony) of Savitha and Naveen is almost here, and we are so looking forward to celebrating with {party}.\n\n' +
    'We will see you on {event_date}, at 9:00 in the morning. Lunch will follow the ceremony.\n\n' +
    `The schedule, directions, and travel notes are here: ${LINK}` +
    SIGNED,
};
const SIX_DATES =
  'EVENT_DAY = April 11, 2027\r\nRSVP_LAST_DAY = March 28, 2027\r\n\r\nYES_REMINDER_1 = March 28, 2027\r\nYES_REMINDER_2 = April 4, 2027\r\nYES_REMINDER_3 = April 9, 2027\r\n\r\n' +
  'RSVP_REMINDER_1 = March 14, 2027\r\nRSVP_REMINDER_2 = March 21, 2027\r\nRSVP_REMINDER_3 = March 26, 2027\r\n';

test('her folder from before her father\'s changes opens with the new dates and the new wording, and keeps what was hers', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  fs.writeFileSync(path.join(folder, 'contacts.csv'), LIST);
  fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), SIX_DATES);
  fs.writeFileSync(path.join(folder, 'message-rsvp-1.txt'), WAS['rsvp-1']); // saved by the page, never reworded
  fs.writeFileSync(path.join(folder, 'message-rsvp-2.txt'), WAS['rsvp-2'].replace(/\n/g, '\r\n'));
  fs.writeFileSync(path.join(folder, 'message-yes-2.txt'), WAS['yes-2'] + '\n');
  fs.writeFileSync(path.join(folder, 'message-yes-1.txt'), 'Dear {name},\n\nHer own words for {count}.\n'); // reworded by her
  fs.writeFileSync(path.join(folder, 'message-yes-3.txt'), 'A message for a reminder that is gone.\n');
  fs.writeFileSync(path.join(folder, 'settings.json'), JSON.stringify({ batchSize: 10, pictures: { 'rsvp-1': false, 'rsvp-3': false, 'yes-3': true } }));
  fs.writeFileSync(
    path.join(folder, 'sender-memory.json'),
    JSON.stringify({
      version: 1,
      events: [
        { at: '2026-12-22T15:00:00.000Z', phone: '12565550101', name: 'Asha Rao', result: 'sent', detail: '' },
        { at: '2026-12-29T15:00:00.000Z', send: 'rsvp-1', phone: '12565550101', name: 'Asha Rao', result: 'sent', detail: '' },
        { at: '2026-12-29T15:05:00.000Z', send: 'yes-3', phone: '12565550101', name: 'Asha Rao', result: 'sent', detail: '' },
      ],
    })
  );
  const sender = await startSender(folder);
  const { api, until } = sender;
  try {
    let s = await until((x) => x.whatsapp.status === 'ready', 'WhatsApp');
    assert.equal(s.damaged, '');
    assert.deepEqual(s.dates.problems, []);
    assert.deepEqual(s.sends.map((x) => [x.id, x.planned]), [['evite', ''], ['rsvp-1', 'March 16, 2027'], ['rsvp-2', 'March 26, 2027'], ['yes-1', 'March 28, 2027'], ['yes-2', 'April 4, 2027']]);
    assert.deepEqual(s.sends.slice(1).map((x) => x.note), ['12 days before the last day to RSVP', '2 days before the last day to RSVP', '14 days before the engagement', '7 days before the engagement']);
    const file = fs.readFileSync(path.join(folder, 'reminder-dates.txt'), 'utf8');
    assert.match(file, /RSVP_REMINDER_1 = March 16, 2027\r\nRSVP_REMINDER_2 = March 26, 2027\r\n/);
    assert.doesNotMatch(file, /REMINDER_3|March 14|March 21|April 9/);
    assert.deepEqual(s.settings.pictures, { 'rsvp-1': false, 'rsvp-2': true, 'yes-1': false, 'yes-2': false }, 'her picture choice for a reminder that stays is kept');

    // ---- the wording: what the sender wrote gives way, what she wrote stays
    const texts = {};
    for (const id of ['rsvp-1', 'rsvp-2', 'yes-1', 'yes-2']) {
      s = await api('choose-send', { id });
      texts[id] = s.message.text;
      assert.equal(s.message.own, id === 'yes-1', id);
    }
    for (const id of ['rsvp-1', 'rsvp-2']) {
      assert.match(texts[id], /\n\nKindly take a moment to RSVP here: https:\/\/savitha-v\.github\.io\/engagement\/\n\nWe ask for replies by \{rsvp_by\}\. If you have already replied, thank you, and please disregard this note\.\n\n/, id);
      assert.equal(fs.existsSync(path.join(folder, `message-${id}.txt`)), false, id);
    }
    assert.match(texts['rsvp-2'], /We would love to have you with us, and we are getting ready to finalize the arrangements for the day\./);
    assert.doesNotMatch(texts['rsvp-1'] + texts['rsvp-2'] + texts['yes-2'], /seating|a couple of days|When you have a moment|Could you let us know/);
    assert.match(texts['yes-2'], /is almost here, and we cannot wait to see \{party\}\.\n\nPlease join us on \{event_date\}/);
    assert.match(texts['yes-2'], /\n\nIf anything has changed, please let us know\.\n\nWith warm regards,\nMr\. & Mrs\. Venkatesh\n$/);
    assert.equal(texts['yes-1'], 'Dear {name},\n\nHer own words for {count}.\n');

    // ---- "Use the wording that came with the sender" puts her version aside
    s = await api('choose-send', { id: 'yes-1' });
    s = await api('message-default', { send: 'yes-1' });
    assert.equal(s.message.own, false);
    assert.match(s.message.text, /^\*RSVP confirmed\*\n\nDear \{name\},\n\nThank you for your reply\. Your RSVP for \{count\} is confirmed/);
    assert.equal(fs.existsSync(path.join(folder, 'message-yes-1.txt')), false);
    assert.equal(fs.readFileSync(path.join(folder, 'message-yes-1.previous.txt'), 'utf8'), 'Dear {name},\n\nHer own words for {count}.\n');
    s = await api('message', { send: 'yes-1', text: s.message.text + '\nSee you soon.' });
    assert.equal(s.message.own, true, 'and as soon as she changes a word it is her own again');
    await assert.rejects(() => api('message-default', { send: 'nonsense' }), /does not know/);

    // ---- what was sent before is still known, under the names it had
    assert.deepEqual([sendOf(s, 'evite').sent, sendOf(s, 'rsvp-1').sent], [1, 1]);
    assert.deepEqual(s.record.lines, ['The evite: sent to 1', 'First reminder to RSVP: sent to 1', 'Yes reminder 3: sent to 1']);
    assert.match(fs.readFileSync(path.join(folder, 'send-log.csv'), 'utf8'), /Asha Rao,\+1 \(256\) 555-0101,Yes reminder 3,Sent,/);
  } finally {
    await sender.stop();
  }
});

test('start fresh: the log and the memory are emptied after she confirms, and everything else stays', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sender-'));
  fs.writeFileSync(path.join(folder, 'reminder-dates.txt'), datesFile());
  const sheetFile = path.join(folder, 'practice-replies.csv');
  fs.writeFileSync(sheetFile, TITLES + '\n' + ASHA);
  const oldLogs = () => (fs.existsSync(path.join(folder, 'old-logs')) ? fs.readdirSync(path.join(folder, 'old-logs')).sort() : []);
  const TWO = 'Name,Phone\nAsha Rao,(256) 555-0101\nNo WhatsApp,2565550199\n';
  const sender = await startSender(folder);
  const { api, until, rested } = sender;
  try {
    let s = await until((x) => x.whatsapp.status === 'ready' && x.replies.sheet.practiceLink, 'WhatsApp and the practice sheet');
    assert.deepEqual(s.record, { events: 0, sentPeople: 0, tests: 0, lines: [], typeFirst: false, words: 'START FRESH' });
    await assert.rejects(() => api('start-fresh', { events: 0 }), /already empty/);

    // ---- a small test like hers: the evite to two, a reminder, a test message
    s = await api('list', { text: TWO });
    await api('sheet-connect', { link: s.replies.sheet.practiceLink });
    s = await api('pair-add', { a: '12565550101', b: '12565550199' });
    await api('message', { send: 'evite', text: 'Dear {name},\n\nHer own evite wording.\n' });
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'evite' });
    s = await until((x) => x.run.phase === 'idle', 'the evite batch');
    assert.match(s.run.notice.text, /1 sent, 1 not on WhatsApp/);
    s = await api('choose-send', { id: 'yes-2' });
    s = await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'yes-2' });
    s = await until((x) => x.run.phase === 'idle', 'the reminder');
    await api('test', { numbers: '256-555-0100' });
    s = await until((x) => x.run.phase === 'idle' && x.tests.length === 1, 'the test');
    assert.deepEqual(s.record, {
      events: s.record.events,
      sentPeople: 1,
      tests: 1,
      // The guest paired with her goes by her yes, so the reminder was tried for that number too.
      lines: ['The evite: sent to 1, 1 with another result', 'Second reminder for guests who said yes: sent to 1, 1 with another result'],
      typeFirst: false,
      words: 'START FRESH',
    });
    const logBefore = fs.readFileSync(path.join(folder, 'send-log.csv'), 'utf8');
    assert.match(logBefore, /Asha Rao,\+1 \(256\) 555-0101,Evite,Sent,/);

    // ---- it clears only what she was shown
    await assert.rejects(() => api('start-fresh', {}), /log changed while this was on the screen/);
    await assert.rejects(() => api('start-fresh', { events: s.record.events - 1 }), /log changed while this was on the screen/);
    assert.deepEqual(oldLogs(), []);
    const done = await request(sender.port, 'POST', '/api/start-fresh', sender.token, { events: s.record.events });
    assert.equal(done.status, 200);
    const kept = JSON.parse(done.text).kept;
    assert.match(kept, /^old-logs[\\/]\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/);
    assert.deepEqual(oldLogs(), [path.basename(kept)]);
    assert.equal(fs.readFileSync(path.join(folder, kept, 'send-log.csv'), 'utf8'), logBefore, 'the log from before is put away whole');
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, kept, 'sender-memory.json'), 'utf8')).events.length, s.record.events);

    s = await api('state');
    assert.deepEqual(s.record, { events: 0, sentPeople: 0, tests: 0, lines: [], typeFirst: false, words: 'START FRESH' });
    assert.equal(s.run.notice, null, 'the last result line is gone with what it was about');
    assert.deepEqual(s.tests, []);
    assert.deepEqual(s.sends.map((x) => x.sent), [0, 0, 0, 0, 0]);
    assert.equal(fs.readFileSync(path.join(folder, 'send-log.csv'), 'utf8'), '\uFEFFWhen,Name,Phone,Message,Result,Details\r\n');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'sender-memory.json'), 'utf8')), { version: 1, events: [] });
    // Everything else is as it was: the list, her wording, the pair, the sheet connection, the dates, WhatsApp.
    assert.equal(s.list.count, 2);
    assert.equal(s.whatsapp.status, 'ready');
    assert.deepEqual([s.replies.sheet.connected, s.replies.loaded, s.replies.counts.yes], [true, true, 1]);
    assert.equal(s.replies.together.length, 1);
    assert.deepEqual(s.dates.problems, []);
    assert.equal(fs.readFileSync(path.join(folder, 'message.txt'), 'utf8'), 'Dear {name},\n\nHer own evite wording.\n');
    assert.equal(fs.existsSync(path.join(folder, 'rsvp-sheet-link.json')), true);
    assert.equal(s.send.id, 'yes-2', 'the page stays on what she had chosen');
    assert.deepEqual(s.people.map((p) => [p.name, p.status]), [['Asha Rao', 'waiting'], ['No WhatsApp', 'waiting']], 'the guest who said yes, and the one paired with her, wait for this reminder again');

    // ---- and the evite goes to both again, as on a first run
    s = await api('choose-send', { id: 'evite' });
    assert.deepEqual(s.people.map((p) => [p.name, p.status]), [['Asha Rao', 'waiting'], ['No WhatsApp', 'waiting']]);
    assert.deepEqual(s.run.nextBatch.map((p) => p.name), ['Asha Rao', 'No WhatsApp']);
    s = await rested();
    await api('send', { phones: s.run.nextBatch.map((p) => p.phone), send: 'evite' });
    s = await until((x) => x.run.phase === 'idle', 'the evite batch after the fresh start');
    assert.match(s.run.notice.text, /1 sent, 1 not on WhatsApp/);
    await api('start-fresh', { events: s.record.events });
    assert.equal(oldLogs().length, 2, 'each fresh start keeps its own copy');

    // ---- after the real send it takes the typed words, and never happens while a batch is going out
    s = await api('list', { text: LIST });
    s = await rested();
    const batch = s.run.nextBatch.map((p) => p.phone);
    await api('send', { phones: batch, send: 'evite' });
    await assert.rejects(() => api('start-fresh', { events: 1 }), /Wait until the sender has stopped/);
    s = await until((x) => x.run.phase === 'idle', 'the full evite batch');
    assert.match(s.run.notice.text, /7 sent, 1 not on WhatsApp/);
    assert.deepEqual([s.record.sentPeople, s.record.typeFirst], [7, true]);
    const n = s.record.events;
    await assert.rejects(() => api('start-fresh', { events: n }), /Type START FRESH in the box first\. Nothing was cleared\./);
    await assert.rejects(() => api('start-fresh', { events: n, typed: 'yes' }), /Type START FRESH/);
    await assert.rejects(() => api('start-fresh', { events: n, typed: 'START' }), /Type START FRESH/);
    assert.equal((await api('state')).record.events, n, 'nothing was cleared');
    assert.equal(oldLogs().length, 2);
    s = await api('start-fresh', { events: n, typed: ' start fresh ' });
    assert.deepEqual([s.record.events, sendOf(s, 'evite').sent, sendOf(s, 'evite').waiting], [0, 0, 8]);
    assert.equal(oldLogs().length, 3);
    assert.match(fs.readFileSync(path.join(folder, 'sender-trouble.txt'), 'utf8'), /Started fresh\. The log and the memory from before are in old-logs/);

    // ---- a sender started afterward knows nothing of the old sends either
  } finally {
    await sender.stop();
  }
  const again = await startSender(folder);
  try {
    const s = await again.until((x) => x.whatsapp.status === 'ready', 'the sender to be back');
    assert.deepEqual([s.damaged, s.record.events, s.sends[0].sent, s.sends[0].waiting], ['', 0, 0, 8]);
  } finally {
    await again.stop();
  }
});
