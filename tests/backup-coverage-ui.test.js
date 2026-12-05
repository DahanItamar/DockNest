import test from 'node:test';
import assert from 'node:assert/strict';
import { sortItems, summarize, addTargets, nodeLine } from '../web/backup-coverage/model.js';

test('sortItems orders by status, then kind, then name, without touching the input', () => {
  const input = [
    { status: 'backed-up', kind: 'volume', name: 'b' },
    { status: 'not-backed-up', kind: 'container', name: 'z' },
    { status: 'pending', kind: 'folder', name: 'a' },
    { status: 'backed-up', kind: 'volume', name: 'a' },
    { status: 'pending', kind: 'container', name: 'a' },
    { status: 'skipped', kind: 'container', name: 'a' },
  ];
  const before = JSON.parse(JSON.stringify(input));
  const sorted = sortItems(input);
  assert.deepEqual(sorted.map((item) => `${item.status}/${item.kind}/${item.name}`), [
    'not-backed-up/container/z',
    'pending/container/a',
    'pending/folder/a',
    'skipped/container/a',
    'backed-up/volume/a',
    'backed-up/volume/b',
  ]);
  assert.deepEqual(input, before, 'the input array is not reordered');
  assert.deepEqual(sortItems(null), []);
  assert.deepEqual(sortItems(undefined), []);
});

test('summarize counts each status and only sets partial when complete is exactly false', () => {
  const data = {
    items: [
      { status: 'backed-up' },
      { status: 'backed-up' },
      { status: 'pending' },
      { status: 'not-backed-up' },
      { status: 'skipped' },
    ],
    complete: true,
    problems: [{ message: 'one' }],
  };
  const sum = summarize(data);
  assert.deepEqual(sum, {
    total: 5,
    backedUp: 2,
    pending: 1,
    notBackedUp: 1,
    skipped: 1,
    partial: false,
    problems: [{ message: 'one' }],
  });
  assert.equal(summarize({ items: [], complete: false }).partial, true, 'partial on incomplete scan');
  assert.equal(summarize({ items: [] }).partial, false, 'no partial when complete is undefined');
  assert.equal(summarize(null).total, 0, 'null data counts as empty');
  assert.deepEqual(summarize(undefined).problems, []);
});

test('addTargets names a container and lists a volume by its usedBy entries', () => {
  assert.deepEqual(addTargets({ kind: 'container', name: 'web', usedBy: ['x'] }), ['web']);
  assert.deepEqual(addTargets({ kind: 'volume', name: 'data', usedBy: ['web', 'db'] }), ['web', 'db']);
  assert.deepEqual(addTargets({ kind: 'volume', name: 'unused' }), []);
});

test('nodeLine reports loading and scan errors', () => {
  assert.deepEqual(nodeLine(null), { text: 'Scanning…', tone: '' });
  assert.deepEqual(nodeLine(undefined), { text: 'Scanning…', tone: '' });
  assert.deepEqual(nodeLine({ status: 'loading' }), { text: 'Scanning…', tone: '' });
  assert.deepEqual(nodeLine({ status: 'error' }), { text: 'Scan failed', tone: 'warn' });
});

test('nodeLine picks the text by priority: not backed up, scan incomplete, pending, all backed up', () => {
  const notBackedUp = { status: 'ok', data: { items: [{ status: 'not-backed-up' }, { status: 'backed-up' }], complete: false } };
  assert.deepEqual(nodeLine(notBackedUp), { text: '1 not backed up', tone: 'warn' });

  const notBackedUpAndPending = { status: 'ok', data: { items: [{ status: 'pending' }, { status: 'not-backed-up' }], complete: true } };
  assert.deepEqual(nodeLine(notBackedUpAndPending), { text: '1 not backed up', tone: 'warn' });

  const partial = { status: 'ok', data: { items: [{ status: 'backed-up' }], complete: false } };
  assert.deepEqual(nodeLine(partial), { text: 'Scan incomplete', tone: 'warn' });

  const pending = { status: 'ok', data: { items: [{ status: 'pending' }, { status: 'pending' }], complete: true } };
  assert.deepEqual(nodeLine(pending), { text: '2 waiting for a first backup', tone: '' });

  const done = { status: 'ok', data: { items: [{ status: 'backed-up' }], complete: true } };
  assert.deepEqual(nodeLine(done), { text: 'All backed up', tone: '' });

  const empty = { status: 'ok', data: { items: [], complete: true } };
  assert.deepEqual(nodeLine(empty), { text: 'Nothing to back up', tone: '' });
});
