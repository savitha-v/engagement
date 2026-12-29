'use strict';

/*
 * Reads a contact list (pasted from a spreadsheet, or saved as a CSV file) and
 * turns every phone number into the digits WhatsApp expects: country code
 * first, no plus sign, no spaces.
 */

const PHONE_WORDS = /phone|mobile|cell|whats\s*app|number|tel\b/i;
const HEADER_WORDS = /name|guest|invitee|contact|phone|mobile|cell|whats\s*app|number|tel\b/i;

// Country calling codes that are two digits long. Codes that start with 1 or 7
// are one digit long, and every other code is three digits long.
const TWO_DIGIT_CODES = new Set(
  ('20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 ' +
    '60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98').split(' ')
);

function count(str, ch) {
  return str.split(ch).length - 1;
}

function digitsIn(value) {
  return String(value == null ? '' : value).replace(/\D/g, '');
}

/** Splits pasted spreadsheet cells (tabs) or CSV text into rows of trimmed cells. */
function splitRows(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/).find((line) => line.trim() !== '') || '';
  let delim = ',';
  if (firstLine.includes('\t')) delim = '\t';
  else if (count(firstLine, ';') > count(firstLine, ',')) delim = ';';

  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  rows.push(row);

  return rows
    .map((cells) => cells.map((c) => c.replace(/\s+/g, ' ').trim()))
    .filter((cells) => cells.some((c) => c !== ''));
}

function firstNumber(cell) {
  // Google Contacts puts several numbers in one cell, split by " ::: ".
  return String(cell == null ? '' : cell).split(':::')[0].trim();
}

function looksLikePhone(cell) {
  const s = firstNumber(cell);
  if (!s || s.length > 32 || /[a-z]/i.test(s)) return false;
  return digitsIn(s).length >= 7;
}

/**
 * Turns one phone number, as typed, into WhatsApp digits.
 * Returns { ok: true, digits } or { ok: false, problem }.
 */
function normalizePhone(raw, defaultCountry) {
  const country = digitsIn(defaultCountry) || '1';
  const s = firstNumber(raw);
  if (!s) return { ok: false, problem: 'No phone number' };
  if (/[a-z]/i.test(s)) return { ok: false, problem: 'This does not look like a phone number' };

  let d = digitsIn(s);
  let international = /^\+/.test(s);
  if (!international && d.startsWith('011') && d.length >= 12) {
    d = d.slice(3);
    international = true;
  } else if (!international && d.startsWith('00') && d.length >= 11) {
    d = d.slice(2);
    international = true;
  }

  if (!d) return { ok: false, problem: 'No phone number' };
  if (international) {
    if (d.length < 8) return { ok: false, problem: 'Too short for a number with a country code' };
  } else if (d.length < 10) {
    return { ok: false, problem: `Too short (${d.length} digits). Add the area code` };
  } else if (d.length === 10) {
    d = country + d;
  } else if (d.startsWith('0')) {
    return { ok: false, problem: 'Starts with 0. Write it with + and the country code' };
  }
  // Anything else that is 11 to 15 digits long already starts with a country code.
  if (d.length > 15) return { ok: false, problem: `Too long (${d.length} digits)` };
  if (d.startsWith('0')) return { ok: false, problem: 'A country code cannot start with 0' };

  // United States and Canada: the area code and the next three digits cannot start with 0 or 1.
  if (d.startsWith('1')) {
    if (d.length !== 11) return { ok: false, problem: 'A US number has 10 digits after the 1' };
    if (/^1[01]/.test(d) || /^1\d{3}[01]/.test(d)) return { ok: false, problem: 'Not a valid US number' };
  }
  return { ok: true, digits: d };
}

/** Shows WhatsApp digits the way a person writes a phone number. */
function formatPhone(digits) {
  const d = digitsIn(digits);
  if (/^1\d{10}$/.test(d)) return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (/^91\d{10}$/.test(d)) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  if (d.length < 6) return '+' + d;
  let codeLength = 3;
  if (d[0] === '1' || d[0] === '7') codeLength = 1;
  else if (TWO_DIGIT_CODES.has(d.slice(0, 2))) codeLength = 2;
  return `+${d.slice(0, codeLength)} ${d.slice(codeLength)}`;
}

/**
 * Reads a whole contact list from rows of cells.
 * Returns { contacts, problems, columns, total }:
 *   contacts: [{ line, name, phone, display, raw }]   one per person, ready to send
 *   problems: [{ line, name, raw, problem }]          rows that are left out, with the reason
 */
