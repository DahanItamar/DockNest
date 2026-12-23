import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { db, engine, state, control, clock, calls, hooks, addApp, settle, jobs, addJob, audits, wait } = f;
const { CLAIMABLE_JOB_SQL, CLAIMABLE_HEAL_SQL, CLAIMABLE_MAINTENANCE_SQL } = await import('../src/job-claim.js');
const stateOf = state.stateOf, minutesLeft = siteId => Math.round((Date.parse(stateOf(siteId).ends_at) - clock.ms) / 60_000);
const turnOn = async (siteId, limitMinutes = null, actor = 'person') => { control.enqueueMaintenance(siteId, { enabled: true, limitMinutes }, actor); await settle(); };
const endJobs = siteId => jobs(siteId).filter(job => job.details.action === 'end');
const finishAll = () => db.exec("UPDATE jobs SET status='completed',stage='completed' WHERE status NOT IN ('completed','failed')");
const claimable = (sql, jobId) => db.prepare(sql.replace(/ORDER BY[\s\S]*$/, '')).all().some(job => job.id === jobId);
test.beforeEach(() => { finishAll(); hooks.before = async () => {}; clock.serverOffset = 0; db.exec('DELETE FROM maintenance_state'); });

test('turning on records who asked, when and for how long, and turning off clears it', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 60);
  assert.equal(host.flag, 'manual');
  const row = stateOf(siteId);
  assert.deepEqual([row.is_on, row.holder, row.owner_hold, row.limit_minutes, minutesLeft(siteId)], [1, 'manual', 1, 60, 60]);
  assert.deepEqual(audits('maintenance.set', siteId), [{ actor: 'person', detail: { enabled: true, limitMinutes: 60 } }]);
  control.enqueueMaintenance(siteId, { enabled: false }, 'other'); await settle();
  assert.equal(host.flag, null);
  assert.deepEqual([stateOf(siteId).is_on, stateOf(siteId).owner_hold, stateOf(siteId).ends_at], [0, 0, null]);
  assert.deepEqual(audits('maintenance.set', siteId).at(-1), { actor: 'other', detail: { enabled: false } });
});

test('without a limit nothing ever ends by itself', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId); wait(60 * 24 * 30); await settle();
  assert.equal(host.flag, 'manual'); assert.equal(endJobs(siteId).length, 0);
});

test('an app whose page is not set up is refused before the server is asked, and also when only the server knows', async () => {
  const known = addApp({ ready: false }), unknown = addApp({ ready: false, checked: false }), before = calls.length;
  assert.throws(() => control.enqueueMaintenance(known.siteId, { enabled: true }, 'person'), error => error.status === 409 && error.message === 'Set up the maintenance page first.');
  assert.equal(calls.length, before); assert.equal(jobs(known.siteId).length, 0);
  assert.equal(stateOf(known.siteId).request, 'check', 'an old answer corrects itself');
  await turnOn(unknown.siteId);
  const [job] = jobs(unknown.siteId);
  assert.deepEqual([job.status, job.details.code], ['failed', 'not_set_up']); assert.match(job.error, /not set up/);
  assert.equal(unknown.host.flag, null); assert.equal(audits('maintenance.set', unknown.siteId).length, 0, 'nothing is reported as done');
  assert.equal(stateOf(unknown.siteId).ends_at, null);
});

test('a health address that shows the maintenance page is reported as a failure with its reason', async () => {
  const { siteId } = addApp({ code: 'health_behind_page' });
  await turnOn(siteId, 60);
  assert.match(jobs(siteId)[0].error, /health address shows the maintenance page/); assert.equal(stateOf(siteId).is_on, 0);
});

