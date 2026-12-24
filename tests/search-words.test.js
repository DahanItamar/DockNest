import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatDate } from '../web/date-format.js';
import { findBackups, searchWords, shownDates, tooManySearchWords } from '../shared/search-words.js';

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
test('an app or a name that is missing does not stop the list', () => {
  const damaged = { backups, apps: [null, { id: 'app-one' }, apps[1]] }, ids = query => findBackups(damaged, query).map(backup => backup.id);
  assert.deepEqual(ids(''), ['first', 'second', 'third']);
  assert.deepEqual(ids('notes'), ['third']);
  assert.deepEqual(ids('first'), ['first']);
  assert.equal(findBackups({ backups }, ''), backups);
});
test('a date is found the way the page shows it, in the time zone of the browser', () => {
  assert.deepEqual(found('photos 12/2026'), ['first']);
  const near = [{ id: 'late', siteId: 'app-one', capturedAt: '2026-12-23T23:30:00.000Z' }], search = (query, zone) => findBackups({ backups: near, apps }, query, zone).length;
  assert.deepEqual([search('24/12/2026', 'Europe/Berlin'), search('23/12/2026', 'Europe/Berlin'), search('23/12/2026', 'UTC'), search('2026-12-23', 'Europe/Berlin')], [1, 0, 1, 1]);
  assert.equal(shownDates()(near[0].capturedAt), formatDate(near[0].capturedAt, { dateOnly: true }));
  assert.equal(shownDates('Not/AZone')(near[0].capturedAt), '23/12/2026');
  assert.equal(shownDates()('no date'), '');
});
test('more than eight different words are named as too many', () => {
  assert.equal(tooManySearchWords(searchWords('a b c d e f g h A')), false);
  assert.equal(tooManySearchWords(searchWords('a b c d e f g h i')), true);
});
test('the Backups page uses the shared word rule', async () => {
  const page = await readFile(new URL('../web/main.jsx', import.meta.url), 'utf8');
  assert.match(page, /const listBackups=\(\)=>findBackups\(/);
});
