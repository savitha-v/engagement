'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dates = require('../lib/dates');
const { looksLikeReplies, parseReplies, matchReplies, replyWords, phoneKey, nameKey } = require('../lib/replies');
const { SENDS, getSend, sendLabel, audience, leftOutWords, schedule, dateBlock } = require('../lib/sends');
const { parseContacts, splitRows, renderMessage, leftovers, partyWords, countWords } = require('../lib/contacts');
const { Store, cleanSettings } = require('../lib/store');

// Everyone here is made up.
const LIST = 'Name,Phone\nAsha Rao,(256) 555-0101\nBala Iyer,256-555-0102\nChitra Nair,+91 98765 43210\nDev Menon,2565550104\nEsha Pillai,2565550105\nFarid Khan,2565550106\n';
const TITLES = 'Timestamp,Full name,Mobile phone,Will you join us?,Adults in party,Children (under 12),Food allergies,Note for the couple';
const REPLIES =
  TITLES +
  '\n' +
  [
    '3/1/2027 10:00:00,Asha Rao,256-555-0101,Joyfully accepts,2,1,,See you there',
    '3/2/2027 9:30:00,Bala Iyer,+1 (256) 555-0102,Regretfully declines,,,,',
    '3/3/2027 8:00:00,Chitra Nair,9876543210,Joyfully accepts,1,0,Peanuts,',
    '3/4/2027 8:00:00,Dev Menon,256-555-0199,Joyfully accepts,3,2,,', // his other phone: matched by name
    '3/5/2027 8:00:00,Gita Varma,256-555-0170,Joyfully accepts,2,0,,', // not on the list at all
  ].join('\n') +
  '\n';

const contacts = () => parseContacts(LIST).contacts;
const replies = (text) => parseReplies(splitRows(text || REPLIES));

// ---- the dates ---------------------------------------------------------------

test('dates are read the ways she might type them, and nothing else', () => {
  for (const typed of ['March 28, 2027', 'march 28 2027', 'Mar 28, 2027', 'Mar. 28 2027', 'March 28th, 2027', '3/28/2027', '03/28/2027', '2027-03-28', '  March   28,  2027 ']) {
    assert.equal(dates.parseDay(typed), '2027-03-28', typed);
  }
  for (const typed of ['', 'soon', 'Marhc 28, 2027', 'April 31, 2027', 'February 29, 2027', '28 March', 'March 28', '13/1/2027', 'Ma 3, 2027', 'March 28, 27']) {
    assert.equal(dates.parseDay(typed), '', typed);
  }
  assert.equal(dates.longDate('2027-04-11'), 'April 11, 2027');
  assert.equal(dates.longDate('2027-04-11', true), 'Sunday, April 11, 2027');
  assert.equal(dates.longDate('nonsense'), '');
  assert.equal(dates.today(new Date(2027, 2, 14, 23, 59)), '2027-03-14');
});

test('the dates file starts with two reminders to RSVP (March 16 and 26) and two for guests who said yes (March 28 and April 4)', () => {
  const { days, problems } = dates.readDates(dates.datesFileText());
  assert.deepEqual(problems, []);
  assert.deepEqual(days, {
    EVENT_DAY: '2027-04-11',
    RSVP_LAST_DAY: '2027-03-28',
    RSVP_REMINDER_1: '2027-03-16',
    RSVP_REMINDER_2: '2027-03-26',
    YES_REMINDER_1: '2027-03-28',
    YES_REMINDER_2: '2027-04-04',
  });
  const before = (a, b) => dates.dayNumber(days[a]) - dates.dayNumber(days[b]);
  assert.deepEqual([1, 2].map((n) => before('RSVP_LAST_DAY', `RSVP_REMINDER_${n}`)), [12, 2]);
  assert.deepEqual([1, 2].map((n) => before('EVENT_DAY', `YES_REMINDER_${n}`)), [14, 7]);
  // The comments in the file say the same.
  assert.match(dates.datesFileText(), /start out 12 and 2 days before the last day to RSVP/);
  assert.match(dates.datesFileText(), /start out 14 and 7 days before the engagement/);
});

test('a date she changes is used; a date she mistypes is reported and never guessed', () => {
  const edited = dates
    .datesFileText()
    .replace('YES_REMINDER_2 = April 4, 2027', 'yes_reminder_2 = 4/5/2027')
    .replace('RSVP_REMINDER_1 = March 16, 2027', 'RSVP_REMINDER_1 = Marhc 16, 2027')
    .replace('RSVP_REMINDER_2 = March 26, 2027\r\n', '')
    .concat('PARTY_DAY = May 1, 2027\r\n');
  const { days, problems } = dates.readDates('\uFEFF' + edited);
  assert.equal(days.YES_REMINDER_2, '2027-04-05');
  assert.equal('RSVP_REMINDER_1' in days, false);
  assert.equal('RSVP_REMINDER_2' in days, false);
  assert.equal(days.YES_REMINDER_1, '2027-03-28');
  const text = problems.map((p) => p.text).join('\n');
  assert.match(text, /RSVP_REMINDER_1: "Marhc 16, 2027" is not a date/);
  assert.match(text, /RSVP_REMINDER_2 is missing/);
  assert.match(text, /not understood: "PARTY_DAY = May 1, 2027"/);
  assert.equal(problems.length, 3);
});

// The dates file as the sender made it while there were three reminders of each kind.
const SIX_DATES = [
  '# THE DATES THE EVITE SENDER USES',
  '',
  'EVENT_DAY = April 11, 2027',
  'RSVP_LAST_DAY = March 28, 2027',
  '',
  '# Reminders for guests who said yes.',
  '# They start out 14, 7, and 2 days before the engagement.',
  'YES_REMINDER_1 = March 28, 2027',
  'YES_REMINDER_2 = April 4, 2027',
  'YES_REMINDER_3 = April 9, 2027',
  '',
  '# Reminders to RSVP, for guests who have not replied.',
  '# They start out 14, 7, and 2 days before the last day to RSVP.',
  'RSVP_REMINDER_1 = March 14, 2027',
  'RSVP_REMINDER_2 = March 21, 2027',
  'RSVP_REMINDER_3 = March 26, 2027',
  '',
].join('\r\n');