test('every reason to refuse has its own plain sentence', () => {
  const refuse = (siteId, enabled = true) => { try { control.enqueueMaintenance(siteId, { enabled }, 'person'); return null; } catch (error) { return [error.status, error.message]; } };
  const { siteId } = addApp();
  addJob(siteId, 'running'); assert.deepEqual(refuse(siteId), [409, 'A job of this app is running. Try again when it ends.']); assert.deepEqual(refuse(siteId, false), [409, 'A job of this app is running. Try again when it ends.']);
  finishAll(); addJob(siteId, 'recovery_required'); assert.deepEqual(refuse(siteId), [409, 'A job of this app needs attention first. See Jobs.']); assert.equal(refuse(siteId, false), null, 'off is allowed during recovery');
  finishAll(); state.recordState(siteId, { ready: true, on: true, holder: 'manual', onForSeconds: 5 }); assert.deepEqual(refuse(siteId), [409, 'Maintenance is already on.']);
  state.recordFailure(siteId, 'unreachable'); assert.equal(refuse(siteId), null, 'an unknown state is tried');
  assert.equal(refuse(addApp({ kind: 'static' }).siteId)[0], 400);
  const moving = addApp(); f.addMove(moving);
  assert.deepEqual(refuse(moving.siteId, false), [409, 'This app is being moved. Try again when the move ends.']);
  const changing = addApp(); f.addEdit(changing); assert.deepEqual(refuse(changing.siteId, false), [409, 'This app is being changed. Try again when the change ends.']);
  const removed = addApp(); db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(removed.siteId, f.at());
  assert.deepEqual(refuse(removed.siteId), [409, 'This app was removed from active apps.']);
});

test('claims wait for running work of the same app only, and never for queued work', () => {
  const { siteId, serverId } = addApp(), other = addApp({ serverId, name: 'Wiki' });
  const mine = action => { finishAll(); return addJob(siteId, 'maintenance_queued', { type: 'maintenance', details: { action } }); };
  for (const [status, type] of [['running', 'backup'], ['move_running', 'site-move'], ['edit_running', 'site-edit'], ['edit_waiting', 'site-edit'], ['heal_running', 'self-heal']]) for (const action of ['on', 'off', 'end']) {
    const jobId = mine(action); addJob(siteId, status, { type });
    assert.equal(claimable(CLAIMABLE_MAINTENANCE_SQL, jobId), false, `${action} waits for ${status}`);
  }
  for (const [action, allowed] of [['on', false], ['end', false], ['off', true]]) { const jobId = mine(action); addJob(siteId, 'recovery_required'); assert.equal(claimable(CLAIMABLE_MAINTENANCE_SQL, jobId), allowed, `${action} while a job needs attention`); }
  for (const status of ['queued', 'heal_queued', 'edit_queued', 'move_queued']) { const jobId = mine('end'); addJob(siteId, status, { type: 'backup' }); assert.equal(claimable(CLAIMABLE_MAINTENANCE_SQL, jobId), true, 'never waits for ' + status); }
  const jobId = mine('end'); addJob(other.siteId, 'running');
  assert.equal(claimable(CLAIMABLE_MAINTENANCE_SQL, jobId), true, 'a long backup of another app on the same server does not delay it');
});

test('new work of the app waits for its maintenance step, work of other apps does not, and a stuck end blocks nothing', () => {
  const { siteId, serverId } = addApp(), other = addApp({ serverId, name: 'Wiki' });
  const backup = addJob(siteId, 'queued'), heal = addJob(siteId, 'heal_queued', { type: 'self-heal' }), theirs = addJob(other.siteId, 'queued');
  assert.equal(claimable(CLAIMABLE_JOB_SQL, backup), true);
  for (const status of ['maintenance_queued', 'maintenance_running']) {
    const step = addJob(siteId, status, { type: 'maintenance', details: { action: 'end' } });
    assert.deepEqual([claimable(CLAIMABLE_JOB_SQL, backup), claimable(CLAIMABLE_HEAL_SQL, heal), claimable(CLAIMABLE_JOB_SQL, theirs)], [false, false, true], status);
    db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(step);
  }
  assert.equal(claimable(CLAIMABLE_JOB_SQL, backup), true);
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(heal);
  addJob(siteId, 'recovery_required', { type: 'restore' }); addJob(siteId, 'maintenance_queued', { type: 'maintenance', details: { action: 'end' } });
  const elsewhere = addJob(siteId, 'queued', { type: 'restore', details: { targetServerId: f.addServer('Elsewhere') } });
  assert.equal(claimable(CLAIMABLE_MAINTENANCE_SQL, db.prepare("SELECT id FROM jobs WHERE status='maintenance_queued'").get().id), false);
  assert.equal(claimable(CLAIMABLE_JOB_SQL, elsewhere), true, 'a restore to another server can still help the app');
});

