#!/usr/bin/env node
'use strict';

/*
 * Evite sender: a small page on this computer, with buttons, that sends the
 * evite picture and a message on WhatsApp to the people on a contact list,
 * one batch at a time. Start it with the launcher file, or with "npm start".
 *
 *   node server.js              the real thing
 *   node server.js --practice   practice mode: a stand-in for WhatsApp, nothing is sent
 *
 * Other switches: --port 4811, --folder <path>, --no-open, --no-connect.
 */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { splitRows, parseRows, renderMessage, formatPhone } = require('./lib/contacts');
const { isXlsx, readXlsxRows } = require('./lib/xlsx');
const { Store, LIMITS } = require('./lib/store');
const { Runner, CAPTION_LIMIT } = require('./lib/runner');
const system = require('./lib/system');

const args = process.argv.slice(2);
const flag = (name) => args.includes('--' + name);
const option = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PRACTICE = flag('practice');
const WANTED_PORT = Number(option('port', process.env.EVITE_SENDER_PORT || 4811));
const FOLDER = option(
  'folder',
  process.env.EVITE_SENDER_FOLDER || path.join(os.homedir(), PRACTICE ? 'Evite sender practice' : 'Evite sender')
);
const TOKEN = crypto.randomBytes(24).toString('hex');
const MAX_BODY = 8 * 1024 * 1024;
const MAX_PICTURE = 15 * 1024 * 1024;
const DEFAULT_MESSAGE = fs.readFileSync(path.join(__dirname, 'default-message.txt'), 'utf8').trim() + '\n';

function userError(message) {
  const e = new Error(message);
  e.forUser = true;
  return e;
}

// ---- what the sender keeps --------------------------------------------------

const store = new Store(FOLDER);
let settings = store.loadSettings();
let message = store.loadMessage(DEFAULT_MESSAGE);
let list = { stamp: '', parsed: parseRows([]), source: null, error: '' };
let port = WANTED_PORT;

function decodeText(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString('utf16le');
  return buffer.toString('utf8');
}

function rowsFrom(buffer) {
  if (isXlsx(buffer)) return readXlsxRows(buffer);
  if (buffer.length >= 4 && buffer.readUInt32BE(0) === 0xd0cf11e0) {
    throw userError('This is an older Excel file (.xls). Save it as an Excel Workbook (.xlsx) or as CSV, then choose it again.');
  }
  return splitRows(decodeText(buffer));
}

/** Reads the contact list again if its file changed. Never in the middle of a batch. */
function loadList(force) {
  const stamp = store.listStamp();
  if (!force && stamp === list.stamp) return;
  if (!force && runner.busy()) return;
  const source = store.currentList();
  let parsed = parseRows([]);
  let error = '';
  if (source) {
    try {
      parsed = parseRows(rowsFrom(fs.readFileSync(source.file)), { defaultCountry: settings.defaultCountry });
    } catch (e) {
      error = `${path.basename(source.file)} could not be read: ${e.message}.`;
    }
  }
  list = {
    stamp,
    parsed,
    error,
    source: source ? { name: path.basename(source.file), savedAt: source.mtimeMs } : null,
  };
}

/** The picture that is sent: evite.jpg in her folder if there is one, else the one that came with the sender. */
function getImage() {
  const candidates = [
    store.files.evite,
    path.join(__dirname, '..', 'evite', 'engagement-evite.jpg'),
    path.join(__dirname, 'evite.jpg'),
  ];
  for (const file of candidates) {
    try {
      const s = fs.statSync(file);
      if (!s.isFile() || s.size === 0) continue;
      if (s.size > MAX_PICTURE) return { error: 'The evite picture is too large for WhatsApp (over 15 MB).' };
      return { path: file, own: file === store.files.evite };
    } catch (e) {
      // try the next place
    }
  }
  return { error: 'The evite picture was not found. Put it in your Evite sender folder with the name evite.jpg.' };
}

// ---- WhatsApp and the batch runner ------------------------------------------

let wa;
if (PRACTICE) {
  const { PracticeWhatsApp } = require('./lib/practice-whatsapp');
  wa = new PracticeWhatsApp({ speed: Number(process.env.EVITE_SENDER_SPEED) || 1 });
} else {
  const { WhatsApp } = require('./lib/whatsapp');
  wa = new WhatsApp({
    linkDir: store.files.link,
    headless: flag('hidden'),
    extraArgs: String(process.env.EVITE_SENDER_CHROME_ARGS || '').split(' ').filter(Boolean),
  });
}
wa.on('change', () => {
  if (wa.status === 'error' || wa.status === 'closed') store.note(`WhatsApp ${wa.status}: ${wa.detail}`);
});

const runner = new Runner({
  wa,
  store,
  getContacts: () => list.parsed.contacts,
  getMessage: () => message,
  getImage,
  getSettings: () => settings,
  timeScale: PRACTICE ? Number(process.env.EVITE_SENDER_SPEED) || 1 : 1,
});

