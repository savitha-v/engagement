'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkLink, newKey, isKey, fetchReplies, TITLES } = require('../lib/sheet');
const { startPracticeSheet, FILE } = require('../lib/practice-sheet');
const { parseReplies } = require('../lib/replies');

/*
 * The link to the RSVP sheet. Nothing here talks to Google: the stand-in
 * sheet runs on this computer, and everyone in it is made up.
 */

const REAL = 'https://script.google.com/macros/s/AKfycbx_made-up_0123456789abcdefghijklmnopqrstuvwxyz/exec';
const ROWS =
  TITLES.join(',') +
  ',Food allergies,Note for the couple\r\n' +
  '3/1/2027 10:00:00,Asha Rao,(256) 555-0101,Joyfully accepts,2,1,peanuts,So happy for you\r\n' +
  '3/2/2027 9:30:00,Bala Iyer,256-555-0102,Regretfully declines,,,,Sorry to miss it\r\n';

test('the link she pastes: only the web app link of the script is taken', () => {
  assert.deepEqual(checkLink(REAL), { ok: true, url: REAL });
  assert.deepEqual(checkLink(`  "${REAL}?authuser=0#x" \n`), { ok: true, url: REAL }, 'spaces, quotes, and anything after the link are dropped');
  assert.deepEqual(checkLink(REAL + '/'), { ok: true, url: REAL });
  assert.deepEqual(checkLink(REAL.replace('/macros/s/', '/macros/u/1/s/')), { ok: true, url: REAL }, 'the /u/1/ a browser adds for a second Google account is dropped');
  const work = 'https://script.google.com/a/macros/example.com/s/AKfycbx_made-up_0123456789abcdef/exec';
  assert.deepEqual(checkLink(work), { ok: true, url: work });

  assert.match(checkLink('').problem, /Paste the web app link first/);
  assert.match(checkLink('hello').problem, /not a link/);
  assert.match(checkLink(REAL.replace(/exec$/, 'dev')).problem, /test link, which ends in \/dev/);
  assert.match(checkLink('https://docs.google.com/spreadsheets/d/1abcDEF/edit#gid=0').problem, /link to the sheet or the form itself/);
  assert.match(checkLink('https://script.google.com/home/projects/1abcDEF/edit').problem, /link to the script editor/);
  assert.match(checkLink('https://script.google.com/macros/s/short/exec').problem, /not the "Web app" link/);
  assert.match(checkLink(REAL.replace('https:', 'http:')).problem, /not the "Web app" link/);
  assert.match(checkLink('https://script.google.com.example.org/macros/s/AKfycbx_made-up_0123456789abcdef/exec').problem, /not the "Web app" link/);
  assert.match(checkLink('http://127.0.0.1:5000/macros/s/practice-sheet-made-up-replies/exec').problem, /not the "Web app" link/, 'the stand-in is for practice mode only');

  // Practice mode talks to the stand-in on this computer and to nothing else.
  assert.equal(checkLink('http://127.0.0.1:5000/macros/s/practice-sheet-made-up-replies/exec', true).ok, true);
  assert.match(checkLink(REAL, true).problem, /Practice mode uses the practice sheet only/);
  assert.match(checkLink('http://localhost:5000/macros/s/x/exec', true).problem, /practice sheet only/);
});

test('a key is long, random, and never the same twice', () => {
  const a = newKey();
  const b = newKey();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  assert.equal(isKey(a), true);
  assert.equal(isKey('short'), false);
  assert.equal(isKey(undefined), false);
});

