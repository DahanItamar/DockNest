import test from 'node:test';
import assert from 'node:assert/strict';

import { createCopiesClient } from '../web/copies/copies-client.js';
import { createIncrementalClient, chainDownloadUrl } from '../web/incremental/incremental-client.js';
import { createSelfHealClient } from '../web/self-heal/self-heal-client.js';

function makeRecorder() {
  const calls = [];
  const api = (...args) => {
    calls.push(args);
    return Promise.resolve({ ok: true });
  };
  return { calls, api };
}

test('copies client escapes ids and uses expected paths, methods, and bodies', async () => {
  const { calls, api } = makeRecorder();
  const client = createCopiesClient(api);

  await client.siteStorage('a b/c');
  assert.deepEqual(calls.at(-1), ['/sites/a%20b%2Fc/storage']);

  await client.saveSiteStorage('a b/c', { targetIds: ['t1'] });
  assert.deepEqual(calls.at(-1), ['/sites/a%20b%2Fc/storage', { targetIds: ['t1'] }, 'PUT']);

  await client.destinations();
  assert.deepEqual(calls.at(-1), ['/storage-targets']);

  await client.retryCopy('b 1/2', 't 3/4');
  assert.deepEqual(calls.at(-1), ['/backups/b%201%2F2/copies/t%203%2F4/retry', {}]);

  await client.removeDestination('t 3/4');
  assert.deepEqual(calls.at(-1), ['/storage-targets/t%203%2F4', null, 'DELETE']);

  await client.reauth('pw', '123456');
  assert.deepEqual(calls.at(-1), ['/auth/reauth', { password: 'pw', code: '123456' }]);
});

test('copies client deleteCopies includes only truthy flags', async () => {
  const { calls, api } = makeRecorder();
  const client = createCopiesClient(api);

  await client.deleteCopies('t 1/2');
  assert.deepEqual(calls.at(-1), ['/storage-targets/t%201%2F2/copies/delete', {}]);

  await client.deleteCopies('t1', { includePinned: true });
  assert.deepEqual(calls.at(-1), ['/storage-targets/t1/copies/delete', { includePinned: true }]);

  await client.deleteCopies('t1', { includeLastPackages: true });
  assert.deepEqual(calls.at(-1), ['/storage-targets/t1/copies/delete', { includeLastPackages: true }]);

  await client.deleteCopies('t1', { includePinned: true, includeLastPackages: true });
  assert.deepEqual(calls.at(-1), [
    '/storage-targets/t1/copies/delete',
    { includePinned: true, includeLastPackages: true }
  ]);

  await client.deleteCopies('t1', { includePinned: false, includeLastPackages: false });
  assert.deepEqual(calls.at(-1), ['/storage-targets/t1/copies/delete', {}]);

  await client.deleteCopies('t1', { includePinned: true, includeLastPackages: false });
  assert.deepEqual(calls.at(-1), ['/storage-targets/t1/copies/delete', { includePinned: true }]);
});

test('incremental client builds get, save, and chainDownloadUrl with escaping', async () => {
  const { calls, api } = makeRecorder();
  const client = createIncrementalClient(api);

  await client.get('a b/c');
  assert.deepEqual(calls.at(-1), ['/sites/a%20b%2Fc/incremental']);

  await client.save('a b/c', { enabled: true });
  assert.deepEqual(calls.at(-1), ['/sites/a%20b%2Fc/incremental', { enabled: true }, 'PUT']);

  assert.equal(chainDownloadUrl('b 1/2?x=1'), '/api/backups/b%201%2F2%3Fx%3D1/chain-download');
});

test('self-heal client builds load, save (dropping extra fields), and events paths', async () => {
  const { calls, api } = makeRecorder();
  const client = createSelfHealClient(api);

  await client.load('a b/c');
  assert.deepEqual(calls.at(-1), ['/sites/a%20b%2Fc/self-heal']);

  await client.save('a b/c', {
    enabled: true,
    maxRestarts: 3,
    windowMinutes: 15,
    extraField: 'ignored',
    another: 42
  });
  assert.deepEqual(calls.at(-1), [
    '/sites/a%20b%2Fc/self-heal',
    { enabled: true, maxRestarts: 3, windowMinutes: 15 },
    'PUT'
  ]);

  await client.events('a b/c');
  assert.deepEqual(calls.at(-1), ['/self-heal/events?siteId=a%20b%2Fc']);

  await client.events('a b/c', 'ev 1/2');
  assert.deepEqual(calls.at(-1), ['/self-heal/events?siteId=a%20b%2Fc&after=ev%201%2F2']);
});
