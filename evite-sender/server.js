#!/usr/bin/env node
'use strict';

/*
 * Evite sender: a small page on this computer, with buttons, that sends the
 * evite picture and a message on WhatsApp to the people on a contact list,
 * one batch at a time, and later the reminders: to guests who said yes, and
 * to guests who have not replied. Start it with the launcher file, or with
 * "npm start".
 *
 *   node server.js              the real thing
 *   node server.js --practice   practice mode: a stand-in for WhatsApp, nothing is sent
 *
 * Other switches: --port 4811, --folder <path>, --no-open, --no-connect.
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { splitRows, parseRows, renderMessage, leftovers, formatPhone } = require('./lib/contacts');
const { isXlsx, readXlsxRows, readXlsxSheets } = require('./lib/xlsx');
const { looksLikeReplies, parseReplies, matchReplies, replyWords } = require('./lib/replies');
const sheetLink = require('./lib/sheet');
const { SENDS, getSend, audience, leftOutWords, schedule, dateBlock } = require('./lib/sends');
const dates = require('./lib/dates');
const { Store, LIMITS } = require('./lib/store');
const { Runner, CAPTION_LIMIT, TEXT_LIMIT } = require('./lib/runner');
const system = require('./lib/system');

const args = process.argv.slice(2);
const flag = (name) => args.includes('--' + name);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PRACTICE = flag('practice');
const WANTED_PORT = Number(option('port', process.env.EVITE_SENDER_PORT || 4811));
const FOLDER = option(
  'folder',
  process.env.EVITE_SENDER_FOLDER || path.join(os.homedir(), PRACTICE ? 'Evite sender practice' : 'Evite sender')
);
const TOKEN = crypto.randomBytes(24).toString('hex');
const MAX_BODY = 8 * 1024 * 1024;
const MAX_PICTURE = 15 * 1024 * 1024;
const DEFAULT_MESSAGE = fs.readFileSync(path.join(__dirname, 'default-message.txt'), 'utf8').trim() + '\n';
// The replies come straight from the RSVP sheet once she has connected it: when
// the sender opens, every so often while its page is open, and again right
// before each batch of a reminder. After a failed try it tries again sooner.
const SHEET_EVERY_MS = (PRACTICE && Number(process.env.EVITE_SENDER_SHEET_EVERY_MS)) || 10 * 60 * 1000;
const SHEET_RETRY_MS = Math.min(SHEET_EVERY_MS, 2 * 60 * 1000);
// Without the sheet, a reminder goes out only when the downloaded replies file
// is this fresh, so that nobody who replied in the meantime is reminded by mistake.
const REPLIES_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// Practice mode only: a pretend "today", so that a reminder's day can be tried out ahead of time.
const PRETEND_TODAY = PRACTICE ? dates.parseDay(process.env.EVITE_SENDER_TODAY || '') : '';
const todayYmd = () => PRETEND_TODAY || dates.today();

function defaultMessage(send) {
  if (send.group === 'evite') return DEFAULT_MESSAGE;
  return fs.readFileSync(path.join(__dirname, 'default-reminders', send.id + '.txt'), 'utf8').trim() + '\n';
}

// Wordings of the reminders that came with earlier copies of the sender, by fingerprint
// (SHA-256 of the words, trimmed, with plain line endings). The page saves a message as soon
// as anything is typed in its box, so a saved message can still be one of these word for word.
// Such a message was never reworded by her, and the wording of this copy takes its place.
const EARLIER_WORDINGS = new Set([
  '0ca1a9deb0244f5670db2e008a35ff216b4bf1dc5702275d9b4ff5c720d5859f', // first reminder to RSVP, December 28
  'db2e02ee5ebb28995f2bc22ac713138c80bbf95ddd28a87a552a35deae2816c4', // second reminder to RSVP, December 28
  'de197004559ac20eb9a8686f6c575409abd6a7a904bc8749abb23a572826771f', // second reminder to RSVP, December 29
  '9072ad54e407e3bd1a93cfd85480278745b12a6b1284a94c950a77a261996ae8', // second reminder for guests who said yes, December 28
]);
function isEarlierWording(text) {
  const plain = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  return EARLIER_WORDINGS.has(crypto.createHash('sha256').update(plain, 'utf8').digest('hex'));
}

// Starting fresh makes the sender forget who was sent what. Once it has sent to more people
// than this, the real send has most likely happened, and she must type the words to go on.
const FRESH_TYPED_ABOVE = 5;
const FRESH_WORDS = 'START FRESH';

function userError(message) {
  const e = new Error(message);
  e.forUser = true;
  return e;
}

// ---- what the sender keeps --------------------------------------------------

const store = new Store(FOLDER);
let settings = store.loadSettings();
const DEFAULTS = {}; // the wording that comes with the sender
const messages = {}; // one message for the evite and one for each reminder
for (const send of SENDS) {
  DEFAULTS[send.id] = defaultMessage(send);
  messages[send.id] = store.loadMessage(DEFAULTS[send.id], send.id, isEarlierWording);
}
let currentId = 'evite'; // what the page is working on: the evite, or one of the reminders
let list = { stamp: '', parsed: parseRows([]), source: null, error: '' };
let replies = { stamp: '', parsed: null, source: null, error: '' }; // a downloaded copy she chose
let sheet = store.loadSheetLink(); // { url, key }: the link to the RSVP sheet, once she has connected it
// Practice mode never uses a saved link. It talks only to its own stand-in sheet (see startSheet),
// so a practice run can never reach the real sheet, whatever folder it is pointed at.
const practiceWasConnected = PRACTICE && !!sheet.url;
if (PRACTICE) sheet = { url: '', key: sheet.key };
// The replies as the sheet last gave them. They are kept here only, never in a file.
// error: why the latest try failed, in words for her. failingSince: when the trouble began.
let web = { parsed: null, at: 0, error: '', code: '', temporary: false, failedAt: 0, failingSince: 0 };
let connectError = ''; // why her last press of Connect did not work
let fetching = null; // the request to the sheet that is under way, if any
let preparing = false; // true while the replies are fetched right before a batch goes out
let practiceSheet = null; // practice mode only: the stand-in for the RSVP sheet
let dateInfo = { stamp: '', days: {}, problems: [] };
let links = store.loadLinks(); // replies she matched to a guest by hand
let pairs = store.loadPairs(); // guests she said RSVP together: an RSVP from one of them counts for the other
let everyone = { of: null, value: [] }; // the list in name order, for the page's menus
let matched = { key: '', value: null };
let port = WANTED_PORT;

function decodeText(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le');
  return buffer.toString('utf8');
}

function rowsFrom(buffer) {
  if (isXlsx(buffer)) return readXlsxRows(buffer);
  if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0xd0cf11e0) {
    throw userError('This is an older Excel file (.xls). Save it as an Excel Workbook (.xlsx) or as CSV, then choose it again.');
  }
  return splitRows(decodeText(buffer));
}

/** Reads the contact list again if its file changed. Never in the middle of a batch. */
function loadList(force) {
  const stamp = store.listStamp();
  if (!force && stamp === list.stamp) return;
  if (!force && runner.busy()) return;
  const source = store.currentList();
  let parsed = parseRows([]);
  let error = '';
  if (source) {
    try {
      parsed = parseRows(rowsFrom(fs.readFileSync(source.file)), { defaultCountry: settings.defaultCountry });
    } catch (e) {
      error = `${path.basename(source.file)} could not be read: ${e.message}.`;
    }
  }
  list = {
    stamp,
    parsed,
    error,
    source: source ? { name: path.basename(source.file), savedAt: source.mtimeMs } : null,
  };
  matched = { key: '', value: null };
}

