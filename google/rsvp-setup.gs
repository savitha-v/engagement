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
 *  - Every time someone RSVPs (from the website or the form), it texts them a
 *    confirmation if texting is set up (step below). Guests are not asked for email.
 *
 * Optional texting (Twilio):
 *  - In Project Settings (gear icon) > Script properties, add:
 *      TWILIO_SID    your Twilio Account SID
 *      TWILIO_TOKEN  your Twilio Auth Token
 *      TWILIO_FROM   your Twilio phone number, like +12565550123
 *  - Without these, RSVPs are still recorded in the Sheet; texting is simply skipped.
 */

// ---- Event details used in the confirmation text. Update as they are finalized. ----
const EVENT = {
  couple: 'Savitha & Naveen',
  title: 'Nischitartham (Engagement Ceremony)',
  date: 'Sunday, April 11, 2027',
  time: '9:00 AM',
  venueName: 'Venue to be announced',
  venueAddress: '',
  mapUrl: '',
  websiteUrl: 'https://savitha-v.github.io/engagement/'
};

// Question titles. The website and the texting logic depend on these, so keep them as they are.
const Q = {
  name: 'Full name',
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
  form.setConfirmationMessage('Thank you! We have your RSVP.');

  const items = {};
  items.name = form.addTextItem().setTitle(Q.name);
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
  log.appendRow(['Time', 'Name', 'Phone', 'Text sent', 'Note']);

  if (typeof form.setPublished === 'function') form.setPublished(true);
  form.setAcceptingResponses(true);

  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onRsvp').forForm(form).onFormSubmit().create();

  // Find each question's entry ID from a prefilled link, one question at a time.
  const entries = {};
  Object.keys(items).forEach(key => {
    const item = items[key];
    let resp;
    if (item.getType() === FormApp.ItemType.MULTIPLE_CHOICE) {
      resp = item.asMultipleChoiceItem().createResponse(item.asMultipleChoiceItem().getChoices()[0].getValue());
    } else if (item.getType() === FormApp.ItemType.PARAGRAPH_TEXT) {
      resp = item.asParagraphTextItem().createResponse('x');
    } else {
      resp = item.asTextItem().createResponse('x');
    }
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

/** Runs automatically after every RSVP. */
function onRsvp(e) {
  const r = {};
  e.response.getItemResponses().forEach(ir => {
    const title = ir.getItem().getTitle();
    Object.keys(Q).forEach(k => { if (Q[k] === title) r[k] = String(ir.getResponse() || '').trim(); });
  });
  const note = [];
  let texted = 'No';

  if (r.textOk === 'Yes' && r.phone) {
    const res = sendText(r.phone, smsText(r));
    texted = res.ok ? 'Yes' : 'No';
    if (!res.ok) note.push(res.note);
  }

  logRow([new Date(), r.name || '', r.phone || '', texted, note.join('; ')]);
}

function smsText(r) {
  const first = (r.name || '').split(' ')[0] || 'there';
  if (r.attending !== YES) {
    return 'Hi ' + first + ', thank you for your RSVP to ' + EVENT.couple + "'s engagement. You'll be missed! Reply STOP to opt out.";
  }
  const n = (Number(r.adults) || 1) + (Number(r.children) || 0);
  return 'Hi ' + first + ', your RSVP for ' + n + ' to ' + EVENT.couple + "'s engagement is confirmed: " +
    EVENT.date + ', ' + EVENT.time + (EVENT.venueName && !/announced/i.test(EVENT.venueName) ? ', ' + EVENT.venueName : '') +
    (EVENT.websiteUrl ? '. Details: ' + EVENT.websiteUrl : '') + '. Reply STOP to opt out.';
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
    const res = sendText(r.phone, 'Hi ' + first + ', a reminder: ' + EVENT.couple + "'s engagement is " + EVENT.date + ' at ' + EVENT.time +
      (EVENT.venueAddress ? ', ' + EVENT.venueName + ', ' + EVENT.venueAddress : '') + '. See you there! Reply STOP to opt out.');
    sent[key] = res.ok;
    logRow([new Date(), r.name || '', r.phone || '', res.ok ? 'Reminder sent' : 'No', res.ok ? '' : res.note]);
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
