import test from 'node:test';
import assert from 'node:assert/strict';
import { exploreSavedMoves, describe } from './move-model.js';

test('every unfinished move saved by the 3.0.11 engine can be ended after the update and names only offered buttons: DNS changed through Cloudflare', async t => {
  const result = await exploreSavedMoves('cloudflare');
  assert.equal(result.problems.length, 0, describe(result));
  assert.ok(result.states > 1000 && result.ended > 200, JSON.stringify(result));
  t.diagnostic(`${result.states} states, ${result.transitions} transitions, ${result.seconds.toFixed(0)} s`);
});