test('a dates file from when there were six reminders is brought up to date, once', () => {
  const newer = dates.upgradeDatesText(SIX_DATES);
  assert.equal(newer, dates.datesFileText(), 'dates she never changed move to the new starting dates');
  assert.deepEqual(dates.readDates(newer).problems, []);
  assert.doesNotMatch(newer, /REMINDER_3|14, 7, and 2/);
  assert.equal(dates.upgradeDatesText(newer), null, 'a file that is up to date is left alone');
  assert.equal(dates.upgradeDatesText(dates.datesFileText()), null);
  assert.equal(dates.upgradeDatesText(''), null);

  // A date she had changed herself is kept, however she wrote it, and so are the two main days.
  const hers = SIX_DATES.replace('RSVP_REMINDER_1 = March 14, 2027', 'rsvp_reminder_1 = 3/10/2027')
    .replace('YES_REMINDER_2 = April 4, 2027', 'YES_REMINDER_2 = April 3, 2027')
    .replace('EVENT_DAY = April 11, 2027', 'EVENT_DAY = April 17, 2027')
    .replace('RSVP_REMINDER_3 = March 26, 2027', 'RSVP_REMINDER_3 = March 27, 2027');
  const kept = dates.readDates(dates.upgradeDatesText(hers));
  assert.deepEqual(kept.problems, []);
  assert.deepEqual(kept.days, {
    EVENT_DAY: '2027-04-17',
    RSVP_LAST_DAY: '2027-03-28',
    RSVP_REMINDER_1: '2027-03-10',
    RSVP_REMINDER_2: '2027-03-26',
    YES_REMINDER_1: '2027-03-28',
    YES_REMINDER_2: '2027-04-03',
  });
  // A date she had mistyped is not silently replaced: it is carried over, and still reported.
  const typo = dates.readDates(dates.upgradeDatesText(SIX_DATES.replace('YES_REMINDER_1 = March 28, 2027', 'YES_REMINDER_1 = Marhc 28, 2027')));
  assert.match(typo.problems.map((p) => p.text).join('\n'), /YES_REMINDER_1: "Marhc 28, 2027" is not a date/);
  assert.equal(typo.problems.length, 1);
});

// ---- the replies -------------------------------------------------------------

test('the RSVP sheet is told apart from a contact list', () => {
  assert.equal(looksLikeReplies(TITLES.split(',')), true);
  assert.equal(looksLikeReplies(['Name', 'Phone']), false);
  assert.equal(looksLikeReplies(['Guest name', 'WhatsApp number', 'Side']), false);
  // A contact list with her own columns for tracking RSVPs is still a contact list.
  assert.equal(looksLikeReplies(['Name', 'Phone', 'RSVP', 'Adults', 'Kids']), false);
  assert.equal(looksLikeReplies(['Name', 'Phone', 'Attending?', 'Date invited']), false);
  assert.equal(looksLikeReplies(undefined), false);
});

test('replies are read by their column titles, in any order', () => {
  const r = replies();
  assert.equal(r.error, '');
  assert.deepEqual(r.columns, {
    answer: 'Will you join us?',
    phone: 'Mobile phone',
    adults: 'Adults in party',
    children: 'Children (under 12)',
    time: 'Timestamp',
    name: 'Full name',
  });
  assert.equal(r.total, 5);
  assert.deepEqual(
    r.replies.map((x) => [x.name, x.key, x.answer, x.adults, x.children]),
    [
      ['Asha Rao', '2565550101', 'yes', 2, 1],
      ['Bala Iyer', '2565550102', 'no', 0, 0],
      ['Chitra Nair', '9876543210', 'yes', 1, 0],
      ['Dev Menon', '2565550199', 'yes', 3, 2],
      ['Gita Varma', '2565550170', 'yes', 2, 0],
    ]
  );
  const moved = replies('Will you join us?,Children (under 12),Mobile phone,Adults in party,Full name\nJoyfully accepts,,2565550101,,Asha Rao\n');
  assert.deepEqual(
    moved.replies.map((x) => [x.name, x.key, x.answer, x.adults, x.children]),
    [['Asha Rao', '2565550101', 'yes', 1, 0]],
    'a yes with no numbers still counts the guest'
  );
});

test('rows that cannot be used are listed, and a file that is not the RSVP sheet is refused', () => {
  const r = replies(TITLES + '\n3/1/2027,Asha Rao,,Joyfully accepts,2,0,,\n3/1/2027,Bala Iyer,2565550102,,,,,\n,,,,,,,\n3/2/2027,Dev Menon,2565550104,Maybe,1,0,,\n');
  assert.equal(r.total, 3);
  assert.deepEqual(r.problems.map((p) => [p.line, p.problem]), [
    [2, 'The phone number could not be read'],
    [3, 'The answer is blank'],
  ]);
  assert.deepEqual(r.replies.map((x) => x.answer), ['unclear']);
  assert.match(replies(LIST).error, /does not look like the RSVP replies sheet/);
  assert.match(parseReplies([]).error, /empty/);
});

test('replies are matched to the list by phone number, whatever way the number is typed', () => {
  const m = matchReplies(contacts(), replies());
  const of = (name) => m.byPhone.get(contacts().find((c) => c.name === name).phone);
  assert.deepEqual([of('Asha Rao').answer, of('Asha Rao').adults, of('Asha Rao').children, of('Asha Rao').by], ['yes', 2, 1, 'phone']);
  assert.equal(of('Bala Iyer').answer, 'no');
  assert.equal(of('Chitra Nair').answer, 'yes', 'an Indian number typed without its country code still matches');
  assert.equal(of('Esha Pillai'), undefined);
  assert.equal(of('Farid Khan'), undefined);
  // A reply from another phone is matched by name, when exactly one person has that name.
  assert.deepEqual([of('Dev Menon').answer, of('Dev Menon').by, of('Dev Menon').adults], ['yes', 'name', 3]);
  // A reply from someone who is not on the list is set aside for her to see.
  assert.deepEqual(m.unmatched.map((r) => r.name), ['Gita Varma']);
  assert.equal(m.repeated, 0);
  assert.equal(replyWords(of('Asha Rao')), 'Yes, 2 adults and 1 child');
  assert.equal(replyWords(of('Bala Iyer')), 'Declined');
  assert.equal(replyWords(undefined), 'No reply yet');
});

