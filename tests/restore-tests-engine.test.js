import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-restore-tests-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { db } = await import('../src/db.js');
const { claimJob, executeJob, enqueueBackup, enqueueScrub, BackupUnreadError } = await import('../src/engine.js');
const { deletionBlocked } = await import('../src/artifact-journal.js');
const { recordVerification, backupVerification } = await import('../src/recovery-evidence.js');
const installs = await import('../src/installs.js');
const rt = await import('../src/restore-tests/engine.js');
const views = await import('../src/restore-tests/views.js');
const scheduler = await import('../src/restore-tests/scheduler.js');
const { validateLimits, LIMIT_PRESETS, LIMIT_DEFAULTS, cpuProblem } = await import('../src/restore-tests/limits.js');

let now = Date.parse('2026-11-01T10:00:00.000Z');
rt.testTransport.now = () => now;
const at = () => new Date(now).toISOString();
const calls = [];
let answers = {};
const name = request => request.operation + (request.phase ? ':' + request.phase : '');
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NEEDS_LIMITS = ['restore-test-check', 'restore-test-run:restore'];
rt.testTransport.remote = async (server, request, options = {}) => {
  if (!UUID.test(request.testId) || (NEEDS_LIMITS.includes(name(request)) && !(Number.isInteger(request.limits?.memoryMb) && request.limits.cpus >= 0.5)) || (request.operation === 'restore-test-prepare' && !Number.isFinite(request.deadline))) throw Object.assign(new Error('Invalid restore test request'), { remoteReported: true });
  calls.push({ server: server.name, request, options });
  if (options.signal?.aborted) throw Object.assign(new Error('DockNest stopped waiting for this step.'), { aborted: true });
  if (answers[name(request)]) return answers[name(request)](request, options);
  switch (name(request)) {
    case 'restore-test-check': return { ok: true, problems: [], facts: { nproc: 4, probeTools: true } };
    case 'restore-test-prepare': return { root: '/var/lib/docker-backup-manager/restore/' + request.testId, remotePath: '/x/payload.tar.gz', reaper: true };
    case 'restore-test-run:restore': return { outcome: 'ok', kind: 'docker', containers: 2, running: 2, networkMode: 'isolated-internal', mailBlocked: false, checks: [{ name: 'Package complete', kind: 'package', target: null, status: 'passed', detail: null }] };
    case 'restore-test-run:start': return { outcome: 'ok', started: 2 };
    case 'restore-test-run:poll': return request.final ? { outcome: 'ok', healthy: true, running: 2, checks: [{ name: 'Containers running', kind: 'running', target: null, status: 'passed', detail: '2 running' }, { name: 'Still running', kind: 'stable', target: null, status: 'passed', detail: '60 seconds later' }, { name: 'Database checks', kind: 'database', target: 'db', status: 'passed', detail: 'Records' }] } : { outcome: 'ok', healthy: true, running: 2 };
    case 'restore-test-teardown': return { removed: true, counts: { containers: 2, networks: 1 }, keptImages: 0 };
    case 'restore-test-status': return { present: false, containers: 0, networks: 0, firewall: 0, staging: false, journal: false };
    default: throw new Error('unexpected operation ' + name(request));
  }
};
rt.testTransport.upload = async (server, backupId, jobId, options) => {
  calls.push({ server: server.name, request: { operation: 'upload', backupId }, options: { sourceTargetId: options.sourceTargetId ?? null } });
  if (answers.upload) return answers.upload(options);
  await options.prepare();
  return { plaintextChecksum: 'f'.repeat(64) };
};

function serverRow(label) {
  const serverId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, label, '192.0.2.' + (calls.length % 200 + 1), 22, 'root', 'fixture', '0'.repeat(64), at());
  return serverId;
}
function siteRow(serverId, label = 'shop') {
  const siteId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, label, JSON.stringify({ containers: ['web', 'db'] }), at());
  return siteId;
}
function backupRow(siteId, manifest = { kind: 'docker', architecture: 'x86_64', containers: [{ id: 'a' }, { id: 'b' }] }) {
  const jobId = randomUUID(), backupId = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, at(), at(), at());
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, at(), join(directory, backupId + '.enc'), 4096, 'a'.repeat(64), JSON.stringify(manifest), 0, 1, at());
  return backupId;
}
function fixture(label = 'shop', manifest) {
  const live = serverRow(label + '-live'), testServer = serverRow(label + '-test'), siteId = siteRow(live, label), backupId = backupRow(siteId, manifest);
  return { live, testServer, siteId, backupId };
}
const row = testId => rt.loadTest(testId);
const steps = testId => rt.loadSteps(testId).map(step => [step.step, step.state]);
const finished = test => test.result !== null && ['done', 'failed', 'acknowledged'].includes(test.cleanup);
async function drive(testId, { until = finished, rounds = 200, onRound } = {}) {
  for (let round = 0; round < rounds; round++) {
    if (until(row(testId))) return row(testId);
    rt.tickRestoreTests();
    const job = claimJob();
    if (job) await executeJob(job); else now += 11000;
    await onRound?.(row(testId), job);
  }
  throw new Error('restore test did not settle: ' + JSON.stringify({ test: row(testId), steps: steps(testId) }));
}
const ops = testId => calls.filter(call => call.request.testId === testId || call.request.operation === 'upload').map(call => name(call.request));
test.beforeEach(() => { answers = {}; calls.length = 0; });

test('limits: presets and custom numbers in range are stored as numbers; everything else is a plain validation error', () => {
  assert.deepEqual(LIMIT_DEFAULTS, { timeLimitMinutes: 30, memoryMb: 1024, cpus: 1 });
  assert.deepEqual(LIMIT_PRESETS, { timeLimitMinutes: [15, 30, 60, 120], memoryMb: [512, 1024, 2048, 4096, 8192], cpus: [0.5, 1, 2, 4] });
  assert.deepEqual(validateLimits({}), LIMIT_DEFAULTS);
  for (const value of [...LIMIT_PRESETS.timeLimitMinutes, 10, 45, 120]) assert.equal(validateLimits({ timeLimitMinutes: value }).timeLimitMinutes, value);
  for (const value of [...LIMIT_PRESETS.memoryMb, 256, 700, 16384]) assert.equal(validateLimits({ memoryMb: value }).memoryMb, value);
  for (const value of [...LIMIT_PRESETS.cpus, 0.75, 3.25, 16]) assert.equal(validateLimits({ cpus: value }).cpus, value);
  for (const [field, value] of [['timeLimitMinutes', 9], ['timeLimitMinutes', 121], ['timeLimitMinutes', 30.5], ['timeLimitMinutes', '30'], ['memoryMb', 255], ['memoryMb', 16385], ['memoryMb', 1024.5], ['memoryMb', null], ['cpus', 0.25], ['cpus', 16.25], ['cpus', 1.1], ['cpus', '1'], ['cpus', Number.NaN]]) {
    assert.throws(() => validateLimits({ [field]: value }), error => error.status === 400 && error.code === 'INVALID' && error.field === field && /must be/.test(error.message), `${field}=${value}`);
  }
  assert.equal(cpuProblem(2, 4), null);
  assert.equal(cpuProblem(4, 2), 'The test server has 2 CPUs, so it cannot give each container 4. Lower the CPU limit.');
});