/** The RSVP replies, from whichever tab of the workbook holds them. */
function replyRowsFrom(buffer) {
  if (!isXlsx(buffer)) return rowsFrom(buffer);
  const sheets = readXlsxSheets(buffer);
  const found =
    sheets.find((sheet) => looksLikeReplies(sheet.rows[0])) || // the form's own tab
    sheets.find((sheet) => !parseReplies(sheet.rows).error); //   or any tab with a name, a phone, and an answer
  return (found || sheets[0]).rows;
}

/** Reads the replies file again if it changed. Never in the middle of a batch. */
function loadReplies(force) {
  const stamp = store.repliesStamp();
  if (!force && stamp === replies.stamp) return;
  if (!force && runner.busy()) return;
  const source = store.currentReplies();
  let parsed = null;
  let error = '';
  if (source) {
    try {
      parsed = parseReplies(replyRowsFrom(fs.readFileSync(source.file)), { defaultCountry: settings.defaultCountry });
      if (parsed.error) {
        error = `${path.basename(source.file)}: ${parsed.error}.`;
        parsed = null;
      }
    } catch (e) {
      error = `${path.basename(source.file)} could not be read: ${e.message}.`;
    }
  }
  replies = {
    stamp,
    parsed,
    error,
    // savedAt: when she chose the file (or put it in the folder). madeAt: when that file was last saved before then.
    source: source ? { name: path.basename(source.file), savedAt: source.mtimeMs, madeAt: store.repliesMadeAt() } : null,
  };
  matched = { key: '', value: null };
}

/** Reads reminder-dates.txt again if she changed it. Never in the middle of a batch. */
function loadDates(force) {
  if (!force && store.datesStamp() === dateInfo.stamp) return;
  if (!force && runner.busy()) return;
  const read = dates.readDates(store.loadDatesText()); // makes the file if it is not there
  dateInfo = { stamp: store.datesStamp(), days: read.days, problems: read.problems };
}

/**
 * The replies in use, or null when there are none: { from: 'sheet' | 'file', parsed, at, stamp }.
 * Once the sheet is connected, the replies come from the sheet. A downloaded copy stands in
 * only while the sheet cannot be reached, and only one she chose after that trouble began,
 * so an older download is never used without her knowing.
 */
function inUse() {
  const file =
    replies.parsed && replies.source
      ? { from: 'file', parsed: replies.parsed, at: replies.source.savedAt, stamp: 'file:' + replies.stamp }
      : null;
  if (!sheet.url) return file;
  if (web.error && file && file.at >= web.failingSince) return file;
  return web.parsed ? { from: 'sheet', parsed: web.parsed, at: web.at, stamp: 'sheet:' + web.at } : null;
}

/** Who on the list has replied, and what they said. null while there are no replies to go by. */
function getMatch() {
  const current = inUse();
  if (!current) return null;
  const key = list.stamp + '|' + current.stamp;
  if (matched.key !== key) matched = { key, value: matchReplies(list.parsed.contacts, current.parsed, links, pairs) };
  return matched.value;
}

function noSheetCopy() {
  return { parsed: null, at: 0, error: '', code: '', temporary: false, failedAt: 0, failingSince: 0 };
}

/**
 * Gets the replies from the RSVP sheet. It never throws: what went wrong is kept for the
 * page to show, and for reminderBlock to stop a reminder with. Two requests never run at
 * once; a second caller is handed the first one.
 */
