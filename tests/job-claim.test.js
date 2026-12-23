import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-job-claim-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { db } = await import('../src/db.js');
const { claimJob } = await import('../src/engine.js');
const { claimInstall, claimableInstallExists, serverBusy } = await import('../src/installs.js');
const { claimLaunch } = await import('../src/launches/claim.js');
const { runWorkerLoop } = await import('../src/worker-loop.js');
const { parallelJobs, saveParallelJobs } = await import('../src/parallel-jobs.js');
const { holdingJob, laneHeld, clearLaneHolds } = await import('../src/lane-holds.js');
const { acquireLease, releaseLease } = await import('../src/worker-lease.js');
const { busyReason } = await import('../src/server-cleanup.js');
const { retain } = await import('../src/engine.js');
const { limitsDirty } = await import('../src/storage-limit.js');
const { seal } = await import('../src/crypto.js');
let clock = Date.UTC(2026, 0, 1);
const at = () => new Date(clock += 1000).toISOString();
const holder = randomUUID();
acquireLease(db, holder, { ttl: 3600000 });

const serverRow = name => { const serverId = randomUUID(); db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, 'h', 22, 'root', 'k', '0'.repeat(64), at()); return serverId; };
const siteRow = (serverId, name) => { const siteId = randomUUID(); db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ kind: 'compose', containers: ['app'] }), at()); return siteId; };
const job = (siteId, status = 'queued', type = 'backup', details = {}) => { const jobId = randomUUID(); db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, at(), JSON.stringify(details)); return jobId; };
const install = (serverId, status = 'queued') => { const installId = randomUUID(); db.prepare("INSERT INTO server_installs(id,server_id,package,status,stage,steps,actor,created_at) VALUES(?,?,'git',?,?,'[]','admin',?)").run(installId, serverId, status, status, at()); return installId; };
const STEPS = ['check', 'fetch', 'build', 'start', 'check_health', 'web', 'certificate', 'save', 'maintenance', 'first_backup', 'teardown'];
function launch(serverId) {
  const launchId = randomUUID();
  db.prepare("INSERT INTO site_launches(id,server_id,slug,source,domain,state,created_by,created_at,updated_at) VALUES(?,?,?,'compose',?,'queued','admin',?,?)").run(launchId, serverId, 'site-' + launchId.slice(0, 8), launchId.slice(0, 8) + '.example.com', at(), at());
  for (const step of STEPS) db.prepare('INSERT INTO site_launch_steps(launch_id,step,state) VALUES(?,?,?)').run(launchId, step, step === 'check' ? 'launch_queued' : 'pending');
  return launchId;
}
const reset = () => { db.exec("UPDATE jobs SET status='completed' WHERE status NOT IN ('completed','failed'); UPDATE server_installs SET status='completed' WHERE status IN ('queued','running'); UPDATE site_launch_steps SET state='done' WHERE state IN ('launch_queued','launch_running'); UPDATE site_launches SET state='failed' WHERE state IN ('queued','running','needs_attention')"); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const until = async check => { for (let round = 0; round < 500 && !check(); round++) await new Promise(resolve => setTimeout(resolve, 2)); assert.ok(check(), 'condition reached'); };

test('every running kind of job occupies its server: a queued backup there waits, one on another server is claimed', () => {
  for (const [status, type] of [['running', 'backup'], ['move_running', 'site-move'], ['edit_running', 'site-edit'], ['test_running', 'restore-test'], ['domain_running', 'domain-check']]) {
    reset();
    const busy = serverRow('busy-' + status), free = serverRow('free-' + status);
    job(siteRow(busy, 'held'), status, type);
    const waiting = job(siteRow(busy, 'waiting')), other = job(siteRow(free, 'other'));
    assert.equal(claimJob()?.id, other, `${status} keeps its server busy`);
    assert.equal(claimJob(), undefined, `${status}: the backup on the busy server waits`);
    assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(waiting).status, 'queued');
  }
});

