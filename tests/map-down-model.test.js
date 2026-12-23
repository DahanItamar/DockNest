import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { RESTORE_REFUSALS } from '../src/restore-outcome.js';
import { linesOf, countLine, noticeOf, orderNotes, removedLine, unsureLine, failureOf, lasted } from '../web/map/down/down-model.js';

const now = Date.parse('2026-06-15T12:00:00.000Z'), ago = hours => new Date(now - hours * 3600_000).toISOString();
const row = (result, reason, extra = {}) => ({ result, reason, risks: [], backup: { capturedAt: ago(4), places: [{ name: 'Main S3' }] }, test: { at: ago(72) }, recovery: null, ...extra });
const risk = (code, name) => linesOf(row('atRisk', 'kept', { risks: [{ code, name }] }), { now })[1];

test('every reason has its own sentence', () => {
  const only = (reason, options) => linesOf(row('unknown', reason), { now, ...options });
  assert.deepEqual(only('never'), ['Never backed up.']);
  assert.deepEqual(only('all_gone'), ['Every backup is on this machine.']);
  assert.deepEqual(only('part_gone'), ['Every backup that DockNest can restore needs a file on this machine.']);
  assert.deepEqual(only('none_usable'), ['No backup that DockNest can restore.']);
  assert.deepEqual(only('none_left'), ['The app is not affected, but no backup would be left.']);
  assert.deepEqual(only('kit'), ['Opening this backup needs a recovery kit, and DockNest knows of none outside this machine.', 'Save a new kit to storage outside this machine on the Self Backup page, then check again.']);
  assert.deepEqual(linesOf(row('unknown', 'place', { why: 'admin', risks: [{ code: 'locked' }] }), { now }).slice(1), ['Ask an administrator which machine holds Main S3.', 'This app needs recovery first. DockNest cannot restore it until you review the recovery.']);
  assert.deepEqual(only('unrecorded'), ['DockNest does not know yet whether it can restore this backup automatically. The next backup records it.']);
  assert.deepEqual(only('kit_admin'), ['This depends on the recovery kit. Ask an administrator.']);
});

test('an unknown place says how to find out, once', () => {
  const only = options => linesOf(row('unknown', 'place', { why: 'scan' }), { now, ...options });
  assert.deepEqual(only(), ['DockNest cannot tell whether Main S3 is on this machine.', 'Scan your servers, then check again.']);
  assert.deepEqual(only({ storage: true }), ['DockNest cannot tell whether Main S3 is separate.', 'Scan your servers, then check again.']);
  assert.deepEqual(only({ admin: false }).slice(1), ['Ask an administrator to scan your servers, then check again.']);
  assert.equal(only({ scanShown: true }).length, 1);
  assert.equal(linesOf(row('unknown', 'place', { why: 'scan', backup: { capturedAt: ago(4), places: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] } }), { now })[0], 'DockNest cannot tell whether A, B and C are on this machine.');
});

test('each reason for an unknown place has its own step, and never a scan that would not help', () => {
  const step = why => linesOf(row('unknown', 'place', { why }), { now, scanShown: true });
  const expected = {
    lookup: 'The address of Main S3 could not be found. Test it on the Storage page, then check again.',
    dock: 'Main S3 is a folder on the machine of DockNest. Check by hand which machine that is.',
    mount: 'The folder of Main S3 may be a network share. Check by hand which machine holds it.',
    network: 'Main S3 is not on a server that DockNest knows. Add it as a server with the same address as the storage and scan it, or check by hand which machine holds it.',
    proxy: 'Main S3 is behind Cloudflare, which hides its machine. Check by hand which machine holds it.',
    relay: 'Main S3 is reached through another server that may only pass it on. Check by hand which machine holds it.',
    origin: 'The machine of the storage you opened is not known. Check by hand whether it also holds Main S3.',
    compare: 'The addresses are not enough to tell. Check by hand which machine holds Main S3.',
    copies: 'Two entries share one SSH key, so they may be one machine. Check by hand which machine holds Main S3.',
    admin: 'Ask an administrator which machine holds Main S3.',
  };
  for (const [why, text] of Object.entries(expected)) assert.deepEqual(step(why), ['DockNest cannot tell whether Main S3 is on this machine.', text], why);
  assert.deepEqual(step('hidden'), ['DockNest cannot tell whether this backup is still on Main S3.', 'The sign-in app of Main S3 changed after this backup. Check by hand that the file is there.']);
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
  assert.equal(risk('locked_lost'), 'This app needs recovery first, and that needs the server that is down. If the server is gone for good, open Backups and choose Restore to another server in the menu of a backup.');
  assert.equal(linesOf(row('atRisk', 'kept', { risks: [{ code: 'locked_lost' }] }), { now, admin: false })[1], 'This app needs recovery first, and that needs the server that is down. If the server is gone for good, ask an administrator to restore it to another server.');
  assert.equal(linesOf(row('unknown', 'unrecorded', { risks: [{ code: 'locked_lost' }] }), { now, admin: false })[1], 'This app needs recovery first, and that needs the server that is down. If the server is gone for good, ask an administrator to restore it to another server.');
  assert.equal(risk('stuck_lost'), 'This app needs recovery first, and that needs the server that is down. Until then, DockNest cannot restore it.');
  assert.equal(risk('locked'), 'This app needs recovery first. DockNest cannot restore it until you review the recovery.');
  assert.equal(risk('editing'), 'A Safe Edit of this app is still open. DockNest cannot restore it until the edit ends.');
  assert.equal(risk('editing_lost'), 'A Safe Edit of this app is still open, and that needs the server that is down. Until then, DockNest cannot restore it.');
  assert.equal(risk('waiting'), 'A job of this app cannot start because a problem on a server needs your review. Until that is done, DockNest cannot restore it.');
  assert.equal(risk('fixed_ip'), 'This app uses a fixed IP address, so DockNest cannot restore it automatically.');
  assert.equal(risk('needs_refused', 'Ledger'), 'Needs Ledger, which DockNest cannot restore right now.');
  assert.equal(risk('needs_doubtful', 'Ledger'), 'Needs Ledger, which may not work after a restore.');
  assert.equal(risk('needs_unknown', 'Ledger'), 'Needs Ledger, and DockNest does not know whether Ledger can be restored.');
  assert.deepEqual(linesOf(row('unknown', 'kept', { risks: [{ code: 'needs_unknown', name: 'Ledger' }] }), { now }), ['Backed up 4 hours ago. Kept on Main S3.', 'Needs Ledger, and DockNest does not know whether Ledger can be restored.']);
  assert.equal(risk('external_storage'), 'This backup leaves out storage that must be reattached first.');
  assert.equal(risk('unsupported'), 'DockNest cannot restore this kind of Podman or rootless backup yet.');
  assert.equal(risk('needs_lost', 'Ledger'), 'Needs Ledger, which would be lost.');
  assert.equal(risk('never_tested'), 'Restore never tested.');
  assert.equal(risk('test_failed'), 'The last restore test failed.');
  assert.equal(risk('old'), 'This backup is 4 hours old.');
  assert.equal(risk('key_missing'), 'An encryption key of this app is not in this backup.');
  assert.equal(risk('unowned', 'redis-cache'), 'Uses redis-cache, which no app backs up.');
  assert.equal(risk('sign_in', 'Drive'), 'Drive needs sign-in.');
  assert.equal(risk('away', 'NAS'), 'The last test of NAS failed.');
  assert.equal(risk('same_machine'), 'The other backup is on the same machine.');
  assert.equal(risk('moving'), 'This app is being moved.');
  assert.equal(risk('kit_unchecked'), 'The recovery kit is not checked.');
  assert.equal(risk('kit_sign_in', 'Drive'), 'The recovery kit is on Drive, which needs sign-in.');
  assert.equal(risk('kit_away', 'NAS'), 'The recovery kit is on NAS, and the last test of it failed.');
  assert.equal(risk('kit_admin'), 'This depends on the recovery kit. Ask an administrator.');
});