function refreshSheet() {
  if (!sheet.url) return Promise.resolve();
  if (fetching) return fetching;
  const url = sheet.url;
  const began = Date.now();
  fetching = sheetLink
    .fetchReplies({ url, key: sheet.key })
    .then((got) => {
      if (sheet.url !== url) return; // she changed or cut the link in the meantime
      const parsed = parseReplies(got.rows, { defaultCountry: settings.defaultCountry, lines: got.lines });
      if (parsed.error) throw Object.assign(new Error(`Your RSVP sheet answered, but its replies could not be read: ${parsed.error}.`), { forUser: true, code: 'answer' });
      web = Object.assign(noSheetCopy(), { parsed, at: Date.now() });
      matched = { key: '', value: null };
    })
    .catch((e) => {
      if (sheet.url !== url) return;
      const words = e && e.forUser ? e.message : 'Something went wrong inside the sender: ' + ((e && e.message) || e);
      // The older copy is kept for the page to show. No reminder goes out from it.
      web = Object.assign({}, web, {
        error: words,
        code: (e && e.code) || 'failed',
        temporary: !!(e && e.temporary),
        failedAt: Date.now(),
        failingSince: web.failingSince || began,
      });
      matched = { key: '', value: null };
      store.note(`RSVP sheet: ${web.code}: ${words}${e && e.technical ? ` [${e.technical}]` : ''}`); // never the link or the key
    })
    .finally(() => {
      fetching = null;
    });
  return fetching;
}

/** Called whenever the page asks how things stand: gets the replies again when they are due. */
function keepSheetFresh() {
  if (!sheet.url || fetching || preparing || runner.busy()) return;
  const last = Math.max(web.at, web.failedAt);
  // A problem that only she can fix is not tried again as often as one that passes by itself.
  const wait = !web.error ? SHEET_EVERY_MS : web.temporary ? SHEET_RETRY_MS : SHEET_EVERY_MS;
  if (!last || Date.now() - last >= wait) refreshSheet();
}

/**
 * Right before a batch of a reminder goes out: the replies as they are in the sheet at
 * that moment. A request that was already under way began before she pressed the button,
 * so it is waited for and then a new one is made.
 */
async function latestReplies() {
  const send = getSend(currentId);
  if (!send || send.group === 'evite' || !sheet.url) return;
  if (fetching) await fetching;
  await refreshSheet();
}

function audienceContext() {
  const match = getMatch();
  return { contacts: list.parsed.contacts, match: match ? match.byPhone : null, eviteStatuses: store.statuses('evite') };
}

/** What the page is working on, with whether the evite picture goes with it. */
function currentSend() {
  const send = getSend(currentId) || getSend('evite');
  return Object.assign({}, send, {
    picture: send.group === 'evite' ? true : !!settings.pictures[send.id],
    // A test to a number that is not among the guests is filled in with made-up details.
    sample: send.group === 'yes' ? { rsvp: { adults: 2, children: 1 } } : {},
  });
}

function messageExtras() {
  return {
    eventDate: dates.longDate(dateInfo.days.EVENT_DAY, true),
    rsvpBy: dates.longDate(dateInfo.days.RSVP_LAST_DAY),
  };
}

/** How long ago, in words: "less than a minute", "25 minutes", "3 hours", "2 days". */
function ageWords(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes < 1) return 'less than a minute';
  if (minutes < 90) return count(minutes, 'minute');
  if (minutes < 48 * 60) return count(Math.floor(minutes / 60), 'hour');
  return count(Math.floor(minutes / 1440), 'day');
}

/** Why a reminder cannot go out right now, or ''. The evite is never held back by this. */
function reminderBlock(send) {
  if (!send || send.group === 'evite') return '';
  const byDate = dateBlock(send, dateInfo.days, todayYmd());
  if (byDate) return byDate;
  const current = inUse();
  const oldFile = () => {
    const age = Date.now() - current.at;
    if (age <= REPLIES_MAX_AGE_MS) return '';
    return `The replies file was chosen ${ageWords(age)} ago. Download a fresh copy from your RSVP sheet and choose it, so that nobody who has replied since then gets the wrong reminder.`;
  };
  if (sheet.url) {
    if (!web.error) return web.parsed ? '' : 'The sender is getting your RSVPs from your sheet. Try again in a moment.';
    // The sheet cannot be reached. Only a copy she downloaded and chose since then stands in for it.
    if (current && current.from === 'file') return oldFile();
    return `The sender could not get the latest RSVPs from your sheet, and no reminder goes out from older replies. ${web.error} To try again, press "Try again" under RSVP replies in step 3.`;
  }
  if (replies.error) return replies.error;
  if (!current) return 'Connect your RSVP sheet in step 3 first, so the sender knows who has replied.';
  return oldFile();
}

/** The picture that is sent: evite.jpg in her folder if there is one, else the one that came with the sender. */
function getImage() {
  const candidates = [
    store.files.evite,
    path.join(__dirname, '..', 'evite', 'engagement-evite.jpg'),
    path.join(__dirname, 'evite.jpg'),
  ];
  for (const file of candidates) {
    try {
      const s = fs.statSync(file);
      if (!s.isFile() || s.size === 0) continue;
      if (s.size > MAX_PICTURE) return { error: 'The evite picture is too large for WhatsApp (over 15 MB).' };
      return { path: file, own: file === store.files.evite };
    } catch (e) {
      // try the next place
    }
  }
  return { error: 'The evite picture was not found. Put it in your Evite sender folder with the name evite.jpg.' };
}

// ---- WhatsApp and the batch runner ------------------------------------------

let wa;
if (PRACTICE) {
  const { PracticeWhatsApp } = require('./lib/practice-whatsapp');
  wa = new PracticeWhatsApp({ speed: Number(process.env.EVITE_SENDER_SPEED) || 1 });
} else {
  const { WhatsApp } = require('./lib/whatsapp');
  wa = new WhatsApp({
    linkDir: store.files.link,
    headless: flag('hidden'),
    extraArgs: String(process.env.EVITE_SENDER_CHROME_ARGS || '').split(' ').filter(Boolean),
  });
}
wa.on('change', () => {
  if (wa.status === 'error' || wa.status === 'closed') store.note(`WhatsApp ${wa.status}: ${wa.detail}`);
});