test('when someone replies more than once, the latest reply counts', () => {
  const twice = TITLES + '\n3/1/2027 10:00:00,Asha Rao,2565550101,Joyfully accepts,2,1,,\n3/9/2027 10:00:00,Asha Rao,(256) 555-0101,Regretfully declines,,,,\n3/2/2027 9:00:00,Bala Iyer,2565550102,Regretfully declines,,,,\n';
  const m = matchReplies(contacts(), replies(twice));
  assert.equal(m.byPhone.get('12565550101').answer, 'no');
  assert.equal(m.repeated, 1);
  // Without times, the lower row is the later one, as in a form's sheet.
  const noTimes = 'Full name,Mobile phone,Will you join us?,Adults in party\nAsha Rao,2565550101,Regretfully declines,\nAsha Rao,2565550101,Joyfully accepts,4\n';
  const n = matchReplies(contacts(), replies(noTimes));
  assert.deepEqual([n.byPhone.get('12565550101').answer, n.byPhone.get('12565550101').adults], ['yes', 4]);
  // Times as Excel keeps them (a count of days) are compared too.
  const excel = TITLES + '\n46450.5,Asha Rao,2565550101,Regretfully declines,,,,\n46449.25,Asha Rao,2565550101,Joyfully accepts,2,0,,\n';
  assert.equal(matchReplies(contacts(), replies(excel)).byPhone.get('12565550101').answer, 'no');
});

test('a name is only trusted when there is no doubt', () => {
  const twoDevs = LIST + 'Dev Menon,2565550107\n';
  const m = matchReplies(parseContacts(twoDevs).contacts, replies());
  assert.equal(m.byPhone.has('12565550104'), false);
  assert.equal(m.byPhone.has('12565550107'), false);
  assert.deepEqual(m.unmatched.map((r) => r.name), ['Dev Menon', 'Gita Varma']);
  assert.equal(nameKey('  DEV   Menon. '), 'dev menon');
  assert.equal(nameKey('Zoë Méndez'), 'zoe mendez');
  assert.equal(phoneKey('+1 (256) 555-0101'), '2565550101');
  assert.equal(phoneKey('555-0101'), '');
});

test('a reply from another phone can be matched by hand, and a link that no longer fits is ignored', () => {
  const people = contacts();
  const gita = '2565550170';
  let m = matchReplies(people, replies(), { [gita]: '12565550106' });
  const farid = m.byPhone.get('12565550106');
  assert.deepEqual([farid.answer, farid.adults, farid.by, farid.replyName, farid.key], ['yes', 2, 'hand', 'Gita Varma', gita]);
  assert.deepEqual(m.unmatched, []);
  // Someone with a reply of their own keeps it.
  m = matchReplies(people, replies(), { [gita]: '12565550101' });
  assert.equal(m.byPhone.get('12565550101').replyName, 'Asha Rao');
  assert.deepEqual(m.unmatched.map((r) => r.name), ['Gita Varma']);
  // A link to someone who left the list, or for a reply that left the file, changes nothing.
  m = matchReplies(people, replies(), { [gita]: '19999999999', '0000000000': '12565550106' });
  assert.deepEqual(m.unmatched.map((r) => r.name), ['Gita Varma']);
  assert.equal(m.byPhone.has('12565550106'), false);
  // Her own match comes before a match by name.
  m = matchReplies(people, replies(), { 2565550199: '12565550105' });
  assert.equal(m.byPhone.get('12565550105').replyName, 'Dev Menon');
  assert.equal(m.byPhone.has('12565550104'), false);
});

test('two guests who RSVP together go by one RSVP, and a guest\'s own RSVP is never replaced', () => {
  const people = contacts();
  const [asha, bala, chitra, dev, esha, farid] = ['12565550101', '12565550102', '919876543210', '12565550104', '12565550105', '12565550106'];
  const plain = matchReplies(people, replies());
  // Esha sent nothing. Asha said yes for 2 adults and 1 child, and the two RSVP together.
  for (const pairs of [[[esha, asha]], [[asha, esha]]]) {
    const m = matchReplies(people, replies(), {}, pairs);
    const e = m.byPhone.get(esha);
    assert.deepEqual([e.by, e.answer, e.adults, e.children], ['together', 'yes', 2, 1]);
    assert.deepEqual(e.whose, { phone: asha, name: 'Asha Rao' });
    assert.equal(replyWords(e), "Yes, 2 adults and 1 child (Asha Rao's RSVP)");
    assert.equal(m.byPhone.get(asha).by, 'phone', 'the guest who sent it is as before');
    assert.equal(replyWords(m.byPhone.get(asha)), 'Yes, 2 adults and 1 child');
    assert.deepEqual(m.unmatched, plain.unmatched, 'replies from numbers that are on nobody\'s line are as before');
    assert.equal(m.byPhone.size, plain.byPhone.size + 1);
  }
  // Neither has replied: neither has a reply.
  let m = matchReplies(people, replies(), {}, [[esha, farid]]);
  assert.equal(m.byPhone.has(esha), false);
  assert.equal(m.byPhone.has(farid), false);
  // Each sent an RSVP: each goes by their own.
  m = matchReplies(people, replies(), {}, [[asha, bala]]);
  assert.deepEqual([m.byPhone.get(asha).answer, m.byPhone.get(asha).by], ['yes', 'phone']);
  assert.deepEqual([m.byPhone.get(bala).answer, m.byPhone.get(bala).by], ['no', 'phone']);
  // A decline counts for both in the same way.
  m = matchReplies(people, replies(), {}, [[farid, bala]]);
  assert.equal(m.byPhone.get(farid).answer, 'no');
  assert.equal(replyWords(m.byPhone.get(farid)), "Declined (Bala Iyer's RSVP)");
  // Three guests: the latest RSVP that any of them sent counts for the one who sent none.
  m = matchReplies(people, replies(), {}, [[esha, asha], [esha, chitra]]);
  assert.deepEqual([m.byPhone.get(esha).adults, m.byPhone.get(esha).children, m.byPhone.get(esha).whose.name], [1, 0, 'Chitra Nair']);
  assert.equal(m.byPhone.get(asha).adults, 2, 'and the others keep their own');
  m = matchReplies(people, replies(), {}, [[asha, chitra], [chitra, esha]]);
  assert.equal(m.byPhone.get(esha).whose.name, 'Chitra Nair', 'pairs that share a guest are one party');
  // An RSVP that was matched by name (Dev used another phone) can be the one two guests share.
  m = matchReplies(people, replies(), {}, [[farid, dev]]);
  assert.deepEqual([m.byPhone.get(farid).adults, m.byPhone.get(farid).children, m.byPhone.get(farid).whose.name], [3, 2, 'Dev Menon']);
  // A reply she matched to a guest by hand is that guest's own, and comes before a shared one.
  m = matchReplies(people, replies(), { 2565550170: esha }, [[esha, bala]]);
  assert.deepEqual([m.byPhone.get(esha).by, m.byPhone.get(esha).answer, m.byPhone.get(esha).replyName], ['hand', 'yes', 'Gita Varma']);
  // A pair with someone who is not on the list, a guest paired with themselves, and anything unreadable change nothing.
  m = matchReplies(people, replies(), {}, [[esha, '19999999999'], [esha, esha], null, 'x', [esha], {}]);
  assert.equal(m.byPhone.has(esha), false);
  assert.equal(m.byPhone.size, plain.byPhone.size);
  // A guest with no name on the list is still named in some way.
  assert.equal(replyWords({ answer: 'no', by: 'together', whose: { phone: '1', name: '' } }), 'Declined (the RSVP they share)');
});