test('the limit is reached during a backup: the end waits, then runs before the next queued backup', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 30);
  const running = addJob(siteId, 'running'); wait(45); await settle();
  assert.equal(host.flag, 'manual'); assert.equal(endJobs(siteId)[0].status, 'maintenance_queued');
  const next = addJob(siteId, 'queued');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(running);
  assert.equal(claimable(CLAIMABLE_JOB_SQL, next), false, 'the next backup lets the end go first');
  await settle();
  assert.equal(host.flag, null); assert.equal(claimable(CLAIMABLE_JOB_SQL, next), true);
  assert.deepEqual(audits('maintenance.ended', siteId), [{ actor: 'worker', detail: { limitMinutes: 30 } }]);
});

test('a job that needs attention at the limit keeps the page up until it is solved', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 30); const stuck = addJob(siteId, 'recovery_required'); wait(60); await settle();
  assert.equal(host.flag, 'manual'); assert.equal(endJobs(siteId).length, 0);
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(stuck); await settle();
  assert.equal(host.flag, null);
});

test('a failed Off names the containers that are not running, and nothing else the server sends', async () => {
  const { siteId, host } = addApp({ healthy: false, stopped: ['shop-db-1'] });
  const error = () => db.prepare("SELECT error FROM jobs WHERE site_id=? AND type='maintenance' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(siteId).error;
  await turnOn(siteId, 30); wait(30); await settle();
  assert.equal(error(), 'DockNest did not find container shop-db-1 running. The maintenance page stays up.');
  for (const [stopped, text] of [[['shop-db-1', 'shop-web-1'], 'DockNest did not find containers shop-db-1, shop-web-1 running. The maintenance page stays up.'],
    [['/etc/passwd', 7, '<b>'], 'The app did not pass its health check. The maintenance page stays up.'], ['shop-db-1', 'The app did not pass its health check. The maintenance page stays up.']]) {
    host.stopped = stopped; control.enqueueMaintenance(siteId, { enabled: false }, 'admin'); await settle(); assert.equal(error(), text);
  }
});

test('an end that fails keeps the page up, alerts once, retries after 1, 5, 15, 30 and 60 minutes and then waits for a person', async () => {
  const { siteId, host } = addApp({ healthy: false });
  await turnOn(siteId, 30); wait(30); await settle();
  assert.equal(host.flag, 'manual'); assert.equal(stateOf(siteId).end_error, 'unhealthy');
  for (const minutes of [1, 5, 15, 30, 60]) {
    const before = endJobs(siteId).length;
    wait(minutes - 0.5); await settle(); assert.equal(endJobs(siteId).length, before, `not before ${minutes} minutes`);
    wait(0.5); await settle(); assert.equal(endJobs(siteId).length, before + 1, `again after ${minutes} minutes`);
  }
  assert.equal(stateOf(siteId).end_tries, state.MAX_END_TRIES); assert.equal(stateOf(siteId).next_try_at, null);
  wait(60 * 24); await settle();
  assert.equal(endJobs(siteId).length, 6); assert.equal(host.flag, 'manual');
  assert.deepEqual(audits('maintenance.end_failed', siteId).map(row => [row.detail.code, row.detail.try, row.detail.first === true]), [1, 2, 3, 4, 5, 6].map(number => ['unhealthy', number, number === 1]));
  host.healthy = true; f.checks.requestChecks([siteId], 'person'); await settle();
  assert.equal(host.flag, null, 'Check again gives it new tries');
  assert.deepEqual(audits('maintenance.ended', siteId)[0].detail, { limitMinutes: 30, afterProblem: true });
});

test('an unreachable server at the limit is tried again and the state is unknown meanwhile', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 30); host.down = true; wait(30); await settle();
  assert.deepEqual([stateOf(siteId).end_error, stateOf(siteId).check_error, stateOf(siteId).is_on], ['unreachable', 'unreachable', 1]);
  host.down = false; wait(1); await settle(); assert.equal(host.flag, null);
});

test('a clock that jumps forward ends nothing early: the server says not due, once', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 60);
  wait(600); clock.serverOffset = -599 * 60_000; await settle();
  assert.equal(host.flag, 'manual'); assert.equal(endJobs(siteId).length, 1); assert.equal(minutesLeft(siteId), 59);
  await settle(); assert.equal(endJobs(siteId).length, 1, 'it is not asked again at once');
  wait(59); await settle(); assert.equal(host.flag, null, 'it ends after the time that was really left');
  assert.equal(audits('maintenance.end_failed', siteId).length, 0, 'not due is no problem to report');
});