test('a Docker test runs every step as short jobs, passes, writes evidence and cleans up; the worker is never held across polls', async () => {
  const f = fixture('passing');
  const { id: testId } = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'admin-1', probe: { service: 'web', port: 8080, path: '/' } });
  assert.equal(rt.testState(row(testId)), 'queued');
  let jobs = 0;
  const done = await drive(testId, { onRound: (_test, job) => { if (job) { jobs++; assert.equal(job.type, 'restore-test'); assert.equal(JSON.parse(job.details).targetServerId, f.testServer); } } });
  assert.equal(done.result, "passed", JSON.stringify([done.failed_step,done.reason])); assert.equal(done.cleanup, "done"); assert.equal(rt.testState(done), "finished");
  assert.deepEqual(steps(testId), rt.STEPS.map(step => [step, 'done']));
  const order = ops(testId);
  assert.deepEqual(order.slice(0, 6), ['restore-test-check', 'upload', 'restore-test-prepare', 'restore-test-run:restore', 'restore-test-run:start', 'restore-test-run:poll']);
  assert.ok(order.filter(item => item === 'restore-test-run:poll').length >= 6, 'health and stability are polled across ticks');
  assert.deepEqual(order.slice(-2), ['restore-test-teardown', 'restore-test-status']);
  assert.ok(jobs >= 10, 'every server step and every poll is its own claim');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE type='restore-test' AND json_extract(details,'$.testId')=?").get(testId).n, 6, 'one job row per step: polls reuse the check_health job');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE type='restore-test' AND json_extract(details,'$.testId')=? AND status<>'completed'").get(testId).n, 0);
  const prepare = calls.find(call => call.request.operation === 'restore-test-prepare');
  assert.equal(prepare.request.reaper.length > 1000, true, 'the reaper source is sent'); assert.equal(prepare.options.keepStdinOpen, true); assert.equal(prepare.request.watchStdin, true);
  assert.deepEqual(calls.find(call => call.request.phase === 'restore').request.limits, { memoryMb: 1024, cpus: 1, internet: false });
  assert.deepEqual(calls.findLast(call => call.request.phase === 'poll').request.probe, { service: 'web', port: 8080, path: '/' });
  assert.ok(Number.isInteger(done.restore_seconds) && done.restore_seconds >= 0); assert.ok(done.total_seconds >= 60);
  assert.deepEqual(done.checks.map(check => check.kind), ['authentic', 'package', 'running', 'stable', 'database']);
  const evidence = backupVerification(f.backupId);
  for (const kind of ['integrity', 'isolatedRestore', 'application']) { assert.equal(evidence[kind].status, 'passed', kind); assert.equal(evidence[kind].method, 'automatic restore test'); assert.equal(evidence[kind].testId, testId); }
  const actions = db.prepare("SELECT action FROM audit_events WHERE action LIKE 'restore_test.%' AND (target=? OR target=?) ORDER BY rowid").all(f.siteId, testId).map(item => item.action);
  assert.deepEqual(actions, ['restore_test.enqueue', 'restore_test.started', 'restore_test.passed', 'restore_test.cleaned']);
  assert.throws(() => db.prepare("UPDATE restore_tests SET result='failed' WHERE id=?").run(testId), /written once/);
  assert.throws(() => db.prepare('UPDATE restore_tests SET reason=? WHERE id=?').run('changed', testId), /written once/);
  assert.throws(() => db.prepare('DELETE FROM restore_tests WHERE id=?').run(testId), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM restore_test_steps WHERE test_id=?').run(testId), /append-only/);
});

test('an app that mounts the Docker socket is tested without it, says so and is not counted as fully tested', async () => {
  const f = fixture('socket');
  answers['restore-test-run:restore'] = () => ({ outcome: 'ok', kind: 'docker', containers: 2, running: 2, networkMode: 'isolated-internal', mailBlocked: false, checks: [{ name: 'Package complete', kind: 'package', target: null, status: 'passed', detail: null }, { name: 'Docker socket', kind: 'runtime-socket', target: null, status: 'skipped', detail: 'Docker socket not attached in the isolated copy' }] });
  const { id: testId } = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'admin-1' });
  const done = await drive(testId);
  assert.equal(done.result, 'passed');
  assert.deepEqual(done.checks.find(check => check.kind === 'runtime-socket'), { name: 'Docker socket', kind: 'runtime-socket', target: null, status: 'skipped', detail: 'Docker socket not attached in the isolated copy' });
  const evidence = backupVerification(f.backupId);
  assert.equal(evidence.isolatedRestore.notAttached, 'Docker socket not attached in the isolated copy');
  assert.equal(evidence.application.status, 'partial', 'database checks alone do not make a socket app fully tested');
});

test('a static site passes on its digest and skips the container steps', async () => {
  const f = fixture('static', { kind: 'static', containers: [] });
  answers['restore-test-run:restore'] = () => ({ outcome: 'ok', kind: 'static', checks: [{ name: 'Static files', kind: 'static-files', target: null, status: 'passed', detail: '12 files match' }] });
  const { id: testId } = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'admin-1' });
  const done = await drive(testId);
  assert.equal(done.result, 'passed');
  assert.deepEqual(steps(testId), [['check_space', 'done'], ['copy_backup', 'done'], ['restore_copy', 'done'], ['start_containers', 'skipped'], ['check_health', 'skipped'], ['clean_up', 'done']]);
  assert.equal(calls.find(call => call.request.operation === 'restore-test-check').request.need.kind, 'static');
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a', probe: { service: 'web', port: 80, path: '/' } }), error => error.code === 'PROBE_STATIC');
});

