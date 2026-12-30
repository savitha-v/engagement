'use strict';

/*
 * What the sender can send: the evite itself, two reminders to RSVP for guests
 * who have not replied, and two reminders for guests who said yes.
 * Each one has its own message, its own planned day, and its own record of
 * who got it, so a reminder never counts as the evite and nobody gets the
 * same reminder twice.
 *
 * Who gets what:
 *   the evite          everyone on the list
 *   a "yes" reminder   everyone on the list whose latest reply is yes
 *   an RSVP reminder   everyone who was sent the evite and has not replied
 *   guests who declined get no reminders at all
 */

const { dayNumber, longDate } = require('./dates');

const ORDINAL = ['First', 'Second'];
// How many reminders each group has. (There were three of each until her father asked for two.)
const HOW_MANY = [1, 2];

const SENDS = [{ id: 'evite', group: 'evite', n: 0, title: 'The evite', label: 'Evite', dateKey: '', picture: true }];
for (const n of HOW_MANY) {
  SENDS.push({
    id: `rsvp-${n}`,
    group: 'rsvp',
    n,
    title: `${ORDINAL[n - 1]} reminder to RSVP`,
    label: `RSVP reminder ${n}`,
    dateKey: `RSVP_REMINDER_${n}`,
    picture: true, // the evite again, so the guest sees what the reminder is about
  });
}
for (const n of HOW_MANY) {
  SENDS.push({
    id: `yes-${n}`,
    group: 'yes',
    n,
    title: `${ORDINAL[n - 1]} reminder for guests who said yes`,
    label: `Yes reminder ${n}`,
    dateKey: `YES_REMINDER_${n}`,
    picture: false,
  });
}

const BY_ID = new Map(SENDS.map((s) => [s.id, s]));

function getSend(id) {
  return BY_ID.get(String(id || 'evite')) || null;
}

// Reminders the sender had until December 2026. Results for them stay in an older log under these names.
const RETIRED_LABELS = { 'rsvp-3': 'RSVP reminder 3', 'yes-3': 'Yes reminder 3' };

function sendLabel(id) {
  const s = getSend(id);
  return s ? s.label : RETIRED_LABELS[id] || String(id || '');
}

/**
 * Who a send goes to.
 * ctx: { contacts, match (Map from matchReplies, or null when no replies file is loaded), eviteStatuses (Map) }
 * Returns { people, leftOut } where leftOut counts the people on the list who
 * do not get this one, by reason.
 */
function audience(send, ctx) {
  const contacts = (ctx && ctx.contacts) || [];
  const leftOut = { saidYes: 0, declined: 0, unclear: 0, noReply: 0, eviteNotSent: 0, notOnWhatsApp: 0 };
  if (!send || send.group === 'evite') return { people: contacts, leftOut };
  const match = ctx && ctx.match;
  if (!match) return { people: [], leftOut };
  const evite = (ctx && ctx.eviteStatuses) || new Map();
  const people = [];
  for (const c of contacts) {
    const m = match.get(c.phone);
    if (send.group === 'yes') {
      if (m && m.answer === 'yes') people.push(Object.assign({}, c, { rsvp: { adults: m.adults, children: m.children } }));
      else if (m && m.answer === 'no') leftOut.declined++;
      else if (m) leftOut.unclear++;
      else leftOut.noReply++;
      continue;
    }
    if (m) {
      if (m.answer === 'yes') leftOut.saidYes++;
      else if (m.answer === 'no') leftOut.declined++;
      else leftOut.unclear++;
      continue;
    }
    const e = evite.get(c.phone);
    if (e && e.result === 'sent') people.push(c);
    else if (e && e.result === 'not_on_whatsapp') leftOut.notOnWhatsApp++;
    else leftOut.eviteNotSent++;
  }
  return { people, leftOut };
}

/** The leftOut counts in words, such as "12 said yes, 3 declined". */
function leftOutWords(send, leftOut) {
  const parts = [];
  const add = (n, one, many) => {
    if (n) parts.push(`${n} ${n === 1 ? one : many}`);
  };
  add(leftOut.saidYes, 'said yes', 'said yes');
  add(leftOut.declined, 'declined', 'declined');
  add(leftOut.noReply, 'has not replied', 'have not replied');
  add(leftOut.unclear, 'has a reply the sender could not read', 'have a reply the sender could not read');
  add(leftOut.eviteNotSent, 'has not been sent the evite', 'have not been sent the evite');
  add(leftOut.notOnWhatsApp, 'is not on WhatsApp', 'are not on WhatsApp');
  return parts.join(', ');
}

/**
 * The planned day of a send, and where today stands.
 * Returns { planned, plannedText, note, state } with state one of
 * '' (the evite has no day), 'unreadable', 'future', 'today', 'past';
 * away is how many days from today the planned day is (negative once it has passed).
 */
function schedule(send, days, todayYmd) {
  if (!send || !send.dateKey) return { planned: '', plannedText: '', note: '', state: '', away: 0 };
  const planned = (days && days[send.dateKey]) || '';
  if (!planned) return { planned: '', plannedText: '', note: '', state: 'unreadable', away: 0 };
  const anchorKey = send.group === 'yes' ? 'EVENT_DAY' : 'RSVP_LAST_DAY';
  const anchorName = send.group === 'yes' ? 'the engagement' : 'the last day to RSVP';
  let note = '';
  const anchor = days[anchorKey];
  if (anchor) {
    const before = dayNumber(anchor) - dayNumber(planned);
    if (before > 0) note = `${before} day${before === 1 ? '' : 's'} before ${anchorName}`;
    else if (before === 0) note = `on ${anchorName === 'the engagement' ? 'the day of the engagement' : anchorName}`;
    else note = `after ${anchorName}`;
  }
  const away = dayNumber(planned) - dayNumber(todayYmd);
  return {
    planned,
    plannedText: longDate(planned),
    note,
    state: away > 0 ? 'future' : away === 0 ? 'today' : 'past',
    away,
  };
}

/** Why a send cannot go out at all right now because of the dates, or ''. */
function dateBlock(send, days, todayYmd) {
  if (!send || send.group === 'evite') return '';
  if (!days[send.dateKey]) return 'The date for this reminder in reminder-dates.txt cannot be read. Fix it there first.';
  if (send.group === 'rsvp') {
    if (!days.RSVP_LAST_DAY) return 'RSVP_LAST_DAY in reminder-dates.txt cannot be read. Fix it there first.';
    if (dayNumber(todayYmd) > dayNumber(days.RSVP_LAST_DAY)) {
      return `The last day to RSVP (${longDate(days.RSVP_LAST_DAY)}) has passed, so reminders to RSVP are switched off.`;
    }
  } else {
    if (!days.EVENT_DAY) return 'EVENT_DAY in reminder-dates.txt cannot be read. Fix it there first.';
    if (dayNumber(todayYmd) > dayNumber(days.EVENT_DAY)) {
      return `The engagement day (${longDate(days.EVENT_DAY)}) has passed, so this reminder is switched off.`;
    }
  }
  return '';
}

module.exports = { SENDS, getSend, sendLabel, audience, leftOutWords, schedule, dateBlock };
