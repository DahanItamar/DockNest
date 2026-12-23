import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { cleanLogo, LOGO_LIMITS, LOGO_MESSAGES, LogoRefused } from '../src/maintenance/logo.js';

const fixtures = Object.fromEntries(Object.entries(JSON.parse(await readFile(new URL('./fixtures/maintenance-logos.json', import.meta.url), 'utf8'))).map(([name, body]) => [name, Buffer.from(body, 'base64')]));
const START = Buffer.from('89504e470d0a1a0a', 'hex');
const chunk = (type, body = Buffer.alloc(0)) => { const named = Buffer.concat([Buffer.from(type, 'latin1'), body]), out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length); named.copy(out, 4); out.writeUInt32BE(crc32(named), body.length + 8); return out; };
const header = (width, height, { depth = 8, color = 2, interlace = 0 } = {}) => { const body = Buffer.alloc(13); body.writeUInt32BE(width); body.writeUInt32BE(height, 4); body[8] = depth; body[9] = color; body[12] = interlace; return chunk('IHDR', body); };
const pixels = (width, height) => Buffer.from({ length: height * (1 + width * 3) }, (_value, at) => (at % (1 + width * 3) ? (at * 7) % 251 : 0));
function png({ width = 24, height = 16, before = [], between = [], after = [], end = Buffer.alloc(0) } = {}) {
  const data = deflateSync(pixels(width, height)), half = data.length >> 1;
  return Buffer.concat([START, header(width, height), ...before, chunk('IDAT', data.subarray(0, half)), ...between, chunk('IDAT', data.subarray(half)), ...after, chunk('IEND'), end]);
}
const names = bytes => { const found = []; for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12) found.push(bytes.toString('latin1', at + 4, at + 8)); return found; };
const imageData = bytes => { const parts = []; for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12) if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at))); return inflateSync(Buffer.concat(parts)); };
const refused = (bytes, reason, message) => assert.throws(() => cleanLogo(bytes), error => { assert.ok(error instanceof LogoRefused, `${message}: ${error.stack}`); assert.equal(error.reason, reason, message); assert.equal(error.message, LOGO_MESSAGES[reason]); assert.equal(error.status, reason === 'bytes' ? 413 : 400); return true; }, message);
const splice = (bytes, at, ...values) => { const copy = Buffer.from(bytes); copy.set(values, at); return copy; };
const markers = bytes => { const found = []; for (let at = 2; at < bytes.length;) { const marker = bytes[at + 1]; found.push(marker); if (marker === 0xd9) break; at += 2 + bytes.readUInt16BE(at + 2); if (marker === 0xda) while (!(bytes[at] === 0xff && bytes[at + 1] !== 0 && !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at++; } return found; };

test('a PNG keeps its pixels and loses every text, location, profile and unknown part', () => {
  const secret = Buffer.from('FIXTURE-SECRET');
  const dirty = png({
    before: [chunk('gAMA', Buffer.alloc(4)), chunk('iCCP', secret), chunk('tEXt', secret), chunk('eXIf', secret), chunk('prVt', secret)],
    after: [chunk('zTXt', secret), chunk('iTXt', secret), chunk('tIME', Buffer.alloc(7))], end: Buffer.from('<script>FIXTURE-SECRET</script>'),
  });
  const logo = cleanLogo(dirty);
  assert.deepEqual([logo.type, logo.width, logo.height], ['image/png', 24, 16]);
  assert.deepEqual(names(logo.bytes), ['IHDR', 'IDAT', 'IDAT', 'IEND']);
  assert.ok(!logo.bytes.includes('FIXTURE-SECRET') && !logo.bytes.includes('script'));
  assert.deepEqual(imageData(logo.bytes), pixels(24, 16));
  assert.equal(logo.sha256, cleanLogo(png()).sha256, 'the same picture is stored once whatever its metadata');
});

test('a compressed text part that would grow to 50 MB is dropped without opening it', () => {
  const bomb = Buffer.concat([Buffer.from('note\0\0'), deflateSync(Buffer.alloc(50 * 1024 * 1024))]);
  assert.deepEqual(names(cleanLogo(png({ before: [chunk('zTXt', bomb)] })).bytes), ['IHDR', 'IDAT', 'IDAT', 'IEND']);
});

test('an animated PNG becomes its first picture', () => {
  const logo = cleanLogo(fixtures.pngAnimated);
  assert.ok(fixtures.pngAnimated.includes('acTL') && fixtures.pngAnimated.includes('fdAT'));
  assert.ok(['acTL', 'fcTL', 'fdAT'].every(type => !logo.bytes.includes(type)));
});

test('a palette PNG keeps its colors and transparency, and their rules are checked', () => {
  const palette = (depth, colors, clear) => Buffer.concat([START, header(16, 16, { depth, color: 3 }), chunk('PLTE', Buffer.alloc(colors * 3, 9)), ...(clear ? [chunk('tRNS', Buffer.alloc(clear))] : []), chunk('IDAT', deflateSync(Buffer.alloc(16 * 17))), chunk('IEND')]);
  assert.deepEqual(names(cleanLogo(palette(8, 200, 200)).bytes), ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);
  refused(palette(8, 257), 'damaged', 'too many colors');
  refused(palette(1, 3), 'damaged', 'more colors than the depth allows');
  refused(palette(8, 2, 3), 'damaged', 'more transparency than colors');
  refused(Buffer.concat([START, header(16, 16, { color: 3 }), chunk('IDAT', deflateSync(Buffer.alloc(9))), chunk('IEND')]), 'damaged', 'no palette');
});

test('damaged and hostile PNG files are refused', () => {
  const good = png(), data = 8 + 25;
  refused(splice(good, good.length - 20, 1, 2, 3), 'damaged', 'wrong checksum');
  refused(good.subarray(0, good.length - 12), 'damaged', 'no end');
  refused(good.subarray(0, 60), 'damaged', 'cut short');
  refused(START, 'damaged', 'only a start');
  refused(splice(good, data, 0xff, 0xff, 0xff, 0xff), 'damaged', 'a part longer than the file');
  refused(splice(good, data, 0x7f, 0xff, 0xff, 0xff), 'damaged', 'a very long part');
  refused(Buffer.concat([START, header(16, 16), chunk('IEND')]), 'damaged', 'no picture data');
  refused(Buffer.concat([START, header(16, 16), chunk('IDAT'), chunk('IEND')]), 'damaged', 'empty picture data');
  refused(Buffer.concat([START, chunk('IDAT', Buffer.alloc(4)), header(16, 16), chunk('IEND')]), 'damaged', 'header not first');
  refused(Buffer.concat([START, header(16, 16), header(16, 16), chunk('IDAT', Buffer.alloc(4)), chunk('IEND')]), 'damaged', 'two headers');
  refused(png({ between: [chunk('tEXt')] }), 'damaged', 'picture data in two places');
  refused(png({ before: [chunk('EVIL')] }), 'damaged', 'an unknown part that a reader must understand');
  refused(Buffer.concat([START, header(16, 16, { depth: 3 }), chunk('IDAT', Buffer.alloc(4)), chunk('IEND')]), 'damaged', 'wrong depth');
  refused(Buffer.concat([START, header(16, 16, { interlace: 2 }), chunk('IDAT', Buffer.alloc(4)), chunk('IEND')]), 'damaged', 'wrong interlace');
  refused(Buffer.concat([START, header(60000, 60000), chunk('IDAT', deflateSync(Buffer.alloc(9))), chunk('IEND')]), 'side', 'a 60000 x 60000 header');
  refused(Buffer.concat([START, header(0xffffffff, 16), chunk('IDAT', Buffer.alloc(4)), chunk('IEND')]), 'side', 'the largest number');
});

test('the size limits are exact', () => {
  assert.equal(LOGO_LIMITS.bytes, 102_400);
  for (const [width, height] of [[16, 16], [1200, 16], [16, 1200]]) assert.deepEqual([cleanLogo(png({ width, height })).width, cleanLogo(png({ width, height })).height], [width, height]);
  for (const [width, height] of [[15, 16], [16, 15], [1201, 16], [16, 1201], [0, 16]]) refused(Buffer.concat([START, header(width, height), chunk('IDAT', deflateSync(pixels(16, 16))), chunk('IEND')]), 'side', `${width} x ${height}`);
  const base = png(), padded = size => png({ before: [chunk('tEXt', Buffer.alloc(size - base.length - 12))] });
  assert.equal(padded(102_400).length, 102_400); assert.equal(cleanLogo(padded(102_400)).width, 24);
  refused(padded(102_401), 'bytes', 'one byte too many');
});

test('a picture that grows over the limit while it is cleaned is refused with the size sentence', () => {
  const short = Buffer.concat([fixtures.jpeg.subarray(0, 2), Buffer.from([0xff, 0xe0, 0, 7]), Buffer.from('JFIF\0'), fixtures.jpeg.subarray(2 + 2 + fixtures.jpeg.readUInt16BE(4))]);
  const table = short.subarray(short.indexOf(Buffer.from([0xff, 0xdb]))), part = table.subarray(0, 2 + table.readUInt16BE(2)), at = short.length - 2;
  const filled = size => { const scan = short.lastIndexOf(Buffer.from([0xff, 0xda])), extra = size - short.length; return Buffer.concat([short.subarray(0, at), Buffer.alloc(extra, 0x11), short.subarray(at)]).subarray(0, scan + size); };
  assert.ok(part.length > 4); assert.equal(filled(102_400).length, 102_400);
  refused(filled(102_400), 'bytes', 'the rebuilt header makes it larger'); assert.ok(cleanLogo(filled(102_300)).bytes.length <= 102_400);
});

test('PNG picture data must be exactly one compressed picture', () => {
  const file = (data, options) => Buffer.concat([START, header(16, 16, options), ...(options?.color === 3 ? [chunk('PLTE', Buffer.alloc(6))] : []), chunk('IDAT', data), chunk('IEND')]), raw = pixels(16, 16);
  assert.equal(cleanLogo(file(deflateSync(raw))).width, 16);
  refused(file(Buffer.from('FIXTURE-SECRET')), 'damaged', 'not compressed data');
  refused(file(Buffer.concat([deflateSync(raw), Buffer.from('FIXTURE-SECRET')])), 'damaged', 'text after the picture');
  refused(file(Buffer.concat([deflateSync(raw), deflateSync(raw)])), 'damaged', 'a second picture');
  refused(file(deflateSync(Buffer.concat([raw, Buffer.from('FIXTURE-SECRET')]))), 'damaged', 'more rows than the header says'); refused(file(deflateSync(raw.subarray(1))), 'damaged', 'a byte too few');
  refused(file(deflateSync(raw).subarray(0, -2)), 'damaged', 'cut short');
  const started = Date.now(); refused(file(deflateSync(Buffer.alloc(50 * 1024 * 1024))), 'damaged', '50 MB from a small file'); assert.ok(Date.now() - started < 5000);
  for (const [options, size] of [[{ depth: 1, color: 0 }, 16 * 3], [{ depth: 16, color: 6 }, 16 * 129], [{ depth: 1, color: 3 }, 16 * 3], [{ depth: 8, color: 4 }, 16 * 33], [{ depth: 8, color: 2, interlace: 1 }, 2 * 7 + 2 * 7 + 2 * 13 + 4 * 13 + 4 * 25 + 8 * 25 + 8 * 49]]) { assert.equal(cleanLogo(file(deflateSync(Buffer.alloc(size)), options)).width, 16, JSON.stringify(options)); refused(file(deflateSync(Buffer.alloc(size + 1)), options), 'damaged', JSON.stringify(options)); }
});

test('WebP transparency that is not compressed has exactly one byte for each pixel', () => {
  const lossy = cleanLogo(fixtures.webpAlpha).bytes, start = lossy.indexOf('ALPH'), next = start + 8 + lossy.readUInt32LE(start + 4) + (lossy.readUInt32LE(start + 4) % 2), { width, height } = cleanLogo(fixtures.webpAlpha);
  const file = alpha => { const head = Buffer.alloc(8); head.write('ALPH'); head.writeUInt32LE(alpha.length, 4); const bytes = Buffer.concat([lossy.subarray(0, start), head, alpha, Buffer.alloc(alpha.length % 2), lossy.subarray(next)]); bytes.writeUInt32LE(bytes.length - 8, 4); return bytes; };
  assert.equal(cleanLogo(file(Buffer.alloc(1 + width * height))).width, width);
  refused(file(Buffer.concat([Buffer.alloc(1 + width * height), Buffer.from('FIXTURE-SECRET')])), 'damaged', 'text after the transparency'); refused(file(Buffer.alloc(width * height)), 'damaged', 'a byte too few');
  refused(file(Buffer.concat([Buffer.from([2]), Buffer.alloc(width * height)])), 'damaged', 'an unknown compression');
});

test('a file with another type under a picture name is refused', () => {
  for (const value of [undefined, {}, 'text', ['a'], { length: 5 }]) refused(value, 'type', 'not a file');
  for (const [name, body] of Object.entries({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>evil()</script></svg>', html: '<!doctype html><script>evil()</script>', gif: 'GIF89a' + '\0'.repeat(40), pdf: '%PDF-1.7 fixture', bmp: 'BM' + '\0'.repeat(60), empty: '', short: '\x89PNG', riff: 'RIFF\x10\0\0\0WAVEfmt ', ico: '\0\0\x01\0' })) refused(Buffer.from(body, 'latin1'), 'type', name);
});

test('a JPEG keeps its picture and loses location, thumbnail, comment and author', () => {
  const plain = cleanLogo(fixtures.jpeg), logo = cleanLogo(fixtures.jpegMetadata);
  assert.ok(['FIXTURE-AUTHOR', 'FIXTURE-CAMERA', 'FIXTURE-COMMENT', 'FIXTURE-XMP', 'Exif'].every(text => fixtures.jpegMetadata.includes(text) && !logo.bytes.includes(text)));
  assert.deepEqual(logo.bytes, plain.bytes, 'the same picture data as the file that never had metadata');
  assert.deepEqual([...new Set(markers(logo.bytes))].filter(marker => (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe), []);
  const inside = Buffer.concat([Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0', 'latin1'), fixtures.jpeg]), size = Buffer.from([0xff, 0xe1, (inside.length + 2) >> 8, (inside.length + 2) & 255]);
  assert.deepEqual(cleanLogo(Buffer.concat([fixtures.jpeg.subarray(0, 2), size, inside, fixtures.jpeg.subarray(2)])).bytes, plain.bytes, 'the small picture inside the metadata is gone');
  const hidden = Buffer.concat([fixtures.jpeg, fixtures.jpegMetadata, Buffer.from('<?php evil(); ?>')]);
  assert.deepEqual(cleanLogo(hidden).bytes, plain.bytes, 'a second picture and a script after the end are not copied');
  for (const name of ['jpegProgressive', 'jpegGray']) assert.deepEqual([cleanLogo(fixtures[name]).width, cleanLogo(fixtures[name]).height], [24, 16]);
});

test('the Adobe color marker survives, rebuilt without its extra bytes', () => {
  const adobe = Buffer.concat([Buffer.from([0xff, 0xee, 0, 20]), Buffer.from('Adobe'), Buffer.from([0, 100, 0x80, 0, 0, 0, 1]), Buffer.from('HIDDEN')]);
  const logo = cleanLogo(Buffer.concat([fixtures.jpeg.subarray(0, 2), adobe, fixtures.jpeg.subarray(2)]));
  assert.ok(logo.bytes.includes(Buffer.from('ffee000e41646f626500640000000001', 'hex')) && !logo.bytes.includes('HIDDEN'));
  assert.deepEqual(cleanLogo(logo.bytes).bytes, logo.bytes);
});

test('unsupported, sideways and damaged JPEG files are refused', () => {
  const good = fixtures.jpeg, frame = good.indexOf(Buffer.from([0xff, 0xc0])), scan = good.indexOf(Buffer.from([0xff, 0xda])), quant = good.indexOf(Buffer.from([0xff, 0xdb])), huffman = good.indexOf(Buffer.from([0xff, 0xc4]));
  refused(fixtures.jpegSideways, 'sideways', 'sideways'); refused(fixtures.jpegCmyk, 'jpeg', 'CMYK');
  refused(splice(good, frame + 4, 12), 'jpeg', '12 bit');
  for (const marker of [0xc3, 0xc5, 0xc9, 0xcc, 0xdc]) refused(splice(good, frame + 1, marker), 'jpeg', 'type ' + marker.toString(16));
  refused(good.subarray(0, good.length - 2), 'damaged', 'cut short'); refused(good.subarray(0, frame + 6), 'damaged', 'cut inside the header');
  refused(splice(good, frame + 5, 0xff, 0xff, 0xff, 0xff), 'side', '65535 x 65535'); refused(splice(good, frame + 5, 0, 0), 'side', 'no height');
  refused(splice(good, quant + 2, 0, 66), 'damaged', 'a short table'); refused(splice(good, quant + 4, 0x2f), 'damaged', 'a table with a wrong number');
  refused(splice(good, huffman + 5, 255), 'damaged', 'a code table longer than its part');
  refused(splice(good, quant + 2, 0xff, 0xff), 'damaged', 'a part longer than the file'); refused(splice(good, quant + 2, 0, 0), 'damaged', 'a part without a length');
  refused(Buffer.concat([good.subarray(0, frame), good.subarray(scan)]), 'damaged', 'no frame'); refused(Buffer.concat([good.subarray(0, scan), good.subarray(-2)]), 'damaged', 'no scan');
  refused(Buffer.concat([good.subarray(0, scan), good.subarray(frame, scan), good.subarray(scan)]), 'damaged', 'two frames');
  const one = good.subarray(scan, good.length - 2), repeated = count => Buffer.concat([good.subarray(0, scan), ...Array(count).fill(one), good.subarray(-2)]);
  assert.equal(cleanLogo(repeated(20)).width, 24); refused(repeated(21), 'damaged', '21 scans');
});

test('a WebP keeps its picture, gets a new header and loses location and XMP', () => {
  const plain = cleanLogo(fixtures.webpAlpha), logo = cleanLogo(fixtures.webpMetadata);
  assert.ok(['FIXTURE-AUTHOR', 'FIXTURE-XMP', 'EXIF', 'XMP '].every(text => fixtures.webpMetadata.includes(text) && !logo.bytes.includes(text)));
  assert.deepEqual(logo.bytes, plain.bytes);
  assert.equal(logo.bytes.readUInt32LE(4), logo.bytes.length - 8);
  for (const name of ['webpLossy', 'webpLossless']) assert.deepEqual(cleanLogo(Buffer.concat([fixtures[name], Buffer.from('<script>')])).bytes, fixtures[name], name + ': data after the end is not copied');
});

test('animated, sideways and damaged WebP files are refused', () => {
  const alpha = fixtures.webpAlpha, lossy = fixtures.webpLossy, lossless = fixtures.webpLossless;
  refused(fixtures.webpAnimated, 'animated', 'animated'); refused(splice(alpha, 20, 0x12), 'animated', 'the animation flag alone'); refused(fixtures.webpSideways, 'sideways', 'sideways');
  refused(splice(alpha, 24, 24), 'damaged', 'header size different from the picture'); refused(splice(alpha, 24, 0xff, 0xff, 0xff), 'side', 'a huge header');
  refused(splice(lossy, 26, 0xff, 0x3f), 'side', 'a huge picture'); refused(splice(lossy, 23, 0), 'damaged', 'no start code'); refused(splice(lossy, 20, lossy[20] | 1), 'damaged', 'not a whole picture');
  refused(splice(lossless, 20, 0), 'damaged', 'no lossless mark'); refused(splice(lossless, 24, lossless[24] | 0xe0), 'damaged', 'unknown lossless version');
  refused(lossy.subarray(0, lossy.length - 10), 'damaged', 'cut short'); refused(splice(lossy, 16, 0xff, 0xff, 0xff, 0xff), 'damaged', 'a part longer than the file'); refused(splice(lossy, 4, 0xff, 0xff, 0xff, 0xff), 'damaged', 'a file longer than itself');
  refused(splice(lossy, 12, 0x4a, 0x55, 0x4e, 0x4b), 'damaged', 'no picture'); refused(lossy.subarray(0, 12), 'damaged', 'only a start');
  const twice = Buffer.concat([lossy, lossy.subarray(12)]); twice.writeUInt32LE(twice.length - 8, 4); refused(twice, 'damaged', 'two pictures');
});

const usable = { png: png({ before: [chunk('tEXt', Buffer.from('x'))] }), ...Object.fromEntries(['jpeg', 'jpegMetadata', 'jpegProgressive', 'jpegGray', 'webpLossy', 'webpLossless', 'webpAlpha', 'webpMetadata', 'pngAnimated'].map(name => [name, fixtures[name]])) };
test('cleaning twice gives the same bytes and never a larger file', () => {
  for (const [name, bytes] of Object.entries(usable)) { const once = cleanLogo(bytes), twice = cleanLogo(once.bytes); assert.deepEqual(twice.bytes, once.bytes, name); assert.equal(twice.sha256, once.sha256); assert.ok(once.bytes.length <= bytes.length, name); }
});

test('randomly damaged files are cleaned or refused, nothing else', () => {
  let seed = 20261223;
  const random = max => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * max); };
  let refusals = 0, runs = 0;
  for (const [name, bytes] of Object.entries(usable)) for (let round = 0; round < 1500; round++) {
    let damaged = Buffer.from(bytes);
    for (let change = 0; change <= random(4); change++) damaged[random(damaged.length)] = random(256);
    if (random(4) === 0) damaged = damaged.subarray(0, random(damaged.length));
    runs++;
    try { const logo = cleanLogo(damaged); assert.deepEqual(cleanLogo(logo.bytes).bytes, logo.bytes, name); assert.ok(logo.width <= 1200 && logo.height <= 1200); }
    catch (error) { if (!(error instanceof LogoRefused)) throw error; refusals++; }
  }
  assert.ok(refusals > runs / 10 && refusals < runs, `${refusals} of ${runs}`);
});
