import { createHash } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';

export const LOGO_LIMITS = Object.freeze({ bytes: 102_400, side: { min: 16, max: 1200 }, scans: 20 });
export const PICTURE_SIDE = 1920;
export const LOGO_MESSAGES = Object.freeze({
  type: 'Use a PNG, JPEG or WebP picture.',
  bytes: 'The logo is larger than 100 KB.',
  side: 'The logo must be between 16 and 1200 pixels on each side.',
  sideways: 'This picture is stored sideways. Open it, save a new copy, and add that.',
  animated: 'Animated pictures are not supported.',
  jpeg: 'This JPEG type is not supported. Save it as PNG.',
  damaged: 'The picture is damaged or cut short.',
});
export const PICTURE_MESSAGES = Object.freeze({ ...LOGO_MESSAGES, bytes: 'The picture is larger than 100 KB.', side: `The picture must be between 16 and ${PICTURE_SIDE} pixels on each side.` });
export class LogoRefused extends Error {
  constructor(reason, messages = LOGO_MESSAGES) { super(messages[reason]); this.reason = reason; this.status = reason === 'bytes' ? 413 : 400; }
}
const refuse = reason => { throw new LogoRefused(reason); };
const need = (condition, reason = 'damaged') => { if (!condition) refuse(reason); };
const checkSides = (width, height, max) => need([width, height].every(side => side >= LOGO_LIMITS.side.min && side <= max), 'side');

function isSideways(tiff) {
  const order = tiff.toString('latin1', 0, 2);
  if (tiff.length < 14 || !['II', 'MM'].includes(order)) return false;
  const short = at => (order === 'II' ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at)), long = at => (order === 'II' ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const directory = long(4);
  if (short(2) !== 42 || directory + 2 > tiff.length) return false;
  for (let entry = directory + 2, left = short(directory); left > 0 && entry + 12 <= tiff.length; entry += 12, left--) {
    if (short(entry) === 0x0112) return short(entry + 8) >= 2 && short(entry + 8) <= 8;
  }
  return false;
}

const PNG_START = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_DEPTHS = Object.freeze({ 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] });
const PNG_CHANNELS = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 });
const WHOLE = [[0, 0, 1, 1]], ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
function isWholePicture({ width, height, depth, color, interlaced }, data) {
  const expected = (interlaced ? ADAM7 : WHOLE).reduce((sum, [left, top, across, down]) => sum + Math.ceil((height - top) / down) * (1 + Math.ceil(Math.ceil((width - left) / across) * depth * PNG_CHANNELS[color] / 8)), 0);
  try { const { buffer, engine } = inflateSync(data, { maxOutputLength: expected, info: true }); return buffer.length === expected && engine.bytesWritten === data.length; } catch { return false; }
}
function cleanPng(input, max) {
  const kept = [PNG_START], picture = [];
  let at = 8, header = null, colors = 0, transparent = false, data = 'before';
  for (;;) {
    need(at + 12 <= input.length);
    const size = input.readUInt32BE(at), type = input.toString('latin1', at + 4, at + 8), end = at + 12 + size;
    need(end <= input.length && /^[A-Za-z]{4}$/.test(type) && (header || type === 'IHDR'));
    const chunk = input.subarray(at, end), body = input.subarray(at + 8, end - 4);
    if (type === 'eXIf' && isSideways(body)) refuse('sideways');
    if (/^[A-Z]/.test(type) || type === 'tRNS') {
      need(crc32(input.subarray(at + 4, end - 4)) === input.readUInt32BE(end - 4));
      if (type === 'IHDR') {
        need(!header && size === 13);
        header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlaced: body[12] === 1 };
        checkSides(header.width, header.height, max);
        need(PNG_DEPTHS[header.color]?.includes(header.depth) && body[10] === 0 && body[11] === 0 && body[12] <= 1);
      } else if (type === 'PLTE') {
        need(!colors && !transparent && data === 'before' && ![0, 4].includes(header.color) && size > 0 && size % 3 === 0 && size <= 768);
        colors = size / 3;
        need(header.color !== 3 || colors <= 2 ** header.depth);
      } else if (type === 'tRNS') {
        need(!transparent && data === 'before' && (header.color === 3 ? size > 0 && size <= colors : size === { 0: 2, 2: 6 }[header.color]));
        transparent = true;
      } else if (type === 'IDAT') {
        need(data !== 'after' && (header.color !== 3 || colors));
        data = 'inside'; picture.push(body);
      } else need(type === 'IEND' && size === 0 && isWholePicture(header, Buffer.concat(picture)));
      kept.push(chunk);
      if (type === 'IEND') return { type: 'image/png', width: header.width, height: header.height, bytes: Buffer.concat(kept) };
    }
    if (type !== 'IDAT' && data === 'inside') data = 'after';
    at = end;
  }
}

