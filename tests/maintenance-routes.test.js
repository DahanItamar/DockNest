import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { app, db, engine, state, calls, hosts, hooks, addApp, settle, jobs, addJob, audits, wait } = f;
const listener = await listenAllowed(app); test.after(() => listener.close());
const base = `http://127.0.0.1:${listener.address().port}/api`;
const admin = f.user('admin'), operator = f.user('operator');
const send = async (who, method, route, body) => {
  const response = await fetch(base + route, { method, headers: who.headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), text = await response.text();
  assert.doesNotMatch(text, /192\.0\.2|ETIMEDOUT|\/var\/lib\/docknest\/maintenance|\/opt\/shop/, route + ' names no address or folder');
  return { status: response.status, body: text ? JSON.parse(text) : null };
};
const appOf = async (who, siteId) => (await send(who, 'GET', '/maintenance/apps')).body.apps.find(item => item.siteId === siteId);
test.beforeEach(() => { db.exec("DELETE FROM rate_limits;UPDATE jobs SET status='completed' WHERE status NOT IN ('completed','failed')"); hooks.before = async () => {}; });

test('on and off answer at once, run as jobs, and are recorded with the person who asked', async () => {
  const { siteId, host } = addApp(), route = `/sites/${siteId}/maintenance`;
  let response = await send(operator, 'POST', route, { enabled: true, limitMinutes: 60 });
  assert.equal(response.status, 202); assert.ok(response.body.id); assert.equal((await appOf(operator, siteId)).job.action, 'on'); assert.equal(host.flag, null);
  await settle();
  const view = await appOf(operator, siteId);
  assert.deepEqual([view.status, view.limitMinutes, view.job, view.canSetUp], ['on', 60, null, false]); assert.equal((await appOf(admin, siteId)).canSetUp, true);
  assert.equal(audits('maintenance.set', siteId)[0].actor, operator.userId);
  response = await send(admin, 'POST', route, { enabled: false }); assert.equal(response.status, 202, 'the body of an older browser tab still works'); await settle();
  assert.equal(host.flag, null); assert.equal(audits('maintenance.set', siteId).at(-1).actor, admin.userId);
});

test('publish first sends the newest page with the change', async () => {
  const { siteId, host } = addApp(); await send(operator, 'POST', `/sites/${siteId}/maintenance`, { enabled: true, publishFirst: true }); await settle();
  assert.match(host.page, /^[a-f0-9]{64}$/); const view = await appOf(operator, siteId); assert.deepEqual([view.status, view.oldDesign], ['on', false]); assert.ok(view.publishedAt);
});

test('the limit is changed or removed without asking the server', async () => {
  const { siteId } = addApp(), route = `/sites/${siteId}/maintenance`;
  assert.deepEqual(await send(operator, 'PATCH', route + '/limit', { limitMinutes: 30 }), { status: 409, body: { error: 'Maintenance is not on.' } });
  await send(operator, 'POST', route, { enabled: true }); await settle(); const before = calls.length;
  let response = await send(operator, 'PATCH', route + '/limit', { limitMinutes: 45 }); assert.equal(response.status, 200); assert.equal(response.body.limitMinutes, 45); assert.equal(Date.parse(response.body.endsAt), f.clock.ms + 45 * 60_000);
  response = await send(operator, 'PATCH', route + '/limit', { limitMinutes: null }); assert.deepEqual(response.body, { limitMinutes: null, endsAt: null }); assert.equal(calls.length, before);
  assert.equal(audits('maintenance.limit', siteId)[0].actor, operator.userId);
});

test('bad input is refused with 400 and unknown apps with 404', async () => {
  const { siteId } = addApp(), route = `/sites/${siteId}/maintenance`, unknown = randomUUID();
  for (const body of [{}, { enabled: 'yes' }, { enabled: true, limitMinutes: 4 }, { enabled: true, limitMinutes: 1441 }, { enabled: true, limitMinutes: 10.5 }, { enabled: true, directory: '/tmp' }, { enabled: true, publishFirst: 1 }]) assert.equal((await send(admin, 'POST', route, body)).status, 400, JSON.stringify(body));
  for (const body of [{}, { limitMinutes: '30' }, { limitMinutes: 30, more: 1 }]) assert.equal((await send(admin, 'PATCH', route + '/limit', body)).status, 400);
  for (const kind of ['check', 'publish']) {
    for (const body of [{ siteIds: [] }, { siteIds: ['x'] }, { siteIds: Array.from({ length: 501 }, () => unknown) }, { all: true }]) assert.equal((await send(admin, 'POST', '/maintenance/' + kind, body)).status, 400);
    assert.deepEqual(await send(admin, 'POST', '/maintenance/' + kind, { siteIds: [siteId, unknown] }), { status: 404, body: { error: 'App not found.' } });
    db.exec('DELETE FROM rate_limits');
  }
  for (const [method, path, body] of [['POST', '', { enabled: true }], ['PATCH', '/limit', { limitMinutes: 30 }], ['POST', '/deploy', {}], ['POST', '/setup', {}]]) assert.equal((await send(admin, method, `/sites/${unknown}/maintenance${path}`, body)).status, 404, path);
  assert.equal(jobs(siteId).length, 0);
});

test('check and publish are accepted for one app or all, by both roles', async () => {
  const { siteId } = addApp();
  assert.deepEqual(await send(operator, 'POST', '/maintenance/check', { siteIds: [siteId] }), { status: 202, body: { apps: 1 } });
  assert.deepEqual(await send(operator, 'POST', '/maintenance/publish', { siteIds: [siteId] }), { status: 202, body: { apps: 1, skipped: 0 } });
  assert.equal((await appOf(operator, siteId)).request, 'publish'); wait(1); await settle();
  assert.deepEqual([(await appOf(operator, siteId)).status, (await appOf(operator, siteId)).request], ['ready', null]);
  assert.equal((await send(admin, 'POST', '/maintenance/check')).status, 202);
});

test('each route has its own limit per person, and publishing one app counts with publishing all', async () => {
  const { siteId } = addApp(), route = `/sites/${siteId}/maintenance`;
  const spend = async (count, method, path, body) => { for (let index = 0; index < count; index++) assert.notEqual((await send(operator, method, path, body)).status, 429); assert.equal((await send(operator, method, path, body)).status, 429, path); assert.notEqual((await send(admin, method, path, body)).status, 429); };
  await spend(12, 'POST', '/maintenance/check', {}); await spend(30, 'POST', route, { enabled: false }); await spend(30, 'PATCH', route + '/limit', { limitMinutes: 30 });
  for (let index = 0; index < 5; index++) { await send(operator, 'POST', '/maintenance/publish', { siteIds: [siteId] }); await send(operator, 'POST', route + '/deploy', {}); }
  assert.equal((await send(operator, 'POST', '/maintenance/publish', {})).status, 429); assert.equal((await send(operator, 'POST', route + '/deploy', {})).status, 429);
});

test('an API token and a missing session reach none of the routes', async () => {
  const { siteId } = addApp();
  for (const [method, path] of [['GET', '/maintenance/apps'], ['POST', '/maintenance/check'], ['POST', '/maintenance/publish'], ['POST', `/sites/${siteId}/maintenance`], ['PATCH', `/sites/${siteId}/maintenance/limit`], ['POST', `/sites/${siteId}/maintenance/deploy`], ['POST', `/sites/${siteId}/maintenance/setup`]]) for (const headers of [{}, { Authorization: 'Bearer dnk_' + 'a'.repeat(40) }]) {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers } }); assert.ok([401, 403].includes(response.status), `${method} ${path} ${response.status}`);
  }
});