test('a guest who goes by another guest\'s RSVP gets the same reminders as that guest', () => {
  const people = contacts();
  const [asha, bala, esha] = ['12565550101', '12565550102', '12565550105'];
  const evite = new Map(people.map((c) => [c.phone, { phone: c.phone, result: 'sent' }]));
  const ctx = (pairs) => ({ contacts: people, match: matchReplies(people, replies(), {}, pairs).byPhone, eviteStatuses: evite });
  const who = (id, pairs) => audience(getSend(id), ctx(pairs));
  // On her own, Esha has not replied: she gets the reminders to RSVP and none of the others.
  assert.deepEqual(names(who('rsvp-1', [])), ['Esha Pillai', 'Farid Khan']);
  assert.deepEqual(names(who('yes-1', [])), ['Asha Rao', 'Chitra Nair', 'Dev Menon']);
  // With Asha, who said yes: no more reminders to RSVP, and the reminders for guests who said yes, with Asha's party.
  assert.deepEqual(names(who('rsvp-1', [[esha, asha]])), ['Farid Khan']);
  assert.equal(who('rsvp-1', [[esha, asha]]).leftOut.saidYes, 4);
  const yes = who('yes-1', [[esha, asha]]);
  assert.deepEqual(names(yes), ['Asha Rao', 'Chitra Nair', 'Dev Menon', 'Esha Pillai']);
  assert.deepEqual(yes.people.find((c) => c.name === 'Esha Pillai').rsvp, { adults: 2, children: 1 });
  // With Bala, who declined: no reminder of either kind.
  assert.deepEqual(names(who('rsvp-2', [[esha, bala]])), ['Farid Khan']);
  assert.deepEqual(names(who('yes-2', [[esha, bala]])), ['Asha Rao', 'Chitra Nair', 'Dev Menon']);
  assert.equal(who('yes-2', [[esha, bala]]).leftOut.declined, 2);
});

// ---- who gets what -----------------------------------------------------------

function context(eviteResults) {
  const people = contacts();
  const evite = new Map();
  for (const c of people) {
    const result = (eviteResults && eviteResults[c.name]) || 'sent';
    if (result !== 'none') evite.set(c.phone, { phone: c.phone, result });
  }
  return { contacts: people, match: matchReplies(people, replies()).byPhone, eviteStatuses: evite };
}
const names = (who) => who.people.map((c) => c.name);

test('there are five things to send: the evite, two reminders to RSVP, and two for guests who said yes', () => {
  assert.deepEqual(SENDS.map((s) => s.id), ['evite', 'rsvp-1', 'rsvp-2', 'yes-1', 'yes-2']);
  assert.equal(getSend('yes-2').title, 'Second reminder for guests who said yes');
  assert.equal(getSend('rsvp-2').title, 'Second reminder to RSVP');
  assert.equal(getSend('rsvp-2').dateKey, 'RSVP_REMINDER_2');
  assert.equal(getSend(undefined).id, 'evite');
  assert.equal(getSend('nonsense'), null);
  // The third reminders are gone, but a result for one in an older log still has a name.
  assert.equal(getSend('rsvp-3'), null);
  assert.equal(getSend('yes-3'), null);
  assert.deepEqual(['evite', 'rsvp-2', 'yes-1', 'rsvp-3', 'yes-3', 'nonsense'].map(sendLabel), ['Evite', 'RSVP reminder 2', 'Yes reminder 1', 'RSVP reminder 3', 'Yes reminder 3', 'nonsense']);
});

test('guests who said yes get the yes reminders, with their own party size', () => {
  const who = audience(getSend('yes-1'), context());
  assert.deepEqual(names(who), ['Asha Rao', 'Chitra Nair', 'Dev Menon']);
  assert.deepEqual(who.people.map((c) => c.rsvp), [{ adults: 2, children: 1 }, { adults: 1, children: 0 }, { adults: 3, children: 2 }]);
  assert.equal(leftOutWords(getSend('yes-1'), who.leftOut), '1 declined, 2 have not replied');
});

test('guests who have not replied get the reminders to RSVP, and only if the evite reached them', () => {
  const who = audience(getSend('rsvp-2'), context());
  assert.deepEqual(names(who), ['Esha Pillai', 'Farid Khan']);
  assert.equal(leftOutWords(getSend('rsvp-2'), who.leftOut), '3 said yes, 1 declined');

  const some = audience(getSend('rsvp-2'), context({ 'Esha Pillai': 'not_on_whatsapp', 'Farid Khan': 'none' }));
  assert.deepEqual(names(some), []);
  assert.equal(leftOutWords(getSend('rsvp-2'), some.leftOut), '3 said yes, 1 declined, 1 has not been sent the evite, 1 is not on WhatsApp');
  const unsure = audience(getSend('rsvp-1'), context({ 'Esha Pillai': 'unsure', 'Farid Khan': 'skipped' }));
  assert.deepEqual(names(unsure), []);
});