const JFIF = Buffer.from('ffe000104a46494600010100000100010000', 'hex');
const adobeMarker = transform => Buffer.from([0xff, 0xee, 0, 14, ...Buffer.from('Adobe'), 0, 100, 0, 0, 0, 0, transform]);
function quantTablesFit(body) {
  let at = 0;
  while (at < body.length) { const precision = body[at] >> 4; need(precision <= 1 && (body[at] & 15) <= 3); at += 1 + 64 * (precision + 1); }
  return at === body.length && at > 0;
}
function huffmanTablesFit(body) {
  let at = 0;
  while (at < body.length) {
    need(at + 17 <= body.length && body[at] >> 4 <= 1 && (body[at] & 15) <= 3);
    const codes = body.subarray(at + 1, at + 17).reduce((sum, count) => sum + count, 0);
    need(codes <= 256);
    at += 17 + codes;
  }
  return at === body.length && at > 0;
}
function scanEnd(input, start) {
  for (let at = start; at + 1 < input.length; at++) {
    if (input[at] !== 0xff) continue;
    const next = input[at + 1];
    if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at++;
    else return at;
  }
  return refuse('damaged');
}
function cleanJpeg(input, max) {
  const parts = [];
  let at = 2, frame = null, scans = 0, jfif = false, adobe = null;
  for (;;) {
    need(input[at] === 0xff);
    while (input[at + 1] === 0xff) at++;
    const marker = input[at + 1];
    if (marker === 0xd9) {
      need(frame && scans);
      return { type: 'image/jpeg', width: frame.width, height: frame.height, bytes: Buffer.concat([input.subarray(0, 2), ...(jfif ? [JFIF] : []), ...(adobe === null ? [] : [adobeMarker(adobe)]), ...parts, Buffer.from([0xff, 0xd9])]) };
    }
    need(at + 4 <= input.length && marker >= 0xc0 && !(marker >= 0xd0 && marker <= 0xd8));
    const size = input.readUInt16BE(at + 2), end = at + 2 + size;
    need(size >= 2 && end <= input.length);
    const segment = input.subarray(at, end), body = input.subarray(at + 4, end);
    at = end;
    if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe0 && body.toString('latin1', 0, 5) === 'JFIF\0') jfif = true;
      if (marker === 0xe1 && body.toString('latin1', 0, 6) === 'Exif\0\0' && isSideways(body.subarray(6))) refuse('sideways');
      if (marker === 0xee && body.toString('latin1', 0, 5) === 'Adobe') { need(body.length >= 12 && body[11] <= 2); adobe = body[11]; }
    } else if (marker === 0xdb) { need(quantTablesFit(body)); parts.push(segment); }
    else if (marker === 0xc4) { need(huffmanTablesFit(body)); parts.push(segment); }
    else if (marker === 0xdd) { need(size === 4); parts.push(segment); }
    else if (marker <= 0xc2) {
      need(!frame && size >= 11 && size === 8 + 3 * body[5]);
      need(body[0] === 8 && [1, 3].includes(body[5]), 'jpeg');
      frame = { height: body.readUInt16BE(1), width: body.readUInt16BE(3), parts: body[5] };
      checkSides(frame.width, frame.height, max);
      for (let part = 0; part < frame.parts; part++) { const sampling = body[7 + part * 3]; need([sampling >> 4, sampling & 15].every(value => value >= 1 && value <= 4) && body[8 + part * 3] <= 3); }
      parts.push(segment);
    } else if (marker === 0xda) {
      need(frame && body[0] >= 1 && body[0] <= frame.parts && size === 6 + 2 * body[0] && ++scans <= LOGO_LIMITS.scans);
      at = scanEnd(input, end);
      need(at > end);
      parts.push(segment, input.subarray(end, at));
    } else if (marker < 0xf0) refuse('jpeg');
  }
}