const runner = new Runner({
  wa,
  store,
  getContacts: () => audience(getSend(currentId), audienceContext()).people,
  getEveryone: () => list.parsed.contacts,
  getMessage: () => messages[currentId],
  getImage,
  getSettings: () => settings,
  getSend: currentSend,
  getExtras: messageExtras,
  getBlock: () => reminderBlock(getSend(currentId)),
  prepare: latestReplies,
  timeScale: PRACTICE ? Number(process.env.EVITE_SENDER_SPEED) || 1 : 1,
});

// ---- what the page shows ----------------------------------------------------

function sendsView(context, today) {
  return SENDS.map((send) => {
    const who = audience(send, context);
    const results = store.statuses(send.id);
    // Sent counts everyone it went to, even a guest who has since replied and left the group it goes to.
    const sent = [...results.values()].filter((e) => e.result === 'sent').length;
    const waiting = who.people.filter((p) => !results.has(p.phone)).length;
    const plan = schedule(send, dateInfo.days, today);
    return {
      id: send.id,
      group: send.group,
      title: send.title,
      planned: plan.plannedText,
      note: plan.note,
      state: plan.state,
      away: plan.away,
      off: dateBlock(send, dateInfo.days, today), // why it is switched off, if it is
      needsReplies: send.group !== 'evite' && !context.match,
      people: who.people.length,
      sent,
      waiting,
      leftOut: leftOutWords(send, who.leftOut),
    };
  });
}

/** For two guests who RSVP together: where their RSVP stands, in words. '' while there are no replies to go by. */
function togetherWords(A, B, match) {
  if (!match) return '';
  const a = match.byPhone.get(A.phone);
  const b = match.byPhone.get(B.phone);
  if (!a && !b) return 'No RSVP from either yet';
  const ownA = !!a && a.by !== 'together';
  const ownB = !!b && b.by !== 'together';
  if (ownA && ownB) return 'Each sent an RSVP, so each goes by their own';
  const shared = ownA ? a : ownB ? b : a || b;
  const sender = ownA ? A.name : ownB ? B.name : shared.whose && shared.whose.name;
  return `${sender || 'One of their party'} sent it: ${replyWords(Object.assign({}, shared, { by: '' }))}`;
}

function repliesView() {
  const current = inUse();
  const match = getMatch();
  const now = Date.now();
  const out = {
    source: replies.source,
    error: replies.error,
    loaded: !!match,
    from: current ? current.from : '', // 'sheet' or 'file': where the replies in use came from
    // The link to the RSVP sheet. Never the link itself or the key: the page has no use for them.
    sheet: {
      connected: !!sheet.url,
      fetching: !!fetching,
      has: !!web.parsed,
      age: web.parsed ? ageWords(now - web.at) : '',
      error: sheet.url ? web.error : '',
      code: sheet.url ? web.code : '',
      failedAge: web.error ? ageWords(now - web.failedAt) : '',
      connectError,
      practiceLink: practiceSheet ? practiceSheet.url : '',
    },
    stale: false,
    age: '',
    oldWhenChosen: '', // how old the file already was when she chose it, when that is worth a warning
    counts: null,
    unmatched: [],
    linked: [],
    noReply: [],
    problems: [],
    everyone: [], // the whole list, for choosing two guests who RSVP together
    together: [], // the guests she said RSVP together
  };
  const contacts = list.parsed.contacts;
  if (contacts.length > 1) {
    if (everyone.of !== contacts) {
      // Sorted once each time the list is read, not every time the page asks how things stand.
      everyone = {
        of: contacts,
        value: contacts
          .slice(0, 3000)
          .map((c) => ({ phone: c.phone, label: `${c.name || '(no name)'}, ${c.display}` }))
          .sort((x, y) => x.label.localeCompare(y.label)),
      };
    }
    out.everyone = everyone.value;
    const onList = new Map(contacts.map((c) => [c.phone, c]));
    for (const [a, b] of pairs) {
      const A = onList.get(a);
      const B = onList.get(b);
      if (!A || !B) continue; // kept in her folder, and shown again when both are on the list
      out.together.push({
        a: { phone: A.phone, name: A.name, display: A.display },
        b: { phone: B.phone, name: B.name, display: B.display },
        words: togetherWords(A, B, match),
      });
    }
  }
  if (replies.source) {
    const age = Date.now() - replies.source.savedAt;
    out.stale = age > REPLIES_MAX_AGE_MS;
    out.age = ageWords(age);
    const before = replies.source.madeAt ? replies.source.savedAt - replies.source.madeAt : 0;
    if (before > REPLIES_MAX_AGE_MS) out.oldWhenChosen = ageWords(before);
  }
  if (!match) return out;
  // The count is of RSVPs. A guest who goes by another guest's RSVP adds nothing to it.
  const own = [...match.byPhone.values()].filter((m) => m.by !== 'together');
  const latest = own.concat(match.unmatched);
  out.counts = {
    rows: current.parsed.total,
    yes: latest.filter((r) => r.answer === 'yes').length,
    no: latest.filter((r) => r.answer === 'no').length,
    unclear: latest.filter((r) => r.answer === 'unclear').length,
    onList: own.length,
    repeated: match.repeated,
  };
  out.unmatched = match.unmatched
    .slice(0, 300)
    .map((r) => ({ key: r.key, line: r.line, name: r.name, display: formatPhone(r.phone), reply: replyWords(r) }));
  for (const c of list.parsed.contacts) {
    const m = match.byPhone.get(c.phone);
    // Replies that came from another phone: matched by name, or by her.
    if (m && (m.by === 'hand' || m.by === 'name')) {
      out.linked.push({ key: m.key, by: m.by, name: c.name, display: c.display, replyName: m.replyName, replyDisplay: formatPhone(m.replyPhone), reply: replyWords(m) });
    }
    // The guests a reply from another phone could belong to.
    if ((!m || m.by === 'together') && out.unmatched.length && out.noReply.length < 1000) out.noReply.push({ phone: c.phone, name: c.name, display: c.display });
  }
  out.problems = current.parsed.problems.slice(0, 100);
  return out;
}