test('guests who declined get no reminder of either kind', () => {
  for (const send of SENDS.filter((s) => s.group !== 'evite')) {
    assert.equal(names(audience(send, context())).includes('Bala Iyer'), false, send.id);
  }
});

test('without the replies file a reminder goes to nobody; the evite goes to the whole list', () => {
  const ctx = Object.assign(context(), { match: null });
  assert.deepEqual(names(audience(getSend('rsvp-1'), ctx)), []);
  assert.deepEqual(names(audience(getSend('yes-1'), ctx)), []);
  assert.equal(audience(getSend('evite'), ctx).people.length, 6);
});

test('the planned day of each reminder, and when reminders switch off', () => {
  const { days } = dates.readDates(dates.datesFileText());
  const plan = (id, today) => schedule(getSend(id), days, today);
  assert.deepEqual(plan('rsvp-1', '2026-12-29'), { planned: '2027-03-16', plannedText: 'March 16, 2027', note: '12 days before the last day to RSVP', state: 'future', away: 77 });
  assert.equal(plan('rsvp-1', '2027-03-16').state, 'today');
  assert.deepEqual([plan('rsvp-1', '2027-03-17').state, plan('rsvp-1', '2027-03-17').away], ['past', -1]);
  assert.deepEqual([plan('rsvp-2', '2027-03-20').plannedText, plan('rsvp-2', '2027-03-20').note], ['March 26, 2027', '2 days before the last day to RSVP']);
  assert.deepEqual([plan('yes-1', '2027-04-01').plannedText, plan('yes-1', '2027-04-01').note], ['March 28, 2027', '14 days before the engagement']);
  assert.deepEqual([plan('yes-2', '2027-04-01').plannedText, plan('yes-2', '2027-04-01').note], ['April 4, 2027', '7 days before the engagement']);
  assert.equal(plan('evite', '2027-04-01').state, '');

  assert.equal(dateBlock(getSend('evite'), {}, '2027-06-01'), '');
  assert.equal(dateBlock(getSend('rsvp-2'), days, '2027-03-28'), '', 'the last day to RSVP still counts');
  assert.match(dateBlock(getSend('rsvp-2'), days, '2027-03-29'), /last day to RSVP \(March 28, 2027\) has passed/);
  assert.equal(dateBlock(getSend('yes-2'), days, '2027-04-11'), '');
  assert.match(dateBlock(getSend('yes-2'), days, '2027-04-12'), /engagement day \(April 11, 2027\) has passed/);
  const broken = Object.assign({}, days);
  delete broken.YES_REMINDER_2;
  assert.match(dateBlock(getSend('yes-2'), broken, '2027-03-01'), /cannot be read/);
  assert.equal(schedule(getSend('yes-2'), broken, '2027-03-01').state, 'unreadable');
  delete broken.RSVP_LAST_DAY;
  assert.match(dateBlock(getSend('rsvp-1'), broken, '2027-03-01'), /RSVP_LAST_DAY/);
});

// ---- the words ---------------------------------------------------------------

test('party words and counts read naturally: "you" for a guest alone, "you and your family" for a party', () => {
  assert.equal(partyWords(1, 0), 'you');
  assert.equal(partyWords(2, 0), 'you and your family');
  assert.equal(partyWords(1, 1), 'you and your family');
  assert.equal(partyWords(2, 2), 'you and your family');
  assert.equal(partyWords(0, 0), 'you');
  assert.equal(partyWords(0, 1), 'you');
  assert.equal(countWords(1, 0), '1 adult');
  assert.equal(countWords(2, 0), '2 adults');
  assert.equal(countWords(2, 1), '2 adults and 1 child');
  assert.equal(countWords(1, 3), '1 adult and 3 children');
});

test('a reminder is filled in for each guest, and anything left over is caught', () => {
  const extras = { eventDate: 'Sunday, April 11, 2027', rsvpBy: 'March 28, 2027' };
  const guest = { name: 'Asha Rao', rsvp: { adults: 2, children: 1 } };
  assert.equal(
    renderMessage('Dear {name},\nSee {party} on {event_date}. RSVP for {count}. Reply by {RSVP_BY}.', guest, extras),
    'Dear Asha Rao,\nSee you and your family on Sunday, April 11, 2027. RSVP for 2 adults and 1 child. Reply by March 28, 2027.'
  );
  assert.equal(renderMessage('We cannot wait to see {party}.', { name: 'Chitra Nair', rsvp: { adults: 1, children: 0 } }, extras), 'We cannot wait to see you.');
  // The evite's message works as it always did.
  assert.equal(renderMessage('Dear {name},\n\nPlease join us.', { name: 'Asha' }), 'Dear Asha,\n\nPlease join us.');
  assert.equal(renderMessage('Dear {name},\n\nPlease join us.', { name: '' }), 'Please join us.');
  // What cannot be filled in stays as typed, so that it can be seen and refused.
  const left = renderMessage('See {party} at [venue] on {event_date}, {nmae}.', { name: 'Asha' }, {});
  assert.equal(left, 'See {party} at [venue] on {event_date}, {nmae}.');
  assert.deepEqual(leftovers(left), ['{party}', '[venue]', '{event_date}', '{nmae}']);
  assert.deepEqual(leftovers('Dear Asha, see you on Sunday (lunch to follow).'), []);
});