// ---- what the page shows ----------------------------------------------------

function view() {
  loadList(false);
  if (store.logBlocked) store.writeLog();
  const statuses = store.statuses();
  const run = runner.view();
  const people = list.parsed.contacts.map((c) => {
    const e = statuses.get(c.phone);
    let status = e ? e.result : 'waiting';
    let detail = e ? e.detail || '' : '';
    if (status === 'started') {
      status = 'unsure';
      detail = 'The sender closed while this message was going out. Check the chat in WhatsApp';
    }
    if (run.current && run.current.phone === c.phone) status = run.current.step;
    return { name: c.name, phone: c.phone, display: c.display, line: c.line, status, detail, at: e ? e.at : '' };
  });
  const counts = { waiting: 0, sent: 0, not_on_whatsapp: 0, look: 0 };
  for (const p of people) {
    if (p.status === 'sent') counts.sent++;
    else if (p.status === 'not_on_whatsapp') counts.not_on_whatsapp++;
    else if (p.status === 'waiting' || p.status === 'checking' || p.status === 'sending') counts.waiting++;
    else counts.look++;
  }
  const next = runner.busy() ? [] : runner.nextBatch();
  const sample = next[0] || list.parsed.contacts[0] || { name: 'Asha', phone: '' };
  const image = getImage();
  return {
    app: 'evite-sender',
    practice: PRACTICE,
    folder: store.dir,
    damaged: store.damaged,
    logBlocked: store.logBlocked,
    whatsapp: {
      status: wa.status,
      detail: wa.detail,
      me: wa.me,
      meDisplay: wa.me ? formatPhone(wa.me) : '',
      helper: wa.helperVersion,
      browser: wa.browser || 'Chrome',
    },
    list: {
      source: list.source,
      error: list.error,
      columns: list.parsed.columns,
      problems: list.parsed.problems,
      rows: list.parsed.total,
      count: people.length,
      counts,
    },
    people,
    message: {
      text: message,
      preview: renderMessage(message, sample),
      previewFor: sample.name || '',
      limit: CAPTION_LIMIT,
      nameless: /\{name\}/i.test(message) ? people.filter((p) => !p.name).length : 0,
    },
    image: { ok: !image.error, error: image.error || '', own: !!image.own },
    settings,
    limits: LIMITS,
    run: Object.assign({}, run, {
      nextBatch: next.map((c) => ({ name: c.name, phone: c.phone, display: c.display })),
      whyNot: runner.whyNot(),
    }),
    tests: store
      .tests()
      .slice(-4)
      .map((e) => ({ at: e.at, display: formatPhone(e.phone), result: e.result, detail: e.detail || '' })),
  };
}

// ---- what the buttons do ----------------------------------------------------

async function act(name, body) {
  switch (name) {
    case 'list': {
      if (runner.busy()) throw userError('Wait until the sender has stopped.');
      let buffer;
      if (typeof body.base64 === 'string') buffer = Buffer.from(body.base64, 'base64');
      else buffer = Buffer.from(String(body.text || ''), 'utf8');
      if (!buffer.length) throw userError('That list is empty.');
      let parsed;
      try {
        parsed = parseRows(rowsFrom(buffer), { defaultCountry: settings.defaultCountry });
      } catch (e) {
        throw userError(e.forUser ? e.message : `That file could not be read: ${e.message}.`);
      }
      if (!parsed.contacts.length) {
        const why = parsed.problems[0] ? parsed.problems[0].problem : 'No names and phone numbers were found';
        throw userError(`${why}. Nothing was changed.`);
      }
      store.saveList(isXlsx(buffer) ? 'xlsx' : 'csv', isXlsx(buffer) ? buffer : decodeText(buffer));
      loadList(true);
      return {};
    }
    case 'reload':
      loadList(true);
      return {};
    case 'message':
      message = String(body.text == null ? '' : body.text).replace(/\r\n?/g, '\n');
      store.saveMessage(message);
      return {};
    case 'settings':
      if (runner.busy()) throw userError('Wait until the sender has stopped.');
      settings = store.saveSettings(body || {});
      loadList(true);
      return {};
    case 'connect':
      wa.connect().catch((e) => store.note('connect: ' + (e && e.stack ? e.stack : e)));
      return {};
    case 'unlink':
      if (runner.busy()) throw userError('Wait until the sender has stopped.');
      try {
        await wa.unlink();
      } catch (e) {
        throw userError('Could not unlink from here. On your phone, open WhatsApp, go to Linked devices, and log this computer out.');
      }
      return {};
    case 'test':
      runner.sendTest(Array.isArray(body.numbers) ? body.numbers : String(body.numbers || '').split(/[,;\n]+/));
      return {};
    case 'send':
      runner.sendBatch(body.phones);
      return {};
    case 'stop':
      runner.stop();
      return {};
    case 'keep-going':
      runner.setKeepGoing(!!body.on);
      return {};
    case 'clear':
      runner.clear(String(body.phone || ''));
      return {};
    case 'mark-sent':
      runner.markSent(String(body.phone || ''));
      return {};
    case 'skip':
      runner.skip(String(body.phone || ''));
      return {};
    case 'open': {
      if (body.what === 'log') {
        store.writeLog();
        if (!system.openPath(store.files.log)) throw userError(`Could not open the log. It is here: ${store.files.log}`);
      } else if (!system.openPath(store.dir)) {
        throw userError(`Could not open the folder. It is here: ${store.dir}`);
      }
      return {};
    }
    case 'quit':
      setTimeout(() => shutdown(0), 150);
      return {};
    default:
      throw userError('The page asked for something the sender does not know.');
  }
}