function view() {
  loadList(false);
  loadReplies(false);
  loadDates(false);
  keepSheetFresh();
  if (store.logBlocked) store.writeLog();
  const send = currentSend();
  const context = audienceContext();
  const who = audience(send, context);
  const statuses = store.statuses(send.id);
  const run = runner.view();
  const today = todayYmd();
  // A reminder's table shows who it goes to now, and after them anyone who already has a result
  // for it but has since left that group (a guest who replied after being reminded).
  const now = new Set(who.people.map((c) => c.phone));
  const earlier = send.group === 'evite' ? [] : list.parsed.contacts.filter((c) => statuses.has(c.phone) && !now.has(c.phone));
  const people = who.people.concat(earlier).map((c) => {
    const e = statuses.get(c.phone);
    let status = e ? e.result : 'waiting';
    let detail = e ? e.detail || '' : '';
    if (status === 'started') {
      status = 'unsure';
      detail = 'The sender closed while this message was going out. Check the chat in WhatsApp';
    }
    if (run.current && run.current.phone === c.phone) status = run.current.step;
    return {
      name: c.name,
      phone: c.phone,
      display: c.display,
      line: c.line,
      status,
      detail,
      at: e ? e.at : '',
      reply: context.match ? replyWords(context.match.get(c.phone)) : '',
    };
  });
  const counts = { waiting: 0, sent: 0, not_on_whatsapp: 0, look: 0 };
  for (const p of people) {
    if (p.status === 'sent') counts.sent++;
    else if (p.status === 'not_on_whatsapp') counts.not_on_whatsapp++;
    else if (p.status === 'waiting' || p.status === 'checking' || p.status === 'sending') counts.waiting++;
    else counts.look++;
  }
  const next = runner.busy() ? [] : runner.nextBatch();
  const fallback = Object.assign({ name: 'Asha', phone: '' }, send.sample);
  const sample = next[0] || who.people[0] || (send.group === 'evite' ? list.parsed.contacts[0] : null) || fallback;
  const image = getImage();
  const text = messages[send.id];
  const preview = renderMessage(text, sample, messageExtras());
  const plan = schedule(send, dateInfo.days, today);
  const record = store.record();
  return {
    app: 'evite-sender',
    practice: PRACTICE,
    folder: store.dir,
    damaged: store.damaged,
    logBlocked: store.logBlocked,
    whatsapp: {
      status: wa.status,
      detail: wa.detail,
      me: wa.me,
      meDisplay: wa.me ? formatPhone(wa.me) : '',
      helper: wa.helperVersion,
      browser: wa.browser || 'Chrome',
    },
    list: {
      source: list.source,
      error: list.error,
      columns: list.parsed.columns,
      problems: list.parsed.problems,
      rows: list.parsed.total,
      count: list.parsed.contacts.length,
      counts,
    },
    replies: repliesView(),
    dates: {
      file: path.basename(store.files.dates),
      problems: dateInfo.problems.map((p) => p.text),
      eventDay: dates.longDate(dateInfo.days.EVENT_DAY, true),
      rsvpLastDay: dates.longDate(dateInfo.days.RSVP_LAST_DAY),
      today: dates.longDate(today, true),
      pretend: !!PRETEND_TODAY,
    },
    sends: sendsView(context, today),
    send: {
      id: send.id,
      group: send.group,
      title: send.title,
      picture: send.picture,
      people: who.people.length, // how many it goes to as things stand
      planned: plan.plannedText,
      plannedDay: plan.planned,
      state: plan.state,
      away: plan.away,
      leftOut: leftOutWords(send, who.leftOut),
    },
    people,
    message: {
      send: send.id,
      text,
      own: text.trim() !== DEFAULTS[send.id].trim(), // she has reworded it
      preview,
      previewFor: sample.name || '',
      limit: send.picture ? CAPTION_LIMIT : TEXT_LIMIT,
      nameless: /\{name\}/i.test(text) ? people.filter((p) => !p.name).length : 0,
      leftovers: leftovers(preview),
    },
    image: { ok: !image.error, error: image.error || '', own: !!image.own },
    settings,
    limits: LIMITS,
    run: Object.assign({}, run, {
      preparing, // the latest replies are being fetched, right before a batch
      nextBatch: next.map((c) => ({ name: c.name, phone: c.phone, display: c.display })),
      whyNot: runner.whyNot(),
      whyNotTest: runner.whyNot(true),
    }),
    tests: store
      .tests(send.id)
      .slice(-4)
      .map((e) => ({ at: e.at, display: formatPhone(e.phone), result: e.result, detail: e.detail || '' })),
    // What "Start fresh" would clear, and whether she must type the words first.
    record: Object.assign(record, { typeFirst: record.sentPeople > FRESH_TYPED_ABOVE, words: FRESH_WORDS }),
  };
}

// ---- what the buttons do ----------------------------------------------------

