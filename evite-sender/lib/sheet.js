'use strict';

/*
 * The link to the RSVP sheet.
 *
 * The RSVPs live in a private Google Sheet. A small script that belongs to
 * that sheet (it is not part of this repository) is deployed as a web app.
 * It hands the RSVPs to this sender and to nobody else: the sender proves
 * itself with a key that was made on this computer and is kept only in its
 * own folder. So the sender gets the latest replies by itself, right before a
 * reminder goes out, and nobody has to download the sheet.
 *
 * What comes back for each RSVP: its row in the sheet, when it was sent, the
 * name, the phone number, the answer, and the numbers of adults and children.
 * Nothing else is asked for, and nothing is kept in a file.
 */

const crypto = require('crypto');

// The titles the replies are read by, the same ones the RSVP form's sheet has.
const TITLES = ['Timestamp', 'Full name', 'Mobile phone', 'Will you join us?', 'Adults in party', 'Children (under 12)'];
const LINK_LOOKS = 'It starts with https://script.google.com/macros/s/ and ends in /exec.';
const MAX_ANSWER = 5 * 1024 * 1024;
const MAX_REPLIES = 20000;

/**
 * A problem to show her as it is. temporary: worth trying again soon without her doing anything.
 * cause, for the trouble notes only: the short technical name of what went wrong, never an address.
 */
function problem(code, message, temporary, cause) {
  const e = new Error(message);
  e.forUser = true;
  e.code = code;
  e.temporary = !!temporary;
  const deep = (cause && cause.cause) || cause;
  e.technical = deep ? [deep.name, deep.code].filter((x) => typeof x === 'string' && /^[\w ]{1,60}$/.test(x)).join(' ') : '';
  return e;
}

/**
 * Checks a link she pasted. Returns { ok: true, url } or { ok: false, problem }.
 * In practice mode only the stand-in sheet on this computer is accepted, so a
 * practice run can never touch the real sheet or its connection.
 */
function checkLink(text, practice) {
  const bad = (words) => ({ ok: false, problem: words });
  const typed = String(text == null ? '' : text)
    .trim()
    .replace(/^[<"'\s]+|[>"'\s]+$/g, '');
  if (!typed) return bad('Paste the web app link first.');
  let u;
  try {
    u = new URL(typed);
  } catch (e) {
    return bad('That is not a link. ' + LINK_LOOKS);
  }
  if (practice) {
    if (u.protocol === 'http:' && u.hostname === '127.0.0.1' && /^\/macros\/s\/[\w-]+\/exec$/.test(u.pathname)) {
      return { ok: true, url: u.origin + u.pathname };
    }
    return bad('Practice mode uses the practice sheet only. Press "Connect the practice sheet".');
  }
  if (/(^|\.)docs\.google\.com$/i.test(u.hostname)) {
    return bad('That is the link to the sheet or the form itself. The sender needs the "Web app" link from your RSVP script. ' + LINK_LOOKS);
  }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'script.google.com') {
    return bad('That is not the "Web app" link from your RSVP script. ' + LINK_LOOKS);
  }
  // Signed in to more than one Google account, the browser may show the link with /u/1/ in it. That part is dropped.
  const m = /^\/(a\/macros\/[^/]+|macros)(?:\/u\/\d+)?\/s\/([A-Za-z0-9_-]{20,})\/(exec|dev)\/?$/.exec(u.pathname);
  if (!m) {
    return bad(
      (/\/(edit|home|projects)\b/.test(u.pathname)
        ? 'That is the link to the script editor. The sender needs the "Web app" link that shows after you click Deploy. '
        : 'That is not the "Web app" link from your RSVP script. ') + LINK_LOOKS
    );
  }
  if (m[3] === 'dev') {
    return bad('That is the test link, which ends in /dev and works only while you are signed in to Google. Use the "Web app" link, which ends in /exec.');
  }
  return { ok: true, url: `https://script.google.com/${m[1]}/s/${m[2]}/exec` };
}

/** A new private key for this computer. */
function newKey() {
  return crypto.randomBytes(32).toString('hex');
}

function isKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(key);
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return '';
  }
}

function cell(value, most) {
  if (value == null) return '';
  return String(typeof value === 'object' ? '' : value).slice(0, most);
}

