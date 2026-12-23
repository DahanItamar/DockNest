import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MIN_RESTARTS,
  MAX_RESTARTS,
  DEFAULT_RESTARTS,
  DEFAULT_WINDOW,
  WINDOWS,
  NOT_WATCHING as UI_NOT_WATCHING,
  validRestarts,
  rows,
  saveError,
  notWatching,
  windowLabel,
  timeOf,
  resultOf,
} from '../web/self-heal/model.js';

import {
  LIMITS,
  NOT_WATCHING as API_NOT_WATCHING,
} from '../src/self-heal/limits.js';

test('validRestarts accepts valid whole numbers and rejects invalid values', () => {
  for (const value of ['1', ' 10 ']) {
    assert.equal(validRestarts(value), true, `${JSON.stringify(value)} should pass`);
  }

  for (const value of ['0', '11', '2.5', '', 'abc']) {
    assert.equal(validRestarts(value), false, `${JSON.stringify(value)} should fail`);
  }
});

test('rows filters out unhealthy and unknown events and handles invalid input', () => {
  const events = {
    items: [
      { kind: 'restarted' },
      { kind: 'unhealthy' },
      { kind: 'recovered' },
      { kind: 'unknown' },
      { kind: 'limit_reached' },
    ],
  };

  assert.deepEqual(rows(events), [
    events.items[0],
    events.items[2],
    events.items[4],
  ]);

  assert.deepEqual(rows(null), []);
  assert.deepEqual(rows({ items: null }), []);
  assert.deepEqual(rows({ items: 'not-an-array' }), []);
});

test('a restart whose result is not known is not shown as a failed one', () => {
  for (const reasonCode of ['unconfirmed', 'interrupted']) assert.deepEqual(resultOf({ kind: 'restart_failed', reasonCode }), { state: 'needs-review', label: 'Result unknown' });
  assert.equal(resultOf({ kind: 'restart_failed', reasonCode: 'exit_1' }).label, 'Restart failed');
  assert.equal(resultOf({ kind: 'skipped', reasonCode: 'unreachable' }).label, 'Skipped');
});

test('saveError covers API errors, custom messages and fallback', () => {
  assert.deepEqual(saveError({ code: 'NO_HEALTHCHECK' }), {
    title: 'No health check',
    text: 'No container in this app has a health check. Add one in Compose.',
  });

  assert.deepEqual(saveError({ status: 403 }), {
    title: 'Not allowed',
    text: 'Only administrators can change self-heal.',
  });

  assert.deepEqual(saveError({
    code: 'TOO_MANY_CONTAINERS',
    message: 'Custom limit message',
  }), {
    title: 'Too many containers',
    text: 'Custom limit message',
  });

  assert.deepEqual(saveError({ code: 'TOO_MANY_CONTAINERS' }), {
    title: 'Too many containers',
    text: 'This server already watches too many containers.',
  });

  assert.deepEqual(saveError({ code: 'SITE_REMOVED' }), {
    title: 'App removed',
    text: 'This app was removed from active apps.',
  });

  assert.deepEqual(saveError({ code: 'UNREACHABLE' }), {
    title: 'Server not reachable',
    text: 'Could not check the containers. Try again.',
  });

  assert.deepEqual(saveError({ message: 'Unexpected failure' }), {
    title: 'Could not save',
    text: 'Unexpected failure',
  });

  assert.deepEqual(saveError({}), {
    title: 'Could not save',
    text: 'Try again.',
  });
});

test('notWatching handles active, known and unknown reasons', () => {
  assert.equal(notWatching({ notWatching: false, reason: 'recreated' }), null);
  assert.equal(notWatching({}), null);
  assert.equal(
    notWatching({ notWatching: true, reason: 'recreated' }),
    'Not watching: container recreated.',
  );
  assert.equal(
    notWatching({ notWatching: true, reason: 'future_reason' }),
    'Not watching: see Servers.',
  );
});

test('windowLabel formats minute and hour windows', () => {
  assert.equal(windowLabel(10), '10 minutes');
  assert.equal(windowLabel(60), '1 hour');
  assert.equal(windowLabel(120), '2 hours');
  assert.equal(windowLabel(1440), '24 hours');
});

test('timeOf returns an empty string for an invalid date', () => {
  assert.equal(timeOf('bad'), '');
});

test('UI restart and default window limits match the API limits', () => {
  assert.equal(MIN_RESTARTS, LIMITS.maxRestarts.min);
  assert.equal(MAX_RESTARTS, LIMITS.maxRestarts.max);
  assert.equal(DEFAULT_RESTARTS, LIMITS.maxRestarts.default);
  assert.equal(DEFAULT_WINDOW, LIMITS.windowMinutes.default);
});

test('UI and API expose the same not-watching reason keys', () => {
  assert.deepEqual(
    Object.keys(UI_NOT_WATCHING).sort(),
    Object.keys(API_NOT_WATCHING).sort(),
  );
});

test('every UI window option stays inside the API window limits', () => {
  for (const [minutes] of WINDOWS) {
    assert.ok(minutes >= LIMITS.windowMinutes.min, `${minutes} is below the API minimum`);
    assert.ok(minutes <= LIMITS.windowMinutes.max, `${minutes} is above the API maximum`);
  }
});