test('helper verdicts: failed writes backup evidence without downgrading a manual restore; couldnt_run and cancelled write none', async () => {
  const f = fixture('verdicts');
  recordVerification(f.backupId, 'isolatedRestore', { status: 'passed', method: 'fresh mounts and isolated networks' }, null);
  answers['restore-test-run:poll'] = request => request.final ? { outcome: 'failed', reason: 'web stopped after it started (exit code 3).', checks: [{ name: 'Still running', kind: 'stable', target: 'web', status: 'failed', detail: 'Stopped with exit code 3' }] } : { outcome: 'ok', healthy: true };
  const failed = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id);
  assert.equal(failed.result, 'failed'); assert.equal(failed.failed_step, 'check_health'); assert.equal(failed.reason, 'web stopped after it started (exit code 3).'); assert.equal(failed.cleanup, 'done');
  const evidence = backupVerification(f.backupId);
  assert.equal(evidence.isolatedRestore.status, 'passed', 'a manual restore pass is never overwritten'); assert.equal(evidence.isolatedRestore.method, 'fresh mounts and isolated networks');
  const history = db.prepare("SELECT status,json_extract(evidence,'$.method') AS method FROM backup_verification_history WHERE backup_id=? AND kind='isolatedRestore' ORDER BY id").all(f.backupId).map(item => [item.status, item.method]);
  assert.deepEqual(history, [['passed', 'fresh mounts and isolated networks'], ['failed', 'automatic restore test']]);
  const before = db.prepare('SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=?').get(f.backupId).n;
  answers['restore-test-run:poll'] = () => ({ outcome: 'couldnt_run', reason: "Test couldn't finish: memory limit. Raise it in Advanced.", checks: [] });
  const limited = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id);
  assert.equal(limited.result, 'couldnt_run'); assert.match(limited.reason, /memory limit/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=?').get(f.backupId).n, before, 'couldnt_run writes no backup evidence');
  answers['restore-test-check'] = () => ({ ok: false, problems: ['The test server has 2 CPUs, so it cannot give each container 4. Lower the CPU limit.'], facts: { nproc: 2 } });
  const preflight = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a', limits: { cpus: 4 } }).id);
  assert.equal(preflight.result, 'couldnt_run'); assert.equal(preflight.failed_step, 'check_space'); assert.equal(preflight.cleanup, 'done', 'nothing reached the server, nothing to clean');
  assert.match(preflight.reason, /has 2 CPUs/); assert.ok(!ops(preflight.id).includes('restore-test-teardown'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=?').get(f.backupId).n, before);
});

test('a failed authentication is backup-side; a lost connection is not; reasons never carry paths or credentials', async () => {
  const f = fixture('copy');
  answers.upload = async () => { throw Object.assign(new Error('Encrypted backup checksum differs from stored checksum'), { backupId: f.backupId, own: true, files: [{ targetId: 'env', role: 'main', state: 'damaged' }] }); };
  const bad = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id);
  assert.equal(bad.result, 'failed'); assert.equal(bad.failed_step, 'copy_backup');
  assert.equal(backupVerification(f.backupId).integrity.status, 'failed'); assert.equal(backupVerification(f.backupId).isolatedRestore.status, 'not-tested');
  assert.equal(db.prepare('SELECT verified FROM backups WHERE id=?').get(f.backupId).verified, 0, 'the corrupt package is never picked again');
  assert.equal(rt.latestTestableBackup(f.siteId), null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=? AND kind='integrity'").get(f.backupId).n, 1, 'one integrity record');
  db.prepare('UPDATE backups SET verified=1 WHERE id=?').run(f.backupId);
  answers.upload = async ({ prepare }) => { await prepare(); throw Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }); };
  const lost = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id);
  assert.equal(lost.result, 'couldnt_run'); assert.equal(lost.reason, 'The backup could not be copied to the test server.'); assert.equal(lost.cleanup, 'done', 'clean-up ran after prepare');
  assert.ok(ops(lost.id).includes('restore-test-teardown'));
  answers.upload = async ({ prepare }) => { await prepare(); throw new BackupUnreadError(f.backupId, true); };
  const unread = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id);
  assert.deepEqual([unread.result, unread.reason], ['couldnt_run', 'The backup could not be copied to the test server.']);
  answers.upload = undefined;
  answers['restore-test-run:restore'] = () => ({ outcome: 'failed', reason: 'Bad file /var/lib/docker-backup-manager/restore/x/unpacked/mount-0-0.tar from postgres://admin:hunter2@db:5432/app', checks: [] });
  const scrubbed = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id);
  assert.equal(scrubbed.reason, 'The test could not finish.', 'a reason that looks like it holds a secret is replaced');
  assert.equal(rt.plainReason('Bad file /var/lib/x/y.tar at https://example.com/a'), 'Bad file [path] at [address]');
  assert.equal(rt.plainReason('x'.repeat(400)).length, 300);
});

test('cancel before start touches no server; cancel during the health checks stops and still cleans up', async () => {
  const f = fixture('cancel');
  const queued = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  rt.cancelRestoreTest(queued, 'operator-1');
  const early = await drive(queued);
  assert.equal(early.result, 'cancelled'); assert.equal(early.failed_step, null); assert.equal(early.cleanup, 'done'); assert.deepEqual(ops(queued), []);
  const running = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  const late = await drive(running, { onRound: test => { if (test.step === 'check_health' && !test.cancel_requested) rt.cancelRestoreTest(running, 'operator-1'); } });
  assert.equal(late.result, 'cancelled'); assert.equal(late.failed_step, 'check_health'); assert.equal(late.cleanup, 'done');
  assert.ok(ops(running).includes('restore-test-teardown'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=? AND json_extract(evidence,'$.method')='automatic restore test'").get(f.backupId).n, 0, 'cancelled writes no backup evidence');
});

test('cancel and the time limit abort a long helper call', async () => {
  const f = fixture('abort');
  rt.testTiming.cancelPollMs = 5;
  answers['restore-test-run:restore'] = (_request, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { aborted: true }))));
  const cancelled = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  setTimeout(() => rt.cancelRestoreTest(cancelled, 'a'), 30);
  const one = await drive(cancelled);
  assert.equal(one.result, 'cancelled'); assert.equal(one.failed_step, 'restore_copy'); assert.equal(one.cleanup, 'done');
  const timed = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a', limits: { timeLimitMinutes: 10 } }).id;
  setTimeout(() => { now += 11 * 60000; }, 30);
  const two = await drive(timed);
  assert.equal(two.result, 'couldnt_run'); assert.equal(two.reason, "Test couldn't finish: time limit (10 minutes). Raise it in Advanced.");
  rt.testTiming.cancelPollMs = 1000;
});