test('every restore limit the server helper can record is known and has its own sentence', () => {
  const folder = new URL('../remote/helper/', import.meta.url), source = readdirSync(folder).filter(name => name.endsWith('.py')).map(name => readFileSync(new URL(name, folder), 'utf8')).join('\n');
  const raised = new Set([...source.matchAll(/RestoreRefused\((?:'([a-z_]+)'(?: if .*? else '([a-z_]+)')?)/g)].flatMap(([, first, second]) => [first, second]).filter(Boolean));
  assert.deepEqual(new Set([...raised, 'folders', 'other']), RESTORE_REFUSALS);
  assert.equal(new Set([...RESTORE_REFUSALS].map(code => risk(code))).size, RESTORE_REFUSALS.size);
});

test('counts, ages and notes read as plain sentences', () => {
  const counts = { recoverable: 2, atRisk: 1, lost: 0, unknown: 3 };
  assert.equal(countLine(counts, false), '2 recoverable, 1 at risk, 0 lost, 3 unknown');
  assert.equal(countLine(counts, true), '2 recoverable, 1 at risk, 3 unknown');
  assert.deepEqual([0, 1, 47, 49].map(hours => lasted(ago(hours), now)), ['1 hour', '1 hour', '47 hours', '2 days']);
  assert.deepEqual([removedLine(0), removedLine(1), removedLine(2)], ['', ' 1 removed app is not listed.', ' 2 removed apps are not listed.']);
  assert.deepEqual([unsureLine(1), unsureLine(2)], ['1 app on other servers may also keep its backups on this machine. Check by hand where it keeps them.', '2 apps on other servers may also keep their backups on this machine. Check by hand where they keep them.']);
  assert.deepEqual([orderNotes('ok', true).length, orderNotes('partial', true)[1]], [1, 'This order may be incomplete.']);
  for (const links of ['never', 'damaged']) assert.match(orderNotes(links, false)[0], /not known\. Ask an administrator to scan this server\.$/);
});

test('the notice appears only when there is something to say', () => {
  assert.equal(noticeOf({ dockNest: 'elsewhere', main: null }), null);
  assert.equal(noticeOf({ dockNest: null, main: null }), null);
  assert.match(noticeOf({ dockNest: 'here' }).lines[0], /cannot see whether you saved them elsewhere/);
  assert.deepEqual(['scan', 'hand', 'copies'].map(dockNestWhy => noticeOf({ dockNest: 'unknown', dockNestWhy }).lines[1]), ['Scan your servers, then check again.', 'Check by hand which machine runs DockNest.', 'Two servers share one SSH key. Check by hand which one runs DockNest.']);
  assert.equal(noticeOf({ main: 'default' }).title, 'This is your main destination');
  assert.equal(noticeOf({ main: 'chosen' }).title, 'This is the main destination of some apps');
});

test('a failure never shows what the server said', () => {
  assert.deepEqual(failureOf({ status: 404, message: 'x' }), { title: 'This was removed.', again: false });
  assert.deepEqual(failureOf({ status: 429, message: 'x' }), { title: 'Too many checks. Try again in a minute.', again: true });
  assert.deepEqual(failureOf(new Error('x')), { title: 'This could not be checked.', again: true });
});
