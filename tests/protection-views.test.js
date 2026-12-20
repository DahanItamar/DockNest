import test from 'node:test';
import assert from 'node:assert/strict';
import { findingText, ownershipView } from '../web/restore-tests/model.js';
import { explainedByWriteMode, protectionView, PROTECTION_DOCS } from '../web/storage-protection/model.js';

const ownership = { compared: 12, differences: 25, partial: true, counts: { owner: 20, group: 0, mode: 5, type: 0, symlink: 0, hardlink: 0, missing: 0 }, stripped: { setuid: 2, setgid: 0, capability: 1 }, findings: [{ category: 'owner', path: 'srv/data/a.db', expected: '1234', actual: '0' }] };

test('restore test files check: a noted result explains the differences and the expected strips', () => {
  const view = ownershipView({ kind: 'ownership', status: 'noted' }, ownership);
  assert.equal(view.tone, 'noted');
  assert.equal(view.summary, '12 files compared with the backup.');
  assert.equal(view.warning.title, '25 differences: 20 owners, 5 permission changes');
  assert.equal(view.warning.example, 'For example srv/data/a.db: owner was 1234, now 0.');
  assert.deepEqual(view.strips, ['setuid removed on 2 files (expected)', 'file capabilities removed on 1 file (expected)']);
  assert.equal(view.partial, true);
  assert.equal(view.more, 24);
});

test('restore test files check: passed, skipped, missing and unknown statuses stay readable', () => {
  assert.equal(ownershipView(null, ownership), null);
  const ok = ownershipView({ kind: 'ownership', status: 'passed' }, { ...ownership, differences: 0, partial: false, findings: [], stripped: {} });
  assert.equal(ok.tone, 'ok');
  assert.equal(ok.summary, '12 files compared with the backup. Owners and permissions match.');
  assert.equal(ok.warning, null);
  assert.equal(ownershipView({ kind: 'ownership', status: 'skipped' }, null).summary, 'Owners and permissions could not be compared.');
  const stopped = ownershipView({ kind: 'ownership', status: 'noted' }, { ...ownership, differences: 0, counts: {}, findings: [], stripped: {} });
  assert.deepEqual([stopped.tone, stopped.summary, stopped.warning, stopped.partial], ['noted', '12 files compared with the backup. No differences in the files compared.', null, true]);
  assert.doesNotMatch(ownershipView({ kind: 'ownership', status: 'passed' }, { ...ownership, differences: 0, findings: [], stripped: {} }).summary, /match/);
  const later = ownershipView({ kind: 'ownership', status: 'reviewed', detail: 'Checked by a newer version' }, ownership);
  assert.deepEqual([later.tone, later.summary, later.findings.length], ['other', 'Checked by a newer version', 0]);
  const old = ownershipView({ kind: 'ownership', status: 'noted', detail: '3 differences' }, null);
  assert.deepEqual([old.tone, old.summary, old.warning, old.findings.length], ['noted', '3 differences', null, 0]);
});

test('restore test files check: each finding category has plain words', () => {
  assert.equal(findingText({ category: 'missing' }), 'not restored');
  assert.equal(findingText({ category: 'hardlink' }), 'restored as a separate copy, not a hard link');
  assert.equal(findingText({ category: 'type', expected: 'file', actual: 'folder' }), 'was a file, now a folder');
  assert.equal(findingText({ category: 'symlink', expected: '../a', actual: '../b' }), 'link pointed to ../a, now to ../b');
  assert.equal(findingText({ category: 'mode', expected: '0640', actual: '0644' }), 'permissions were 0640, now 0644');
  assert.equal(findingText({ category: 'group', expected: '5678', actual: '0' }), 'group was 5678, now 0');
});

test('delete protection labels: only proven protection says Protected', () => {
  assert.deepEqual(protectionView({ state: 'protected', reason: 'compliance', days: 30 }), { tone: 'success', label: 'Protected (Object Lock, 30 days)', icon: 'shield-check', note: 'Each backup here cannot be deleted or changed for 30 days, even with the keys DockNest uses. DockNest checked this on the newest backup.' });
  assert.match(protectionView({ state: 'protected', reason: 'governance', days: 1 }).note, /for 1 day with the keys DockNest uses\. An account allowed to bypass governance mode/);
  assert.equal(protectionView({ state: 'protected', reason: 'append-only' }).label, 'Protected (append-only)');
  for (const reason of ['lock-off', 'bucket-lock-off', 'lock-ended', 'deletes-allowed', 'cloud-drive']) {
    const view = protectionView({ state: 'not-protected', reason });
    assert.deepEqual([view.tone, view.label, view.icon], ['needs-review', 'Not protected', 'shield-off'], reason);
  }
  for (const reason of ['not-checked', 'bucket-unreadable', 'no-backup', 'object-unreadable', 'append-only-unverified', 'deletes-refused']) {
    const view = protectionView({ state: 'unknown', reason });
    assert.deepEqual([view.tone, view.label, view.icon], ['queued', 'Unknown', 'shield-question'], reason);
  }
  assert.deepEqual([protectionView({ state: 'not-applicable', reason: 'folder' }).label, protectionView({ state: 'not-applicable', reason: 'folder' }).icon], ['Not applicable', 'minus']);
});

test('delete protection labels: missing or unknown data never reads as Protected', () => {
  for (const value of [undefined, null, {}, { state: 'protected-ish', reason: 'compliance' }, { state: 'unknown', reason: '<b>x</b>' }]) {
    const view = protectionView(value);
    assert.equal(view.label, 'Unknown');
    assert.equal(view.note, 'DockNest has not checked this yet. Test this destination to check it.');
  }
  assert.equal(new URL(PROTECTION_DOCS).hostname, 'github.com');
  assert.equal(explainedByWriteMode({ reason: 'append-only' }), true);
  assert.equal(explainedByWriteMode({ reason: 'deletes-allowed' }), false);
  assert.equal(explainedByWriteMode(undefined), false);
});
