import test from 'node:test';
import assert from 'node:assert/strict';
import { linesOf, countLine, noticeOf, orderNotes, removedLine, unsureLine, failureOf, lasted } from '../web/map/down/down-model.js';

const now = Date.parse('2026-06-15T12:00:00.000Z'), ago = hours => new Date(now - hours * 3600_000).toISOString();
const row = (result, reason, extra = {}) => ({ result, reason, risks: [], backup: { capturedAt: ago(4), places: [{ name: 'Main S3' }] }, test: { at: ago(72) }, recovery: null, ...extra });
const risk = (code, name) => linesOf(row('atRisk', 'kept', { risks: [{ code, name }] }), { now })[1];

test('every reason has its own sentence', () => {
  const only = (reason, options) => linesOf(row('unknown', reason), { now, ...options });
  assert.deepEqual(only('never'), ['Never backed up.']);
  assert.deepEqual(only('all_gone'), ['Every backup is on this machine.']);
  assert.deepEqual(only('none_usable'), ['No backup that DockNest can restore.']);
  assert.deepEqual(only('none_left'), ['The app is not affected, but no backup would be left.']);
  assert.deepEqual(only('kit'), ['Opening this backup needs a recovery kit, and DockNest knows of none outside this machine.']);
  assert.deepEqual(only('kit_admin'), ['This depends on the recovery kit. Ask an administrator.']);
});

test('an unknown place says how to find out, once', () => {
  const only = options => linesOf(row('unknown', 'place'), { now, ...options });
  assert.deepEqual(only(), ['DockNest cannot tell whether Main S3 is on this machine.', 'Scan your servers, then check again.']);
  assert.deepEqual(only({ storage: true }), ['DockNest cannot tell whether Main S3 is separate.', 'Scan your servers, then check again.']);
  assert.deepEqual(only({ admin: false }).slice(1), ['Ask an administrator to scan your servers, then check again.']);
  assert.equal(only({ scanShown: true }).length, 1);
  assert.equal(linesOf(row('unknown', 'place', { backup: { capturedAt: ago(4), places: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] } }), { now })[0], 'DockNest cannot tell whether A, B and C are on this machine.');
});

test('a backup that needs a check never reads as damaged', () => {
  for (const admin of [true, false]) {
    const text = linesOf(row('unknown', 'unchecked'), { admin, now }).join(' ');
    assert.match(text, /^DockNest could not check the backup on Main S3\. .*storage check/);
    assert.doesNotMatch(text, /damaged|lost|safe/);
  }
});

test('recoverable and at risk name the backup, its place and each risk', () => {
  assert.deepEqual(linesOf(row('recoverable', 'kept'), { now }), ['Backed up 4 hours ago. Kept on Main S3. Restore tested 3 days ago.']);
  assert.deepEqual(linesOf(row('recoverable', 'kept', { recovery: { stale: true } }), { now }), ['Backed up 4 hours ago. Kept on Main S3. Restore tested 3 days ago, not recent.']);
  assert.deepEqual(linesOf(row('recoverable', 'kept'), { storage: true, now }), ['Another backup is on Main S3, from 4 hours ago.']);
  assert.equal(risk('never_tested'), 'Restore never tested.');
  assert.equal(risk('test_failed'), 'The last restore test failed.');
  assert.equal(risk('old'), 'This backup is 4 hours old.');
  assert.equal(risk('key_missing'), 'An encryption key of this app is not in its last backup.');
  assert.equal(risk('unowned', 'redis-cache'), 'Uses redis-cache, which no app backs up.');
  assert.equal(risk('sign_in', 'Drive'), 'Drive needs sign-in.');
  assert.equal(risk('away', 'NAS'), 'The last test of NAS failed.');
  assert.equal(risk('same_machine'), 'The other backup is on the same machine.');
  assert.equal(risk('moving'), 'This app is being moved.');
  assert.equal(risk('kit_unchecked'), 'The recovery kit is not checked.');
  assert.equal(risk('kit_admin'), 'This depends on the recovery kit. Ask an administrator.');
});

test('counts, ages and notes read as plain sentences', () => {
  const counts = { recoverable: 2, atRisk: 1, lost: 0, unknown: 3 };
  assert.equal(countLine(counts, false), '2 recoverable, 1 at risk, 0 lost, 3 unknown');
  assert.equal(countLine(counts, true), '2 recoverable, 1 at risk, 3 unknown');
  assert.deepEqual([0, 1, 47, 49].map(hours => lasted(ago(hours), now)), ['1 hour', '1 hour', '47 hours', '2 days']);
  assert.deepEqual([removedLine(0), removedLine(1), removedLine(2)], ['', ' 1 removed app is not listed.', ' 2 removed apps are not listed.']);
  assert.deepEqual([unsureLine(1), unsureLine(2)], ['1 app on other servers may also keep its backups on this machine.', '2 apps on other servers may also keep their backups on this machine.']);
  assert.deepEqual([orderNotes('ok', true).length, orderNotes('partial', true)[1]], [1, 'This order may be incomplete.']);
  for (const links of ['never', 'damaged']) assert.match(orderNotes(links, false)[0], /not known\. Ask an administrator to scan this server\.$/);
});

test('the notice appears only when there is something to say', () => {
  assert.equal(noticeOf({ dockNest: 'elsewhere', main: null }), null);
  assert.equal(noticeOf({ dockNest: null, main: null }), null);
  assert.match(noticeOf({ dockNest: 'here' }).lines[0], /cannot see whether you saved them elsewhere/);
  assert.equal(noticeOf({ dockNest: 'unknown' }).lines[1], 'Scan your servers, then check again.');
  assert.equal(noticeOf({ main: 'default' }).title, 'This is your main destination');
  assert.equal(noticeOf({ main: 'chosen' }).title, 'This is the main destination of some apps');
});

test('a failure never shows what the server said', () => {
  assert.deepEqual(failureOf({ status: 404, message: 'x' }), { title: 'This was removed.', again: false });
  assert.deepEqual(failureOf({ status: 429, message: 'x' }), { title: 'Too many checks. Try again in a minute.', again: true });
  assert.deepEqual(failureOf(new Error('x')), { title: 'This could not be checked.', again: true });
});
