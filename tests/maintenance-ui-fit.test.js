import test from 'node:test';
import assert from 'node:assert/strict';
import { BAR, SCREENS, fitPage } from '../web/maintenance/fit.js';

test('the preview screen has a fixed size and is scaled into its box', () => {
  assert.equal(fitPage({ screen: SCREENS.desktop, width: 554, height: BAR + 4 + 430 }), 0.5);
  assert.equal(fitPage({ screen: SCREENS.desktop, width: 554, height: 0 }), 0.5);
  assert.equal(fitPage({ screen: SCREENS.phone, width: 199, height: 0 }), 0.5);
  assert.equal(fitPage({ screen: SCREENS.card, width: 2000, height: 430 }), 0.5);
});