test('the time limit also ends a test between polls', async () => {
  const f = fixture('deadline');
  answers['restore-test-run:poll'] = () => ({ outcome: 'ok', healthy: false });
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a', limits: { timeLimitMinutes: 10 } }).id;
  rt.testTiming.stableSeconds = 3600;
  const done = await drive(testId, { rounds: 400, onRound: () => { now += 20000; } });
  rt.testTiming.stableSeconds = 60;
  assert.equal(done.result, 'couldnt_run'); assert.equal(done.failed_step, 'check_health'); assert.match(done.reason, /time limit \(10 minutes\)/); assert.equal(done.cleanup, 'done');
});

test('clean-up retries after 5, 15 and 60 minutes, then needs you; only the test server stays blocked', async () => {
  const f = fixture('cleanup');
  const other = serverRow('other-srv'), otherSite = siteRow(other, 'other');
  answers['restore-test-teardown'] = () => { throw Object.assign(new Error('Clean-up left 1 networks on the test server.'), { remoteReported: true }); };
  answers['restore-test-run:poll'] = request => ({ outcome: 'ok', healthy: true, ...(request.final ? { checks: [{ name: 'Still running', kind: 'stable', target: null, status: 'passed', detail: null }] } : {}) });
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  now += 1000; const liveSiteBackup = backupRow(f.siteId);
  const stuck = await drive(testId, { rounds: 2000, onRound: () => { now += 60000; } });
  assert.equal(stuck.result, 'passed', 'the verdict stands; clean-up is test-side'); assert.equal(stuck.cleanup, 'failed'); assert.equal(stuck.cleanup_attempts, 4);
  assert.equal(rt.testState(stuck), 'needs_cleanup');
  assert.deepEqual(rt.loadSteps(testId).find(step => step.step === 'clean_up').state, 'failed');
  assert.equal(ops(testId).filter(item => item === 'restore-test-teardown').length, 4);
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='restore_test.cleanup_failed' AND target=?").get(f.siteId));
  const backup = enqueueBackup(f.siteId, 'qa');
  assert.equal(claimJob()?.id, backup.id, 'the tested site backs up on its own server');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(backup.id);
  const testSite = siteRow(f.testServer, 'on-test-server'); backupRow(testSite);
  const blocked = enqueueBackup(testSite, 'qa'), free = enqueueBackup(otherSite, 'qa');
  assert.equal(claimJob()?.id, free.id); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(free.id);
  assert.equal(claimJob(), undefined, 'a backup on the held test server waits');
  assert.equal(installs.serverBusy(f.testServer), true); assert.equal(installs.serverBusy(other), false);
  db.prepare("INSERT INTO server_installs(id,server_id,package,status,stage,steps,actor,created_at) VALUES(?,?,'nginx','queued','queued','[]','a',?)").run(randomUUID(), f.testServer, at());
  assert.equal(installs.claimInstall(), undefined, 'an install on the held test server waits');
  assert.equal(deletionBlocked(f.backupId), true, 'the lease holds the package until clean-up is resolved'); assert.equal(deletionBlocked(liveSiteBackup), false);
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }), error => error.code === 'TEST_ACTIVE');
  answers['restore-test-status'] = () => ({ present: true });
  await assert.rejects(rt.acknowledgeRestoreTestCleanup(testId, 'admin'), error => error.code === 'LEFTOVERS');
  answers['restore-test-status'] = undefined;
  assert.deepEqual(await rt.acknowledgeRestoreTestCleanup(testId, 'admin'), { cleanup: 'acknowledged' });
  assert.equal(claimJob()?.id, blocked.id, 'acknowledged: the test server is free again'); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(blocked.id);
  db.prepare("UPDATE server_installs SET status='completed' WHERE server_id=?").run(f.testServer);
  assert.equal(deletionBlocked(f.backupId), false);
});

test('retrying a failed clean-up runs teardown again', async () => {
  const f = fixture('retry');
  answers['restore-test-teardown'] = () => { throw Object.assign(new Error('Docker is not running.'), { remoteReported: true }); };
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  await drive(testId, { rounds: 2000, onRound: () => { now += 60000; } });
  answers['restore-test-teardown'] = undefined;
  assert.deepEqual(rt.retryRestoreTestCleanup(testId, 'admin'), { cleanup: 'pending' });
  const done = await drive(testId);
  assert.equal(done.cleanup, 'done');
});

test('restore test jobs go after every other queued job, and a test waits for a backup due on its server', async () => {
  const f = fixture('order');
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  rt.tickRestoreTests();
  const queuedTest = db.prepare("SELECT id FROM jobs WHERE type='restore-test' AND json_extract(details,'$.testId')=?").get(testId);
  assert.ok(queuedTest);
  now += 1000;
  const later = enqueueBackup(siteRow(serverRow('elsewhere'), 'later'), 'qa');
  assert.equal(claimJob().id, later.id, 'a backup queued after the test step still goes first');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(later.id);
  assert.equal(claimJob().id, queuedTest.id); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(queuedTest.id);
  const g = fixture('due'), testSite = siteRow(g.testServer, 'due-site');
  db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention,next_run) VALUES(?,1,'0 3 * * *','UTC',7,?)").run(testSite, new Date(now + 20 * 60000).toISOString());
  const waiting = rt.createRestoreTest({ siteId: g.siteId, serverId: g.testServer, actor: 'a' }).id;
  rt.tickRestoreTests();
  assert.equal(db.prepare("SELECT 1 FROM jobs WHERE type='restore-test' AND json_extract(details,'$.testId')=?").get(waiting), undefined);
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(testSite);
  const done = await drive(waiting);
  assert.equal(done.result, 'passed');
  db.prepare("UPDATE restore_tests SET cancel_requested=1 WHERE id=?").run(testId);
  await drive(testId);
});

const HOUR = 3600_000;
const testJobs = testId => db.prepare("SELECT status,stage FROM jobs WHERE type='restore-test' AND json_extract(details,'$.testId')=?").all(testId).map(item => ({ ...item }));
const policyOn = (siteId, nextRun) => db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention,next_run) VALUES(?,1,'0 * * * *','UTC',7,?) ON CONFLICT(site_id) DO UPDATE SET next_run=excluded.next_run").run(siteId, new Date(nextRun).toISOString());
const reviewJob = (siteId, type = 'backup', details = {}) => { const jobId = randomUUID(); db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,'recovery_required','recovery_required',?,?)").run(jobId, siteId, type, at(), JSON.stringify(details)); return jobId; };
const waitingFor = siteId => views.cardFor(siteId).active?.waiting;
const pass = (hours, onTick, step = 5 * 60_000) => { for (const until = now + hours * HOUR; now < until; now += step) { onTick?.(); rt.tickRestoreTests(); } };