test('a server clock that jumps back delays the end once and never for ever', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 60); clock.serverOffset = -30 * 24 * 60 * 60_000;
  wait(60); await settle(); assert.equal(host.flag, 'manual');
  wait(60); await settle(); assert.equal(host.flag, null);
});

test('a clock that jumps back shortens the wait to the limit', async () => {
  const { siteId } = addApp();
  await turnOn(siteId, 60); clock.ms -= 48 * 60 * 60_000; control.queueDueEnds();
  assert.equal(minutesLeft(siteId), 60);
  clock.ms += 48 * 60 * 60_000;
});

test('DockNest off at the limit: the page stays up and ends as soon as DockNest is back', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 30); wait(60 * 9); assert.equal(host.flag, 'manual'); await settle(); assert.equal(host.flag, null);
});

test('the worker is stopped before the server is asked, while it works and after it answered: each time the state is found again', async () => {
  for (const moment of ['before', 'during', 'after']) for (const action of ['on', 'off', 'end']) {
    const { siteId, host } = addApp(), label = `${action} ${moment}`;
    if (action !== 'on') await turnOn(siteId, 30);
    if (action === 'end') { wait(30); control.queueDueEnds(); } else control.enqueueMaintenance(siteId, { enabled: action === 'on', limitMinutes: action === 'on' ? 30 : undefined }, 'person');
    const job = control.claimMaintenance(); assert.equal(job.site_id, siteId);
    if (action === 'on') state.setLimit(siteId, 30, null);
    if (moment !== 'before') { host.flag = action === 'on' ? 'manual' : moment === 'during' ? 'manual' : null; host.since = action === 'on' ? clock.ms : host.since; }
    wait(2); control.recoverInterruptedMaintenance();
    const failed = jobs(siteId).at(-1);
    assert.deepEqual([failed.status, failed.details.code], ['failed', 'interrupted'], label);
    await settle(); const left = action === 'on' && host.flag ? minutesLeft(siteId) : null; wait(1); await settle();
    const row = stateOf(siteId);
    assert.equal(row.request, null, label); assert.equal(Boolean(row.is_on), Boolean(host.flag), label + ': the state is what the server says');
    if (action === 'on' && moment !== 'before') assert.equal(left, 28, label + ': the limit counts from when the page went on');
    if (action === 'end') assert.equal(host.flag, null, label + ': the end is done by the next worker');
    if (action === 'off' && moment !== 'after') assert.equal(host.flag, 'manual', label);
    finishAll(); db.exec('DELETE FROM maintenance_state');
  }
});

test('an answer that arrives after the job was closed changes nothing', async () => {
  const { siteId } = addApp();
  control.enqueueMaintenance(siteId, { enabled: true }, 'person');
  hooks.before = async () => { db.prepare("UPDATE jobs SET status='failed',stage='failed' WHERE site_id=?").run(siteId); };
  const job = control.claimMaintenance(); await control.executeMaintenance(job);
  assert.equal(stateOf(siteId).is_on, 0); assert.equal(jobs(siteId)[0].status, 'failed'); assert.equal(audits('maintenance.set', siteId).length, 0);
});

test('the limit can be changed or removed while on, also while the end is queued', async () => {
  const { siteId, host } = addApp({ healthy: false });
  await turnOn(siteId, 30); wait(30); await settle(); assert.equal(stateOf(siteId).end_tries, 1);
  control.changeLimit(siteId, 120, 'person');
  assert.deepEqual([minutesLeft(siteId), stateOf(siteId).end_tries, stateOf(siteId).end_error, stateOf(siteId).alerted_at], [120, 0, null, null]);
  addJob(siteId, 'running'); wait(120); await settle();
  assert.equal(endJobs(siteId).at(-1).status, 'maintenance_queued');
  control.changeLimit(siteId, null, 'person');
  assert.equal(endJobs(siteId).at(-1).stage, 'skipped'); finishAll(); host.healthy = true; wait(500); await settle();
  assert.equal(host.flag, 'manual', 'no limit means it stays on');
  assert.deepEqual(audits('maintenance.limit', siteId).map(row => [row.actor, row.detail.limitMinutes]), [['person', 120], ['person', null]]);
  const off = addApp(); assert.throws(() => control.changeLimit(off.siteId, 30, 'person'), { message: 'Maintenance is not on.' });
});

