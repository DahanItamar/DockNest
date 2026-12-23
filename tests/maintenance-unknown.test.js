import test from 'node:test';
import assert from 'node:assert/strict';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { db, state, control, checks, clock, calls, hooks, addApp, settle, jobs, addJob, audits, wait } = f;
const { blockReason } = await import('../src/self-heal/engine.js');
const stateOf = state.stateOf, syncs = () => calls.filter(call => call.operation === 'maintenance-sync');
const lost = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
const pass = async (minutes, step = 5) => { for (let gone = 0; gone < minutes; gone += step) { wait(step); await settle(); } };
const press = async (siteId, body, actor = 'person') => { control.enqueueMaintenance(siteId, body, actor); await settle(); };
const loseAnswerOf = action => { let once = true; hooks.after = async (_server, request) => { if (once && request.operation === 'maintenance' && request.enabled === (action === 'on')) { once = false; throw lost(); } }; };
const upgraded = siteId => db.prepare("INSERT INTO maintenance_state(site_id,owner_hold,adopt_from,request,requested_at,requested_by,until_answered) VALUES(?1,1,?2,'check',?2,'upgrade',1)").run(siteId, f.at());
test.beforeEach(() => { db.exec("UPDATE jobs SET status='completed' WHERE status NOT IN ('completed','failed');DELETE FROM maintenance_state;INSERT OR IGNORE INTO site_archives(site_id,archived_at) SELECT id,'2026-12-01' FROM sites"); calls.length = 0; hooks.before = async () => {}; hooks.after = async () => {}; });

test('on with a limit whose answer is lost, with the server away for hours, still ends: the check goes on until the server answers', async () => {
  const { siteId, host } = addApp(); loseAnswerOf('on');
  hooks.before = async (_server, request) => { if (request.operation === 'maintenance-sync') throw lost(); };
  await press(siteId, { enabled: true, limitMinutes: 120 }); const asked = clock.ms;
  assert.equal(host.flag, 'manual'); assert.equal(jobs(siteId)[0].status, 'failed'); assert.deepEqual([stateOf(siteId).request, stateOf(siteId).check_error, stateOf(siteId).limit_minutes, stateOf(siteId).ends_at], ['check', 'unreachable', 120, null]);
  assert.equal(state.heldByPerson(siteId), true, 'the page may be up, so the app stays held');
  await pass(30); const tries = syncs().length; assert.ok(tries >= 4 && tries <= 7, `${tries} checks in half an hour`);
  hooks.before = async () => {}; await pass(60);
  assert.equal(stateOf(siteId).is_on, 1); assert.equal(Date.parse(stateOf(siteId).ends_at), asked + 120 * 60_000, 'the limit counts from when it was turned on');
  assert.equal(host.flag, 'manual'); await pass(35); assert.equal(host.flag, null); assert.equal(audits('maintenance.end_failed', siteId).length, 0);
});

test('when the limit passed while nobody could confirm it, one alert goes out and the end runs with its health check once the server answers', async () => {
  const { siteId, host } = addApp({ healthy: false }); loseAnswerOf('on');
  hooks.before = async (_server, request) => { if (request.operation === 'maintenance-sync') throw lost(); };
  await press(siteId, { enabled: true, limitMinutes: 60 });
  await pass(55); assert.equal(audits('maintenance.end_failed', siteId).length, 0);
  await pass(60 * 30); assert.deepEqual(audits('maintenance.end_failed', siteId), [{ actor: 'worker', detail: { code: 'unconfirmed', first: true } }]);
  const before = syncs().length; await pass(600); assert.ok(syncs().length - before <= 10, 'at most one check an hour');
  hooks.before = async () => {}; await pass(65);
  assert.equal(host.flag, 'manual', 'an unhealthy app stays closed'); assert.equal(stateOf(siteId).end_error, 'unhealthy');
  assert.equal(audits('maintenance.end_failed', siteId).filter(row => row.detail.first).length, 1, 'still one alert');
  host.healthy = true; await pass(65); assert.equal(host.flag, null); assert.equal(audits('maintenance.ended', siteId).at(-1).detail.afterProblem, true);
});