test('a test does not wait for the schedule of an app that cannot run, and a backup released meanwhile waits for the test', async () => {
  const f = fixture('blocked-app'), blocked = siteRow(f.testServer, 'in-review'), review = reviewJob(blocked);
  policyOn(blocked, now - 5 * HOUR);
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  rt.tickRestoreTests();
  assert.deepEqual(testJobs(testId), [{ status: 'test_queued', stage: 'check_space' }]);
  await drive(testId, { until: test => test.step === 'check_health' });
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(review);
  const backup = enqueueBackup(blocked, 'qa');
  let ran = false;
  const done = await drive(testId, { onRound: (_test, job) => { if (job?.id === backup.id) ran = true; } });
  assert.equal(done.result, 'passed'); assert.equal(ran, false, 'the backup never runs during the test');
  assert.equal(claimJob().id, backup.id); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(backup.id);
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(blocked);
});

test('a test that never fits between backups says why it waits, ends after 24 hours and does not stop later scheduled tests', async () => {
  const f = fixture('hourly'), busy = siteRow(f.testServer, 'hourly-app'), nextHour = () => policyOn(busy, (Math.floor(now / HOUR) + 1) * HOUR);
  db.prepare("INSERT INTO restore_test_settings(site_id,enabled,cadence,server_id,time_limit_minutes,next_due_at,updated_at,updated_by) VALUES(?,1,'daily',?,60,?,?,'a')").run(f.siteId, f.testServer, at(), at());
  nextHour();
  assert.equal(scheduler.tickRestoreTestSchedule(), 1);
  const testId = views.cardFor(f.siteId).active.id;
  pass(23, nextHour);
  assert.equal(row(testId).result, null); assert.deepEqual(testJobs(testId), []);
  assert.equal(waitingFor(f.siteId), 'Waiting for a backup that is due on the test server.');
  assert.equal(views.summaryFor().sites[f.siteId].active.waiting, waitingFor(f.siteId));
  assert.equal(scheduler.tickRestoreTestSchedule(), 0);
  pass(1.5, nextHour);
  const ended = row(testId);
  assert.equal(ended.result, 'couldnt_run'); assert.equal(ended.cleanup, 'done'); assert.equal(ended.started_at, null);
  assert.equal(ended.reason, 'The test could not start within 24 hours. A backup on the test server is always due before a 60-minute test would finish. Lower the time limit in Advanced settings or choose another test server.');
  assert.deepEqual(testJobs(testId), [], 'nothing reached the test server');
  assert.equal(scheduler.tickRestoreTestSchedule(), 1, 'the next scheduled test is created');
  const next = views.cardFor(f.siteId).active.id;
  assert.notEqual(next, testId);
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(busy);
  assert.equal((await drive(next)).result, 'passed');
  assert.equal(rt.loadSteps(next).some(step => /Waiting/.test(step.detail ?? '')), false);
  db.prepare('DELETE FROM restore_test_settings WHERE site_id=?').run(f.siteId);
});

test('a queued test held by a recovery review ends too, and its job is withdrawn', () => {
  const f = fixture('review'), other = siteRow(serverRow('review-other'), 'restored-here');
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  rt.tickRestoreTests();
  const review = reviewJob(other, 'restore', { targetServerId: f.testServer });
  pass(23);
  assert.equal(claimJob() ?? null, null);
  assert.equal(waitingFor(f.siteId), 'Waiting for a recovery review of another job on the test server.');
  pass(1.5);
  assert.equal(row(testId).result, 'couldnt_run');
  assert.equal(row(testId).reason, 'The test could not start within 24 hours. Another job on the test server needs a recovery review. Finish it on the Jobs page.');
  assert.deepEqual(testJobs(testId), [{ status: 'completed', stage: 'cancelled' }]);
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(review);
});

test('a test waits while an app is moved from or to the test server or a Safe Edit is open there, and starts afterwards', () => {
  const f = fixture('held'), other = serverRow('held-other'), here = siteRow(f.testServer, 'edited'), away = siteRow(other, 'moving'), moveId = randomUUID(), editId = randomUUID();
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at) VALUES(?,?,?,?,'waiting','{}','{}','h','a',?,?)").run(moveId, away, other, f.testServer, at(), at());
  rt.tickRestoreTests();
  assert.deepEqual([testJobs(testId), waitingFor(f.siteId)], [[], 'Waiting for an app move on the test server.']);
  db.prepare("UPDATE site_moves SET state='cancelled' WHERE id=?").run(moveId);
  db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,created_by,created_at) VALUES(?,?,?,'running','a',?)").run(editId, here, f.testServer, at());
  rt.tickRestoreTests();
  assert.deepEqual([testJobs(testId), waitingFor(f.siteId)], [[], 'Waiting for a Safe Edit on the test server.']);
  pass(25);
  assert.equal(row(testId).reason, 'The test could not start within 24 hours. A Safe Edit on the test server is not finished. Finish or undo it first.');
  db.prepare("UPDATE site_edits SET state='done',result='applied' WHERE id=?").run(editId);
  const next = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  rt.tickRestoreTests();
  assert.deepEqual(testJobs(next), [{ status: 'test_queued', stage: 'check_space' }]);
  rt.cancelRestoreTest(next, 'a'); rt.tickRestoreTests();
});

test('a queued test looks again when it starts: a backup that became due, a move or an edit sends it back to waiting', async () => {
  const f = fixture('late'), busy = siteRow(f.testServer, 'late-app'), testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  policyOn(busy, now + 40 * 60_000);
  rt.tickRestoreTests();
  assert.deepEqual(testJobs(testId), [{ status: 'test_queued', stage: 'check_space' }]);
  now += 15 * 60_000; calls.length = 0;
  const job = claimJob(); assert.equal(job.type, 'restore-test');
  await executeJob(job);
  assert.equal(calls.length, 0, 'nothing reached the test server');
  assert.deepEqual([row(testId).started_at, testJobs(testId)], [null, [{ status: 'test_waiting', stage: 'check_space' }]]);
  assert.equal(waitingFor(f.siteId), 'Waiting for a backup that is due on the test server.');
  rt.tickRestoreTests();
  assert.ok(!claimJob());
  policyOn(busy, now + 24 * HOUR); rt.tickRestoreTests();
  assert.deepEqual(testJobs(testId), [{ status: 'test_queued', stage: 'check_space' }], 'the same job goes back in line');
  policyOn(busy, now + 10 * 60_000); rt.tickRestoreTests();
  assert.deepEqual(testJobs(testId), [{ status: 'test_waiting', stage: 'check_space' }], 'a job still in line leaves it before the backup');
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(busy);
  assert.equal((await drive(testId)).result, 'passed');
});

