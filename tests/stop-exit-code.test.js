import test from 'node:test';
import assert from 'node:assert/strict';
import {stopExitCodeProblem,mergeStopExitCodes} from '../web/stop-exit-code.js';

test('an empty field is off and only whole numbers from 1 to 255 other than 137 are accepted', () => {
  for (const ok of ['', '  ', undefined, '1', '2', ' 143 ', '255']) assert.equal(stopExitCodeProblem(ok), '', String(ok));
  for (const bad of ['0', '256', '-1', '1.5', '1e1', 'two']) assert.match(stopExitCodeProblem(bad), /whole number from 1 to 255/, bad);
  assert.match(stopExitCodeProblem('137'), /killed/);
});

test('a code is set on an existing service, added for a service with no entry and removed when cleared', () => {
  const services = [{ container: 'web', engine: 'generic', sqliteFiles: ['/d.db'], stopExitCodeConfirmed: 3 }, { container: 'db', engine: 'postgres' }];
  const merged = mergeStopExitCodes(services, { web: '2', portainer: '2' });
  assert.deepEqual(merged, [{ container: 'web', engine: 'generic', sqliteFiles: ['/d.db'], stopExitCodeConfirmed: 2 }, { container: 'db', engine: 'postgres' }, { container: 'portainer', engine: 'auto', stopExitCodeConfirmed: 2 }]);
  assert.deepEqual(mergeStopExitCodes(services, { web: '' })[0], { container: 'web', engine: 'generic', sqliteFiles: ['/d.db'] });
  assert.deepEqual(mergeStopExitCodes([], { portainer: '' }), []);
  assert.deepEqual(mergeStopExitCodes(undefined, {}), []);
  assert.equal(services[0].stopExitCodeConfirmed, 3);
});
