'use strict';

/*
 * Reads the first sheet of an Excel workbook (.xlsx) into rows of text cells.
 * Small on purpose: an .xlsx file is a zip of XML files, and a contact list
 * needs only the cell text. Styles, formulas, and other sheets are ignored.
 */

const zlib = require('zlib');

const MAX_UNZIPPED = 50 * 1024 * 1024;

function isXlsx(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50;
}

function openZip(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('This is not an Excel workbook');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('This Excel workbook is damaged');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28);
    const extraLength = buf.readUInt16LE(p + 30);
    const commentLength = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLength);
    files.set(name, { method, size, offset });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return {
    read(name) {
      const f = files.get(name);
      if (!f) return null;
      const q = f.offset;
      if (q + 30 > buf.length || buf.readUInt32LE(q) !== 0x04034b50) throw new Error('This Excel workbook is damaged');
      const start = q + 30 + buf.readUInt16LE(q + 26) + buf.readUInt16LE(q + 28);
      const data = buf.subarray(start, start + f.size);
      if (f.method === 0) return data.toString('utf8');
      if (f.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_UNZIPPED }).toString('utf8');
      throw new Error('This Excel workbook is packed in a way the sender cannot read');
    },
  };
}

function decodeXml(s) {
  return String(s)
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity) => {
      const e = entity.toLowerCase();
      if (e === 'amp') return '&';
      if (e === 'lt') return '<';
      if (e === 'gt') return '>';
      if (e === 'quot') return '"';
      if (e === 'apos') return "'";
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/_x000[AD]_/gi, ' '); // Excel's way of writing a line break inside a cell
}

/** All the text inside one string item: every <t>, leaving out pronunciation hints. */
function textOf(inner) {
  const body = String(inner).replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
  const re = /<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g;
  let out = '';
  let m;
  while ((m = re.exec(body))) out += decodeXml(m[1] || '');
  return out;
}

function sharedStrings(xml) {
  const out = [];
  if (!xml) return out;
  const re = /<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g;
  let m;
  while ((m = re.exec(xml))) out.push(textOf(m[1] || ''));
  return out;
}

function columnIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function numberText(v) {
  const s = String(v).trim();
  if (/^-?\d+$/.test(s)) return s;
  const n = Number(s);
  if (Number.isFinite(n) && Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return s;
}

function attribute(attrs, name) {
  const m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(attrs);
  return m ? m[1] : undefined;
}

function sheetRows(xml, strings) {
  const rows = [];
  const rowRe = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
  let rowMatch;
  let nextRow = 0;
  while ((rowMatch = rowRe.exec(xml))) {
    const rowNumber = attribute(rowMatch[1], 'r');
    const rowIndex = rowNumber ? Number(rowNumber) - 1 : nextRow;
    nextRow = rowIndex + 1;
    const cells = [];
    const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch;
    let nextColumn = 0;
    while ((cellMatch = cellRe.exec(rowMatch[2] || ''))) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] || '';
      const ref = /^([A-Z]+)\d+$/.exec(attribute(attrs, 'r') || '');
      const column = ref ? columnIndex(ref[1]) : nextColumn;
      nextColumn = column + 1;
      const type = attribute(attrs, 't') || 'n';
      const v = (/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner) || [])[1];
      let value = '';
      if (type === 's') value = v === undefined ? '' : strings[Number(v)] || '';
      else if (type === 'inlineStr') value = textOf(inner);
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'n') value = v === undefined ? '' : numberText(v);
      else value = v === undefined ? '' : decodeXml(v);
      cells[column] = value;
    }
    if (rowIndex >= 0 && rowIndex < 100000) rows[rowIndex] = cells;
  }
  return rows;
}

function firstSheetPath(zip) {
  const workbook = zip.read('xl/workbook.xml') || '';
  const rels = zip.read('xl/_rels/workbook.xml.rels') || '';
  const sheet = /<(?:\w+:)?sheet\b[^>]*>/.exec(workbook);
  if (sheet) {
    const id = (/\sr:id="([^"]*)"/.exec(sheet[0]) || [])[1];
    const relRe = /<(?:\w+:)?Relationship\b[^>]*>/g;
    let m;
    while (id && (m = relRe.exec(rels))) {
      if (attribute(m[0], 'Id') !== id) continue;
      const target = attribute(m[0], 'Target') || '';
      if (target.startsWith('/')) return target.slice(1);
      return 'xl/' + target.replace(/^\.\//, '');
    }
  }
  return 'xl/worksheets/sheet1.xml';
}

function cleanRows(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const cells = Array.from(rows[i] || [], (c) => (c === undefined ? '' : String(c).replace(/\s+/g, ' ').trim()));
    if (cells.some((c) => c !== '')) out.push(cells);
  }
  return out;
}

/** Returns the first sheet as rows of trimmed text cells, with empty rows left out. */
function readXlsxRows(buffer) {
  if (!isXlsx(buffer)) throw new Error('This is not an Excel workbook');
  const zip = openZip(buffer);
  const sheetXml = zip.read(firstSheetPath(zip));
  if (sheetXml === null) throw new Error('No sheet was found in this Excel workbook');
  const strings = sharedStrings(zip.read('xl/sharedStrings.xml'));
  return cleanRows(sheetRows(sheetXml, strings));
}

/** Every sheet of the workbook, in its own order, as [{ name, rows }]. A sheet that cannot be read is left out. */
function readXlsxSheets(buffer) {
  if (!isXlsx(buffer)) throw new Error('This is not an Excel workbook');
  const zip = openZip(buffer);
  const workbook = zip.read('xl/workbook.xml') || '';
  const rels = zip.read('xl/_rels/workbook.xml.rels') || '';
  const targets = new Map();
  const relRe = /<(?:\w+:)?Relationship\b[^>]*>/g;
  let m;
  while ((m = relRe.exec(rels))) {
    const target = attribute(m[0], 'Target') || '';
    targets.set(attribute(m[0], 'Id'), target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''));
  }
  const strings = sharedStrings(zip.read('xl/sharedStrings.xml'));
  const sheets = [];
  const sheetRe = /<(?:\w+:)?sheet\b[^>]*>/g;
  while ((m = sheetRe.exec(workbook))) {
    const file = targets.get((/\sr:id="([^"]*)"/.exec(m[0]) || [])[1]);
    const xml = file ? zip.read(file) : null;
    if (xml === null) continue;
    sheets.push({ name: decodeXml(attribute(m[0], 'name') || ''), rows: cleanRows(sheetRows(xml, strings)) });
  }
  if (!sheets.length) sheets.push({ name: '', rows: readXlsxRows(buffer) });
  return sheets;
}

module.exports = { isXlsx, readXlsxRows, readXlsxSheets };
