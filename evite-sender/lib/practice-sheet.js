'use strict';

/*
 * A stand-in for the RSVP sheet's web app, used by practice mode and by the
 * tests. It runs on this computer only and knows nothing about the real sheet.
 *
 * It behaves the way the real doorway does: the first sender to connect is
 * the only one it answers from then on, everyone else gets nothing, and the
 * answer comes by way of a second address, as Google's does.
 *
 * Its made-up RSVPs are the rows of practice-replies.csv in the practice
 * folder. Add or change a row there (in Notepad or Excel), and the sender
 * picks it up the next time it asks.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { splitRows } = require('./contacts');
const { TITLES, isKey } = require('./sheet');

const FILE = 'practice-replies.csv';
const KEY_FILE = 'practice-sheet-key.txt';
const ID = 'practice-sheet-made-up-replies';

function fingerprint(key) {
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

/** What the doorway answers to one request. dir is the practice folder. */
function answer(dir, params) {
  const out = (body) => Object.assign(body, { app: 'engagement-rsvp' });
  const key = String(params.get('key') || '');
  const pair = !!params.get('pair');
  if (!isKey(key)) return out({ ok: false, error: 'key', note: 'This link is only for the evite sender. It gives nothing to a browser.' });

  const keyFile = path.join(dir, KEY_FILE);
  let saved = '';
  try {
    saved = fs.readFileSync(keyFile, 'utf8').trim();
  } catch (e) {
    saved = '';
  }
  if (!saved && pair) {
    saved = fingerprint(key);
    fs.writeFileSync(keyFile, saved + '\n');
  }
  if (!saved) return out({ ok: false, error: 'unpaired' });
  if (saved !== fingerprint(key)) return out({ ok: false, error: pair ? 'taken' : 'key' });

  let rows;
  try {
    rows = splitRows(fs.readFileSync(path.join(dir, FILE), 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return out({ ok: false, error: 'sheet', detail: `The practice sheet (${FILE} in the practice folder) could not be opened.` });
  }
  const head = (rows[0] || []).map((c) => String(c).trim());
  const col = TITLES.map((title) => head.indexOf(title));
  const missing = TITLES.filter((title, i) => i > 0 && col[i] < 0);
  if (missing.length) {
    return out({ ok: false, error: 'sheet', detail: `These column titles are missing from the top row of ${FILE}: ${missing.join(', ')}. Put the titles back exactly.` });
  }
  const replies = [];
  rows.slice(1).forEach((cells, i) => {
    const get = (n) => (col[n] < 0 ? '' : String(cells[col[n]] == null ? '' : cells[col[n]]).trim());
    if (![1, 2, 3, 4, 5].some((n) => get(n) !== '')) return;
    const t = Date.parse(get(0));
    replies.push({
      row: i + 2,
      time: Number.isFinite(t) ? new Date(t).toISOString() : '',
      name: get(1),
      phone: get(2),
      answer: get(3),
      adults: get(4),
      children: get(5),
    });
  });
  return out({ ok: true, version: 1, at: new Date().toISOString(), headerRow: 1, replies });
}

/**
 * Starts the stand-in. Resolves to { url, file, close }.
 * The file of made-up RSVPs is made, with its titles only, if it is not there.
 */
function startPracticeSheet(dir) {
  const file = path.join(dir, FILE);
  if (!fs.existsSync(file)) fs.writeFileSync(file, TITLES.join(',') + '\r\n');
  const waiting = new Map(); // answers waiting to be collected at their second address, once each

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, type, body, extra) => {
      res.writeHead(status, Object.assign({ 'content-type': type, 'cache-control': 'no-store' }, extra || {}));
      res.end(body);
    };
    if (req.method !== 'GET') return send(405, 'text/plain', 'Not allowed.');
    if (url.pathname === `/macros/s/${ID}/exec`) {
      let body;
      try {
        body = answer(dir, url.searchParams);
      } catch (e) {
        body = { ok: false, error: 'failed', app: 'engagement-rsvp' };
      }
      const ticket = crypto.randomBytes(12).toString('hex');
      waiting.set(ticket, JSON.stringify(body));
      if (waiting.size > 50) waiting.delete(waiting.keys().next().value);
      return send(302, 'text/html', 'Moved.', { location: `/macros/echo?ticket=${ticket}` });
    }
    if (url.pathname === '/macros/echo' && waiting.has(url.searchParams.get('ticket'))) {
      const body = waiting.get(url.searchParams.get('ticket'));
      waiting.delete(url.searchParams.get('ticket'));
      return send(200, 'application/json; charset=utf-8', body);
    }
    return send(404, 'text/html', '<html><body>Not found.</body></html>');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.unref(); // the stand-in never keeps the sender running by itself
      resolve({
        url: `http://127.0.0.1:${server.address().port}/macros/s/${ID}/exec`,
        file,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = { startPracticeSheet, answer, FILE };
