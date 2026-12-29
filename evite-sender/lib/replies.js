'use strict';

/*
 * Reads the RSVP replies: the Google Sheet behind the website's RSVP form,
 * downloaded as an Excel workbook or a CSV file. It then works out, for every
 * person on the contact list, whether they said yes, declined, or have not
 * replied, so that each reminder goes only to the people it is meant for.
 *
 * A reply belongs to a person when the phone numbers are the same (the last
 * ten digits, the same rule the RSVP sheet uses for duplicates). A reply from
 * a number that is on nobody's line can still be matched by name, but only
 * when exactly one person on the list has exactly that name. Any other reply
 * is shown to her, and she can say whose it is; that link is remembered.
 */

const { normalizePhone, countWords } = require('./contacts');

const TITLES = {
  time: /timestamp|submitted|^date$|^time$/i,
  name: /name/i,
  phone: /phone|mobile|cell|whats\s*app/i,
  answer: /join|attend|rsvp|coming|accept/i,
  adults: /adult/i,
  children: /child|kid/i,
};

function digitsIn(value) {
  return String(value == null ? '' : value).replace(/\D/g, '');
}

/** The part of a phone number that two spellings of it share. */
function phoneKey(value) {
  const d = digitsIn(value);
  return d.length >= 10 ? d.slice(-10) : '';
}