test('turning on with a limit while the page is on already and the state is unknown counts from now', async () => {
  const known = addApp(); await turnOn(known.siteId); wait(300); state.recordFailure(known.siteId, 'unreachable');
  await turnOn(known.siteId, 60);
  assert.equal(minutesLeft(known.siteId), 60); assert.equal(known.host.flag, 'manual'); assert.equal(endJobs(known.siteId).length, 0);
  wait(59); await settle(); assert.equal(known.host.flag, 'manual'); wait(2); await settle(); assert.equal(known.host.flag, null);
  const unseen = addApp(); unseen.host.flag = 'manual'; unseen.host.since = clock.ms - 300 * 60_000;
  await turnOn(unseen.siteId, 60);
  assert.equal(minutesLeft(unseen.siteId), 60); assert.equal(unseen.host.flag, 'manual'); assert.equal(endJobs(unseen.siteId).length, 0);
});

test('turning on that fails keeps the limit the page had, and never gives it a new one', async () => {
  for (const [had, asked] of [[120, null], [120, 30], [null, 30]]) {
    const { siteId, host } = addApp(); await turnOn(siteId, had); wait(45); state.recordFailure(siteId, 'unreachable'); host.code = 'busy';
    await turnOn(siteId, asked);
    assert.deepEqual([stateOf(siteId).limit_minutes, stateOf(siteId).ends_at && minutesLeft(siteId)], [had, had && 75], `had ${had}, asked ${asked}`);
    assert.equal(host.flag, 'manual'); assert.equal(endJobs(siteId).length, 0);
  }
});

test('two people at once: the last press wins and only one job of the app is active', async () => {
  const { siteId, host } = addApp();
  control.enqueueMaintenance(siteId, { enabled: true }, 'first'); control.enqueueMaintenance(siteId, { enabled: false }, 'second');
  assert.deepEqual(jobs(siteId).map(job => [job.details.action, job.status, job.stage]), [['on', 'completed', 'skipped'], ['off', 'maintenance_queued', 'queued']]);
  await settle(); assert.equal(host.flag, null);
  control.enqueueMaintenance(siteId, { enabled: true }, 'first');
  let refused; hooks.before = async () => { try { control.enqueueMaintenance(siteId, { enabled: false }, 'second'); } catch (error) { refused ??= error.message; } };
  await settle(); assert.equal(refused, 'A job of this app is running. Try again when it ends.'); assert.equal(host.flag, 'manual');
});

test('a flag removed or created by hand is found by the next check', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 60); host.flag = null; f.checks.requestChecks([siteId], 'person'); await settle();
  assert.deepEqual([stateOf(siteId).is_on, stateOf(siteId).owner_hold, stateOf(siteId).ends_at], [0, 0, null]);
  wait(120); await settle(); assert.equal(endJobs(siteId).length, 0);
  host.flag = 'job'; host.since = clock.ms; f.checks.requestChecks([siteId], 'person'); await settle();
  assert.deepEqual([stateOf(siteId).is_on, stateOf(siteId).holder, stateOf(siteId).owner_hold], [1, 'job', 0]);
});

test('an end never touches a page that a job holds', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 30); host.flag = 'job'; wait(30); await settle();
  assert.equal(host.flag, 'job'); assert.equal(endJobs(siteId).at(-1).stage, 'skipped'); assert.equal(audits('maintenance.end_failed', siteId).length, 0);
});

test('no more than three maintenance steps run at once', async () => {
  let running = 0, most = 0;
  hooks.before = async () => { most = Math.max(most, ++running); await new Promise(done => setTimeout(done, 15)); running--; };
  const serverId = f.addServer('Busy');
  for (let index = 0; index < 8; index++) control.enqueueMaintenance(addApp({ serverId, name: 'App ' + index }).siteId, { enabled: true }, 'person');
  await settle(); assert.equal(most, 3);
});

test('nothing new starts while an upgrade holds the jobs', async () => {
  const { siteId, host } = addApp();
  await turnOn(siteId, 30); wait(30);
  db.prepare("INSERT INTO settings VALUES('deployment_hold','true')").run(); assert.equal(control.queueDueEnds(), 0); assert.throws(() => control.enqueueMaintenance(siteId, { enabled: false }, 'person'));
  db.prepare("DELETE FROM settings WHERE key='deployment_hold'").run(); await settle(); assert.equal(host.flag, null);
});