function parseRows(inputRows, options) {
  const defaultCountry = (options && options.defaultCountry) || '1';
  const rows = (inputRows || [])
    .map((cells) => Array.from(cells || [], (c) => String(c == null ? '' : c).replace(/\s+/g, ' ').trim()))
    .filter((cells) => cells.some((c) => c !== ''));
  const out = { contacts: [], problems: [], columns: { name: '', phone: '' }, total: 0 };
  if (!rows.length) return out;

  const width = Math.max(...rows.map((r) => r.length));
  const cols = Array.from({ length: width }, (_, i) => i);
  // The first row is a row of titles only if it has no phone number and has a title word in it.
  // Anything else is treated as a person, so nobody is dropped without a word.
  const hasHeader =
    rows.length > 1 && !rows[0].some(looksLikePhone) && rows[0].some((c) => HEADER_WORDS.test(c));
  const header = hasHeader ? rows[0] : [];
  const data = hasHeader ? rows.slice(1) : rows;
  const firstLine = hasHeader ? 2 : 1;
  const title = (c) => String(header[c] || '').toLowerCase().trim();
  out.total = data.length;

  // The phone column: prefer a column whose title says so, then the one with the most numbers.
  const phoneCount = (c) => data.filter((r) => looksLikePhone(r[c])).length;
  const best = (candidates) =>
    candidates
      .map((c) => [phoneCount(c), c])
      .filter((x) => x[0] > 0)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])[0];
  const titled = cols.filter((c) => PHONE_WORDS.test(title(c)));
  const pick = best(titled.filter((c) => /value/.test(title(c)))) || best(titled) || best(cols);
  if (!pick) {
    out.problems.push({ line: 0, name: '', raw: '', problem: 'No phone numbers were found in this list' });
    return out;
  }
  const phoneCol = pick[1];

  // The name column, or a first-name and last-name pair.
  let nameCols = [];
  const others = cols.filter((c) => c !== phoneCol);
  const exact = others.find((c) =>
    /^(full ?name|name|names|guest|guests|guest name|invitee|contact|contact name|display name)$/.test(title(c))
  );
  const first = others.find((c) => /^(first|given)( ?name)?$/.test(title(c)));
  const last = others.find((c) => /^(last|family|sur) ?(name)?$/.test(title(c)));
  const loose = others.find((c) => /name|guest|invitee/.test(title(c)) && !PHONE_WORDS.test(title(c)));
  if (exact !== undefined) nameCols = [exact];
  else if (first !== undefined) nameCols = last !== undefined ? [first, last] : [first];
  else if (loose !== undefined) nameCols = [loose];
  else {
    const wordy = others
      .map((c) => [data.filter((r) => r[c] && !looksLikePhone(r[c]) && /\p{L}/u.test(r[c])).length, c])
      .filter((x) => x[0] > 0)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])[0];
    if (wordy) nameCols = [wordy[1]];
  }

  const columnLabel = (c) => header[c] || `column ${c + 1}`;
  out.columns = { name: nameCols.map(columnLabel).join(' + '), phone: columnLabel(phoneCol) };

  const seen = new Map();
  data.forEach((r, i) => {
    const line = i + firstLine;
    const name = nameCols
      .map((c) => r[c] || '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const raw = r[phoneCol] || '';
    if (!name && !raw) {
      out.total--;
      return;
    }
    const p = normalizePhone(raw, defaultCountry);
    if (!p.ok) {
      out.problems.push({ line, name, raw, problem: p.problem });
      return;
    }
    if (seen.has(p.digits)) {
      out.problems.push({ line, name, raw, problem: `Same number as ${seen.get(p.digits)}, so it is sent only once` });
      return;
    }
    seen.set(p.digits, name || `line ${line}`);
    out.contacts.push({ line, name, phone: p.digits, display: formatPhone(p.digits), raw });
  });
  return out;
}

/** "you", "you and your guest", or "you and your 2 guests". */
function partyWords(adults, children) {
  const others = Math.max(0, (Number(adults) || 0) + (Number(children) || 0) - 1);
  if (others === 0) return 'you';
  return others === 1 ? 'you and your guest' : `you and your ${others} guests`;
}

/** "1 adult", "2 adults", or "2 adults and 1 child". */
function countWords(adults, children) {
  const a = Math.max(0, Number(adults) || 0);
  const c = Math.max(0, Number(children) || 0);
  const parts = [];
  if (a || !c) parts.push(`${a} adult${a === 1 ? '' : 's'}`);
  if (c) parts.push(`${c} ${c === 1 ? 'child' : 'children'}`);
  return parts.join(' and ');
}

/**
 * Fills in the message for one person.
 *   {name}        the person's name, as it is on the list
 *   {party}       "you", "you and your guest", or "you and your 2 guests"   (guests who said yes)
 *   {count}       "2 adults and 1 child"                                     (guests who said yes)
 *   {event_date}  "Sunday, April 11, 2027"
 *   {rsvp_by}     "March 28, 2027"
 * For a person with no name, any line that uses {name} is left out. Anything
 * in curly brackets that cannot be filled in is left as typed, and the sender
 * refuses to send a message that still has one (see leftovers).
 */
function renderMessage(template, contact, extras) {
  const name = String((contact && contact.name) || '').trim();
  const rsvp = contact && contact.rsvp;
  const x = extras || {};
  const words = {
    name: name,
    party: rsvp ? partyWords(rsvp.adults, rsvp.children) : null,
    count: rsvp ? countWords(rsvp.adults, rsvp.children) : null,
    event_date: x.eventDate || null,
    rsvp_by: x.rsvpBy || null,
  };
  let lines = String(template == null ? '' : template).replace(/\r\n?/g, '\n').split('\n');
  if (!name) lines = lines.filter((line) => !/\{name\}/i.test(line));
  return lines
    .join('\n')
    .replace(/\{([a-z_]+)\}/gi, (whole, key) => {
      const word = words[key.toLowerCase()];
      return typeof word === 'string' ? word : whole;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What is still waiting to be filled in: {words} in curly brackets, and [notes] in square brackets. */
function leftovers(text) {
  return String(text == null ? '' : text).match(/\{[^{}\n]{0,40}\}|\[[^\[\]\n]{1,60}\]/g) || [];
}

/** Reads a contact list that was pasted from a spreadsheet or saved as CSV text. */
function parseContacts(text, options) {
  return parseRows(splitRows(text), options);
}

module.exports = {
  splitRows,
  looksLikePhone,
  normalizePhone,
  formatPhone,
  parseRows,
  parseContacts,
  renderMessage,
  leftovers,
  partyWords,
  countWords,
};
