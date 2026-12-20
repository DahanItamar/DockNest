import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PRESETS, DEFAULT_DAYS, MAX_DAYS, dateLimits, expiryDays, problems, daysLeft, countLabel, exampleCommand, isoDay } from '../web/api-tokens/model.js';
import { TOKEN_LIMITS } from '../src/api-tokens/tokens.js';

const now = new Date(2026, 5, 15, 13, 30).getTime(), DAY = 86400000;

test('the dialog choices match what the server accepts', () => {
  assert.deepEqual(PRESETS, TOKEN_LIMITS.presets);
  assert.equal(DEFAULT_DAYS, TOKEN_LIMITS.defaultDays);
  assert.equal(MAX_DAYS, TOKEN_LIMITS.maxDays);
});

test('expiry comes from a preset or a picked date inside 1 to 365 days, never forever', () => {
  assert.equal(expiryDays({ preset: 30 }, now), 30);
  assert.equal(expiryDays({ preset: 365 }, now), 365);
  assert.equal(expiryDays({ preset: 0 }, now), null);
  assert.equal(expiryDays({ preset: null }, now), null);
  assert.equal(expiryDays({ preset: Infinity }, now), null);
  assert.equal(expiryDays({ preset: 90, date: isoDay(now + 10 * DAY) }, now), 10, 'a picked date wins over the preset');
  assert.equal(expiryDays({ date: isoDay(now) }, now), null, 'today is too soon');
  assert.equal(expiryDays({ date: isoDay(now + 366 * DAY) }, now), null);
  assert.equal(expiryDays({ date: 'not-a-date' }, now), null);
  const { min, max } = dateLimits(now);
  assert.equal(expiryDays({ date: min }, now), 1);
  assert.equal(expiryDays({ date: max }, now), 365);
});

test('problems name each missing field in plain words', () => {
  const empty = problems({ name: '  ', apps: new Set(), actions: new Set(), preset: null, date: '' }, now);
  assert.deepEqual(empty, { name: 'Give the token a name.', apps: 'Choose at least one app.', actions: 'Choose at least one action.', expiry: 'Choose when this token expires.' });
  assert.equal(problems({ name: 'x', apps: new Set(['a']), actions: new Set(['backup']), preset: null, date: isoDay(now + 400 * DAY) }, now).expiry, 'Pick a date within the next 365 days.');
  assert.deepEqual(Object.values(problems({ name: 'x', apps: new Set(['a']), actions: new Set(['backup']), preset: 90, date: '' }, now)).filter(Boolean), []);
});

test('labels and the example command', () => {
  assert.equal(daysLeft(new Date(now + 2.5 * DAY).toISOString(), now), 3);
  assert.equal(daysLeft(new Date(now - DAY).toISOString(), now), 0);
  assert.equal(countLabel(0, 'token'), 'No tokens');
  assert.equal(countLabel(1, 'token'), '1 token');
  assert.equal(countLabel(4, 'token'), '4 tokens');
  const command = exampleCommand('https://docknest.example.com', '5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70');
  assert.equal(command, 'curl -X POST https://docknest.example.com/api/automation/apps/5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70/backup \\\n  -H "Authorization: Bearer $DOCKNEST_TOKEN"');
  assert.doesNotMatch(command, /[?&]token=|Cookie|Origin/i, 'the token goes in the header only');
  assert.match(exampleCommand('https://docknest.example.com'), /apps\/<app id>\/backup/);
});

test('the shown-once dialog never stores the token', async () => {
  const source = await readFile(new URL('../web/api-tokens/ApiTokens.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(source, /console\./);
});

test('the docs show the same command the dialog gives, with fake values only', async () => {
  const docs = (await readFile(new URL('../docs/api-tokens.md', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  assert.ok(docs.includes(exampleCommand('https://docknest.example.com', '5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70')));
  assert.match(docs, /```sh\n#!\/bin\/sh\n[^]*?base=https:\/\/docknest\.example\.com\napp=5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70\n[^]*?sleep 15/);
  assert.doesNotMatch(docs, /dnt_[0-9a-f]{16}_/, 'no real-looking token in the docs');
  assert.doesNotMatch(docs, /\?token=[A-Za-z]/);
});