test('a running install occupies its server for site jobs, and a running test step or domain check holds the server for installs and launch steps', () => {
  reset();
  const server = serverRow('installing'), free = serverRow('free');
  install(server, 'running');
  const waiting = job(siteRow(server, 'waiting')), other = job(siteRow(free, 'other'));
  assert.equal(claimJob()?.id, other); assert.equal(claimJob(), undefined);
  db.prepare("UPDATE server_installs SET status='completed' WHERE server_id=?").run(server);
  assert.equal(claimJob()?.id, waiting);
  for (const [status, type] of [['test_running', 'restore-test'], ['domain_running', 'domain-check']]) {
    reset();
    const busy = serverRow('held-' + status);
    job(siteRow(busy, 'held'), status, type);
    install(busy); launch(busy);
    assert.equal(claimInstall(), undefined, `${status} holds the server for an install`);
    assert.equal(claimLaunch(), null, `${status} holds the server for a launch step`);
  }
});

test('a queued install or launch waits while a changed app is being checked, also between two checks', () => {
  reset();
  const server = serverRow('checked'), siteId = siteRow(server, 'checked'), editId = randomUUID();
  const poll = job(siteId, 'edit_queued', 'site-edit', { editId });
  db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,changes,progress,time_limit_seconds,data_rollback,created_by,created_at) VALUES(?,?,?,'checking','{}',?,300,0,'admin',?)").run(editId, siteId, server, JSON.stringify({ applyStarted: true }), at());
  assert.equal(serverBusy(server), true, 'a new install is refused while the change is unfinished');
  const waiting = install(server); launch(server);
  for (const status of ['edit_queued', 'edit_waiting']) {
    db.prepare('UPDATE jobs SET status=? WHERE id=?').run(status, poll);
    assert.deepEqual([claimableInstallExists(), claimInstall()], [false, undefined], `${status}: no install starts`);
    assert.equal(claimLaunch(), null, `${status}: no launch step starts`);
  }
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(poll);
  db.prepare("UPDATE site_edits SET result='applied',state='done',finished_at=? WHERE id=?").run(at(), editId);
  assert.equal(claimableInstallExists(), true);
  assert.equal(claimInstall()?.id, waiting, 'looking does not claim it');
  reset();
  assert.equal(serverBusy(server), false);
  launch(server);
  assert.equal(claimLaunch()?.serverId, server);
});

test('a restart holds only its own app, as in 3.0.10: another app on the same server still backs up', () => {
  reset();
  const server = serverRow('healing'), healing = siteRow(server, 'healing');
  job(healing, 'heal_running', 'self-heal');
  const sameApp = job(healing), otherApp = job(siteRow(server, 'other'));
  assert.equal(claimJob()?.id, otherApp);
  assert.equal(claimJob(), undefined, 'the app being restarted waits');
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(sameApp).status, 'queued');
});

test('a running install holds its server for a second install there; an install on another server starts', () => {
  reset();
  const busy = serverRow('install-busy'), free = serverRow('install-free');
  install(busy, 'running');
  const waiting = install(busy), other = install(free);
  assert.equal(claimInstall()?.id, other);
  assert.equal(claimInstall(), undefined, 'one install per server at a time');
  assert.equal(db.prepare('SELECT status FROM server_installs WHERE id=?').get(waiting).status, 'queued');
});

