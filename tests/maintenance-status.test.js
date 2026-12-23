import test from 'node:test';
import assert from 'node:assert/strict';
import { MAINTENANCE_STATUSES, maintenanceStatus } from '../shared/maintenance-status.js';

const base = { ready: 1, on: 0, holder: null, checkedAt: '2026-12-20T10:00:00.000Z', checkError: null, pageSha256: 'a', currentSha256: 'a' };
const statusOf = changes => maintenanceStatus({ ...base, ...changes });

test('each app has exactly one status and the first matching rule wins', () => {
  const rows = [
    [{ isStatic: true, on: 1, holder: 'manual', checkError: 'unreachable' }, 'not_needed'],
    [{ checkedAt: null, on: 1, holder: 'manual' }, 'unknown'],
    [{ checkError: 'unreachable', on: 1, holder: 'manual' }, 'unknown'],
    [{ on: 1, holder: 'manual', ready: 0, pageSha256: 'b' }, 'on'],
    [{ on: 1, holder: 'job', ready: 0, pageSha256: 'b' }, 'on_job'],
    [{ ready: 0, pageSha256: 'b' }, 'not_set_up'],
    [{ pageSha256: 'b' }, 'old_design'],
    [{ pageSha256: null }, 'old_design'],
    [{}, 'ready'],
  ];
  for (const [changes, expected] of rows) assert.equal(statusOf(changes).status, expected, JSON.stringify(changes));
  assert.deepEqual([...new Set(rows.map(row => row[1]))].sort(), [...MAINTENANCE_STATUSES].sort());
  assert.equal(maintenanceStatus().status, 'unknown');
});

test('unknown keeps the last known state beside it and is never shown as ready', () => {
  assert.deepEqual(statusOf({ checkError: 'unreachable', on: 1, holder: 'manual' }), { status: 'unknown', oldDesign: false, lastKnown: 'on' });
  assert.deepEqual(statusOf({ checkError: 'other' }), { status: 'unknown', oldDesign: false, lastKnown: 'ready' });
  assert.deepEqual(statusOf({ checkedAt: null, checkError: 'unreachable' }), { status: 'unknown', oldDesign: false, lastKnown: null });
});

test('an app that is on with an older page says both, and a page that cannot be compared is not called old', () => {
  assert.deepEqual(statusOf({ on: 1, holder: 'manual', pageSha256: 'b' }), { status: 'on', oldDesign: true, lastKnown: null });
  assert.equal(statusOf({ currentSha256: null }).status, 'ready');
});