async function act(name, body) {
  // While the latest replies are being fetched for a batch, everything else waits, as it does during a batch.
  const working = () => runner.busy() || preparing;
  if (preparing && ['test', 'send', 'clear', 'mark-sent', 'skip'].includes(name)) throw userError('The sender is already working.');
  switch (name) {
    case 'list': {
      if (working()) throw userError('Wait until the sender has stopped.');
      let buffer;
      if (typeof body.base64 === 'string') buffer = Buffer.from(body.base64, 'base64');
      else buffer = Buffer.from(String(body.text || ''), 'utf8');
      if (!buffer.length) throw userError('That list is empty.');
      let parsed;
      try {
        const rows = rowsFrom(buffer);
        if (looksLikeReplies(rows[0])) {
          throw userError('This looks like the RSVP replies sheet, not your contact list. The replies go under "RSVP replies" in step 3. Nothing was changed.');
        }
        parsed = parseRows(rows, { defaultCountry: settings.defaultCountry });
      } catch (e) {
        throw userError(e.forUser ? e.message : `That file could not be read: ${e.message}.`);
      }
      if (!parsed.contacts.length) {
        const why = parsed.problems[0] ? parsed.problems[0].problem : 'No names and phone numbers were found';
        throw userError(`${why}. Nothing was changed.`);
      }
      store.saveList(isXlsx(buffer) ? 'xlsx' : 'csv', isXlsx(buffer) ? buffer : decodeText(buffer));
      loadList(true);
      return {};
    }
    case 'replies': {
      if (working()) throw userError('Wait until the sender has stopped.');
      if (sheet.url && !web.error) {
        throw userError('The sender is connected to your RSVP sheet and gets the replies by itself. A downloaded copy is only for when the sheet cannot be reached. Nothing was changed.');
      }
      let buffer;
      if (typeof body.base64 === 'string') buffer = Buffer.from(body.base64, 'base64');
      else buffer = Buffer.from(String(body.text || ''), 'utf8');
      if (!buffer.length) throw userError('That file is empty.');
      let parsed;
      try {
        parsed = parseReplies(replyRowsFrom(buffer), { defaultCountry: settings.defaultCountry });
      } catch (e) {
        throw userError(e.forUser ? e.message : `That file could not be read: ${e.message}.`);
      }
      if (parsed.error) throw userError(`${parsed.error}. Nothing was changed.`);
      // The page passes on when the file was last saved, so that it can warn about an old download.
      store.saveReplies(isXlsx(buffer) ? 'xlsx' : 'csv', isXlsx(buffer) ? buffer : decodeText(buffer), Number(body.modified));
      loadReplies(true);
      return {};
    }
    case 'sheet-connect': {
      // She pasted the web app link of her RSVP script. With no link: connect again with the link the sender has.
      if (working()) throw userError('Wait until the sender has stopped.');
      const typed = body.link === undefined || body.link === '' ? sheet.url : body.link;
      const link = sheetLink.checkLink(typed, PRACTICE);
      if (!link.ok) {
        connectError = link.problem;
        throw userError(link.problem);
      }
      if (fetching) await fetching;
      if (working()) throw userError('Wait until the sender has stopped.');
      // The key is made once and saved before it is used, so that it can never be lost after the script has taken it.
      const key = sheet.key || sheetLink.newKey();
      if (!sheet.key) {
        try {
          store.saveSheetLink({ url: sheet.url, key });
        } catch (e) {
          throw userError(`Could not save to rsvp-sheet-link.json in your folder (${e.message}). Nothing was changed.`);
        }
        sheet = { url: sheet.url, key };
      }
      let got;
      try {
        // Held in "fetching" while it runs, so that no other request to the sheet starts beside it.
        const attempt = sheetLink.fetchReplies({ url: link.url, key, pair: true });
        fetching = attempt.then(
          () => {},
          () => {}
        ).finally(() => {
          fetching = null;
        });
        got = await attempt;
        await fetching;
      } catch (e) {
        connectError = e.forUser ? e.message : 'Something went wrong inside the sender: ' + e.message;
        store.note(`RSVP sheet, connecting: ${e.code || 'failed'}: ${connectError}${e.technical ? ` [${e.technical}]` : ''}`);
        throw userError(connectError);
      }
      const parsed = parseReplies(got.rows, { defaultCountry: settings.defaultCountry, lines: got.lines });
      if (parsed.error) {
        connectError = `Your RSVP sheet answered, but its replies could not be read: ${parsed.error}.`;
        throw userError(connectError);
      }
      store.saveSheetLink({ url: link.url, key });
      sheet = { url: link.url, key };
      web = Object.assign(noSheetCopy(), { parsed, at: Date.now() });
      connectError = '';
      matched = { key: '', value: null };
      return {};
    }
    case 'sheet-refresh': {
      if (working()) throw userError('Wait until the sender has stopped.');
      if (!sheet.url) throw userError('Connect your RSVP sheet first.');
      if (fetching) await fetching;
      await refreshSheet();
      if (web.error) throw userError(web.error);
      return {};
    }
    case 'sheet-disconnect': {
      if (working()) throw userError('Wait until the sender has stopped.');
      // The key is kept, so that connecting again later needs nothing done in the script.
      store.saveSheetLink({ url: '', key: sheet.key });
      sheet = { url: '', key: sheet.key };
      web = noSheetCopy();
      connectError = '';
      matched = { key: '', value: null };
      return {};
    }
    case 'link-reply': {
      // She says whose reply this is: a reply sent from a phone that is not on her list.
      if (working()) throw userError('Wait until the sender has stopped.');
      const match = getMatch();
      const key = String(body.key || '');
      const phone = String(body.phone || '');
      const person = list.parsed.contacts.find((c) => c.phone === phone);
      if (!match || !match.unmatched.some((r) => r.key === key)) throw userError('That reply is no longer waiting to be matched.');
      if (!person) throw userError('That person is not on the list.');
      const has = match.byPhone.get(phone);
      // A guest who only goes by another guest's RSVP can still be given a reply of their own.
      if (has && has.by !== 'together') throw userError(`${person.name || 'That person'} already has a reply.`);
      links = Object.assign({}, links, { [key]: phone });
      store.saveLinks(links);
      matched = { key: '', value: null };
      return {};
    }
    case 'unlink-reply': {
      if (working()) throw userError('Wait until the sender has stopped.');
      const key = String(body.key || '');
      if (!(key in links)) throw userError('That reply was not matched by you.');
      links = Object.assign({}, links);
      delete links[key];
      store.saveLinks(links);
      matched = { key: '', value: null };
      return {};
    }
    case 'pair-add': {
      // Two guests on her list who RSVP together (a couple she listed separately): an RSVP from one counts for both.
      if (working()) throw userError('Wait until the sender has stopped.');
      const a = String(body.a || '');
      const b = String(body.b || '');
      const A = list.parsed.contacts.find((c) => c.phone === a);
      const B = list.parsed.contacts.find((c) => c.phone === b);
      if (!A || !B) throw userError('Choose two guests from your list.');
      if (a === b) throw userError('Choose two different guests.');
      if (pairs.some((p) => (p[0] === a && p[1] === b) || (p[0] === b && p[1] === a))) {
        throw userError(`${A.name || 'That guest'} and ${B.name || 'the other guest'} are already marked as RSVPing together.`);
      }
      if (pairs.length >= 2000) throw userError('There is no room for more pairs.');
      const next = pairs.concat([[a, b]]);
      store.savePairs(next);
      pairs = next;
      matched = { key: '', value: null };
      return {};
    }
    case 'pair-remove': {
      if (working()) throw userError('Wait until the sender has stopped.');
      const a = String(body.a || '');
      const b = String(body.b || '');
      const next = pairs.filter((p) => !((p[0] === a && p[1] === b) || (p[0] === b && p[1] === a)));
      if (next.length === pairs.length) throw userError('Those two are not marked as RSVPing together.');
      store.savePairs(next);
      pairs = next;
      matched = { key: '', value: null };
      return {};
    }
    case 'choose-send': {
      if (working()) throw userError('Wait until the sender has stopped.');
      const send = getSend(body.id);
      if (!send) throw userError('The page asked for something the sender does not know.');
      if (currentId !== send.id) runner.notice = null; // the last result line belonged to what was chosen before
      currentId = send.id;
      return {};
    }
    case 'picture': {
      if (working()) throw userError('Wait until the sender has stopped.');
      const send = getSend(currentId);
      if (send.group === 'evite') throw userError('The evite always goes with its picture.');
      settings = store.saveSettings({ pictures: Object.assign({}, settings.pictures, { [send.id]: !!body.on }) });
      return {};
    }
    case 'reload':
      loadList(true);
      loadReplies(true);
      loadDates(true);
      return {};
    case 'message': {
      // The page names the message it was typing in, so a slow save never lands on another one.
      const send = getSend(body.send === undefined ? currentId : body.send);
      if (!send) throw userError('The page asked for something the sender does not know.');
      messages[send.id] = String(body.text == null ? '' : body.text).replace(/\r\n?/g, '\n');
      store.saveMessage(messages[send.id], send.id);
      return {};
    }
    case 'message-default': {
      // Back to the wording that comes with the sender. Her own version is put away, not thrown out.
      if (working()) throw userError('Wait until the sender has stopped.');
      const send = getSend(body.send === undefined ? currentId : body.send);
      if (!send) throw userError('The page asked for something the sender does not know.');
      try {
        store.forgetMessage(send.id, true);
      } catch (e) {
        throw userError(e.message + '. Nothing was changed.');
      }
      messages[send.id] = DEFAULTS[send.id];
      return {};
    }
    case 'start-fresh': {
      if (working()) throw userError('Wait until the sender has stopped, then start fresh.');
      if (store.damaged) throw userError(store.damaged);
      const record = store.record();
      if (!record.events) throw userError('The log is already empty. There is nothing to clear.');
      // The page says how much it showed her, so that this never clears more than she saw.
      if (Number(body.events) !== record.events) throw userError('The log changed while this was on the screen. Look at it again, then start fresh.');
      if (record.sentPeople > FRESH_TYPED_ABOVE && String(body.typed || '').trim().toUpperCase() !== FRESH_WORDS) {
        throw userError(`Type ${FRESH_WORDS} in the box first. Nothing was cleared.`);
      }
      let kept;
      try {
        kept = store.startFresh();
      } catch (e) {
        throw userError(e.message + '. Nothing was cleared.');
      }
      runner.notice = null; // the last result line was about what is now cleared
      return { kept };
    }
    case 'settings':
      if (working()) throw userError('Wait until the sender has stopped.');
      settings = store.saveSettings(body || {});
      loadList(true);
      loadReplies(true);
      refreshSheet(); // phone numbers in the replies are read by the same settings
      return {};
    case 'connect':
      wa.connect().catch((e) => store.note('connect: ' + (e && e.stack ? e.stack : e)));
      return {};
    case 'unlink':
      if (working()) throw userError('Wait until the sender has stopped.');
      try {
        await wa.unlink();
      } catch (e) {
        throw userError('Could not unlink from here. On your phone, open WhatsApp, go to Linked devices, and log this computer out.');
      }
      return {};
    case 'test':
      runner.sendTest(Array.isArray(body.numbers) ? body.numbers : String(body.numbers || '').split(/[,;\n]+/));
      return {};
    case 'send': {
      if (runner.busy()) throw userError('The sender is already working.');
      // The page says which message the batch on its screen is for. It must still be the one chosen here.
      const wanted = currentId;
      if (body.send !== undefined && body.send !== wanted) throw userError('What is being sent was changed. Look at the batch again, then send it.');
      // A reminder whose planned day has not come goes out only when the page says she confirmed that very day.
      const plan = schedule(getSend(wanted), dateInfo.days, todayYmd());
      if (plan.state === 'future' && body.early !== plan.planned) {
        throw userError(`This reminder is planned for ${plan.plannedText}, which has not come yet. Press the send button again and confirm, if you want it to go today.`);
      }
      const first = runner.whyNot(true); // WhatsApp, the picture, the message: no need to ask the sheet if one of these is in the way
      if (first) throw userError(first);
      // For a reminder: the replies as they are in the sheet right now. If someone has replied
      // since the batch was shown, the batch no longer matches, and she is shown the new one.
      preparing = true;
      try {
        await latestReplies();
      } finally {
        preparing = false;
      }
      if (currentId !== wanted) throw userError('What is being sent was changed. Look at the batch again, then send it.');
      runner.sendBatch(body.phones);
      return {};
    }
    case 'stop':
      runner.stop();
      return {};
    case 'keep-going':
      runner.setKeepGoing(!!body.on);
      return {};
    case 'clear':
      runner.clear(String(body.phone || ''));
      return {};
    case 'mark-sent':
      runner.markSent(String(body.phone || ''));
      return {};
    case 'skip':
      runner.skip(String(body.phone || ''));
      return {};
    case 'open': {
      if (body.what === 'log') {
        store.writeLog();
        if (!system.openPath(store.files.log)) throw userError(`Could not open the log. It is here: ${store.files.log}`);
      } else if (body.what === 'dates') {
        store.loadDatesText(); // makes the file if it is not there yet
        if (!system.openPath(store.files.dates)) throw userError(`Could not open the dates file. It is here: ${store.files.dates}`);
      } else if (!system.openPath(store.dir)) {
        throw userError(`Could not open the folder. It is here: ${store.dir}`);
      }
      return {};
    }
    case 'quit':
      setTimeout(() => shutdown(0), 150);
      return {};
    default:
      throw userError('The page asked for something the sender does not know.');
  }
}