test('an unconfirmed limit survives a restart of DockNest at every point, and a page that is off after all gives the all-clear', async () => {
  const { siteId, host } = addApp(); host.down = true; control.enqueueMaintenance(siteId, { enabled: true, limitMinutes: 60 }, 'person');
  const job = control.claimMaintenance(); state.startTurningOn(siteId, 60); assert.equal(job.site_id, siteId);
  control.recoverInterruptedMaintenance(); await pass(180);
  assert.equal(stateOf(siteId).request, 'check'); assert.equal(audits('maintenance.end_failed', siteId).length, 1);
  host.down = false; await pass(65);
  assert.deepEqual([stateOf(siteId).is_on, stateOf(siteId).owner_hold, stateOf(siteId).limit_minutes, stateOf(siteId).request], [0, 0, null, null]);
  assert.equal(audits('maintenance.ended', siteId).length, 1);
});

test('a lost off is checked until the server answers, and a person who only asks for a check gets one try', async () => {
  const { siteId, host } = addApp(); await press(siteId, { enabled: true }); loseAnswerOf('off');
  hooks.before = async (_server, request) => { if (request.operation === 'maintenance-sync') throw lost(); };
  await press(siteId, { enabled: false }); await pass(30); assert.equal(stateOf(siteId).is_on, 1); assert.equal(stateOf(siteId).request, 'check');
  hooks.before = async () => {}; await pass(60); assert.equal(host.flag, null); assert.equal(stateOf(siteId).is_on, 0);
  const asked = addApp(); asked.host.down = true; checks.requestChecks([asked.siteId], 'person'); await settle(); const count = calls.length; await pass(300);
  assert.equal(calls.length, count); assert.equal(stateOf(asked.siteId).check_error, 'unreachable');
  asked.host.down = false; state.checkAfterJob(asked.siteId, false); await settle(); assert.equal(stateOf(asked.siteId).check_error, null, 'a finished backup asks again while the state is unknown');
});

test('a timed end that gave up because the server was away goes on when the server answers again', async () => {
  const { siteId, host } = addApp(); await press(siteId, { enabled: true, limitMinutes: 60 }); host.down = true; await pass(60 * 5);
  assert.equal(stateOf(siteId).end_tries, state.MAX_END_TRIES); assert.equal(audits('maintenance.end_failed', siteId).filter(row => row.detail.first).length, 1);
  host.down = false; await pass(65); assert.equal(host.flag, null);
});

test('a check while the helper still works on the app changes nothing and is tried again', async () => {
  const { siteId, host } = addApp(); await press(siteId, { enabled: true, limitMinutes: 60 }); const before = { ...stateOf(siteId) };
  host.locked = true; const flag = host.flag; host.flag = null; checks.requestChecks([siteId], 'person'); await settle();
  const { request, requested_at, requested_by, tried_at, check_tries, next_check_at, ...now } = stateOf(siteId), { request: _1, requested_at: _2, requested_by: _3, tried_at: _4, check_tries: _5, next_check_at: _6, ...old } = before;
  assert.deepEqual(now, old); assert.equal(request, 'check'); assert.equal(check_tries, 1); assert.equal(Date.parse(next_check_at), clock.ms + 30_000);
  host.locked = false; host.flag = flag; wait(1); await settle(); assert.deepEqual([stateOf(siteId).request, stateOf(siteId).is_on, stateOf(siteId).limit_minutes], [null, 1, 60]);
});

test('turning off while another task holds the app keeps the known state, hold and limit', async () => {
  const { siteId, host } = addApp(); await press(siteId, { enabled: true, limitMinutes: 60 });
  host.locked = true; const flag = host.flag; host.flag = null; await press(siteId, { enabled: false });
  assert.equal(jobs(siteId).at(-1).details.code, 'busy'); assert.deepEqual([stateOf(siteId).is_on, stateOf(siteId).owner_hold, stateOf(siteId).limit_minutes], [1, 1, 60]);
  host.flag = flag;
});

