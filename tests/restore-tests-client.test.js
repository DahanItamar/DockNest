import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRestoreTestsClient,
  testIdOf,
  isTestJob,
  settingsError,
  runError,
  pollDelay
} from '../web/restore-tests/restore-tests-client.js';
import { summaryOf } from '../web/restore-tests/model.js';

test('saveSettings changes REVERIFY_REQUIRED to REAUTH_REQUIRED', async () => {
  const original = Object.assign(new Error('Verify again'), {
    code: 'REVERIFY_REQUIRED'
  });

  const client = createRestoreTestsClient(
    () => Promise.reject(original)
  );

  await assert.rejects(
    client.saveSettings('site-1', {}),
    error => {
      assert.strictEqual(error, original);
      assert.equal(error.code, 'REAUTH_REQUIRED');
      return true;
    }
  );
});

test('saveSettings passes other errors through unchanged', async () => {
  const original = Object.assign(new Error('Network failed'), {
    code: 'NETWORK_ERROR'
  });

  const client = createRestoreTestsClient(
    () => Promise.reject(original)
  );

  await assert.rejects(
    client.saveSettings('site-1', {}),
    error => error === original
  );
});

test('testIdOf reads details from an object', () => {
  assert.equal(testIdOf({ details: { testId: 'test-123' } }), 'test-123');
});

test('testIdOf reads details from a JSON string', () => {
  assert.equal(testIdOf({ details: '{"testId":"test-456"}' }), 'test-456');
});

test('testIdOf returns null for broken JSON', () => {
  assert.equal(testIdOf({ details: '{broken json' }), null);
});

test('testIdOf returns null when details are missing', () => {
  assert.equal(testIdOf({}), null);
});

test('isTestJob recognizes restore-test jobs', () => {
  assert.equal(isTestJob({ type: 'restore-test' }), true);
});

test('isTestJob rejects other job types', () => {
  assert.equal(isTestJob({ type: 'backup' }), false);
});

test('settingsError maps a known error code', () => {
  assert.equal(
    settingsError({ code: 'TEST_SERVER_REQUIRED' }),
    'Choose a test server first.'
  );
});

test('settingsError returns an unknown error message', () => {
  assert.equal(
    settingsError({ code: 'UNKNOWN', message: 'Something went wrong' }),
    'Something went wrong'
  );
});

test('settingsError returns its default message', () => {
  assert.equal(settingsError(), 'Could not save. Try again.');
});

test('runError uses the supplied TOO_MANY_TESTS message', () => {
  assert.equal(
    runError({ code: 'TOO_MANY_TESTS', message: 'Daily limit reached.' }),
    'Daily limit reached.'
  );
});

test('runError includes the daily limit of six tests', () => {
  assert.equal(
    runError({ code: 'TOO_MANY_TESTS' }),
    'You have reached the limit of 6 tests for this app today.'
  );
});

test('runError maps a known error code', () => {
  assert.equal(
    runError({ code: 'TEST_ACTIVE' }),
    'A test is already running for this app.'
  );
});

test('runError returns its default message', () => {
  assert.equal(
    runError(),
    'Could not start the test. Try again.'
  );
});

test('summary reads every app in one request', async () => {
  const calls = [];
  const client = createRestoreTestsClient((...args) => { calls.push(args); return Promise.resolve({ sites: {} }); });
  await client.summary();
  assert.deepEqual(calls, [['/restore-tests/summary']]);
});

test('pollDelay polls every 5 seconds only while a test is active', () => {
  assert.equal(pollDelay({ a: { last: null, active: null }, b: { last: null, active: { id: 't', state: 'running', step: 'copy_backup' } } }), 5000);
  assert.equal(pollDelay({ a: { last: null, active: null } }), 30000);
  assert.equal(pollDelay({}), 30000);
  assert.equal(pollDelay(null), 30000);
});

test('a test that waits is shown as waiting, not as running', () => {
  assert.deepEqual(summaryOf({ active: { id: 't', state: 'queued', waiting: 'Waiting for other jobs to finish.' } }), { kind: 'active', label: 'Waiting', state: 'queued' });
  assert.equal(summaryOf({ active: { id: 't', state: 'running', waiting: null } }).label, 'Testing now');
});