test('the stand-in sheet: the first sender to connect is the only one answered', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evite-sheet-'));
  const sheet = await startPracticeSheet(dir);
  try {
    assert.equal(fs.readFileSync(path.join(dir, FILE), 'utf8'), TITLES.join(',') + '\r\n', 'the file of made-up replies starts with its titles only');
    assert.equal(checkLink(sheet.url, true).ok, true);
    fs.writeFileSync(path.join(dir, FILE), ROWS);
    const mine = newKey();
    const other = newKey();

    await assert.rejects(fetchReplies({ url: sheet.url, key: mine }), (e) => e.code === 'unpaired' && e.forUser && /Connect again/.test(e.message));
    const got = await fetchReplies({ url: sheet.url, key: mine, pair: true });
    assert.deepEqual(got.rows[0], TITLES);
    assert.deepEqual(got.rows.slice(1), [
      [new Date('3/1/2027 10:00:00').toISOString(), 'Asha Rao', '(256) 555-0101', 'Joyfully accepts', '2', '1'],
      [new Date('3/2/2027 9:30:00').toISOString(), 'Bala Iyer', '256-555-0102', 'Regretfully declines', '', ''],
    ]);
    assert.deepEqual(got.lines, [1, 2, 3]);
    assert.equal(got.count, 2);
    assert.doesNotMatch(JSON.stringify(got), /peanut|happy|Sorry/, 'the allergies and the notes are not passed on');
    assert.equal((await fetchReplies({ url: sheet.url, key: mine })).count, 2, 'the same sender is answered again');

    await assert.rejects(fetchReplies({ url: sheet.url, key: other }), (e) => e.code === 'key' && !e.temporary);
    await assert.rejects(fetchReplies({ url: sheet.url, key: other, pair: true }), (e) => e.code === 'taken' && /disconnectSender/.test(e.message));
    await assert.rejects(fetchReplies({ url: sheet.url, key: 'short' }), (e) => e.code === 'key');
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'practice-sheet-key.txt'), 'utf8'), new RegExp(mine), 'only a fingerprint of the key is kept');

    // The replies read the way a downloaded sheet does, with the sheet's own row numbers.
    const parsed = parseReplies(got.rows, { lines: got.lines });
    assert.equal(parsed.error, '');
    assert.deepEqual(parsed.replies.map((r) => [r.line, r.name, r.phone, r.answer, r.adults, r.children]), [
      [2, 'Asha Rao', '12565550101', 'yes', 2, 1],
      [3, 'Bala Iyer', '12565550102', 'no', 0, 0],
    ]);
    assert.ok(parsed.replies[0].at < parsed.replies[1].at, 'the times can be compared');

    // A sheet that has lost a title says so, in words for her.
    fs.writeFileSync(path.join(dir, FILE), ROWS.replace('Mobile phone', 'Cell'));
    await assert.rejects(fetchReplies({ url: sheet.url, key: mine }), (e) => e.code === 'sheet' && e.temporary && /could not read the responses sheet\. It said: .*Mobile phone/.test(e.message));
    fs.rmSync(path.join(dir, FILE));
    await assert.rejects(fetchReplies({ url: sheet.url, key: mine }), (e) => e.code === 'sheet');
    // No replies yet is not a problem.
    fs.writeFileSync(path.join(dir, FILE), TITLES.join(',') + '\r\n');
    const none = await fetchReplies({ url: sheet.url, key: mine });
    assert.deepEqual([none.count, none.rows.length], [0, 1]);
    assert.deepEqual([parseReplies(none.rows, { lines: none.lines }).error, parseReplies(none.rows).total], ['', 0]);
  } finally {
    await sheet.close();
  }
  // With the stand-in gone, there is nobody at that address.
  await assert.rejects(fetchReplies({ url: sheet.url, key: newKey() }), (e) => e.code === 'offline' && e.temporary && e.forUser);
});