/** What the RSVP script says when it refuses, in words for her. */
function refusal(data, pairing) {
  const detail = cell(data.detail, 500).trim();
  switch (data.error) {
    case 'taken':
      return problem(
        'taken',
        'Your RSVP script is already connected to another copy of the sender, or to this one before its folder was replaced. ' +
          'In the script, choose "disconnectSender" in the function menu and click Run. Then click Connect here again.'
      );
    case 'key':
    case 'unpaired':
      return problem(
        data.error,
        pairing
          ? 'Your RSVP script did not accept this sender. Click Connect again.'
          : 'Your RSVP script no longer accepts this sender: the connection was cut in the script, or another copy of the sender connected. ' +
              'Click "Connect again".'
      );
    case 'sheet':
      return problem('sheet', 'Your RSVP script could not read the responses sheet.' + (detail ? ' It said: ' + detail : ''), true);
    default:
      return problem('failed', 'Your RSVP script ran into a problem of its own and gave no details. That usually passes within a few minutes.', true);
  }
}

/**
 * Asks the RSVP script for the replies.
 *   { url, key, pair, timeoutMs, fetch }
 * pair: true when she has just pressed Connect, so the script may take this
 * sender as the one it answers from now on.
 * Returns { rows, lines, count }: rows of cells with a row of titles first, as
 * a downloaded sheet would have them, and for each row its line in the sheet.
 * Throws a problem with words for her when the replies could not be had.
 */
async function fetchReplies(opts) {
  const doFetch = opts.fetch || globalThis.fetch;
  if (!isKey(opts.key)) throw problem('key', 'This sender has no key for the RSVP sheet. Connect again.');
  const u = new URL(opts.url);
  u.searchParams.set('key', opts.key);
  if (opts.pair) u.searchParams.set('pair', '1');
  u.searchParams.set('t', Date.now().toString(36)); // so that a stored copy is never handed back

  let res;
  let text;
  try {
    res = await doFetch(u, {
      redirect: 'follow', // Google sends the answer by way of a second address
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs || 30000),
    });
    if (Number(res.headers && res.headers.get && res.headers.get('content-length')) > MAX_ANSWER) throw problem('answer', '');
    text = await res.text();
  } catch (e) {
    if (e && e.forUser) throw problem('answer', 'The link answered with far more than the RSVP script ever would. Check that it is the "Web app" link from your RSVP script.');
    if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw problem('timeout', 'Google did not answer in time. That usually passes within a few minutes.', true, e);
    }
    throw problem('offline', 'This computer could not reach Google. Check the internet connection.', true, e);
  }

  const status = Number(res.status) || 0;
  if (/(^|\.)accounts\.google\.com$/.test(hostOf(res.url)) || status === 401 || status === 403) {
    throw problem(
      'signin',
      'The link asked for a Google sign-in, which the sender cannot do. In your RSVP script, click Deploy, then Manage deployments, then the pencil, ' +
        'set "Who has access" to "Anyone", and click Deploy.'
    );
  }
  if (status === 404) {
    throw problem('gone', 'Google says there is no web app at that link. Check that the whole link was copied, and that the web app was not archived.');
  }
  if (status < 200 || status > 299) {
    throw problem('google', `Google's script service answered with an error (${status || 'no status'}). That usually passes within a few minutes.`, true);
  }
  if (text.length > MAX_ANSWER) {
    throw problem('answer', 'The link answered with far more than the RSVP script ever would. Check that it is the "Web app" link from your RSVP script.');
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = null;
  }
  if (!data || typeof data !== 'object' || data.app !== 'engagement-rsvp') {
    if (/function not found|doGet/i.test(text)) {
      throw problem(
        'old-script',
        'The web app behind that link does not have the part of the RSVP script that the sender talks to. Paste the newest script and click Save. ' +
          'Then click Deploy, Manage deployments, the pencil, choose "New version" under Version, and click Deploy.'
      );
    }
    throw problem('answer', 'The link answered, but not the way the RSVP script does. Check that it is the "Web app" link from your RSVP script.');
  }
  if (data.ok !== true) throw refusal(data, !!opts.pair);
  if (!Array.isArray(data.replies) || data.replies.length > MAX_REPLIES) {
    throw problem('answer', 'The RSVP script answered, but its list of replies could not be read.');
  }

  const rows = [TITLES.slice()];
  const lines = [Number.isInteger(data.headerRow) && data.headerRow > 0 ? data.headerRow : 1];
  for (const r of data.replies) {
    if (!r || typeof r !== 'object') continue;
    rows.push([cell(r.time, 40), cell(r.name, 200), cell(r.phone, 60), cell(r.answer, 80), cell(r.adults, 10), cell(r.children, 10)]);
    lines.push(Number.isInteger(r.row) && r.row > 0 ? r.row : lines[lines.length - 1] + 1);
  }
  return { rows, lines, count: rows.length - 1 };
}

module.exports = { TITLES, checkLink, newKey, isKey, fetchReplies };
