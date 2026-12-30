'use strict';

/*
 * The dates the sender works with: the day of the engagement, the last day to
 * RSVP, and the day each reminder is planned for.
 *
 * They live in reminder-dates.txt in her folder, as plain NAME = date lines,
 * so she can change them in Notepad. The dates below are only what that file
 * starts out with.
 */

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const DEFAULT_DATES = {
  EVENT_DAY: 'April 11, 2027',
  RSVP_LAST_DAY: 'March 28, 2027',
  YES_REMINDER_1: 'March 28, 2027',
  YES_REMINDER_2: 'April 4, 2027',
  RSVP_REMINDER_1: 'March 16, 2027',
  RSVP_REMINDER_2: 'March 26, 2027',
};

// What the file started out with while there were three reminders of each kind.
// A date that still says this was never changed by her, so it moves to the new starting date.
const EARLIER_DATES = {
  EVENT_DAY: 'April 11, 2027',
  RSVP_LAST_DAY: 'March 28, 2027',
  YES_REMINDER_1: 'March 28, 2027',
  YES_REMINDER_2: 'April 4, 2027',
  RSVP_REMINDER_1: 'March 14, 2027',
  RSVP_REMINDER_2: 'March 21, 2027',
};
const RETIRED_KEYS = ['YES_REMINDER_3', 'RSVP_REMINDER_3'];

const two = (n) => String(n).padStart(2, '0');

/** Reads a date as typed ("March 28, 2027", "Mar 28 2027", "3/28/2027", "2027-03-28"). Returns "2027-03-28", or "" if it is not a date. */
function parseDay(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  let y;
  let m;
  let d;
  let x;
  if ((x = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s))) {
    m = MONTHS.findIndex((name) => name.toLowerCase().startsWith(x[1].toLowerCase().slice(0, 3))) + 1;
    // "Ma" alone is not enough, and a longer word has to be the start of the month's name.
    if (m && !MONTHS[m - 1].toLowerCase().startsWith(x[1].toLowerCase())) m = 0;
    d = Number(x[2]);
    y = Number(x[3]);
  } else if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) {
    y = Number(x[1]);
    m = Number(x[2]);
    d = Number(x[3]);
  } else if ((x = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) {
    m = Number(x[1]);
    d = Number(x[2]);
    y = Number(x[3]);
  } else {
    return '';
  }
  if (!(y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1)) return '';
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return ''; // such as April 31
  return `${y}-${two(m)}-${two(d)}`;
}

/** Days since a fixed day, for telling how far apart two dates are. */
function dayNumber(ymd) {
  const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!x) return NaN;
  return Math.round(Date.UTC(Number(x[1]), Number(x[2]) - 1, Number(x[3])) / 86400000);
}

/** "2027-04-11" as "April 11, 2027", or with the weekday, "Sunday, April 11, 2027". */
function longDate(ymd, withWeekday) {
  const n = dayNumber(ymd);
  if (!Number.isFinite(n)) return '';
  const d = new Date(n * 86400000);
  const text = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  return withWeekday ? `${WEEKDAYS[d.getUTCDay()]}, ${text}` : text;
}

/** Today on this computer's own clock, as "2027-03-14". */
function today(now) {
  const d = now === undefined ? new Date() : new Date(now);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** What reminder-dates.txt holds when the sender makes it. */
function datesFileText(values) {
  const v = Object.assign({}, DEFAULT_DATES, values || {});
  return [
    '# THE DATES THE EVITE SENDER USES',
    '#',
    '# To change a date: type the new date after the = sign, then save this file',
    '# (File, Save). The sender\'s page shows the new date within a few seconds.',
    '# Write dates like this: March 28, 2027',
    '',
    '# The day of the engagement, and the last day to RSVP.',
    '# (These two change only what the reminders say and when they stop.',
    '# The website and the RSVP form keep their own copies of these dates.)',
    `EVENT_DAY = ${v.EVENT_DAY}`,
    `RSVP_LAST_DAY = ${v.RSVP_LAST_DAY}`,
    '',
    '# Reminders to RSVP, for guests who have not replied.',
    '# They start out 12 and 2 days before the last day to RSVP.',
    `RSVP_REMINDER_1 = ${v.RSVP_REMINDER_1}`,
    `RSVP_REMINDER_2 = ${v.RSVP_REMINDER_2}`,
    '',
    '# Reminders for guests who said yes.',
    '# They start out 14 and 7 days before the engagement.',
    `YES_REMINDER_1 = ${v.YES_REMINDER_1}`,
    `YES_REMINDER_2 = ${v.YES_REMINDER_2}`,
    '',
  ].join('\r\n');
}

/** The NAME = value lines of a dates file, as typed: [{ key, value }]. Other lines are left out. */
function dateLines(text) {
  const out = [];
  for (const raw of String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const x = /^([A-Za-z0-9_ ]+?)\s*[=:]\s*(.*)$/.exec(line);
    if (x) out.push({ key: x[1].trim().toUpperCase().replace(/\s+/g, '_'), value: x[2].trim() });
  }
  return out;
}

/**
 * A dates file from when there were three reminders of each kind, brought up to date.
 * Returns the new text, or null when the file is not such a file and stays as it is.
 * A date she changed herself is kept as she typed it. A date she never changed moves
 * to the new starting date. The two third reminders are gone.
 */
function upgradeDatesText(text) {
  const lines = dateLines(text);
  if (!lines.some((l) => RETIRED_KEYS.includes(l.key))) return null;
  const values = {};
  for (const l of lines) {
    if (!(l.key in DEFAULT_DATES) || !l.value) continue;
    const day = parseDay(l.value);
    if (day && day === parseDay(EARLIER_DATES[l.key])) continue; // never changed: the new starting date
    values[l.key] = l.value; // hers, even if it cannot be read, so that she is told about it
  }
  return datesFileText(values);
}

/**
 * Reads reminder-dates.txt.
 * Returns { days: { EVENT_DAY: "2027-04-11", ... }, problems: [{ key, text }] }.
 * A date that cannot be read is left out of days and listed in problems, so
 * nothing is ever sent on a guess.
 */
function readDates(text) {
  const days = {};
  const problems = [];
  const seen = new Set();
  const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const x = /^([A-Za-z0-9_ ]+?)\s*[=:]\s*(.*)$/.exec(line);
    const key = x ? x[1].trim().toUpperCase().replace(/\s+/g, '_') : '';
    if (!x || !(key in DEFAULT_DATES)) {
      problems.push({ key: '', text: `This line was not understood: "${line.slice(0, 80)}"` });
      continue;
    }
    seen.add(key);
    const day = parseDay(x[2]);
    if (day) days[key] = day;
    else problems.push({ key, text: `${key}: "${x[2].trim().slice(0, 40)}" is not a date the sender can read. Write it like March 28, 2027` });
  }
  for (const key of Object.keys(DEFAULT_DATES)) {
    if (!seen.has(key)) problems.push({ key, text: `${key} is missing from the file` });
  }
  return { days, problems };
}

module.exports = { DEFAULT_DATES, MONTHS, parseDay, dayNumber, longDate, today, datesFileText, readDates, upgradeDatesText };
