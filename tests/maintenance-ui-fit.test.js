import test from 'node:test';
import assert from 'node:assert/strict';
import { BAR, SCREENS, fitPage } from '../web/maintenance/fit.js';

test('the whole page is scaled to fit, and only a page taller than a screen scrolls', () => {
  const fits = fitPage({ screen: SCREENS.desktop, page: 900, width: 554, height: BAR + 4 + 450 });
  assert.deepEqual(fits, { full: 900, shown: 900, scrolls: false, scale: 0.5 });
  const short = fitPage({ screen: SCREENS.desktop, page: 400, width: 554, height: 0 });
  assert.deepEqual([short.full, short.scale], [700, 0.5]);
  const tall = fitPage({ screen: SCREENS.phone, page: 1800, width: 199, height: 0 });
  assert.deepEqual([tall.full, tall.shown, tall.scrolls, tall.scale], [1800, 900, true, 0.5]);
});