test('only waiting that DockNest watched for the same reason counts towards the limit', () => {
  const f = fixture('watched'), busy = siteRow(f.testServer, 'watched-app'), edit = randomUUID();
  const due = () => policyOn(busy, now + 60_000);
  due();
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  pass(20, due);
  now += 72 * HOUR; due(); rt.recoverInterruptedRestoreTests(); pass(3.5, due);
  assert.equal(row(testId).result, null, 'three days with DockNest off do not count');
  db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,created_by,created_at) VALUES(?,?,?,'running','a',?)").run(edit, busy, f.testServer, at());
  pass(20);
  db.prepare("UPDATE site_edits SET state='done',result='applied' WHERE id=?").run(edit);
  pass(20, due);
  assert.equal(row(testId).result, null, 'another reason starts the count again');
  pass(5, due);
  assert.equal(row(testId).result, 'couldnt_run');
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(busy);
});

test('waiting in line has the same rule: seven watched days, not seven days on the calendar', () => {
  const f = fixture('queue'), second = siteRow(f.live, 'queue-2'); backupRow(second);
  const first = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  now += 1000;
  const next = rt.createRestoreTest({ siteId: second, serverId: f.testServer, actor: 'a' }).id;
  db.prepare("UPDATE restore_tests SET started_at=?,deadline_at=?,step='check_health',progress=? WHERE id=?").run(at(), new Date(now + 900 * HOUR).toISOString(), JSON.stringify({ nextPollAt: now + 900 * HOUR }), first);
  pass(100); now += 200 * HOUR; pass(60);
  assert.equal(row(next).result, null);
  pass(10);
  assert.match(row(next).reason, /^The test could not start within 7 days\. Other restore tests/);
  rt.cancelRestoreTest(first, 'a'); rt.tickRestoreTests();
  db.prepare("UPDATE restore_tests SET cleanup='done' WHERE id=?").run(first); db.prepare("UPDATE jobs SET status='completed' WHERE type='restore-test'").run();
});

test('a wait whose reason keeps changing ends after seven days, also further back in line, with the last reason', () => {
  const f = fixture('changing'), second = siteRow(f.live, 'changing-2'), busy = siteRow(f.testServer, 'changing-app'); backupRow(second);
  const first = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  now += 1000;
  const behind = rt.createRestoreTest({ siteId: second, serverId: f.testServer, actor: 'a' }).id;
  let edit = null;
  const swap = () => {
    if (edit) { db.prepare("UPDATE site_edits SET state='done',result='applied' WHERE id=?").run(edit); edit = null; policyOn(busy, now + 60_000); return; }
    edit = randomUUID(); db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,created_by,created_at) VALUES(?,?,?,'running','a',?)").run(edit, busy, f.testServer, at());
  };
  pass(167, swap, HOUR / 2);
  assert.deepEqual([row(first).result, row(behind).result], [null, null]);
  now += 300 * HOUR; rt.recoverInterruptedRestoreTests(); pass(0.5, swap, HOUR / 2);
  assert.deepEqual([row(first).result, row(behind).result], [null, null], 'time with DockNest off does not count');
  pass(3, swap, HOUR / 2);
  for (const testId of [first, behind]) {
    assert.equal(row(testId).result, 'couldnt_run');
    assert.match(row(testId).reason, /^The test could not start within 7 days\. The last reason: Waiting for a (Safe Edit|backup that is due) on the test server\.$/);
    assert.equal(row(testId).started_at, null);
  }
  if (edit) swap();
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(busy);
});

test('time spent in line behind other tests does not count, and a claimed test is never ended', () => {
  const f = fixture('line'), second = siteRow(f.live, 'line-2'); backupRow(second);
  const first = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  now += 1000;
  const next = rt.createRestoreTest({ siteId: second, serverId: f.testServer, actor: 'a' }).id;
  db.prepare("UPDATE restore_tests SET started_at=?,deadline_at=?,step='check_health',progress=? WHERE id=?").run(at(), new Date(now + 90 * HOUR).toISOString(), JSON.stringify({ nextPollAt: now + 90 * HOUR }), first);
  pass(30);
  assert.equal(row(next).result, null);
  assert.equal(waitingFor(second), 'Waiting for another restore test on the test server.');
  rt.cancelRestoreTest(first, 'a'); rt.tickRestoreTests(); rt.tickRestoreTests();
  assert.deepEqual(testJobs(next), [{ status: 'test_queued', stage: 'check_space' }]);
  db.prepare("UPDATE jobs SET status='test_running' WHERE type='restore-test' AND json_extract(details,'$.testId')=?").run(next);
  pass(30);
  assert.equal(row(next).result, null);
  db.prepare("UPDATE jobs SET status='completed' WHERE type='restore-test' AND json_extract(details,'$.testId')=?").run(next);
  rt.cancelRestoreTest(next, 'a'); rt.tickRestoreTests();
  assert.equal(row(next).result, 'cancelled');
});

test('one unfinished test per site and one started test per test server; a second server test waits in line', async () => {
  const f = fixture('serial'), second = siteRow(f.live, 'serial-2'); backupRow(second);
  const first = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }), error => error.code === 'TEST_ACTIVE' && error.status === 409);
  const next = rt.createRestoreTest({ siteId: second, serverId: f.testServer, actor: 'a' }).id;
  const holds = test => !!test.started_at && (test.result === null || ['pending', 'failed'].includes(test.cleanup));
  let overlapped = false, waited = false;
  await drive(first, { until: () => finished(row(first)) && finished(row(next)), rounds: 400, onRound: () => { const a = row(first), b = row(next); if (holds(a) && holds(b)) overlapped = true; if ((holds(a) && !b.started_at) || (holds(b) && !a.started_at)) waited = true; } });
  assert.equal(overlapped, false, 'never two tests on one test server'); assert.equal(waited, true, 'the other test waited in line');
  assert.equal(row(first).result, 'passed'); assert.equal(row(next).result, 'passed');
  assert.throws(() => db.prepare("UPDATE restore_tests SET started_at=?,result=NULL WHERE id=?").run(at(), first), /written once/);
});

test('busy() ignores tests: the site backs up, scrubs and restores while its test runs on another server', async () => {
  const f = fixture('busy');
  answers['restore-test-run:poll'] = request => ({ outcome: 'ok', healthy: true, ...(request.final ? { checks: [{ name: 'Still running', kind: 'stable', target: null, status: 'passed', detail: null }] } : {}) });
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  await drive(testId, { until: test => test.step === 'check_health' });
  const backup = enqueueBackup(f.siteId, 'qa');
  assert.equal(claimJob().id, backup.id); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(backup.id);
  const scrub = enqueueScrub(f.backupId, 'qa');
  assert.ok(scrub.id); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(scrub.id);
  assert.equal(deletionBlocked(f.backupId), true);
  const done = await drive(testId);
  assert.equal(done.result, 'passed'); assert.equal(deletionBlocked(f.backupId), false);
});