test('every message that comes with the sender fills in cleanly and fits under the picture', () => {
  const extras = { eventDate: 'Sunday, April 11, 2027', rsvpBy: 'March 28, 2027' };
  const guest = { name: 'Subbulakshmi Venkatesh', rsvp: { adults: 2, children: 1 } };
  for (const send of SENDS) {
    const file = send.group === 'evite' ? 'default-message.txt' : path.join('default-reminders', send.id + '.txt');
    const template = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const words = renderMessage(template, guest, extras);
    assert.deepEqual(leftovers(words), [], send.id);
    assert.ok(words.length < 1024, `${send.id} is ${words.length} characters`);
    assert.match(words, /^(\*RSVP confirmed\*\n\n)?Dear Subbulakshmi Venkatesh,/, send.id);
    assert.match(words, /Mr\. & Mrs\. Venkatesh$/, send.id);
    assert.match(words, /https:\/\/savitha-v\.github\.io\/engagement\//, send.id);
    assert.equal(/\{name\}/.test(template), true, send.id);
    // The yes reminders speak of the guest's own party; the others cannot.
    assert.equal(/\{party\}|\{count\}/.test(template), send.group === 'yes', send.id);
    // Her family's wording rules.
    assert.doesNotMatch(words, /promise|formally agree|the deciding|ring|tamboolam/i, send.id);
    // A list of three or more always has a comma before its "and".
    assert.doesNotMatch(words, /\b\w+, \w+(?: \w+)? and \b/, send.id);
  }
});

// ---- her folder --------------------------------------------------------------

function folder() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'evite-test-'));
}

test('each reminder has its own message file, and unedited wording is never frozen', () => {
  const dir = folder();
  const store = new Store(dir);
  assert.equal(store.loadMessage('the wording that comes with the sender\n', 'yes-1'), 'the wording that comes with the sender\n');
  assert.equal(fs.existsSync(path.join(dir, 'message-yes-1.txt')), false, 'nothing is written until she changes it');
  store.saveMessage('Hers\n', 'yes-1');
  store.saveMessage('The evite, hers\n');
  assert.equal(fs.readFileSync(path.join(dir, 'message-yes-1.txt'), 'utf8'), 'Hers\n');
  assert.equal(fs.readFileSync(path.join(dir, 'message.txt'), 'utf8'), 'The evite, hers\n');
  assert.equal(store.loadMessage('default', 'yes-1'), 'Hers\n');
  assert.equal(store.loadMessage('default', 'yes-2'), 'default');
  assert.equal(store.loadMessage('default'), 'The evite, hers\n');
  fs.writeFileSync(path.join(dir, 'message-rsvp-1.txt'), '\uFEFFFrom Notepad\r\nline two\r\n');
  assert.equal(store.loadMessage('default', 'rsvp-1'), 'From Notepad\nline two\n');
});

test('a saved message that is still the wording of an older sender gives way to the new wording; her own wording never does', () => {
  const dir = folder();
  const store = new Store(dir);
  const file = (id) => path.join(dir, `message-${id}.txt`);
  const wasOld = (text) => text.trim() === 'The old wording';
  // The page saves a message as soon as anything is typed in its box, so the old wording can be on file word for word.
  fs.writeFileSync(file('rsvp-2'), '\uFEFFThe old wording\r\n');
  assert.equal(store.loadMessage('The new wording\n', 'rsvp-2', wasOld), 'The new wording\n');
  assert.equal(fs.existsSync(file('rsvp-2')), false, 'the file is cleared away, so later wording is not held back either');
  // The same goes for a saved copy of the wording as it is now.
  fs.writeFileSync(file('yes-1'), 'The new wording\n\n');
  assert.equal(store.loadMessage('The new wording\n', 'yes-1', wasOld), 'The new wording\n');
  assert.equal(fs.existsSync(file('yes-1')), false);
  // What she wrote herself stays, even if it differs by one word.
  fs.writeFileSync(file('yes-2'), 'The old wording, plus a line of hers\n');
  assert.equal(store.loadMessage('The new wording\n', 'yes-2', wasOld), 'The old wording, plus a line of hers\n');
  assert.equal(fs.existsSync(file('yes-2')), true);

  // "Use the wording that came with the sender": her version is put aside, not thrown out.
  store.forgetMessage('yes-2', true);
  assert.equal(fs.existsSync(file('yes-2')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'message-yes-2.previous.txt'), 'utf8'), 'The old wording, plus a line of hers\n');
  assert.equal(store.loadMessage('The new wording\n', 'yes-2', wasOld), 'The new wording\n');
  store.saveMessage('Hers again\n', 'yes-2');
  store.forgetMessage('yes-2', true);
  assert.equal(fs.readFileSync(path.join(dir, 'message-yes-2.previous.txt'), 'utf8'), 'Hers again\n', 'only the latest one is kept');
  store.forgetMessage('yes-2', true); // nothing saved: nothing to do
  store.saveMessage('The evite, hers\n');
  store.forgetMessage(undefined, true);
  assert.equal(fs.readFileSync(path.join(dir, 'message.previous.txt'), 'utf8'), 'The evite, hers\n');
});

test('the dates file is made on first use and then left alone', () => {
  const dir = folder();
  const store = new Store(dir);
  assert.equal(store.datesStamp(), 'none');
  const first = store.loadDatesText();
  assert.match(first, /YES_REMINDER_1 = March 28, 2027/);
  assert.equal(fs.readFileSync(path.join(dir, 'reminder-dates.txt'), 'utf8'), first);
  fs.writeFileSync(path.join(dir, 'reminder-dates.txt'), first.replace('April 4, 2027', 'April 5, 2027'));
  assert.match(store.loadDatesText(), /YES_REMINDER_2 = April 5, 2027/);
  assert.notEqual(store.datesStamp(), 'none');
  // Her own notes and layout stay too: the file is only ever rewritten when it is one from before.
  const hers = first.replace('# THE DATES', '# MY DATES').replace('April 4, 2027', '4/6/2027');
  fs.writeFileSync(path.join(dir, 'reminder-dates.txt'), hers);
  assert.equal(store.loadDatesText(), hers);
  assert.equal(fs.readFileSync(path.join(dir, 'reminder-dates.txt'), 'utf8'), hers);
});

test('her dates file from when there were six reminders is rewritten once, keeping what she changed', () => {
  const dir = folder();
  fs.writeFileSync(path.join(dir, 'reminder-dates.txt'), SIX_DATES.replace('YES_REMINDER_1 = March 28, 2027', 'YES_REMINDER_1 = March 27, 2027'));
  const store = new Store(dir);
  const now = store.loadDatesText();
  assert.equal(fs.readFileSync(path.join(dir, 'reminder-dates.txt'), 'utf8'), now, 'the file in her folder is the new one');
  assert.deepEqual(dates.readDates(now), {
    days: { EVENT_DAY: '2027-04-11', RSVP_LAST_DAY: '2027-03-28', RSVP_REMINDER_1: '2027-03-16', RSVP_REMINDER_2: '2027-03-26', YES_REMINDER_1: '2027-03-27', YES_REMINDER_2: '2027-04-04' },
    problems: [],
  });
  assert.match(fs.readFileSync(path.join(dir, 'sender-trouble.txt'), 'utf8'), /reminder-dates\.txt was brought up to date/);
  assert.equal(store.loadDatesText(), now, 'and after that it is left alone');
});