// ---- the little web server, for this computer only --------------------------

function reply(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(userError('That file is too large (over 8 MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (e) {
        reject(userError('The page sent something the sender could not read.'));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  // Only pages opened on this computer, at this address, may talk to the sender.
  const host = String(req.headers.host || '');
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    return reply(res, 403, { error: 'Open the sender from this computer.' });
  }
  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname === '/') {
    const html = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8').replace('__TOKEN__', TOKEN);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    });
    return res.end(html);
  }
  if (req.method === 'GET' && url.pathname === '/evite.jpg') {
    const image = getImage();
    if (image.error) return reply(res, 404, { error: image.error });
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
    return fs.createReadStream(image.path).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/api/ping') return reply(res, 200, { app: 'evite-sender' });
  if (!url.pathname.startsWith('/api/')) return reply(res, 404, { error: 'Not found.' });

  // Every button press must carry the key that only this page was given.
  if (req.headers['x-evite-sender'] !== TOKEN) {
    return reply(res, 403, { error: 'This page is out of date. Reload it.' });
  }
  if (req.method === 'GET' && url.pathname === '/api/state') return reply(res, 200, view());
  if (req.method !== 'POST') return reply(res, 405, { error: 'Not allowed.' });

  const body = await readBody(req);
  const result = await act(url.pathname.slice('/api/'.length), body || {});
  return reply(res, 200, Object.assign({ ok: true }, result, { state: view() }));
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!e || !e.forUser) store.note('page request failed: ' + (e && e.stack ? e.stack : e));
    if (res.headersSent) return res.end();
    reply(res, e && e.forUser ? 400 : 500, {
      error: e && e.forUser ? e.message : 'Something went wrong inside the sender: ' + ((e && e.message) || e),
    });
  });
});

