'use strict';

/*
 * Everything the sender keeps lives in one folder on this computer, outside
 * the code folder, so the contact list can never end up in the repository:
 *
 *   contacts.xlsx        the contact list, as an Excel workbook, or
 *   contacts.csv         the contact list, as a CSV file (the newer of the two is used)
 *   rsvp-sheet-link.json the link to the RSVP sheet and this computer's private key for it
 *                        (the replies themselves are fetched when needed and never saved)
 *   replies.xlsx / .csv  a downloaded copy of the RSVP replies, for when the sheet cannot be reached
 *   replies-info.json    how old that file was when she chose it
 *   reminder-dates.txt   the dates: the engagement, the last day to RSVP, and each reminder
 *   reply-links.json     replies she matched to a guest by hand (a reply from another phone)
 *   rsvp-together.json   guests she said RSVP together (a couple listed as two guests)
 *   message.txt          the message that goes with the evite
 *   message-yes-1.txt    the message of a reminder she reworded (rsvp-1, rsvp-2, yes-1, yes-2)
 *   send-log.csv         the log, rewritten after every result (open it in Excel or Numbers)
 *   sender-memory.json   who has already been sent the evite and each reminder (do not delete)
 *   old-logs/            the log and the memory from before each "Start fresh", one folder a time
 *   settings.json        the pace settings
 *   whatsapp-link/       the link between this computer and WhatsApp
 *   sender-trouble.txt   technical notes about anything that went wrong
 *   evite.jpg            optional: a picture to send instead of the one that comes with the sender
 */

const fs = require('fs');
const path = require('path');
const { formatPhone } = require('./contacts');
const { SENDS, getSend, sendLabel } = require('./sends');
const { datesFileText, upgradeDatesText } = require('./dates');

const DEFAULT_SETTINGS = {
  batchSize: 10,
  gapMinSec: 20,
  gapMaxSec: 50,
  breakMinMin: 5,
  breakMaxMin: 10,
  defaultCountry: '1',
};

const LIMITS = {
  batchSize: [1, 20],
  gapMinSec: [10, 600],
  gapMaxSec: [10, 900],
  breakMinMin: [1, 120],
  breakMaxMin: [1, 180],
};

const RESULT_LABELS = {
  sent: 'Sent',
  not_on_whatsapp: 'Not on WhatsApp',
  skipped: 'Skipped',
  failed: 'Failed, not sent',
  unsure: 'Unsure, check the chat',
  started: 'Started, no result recorded',
  cleared: 'Cleared to try again',
  test_sent: 'Test sent',
  test_not_on_whatsapp: 'Test: not on WhatsApp',
  test_skipped: 'Test skipped',
  test_failed: 'Test failed, not sent',
  test_unsure: 'Test unsure, check the chat',
};

function cleanSettings(input) {
  const src = Object.assign({}, DEFAULT_SETTINGS, input || {});
  const out = {};
  for (const key of Object.keys(LIMITS)) {
    const [low, high] = LIMITS[key];
    const n = Math.round(Number(src[key]));
    out[key] = Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : DEFAULT_SETTINGS[key];
  }
  out.gapMaxSec = Math.max(out.gapMaxSec, out.gapMinSec);
  out.breakMaxMin = Math.max(out.breakMaxMin, out.breakMinMin);
  out.defaultCountry = String(src.defaultCountry || '').replace(/\D/g, '').slice(0, 3) || '1';
  // Whether the evite picture goes with each reminder. The evite itself always has it.
  out.pictures = {};
  const chosen = src.pictures && typeof src.pictures === 'object' ? src.pictures : {};
  for (const send of SENDS) {
    if (send.group === 'evite') continue;
    out.pictures[send.id] = typeof chosen[send.id] === 'boolean' ? chosen[send.id] : send.picture;
  }
  return out;
}

/** Events written before there were reminders have no "send" on them: they are the evite. */
function sendOf(event) {
  return (event && event.send) || 'evite';
}

/** A short wait that holds everything still, used only between tries at saving a file. */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function localStamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const two = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ` +
    `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
  );
}

