'use strict';

/*
 * Everything the sender keeps lives in one folder on this computer, outside
 * the code folder, so the contact list can never end up in the repository:
 *
 *   contacts.xlsx        the contact list, as an Excel workbook, or
 *   contacts.csv         the contact list, as a CSV file (the newer of the two is used)
 *   message.txt          the message that goes with the evite
 *   send-log.csv         the log, rewritten after every result (open it in Excel or Numbers)
 *   sender-memory.json   who has already been sent the evite (do not delete)
 *   settings.json        the pace settings
 *   whatsapp-link/       the link between this computer and WhatsApp
 *   sender-trouble.txt   technical notes about anything that went wrong
 *   evite.jpg            optional: a picture to send instead of the one that comes with the sender
 */

const fs = require('fs');
const path = require('path');
const { formatPhone } = require('./contacts');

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
  return out;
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

  /** The contact list file in use: contacts.xlsx or contacts.csv, whichever was saved last. */
  currentList() {
    let best = null;
    for (const [kind, file] of [
      ['xlsx', this.files.contactsXlsx],
      ['csv', this.files.contactsCsv],
    ]) {
      try {
        const s = fs.statSync(file);
        if (s.isFile() && (!best || s.mtimeMs > best.mtimeMs)) best = { kind, file, mtimeMs: s.mtimeMs, size: s.size };
      } catch (e) {
        // no such file
      }
    }
    return best;
  }

  listStamp() {
    const c = this.currentList();
    return c ? `${c.kind}:${c.mtimeMs}:${c.size}` : 'none';
  }

  /**
   * Saves a new contact list (kind is 'xlsx' or 'csv'). The list it replaces is
   * kept beside it as contacts.previous.xlsx or contacts.previous.csv.
   */
  saveList(kind, data) {
    const target = kind === 'xlsx' ? this.files.contactsXlsx : this.files.contactsCsv;
    for (const [k, file] of [
      ['xlsx', this.files.contactsXlsx],
      ['csv', this.files.contactsCsv],
    ]) {
      if (!fs.existsSync(file)) continue;
      const previous = path.join(this.dir, 'contacts.previous.' + k);
      if (file === target) fs.copyFileSync(file, previous);
      else fs.renameSync(file, previous);
    }
    this._writeAtomic(target, data);
  }

  note(text) {
    try {
      fs.appendFileSync(this.files.trouble, `[${localStamp(new Date().toISOString())}] ${text}\n`);
    } catch (e) {
      // the notes are only a convenience
    }
  }

  loadMessage(defaultText) {
    const saved = this._read(this.files.message);
    // Notepad on Windows may add a marker at the start and its own line endings.
    if (saved !== null) return saved.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    this.saveMessage(defaultText);
    return defaultText;
  }

  saveMessage(text) {
    this._writeAtomic(this.files.message, String(text == null ? '' : text));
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
        'The file sender-memory.json could not be read, so the sender cannot tell who already got the evite. ' +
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

  /** The latest result for each phone number, leaving out tests and anything cleared to try again. */
  statuses() {
    const map = new Map();
    for (const e of this.events) {
      if (e.result.startsWith('test_')) continue;
      if (e.result === 'cleared') map.delete(e.phone);
      else map.set(e.phone, e);
    }
    return map;
  }

  tests() {
    return this.events.filter((e) => e.result.startsWith('test_'));
  }

  // ---- the log she can open -----------------------------------------------

  logRows() {
    const latest = this.statuses();
    const rows = [['When', 'Name', 'Phone', 'Result', 'Details']];
    for (const e of this.events) {
      // A "started" line is only worth showing while it is the last word on that person.
      if (e.result === 'started' && latest.get(e.phone) !== e) continue;
      rows.push([localStamp(e.at), e.name || '', formatPhone(e.phone), RESULT_LABELS[e.result] || e.result, e.detail || '']);
    }
    return rows;
  }

  writeLog() {
    const csv =
      '\uFEFF' +
      this.logRows()
        .map((r) => [csvCell(r[0]), csvCell(r[1], true), csvCell(r[2]), csvCell(r[3]), csvCell(r[4], true)].join(','))
        .join('\r\n') +
      '\r\n';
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

module.exports = { Store, cleanSettings, localStamp, csvCell, DEFAULT_SETTINGS, LIMITS, RESULT_LABELS };
