/**
 * Savitha & Naveen engagement RSVP: Google Form + confirmations
 *
 * How to use (one time, about 5 minutes):
 *  1. Go to https://script.google.com, click "New project", delete the sample code,
 *     paste this whole file, and click Save.
 *  2. In the function menu at the top, choose "setup" and click Run.
 *     Google will ask you to allow access. Choose your account, click "Advanced",
 *     then "Go to (project name)", then "Allow". (This warning appears for every
 *     personal script; it only gives the script access to your own account.)
 *  3. Open "Execution log". It prints the Form link, the responses Sheet link, and a
 *     block of website settings. Send that block to Claude to connect the website.
 *
 * What it does:
 *  - Creates the "RSVP" Google Form and a Google Sheet that collects every answer.
 *  - Every time someone RSVPs (from the website or the form), it emails them a
 *    confirmation from your Gmail (free; Gmail allows about 100 a day), and texts them
 *    only if texting is set up (optional step below).
 *
 * Already ran setup() before the email question existed? Don't run setup again.
 * Run "addEmailQuestion" once instead and send Claude the line it logs.
 *
 * Optional texting (Twilio):
 *  - In Project Settings (gear icon) > Script properties, add:
 *      TWILIO_SID    your Twilio Account SID
 *      TWILIO_TOKEN  your Twilio Auth Token
 *      TWILIO_FROM   your Twilio phone number, like +12565550123
 *  - Without these, emails still go out and texting is simply skipped.
 */

// ---- Event details used in the confirmation email and text. Update as they are finalized. ----
const EVENT = {
  couple: 'Savitha & Naveen',
  title: 'Nischitartham (Engagement Ceremony)',
  date: 'Sunday, April 11, 2027',
  time: '9:00 AM',
  venueName: 'Venue to be announced',
  venueAddress: '',
  mapUrl: '',
  websiteUrl: 'https://savitha-v.github.io/engagement/',
  hosts: 'Mr. & Mrs. Venkatesh',
  senderName: 'Savitha & Naveen'
};

// Question titles. The website and the email logic depend on these, so keep them as they are.
const Q = {
  name: 'Full name',
  email: 'Email',
  phone: 'Mobile phone',
  attending: 'Will you join us?',
  adults: 'Adults in party',
  children: 'Children (under 12)',
  dietary: 'Food allergies',
  message: 'Note for the couple',
  textOk: 'OK to text confirmation'
};
const YES = 'Joyfully accepts';
const NO = 'Regretfully declines';

function setup() {
  const form = FormApp.create('Savitha & Naveen Engagement RSVP');
  form.setDescription('Nischitartham of Savitha and Naveen, ' + EVENT.date + ' at ' + EVENT.time + '.');
  form.setCollectEmail(false);
  form.setAllowResponseEdits(false);
  form.setLimitOneResponsePerUser(false);
  form.setShowLinkToRespondAgain(false);
  form.setConfirmationMessage('Thank you! A confirmation is on its way to your email.');

  const items = {};
  items.name = form.addTextItem().setTitle(Q.name);
  items.email = form.addTextItem().setTitle(Q.email);
  items.phone = form.addTextItem().setTitle(Q.phone);
  items.attending = form.addMultipleChoiceItem().setTitle(Q.attending).setChoiceValues([YES, NO]);
  items.adults = form.addTextItem().setTitle(Q.adults);
  items.children = form.addTextItem().setTitle(Q.children);
  items.dietary = form.addTextItem().setTitle(Q.dietary);
  items.message = form.addParagraphTextItem().setTitle(Q.message);
  items.textOk = form.addMultipleChoiceItem().setTitle(Q.textOk).setChoiceValues(['Yes', 'No']);

  const sheet = SpreadsheetApp.create('Savitha & Naveen Engagement RSVPs');
  form.setDestination(FormApp.DestinationType.SPREADSHEET, sheet.getId());
  const log = sheet.insertSheet('Confirmations sent');
  log.appendRow(['Time', 'Name', 'Email', 'Email sent', 'Text sent', 'Note']);

  if (typeof form.setPublished === 'function') form.setPublished(true);
  form.setAcceptingResponses(true);

  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onRsvp').forForm(form).onFormSubmit().create();

  // Find each question's entry ID from a prefilled link, one question at a time.
  const entries = {};
  Object.keys(items).forEach(key => {
    const item = items[key];
    // The items here are already typed (TextItem, MultipleChoiceItem, ...), so call createResponse on them directly.
    const value = item.getType() === FormApp.ItemType.MULTIPLE_CHOICE ? item.getChoices()[0].getValue() : 'x';
    const resp = item.createResponse(value);
    const url = form.createResponse().withItemResponse(resp).toPrefilledUrl();
    const m = url.match(/entry\.(\d+)=/);
    entries[key] = m ? 'entry.' + m[1] : '';
  });

  const action = form.getPublishedUrl().replace(/\/viewform.*$/, '/formResponse');
  const config = 'const FORM = ' + JSON.stringify({action: action, entries: entries}, null, 2) + ';';

  PropertiesService.getScriptProperties().setProperty('FORM_ID', form.getId());
  const settings = sheet.insertSheet('Website settings');
  settings.getRange('A1').setValue('Paste this into the website (or send it to Claude):');
  settings.getRange('A2').setValue(config);

  Logger.log('Form (edit): ' + form.getEditUrl());
  Logger.log('Form (guests): ' + form.getPublishedUrl());
  Logger.log('Responses sheet: ' + sheet.getUrl());
  Logger.log('Website settings:\n' + config);
}

