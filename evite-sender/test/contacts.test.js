'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseContacts, parseRows, normalizePhone, formatPhone, renderMessage } = require('../lib/contacts');
const { readXlsxRows, isXlsx } = require('../lib/xlsx');

const digits = (raw) => normalizePhone(raw, '1');

test('US numbers in every common spelling become 1 + ten digits', () => {
  for (const raw of ['2565550100', '(256) 555-0100', '256-555-0100', '256.555.0100', '1 256 555 0100', '+1 (256) 555-0100', '12565550100']) {
    assert.deepEqual(digits(raw), { ok: true, digits: '12565550100' }, raw);
  }
});

test('numbers from other countries keep their country code', () => {
  assert.equal(digits('+91 98765 43210').digits, '919876543210');
  assert.equal(digits('919876543210').digits, '919876543210');
  assert.equal(digits('0091 98765 43210').digits, '919876543210');
  assert.equal(digits('011 91 98765 43210').digits, '919876543210');
  assert.equal(digits('+44 7911 123456').digits, '447911123456');
});

test('numbers that cannot be right are refused, with a reason', () => {
  assert.match(digits('555-0100').problem, /Too short/);
  assert.match(digits('').problem, /No phone number/);
  assert.match(digits('call me').problem, /does not look like/);
  assert.match(digits('09876543210').problem, /Starts with 0/);
  assert.match(digits('1234567890123456').problem, /Too long/);
  assert.match(digits('056 555 0100').problem, /Not a valid US number/);
  assert.match(digits('256 155 0100').problem, /Not a valid US number/);
  assert.match(digits('+1 256 555 010').problem, /10 digits after the 1/);
});

test('numbers are shown the way people write them', () => {
  assert.equal(formatPhone('12565550100'), '+1 (256) 555-0100');
  assert.equal(formatPhone('919876543210'), '+91 98765 43210');
  assert.equal(formatPhone('447911123456'), '+44 7911123456');
  assert.equal(formatPhone('971501234567'), '+971 501234567');
});

test('a list pasted from a spreadsheet: titles found, bad rows explained, repeats sent once', () => {
  const r = parseContacts(
    'Guest\tSide\tMobile number\n' +
      'Asha Rao\tBride\t(256) 555-0101\n' +
      'Bala Iyer\tGroom\t555-0102\n' +
      '\n' +
      'Asha again\tBride\t256.555.0101\n' +
      'Chitra Nair\tBride\t+91 98765 43210\n' +
      'No Number\tGroom\t\n'
  );
  assert.deepEqual(r.columns, { name: 'Guest', phone: 'Mobile number' });
  assert.deepEqual(r.contacts.map((c) => [c.name, c.phone]), [['Asha Rao', '12565550101'], ['Chitra Nair', '919876543210']]);
  assert.deepEqual(r.problems.map((p) => [p.line, p.name]), [[3, 'Bala Iyer'], [4, 'Asha again'], [6, 'No Number']]);
  assert.match(r.problems[1].problem, /Same number as Asha Rao/);
});

test('a CSV file with quotes, and a list with no title row', () => {
  const quoted = parseContacts('Name,Phone\r\n"Rao, Asha","(256) 555-0101"\r\n"Dev ""DJ"" Patel",2565550104\r\n');
  assert.deepEqual(quoted.contacts.map((c) => c.name), ['Rao, Asha', 'Dev "DJ" Patel']);
  const bare = parseContacts('Asha Rao,2565550101\nBala Iyer,2565550102\n');
  assert.equal(bare.contacts.length, 2);
  assert.equal(bare.contacts[0].line, 1);
});

test('a first row without a phone number is never dropped in silence', () => {
  const r = parseContacts('Asha Rao,55501\nBala Iyer,2565550102\n');
  assert.equal(r.contacts.length, 1);
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].name, 'Asha Rao');
});

test('first and last name columns are joined, and a Google Contacts export is understood', () => {
  const r = parseContacts('First Name,Last Name,Phone 1 - Label,Phone 1 - Value\nAsha,Rao,Mobile,+1 256-555-0101 ::: +1 256-555-0199\n');
  assert.deepEqual(r.contacts.map((c) => [c.name, c.phone]), [['Asha Rao', '12565550101']]);
});

test('a list of numbers only is allowed', () => {
  const r = parseContacts('2565550101\n2565550102\n');
  assert.equal(r.contacts.length, 2);
  assert.equal(r.contacts[0].name, '');
});

test('a list with no phone numbers says so', () => {
  const r = parseContacts('Name\nAsha\n');
  assert.equal(r.contacts.length, 0);
  assert.match(r.problems[0].problem, /No phone numbers/);
});

test('the message: {name} is filled in, and left out for someone with no name', () => {
  const template = 'Dear {name},\n\nPlease join us.\n\nWarm regards';
  assert.equal(renderMessage(template, { name: 'Asha Rao' }), 'Dear Asha Rao,\n\nPlease join us.\n\nWarm regards');
  assert.equal(renderMessage(template, { name: '' }), 'Please join us.\n\nWarm regards');
  assert.equal(renderMessage('Hi {Name}!', { name: 'A $& B' }), 'Hi A $& B!');
});

test('an Excel workbook: first sheet only, numbers typed as numbers, special characters', () => {
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'list-ordinary.xlsx'));
  assert.equal(isXlsx(buffer), true);
  const r = parseRows(readXlsxRows(buffer));
  assert.deepEqual(r.columns, { name: 'Name', phone: 'Phone' });
  assert.deepEqual(
    r.contacts.map((c) => [c.name, c.phone]),
    [['Asha Rao', '12565550101'], ['Bala & Co <Iyer>', '12565550102'], ['Chitra Nair', '919876543210'], ['Dev "DJ" Patel', '12565550104']]
  );
  assert.equal(r.problems.length, 0);
});

test('an Excel workbook written another way: stored, prefixed tags, inline text, styled text, 1.2E10', () => {
  const r = parseRows(readXlsxRows(fs.readFileSync(path.join(__dirname, 'fixtures', 'list-handmade.xlsx'))));
  assert.deepEqual(r.columns, { name: 'Guest name', phone: 'Mobile' });
  assert.deepEqual(
    r.contacts.map((c) => [c.name, c.phone]),
    [['Esha Menon', '12565550105'], ['Farid & Gita', '12565550106'], ['Hari', '12565550107']]
  );
});

test('a file that is not a workbook is refused', () => {
  assert.equal(isXlsx(Buffer.from('Name,Phone\n')), false);
  assert.throws(() => readXlsxRows(Buffer.from('PK\u0003\u0004 not really a zip')), /not an Excel workbook|damaged/);
});
