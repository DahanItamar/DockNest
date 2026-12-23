import test from 'node:test';
import assert from 'node:assert/strict';
import { createMaintenanceFeed } from '../web/maintenance/feed.js';
import { createMaintenanceClient } from '../web/maintenance/client.js';

const fresh = () => new Date().toISOString();
const app = (extra = {}) => ({ siteId: 'a', name: 'Shop', status: 'ready', checkedAt: fresh(), triedAt: fresh(), request: null, job: null, publishedAt: null, publishError: null, ...extra });
function harness({ canAct = true, apps = [app()] } = {}) {
  const world = { apps, jobs: {}, calls: [], timers: [], expired: 0, fail: null };
  const call = (name, value) => async (...args) => {
    world.calls.push([name, ...args]);
    if (world.fail?.[0] === name) throw Object.assign(new Error('No answer.'), { status: world.fail[1] });
    return typeof value === 'function' ? value(...args) : value;
  };
  const client = {
    apps: call('apps', () => structuredClone(world.apps)), designs: call('designs', { shared: {}, own: [], apps: [] }), clients: call('clients', []), custom: call('custom', { designs: [] }), job: call('job', id => world.jobs[id]),
    check: call('check', {}), publish: call('publish', {}), turn: call('turn', { id: 'job-1' }), limit: call('limit', {}), setUp: call('setUp', {}),
  };
  const feed = createMaintenanceFeed(client, { canAct, onSessionExpired: () => { world.expired++; }, schedule: run => { const timer = { run }; world.timers.push(timer); return () => { world.timers = world.timers.filter(item => item !== timer); }; } });
  const tick = async () => { const timer = world.timers.shift(); assert.ok(timer, 'a poll is planned'); await timer.run(); };
  const count = name => world.calls.filter(item => item[0] === name).length;
  return { world, feed, tick, count };
}

test('nothing is polled while no request or job is open', async () => {
  const { world, feed, count } = harness();
  await feed.start();
  assert.deepEqual([world.timers.length, count('apps'), count('check')], [0, 1, 0]);
  assert.equal(feed.snapshot().apps.length, 1);
});

test('stale apps are checked once, and only for a role that may act', async () => {
  const stale = [app({ checkedAt: null, triedAt: null })];
  const allowed = harness({ apps: stale });
  await allowed.feed.start(); await allowed.feed.refresh();
  assert.deepEqual(allowed.world.calls.filter(item => item[0] === 'check'), [['check']]);
  const viewer = harness({ apps: stale, canAct: false });
  await viewer.feed.start();
  assert.equal(viewer.count('check'), 0);
});

test('polling runs while work is open, stops after it, and stops when the page is left', async () => {
  const { world, feed, tick } = harness({ apps: [app({ request: 'check' })] });
  await feed.start();
  await tick();
  world.apps = [app()];
  await tick();
  assert.equal(world.timers.length, 0);
  world.apps = [app({ request: 'check' })];
  await feed.refresh();
  feed.stop();
  assert.equal(world.timers.length, 0);
});

test('a failed switch is reported with the sentence of its job, even when it ended at once', async () => {
  const { world, feed } = harness();
  await feed.start();
  world.jobs['job-1'] = { status: 'failed', error: 'The app did not pass its health check. The maintenance page stays up.' };
  await feed.turn('a', { enabled: false });
  assert.deepEqual(feed.snapshot().failures, [{ siteId: 'a', name: 'Shop', action: 'off', error: world.jobs['job-1'].error }]);
  feed.dismiss('a');
  assert.deepEqual(feed.snapshot().failures, []);
});

test('publish results wait for a list read after the request, also when that read fails', async () => {
  const { world, feed, tick } = harness();
  await feed.start();
  const publish = feed.publish(null);
  world.fail = ['apps', 500];
  await publish;
  assert.deepEqual([feed.snapshot().run.length, feed.snapshot().confirmed, feed.snapshot().error], [1, false, 'No answer.']);
  world.fail = null;
  await tick();
  assert.deepEqual([feed.snapshot().confirmed, feed.snapshot().error, world.timers.length], [true, '', 0]);
});

test('a refused action keeps its error and an ended session signs out', async () => {
  const { world, feed } = harness();
  await feed.start();
  world.fail = ['turn', 409];
  await assert.rejects(feed.turn('a', { enabled: true }), /No answer/);
  assert.equal(world.expired, 0);
  world.fail = ['apps', 401];
  await feed.refresh();
  assert.equal(world.expired, 1);
});

test('designs that could not be loaded keep their own error until they are loaded', async () => {
  const { world, feed, count } = harness();
  world.fail = ['custom', 500];
  await feed.start(); await feed.refresh();
  assert.deepEqual([feed.snapshot().designs, feed.snapshot().designsError, feed.snapshot().error, feed.snapshot().apps.length], [null, 'No answer.', '', 1]);
  world.fail = null;
  await feed.reloadDesigns();
  assert.deepEqual([feed.snapshot().designsError, feed.snapshot().designs.own, count('custom')], ['', [], 2]);
  world.fail = ['clients', 401];
  await feed.reloadDesigns();
  assert.deepEqual([feed.snapshot().designsError, world.expired], ['', 1]);
});

test('the client sends the routes the server has', async () => {
  const calls = [], client = createMaintenanceClient(async (...args) => { calls.push(args); return {}; });
  await client.publish(); await client.check(['a']); await client.turn('a', { enabled: true }); await client.limit('a', null); await client.save('client/c', { title: 'x' }); await client.remove('app/a');
  assert.deepEqual(calls, [['/maintenance/publish', {}, 'POST'], ['/maintenance/check', { siteIds: ['a'] }, 'POST'], ['/sites/a/maintenance', { enabled: true }, 'POST'], ['/sites/a/maintenance/limit', { limitMinutes: null }, 'PATCH'], ['/maintenance/designs/client/c', { title: 'x' }, 'PUT'], ['/maintenance/designs/app/a', undefined, 'DELETE']]);
});
