import test from 'node:test';
import assert from 'node:assert/strict';
import { exploreMoves, describe, SECOND_FAULT } from './move-model.js';

test(`a move with up to two faults in any step always stays safe, says where the app runs and can always be ended: DNS changed through Cloudflare, part 2 of 3 (${SECOND_FAULT})`, async t => {
  const result = await exploreMoves({ dnsMode: 'cloudflare', part: 1, parts: 3 });
  assert.equal(result.problems.length, 0, describe(result));
  assert.ok(result.states > 3000 && result.ended > 400, JSON.stringify(result));
  t.diagnostic(`${result.states} states, ${result.transitions} transitions, ${result.seconds.toFixed(0)} s`);
});
