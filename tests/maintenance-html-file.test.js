import test from 'node:test';
import assert from 'node:assert/strict';
import { readHtmlFile } from '../shared/maintenance-html-file.js';

const element = { attributes: [], childNodes: [], localName: 'body' };
let parsed;
globalThis.DOMParser = class { parseFromString(text) { parsed = text; return { documentElement: element, head: element, body: element }; } };
const read = bytes => { parsed = null; readHtmlFile(Uint8Array.from(bytes)); return parsed; };
const ascii = text => [...text].map(letter => letter.charCodeAt(0));

test('a picture or another binary file is not an HTML page', () => {
  const files = {
    jpeg: [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...ascii('JFIF'), 0x00, 0x01, 0x01, 0x3c, 0x70, 0x3e],
    'jpeg without a zero byte': [0xff, 0xd8, 0xff, 0xe0, ...Array(300).fill(0x81)],
    'gif without a zero byte': [...ascii('GIF89a'), 0x81, 0x82],
    'webp without a zero byte': [...ascii('RIFF'), 0x81, 0x82, 0x83, 0x84, ...ascii('WEBPVP8 ')],
    png: [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, ...ascii('IHDR')],
    zip: [...ascii('PK'), 0x03, 0x04, 0x14, 0x00, 0x08, 0x00],
    'binary with a page inside': [0x00, ...ascii('<p>x</p>')],
  };
  for (const [name, bytes] of Object.entries(files)) assert.throws(() => read(bytes), { reason: 'other', message: 'This is not an HTML page.' }, name);
});
test('every text encoding is still read', () => {
  const page = '<p>caf\u00e9 \u05e9\u05dc\u05d5\u05dd</p>', wide = [...page].flatMap(letter => [letter.charCodeAt(0) & 255, letter.charCodeAt(0) >> 8]);
  assert.equal(read(new TextEncoder().encode(page)), page);
  assert.equal(read([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(page)]), page);
  assert.equal(read([0xff, 0xfe, ...wide]), page);
  assert.equal(read([0xfe, 0xff, ...wide.map((_, index) => wide[index ^ 1])]), page);
  assert.match(read([...ascii('<meta charset="windows-1255"><p>'), 0xf9, 0xec, 0xe5, 0xed]), /<p>\u05e9\u05dc\u05d5\u05dd$/);
  assert.match(read([...ascii('<meta charset="windows-1252"><p>'), 0x93, 0xe9, 0x94]), /<p>\u201c\u00e9\u201d$/);
  assert.match(read([...ascii('<meta charset="iso-2022-jp"><p>'), 0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42]), /<p>\u3042$/);
  assert.equal(read(ascii('GIF89a is a picture format')), 'GIF89a is a picture format');
  assert.equal(read(ascii('plain words\t\f\r\n\x1a')), 'plain words\t\f\r\n\x1a');
});