test('set up is for administrators, records its reason in a code and is refused while the page is on', async () => {
  const { siteId, host } = addApp({ ready: false }), route = `/sites/${siteId}/maintenance/setup`, remote = engine.transport.remote;
  assert.equal((await send(operator, 'POST', route, {})).status, 403);
  let failure = 'nginx is not running on this server, so DockNest cannot add the maintenance page by itself.';
  engine.transport.remote = async (server, request) => { if (request.operation !== 'setup-maintenance') return remote(server, request); if (failure) throw Object.assign(new Error(failure), { remoteReported: true }); host.ready = true; return { configured: true, files: ['/etc/nginx/conf.d/x.conf'] }; };
  try {
    for (const [message, code] of [[failure, 'no_host_nginx'], ["These domains were not found in the server's nginx files: a.example.invalid", 'domain_not_found'], ['The setup requires root access.', 'needs_root'], ['Visitors did not get the page.', 'test_failed'], ['something in /etc/nginx/conf.d/x.conf', 'other']]) {
      failure = message; const response = await send(admin, 'POST', route, {}); assert.equal(response.status, 422); assert.doesNotMatch(response.body.error, /\/etc/);
      assert.equal((await appOf(admin, siteId)).setupError, code); assert.equal(audits('maintenance.setup_failed', siteId).at(-1).detail.code, code);
    }
    failure = null; assert.deepEqual((await send(admin, 'POST', route, {})).body, { configured: true, alreadySetUp: false }); assert.equal((await appOf(admin, siteId)).setupError, null);
    wait(1); await settle(); await send(admin, 'POST', `/sites/${siteId}/maintenance`, { enabled: true }); await settle();
    db.exec('DELETE FROM rate_limits'); assert.deepEqual(await send(admin, 'POST', route, {}), { status: 409, body: { error: 'Turn maintenance off first.' } });
  } finally { engine.transport.remote = remote; }
});

