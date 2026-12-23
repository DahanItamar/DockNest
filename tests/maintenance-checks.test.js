import test from 'node:test';
import assert from 'node:assert/strict';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { db, state, control, checks, calls, hooks, addApp, addServer, settle, addJob, audits, wait } = f;
const { currentPage } = await import('../src/maintenance/current-page.js');
const stateOf = state.stateOf, syncs = () => calls.filter(call => call.operation === 'maintenance-sync');
const saveMessage = message => db.prepare("INSERT INTO settings VALUES('maintenance',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ title: 'Back soon', message, color: '#5E35B1' }));
test.beforeEach(() => { db.exec("UPDATE jobs SET status='completed' WHERE status NOT IN ('completed','failed');DELETE FROM maintenance_state;INSERT OR IGNORE INTO site_archives(site_id,archived_at) SELECT id,'2026-12-01' FROM sites"); calls.length = 0; hooks.before = async () => {}; });

test('publishing to all makes one connection per server and sends an equal page once', async () => {
  const servers = [addServer('One'), addServer('Two')], apps = Array.from({ length: 10 }, (_, index) => addApp({ serverId: servers[index % 2], name: 'App ' + index }));
  assert.deepEqual(checks.requestPublish(null, 'person'), { apps: 10, skipped: 0 });
  await settle();
  assert.equal(syncs().length, 2);
  for (const call of syncs()) { assert.equal(call.apps.length, 5); assert.equal(Object.keys(call.pages).length, 1); }
  const page = await currentPage(apps[0].siteId);
  for (const { siteId, host } of apps) {
    assert.equal(host.page, page.sha256); assert.equal(stateOf(siteId).page_sha256, page.sha256); assert.equal(stateOf(siteId).publish_error, null); assert.ok(stateOf(siteId).published_at);
    assert.deepEqual(audits('maintenance.published', siteId).map(row => row.actor), ['person']);
  }
  assert.deepEqual(db.prepare("SELECT actor,detail FROM audit_events WHERE action='maintenance.publish'").all().map(row => ({ ...row })), [{ actor: 'person', detail: '{"apps":10,"skipped":0}' }]);
  wait(5); checks.requestPublish(null, 'person'); await settle();
  assert.equal(audits('maintenance.published', apps[0].siteId).length, 1, 'already up to date is not a new publish');
  assert.ok(stateOf(apps[0].siteId).published_at < stateOf(apps[0].siteId).requested_at);
});

test('large sets are split at 100 apps and at 3 MB, and a different page is one more copy', () => {
  const serverId = addServer(), apps = Array.from({ length: 230 }, (_, index) => addApp({ serverId, name: 'App ' + index }));
  const rows = apps.map(({ siteId }) => ({ site_id: siteId, server_id: serverId, request: 'publish' })), shared = { sha256: 'a'.repeat(64), html: Buffer.alloc(65_000) };
  assert.deepEqual(checks.batches(rows, new Map(rows.map(row => [row.site_id, shared]))).map(batch => [batch.apps.length, Object.keys(batch.pages).length]), [[100, 1], [100, 1], [30, 1]]);
  const own = new Map(rows.slice(0, 40).map((row, index) => [row.site_id, { sha256: String(index).padStart(64, '0'), html: Buffer.alloc(222_000) }]));
  const parts = checks.batches(rows.slice(0, 40), own);
  assert.ok(parts.length >= 4); assert.equal(parts.reduce((sum, part) => sum + part.apps.length, 0), 40);
  for (const part of parts) { assert.ok(Buffer.byteLength(JSON.stringify({ operation: 'maintenance-sync', apps: part.apps, pages: part.pages })) <= checks.SYNC_LIMITS.bytes); assert.deepEqual(Object.keys(part.pages).sort(), part.apps.map(app => app.page).sort()); }
});

test('three servers at a time, and one that is down makes only its own apps unknown', async () => {
  let running = 0, most = 0;
  hooks.before = async () => { most = Math.max(most, ++running); await new Promise(done => setTimeout(done, 15)); running--; };
  const apps = Array.from({ length: 7 }, () => addApp()); apps[2].host.down = true;
  checks.requestPublish(null, 'person'); await settle();
  assert.equal(most, 3);
  for (const [index, { siteId }] of apps.entries()) assert.deepEqual([stateOf(siteId).check_error, stateOf(siteId).publish_error], index === 2 ? ['unreachable', 'unreachable'] : [null, null]);
  assert.equal(stateOf(apps[2].siteId).ready, 1, 'the last known state is kept');
  assert.deepEqual(audits('maintenance.publish_failed', apps[2].siteId).map(row => row.detail), [{ code: 'unreachable' }]);
  apps[2].host.down = false; calls.length = 0; wait(1); checks.requestPublish([apps[2].siteId], 'person'); await settle();
  assert.deepEqual(syncs().map(call => call.apps.map(app => app.id)), [[apps[2].siteId]], 'retry sends only the failed app');
  assert.equal(stateOf(apps[2].siteId).publish_error, null);
});

test('apps of one dead server that were asked at different times are checked together', async () => {
  const serverId = addServer(), apps = Array.from({ length: 40 }, (_, index) => addApp({ serverId, name: 'App ' + index, down: true }));
  for (const { siteId } of apps) { state.requestCheck(siteId); await settle(); wait(0.5); }
  calls.length = 0; for (let minute = 0; minute < 24 * 60; minute++) { wait(1); await settle(); }
  assert.ok(syncs().length <= 40, `${syncs().length} connections in a day`); assert.ok(syncs().every(call => call.apps.length === 40));
  assert.ok(syncs().length >= 23, 'it is still asked every hour');
});

test('servers that do not answer never hold up the check of one that does', async () => {
  const dead = Array.from({ length: 5 }, () => addApp({ down: true })); for (const { siteId } of dead) { state.requestCheck(siteId); } await settle(); wait(1);
  let release; const held = new Promise(done => { release = done; }), waiting = new Set(dead.map(item => item.serverId)); hooks.before = async server => { if (waiting.has(server.id)) await held; };
  calls.length = 0; checks.tickChecks(); const good = addApp(); checks.requestChecks([good.siteId], 'person'); checks.tickChecks();
  await new Promise(done => setTimeout(done, 20)); const asked = syncs().length, left = stateOf(good.siteId).request; release(); await settle();
  assert.equal(left, null, 'answered while the others still wait'); assert.ok(asked <= 3); assert.equal(new Set(syncs().map(call => call.serverId)).size, 6);
});

test('one app that fails does not stop the others on its server', async () => {
  const serverId = addServer(), good = addApp({ serverId }), full = addApp({ serverId, code: 'disk_full' }), bare = addApp({ serverId, ready: false });
  checks.requestPublish(null, 'person'); await settle();
  assert.deepEqual([good, full, bare].map(({ siteId }) => stateOf(siteId).publish_error), [null, 'disk_full', 'not_set_up']);
  assert.equal(audits('maintenance.publish_failed', bare.siteId).length, 0, 'not set up is a skip, not a failure');
  assert.equal(stateOf(bare.siteId).check_error, null);
});

test('static, moving and changing apps are skipped with their reason and nothing is sent to them', async () => {
  const fixed = addApp({ kind: 'static' }), moving = addApp(), changing = addApp(); f.addMove(moving); f.addEdit(changing);
  assert.deepEqual(checks.requestPublish(null, 'person'), { apps: 0, skipped: 3 }); await settle();
  assert.deepEqual([fixed, moving, changing].map(({ siteId }) => stateOf(siteId).publish_error), ['static', 'moving', 'editing']);
  assert.equal(syncs().length, 0);
});

test('a restart in the middle continues, and the newest saved design wins', async () => {
  const { siteId, host } = addApp();
  saveMessage('First text'); checks.requestPublish(null, 'person');
  checks.maintenanceChecks.active = () => false; assert.equal(checks.tickChecks(), null); assert.equal(stateOf(siteId).request, 'publish');
  saveMessage('Second text'); checks.maintenanceChecks.active = () => true; await settle();
  assert.equal(host.page, (await currentPage(siteId)).sha256);
});

test('publishing never touches a page that is on, and a press during the send is not lost', async () => {
  const { siteId, host } = addApp(); control.enqueueMaintenance(siteId, { enabled: true, limitMinutes: 60 }, 'person'); await settle();
  let pressed = false; const since = host.since;
  hooks.before = async () => { if (pressed) return; pressed = true; wait(1); saveMessage('Newer text'); checks.requestPublish([siteId], 'second'); };
  wait(1); checks.requestPublish([siteId], 'first'); await checks.tickChecks();
  assert.equal(stateOf(siteId).request, 'publish', 'the second press still waits');
  wait(1); await settle();
  assert.equal(host.page, (await currentPage(siteId)).sha256); assert.deepEqual([host.flag, host.since], ['manual', since]); assert.equal(stateOf(siteId).limit_minutes, 60);
  assert.deepEqual(audits('maintenance.published', siteId).map(row => row.actor), ['first', 'second']);
});

test('an answer for an app that moved to another server, was removed or was switched meanwhile is not used', async () => {
  const moved = addApp(), other = addServer('Other');
  hooks.before = async server => { if (server.id === other) moved.host.flag = null; else db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(other, moved.siteId); };
  moved.host.flag = 'manual'; moved.host.since = f.clock.ms; checks.requestChecks([moved.siteId], 'person'); await settle();
  assert.equal(stateOf(moved.siteId).is_on, 0); assert.deepEqual(syncs().map(call => call.serverId), [moved.serverId, other], 'the new server is asked instead');
  const switched = addApp(); hooks.before = async (_server, request) => { if (request.operation !== 'maintenance-sync') return; if (stateOf(switched.siteId).is_on) { switched.host.flag = 'manual'; return; } wait(1); switched.host.flag = 'manual'; switched.host.since = f.clock.ms; state.recordState(switched.siteId, { ready: true, on: true, holder: 'manual', onForSeconds: 0 }); switched.host.flag = null; };
  checks.requestChecks([switched.siteId], 'person'); await checks.tickChecks();
  assert.equal(stateOf(switched.siteId).is_on, 1, 'the newer answer stays');
  const removed = addApp(); hooks.before = async () => {}; checks.requestPublish([removed.siteId], 'person');
  db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(removed.siteId, f.at()); calls.length = 0; checks.tickChecks(); await checks.maintenanceChecks.running;
  assert.ok(!syncs().some(call => call.apps.some(app => app.id === removed.siteId))); assert.equal(stateOf(removed.siteId).publish_error, 'removed');
});

test('a page that a job turned on during the upgrade is not taken over while the app works', async () => {
  const { siteId } = addApp(), ask = db.prepare("UPDATE maintenance_state SET owner_hold=1,adopt_from=?,request='check',next_check_at=NULL WHERE site_id=?"); ask.run(f.at(), siteId);
  const working = addJob(siteId, 'running'); await checks.tickChecks(); assert.equal(syncs().at(-1).apps[0].ownerHold, undefined);
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(working); ask.run(f.at(), siteId);
  await checks.tickChecks(); assert.equal(syncs().at(-1).apps[0].ownerHold, true);
});

test('the request holds only what the helper needs, and nothing polls when nobody asked', async () => {
  const { siteId } = addApp(); checks.requestChecks([siteId], 'person'); await settle();
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(syncs()[0].apps[0].config))).sort(), ['composeFiles', 'maintenance', 'stagingRoot']);
  calls.length = 0; for (let index = 0; index < 20; index++) { wait(60); await settle(); } assert.equal(calls.length, 0);
});