test('a backup tells the server when a person holds the page, and the state is checked again when the backup fails', async () => {
  const { siteId, host } = addApp(), remote = engine.transport.remote, captures = []; let fails = false;
  engine.transport.remote = async (server, request) => {
    if (request.operation === 'plan') return { fingerprint: 'plan' };
    if (request.operation === 'capture') { captures.push(request); if (fails) throw Object.assign(new Error('The app did not stop.'), { remoteReported: true }); return { remotePath: '/var/lib/docknest/job/payload.tar.gz', root: '/var/lib/docknest/' + request.job, manifest: { kind: 'docker', complete: true, capturedAt: Date.now() / 1000, downtimeSeconds: 1, originalImages: [], architecture: 'amd64', containers: [], consistency: { status: 'passed' } } }; }
    if (request.operation === 'list-staging') return { root: '/var/lib/docknest', jobs: [] };
    return request.operation.startsWith('maintenance') ? remote(server, request) : {};
  };
  engine.transport.download = async (_server, _path, output) => { output.end(Buffer.from('authenticated fixture payload')); };
  const backup = async () => { engine.enqueueBackup(siteId, 'person'); const job = engine.claimJob(); await engine.executeJob(job); return db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status; };
  try {
    assert.equal(await backup(), 'completed'); assert.equal('ownerHold' in captures[0], false);
    await turnOn(siteId, 60); assert.equal(await backup(), 'completed'); assert.equal('ownerHold' in captures[1], false, 'the flag itself says who holds the page');
    db.prepare('UPDATE maintenance_state SET adopt_from=? WHERE site_id=?').run(f.at(), siteId); wait(1); assert.equal(await backup(), 'completed'); assert.deepEqual([captures[2].ownerHold, captures[2].holdSeconds], [true, 60]); assert.equal('ownerHold' in captures[2].config, false, 'the reviewed configuration stays the same');
    assert.equal(host.flag, 'manual'); assert.equal(stateOf(siteId).request, null); assert.equal(minutesLeft(siteId), 59);
    fails = true; assert.notEqual(await backup(), 'completed'); assert.equal(stateOf(siteId).request, 'check');
  } finally { engine.transport.remote = remote; }
});

test('errors never carry a folder, an address or raw server text', async () => {
  const { siteId, host } = addApp(); host.down = true; await turnOn(siteId, 30);
  const text = JSON.stringify([jobs(siteId), stateOf(siteId), db.prepare('SELECT detail FROM audit_events WHERE target=?').all(siteId)]);
  assert.match(jobs(siteId)[0].error, /did not answer/); assert.doesNotMatch(text, /192\.0\.2|ETIMEDOUT|\/var\/lib|\/opt/);
});

test('every place that lists active work of an app knows the maintenance statuses', async () => {
  const files = ['src/job-claim.js', 'src/installs.js', 'src/launches/claim.js', 'src/launches/engine.js', 'src/self-heal/engine.js', 'src/server-cleanup.js', 'src/maintenance/state.js', 'src/history-lists.js', 'web/jobs-lanes-model.js'];
  for (const file of files) assert.match(await readFile(new URL('../' + file, import.meta.url), 'utf8'), /'maintenance_running'/, file);
  for (const file of ['src/updates/requests.js', 'scripts/deployment-preflight.js']) assert.match(await readFile(new URL('../' + file, import.meta.url), 'utf8'), /'maint'/, file);
  const { globSync } = await import('node:fs'), known = new Set();
  for (const file of [...globSync('src/**/*.js', { cwd: new URL('..', import.meta.url) }), ...globSync('scripts/deployment-preflight.js', { cwd: new URL('..', import.meta.url) })]) {
    const text = await readFile(new URL('../' + file.replaceAll('\\', '/'), import.meta.url), 'utf8');
    for (const [list] of text.matchAll(/\([^()]*'heal_running'[^()]*\)/g)) if (/'edit_running'/.test(list) && !/'maintenance_running'/.test(list)) known.add(file.replaceAll('\\', '/'));
  }
  assert.deepEqual([...known], ['src/maintenance/control-routes.js'], 'a list with every other running status names maintenance too; the one exception lists what maintenance itself waits for');
});