test('an app cannot be removed, or moved to another server, domain or folder while a person holds its page', async () => {
  const { siteId, host } = addApp({ name: 'Held' }), other = f.addServer('Other'), saved = JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(siteId).config), serverId = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId).server_id;
  const body = (changes = {}, config = {}) => ({ serverId, name: 'Held', ...changes, config: { ...saved, healthUrl: 'https://shop.example.invalid/health', ...config } });
  await send(admin, 'POST', `/sites/${siteId}/maintenance`, { enabled: true });
  assert.equal((await send(admin, 'PATCH', '/sites/' + siteId, body())).status, 409, 'not while it is being switched'); assert.equal((await send(admin, 'DELETE', '/sites/' + siteId)).status, 409);
  await settle();
  for (const change of [body({ serverId: other }), body({}, { domains: ['new.example.invalid'] }), body({}, { maintenance: { ...saved.maintenance, directory: '/var/lib/docknest/maintenance/other' } }), body({}, { kind: 'static', documentRoot: '/var/www/shop', containers: [], composeFiles: [] })]) assert.deepEqual(await send(admin, 'PATCH', '/sites/' + siteId, change), { status: 409, body: { error: 'Turn maintenance off first.' } });
  assert.deepEqual(await send(admin, 'DELETE', '/sites/' + siteId), { status: 409, body: { error: 'Turn maintenance off first.' } });
  const allowed = await fetch(base + '/sites/' + siteId, { method: 'PATCH', headers: admin.headers, body: JSON.stringify(body({ name: 'Held again' })) }); assert.equal(allowed.status, 200, 'a wrong health address can still be corrected');
  assert.equal(state.stateOf(siteId).request, 'check');
  host.down = true; wait(1); await settle();
  assert.equal(state.stateOf(siteId).check_error, 'unreachable'); assert.equal((await send(admin, 'DELETE', '/sites/' + siteId)).status, 200, 'a server that is gone does not hold the app for ever');
});

test('changing the server of an app starts with an unknown state there', async () => {
  const { siteId } = addApp({ name: 'Mover' }), other = f.addServer('Other'), saved = JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(siteId).config);
  const response = await fetch(base + '/sites/' + siteId, { method: 'PATCH', headers: admin.headers, body: JSON.stringify({ serverId: other, name: 'Mover', config: { ...saved, healthUrl: 'https://shop.example.invalid/health' } }) }); assert.equal(response.status, 200, await response.text());
  assert.equal((await appOf(admin, siteId)).status, 'unknown'); assert.equal(state.stateOf(siteId).request, 'check');
});

test('the list says why an app waits, and holds static apps apart', async () => {
  const { siteId } = addApp(); const still = addApp({ kind: 'static' });
  addJob(siteId, 'recovery_required'); await send(admin, 'POST', `/sites/${siteId}/maintenance`, { enabled: false }); assert.equal((await appOf(admin, siteId)).waiting, null);
  db.prepare("UPDATE jobs SET details='{\"action\":\"end\"}' WHERE site_id=? AND type='maintenance'").run(siteId); assert.equal((await appOf(admin, siteId)).waiting, 'attention');
  addJob(siteId, 'running'); assert.equal((await appOf(admin, siteId)).waiting, 'job');
  const view = await appOf(admin, still.siteId); assert.deepEqual([view.status, view.canSetUp], ['not_needed', false]);
  assert.ok(hosts.size);
});