const webpChunk = (type, body) => { const head = Buffer.alloc(8); head.write(type, 0, 'latin1'); head.writeUInt32LE(body.length, 4); return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]); };
function webpPicture(type, body) {
  if (type === 'VP8L') {
    need(body.length > 5 && body[0] === 0x2f);
    const bits = body.readUInt32LE(1);
    need(bits >>> 29 === 0);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  need(body.length > 10 && (body[0] & 1) === 0 && body.readUIntBE(3, 3) === 0x9d012a && body.readUIntLE(0, 3) >>> 5 <= body.length - 10);
  return { width: body.readUInt16LE(6) & 0x3fff, height: body.readUInt16LE(8) & 0x3fff };
}
function cleanWebp(input, max) {
  const end = input.readUInt32LE(4) + 8;
  need(end >= 20 && end <= input.length);
  let at = 12, canvas = null, alpha = null, picture = null;
  while (at < end) {
    need(at + 8 <= end);
    const type = input.toString('latin1', at, at + 4), size = input.readUInt32LE(at + 4), body = input.subarray(at + 8, at + 8 + size);
    need(at + 8 + size <= end);
    if (type === 'ANIM' || type === 'ANMF') refuse('animated');
    if (type === 'EXIF' && isSideways(body.toString('latin1', 0, 6) === 'Exif\0\0' ? body.subarray(6) : body)) refuse('sideways');
    if (type === 'VP8X') {
      need(at === 12 && size === 10);
      if (body[0] & 2) refuse('animated');
      canvas = { width: body.readUIntLE(4, 3) + 1, height: body.readUIntLE(7, 3) + 1 };
      checkSides(canvas.width, canvas.height, max);
    }
    if (type === 'ALPH') { need(canvas && !alpha && !picture && size > 1); alpha = body; }
    if (type === 'VP8 ' || type === 'VP8L') { need(!picture); picture = { type, body, ...webpPicture(type, body) }; }
    at += 8 + size + (size % 2);
  }
  need(picture);
  checkSides(picture.width, picture.height, max);
  if (alpha) need((alpha[0] & 3) === 1 || ((alpha[0] & 3) === 0 && alpha.length === 1 + picture.width * picture.height));
  need(!canvas || (canvas.width === picture.width && canvas.height === picture.height));
  const chunks = [webpChunk(picture.type, picture.body)];
  if (alpha && picture.type === 'VP8 ') {
    const header = Buffer.alloc(10);
    header[0] = 0x10; header.writeUIntLE(picture.width - 1, 4, 3); header.writeUIntLE(picture.height - 1, 7, 3);
    chunks.unshift(webpChunk('VP8X', header), webpChunk('ALPH', alpha));
  }
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]), head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length, 4);
  return { type: 'image/webp', width: picture.width, height: picture.height, bytes: Buffer.concat([head, body]) };
}

function cleanerFor(input) {
  if (input.subarray(0, 8).equals(PNG_START)) return cleanPng;
  if (input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) return cleanJpeg;
  if (input.length >= 12 && input.toString('latin1', 0, 4) === 'RIFF' && input.toString('latin1', 8, 12) === 'WEBP') return cleanWebp;
  return refuse('type');
}
function clean(input, max) {
  need(Buffer.isBuffer(input), 'type');
  const file = Buffer.from(input);
  need(file.length <= LOGO_LIMITS.bytes, 'bytes');
  const logo = cleanerFor(file)(file, max);
  need(logo.bytes.length <= LOGO_LIMITS.bytes, 'bytes');
  return { ...logo, sha256: createHash('sha256').update(logo.bytes).digest('hex') };
}
export const cleanLogo = input => clean(input, LOGO_LIMITS.side.max);
export function cleanPicture(input) {
  try { return clean(input, PICTURE_SIDE); } catch (error) { throw error instanceof LogoRefused ? new LogoRefused(error.reason, PICTURE_MESSAGES) : error; }
}