/** Run once if setup() was run before the email question existed. Adds it to the existing Form. */
function addEmailQuestion() {
  const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
  const find = () => form.getItems().find(i => i.getTitle() === Q.email);
  if (!find()) {
    const added = form.addTextItem().setTitle(Q.email);
    form.moveItem(added.getIndex(), 1);   // right after "Full name"
  }
  const resp = find().asTextItem().createResponse('x');
  const m = form.createResponse().withItemResponse(resp).toPrefilledUrl().match(/entry\.(\d+)=/);
  form.setConfirmationMessage('Thank you! A confirmation is on its way to your email.');
  try {
    const ss = SpreadsheetApp.openById(form.getDestinationId());
    const log = ss.getSheetByName('Confirmations sent');
    if (log) log.getRange(1, 1, 1, 6).setValues([['Time', 'Name', 'Email', 'Email sent', 'Text sent', 'Note']]);
  } catch (err) {}
  Logger.log('Email question entry: ' + (m ? 'entry.' + m[1] : 'not found'));
}

/** Runs automatically after every RSVP. */
function onRsvp(e) {
  const r = {};
  e.response.getItemResponses().forEach(ir => {
    const title = ir.getItem().getTitle();
    Object.keys(Q).forEach(k => { if (Q[k] === title) r[k] = String(ir.getResponse() || '').trim(); });
  });
  const note = [];
  let emailed = 'No', texted = 'No';

  if (r.email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(r.email)) {
    try {
      MailApp.sendEmail({
        to: r.email,
        subject: r.attending === YES
          ? 'Your RSVP is confirmed: ' + EVENT.couple + ', ' + EVENT.date
          : 'Thank you for your RSVP: ' + EVENT.couple,
        htmlBody: confirmationHtml(r),
        name: EVENT.senderName
      });
      emailed = 'Yes';
    } catch (err) { note.push('Email error: ' + err.message); }
  } else {
    note.push('No valid email');
  }

  if (r.textOk === 'Yes' && r.phone) {
    const res = sendText(r.phone, smsText(r));
    texted = res.ok ? 'Yes' : 'No';
    if (!res.ok) note.push(res.note);
  }

  logRow([new Date(), r.name || '', r.email || '', emailed, texted, note.join('; ')]);
}