function pageUrl() {
  return `http://127.0.0.1:${port}/`;
}

function alreadyRunning(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/ping', timeout: 1500 }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve(/"evite-sender"/.test(text)));
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

let closing = false;
async function shutdown(code) {
  if (closing) return;
  closing = true;
  const force = setTimeout(() => process.exit(code), 6000);
  force.unref();
  try {
    if (practiceSheet) await practiceSheet.close();
    await wa.close();
  } catch (e) {
    // closing anyway
  }
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 500).unref();
}

/** The first look at the RSVP sheet, when the sender opens. */
function startSheet() {
  if (!PRACTICE) {
    // A link from a practice run never reaches the real sender, and the other way round.
    if (sheet.url && !sheetLink.checkLink(sheet.url, false).ok) sheet = { url: '', key: sheet.key };
    refreshSheet();
    return;
  }
  // Practice mode: a stand-in sheet on this computer, with made-up replies. Its address
  // changes each time, so a connection from an earlier practice run is pointed at the new one.
  require('./lib/practice-sheet')
    .startPracticeSheet(store.dir)
    .then((stand) => {
      practiceSheet = stand;
      if (practiceWasConnected && !sheet.url) {
        sheet = { url: stand.url, key: sheet.key };
        refreshSheet();
      }
    })
    .catch((e) => store.note('practice sheet: ' + (e && e.stack ? e.stack : e)));
}

function started() {
  port = server.address().port;
  loadList(true);
  loadReplies(true);
  loadDates(true);
  console.log('');
  console.log(PRACTICE ? '  Evite sender is running in PRACTICE MODE. Nothing is sent to anyone.' : '  Evite sender is running.');
  console.log('');
  console.log(`  Its page:     ${pageUrl()}`);
  console.log(`  Your folder:  ${store.dir}`);
  console.log('');
  console.log('  Keep this window open while you send. To finish, press Quit on the page.');
  console.log('');
  system.keepAwake();
  startSheet();
  if (!flag('no-open')) system.openUrl(pageUrl());
  if (!flag('no-connect')) wa.connect().catch((e) => store.note('connect: ' + (e && e.stack ? e.stack : e)));
}

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE' && port === WANTED_PORT) {
    if (await alreadyRunning(WANTED_PORT)) {
      console.log('\n  The evite sender is already open. Showing its page.\n');
      if (!flag('no-open')) system.openUrl(`http://127.0.0.1:${WANTED_PORT}/`);
      process.exit(0);
    }
    port = 0; // something else uses that port: take any free one
    server.listen(0, '127.0.0.1', started);
    return;
  }
  console.error('\n  The evite sender could not start: ' + e.message + '\n');
  process.exit(1);
});

// The WhatsApp helper can throw from deep inside. Write it down and keep running,
// so a batch that is under way still gets its results recorded.
process.on('unhandledRejection', (e) => store.note('unhandled: ' + (e && e.stack ? e.stack : e)));
process.on('uncaughtException', (e) => store.note('uncaught: ' + (e && e.stack ? e.stack : e)));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(0));

server.listen(WANTED_PORT, '127.0.0.1', started);