test('a worker restart ends an interrupted step couldnt_run and cleans up first; an interrupted clean-up runs again', async () => {
  const f = fixture('restart');
  const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a' }).id;
  await drive(testId, { until: test => test.step === 'restore_copy' });
  rt.tickRestoreTests();
  const job = claimJob(); assert.equal(job.status, 'test_queued'); assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'test_running');
  rt.recoverInterruptedRestoreTests();
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'failed');
  const stopped = row(testId);
  assert.equal(stopped.result, 'couldnt_run'); assert.equal(stopped.failed_step, 'restore_copy'); assert.equal(stopped.reason, 'DockNest restarted during this step, so the test stopped.'); assert.equal(stopped.cleanup, 'pending');
  rt.tickRestoreTests();
  const cleanup = claimJob(); assert.equal(JSON.parse(cleanup.details).step, 'clean_up');
  rt.recoverInterruptedRestoreTests();
  const done = await drive(testId);
  assert.equal(done.cleanup, 'done'); assert.equal(done.result, 'couldnt_run');
});

test('creating a test refuses unknown servers, the live server without opt-in, missing backups and external storage', () => {
  const f = fixture('create');
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: randomUUID(), actor: 'a' }), error => error.code === 'NO_TEST_SERVER');
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: f.live, actor: 'a' }), error => error.code === 'LIVE_SERVER_NOT_ALLOWED');
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'a', limits: { memoryMb: 100 } }), error => error.code === 'INVALID');
  const empty = siteRow(f.live, 'empty');
  assert.throws(() => rt.createRestoreTest({ siteId: empty, serverId: f.testServer, actor: 'a' }), error => error.code === 'NO_VERIFIED_BACKUP');
  const external = siteRow(f.live, 'external'); backupRow(external, { kind: 'docker', containers: [{}], excludedPaths: [{ path: '/mnt/media', requiredForRestore: true }] });
  assert.throws(() => rt.createRestoreTest({ siteId: external, serverId: f.testServer, actor: 'a' }), error => error.code === 'EXTERNAL_STORAGE');
  const live = rt.createRestoreTest({ siteId: f.siteId, serverId: f.live, liveServer: true, actor: 'a', limits: { memoryMb: 700, cpus: 0.75, timeLimitMinutes: 45 } }).id;
  assert.deepEqual(row(live).limits, { timeLimitMinutes: 45, memoryMb: 700, cpus: 0.75, internet: false, liveServer: true });
  db.prepare('UPDATE restore_tests SET cancel_requested=1 WHERE id=?').run(live); rt.tickRestoreTests();
});

test('upgrade safety: with no restore test rows the tick, claims and busy rules behave as before', () => {
  const live = serverRow('plain'), siteId = siteRow(live, 'plain');
  const before = db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n;
  rt.tickRestoreTests();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM restore_test_settings').get().n, 0, 'tests are off for every site');
  const job = enqueueBackup(siteId, 'qa');
  assert.equal(claimJob().id, job.id); db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(job.id);
});

function copyTarget(label) {
  const targetId = randomUUID();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, label, '192.0.2.20', 22, 'docknest', 'a'.repeat(64), 'password', 'sealed-fixture', '/home/docknest', 1e12, 'connected', at(), at());
  return targetId;
}
const copyOf = (backupId, targetId, status = 'verified') => db.prepare('INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(backup_id,target_id) DO UPDATE SET status=excluded.status').run(backupId, targetId, `sftp:${targetId}:/home/docknest/${backupId}.enc`, status, status === 'verified' ? at() : null, at(), at());
function chainRows(siteId) {
  const chainId = randomUUID(), full = backupRow(siteId, { kind: 'docker', containers: [{ id: 'a' }], chain: { id: chainId, position: 0, parentBackupId: null, parentSha256: null } });
  now += 1000;
  const increment = backupRow(siteId, { kind: 'docker', containers: [{ id: 'a' }], chain: { id: chainId, position: 1, parentBackupId: full, parentSha256: 'a'.repeat(64) } });
  db.prepare("INSERT INTO backup_chain_links VALUES(?,'full',?,NULL,0)").run(full, chainId);
  db.prepare("INSERT INTO backup_chain_links VALUES(?,'incremental',?,?,1)").run(increment, chainId, full);
  return { full, increment };
}

test('a test from a copy picks the newest backup copied there, reads only that copy and records it; the default still tests the main package', async () => {
  const f = fixture('offsite'), target = copyTarget('Offsite SFTP');
  copyOf(f.backupId, target);
  now += 1000; const newer = backupRow(f.siteId);
  assert.equal(rt.latestTestableBackup(f.siteId).id, newer);
  assert.equal(rt.latestTestableBackup(f.siteId, target).id, f.backupId);
  answers.upload = async ({ prepare, sourceTargetId }) => { assert.equal(sourceTargetId, target); await prepare(); return { plaintextChecksum: 'f'.repeat(64), source: { targetId: target, name: 'Offsite SFTP', role: 'copy', status: 'verified', verifiedAt: at() } }; };
  const { id: testId } = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, sourceTargetId: target, actor: 'admin-1' });
  assert.equal(row(testId).limits.sourceTargetId, target);
  const done = await drive(testId);
  assert.equal(done.result, 'passed', done.reason ?? ''); assert.equal(done.backup_id, f.backupId);
  assert.deepEqual(done.progress.source, { role: 'copy', targetId: target, name: 'Offsite SFTP' });
  assert.equal(rt.loadSteps(testId).find(step => step.step === 'copy_backup').detail, 'From the copy on Offsite SFTP');
  assert.deepEqual(views.detailFor(testId).source, { role: 'copy', name: 'Offsite SFTP', chosen: true });
  assert.equal(views.cardFor(f.siteId).last.source.role, 'copy');
  assert.equal(backupVerification(f.backupId).isolatedRestore.sourceTargetId, target, 'the evidence says which storage was restored');
  answers.upload = undefined; calls.length = 0;
  const plain = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'admin-1' }).id);
  assert.equal(plain.result, 'passed'); assert.equal(plain.backup_id, newer);
  assert.equal(calls.find(call => call.request.operation === 'upload').options.sourceTargetId, null);
  assert.equal(plain.limits.sourceTargetId, undefined); assert.equal(views.detailFor(plain.id).source, null);
});