// ---- starting fresh ----------------------------------------------------------

test('what the memory holds is summed up in words, and tests are counted apart', () => {
  const dir = folder();
  const store = new Store(dir);
  assert.deepEqual(store.record(), { events: 0, sentPeople: 0, tests: 0, lines: [] });
  store.addEvent({ phone: '12565550101', name: 'Asha Rao', result: 'sent' }); // the evite: events from the first version carry no mark
  store.addEvent({ phone: '12565550102', name: 'Bala Iyer', result: 'sent' });
  store.addEvent({ phone: '12565550199', name: 'Test Guest', result: 'not_on_whatsapp' });
  store.addEvent({ phone: '12565550103', name: 'Chitra Nair', result: 'failed' });
  store.addEvent({ phone: '12565550103', name: 'Chitra Nair', result: 'cleared' }); // put back to try again: no result
  store.addEvent({ phone: '12565550100', result: 'test_sent' });
  store.addEvent({ send: 'rsvp-1', phone: '12565550101', name: 'Asha Rao', result: 'sent' });
  store.addEvent({ send: 'yes-1', phone: '12565550102', name: 'Bala Iyer', result: 'sent' });
  store.addEvent({ send: 'yes-1', phone: '12565550100', result: 'test_sent' });
  store.addEvent({ send: 'yes-3', phone: '12565550104', name: 'Dev Menon', result: 'sent' }); // a reminder the sender no longer has
  assert.deepEqual(store.record(), {
    events: 10,
    sentPeople: 3,
    tests: 2,
    lines: [
      'The evite: sent to 2, 1 with another result',
      'First reminder to RSVP: sent to 1',
      'First reminder for guests who said yes: sent to 1',
      'Yes reminder 3: sent to 1',
    ],
  });
});

test('starting fresh empties the log and the memory, puts the old ones away, and touches nothing else', () => {
  const dir = folder();
  let store = new Store(dir);
  assert.equal(store.startFresh(), '', 'nothing to put away in a new folder');
  assert.equal(fs.existsSync(path.join(dir, 'old-logs')), false);

  store.saveList('csv', LIST);
  store.saveMessage('Hers\n', 'yes-1');
  store.saveSettings({ batchSize: 5 });
  store.savePairs([['12565550105', '12565550101']]);
  store.saveLinks({ 2565550170: '12565550106' });
  store.saveSheetLink({ url: 'https://script.google.com/macros/s/made-up/exec', key: 'a'.repeat(64) });
  const datesText = store.loadDatesText();
  fs.mkdirSync(path.join(dir, 'whatsapp-link'));
  fs.writeFileSync(path.join(dir, 'whatsapp-link', 'session'), 'linked');
  store.addEvent({ phone: '12565550101', name: 'Asha Rao', result: 'sent' });
  store.addEvent({ send: 'rsvp-1', phone: '12565550101', name: 'Asha Rao', result: 'sent' });
  store.addEvent({ phone: '12565550100', result: 'test_sent' });
  const memoryBefore = fs.readFileSync(path.join(dir, 'sender-memory.json'), 'utf8');
  const logBefore = fs.readFileSync(path.join(dir, 'send-log.csv'), 'utf8');
  assert.equal(logBefore.trim().split('\r\n').length, 4);

  const kept = store.startFresh();
  assert.match(kept, /^old-logs[\\/]\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/);
  assert.equal(fs.readFileSync(path.join(dir, kept, 'sender-memory.json'), 'utf8'), memoryBefore, 'the memory from before is kept whole');
  assert.equal(fs.readFileSync(path.join(dir, kept, 'send-log.csv'), 'utf8'), logBefore, 'and so is the log');
  assert.deepEqual(store.record(), { events: 0, sentPeople: 0, tests: 0, lines: [] });
  assert.equal(store.statuses('evite').size + store.statuses('rsvp-1').size + store.tests('evite').length, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'send-log.csv'), 'utf8'), '\uFEFFWhen,Name,Phone,Message,Result,Details\r\n', 'the log has only its header row');

  // A sender started afterward begins from the empty memory too.
  store = new Store(dir);
  assert.equal(store.damaged, '');
  assert.equal(store.statuses('evite').size, 0);
  // Everything else is as it was.
  assert.equal(store.currentList().kind, 'csv');
  assert.equal(store.loadMessage('default', 'yes-1'), 'Hers\n');
  assert.equal(store.loadSettings().batchSize, 5);
  assert.deepEqual(store.loadPairs(), [['12565550105', '12565550101']]);
  assert.deepEqual(store.loadLinks(), { 2565550170: '12565550106' });
  assert.equal(store.loadSheetLink().key, 'a'.repeat(64));
  assert.equal(store.loadDatesText(), datesText);
  assert.equal(fs.readFileSync(path.join(dir, 'whatsapp-link', 'session'), 'utf8'), 'linked');

  // A second fresh start in the same second gets its own folder, and nothing kept before is overwritten.
  store.addEvent({ phone: '12565550102', name: 'Bala Iyer', result: 'sent' });
  const again = store.startFresh();
  store.addEvent({ phone: '12565550103', name: 'Chitra Nair', result: 'sent' });
  const third = store.startFresh();
  assert.equal(new Set([kept, again, third]).size, 3);
  assert.equal(fs.readFileSync(path.join(dir, kept, 'sender-memory.json'), 'utf8'), memoryBefore);
  assert.match(fs.readFileSync(path.join(dir, again, 'sender-memory.json'), 'utf8'), /Bala Iyer/);
  assert.match(fs.readFileSync(path.join(dir, third, 'sender-memory.json'), 'utf8'), /Chitra Nair/);
});