function confirmationHtml(r) {
  const yes = r.attending === YES;
  const esc = s => String(s || '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const first = esc((r.name || '').split(' ')[0] || 'friend');
  const party = (r.adults || '1') + ' adult' + (r.adults === '1' ? '' : 's') +
    (r.children && r.children !== '0' ? ', ' + r.children + ' child' + (r.children === '1' ? '' : 'ren') : '');
  const where = esc(EVENT.venueName) + (EVENT.venueAddress ? '<br>' + esc(EVENT.venueAddress) : '') +
    (EVENT.mapUrl ? '<br><a href="' + esc(EVENT.mapUrl) + '" style="color:#b0135e">Open in Google Maps</a>' : '');
  const row = (label, value) =>
    '<tr><td style="padding:8px 0;color:#9a7a2c;font-weight:bold;font-size:13px;letter-spacing:1px;vertical-align:top;width:120px">' + label +
    '</td><td style="padding:8px 0;color:#2b2321;font-size:16px">' + value + '</td></tr>';
  const body = yes
    ? '<p style="margin:0 0 16px">Dear ' + first + ',</p><p style="margin:0 0 20px">Thank you for your RSVP. We are so happy you will join us!</p>' +
      '<table role="presentation" style="width:100%;border-collapse:collapse">' +
      row('WHEN', esc(EVENT.date) + ' at ' + esc(EVENT.time)) + row('WHERE', where) +
      row('YOUR PARTY', esc(party)) + (r.dietary ? row('ALLERGIES', esc(r.dietary)) : '') +
      row('AFTER', 'Lunch to follow') + '</table>' +
      '<p style="margin:20px 0 0;font-style:italic">Your presence and blessings are all we wish for. No boxed gifts, please.</p>'
    : '<p style="margin:0 0 16px">Dear ' + first + ',</p><p style="margin:0">Thank you for letting us know. You will be missed, and we are grateful for your blessings.</p>';
  const site = EVENT.websiteUrl ? '<p style="margin:20px 0 0"><a href="' + esc(EVENT.websiteUrl) + '" style="color:#b0135e">Visit the event website</a></p>' : '';
  return '<div style="background:#f4d6cf;padding:28px 12px;font-family:Georgia,serif">' +
    '<div style="max-width:560px;margin:0 auto;background:#f8f1ea;border:1px solid #c9a75a;border-radius:16px;padding:32px 28px;color:#2b2321;font-size:16px;line-height:1.6">' +
    '<p style="text-align:center;color:#9a7a2c;font-weight:bold;letter-spacing:3px;font-size:13px;margin:0">SRI RAMA JAYAM</p>' +
    '<h1 style="text-align:center;color:#b0135e;font-size:30px;letter-spacing:2px;margin:10px 0 2px">NISCHITARTHAM</h1>' +
    '<p style="text-align:center;color:#9a7a2c;font-weight:bold;letter-spacing:2px;font-size:13px;margin:0 0 6px">ENGAGEMENT CEREMONY</p>' +
    '<p style="text-align:center;color:#b0135e;font-size:26px;font-style:italic;margin:0 0 24px">' + esc(EVENT.couple) + '</p>' +
    body + site +
    '<p style="margin:28px 0 0">With warm regards,<br><b style="color:#1f4d2e">' + esc(EVENT.hosts) + '</b></p>' +
    '</div></div>';
}

function smsText(r) {
  const first = (r.name || '').split(' ')[0] || 'there';
  if (r.attending !== YES) {
    return EVENT.couple + "'s Engagement: Hi " + first + ", thank you for letting us know. You'll be missed! Reply STOP to opt out.";
  }
  const n = (Number(r.adults) || 1) + (Number(r.children) || 0);
  return EVENT.couple + "'s Engagement: Hi " + first + ', your RSVP for ' + n + ' is confirmed: ' +
    EVENT.date + ', ' + EVENT.time + (EVENT.venueName && !/announced/i.test(EVENT.venueName) ? ', ' + EVENT.venueName : '') +
    '.' + (EVENT.websiteUrl ? ' Details: ' + EVENT.websiteUrl : '') + ' Reply STOP to opt out.';
}

function sendText(phone, text) {
  const p = PropertiesService.getScriptProperties();
  const sid = p.getProperty('TWILIO_SID'), token = p.getProperty('TWILIO_TOKEN'), from = p.getProperty('TWILIO_FROM');
  if (!sid || !token || !from) return {ok: false, note: 'Texting not set up'};
  let digits = String(phone).replace(/\D/g, '');
  if (digits.length === 10) digits = '1' + digits;
  const to = '+' + digits;
  try {
    const res = UrlFetchApp.fetch('https://api.twilio.com/2010-04-01/Accounts/' + sid + '/Messages.json', {
      method: 'post',
      payload: {To: to, From: from, Body: text},
      headers: {Authorization: 'Basic ' + Utilities.base64Encode(sid + ':' + token)},
      muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    return code < 300 ? {ok: true} : {ok: false, note: 'Text error ' + code + ': ' + res.getContentText().slice(0, 200)};
  } catch (err) {
    return {ok: false, note: 'Text error: ' + err.message};
  }
}

/** Optional: run by hand a day or two before the event to text a reminder to everyone attending who opted in. */
function sendReminderTexts() {
  const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
  const sent = {};
  form.getResponses().reverse().forEach(resp => {   // newest answer per phone wins
    const r = {};
    resp.getItemResponses().forEach(ir => {
      Object.keys(Q).forEach(k => { if (Q[k] === ir.getItem().getTitle()) r[k] = String(ir.getResponse() || '').trim(); });
    });
    const key = String(r.phone || '').replace(/\D/g, '').slice(-10);
    if (!key || sent[key] !== undefined) return;
    sent[key] = false;
    if (r.attending !== YES || r.textOk !== 'Yes') return;
    const first = (r.name || '').split(' ')[0] || 'there';
    const res = sendText(r.phone, EVENT.couple + "'s Engagement: Hi " + first + ', a reminder that the engagement is ' + EVENT.date + ' at ' + EVENT.time +
      (EVENT.venueAddress ? ', ' + EVENT.venueName + ', ' + EVENT.venueAddress : '') + '. See you there! Reply STOP to opt out.');
    sent[key] = res.ok;
    logRow([new Date(), r.name || '', r.email || '', '', res.ok ? 'Reminder sent' : 'No', res.ok ? '' : res.note]);
  });
}

function logRow(values) {
  try {
    const form = FormApp.openById(PropertiesService.getScriptProperties().getProperty('FORM_ID'));
    const ss = SpreadsheetApp.openById(form.getDestinationId());
    (ss.getSheetByName('Confirmations sent') || ss.insertSheet('Confirmations sent')).appendRow(values);
  } catch (err) {
    Logger.log('Could not log: ' + err.message);
  }
}