test('a test from a copy fails closed: a missing or unverified link is "couldn\'t run" before the server is touched, and an unreadable copy never falls back', async () => {
  const f = fixture('offsite-closed'), target = copyTarget('Offsite bucket');
  const empty = siteRow(f.live, 'no-copies'); backupRow(empty);
  assert.throws(() => rt.createRestoreTest({ siteId: empty, serverId: f.testServer, sourceTargetId: target, actor: 'a' }), error => error.code === 'NO_VERIFIED_COPY' && /no verified copy on Offsite bucket/.test(error.message));
  assert.throws(() => rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, sourceTargetId: randomUUID(), actor: 'a' }), error => error.code === 'SOURCE_UNAVAILABLE');
  const { full, increment } = chainRows(f.siteId);
  copyOf(increment, target);
  const historyBefore = db.prepare('SELECT COUNT(*) AS n FROM backup_verification_history').get().n;
  for (const status of [null, 'failed']) {
    if (status) copyOf(full, target, status);
    const testId = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, sourceTargetId: target, actor: 'a' }).id;
    assert.equal(row(testId).backup_id, increment);
    const done = await drive(testId);
    assert.equal(done.result, 'couldnt_run'); assert.equal(done.failed_step, 'check_space'); assert.equal(done.cleanup, 'done', 'nothing reached the test server');
    assert.equal(done.reason, `Backup ${full}, which this backup builds on, has no verified copy on Offsite bucket, so the test did not run. It never falls back to the main storage.`);
    assert.ok(!ops(testId).some(op => ['restore-test-check', 'upload'].includes(op)), 'no helper call and no upload');
  }
  copyOf(full, target);
  answers.upload = async ({ prepare }) => { await prepare(); throw Object.assign(new Error('unreadable'), { code: 'copy_unavailable', backupId: full, own: false }); };
  const unreadable = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, sourceTargetId: target, actor: 'a' }).id);
  assert.equal(unreadable.result, 'couldnt_run'); assert.equal(unreadable.failed_step, 'copy_backup');
  assert.match(unreadable.reason, new RegExp(`^Backup ${full}, which this backup builds on, could not be read from Offsite bucket`));
  assert.ok(ops(unreadable.id).includes('restore-test-teardown'), 'clean-up ran after prepare');
  answers.upload = async () => { throw Object.assign(new Error('unreadable'), { code: 'copy_unavailable', backupId: increment, own: true }); };
  const own = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, sourceTargetId: target, actor: 'a' }).id);
  assert.equal(own.reason, 'The copy on Offsite bucket could not be read or did not pass authentication, so the test did not run. It never falls back to the main storage.');
  assert.equal(db.prepare('SELECT verified FROM backups WHERE id=?').get(increment).verified, 1, 'the main package is never marked unverified by its copy');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backup_verification_history').get().n, historyBefore, 'couldnt_run writes no evidence');
  const queued = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, sourceTargetId: target, actor: 'a' }).id;
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(target);
  const removed = await drive(queued);
  assert.equal(removed.result, 'couldnt_run'); assert.match(removed.reason, /copy storage chosen for this test was removed/);
});

test('a test from a copy ignores copies queued for deletion on that storage', async () => {
  const f = fixture('offsite-deleting'), target = copyTarget('Offsite deleting');
  const { full, increment } = chainRows(f.siteId);
  copyOf(full, target); copyOf(increment, target);
  db.prepare("UPDATE backup_copies SET delete_state='pending' WHERE backup_id=? AND target_id=?").run(full, target);
  const done = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, backupId: increment, sourceTargetId: target, actor: 'a' }).id);
  assert.equal(done.result, 'couldnt_run'); assert.equal(done.failed_step, 'check_space');
  assert.match(done.reason, new RegExp(`^Backup ${full}, which this backup builds on, has no verified copy on Offsite deleting`));
});

test('a noted ownership check never changes the result: the test passes and the differences are kept for the details view', async () => {
  const f = fixture('owners');
  const samples = Array.from({ length: 25 }, (_, index) => ({ category: 'owner', path: 'data/f' + index + '\u202e\u0007\u061c\u2028\u2029', expected: '1000', actual: '0' }));
  const noted = { name: 'Files and permissions', kind: 'ownership', target: null, status: 'noted', detail: '1,284 files compared; 25 differences: 25 owners; setuid removed 1' };
  answers['restore-test-run:restore'] = () => ({ outcome: 'ok', kind: 'docker', containers: 2, running: 2, networkMode: 'isolated-internal', mailBlocked: false, checks: [{ name: 'Package complete', kind: 'package', target: null, status: 'passed', detail: null }, noted], ownership: { compared: 1284, differences: 1, partial: false, counts: { owner: 25, group: 'x', mode: -1 }, stripped: { setuid: 1 }, samples: [...samples, { category: 'secret', path: 'x', expected: 'y', actual: 'z' }] } });
  const { id: testId } = rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'admin-1' });
  const done = await drive(testId);
  assert.equal(done.result, 'passed'); assert.equal(done.failed_step, null); assert.equal(done.reason, null);
  assert.deepEqual(done.checks.find(check => check.kind === 'ownership'), noted);
  assert.equal(backupVerification(f.backupId).isolatedRestore.status, 'passed');
  const detail = views.detailFor(testId);
  assert.deepEqual(detail.checks.find(check => check.kind === 'ownership').status, 'noted');
  assert.equal(detail.ownership.compared, 1284); assert.equal(detail.ownership.differences, 25, 'differences are counted from the categories, not taken from the helper');
  assert.deepEqual(detail.ownership.counts, { owner: 25, group: 0, mode: 0, type: 0, symlink: 0, hardlink: 0, missing: 0 });
  assert.deepEqual(detail.ownership.stripped, { setuid: 1, setgid: 0, capability: 0 });
  assert.equal(detail.ownership.findings.length, 20);
  assert.deepEqual(detail.ownership.findings[0], { category: 'owner', path: 'data/f0', expected: '1000', actual: '0' });
  assert.throws(() => db.prepare('DELETE FROM restore_test_findings WHERE test_id=?').run(testId), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM restore_test_ownership WHERE test_id=?').run(testId), /append-only/);
});

test('an older helper answer without the ownership check still passes and has no ownership details', async () => {
  const f = fixture('owners-old');
  const done = await drive(rt.createRestoreTest({ siteId: f.siteId, serverId: f.testServer, actor: 'admin-1' }).id);
  assert.equal(done.result, 'passed');
  assert.equal(views.detailFor(done.id).ownership, null);
  assert.equal(done.checks.some(check => check.kind === 'ownership'), false);
});
