import test from 'node:test';
import assert from 'node:assert/strict';
import { PDF_FAILED, pdfBody, reauth } from '../web/recovery-guide/client.js';

const KEYS = ['addresses', 'logins', 'commands', 'tests', 'schedules', 'notes', 'appNotes'];

test('pdfBody turns truthy and falsy flags into true and false', () => {
  const apps = ['app-one', 'app-two'];
  const body = pdfBody({
    apps,
    include: { addresses: 1, logins: 'yes', commands: [], tests: 0, schedules: '', notes: null, appNotes: 1 },
  });
  assert.equal(body.apps, apps);
  assert.deepEqual(body.include, {
    addresses: true,
    logins: true,
    commands: true,
    tests: false,
    schedules: false,
    notes: false,
    appNotes: true,
  });
});

test('pdfBody defaults missing flags to false and drops extra keys', () => {
  const body = pdfBody({ apps: [], include: { logins: true, extra: true, another: 'x' } });
  assert.deepEqual(Object.keys(body.include), KEYS);
  assert.deepEqual(body.include, {
    addresses: false,
    logins: true,
    commands: false,
    tests: false,
    schedules: false,
    notes: false,
    appNotes: false,
  });
});

test('reauth sends the password and code to the reauth endpoint', async () => {
  const calls = [];
  const api = async (path, body) => {
    calls.push([path, body]);
    return { ok: true };
  };
  assert.deepEqual(await reauth(api, 'fake-password', '123456'), { ok: true });
  assert.deepEqual(calls, [['/auth/reauth', { password: 'fake-password', code: '123456' }]]);
});

test('reauth keeps a missing code undefined', async () => {
  let received;
  await reauth(async (path, body) => { received = [path, body]; }, 'fake-password');
  assert.equal(received[0], '/auth/reauth');
  assert.equal(received[1].password, 'fake-password');
  assert.equal(received[1].code, undefined);
  assert.ok('code' in received[1]);
});

test('PDF_FAILED is a non-empty string', () => {
  assert.equal(typeof PDF_FAILED, 'string');
  assert.ok(PDF_FAILED.length > 0);
});
