import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { app, db, engine, state, checks, calls, addApp, addServer, settle, jobs, wait, at } = f;
const { currentPage, currentPages } = await import('../src/maintenance/current-page.js');
const { maintenancePage } = await import('../src/maintenance/page.js');
const { saveDesign, removeDesign } = await import('../src/maintenance/designs.js');
const { maintenanceDefaults } = await import('../shared/maintenance-design.js');
const listener = await listenAllowed(app); test.after(() => listener.close());
const admin = f.user('admin');
const send = async (method, route, body) => { const response = await fetch(`http://127.0.0.1:${listener.address().port}/api${route}`, { method, headers: admin.headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; };
const statuses = async (...apps) => { const list = (await send('GET', '/maintenance/apps')).body.apps; return apps.map(({ siteId }) => list.find(item => item.siteId === siteId).status); };
const named = (scope, target, businessName, extra = {}) => saveDesign({ scope, target }, { ...maintenanceDefaults, businessName, ...extra }, 'person');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const syncs = () => calls.filter(call => call.operation === 'maintenance-sync');
function threeApps() {
  const serverId = addServer(), clientId = randomUUID(), [own, ofClient, plain, other] = ['Own', 'Of client', 'Plain', 'Other'].map(name => addApp({ serverId, name }));
  db.prepare('INSERT INTO clients(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(clientId, 'Client', at(), at());
  for (const { siteId } of [own, ofClient]) db.prepare('INSERT INTO client_apps VALUES(?,?)').run(clientId, siteId);
  named('shared', null, 'For all'); named('client', clientId, 'For the client'); named('app', own.siteId, 'Only this app');
  return { clientId, own, ofClient, plain, other };
}
test.beforeEach(() => {
  db.exec("DELETE FROM rate_limits;DELETE FROM maintenance_designs;DELETE FROM maintenance_logos;DELETE FROM client_apps;DELETE FROM clients;DELETE FROM settings WHERE key='maintenance';DELETE FROM maintenance_state;INSERT OR IGNORE INTO site_archives(site_id,archived_at) SELECT id,'2026-12-01' FROM sites");
  calls.length = 0;
});

test('publishing to all gives every app its own page, and only the apps whose design changed then show an old design', async () => {
  const { clientId, own, ofClient, plain, other } = threeApps(), all = [own, ofClient, plain, other];
  assert.equal((await send('POST', '/maintenance/publish', {})).status, 202); await settle();
  for (const [{ siteId, host }, name] of [[own, 'Only this app'], [ofClient, 'For the client'], [plain, 'For all'], [other, 'For all']]) {
    const page = await maintenancePage(siteId); assert.ok(page.includes(`>${name}<`)); assert.equal(host.page, sha(page), name); assert.equal((await currentPage(siteId)).sha256, host.page);
  }
  assert.deepEqual(syncs().map(call => Object.keys(call.pages).length), [3], 'the page two apps share is sent once');
  assert.deepEqual(await statuses(...all), ['ready', 'ready', 'ready', 'ready']);
  named('client', clientId, 'New name'); assert.deepEqual(await statuses(...all), ['ready', 'old_design', 'ready', 'ready']);
  removeDesign({ scope: 'app', target: own.siteId }, 'person'); assert.deepEqual(await statuses(...all), ['old_design', 'old_design', 'ready', 'ready']);
  db.prepare('DELETE FROM client_apps WHERE site_id=?').run(ofClient.siteId); named('client', clientId, 'For all');
  named('shared', null, 'New for all'); assert.deepEqual(await statuses(...all), ['old_design', 'old_design', 'old_design', 'old_design']);
  wait(1); await send('POST', '/maintenance/publish', {}); await settle(); assert.deepEqual(await statuses(...all), ['ready', 'ready', 'ready', 'ready']); assert.equal(ofClient.host.page, plain.host.page);
});

test('turning on with the newest page, saving the page and set up send the page of that app, and the timed end sends none', async () => {
  const { own, ofClient } = threeApps(), remote = engine.transport.remote;
  assert.equal((await send('POST', `/sites/${own.siteId}/maintenance`, { enabled: true, limitMinutes: 5, publishFirst: true })).status, 202); await settle();
  const on = calls.find(call => call.operation === 'maintenance'), page = await maintenancePage(own.siteId);
  assert.deepEqual(Buffer.from(on.page, 'base64'), page); assert.equal(on.pageSha256, sha(page)); assert.deepEqual(await statuses(own), ['on']);
  calls.length = 0; wait(6); await settle(); assert.deepEqual(calls.map(call => [call.operation, call.enabled, 'page' in call]), [['maintenance', false, false]]); assert.equal(own.host.flag, null); assert.equal(own.host.page, sha(page));
  engine.transport.remote = async (server, request) => { if (request.operation !== 'setup-maintenance') return remote(server, request); calls.push(request); return { configured: true, files: [] }; };
  try {
    calls.length = 0;
    assert.equal((await send('POST', `/sites/${own.siteId}/maintenance/deploy`)).status, 200); assert.equal((await send('POST', `/sites/${ofClient.siteId}/maintenance/setup`, {})).status, 200);
    assert.deepEqual(calls.map(call => call.operation), ['deploy-maintenance', 'deploy-maintenance', 'setup-maintenance']);
    assert.deepEqual(Buffer.from(calls[0].html, 'base64'), page); assert.deepEqual(Buffer.from(calls[1].html, 'base64'), await maintenancePage(ofClient.siteId)); assert.notEqual(calls[0].html, calls[1].html);
  } finally { engine.transport.remote = remote; }
});

test('a page that cannot be made is named for its app only and never reported as a server that is down', async t => {
  t.mock.method(console, 'error', () => {});
  const { own, plain } = threeApps(), logo = 'a'.repeat(64);
  db.exec('PRAGMA ignore_check_constraints=ON'); db.prepare("INSERT INTO maintenance_logos VALUES(?,'image/png',16,16,?,?)").run(logo, Buffer.alloc(320_000), at()); db.exec('PRAGMA ignore_check_constraints=OFF');
  named('app', own.siteId, 'Only this app', { logo });
  assert.deepEqual([...(await currentPages([own.siteId, plain.siteId])).keys()], [plain.siteId]);
  await send('POST', '/maintenance/publish', {}); await settle();
  assert.deepEqual([state.stateOf(own.siteId).publish_error, state.stateOf(own.siteId).request, state.stateOf(own.siteId).check_error], ['other', null, null]);
  assert.deepEqual([state.stateOf(plain.siteId).publish_error, plain.host.page], [null, (await currentPage(plain.siteId)).sha256]);
  calls.length = 0; await send('POST', `/sites/${own.siteId}/maintenance`, { enabled: true, limitMinutes: 60, publishFirst: true }); await settle();
  const job = jobs(own.siteId).at(-1); assert.deepEqual([job.status, job.details.code, job.error], ['failed', 'publish_failed', 'The page could not be saved on the server, so maintenance was not turned on.']);
  assert.deepEqual([calls.length, own.host.flag, state.stateOf(own.siteId).limit_minutes, state.stateOf(own.siteId).check_error], [0, null, null, null]);
  for (const action of ['deploy', 'setup']) assert.deepEqual(await send('POST', `/sites/${own.siteId}/maintenance/${action}`, {}), { status: 409, body: { error: 'The maintenance page could not be created. Use a smaller logo or a shorter message, then try again.' } });
  assert.equal(calls.length, 0, 'nothing is sent');
  assert.equal(checks.maintenanceChecks.running, null);
});
