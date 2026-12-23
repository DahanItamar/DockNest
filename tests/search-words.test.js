import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findBackups, searchWords, tooManySearchWords } from '../shared/search-words.js';

const apps = [{ id: 'app-one', name: 'Photos' }, { id: 'app-two', name: 'Notes' }];
const backups = [{ id: 'first', siteId: 'app-one', capturedAt: '2026-12-01T02:00:00.000Z' }, { id: 'second', siteId: 'app-one', capturedAt: '2026-11-01T02:00:00.000Z' }, { id: 'third', siteId: 'app-two', capturedAt: '2026-12-02T02:00:00.000Z' }];
const found = query => findBackups({ backups, apps }, query).map(backup => backup.id);

test('the browser matches each word on its own, in any order, like the server', () => {
  assert.deepEqual(found('photos 2026-12'), ['first']);
  assert.deepEqual(found(' 2026-12   PHOTOS '), ['first']);
  assert.deepEqual(found('photos notes'), []);
  assert.deepEqual(found('third'), ['third']);
  assert.deepEqual(found('  '), ['first', 'second', 'third']);
});
test('more than eight different words are named as too many', () => {
  assert.equal(tooManySearchWords(searchWords('a b c d e f g h A')), false);
  assert.equal(tooManySearchWords(searchWords('a b c d e f g h i')), true);
});
test('the Backups page uses the shared word rule', async () => {
  const page = await readFile(new URL('../web/main.jsx', import.meta.url), 'utf8');
  assert.match(page, /const listBackups=\(\)=>findBackups\(/);
});