/** A name with capitals, accents, dots, and extra spaces taken out, for comparing. */
function nameKey(name) {
  return String(name == null ? '' : name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function wholeNumber(cell, low, high) {
  const x = /^\s*(\d{1,3})/.exec(String(cell == null ? '' : cell));
  if (!x) return null;
  const n = Number(x[1]);
  return n >= low && n <= high ? n : null;
}

function readAnswer(cell) {
  const s = String(cell == null ? '' : cell).trim().toLowerCase();
  if (!s) return '';
  if (/decline|regret|cannot|can't|unable|^no\b|not (?:be )?(?:able|attend|com)/.test(s)) return 'no';
  if (/accept|^yes\b|will (?:be )?(?:attend|join|com)|joining/.test(s)) return 'yes';
  return 'unclear';
}

/** When a reply was sent, as a number that can be compared within one file. NaN if unknown. */
function readTime(cell) {
  const s = String(cell == null ? '' : cell).trim();
  if (!s) return NaN;
  if (/^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) return Number(s) * 86400000; // Excel keeps a date as a count of days
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

/**
 * True when a row of titles is plainly the RSVP form's sheet: it has the form's
 * "Timestamp" column and the question about joining. A contact list with a
 * column of its own for RSVPs does not count.
 */
function looksLikeReplies(headerRow) {
  const cells = (headerRow || []).map((c) => String(c == null ? '' : c).trim());
  return cells.some((c) => TITLES.time.test(c)) && cells.some((c) => TITLES.answer.test(c) && !TITLES.name.test(c));
}

/**
 * Reads the replies from rows of cells. Returns
 *   { error, columns, total, replies, problems }
 * replies: [{ line, name, raw, phone, key, answer, adults, children, at }]  in the order of the sheet
 * problems: [{ line, name, raw, problem }]  rows that could not be used
 * options.lines, when the rows came straight from the sheet, says which line of the
 * sheet each row is, so that she can find a reply there by its row number.
 */
function parseReplies(inputRows, options) {
  const defaultCountry = (options && options.defaultCountry) || '1';
  const given = options && Array.isArray(options.lines) ? options.lines : null;
  const lineOf = new Map();
  const rows = (inputRows || [])
    .map((cells, i) => {
      const clean = Array.from(cells || [], (c) => String(c == null ? '' : c).replace(/\s+/g, ' ').trim());
      if (given && Number.isInteger(given[i])) lineOf.set(clean, given[i]);
      return clean;
    })
    .filter((cells) => cells.some((c) => c !== ''));
  const out = { error: '', columns: {}, total: 0, replies: [], problems: [] };
  if (!rows.length) {
    out.error = 'This file is empty';
    return out;
  }

  // Each title is used for one thing only. The answer column is picked first,
  // so that "Will you join us?" is never taken for something else.
  const header = rows[0];
  const taken = new Set();
  const pick = (re, not) => {
    const i = header.findIndex((c, idx) => !taken.has(idx) && re.test(c) && !(not && not.test(c)));
    if (i >= 0) taken.add(i);
    return i;
  };
  const col = {};
  col.answer = pick(TITLES.answer, TITLES.name);
  col.phone = pick(TITLES.phone);
  col.adults = pick(TITLES.adults);
  col.children = pick(TITLES.children);
  col.time = pick(TITLES.time);
  col.name = pick(TITLES.name);
  for (const k of Object.keys(col)) out.columns[k] = col[k] >= 0 ? header[col[k]] : '';

  if (col.answer < 0 || col.phone < 0 || col.name < 0) {
    out.error =
      'This does not look like the RSVP replies sheet. Its first row needs the titles "Full name", "Mobile phone", and "Will you join us?"';
    return out;
  }

  const data = rows.slice(1);
  out.total = data.length;
  data.forEach((r, i) => {
    const line = lineOf.has(r) ? lineOf.get(r) : i + 2;
    const name = r[col.name] || '';
    const raw = r[col.phone] || '';
    const answer = readAnswer(r[col.answer]);
    if (!name && !raw && !answer) {
      out.total--;
      return;
    }
    const key = phoneKey(raw);
    if (!key) {
      out.problems.push({ line, name, raw, problem: 'The phone number could not be read' });
      return;
    }
    if (!answer) {
      out.problems.push({ line, name, raw, problem: 'The answer is blank' });
      return;
    }
    const p = normalizePhone(raw, defaultCountry);
    const yes = answer === 'yes';
    const adults = col.adults >= 0 ? wholeNumber(r[col.adults], 0, 99) : null;
    const children = col.children >= 0 ? wholeNumber(r[col.children], 0, 99) : null;
    out.replies.push({
      line,
      name,
      raw,
      phone: p.ok ? p.digits : digitsIn(raw),
      key,
      answer,
      // A yes always counts at least the person who replied.
      adults: yes ? Math.max(1, adults == null ? 1 : adults) : 0,
      children: yes ? children || 0 : 0,
      at: col.time >= 0 ? readTime(r[col.time]) : NaN,
    });
  });
  return out;
}

function later(a, b) {
  if (Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at) return a.at > b.at ? a : b;
  return a.line > b.line ? a : b;
}

/**
 * The guests she said RSVP together, as groups of people on the list. A pair is left alone
 * while one of the two is not on the list. Pairs that share a guest make one larger group.
 */
function togetherGroups(list, pairs) {
  const onList = new Map(list.map((c) => [c.phone, c]));
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) x = parent.get(x);
    return x;
  };
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    const a = Array.isArray(pair) ? pair[0] : '';
    const b = Array.isArray(pair) ? pair[1] : '';
    if (a === b || !onList.has(a) || !onList.has(b)) continue;
    for (const x of [a, b]) if (!parent.has(x)) parent.set(x, x);
    parent.set(find(a), find(b));
  }
  const groups = new Map();
  for (const x of parent.keys()) {
    const root = find(x);
    groups.set(root, (groups.get(root) || []).concat(onList.get(x)));
  }
  return [...groups.values()];
}

/**
 * Matches the replies to the people on the list.
 * links are the matches she made by hand: { reply key (the last ten digits of the number on the RSVP): contact phone }.
 * pairs are the guests she said RSVP together (a couple listed as two guests): [[contact phone, contact phone], ...].
 * An RSVP from one of them counts for the others who have sent none of their own.
 * Returns {
 *   byPhone: Map(contact phone -> { answer, adults, children, replyName, replyPhone, key, line, at,
 *     by: 'phone' | 'hand' | 'name' | 'together', and for 'together', whose: { phone, name } of the guest whose RSVP it is }),
 *   unmatched: [reply]   the latest reply from each number that belongs to nobody on the list,
 *   repeated: how many numbers sent more than one reply (the latest one is used),
 * }
 */
function matchReplies(contacts, parsed, links, pairs) {
  const latest = new Map();
  const seenKeys = new Map();
  for (const r of (parsed && parsed.replies) || []) {
    seenKeys.set(r.key, (seenKeys.get(r.key) || 0) + 1);
    latest.set(r.key, latest.has(r.key) ? later(latest.get(r.key), r) : r);
  }
  const repeated = [...seenKeys.values()].filter((n) => n > 1).length;

  const byPhone = new Map();
  const used = new Set();
  const give = (c, r, by) => {
    byPhone.set(c.phone, {
      answer: r.answer,
      adults: r.adults,
      children: r.children,
      replyName: r.name,
      replyPhone: r.phone,
      key: r.key,
      by,
      line: r.line,
      at: r.at,
    });
    used.add(r.key);
  };

  const list = contacts || [];
  for (const c of list) {
    const r = latest.get(phoneKey(c.phone));
    if (r && !used.has(r.key)) give(c, r, 'phone');
  }

  // Replies she matched by hand. A link is dropped quietly when its reply or its person is gone.
  for (const key of Object.keys(links || {})) {
    const r = latest.get(key);
    const c = list.find((x) => x.phone === links[key]);
    if (r && c && !used.has(key) && !byPhone.has(c.phone)) give(c, r, 'hand');
  }

  // Replies from a number that is on nobody's line: match by name, only when there is no doubt.
  const left = [...latest.values()].filter((r) => !used.has(r.key));
  const leftByName = new Map();
  for (const r of left) {
    const k = nameKey(r.name);
    if (k) leftByName.set(k, (leftByName.get(k) || []).concat(r));
  }
  const listByName = new Map();
  for (const c of list) {
    const k = nameKey(c.name);
    if (k) listByName.set(k, (listByName.get(k) || []).concat(c));
  }
  for (const [k, replies] of leftByName) {
    const people = listByName.get(k) || [];
    if (replies.length === 1 && people.length === 1 && !byPhone.has(people[0].phone)) give(people[0], replies[0], 'name');
  }

  // Guests who RSVP together: the latest RSVP that any of them sent counts for those who sent none.
  // A guest's own RSVP is never replaced.
  for (const members of togetherGroups(list, pairs)) {
    let best = null;
    for (const c of members) {
      const m = byPhone.get(c.phone);
      if (m && (!best || later(m, best.reply) === m)) best = { reply: m, guest: c };
    }
    if (!best) continue;
    for (const c of members) {
      if (byPhone.has(c.phone)) continue;
      byPhone.set(c.phone, Object.assign({}, best.reply, { by: 'together', whose: { phone: best.guest.phone, name: best.guest.name || '' } }));
    }
  }

  const unmatched = [...latest.values()].filter((r) => !used.has(r.key)).sort((a, b) => a.line - b.line);
  return { byPhone, unmatched, repeated };
}

function replyWords(match) {
  if (!match) return 'No reply yet';
  // For a guest who sent no RSVP of their own: whose RSVP counts for them.
  const whose = match.by === 'together' && match.whose ? ` (${match.whose.name ? match.whose.name + "'s RSVP" : 'the RSVP they share'})` : '';
  if (match.answer === 'yes') return `Yes, ${countWords(match.adults, match.children)}${whose}`;
  if (match.answer === 'no') return `Declined${whose}`;
  return `Replied, but the answer is not clear${whose}`;
}

module.exports = {
  phoneKey,
  nameKey,
  looksLikeReplies,
  parseReplies,
  matchReplies,
  replyWords,
};
