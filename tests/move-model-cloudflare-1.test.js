import test from 'node:test';
import assert from 'node:assert/strict';
import { exploreMoves, describe } from './move-model.js';

test('a move with up to two faults in any step always stays safe and can always be ended: DNS changed through Cloudflare, part 1 of 2', async t => {
  const result = await exploreMoves({ dnsMode: 'cloudflare', early: false, part: 0, parts: 2 });
  assert.equal(result.problems.length, 0, describe(result));
  assert.ok(result.states > 2000 && result.ended > 300, JSON.stringify(result));
  t.diagnostic(`${result.states} states, ${result.transitions} transitions, ${result.seconds.toFixed(0)} s`);
});