test('a busy app at the time limit is tried again quietly, and only a lasting one alerts', async () => {
  const { siteId, host } = addApp(); await press(siteId, { enabled: true, limitMinutes: 60 }); host.locked = true; wait(61); await settle();
  assert.deepEqual([stateOf(siteId).end_tries, stateOf(siteId).end_error, audits('maintenance.end_failed', siteId).length], [0, null, 0]);
  await pass(10, 1); assert.equal(audits('maintenance.end_failed', siteId).length, 0);
  host.locked = false; await pass(2, 1); assert.equal(host.flag, null);
  const stuck = addApp(); await press(stuck.siteId, { enabled: true, limitMinutes: 60 }); stuck.host.locked = true; wait(61); await pass(30, 1);
  assert.equal(audits('maintenance.end_failed', stuck.siteId).filter(row => row.detail.first).length, 1);
});

test('the check after an upgrade is tried until it is answered, and the flag of a failed backup is never taken for a page a person turned on', async () => {
  const { siteId, host } = addApp({ checked: false }); upgraded(siteId); host.down = true; await settle(); await pass(120);
  assert.equal(stateOf(siteId).request, 'check'); assert.equal(blockReason(siteId, clock.ms), 'maintenance');
  host.down = false; host.flag = 'job'; host.since = clock.ms - 600_000; const failed = addJob(siteId, 'recovery_required'); state.checkAfterJob(siteId, true);
  await settle(); assert.equal(syncs().at(-1).apps[0].ownerHold, undefined); assert.equal(host.flag, 'job');
  const again = addApp({ checked: false }); upgraded(again.siteId); again.host.down = true; await settle(); await pass(120);
  again.host.down = false; again.host.flag = 'job'; again.host.since = clock.ms - 600_000; await pass(65);
  assert.equal(syncs().at(-1).apps[0].ownerHold, true); assert.equal(again.host.flag, 'job', 'a flag made after the upgrade is not older than the upgrade');
  const real = addApp({ checked: false }); real.host.flag = 'job'; real.host.since = clock.ms - 3600_000; upgraded(real.siteId); await settle();
  assert.equal(real.host.flag, 'manual'); assert.deepEqual([stateOf(real.siteId).holder, stateOf(real.siteId).adopt_from], ['manual', null]); assert.ok(failed);
});

test('the hold of an upgrade stays until the server was told about it', async () => {
  const { siteId, host } = addApp({ checked: false }); host.flag = 'job'; host.since = clock.ms - 3600_000; upgraded(siteId); const failed = addJob(siteId, 'recovery_required');
  await settle(); assert.equal(syncs().at(-1).apps[0].ownerHold, undefined); assert.ok(stateOf(siteId).adopt_from); assert.deepEqual([stateOf(siteId).is_on, stateOf(siteId).holder, stateOf(siteId).request], [1, 'job', 'check']);
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(failed); await pass(2, 1);
  assert.equal(syncs().at(-1).apps[0].ownerHold, true); assert.deepEqual([host.flag, stateOf(siteId).adopt_from, stateOf(siteId).request], ['manual', null, null]);
  const off = addApp({ checked: false }); upgraded(off.siteId); addJob(off.siteId, 'recovery_required'); await settle(); assert.deepEqual([stateOf(off.siteId).adopt_from, stateOf(off.siteId).request], [null, null], 'a page that is off has nothing to take over');
});

test('open anyway that did not reach the app says that a normal turn-off can be tried again', async () => {
  for (const change of [{ locked: true }, { down: true }]) {
    const { siteId, host } = addApp({ healthy: false }); await press(siteId, { enabled: true }); await press(siteId, { enabled: false }); assert.doesNotMatch(jobs(siteId).at(-1).error, /normally/);
    Object.assign(host, change); await press(siteId, { enabled: false, openAnyway: true });
    assert.equal(jobs(siteId).at(-1).status, 'failed'); assert.match(jobs(siteId).at(-1).error, / You can try to turn maintenance off normally again\.$/);
  }
});

test('a page published by a person is recorded as theirs when a check is asked for meanwhile', async () => {
  const { siteId } = addApp(); checks.requestPublish([siteId], 'person'); state.requestCheck(siteId); await settle();
  assert.deepEqual(audits('maintenance.published', siteId).map(row => row.actor), ['person']);
});