test('a finished backup flags space limits only when a limit is set', async () => {
  reset();
  db.prepare("DELETE FROM settings WHERE key='storage_limits_dirty'").run();
  const siteId = siteRow(serverRow('retain'), 'retain');
  await retain(siteId);
  assert.equal(limitsDirty(), false, 'with no limit nothing waits for the space limit');
  const targetId = randomUUID(), stamp = at();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, 'limited', 'storage.example.invalid', 22, 'backup', '', 'password', seal('fixture'), '/docknest', 0, 'connected', stamp, stamp);
  db.prepare('INSERT INTO storage_target_limits(target_id,limit_bytes,updated_at) VALUES(?,?,?)').run(targetId, 2 * 1024 ** 3, stamp);
  await retain(siteId);
  assert.equal(limitsDirty(), true, 'with a limit the worker enforces it at its next pause');
  db.prepare('DELETE FROM storage_target_limits WHERE target_id=?').run(targetId);
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(targetId);
  db.prepare("DELETE FROM settings WHERE key='storage_limits_dirty'").run();
});

test('a backup that is marked completed but still cleaning up on its server keeps that server busy until its lane ends', async () => {
  reset();
  const busy = serverRow('finishing'), free = serverRow('finishing-free'), target = serverRow('finishing-target');
  const finishing = job(siteRow(busy, 'finishing'));
  const claimed = claimJob();
  assert.equal(claimed.id, finishing);
  const sameServer = job(siteRow(busy, 'same')), moveOnto = job(siteRow(target, 'moving'), 'move_queued', 'site-move', { moveId: randomUUID(), sourceServerId: target, targetServerId: busy });
  install(busy); launch(busy);
  const cleanup = deferred();
  const lane = holdingJob(async running => {
    db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=?").run(at(), running.id);
    await cleanup.promise;
  }, holder)(claimed);
  assert.equal(claimJob(), undefined, 'no job reaches the server while the finished backup still cleans up there');
  assert.equal(claimInstall(), undefined, 'no install starts there meanwhile');
  assert.equal(claimLaunch(), null, 'no launch step starts there meanwhile');
  const other = job(siteRow(free, 'elsewhere'));
  assert.equal(claimJob()?.id, other, 'another server is not held');
  cleanup.resolve(); await lane;
  assert.ok([sameServer, moveOnto].includes(claimJob()?.id), 'the server is free once the lane ends');
  assert.equal(claimJob(), undefined, 'and it takes one job at a time again');
});

test('a lane that fails still releases its server', async () => {
  reset();
  const serverId = serverRow('lane-error'), queued = job(siteRow(serverId, 'broken'));
  const claimed = claimJob();
  assert.equal(claimed.id, queued);
  await assert.rejects(holdingJob(async running => { db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(running.id); throw new Error('lost connection'); }, holder)(claimed), /lost connection/);
  const next = job(siteRow(serverId, 'next'));
  assert.equal(claimJob()?.id, next);
});
test('a move holds both of its servers while a backup elsewhere still runs', () => {
  reset();
  const source = serverRow('move-source'), target = serverRow('move-target'), third = serverRow('third');
  job(siteRow(source, 'moving'), 'move_running', 'site-move', { moveId: randomUUID(), sourceServerId: source, targetServerId: target });
  const onSource = job(siteRow(source, 'a')), onTarget = job(siteRow(target, 'b')), elsewhere = job(siteRow(third, 'c'));
  assert.equal(claimJob()?.id, elsewhere);
  assert.equal(claimJob(), undefined);
  assert.deepEqual([onSource, onTarget].map(id => db.prepare('SELECT status FROM jobs WHERE id=?').get(id).status), ['queued', 'queued']);
});

test('the setting defaults to one, accepts 1 to 4 and falls back to one when the saved value is damaged', () => {
  db.prepare("DELETE FROM settings WHERE key='parallel_jobs'").run();
  assert.equal(parallelJobs(db), 1);
  assert.deepEqual(saveParallelJobs(db, { maxJobs: 3 }), { maxJobs: 3 });
  assert.equal(parallelJobs(db), 3);
  for (const bad of [{ maxJobs: 0 }, { maxJobs: 5 }, { maxJobs: 2.5 }, { maxJobs: '2' }, {}, { maxJobs: 2, extra: 1 }]) assert.throws(() => saveParallelJobs(db, bad));
  assert.equal(parallelJobs(db), 3);
  for (const damaged of ['{"maxJobs":9}', '{"maxJobs":"4"}', 'not json', '7']) {
    db.prepare("UPDATE settings SET value=? WHERE key='parallel_jobs'").run(damaged);
    assert.equal(parallelJobs(db), 1, damaged);
  }
  db.prepare("DELETE FROM settings WHERE key='parallel_jobs'").run();
});