function csvCell(value, guard) {
  let s = String(value == null ? '' : value);
  // A cell that starts with one of these is read as a formula by spreadsheet programs.
  if (guard && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

class Store {
  constructor(dir) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    this.files = {
      contactsCsv: path.join(this.dir, 'contacts.csv'),
      contactsXlsx: path.join(this.dir, 'contacts.xlsx'),
      repliesCsv: path.join(this.dir, 'replies.csv'),
      repliesXlsx: path.join(this.dir, 'replies.xlsx'),
      repliesInfo: path.join(this.dir, 'replies-info.json'),
      sheetLink: path.join(this.dir, 'rsvp-sheet-link.json'),
      dates: path.join(this.dir, 'reminder-dates.txt'),
      links: path.join(this.dir, 'reply-links.json'),
      together: path.join(this.dir, 'rsvp-together.json'),
      trouble: path.join(this.dir, 'sender-trouble.txt'),
      message: path.join(this.dir, 'message.txt'),
      settings: path.join(this.dir, 'settings.json'),
      memory: path.join(this.dir, 'sender-memory.json'),
      log: path.join(this.dir, 'send-log.csv'),
      link: path.join(this.dir, 'whatsapp-link'),
      evite: path.join(this.dir, 'evite.jpg'),
    };
    this.damaged = '';
    this.logBlocked = false;
    this.events = this._loadMemory();
    if (!this.damaged) this.writeLog();
  }

  // ---- small file helpers -------------------------------------------------

  _read(file) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (e) {
      return null;
    }
  }

  /**
   * Writes a file so that it is never left half-written: first to a spare
   * file, which then takes the real file's place. On Windows a virus scanner
   * can hold a fresh file for a moment, so the swap is tried a few times.
   */
  _writeAtomic(file, text) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, text);
    let lastError;
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (e) {
        lastError = e;
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) break;
        pause(80);
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch (e) {
      // leave the spare file; it is harmless
    }
    throw lastError;
  }

  // ---- contact list, message, settings ------------------------------------

  /** The newer of <base>.xlsx and <base>.csv in the folder, or null. */
  _current(base) {
    let best = null;
    for (const kind of ['xlsx', 'csv']) {
      const file = path.join(this.dir, `${base}.${kind}`);
      try {
        const s = fs.statSync(file);
        if (s.isFile() && (!best || s.mtimeMs > best.mtimeMs)) best = { kind, file, mtimeMs: s.mtimeMs, size: s.size };
      } catch (e) {
        // no such file
      }
    }
    return best;
  }

  /** Saves <base>.<kind>. The file it replaces is kept beside it as <base>.previous.<kind>. */
  _save(base, kind, data) {
    const target = path.join(this.dir, `${base}.${kind}`);
    for (const k of ['xlsx', 'csv']) {
      const file = path.join(this.dir, `${base}.${k}`);
      if (!fs.existsSync(file)) continue;
      const previous = path.join(this.dir, `${base}.previous.${k}`);
      if (file === target) fs.copyFileSync(file, previous);
      else fs.renameSync(file, previous);
    }
    this._writeAtomic(target, data);
  }

  /** The contact list file in use: contacts.xlsx or contacts.csv, whichever was saved last. */
  currentList() {
    return this._current('contacts');
  }

  listStamp() {
    const c = this.currentList();
    return c ? `${c.kind}:${c.mtimeMs}:${c.size}` : 'none';
  }

  /** Saves a new contact list (kind is 'xlsx' or 'csv'). */
  saveList(kind, data) {
    this._save('contacts', kind === 'xlsx' ? 'xlsx' : 'csv', data);
  }

  /** The RSVP replies file in use: replies.xlsx or replies.csv, whichever was saved last. */
  currentReplies() {
    return this._current('replies');
  }

  repliesStamp() {
    const c = this.currentReplies();
    return c ? `${c.kind}:${c.mtimeMs}:${c.size}` : 'none';
  }

  /**
   * Saves a new replies file. madeAt is when the file she chose was last saved
   * on her computer, as her browser reports it. It is kept beside the file, so
   * that the page can warn her when she chose an old download.
   */
  saveReplies(kind, data, madeAt) {
    this._save('replies', kind === 'xlsx' ? 'xlsx' : 'csv', data);
    const known = Number.isFinite(madeAt) && madeAt > Date.UTC(2020, 0, 1) && madeAt < Date.now();
    try {
      this._writeAtomic(this.files.repliesInfo, JSON.stringify({ file: this.repliesStamp(), madeAt: known ? madeAt : null }) + '\n');
    } catch (e) {
      // only the warning about an old download is lost
    }
  }

  /** When the replies file in use was last saved before she chose it, or null if that is not known. */
  repliesMadeAt() {
    try {
      const info = JSON.parse(this._read(this.files.repliesInfo) || '{}');
      return info.file === this.repliesStamp() && Number.isFinite(info.madeAt) ? info.madeAt : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * The link to the RSVP sheet: { url, key }. url is '' until she connects it.
   * key is this computer's private key for the sheet's script. It is made once and
   * kept even when she disconnects, so that connecting again needs no step in the script.
   */
  loadSheetLink() {
    const out = { url: '', key: '' };
    try {
      const saved = JSON.parse(this._read(this.files.sheetLink) || '{}');
      if (saved && typeof saved.key === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(saved.key)) out.key = saved.key;
      if (out.key && typeof saved.url === 'string' && /^https?:\/\/[^\s]{10,300}$/.test(saved.url)) out.url = saved.url;
    } catch (e) {
      // an unreadable file means not connected; she connects again
    }
    return out;
  }

  saveSheetLink(link) {
    const text = JSON.stringify({ url: (link && link.url) || '', key: (link && link.key) || '' }, null, 2) + '\n';
    this._writeAtomic(this.files.sheetLink, text);
  }

  /** The replies she matched to a guest by hand: { last ten digits of the number on the RSVP: the guest's number on the list }. */
  loadLinks() {
    const out = {};
    try {
      const saved = JSON.parse(this._read(this.files.links) || '{}');
      for (const key of Object.keys(saved || {})) {
        if (/^\d{10}$/.test(key) && typeof saved[key] === 'string' && /^\d{7,15}$/.test(saved[key])) out[key] = saved[key];
      }
    } catch (e) {
      // an unreadable file means no links; nothing is sent on a guess
    }
    return out;
  }

  saveLinks(links) {
    this._writeAtomic(this.files.links, JSON.stringify(links || {}, null, 2) + '\n');
  }

  /** The guests she said RSVP together: [[a guest's number on the list, another guest's number on the list], ...]. */
  loadPairs() {
    const out = [];
    try {
      const saved = JSON.parse(this._read(this.files.together) || '[]');
      const seen = new Set();
      for (const pair of Array.isArray(saved) ? saved : []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [a, b] = pair;
        if (typeof a !== 'string' || typeof b !== 'string' || !/^\d{7,15}$/.test(a) || !/^\d{7,15}$/.test(b) || a === b) continue;
        const key = [a, b].sort().join('+');
        if (seen.has(key) || out.length >= 2000) continue;
        seen.add(key);
        out.push([a, b]);
      }
    } catch (e) {
      // an unreadable file means no pairs: each guest then goes by their own RSVP only
    }
    return out;
  }

  savePairs(pairs) {
    this._writeAtomic(this.files.together, JSON.stringify(pairs || [], null, 2) + '\n');
  }

  /**
   * reminder-dates.txt, made with the starting dates if it is not there yet. A file from
   * when there were three reminders of each kind is brought up to date once (see upgradeDatesText).
   */
  loadDatesText() {
    const saved = this._read(this.files.dates);
    if (saved !== null) {
      const newer = upgradeDatesText(saved);
      if (newer === null) return saved;
      try {
        this._writeAtomic(this.files.dates, newer);
        this.note('reminder-dates.txt was brought up to date: two reminders to RSVP and two for guests who said yes.');
      } catch (e) {
        // the new dates still apply while the sender runs
      }
      return newer;
    }
    const text = datesFileText();
    try {
      this._writeAtomic(this.files.dates, text);
    } catch (e) {
      // the starting dates still apply
    }
    return text;
  }

  datesStamp() {
    try {
      const s = fs.statSync(this.files.dates);
      return `${s.mtimeMs}:${s.size}`;
    } catch (e) {
      return 'none';
    }
  }

  note(text) {
    try {
      fs.appendFileSync(this.files.trouble, `[${localStamp(new Date().toISOString())}] ${text}\n`);
    } catch (e) {
      // the notes are only a convenience
    }
  }

  /** message.txt for the evite, message-yes-1.txt and so on for the reminders. */
  messageFile(sendId) {
    const send = getSend(sendId);
    if (!send || send.group === 'evite') return this.files.message;
    return path.join(this.dir, `message-${send.id}.txt`);
  }

  /**
   * The message as she last saved it. Until she changes a message, the wording
   * that comes with the sender is used and no file is made, so better wording
   * in a newer copy of the sender is not held back by an old file.
   * earlier(text) says whether a text is a wording that came with an older copy of
   * the sender. A saved message that is still one of those was never hers, so the
   * new wording takes its place.
   */
  loadMessage(defaultText, sendId, earlier) {
    const file = this.messageFile(sendId);
    const saved = this._read(file);
    if (saved === null) return defaultText;
    // Notepad on Windows may add a marker at the start and its own line endings.
    const text = saved.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const same = (a, b) => String(a).trim() === String(b).trim();
    if (same(text, defaultText) || (typeof earlier === 'function' && earlier(text))) {
      try {
        this.forgetMessage(sendId, false);
      } catch (e) {
        // the new wording is used all the same
      }
      return defaultText;
    }
    return text;
  }

  saveMessage(text, sendId) {
    this._writeAtomic(this.messageFile(sendId), String(text == null ? '' : text));
  }

  /**
   * Back to the wording that comes with the sender: the saved message is taken out of the way.
   * With keep, it is put aside under a name ending in ".previous.txt" (her own wording, in case
   * she wants it back). Without, it is removed.
   */
  forgetMessage(sendId, keep) {
    const file = this.messageFile(sendId);
    if (!fs.existsSync(file)) return;
    try {
      if (keep) fs.renameSync(file, file.replace(/\.txt$/, '.previous.txt'));
      else fs.unlinkSync(file);
    } catch (e) {
      throw new Error('Could not take the saved message out of the way (' + e.message + ')');
    }
  }

  loadSettings() {
    let saved = {};
    try {
      saved = JSON.parse(this._read(this.files.settings) || '{}');
    } catch (e) {
      saved = {};
    }
    return cleanSettings(saved);
  }

  saveSettings(input) {
    const clean = cleanSettings(Object.assign({}, this.loadSettings(), input || {}));
    this._writeAtomic(this.files.settings, JSON.stringify(clean, null, 2) + '\n');
    return clean;
  }

  // ---- memory of what has been sent ---------------------------------------

  _loadMemory() {
    const text = this._read(this.files.memory);
    if (text === null) return [];
    try {
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.events)) throw new Error('no list of results in it');
      return parsed.events.filter(
        (e) => e && typeof e.phone === 'string' && /^\d+$/.test(e.phone) && typeof e.result === 'string'
      );
    } catch (e) {
      // Never start from an empty memory when a memory file exists: that could send people a second evite.
      this.damaged =
        'The file sender-memory.json could not be read, so the sender cannot tell who already got the evite or a reminder. ' +
        'Nothing will be sent until that file is repaired or moved out of the folder.';
      return [];
    }
  }

  /**
   * Records one result and saves it. Throws if it cannot be saved.
   * With keep, the result stays in this session's memory even when saving fails;
   * that is for results that come after a message may already have gone out.
   */
  addEvent(event, keep) {
    if (this.damaged) throw new Error(this.damaged);
    const e = Object.assign({ at: new Date().toISOString() }, event);
    this.events.push(e);
    try {
      this._writeAtomic(this.files.memory, JSON.stringify({ version: 1, events: this.events }, null, 1) + '\n');
    } catch (err) {
      if (!keep) this.events.pop();
      throw new Error('Could not save to sender-memory.json (' + err.message + ')');
    }
    this.writeLog();
    return e;
  }

  /**
   * The latest result for each phone number in one send (the evite when none is named),
   * leaving out tests and anything cleared to try again.
   */
  statuses(sendId) {
    const want = sendId || 'evite';
    const map = new Map();
    for (const e of this.events) {
      if (sendOf(e) !== want || e.result.startsWith('test_')) continue;
      if (e.result === 'cleared') map.delete(e.phone);
      else map.set(e.phone, e);
    }
    return map;
  }

  tests(sendId) {
    const want = sendId || 'evite';
    return this.events.filter((e) => sendOf(e) === want && e.result.startsWith('test_'));
  }

  /**
   * What the memory holds, for the page to show before she starts fresh:
   * { events, sentPeople, tests, lines: ['The evite: sent to 3', ...] }.
   * events is everything in the memory, tests included. sentPeople is how many different
   * numbers were sent something as part of a batch (tests do not count).
   */
  record() {
    const reached = new Set();
    const lines = [];
    const known = new Set(SENDS.map((s) => s.id));
    const ids = SENDS.map((s) => s.id).concat([...new Set(this.events.map(sendOf))].filter((id) => !known.has(id)).sort());
    for (const id of ids) {
      const results = [...this.statuses(id).values()];
      if (!results.length) continue;
      const sent = results.filter((e) => e.result === 'sent');
      for (const e of sent) reached.add(e.phone);
      const other = results.length - sent.length;
      const send = getSend(id);
      const what = !send ? sendLabel(id) : send.group === 'evite' ? 'The evite' : send.title;
      const parts = [];
      if (sent.length) parts.push(`sent to ${sent.length}`);
      if (other) parts.push(`${other} with another result`);
      lines.push(`${what}: ${parts.join(', ')}`);
    }
    const tests = this.events.filter((e) => e.result.startsWith('test_')).length;
    return { events: this.events.length, sentPeople: reached.size, tests, lines };
  }

  /**
   * Start fresh: the record of who was sent what, and the log made from it, are put away in
   * old-logs/<day and time>/ and the sender goes on with an empty record. Everything else stays
   * as it is: the list, the messages, the dates, the settings, the WhatsApp link, the RSVP sheet.
   * Returns the name of the folder the old files are in ('' when there was nothing to put away).
   */
  startFresh() {
    if (this.damaged) throw new Error(this.damaged);
    let kept = '';
    if (this.events.length) {
      const d = new Date();
      const two = (n) => String(n).padStart(2, '0');
      const base = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`;
      let name = base;
      for (let n = 2; fs.existsSync(path.join(this.dir, 'old-logs', name)); n++) name = `${base} (${n})`;
      const dir = path.join(this.dir, 'old-logs', name);
      // Both are written from what the sender holds right now, so they are complete even if
      // the log in the folder is behind because another program has it open.
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, path.basename(this.files.memory)), JSON.stringify({ version: 1, events: this.events }, null, 1) + '\n');
        fs.writeFileSync(path.join(dir, path.basename(this.files.log)), this._logText());
      } catch (err) {
        throw new Error('Could not put the log from before away in old-logs (' + err.message + ')');
      }
      kept = path.join('old-logs', name);
    }
    const before = this.events;
    this.events = [];
    try {
      this._writeAtomic(this.files.memory, JSON.stringify({ version: 1, events: [] }, null, 1) + '\n');
    } catch (err) {
      this.events = before;
      throw new Error('Could not clear sender-memory.json (' + err.message + ')');
    }
    this.writeLog();
    this.note('Started fresh.' + (kept ? ` The log and the memory from before are in ${kept}.` : ''));
    return kept;
  }

  // ---- the log she can open -----------------------------------------------

  logRows() {
    const latest = new Map(SENDS.map((send) => [send.id, this.statuses(send.id)]));
    const rows = [['When', 'Name', 'Phone', 'Message', 'Result', 'Details']];
    for (const e of this.events) {
      // A "started" line is only worth showing while it is the last word on that person.
      const mine = latest.get(sendOf(e));
      if (e.result === 'started' && (!mine || mine.get(e.phone) !== e)) continue;
      rows.push([
        localStamp(e.at),
        e.name || '',
        formatPhone(e.phone),
        sendLabel(sendOf(e)),
        RESULT_LABELS[e.result] || e.result,
        e.detail || '',
      ]);
    }
    return rows;
  }

  _logText() {
    return (
      '\uFEFF' +
      this.logRows()
        .map((r) => [csvCell(r[0]), csvCell(r[1], true), csvCell(r[2]), csvCell(r[3]), csvCell(r[4]), csvCell(r[5], true)].join(','))
        .join('\r\n') +
      '\r\n'
    );
  }

  writeLog() {
    const csv = this._logText();
    try {
      fs.writeFileSync(this.files.log, csv);
      this.logBlocked = false;
    } catch (e) {
      // Usually the log is open in Excel, which locks the file. The memory file still has everything.
      this.logBlocked = true;
    }
    return !this.logBlocked;
  }
}

module.exports = { Store, cleanSettings, sendOf, localStamp, csvCell, DEFAULT_SETTINGS, LIMITS, RESULT_LABELS };