// ---- the little web server, for this computer only --------------------------

function reply(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(userError('That file is too large (over 8 MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch (e) {
        reject(userError('The page sent something the sender could not read.'));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  // Only pages opened on this computer, at this address, may talk to the sender.
  const host = String(req.headers.host || '');
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    return reply(res, 403, { error: 'Open the sender from this computer.' });
  }
  const url = new URL(req.url, 'http://127.0.0.1');

  if (req.method === 'GET' && url.pathname === '/') {
    const html = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8').replace('__TOKEN__', TOKEN);
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    });
    return res.end(html);
  }
  if (req.method === 'GET' && url.pathname === '/evite.jpg') {
    const image = getImage();
    if (image.error) return reply(res, 404, { error: image.error });
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
    return fs.createReadStream(image.path).pipe(res);
  }
  if (req.method === 'GET' && url.pathname === '/api/ping') return reply(res, 200, { app: 'evite-sender' });
  if (!url.pathname.startsWith('/api/')) return reply(res, 404, { error: 'Not found.' });

  // Every button press must carry the key that only this page was given.
  if (req.headers['x-evite-sender'] !== TOKEN) {
    return reply(res, 403, { error: 'This page is out of date. Reload it.' });
  }
  if (req.method === 'GET' && url.pathname === '/api/state') return reply(res, 200, view());
  if (req.method !== 'POST') return reply(res, 405, { error: 'Not allowed.' });

  const body = await readBody(req);
  const result = await act(url.pathname.slice('/api/'.length), body || {});
  return reply(res, 200, Object.assign({ ok: true }, result, { state: view() }));
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!e || !e.forUser) store.note('page request failed: ' + (e && e.stack ? e.stack : e));
    if (res.headersSent) return res.end();
    reply(res, e && e.forUser ? 400 : 500, {
      error: e && e.forUser ? e.message : 'Something went wrong inside the sender: ' + ((e && e.message) || e),
    });
  });
});

function pageUrl() {
  return `http://127.0.0.1:${port}/`;
}

function alreadyRunning(p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/api/ping', timeout: 1500 }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve(/"evite-sender"/.test(text)));
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

let closing = false;
async function shutdown(code) {
  if (closing) return;
  closing = true;
  const force = setTimeout(() => process.exit(code), 6000);
  force.unref();
  try {
    await wa.close();
  } catch (e) {
    // closing anyway
  }
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 500).unref();
}

function started() {
  port = server.address().port;
  loadList(true);
  console.log('');
  console.log(PRACTICE ? '  Evite sender is running in PRACTICE MODE. Nothing is sent to anyone.' : '  Evite sender is running.');
  console.log('');
  console.log(`  Its page:     ${pageUrl()}`);
  console.log(`  Your folder:  ${store.dir}`);
  console.log('');
  console.log('  Keep this window open while you send. To finish, press Quit on the page.');
  console.log('');
  system.keepAwake();
  if (!flag('no-open')) system.openUrl(pageUrl());
  if (!flag('no-connect')) wa.connect().catch((e) => store.note('connect: ' + (e && e.stack ? e.stack : e)));
}

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE' && port === WANTED_PORT) {
    if (await alreadyRunning(WANTED_PORT)) {
      console.log('\n  The evite sender is already open. Showing its page.\n');
      if (!flag('no-open')) system.openUrl(`http://127.0.0.1:${WANTED_PORT}/`);
      process.exit(0);
    }
    port = 0; // something else uses that port: take any free one
    server.listen(0, '127.0.0.1', started);
    return;
  }
  console.error('\n  The evite sender could not start: ' + e.message + '\n');
  process.exit(1);
});

// The WhatsApp helper can throw from deep inside. Write it down and keep running,
// so a batch that is under way still gets its results recorded.
process.on('unhandledRejection', (e) => store.note('unhandled: ' + (e && e.stack ? e.stack : e)));
process.on('uncaughtException', (e) => store.note('uncaught: ' + (e && e.stack ? e.stack : e)));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(0));

server.listen(WANTED_PORT, '127.0.0.1', started);