test('a memory file that cannot be read is never cleared by starting fresh', () => {
  const dir = folder();
  fs.writeFileSync(path.join(dir, 'sender-memory.json'), '{ "events": [ oops');
  const store = new Store(dir);
  assert.notEqual(store.damaged, '');
  assert.throws(() => store.startFresh(), /sender-memory\.json could not be read/);
  assert.equal(fs.readFileSync(path.join(dir, 'sender-memory.json'), 'utf8'), '{ "events": [ oops');
  assert.equal(fs.existsSync(path.join(dir, 'old-logs')), false);
});

test('a new replies file replaces the old one, which is kept, and how old the chosen file was is remembered', () => {
  const dir = folder();
  const store = new Store(dir);
  assert.equal(store.currentReplies(), null);
  assert.equal(store.repliesMadeAt(), null);
  const yesterday = Date.now() - 26 * 3600 * 1000;
  store.saveReplies('csv', 'one', yesterday);
  assert.equal(store.currentReplies().kind, 'csv');
  assert.ok(Date.now() - store.currentReplies().mtimeMs < 5000, 'the file counts from when she chose it');
  assert.equal(store.repliesMadeAt(), yesterday);
  store.saveReplies('xlsx', Buffer.from('two'));
  assert.equal(store.currentReplies().kind, 'xlsx');
  assert.equal(store.repliesMadeAt(), null);
  assert.equal(fs.readFileSync(path.join(dir, 'replies.previous.csv'), 'utf8'), 'one');
  assert.equal(fs.existsSync(path.join(dir, 'replies.csv')), false);
  // A time in the future is not believed.
  store.saveReplies('xlsx', Buffer.from('three'), Date.now() + 9e9);
  assert.equal(store.repliesMadeAt(), null);
  // A file she puts in the folder herself is not taken for the one chosen on the page.
  store.saveReplies('xlsx', Buffer.from('four'), yesterday);
  fs.writeFileSync(path.join(dir, 'replies.xlsx'), 'five, put here by hand');
  assert.equal(store.repliesMadeAt(), null);
  // The contact list is a different file altogether.
  assert.equal(store.currentList(), null);
});

test('the matches she makes by hand are kept in her folder, and a damaged file means none', () => {
  const dir = folder();
  const store = new Store(dir);
  assert.deepEqual(store.loadLinks(), {});
  store.saveLinks({ 2565550170: '12565550107' });
  assert.deepEqual(new Store(dir).loadLinks(), { 2565550170: '12565550107' });
  fs.writeFileSync(path.join(dir, 'reply-links.json'), JSON.stringify({ 2565550170: '12565550107', short: '1', 2565550171: 5, 2565550172: 'abc' }));
  assert.deepEqual(store.loadLinks(), { 2565550170: '12565550107' });
  fs.writeFileSync(path.join(dir, 'reply-links.json'), '{ oops');
  assert.deepEqual(store.loadLinks(), {});
});

test('the guests she says RSVP together are kept in her folder, and a damaged file means none', () => {
  const dir = folder();
  const store = new Store(dir);
  assert.deepEqual(store.loadPairs(), []);
  store.savePairs([['12565550105', '12565550101']]);
  assert.deepEqual(new Store(dir).loadPairs(), [['12565550105', '12565550101']]);
  fs.writeFileSync(
    path.join(dir, 'rsvp-together.json'),
    JSON.stringify([['12565550105', '12565550101'], ['12565550101', '12565550105'], ['12565550105', '12565550105'], ['1', '12565550101'], ['12565550106'], 'x', null, [5, 6], ['12565550106', '12565550102', '12565550101']])
  );
  assert.deepEqual(store.loadPairs(), [['12565550105', '12565550101']], 'a pair is kept once, and anything else is dropped');
  fs.writeFileSync(path.join(dir, 'rsvp-together.json'), '[ oops');
  assert.deepEqual(store.loadPairs(), []);
  fs.writeFileSync(path.join(dir, 'rsvp-together.json'), '{"12565550105":"12565550101"}');
  assert.deepEqual(store.loadPairs(), []);
});

test('whether a reminder carries the picture is a setting she can change', () => {
  const fresh = cleanSettings({});
  assert.deepEqual(fresh.pictures, { 'rsvp-1': true, 'rsvp-2': true, 'yes-1': false, 'yes-2': false });
  const changed = cleanSettings({ pictures: { 'yes-1': true, 'rsvp-2': false, evite: false, nonsense: true, 'yes-2': 'yes', 'yes-3': true } });
  assert.deepEqual(changed.pictures, { 'rsvp-1': true, 'rsvp-2': false, 'yes-1': true, 'yes-2': false }, 'a choice for a reminder that no longer exists is dropped');
  const dir = folder();
  const store = new Store(dir);
  store.saveSettings({ pictures: { 'yes-2': true } });
  assert.equal(store.saveSettings({ batchSize: 5 }).pictures['yes-2'], true, 'saving the pace keeps the picture choices');
});

// ---- the replies as an Excel download ---------------------------------------

test('the replies are found in an Excel download, whichever tab they are on', () => {
  const { readXlsxSheets } = require('../lib/xlsx');
  const sheets = readXlsxSheets(fs.readFileSync(path.join(__dirname, 'fixtures', 'replies-made-up.xlsx')));
  assert.deepEqual(sheets.map((s) => s.name), ['Notes', 'Form Responses 1']);
  assert.equal(looksLikeReplies(sheets[0].rows[0]), false);
  assert.equal(looksLikeReplies(sheets[1].rows[0]), true);
  const parsed = parseReplies(sheets[1].rows);
  assert.equal(parsed.error, '');
  assert.equal(parsed.replies.length, 6);
  const m = matchReplies(contacts(), parsed);
  // Asha replied twice; the later one (4 adults) counts, by the time Excel kept.
  assert.deepEqual([m.byPhone.get('12565550101').adults, m.byPhone.get('12565550101').children], [4, 0]);
  assert.equal(m.repeated, 1);
  assert.equal(m.byPhone.get('12565550102').answer, 'no');
  assert.equal(m.byPhone.get('919876543210').answer, 'yes');
  assert.equal(m.byPhone.get('12565550104').by, 'name');
  assert.deepEqual(m.unmatched.map((r) => r.name), ['Gita Varma']);
});
