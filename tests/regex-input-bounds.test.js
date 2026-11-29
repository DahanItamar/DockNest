// Long request values handled in linear time (CodeQL js/polynomial-redos): each input below held the event loop for
// seconds or more with the regular expression it replaced. The bound is generous; a regression is orders of magnitude slower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { trimTrailing } from '../shared/trim.js';
import { parseToken } from '../src/storage/rclone-input.js';
import { inlineSecretKeys } from '../src/site-edits/diff.js';
import { resolve as folderResolve } from '../src/storage/folder.js';
import { resolve as rcloneResolve } from '../src/storage/rclone.js';

const quick = (fn, ms = 1000) => { const start = performance.now(); const result = fn(); assert.ok(performance.now() - start < ms, `took ${Math.round(performance.now() - start)} ms`); return result; };
const run = (character, size = 128 * 1024) => character.repeat(size);

test('trimTrailing drops only the trailing run, in linear time', () => {
  assert.equal(trimTrailing('/srv/backups///', '/'), '/srv/backups');
  assert.equal(trimTrailing('abc', '/'), 'abc');
  assert.equal(trimTrailing('///', '/'), '');
  assert.equal(trimTrailing('', '='), '');
  assert.equal(trimTrailing('AB==', '='), 'AB');
  quick(() => trimTrailing('/a' + run('/') + 'b', '/'));
});

test('a storage root with a long run of slashes is checked quickly', () => {
  const root = '/a' + run('/') + 'b';
  quick(() => assert.throws(() => folderResolve({ root }, '/elsewhere/x'), /outside managed folder storage/));
  quick(() => assert.throws(() => rcloneResolve({ root }, '/elsewhere/x'), /outside managed cloud storage/));
});

test('a pasted rclone token block with a long run of spaces is refused quickly', () => {
  quick(() => assert.throws(() => parseToken('--->' + run(' ', 20000) + 'x'), /not the token JSON/));
  assert.deepEqual(Object.keys(parseToken('Paste the following into your remote machine --->\n{"access_token":"a","token_type":"Bearer","refresh_token":"r","expiry":"2026-01-01T00:00:00Z"}\n<---End paste')).sort(), ['access_token', 'expiry', 'refresh_token', 'token_type']);
});

test('inline secrets in a Compose file with a long line of spaces are found quickly', () => {
  assert.deepEqual(quick(() => inlineSecretKeys(run(' ', 256 * 1024) + '\n  - DB_PASSWORD=hunter2\n')), ['DB_PASSWORD']);
  assert.deepEqual(inlineSecretKeys('    API_KEY: "abc"\n  - "TOKEN"= x\nNAME: x\nPASSWORD: ${PASS}'), ['API_KEY', 'TOKEN']);
});