test('real lanes never run two jobs on one server, and fill up to the limit across servers', async () => {
  reset();
  const servers = ['lane-a', 'lane-b', 'lane-c'].map(serverRow);
  const queued = [];
  for (const serverId of servers) for (let index = 0; index < 2; index++) queued.push(job(siteRow(serverId, 'app')));
  const serverOf = jobId => db.prepare('SELECT s.server_id FROM jobs j JOIN sites s ON s.id=j.site_id WHERE j.id=?').get(jobId).server_id;
  const running = new Map(), gates = [];
  let peak = 0, overlap = false, finished = 0;
  const loop = runWorkerLoop({
    active: () => finished < queued.length, maxJobs: () => 2, maintenanceOverdue: () => false, maintain: async () => {}, tick: () => {}, claimSelfBackup: () => null, executeSelfBackup: async () => {},
    claimJob: () => claimJob(),
    executeJob: async claimed => {
      const serverId = serverOf(claimed.id);
      if (running.has(serverId)) overlap = true;
      running.set(serverId, claimed.id); peak = Math.max(peak, running.size);
      const gate = deferred(); gates.push(gate); await gate.promise;
      running.delete(serverId); finished++;
      db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=?").run(at(), claimed.id);
    },
    idle: () => new Promise(resolve => setTimeout(resolve, 2)),
  });
  for (let released = 0; released < queued.length; released++) {
    await until(() => gates.length > released);
    if (released === 0) await until(() => gates.length === 2);
    gates[released].resolve();
  }
  await loop;
  assert.equal(overlap, false, 'two lanes never share a server');
  assert.equal(peak, 2, 'the limit of two lanes is used');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE id IN (${queued.map(() => '?').join()}) AND status='completed'`).get(...queued).n, queued.length);
});

test('a waiting move reserves its servers: newer backups there do not overtake it, so it starts once the jobs already running finish', () => {
  reset();
  const a = serverRow('reserve-a'), b = serverRow('reserve-b');
  job(siteRow(a, 'a0')); job(siteRow(b, 'b0'));
  const first = claimJob(), second = claimJob();
  const move = job(siteRow(a, 'mover'), 'move_queued', 'site-move', { moveId: randomUUID(), sourceServerId: a, targetServerId: b });
  for (let index = 1; index < 6; index++) { job(siteRow(a, 'a' + index)); job(siteRow(b, 'b' + index)); }
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(first.id);
  assert.equal(claimJob(), undefined, 'the freed server waits for the older move instead of starting a newer backup');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(second.id);
  assert.equal(claimJob()?.id, move, 'the move starts as soon as both servers are free');
});

test('a reservation never slows older work and never holds a server for a move that cannot start', () => {
  reset();
  const a = serverRow('fair-a'), b = serverRow('fair-b'), c = serverRow('fair-c');
  const older = job(siteRow(a, 'older'));
  job(siteRow(b, 'busy-b'), 'running');
  const moveSite = siteRow(a, 'mover');
  job(moveSite, 'move_queued', 'site-move', { moveId: randomUUID(), sourceServerId: a, targetServerId: b });
  assert.equal(claimJob()?.id, older, 'a backup queued before the move still starts');
  reset();
  const stuckSite = siteRow(a, 'stuck');
  job(stuckSite, 'recovery_required');
  job(stuckSite, 'move_queued', 'site-move', { moveId: randomUUID(), sourceServerId: a, targetServerId: b });
  const afterStuck = job(siteRow(a, 'after-stuck'));
  assert.equal(claimJob()?.id, afterStuck, 'a move held by its own app recovery reserves nothing');
  reset();
  db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run('cleanup_hold:' + b, JSON.stringify({ expiresAt: Date.now() + 3600000 }));
  job(siteRow(a, 'held-mover'), 'move_queued', 'site-move', { moveId: randomUUID(), sourceServerId: a, targetServerId: b });
  const besideCleanup = job(siteRow(a, 'beside-cleanup'));
  assert.equal(claimJob()?.id, besideCleanup, 'a move held by a cleanup on its other server reserves nothing');
  db.prepare("DELETE FROM settings WHERE key=?").run('cleanup_hold:' + b);
  reset();
  const runningOnB = job(siteRow(b, 'running-b'), 'running');
  const earlyInstall = install(a);
  job(siteRow(a, 'late-mover'), 'move_queued', 'site-move', { moveId: randomUUID(), sourceServerId: a, targetServerId: b });
  const lateInstall = install(a), elsewhere = install(c);
  launch(a);
  assert.equal(claimInstall()?.id, earlyInstall, 'an install queued before the move still starts');
  db.prepare("UPDATE server_installs SET status='completed' WHERE id=?").run(earlyInstall);
  assert.equal(claimInstall()?.id, elsewhere, 'an install queued after the move waits on its servers but not elsewhere');
  assert.equal(claimLaunch(), null, 'a launch made after the move waits too');
  assert.equal(db.prepare('SELECT status FROM server_installs WHERE id=?').get(lateInstall).status, 'queued');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(runningOnB);
});

test('server cleanup refuses while a finished job still works on the server, and a crashed worker leaves no lasting hold', async () => {
  reset();
  const serverId = serverRow('cleanup-window');
  job(siteRow(serverId, 'finishing'));
  const claimed = claimJob(), cleanup = deferred();
  const lane = holdingJob(async running => { db.prepare("UPDATE jobs SET status='completed',finished_at=? WHERE id=?").run(at(), running.id); await cleanup.promise; }, holder)(claimed);
  assert.equal(busyReason(serverId), 'A job is still finishing on this server.');
  cleanup.resolve(); await lane;
  assert.equal(busyReason(serverId), null);
  const crashed = deferred();
  const stale = holdingJob(async () => { await crashed.promise; }, 'crashed-worker')({ site_id: siteRow(serverId, 'stale'), details: '{}' });
  assert.equal(laneHeld(serverId), false, 'a hold whose worker no longer has the lease does not count');
  assert.equal(busyReason(serverId), null);
  assert.equal(clearLaneHolds(), 1, 'the next worker clears it at start');
  crashed.resolve(); await stale;
  const stalled = deferred();
  const slow = holdingJob(async () => { await stalled.promise; }, holder)({ site_id: siteRow(serverId, 'slow'), details: '{}' });
  db.prepare('UPDATE worker_lease SET expires_at=? WHERE holder=?').run(Date.now() - 1000, holder);
  assert.equal(busyReason(serverId), 'A job is still finishing on this server.', 'a worker that stalls past its lease still holds the server');
  const successor = randomUUID();
  assert.ok(acquireLease(db, successor, { ttl: 3600000 }).takeover);
  assert.equal(busyReason(serverId), null, 'once another worker takes the lease the old holds stop counting');
  releaseLease(db, successor);
  stalled.resolve(); await slow;
  acquireLease(db, holder, { ttl: 3600000 });
  releaseLease(db, holder);
  const unleased = deferred();
  const orphan = holdingJob(async () => { await unleased.promise; }, holder)({ site_id: siteRow(serverId, 'orphan'), details: '{}' });
  assert.equal(busyReason(serverId), null, 'once the lease is gone its holds stop counting');
  unleased.resolve(); await orphan;
  acquireLease(db, holder, { ttl: 3600000 });
});