test('every way the link can fail has its own words, and none of them shows the link or the key', async () => {
  const key = newKey();
  const reply = (status, body, url) => async () => ({
    status,
    url: url || 'https://script.googleusercontent.com/macros/echo?user_content_key=x',
    headers: new Map(),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const fails = async (fetch, code, words, temporary) => {
    await assert.rejects(fetchReplies({ url: REAL, key, fetch }), (e) => {
      assert.equal(e.code, code);
      assert.equal(e.forUser, true);
      assert.equal(e.temporary, !!temporary, code);
      assert.match(e.message, words);
      assert.doesNotMatch(e.message, new RegExp(key));
      assert.doesNotMatch(e.message, /AKfycbx/);
      return true;
    });
  };
  const good = { ok: true, app: 'engagement-rsvp', version: 1, headerRow: 1, replies: [] };

  await fails(async () => { throw new TypeError('fetch failed'); }, 'offline', /could not reach Google/, true);
  // For the trouble notes: the short technical name of what went wrong, and nothing that could hold an address.
  const deep = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND script.google.com/macros/s/secret'), { code: 'ENOTFOUND' }) });
  await assert.rejects(fetchReplies({ url: REAL, key, fetch: async () => { throw deep; } }), (e) => e.technical === 'Error ENOTFOUND');
  await fails(async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }, 'timeout', /did not answer in time/, true);
  await fails(reply(200, '<html>Sign in</html>', 'https://accounts.google.com/v3/signin/identifier?continue=x'), 'signin', /"Who has access" to "Anyone"/);
  await fails(reply(403, '<html>You need access</html>'), 'signin', /sign-in/);
  await fails(reply(404, '<html>Not found</html>'), 'gone', /no web app at that link/);
  await fails(reply(500, '<html>Error</html>'), 'google', /error \(500\)/, true);
  await fails(reply(429, 'slow down'), 'google', /error \(429\)/, true);
  await fails(reply(200, '<html><body>Script function not found: doGet</body></html>'), 'old-script', /Paste the newest script/);
  await fails(reply(200, '<html>Something else entirely</html>'), 'answer', /not the way the RSVP script does/);
  await fails(reply(200, { ok: true, replies: [] }), 'answer', /not the way the RSVP script does/); // some other web app
  await fails(reply(200, Object.assign({}, good, { replies: 'none' })), 'answer', /list of replies could not be read/);
  await fails(reply(200, { ok: false, app: 'engagement-rsvp', error: 'failed' }), 'failed', /problem of its own/, true);
  await fails(reply(200, { ok: false, app: 'engagement-rsvp', error: 'something new' }), 'failed', /problem of its own/, true);
  await fails(reply(200, 'x'.repeat(5 * 1024 * 1024 + 1)), 'answer', /far more than the RSVP script ever would/);

  // What is asked for: the key, a mark that changes each time, and "pair" only when she pressed Connect.
  const asked = [];
  const record = async (url, options) => {
    asked.push({ url: new URL(String(url)), options });
    return reply(200, good)();
  };
  await fetchReplies({ url: REAL, key, fetch: record });
  await fetchReplies({ url: REAL, key, pair: true, fetch: record });
  assert.equal(asked[0].url.origin + asked[0].url.pathname, REAL);
  assert.equal(asked[0].url.searchParams.get('key'), key);
  assert.equal(asked[0].url.searchParams.get('pair'), null);
  assert.equal(asked[1].url.searchParams.get('pair'), '1');
  assert.ok(asked[0].url.searchParams.get('t'));
  assert.equal(asked[0].options.redirect, 'follow');

  // Odd contents are cut to size and never trusted to be text.
  const odd = Object.assign({}, good, {
    headerRow: 3,
    replies: [null, 7, { row: 9, time: 5, name: 'N'.repeat(500), phone: { a: 1 }, answer: 'Joyfully accepts', adults: 2, children: null }, { row: 'x', name: 'Bala' }],
  });
  const got = await fetchReplies({ url: REAL, key, fetch: reply(200, odd) });
  assert.deepEqual(got.lines, [3, 9, 10]);
  assert.deepEqual(got.rows[1], ['5', 'N'.repeat(200), '', 'Joyfully accepts', '2', '']);
  assert.deepEqual(got.rows[2], ['', 'Bala', '', '', '', '']);
});
