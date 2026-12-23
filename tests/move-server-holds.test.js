import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-move-holds-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { db } = await import('../src/db.js');
const { claimJob, executeJob, enqueueBackup } = await import('../src/engine.js');
const moves = await import('../src/moves/engine.js');
const { dnsResolver } = await import('../src/moves/dns.js');
const { runWorkerLoop } = await import('../src/worker-loop.js');
const { jobClaimable } = await import('../src/job-claim.js');
const { holdingJob, clearLaneHolds } = await import('../src/lane-holds.js');
const { acquireLease } = await import('../src/worker-lease.js');
const { moveActive } = await import('../src/installs.js');

const holder = randomUUID();
acquireLease(db, holder, { ttl: 3600000 });
const at = (offset = 0) => new Date(Date.now() + offset).toISOString();
const MINUTE = 60_000, HOUR = 60 * MINUTE;
let host = 10;
function serverRow(name) {
  const serverId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, '198.51.100.' + host++, 22, 'root', 'fixture', '0'.repeat(64), at());
  return serverId;
}
function siteRow(serverId, name, domains = [name + '.example.com']) {
  const siteId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ containers: [name + '-web'], domains, healthUrl: 'http://127.0.0.1:8080/health' }), at());
  return siteId;
}
function jobRow(siteId, status, type = 'backup', { offset = 0, details = {} } = {}) {
  const jobId = randomUUID();
  db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,details) VALUES(?,?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, at(offset), status.endsWith('queued') ? null : at(offset), JSON.stringify(details));
  return jobId;
}
const setJob = (jobId, status) => db.prepare('UPDATE jobs SET status=?,finished_at=? WHERE id=?').run(status, at(), jobId);
const jobStatus = jobId => db.prepare('SELECT status FROM jobs WHERE id=?').get(jobId).status;

const calls = [], deployed = new Map(), faults = {}, unreachable = new Set(), rejected = new Set(), refusesLogin = new Set(), stalled = new Set(), copyRuns = new Set(), missing = new Set(), stoppedWithTest = new Map(), halfCopies = new Set();
const NEEDS_MOVE = ['deploy-restore', 'deploy-teardown', 'move-test', 'move-resume-source', 'move-retire-source', 'move-finalize-target', 'move-certificate', 'move-stop-target', 'move-unretire-source', 'move-lock-status'];
moves.moveTransport.wait = async () => {};
moves.moveTransport.upload = async () => { if (faults.upload) throw Object.assign(new Error('connect'), { code: 'ECONNRESET' }); return { plaintextChecksum: 'f'.repeat(64) }; };
moves.moveTransport.remote = async (server, request, options = {}) => {
  calls.push({ serverId: server.id, operation: request.operation, mode: request.mode, moveId: request.moveId, copyRuns: copyRuns.has(request.moveId), compose: request.compose, checkRemoval: request.checkRemoval });
  if (NEEDS_MOVE.includes(request.operation) && !request.moveId) throw Object.assign(new Error('badly formed hexadecimal UUID string'), { remoteReported: true });
  if (refusesLogin.has(server.id)) throw refusesLogin.error;
  if (rejected.has(server.id)) throw Object.assign(new Error('Handshake failed'), { hostKeyRejected: true });
  if (stalled.has(request.operation)) return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { aborted: true })), { once: true }));
  if (unreachable.has(server.id)) throw Object.assign(new Error('connect'), { code: 'ECONNREFUSED' });
  const fault = faults[request.mode === 'live' ? 'live' : request.operation];
  if (request.mode === 'live') { copyRuns.add(request.moveId); halfCopies.add(request.moveId); }
  if (fault) throw Object.assign(new Error(fault), { remoteReported: true });
  const state = deployed.get(request.moveId) ?? new Set();
  switch (request.operation) {
    case 'move-facts': return request.role === 'source'
      ? { addresses: [server.host], ownership: { engine: { mode: 'none' }, modes: { checked: true, scanned: 3, truncated: false, unreadable: 0, xattrChecked: true, findings: [] } }, site: { kind: 'container', domains: request.config.domains, containerCount: 1, architecture: 'x86_64', ports: [], bindPaths: ['/srv/app'], handPlaced: [], names: { containers: ['web'], volumes: ['app-data'], networks: [] }, networks: [], volumes: [{ name: 'app-data', labels: {} }], running: ['cid-web'], nginxDirectives: [], web: 8080, maintenanceReady: true, env: [] } }
      : { uid: 0, architecture: 'x86_64', dockerVersion: '29.0.1', composeVersion: '2.29.1', freeBytes: 100 * 1024 ** 3, totalBytes: 200 * 1024 ** 3, stagingWritable: true, usedPorts: [22, 80], nginx: { installed: true, configOk: true, running: true, confDir: '/etc/nginx/conf.d', serverNames: [] }, webPortOwner: 'nginx', certbot: { installed: false, account: false }, addresses: [server.host], probe: { existingPaths: [], conflicts: {} }, ownership: { engine: { mode: 'none' }, filesystem: { mounts: [{ mount: '/', filesystem: 'ext4', readOnly: false, noexec: false, nosuid: false, rootSquash: false, sample: '/srv/app' }], features: { setid: true, xattr: true } } } };
    case 'deploy-status': return { present: state.size > 0 || halfCopies.has(request.moveId), deployed: [...state], finalized: false, ...(request.checkContainers && missing.has(request.moveId) ? { missing: ['web'] } : {}) };
    case 'deploy-restore': state.add(request.mode); deployed.set(request.moveId, state); return { mode: request.mode, kind: 'docker', containers: ['web'], running: ['web'], ports: [], paths: ['/srv/app'], mailBlocked: false };
    case 'deploy-teardown': deployed.delete(request.moveId); halfCopies.delete(request.moveId); copyRuns.delete(request.moveId); return { removed: true };
    case 'move-test': return { containersHealthy: true, http: { status: 200, ok: true } };
    case 'move-certificate': return { status: 'needs-owner', reason: 'no-certbot' };
    case 'move-finalize-target': return { finalized: true };
    case 'move-retire-source': return { containers: [] };
    case 'move-resume-source': return { resumed: true, running: 1 };
    case 'move-stop-target': copyRuns.delete(request.moveId); stoppedWithTest.set(request.moveId, !!request.withTestCopy); return { containers: [{ id: 'n1', name: 'web', restartPolicy: 'always' }], maintenance: true };
    case 'move-unretire-source': return { started: 1, containers: [] };
    case 'move-start-target': return { started: 1, containers: [] };
    case 'move-remove-old': return { containers: 1, volumes: [], paths: [], dataKept: true };
    case 'move-lock-status': return { busy: false };
    default: throw new Error('unexpected operation ' + request.operation);
  }
};
let dnsAnswer = '192.0.2.1';
dnsResolver.resolve = async () => [{ A: [dnsAnswer], AAAA: [] }];

const stateOf = moveId => db.prepare('SELECT state FROM site_moves WHERE id=?').get(moveId).state;
const step = (moveId, name) => { const row = db.prepare('SELECT * FROM site_move_steps WHERE move_id=? AND step=?').get(moveId, name); return { ...row, resources: JSON.parse(row.resources), result: JSON.parse(row.result) }; };
const finalJobOf = moveId => step(moveId, 'final_sync').resources.jobId;
const resumed = moveId => { const from = calls.findLastIndex(call => call.mode === 'live' && call.moveId === moveId); return calls.slice(from + 1).filter(call => call.operation === 'move-resume-source'); };
function completeBackup(job) {
  db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=?").run(at(), job.id);
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), job.site_id, job.id, at(), join(directory, job.id + '.enc'), 2048, 'b'.repeat(64), '{}', 0, 1, at());
}
async function startMove(siteId, target) {
  const draft = await moves.previewMove({ siteId, targetServerId: target }, 'admin');
  assert.equal(draft.ok, true, JSON.stringify(draft.blockers));
  await moves.startMove(draft.id, { preflightHash: draft.preflightHash }, 'admin');
  return draft.id;
}
async function world(label, domains) {
  const source = serverRow(label + '-old'), target = serverRow(label + '-new');
  const siteId = siteRow(source, label, domains), onSource = siteRow(source, label + '-neighbour'), onTarget = siteRow(target, label + '-tenant');
  return { source, target, siteId, onSource, onTarget, moveId: await startMove(siteId, target) };
}
async function work(until, rounds = 60) {
  for (let round = 0; round < rounds; round++) {
    moves.tickMoves();
    await new Promise(resolve => setImmediate(resolve));
    if (until()) return true;
    const job = claimJob();
    if (job?.type === 'site-move') await executeJob(job); else if (job) completeBackup(job);
  }
  return false;
}
async function finalQueued(label, domains) {
  const scene = await world(label, domains);
  assert.ok(await work(() => step(scene.moveId, 'final_sync').state === 'running'), 'the final copy is queued');
  return scene;
}
async function finalRunning(label, domains) {
  const scene = await finalQueued(label, domains), job = claimJob();
  assert.equal(job?.id, finalJobOf(scene.moveId));
  return { ...scene, job };
}
async function goLiveFailed(label, domains) {
  const scene = await finalRunning(label, domains);
  completeBackup(scene.job);
  assert.ok(await work(() => db.prepare("SELECT 1 FROM jobs WHERE type='site-move' AND status='move_queued' AND site_id=?").get(scene.siteId)));
  faults.live = 'no space left';
  await executeJob(claimJob());
  delete faults.live;
  assert.equal(step(scene.moveId, 'deploy_final').state, 'failed');
  return scene;
}
test.beforeEach(() => {
  for (const key of Object.keys(faults)) delete faults[key];
  unreachable.clear(); rejected.clear(); refusesLogin.clear(); stalled.clear(); copyRuns.clear(); halfCopies.clear(); calls.length = 0; dnsAnswer = '192.0.2.1'; moves.moveLimits.scale = 1;
  db.exec("UPDATE jobs SET status='failed' WHERE status NOT IN ('completed','failed'); UPDATE site_moves SET state='cancelled' WHERE state NOT IN ('rolled_back','cancelled','failed','switched_back','cleaned'); DELETE FROM settings WHERE key LIKE 'cleanup_hold:%' OR key LIKE 'lane_hold:%'");
});

test('a container that uses the data of the copy is found before the final copy stops the old app', async () => {
  const captures = [], { transport } = await import('../src/engine.js'), original = transport.remote;
  transport.remote = async (server, request) => {
    if (request.operation === 'plan') return { fingerprint: 'plan', services: [], restartOrder: [] };
    captures.push([request.operation, calls.length]);
    throw Object.assign(new Error('the capture was reached'), { remoteReported: true });
  };
  try {
    const refused = await finalRunning('watched');
    faults['deploy-status'] = 'Container filebrowser on this server uses data of this copy, so DockNest removes nothing. Stop it and move it off that data, then try again.';
    faults['deploy-teardown'] = faults['deploy-status'];
    await executeJob(refused.job);
    assert.deepEqual(captures, [], 'the old app was not touched');
    const asked = calls.findLast(call => call.operation === 'deploy-status');
    assert.deepEqual([asked.serverId, asked.checkRemoval, asked.moveId], [refused.target, true, refused.moveId]);
    assert.ok(await work(() => stateOf(refused.moveId) === 'recovery_required'));
    assert.equal(calls.some(call => call.operation === 'move-resume-source'), false, 'the old app never stopped, so it is not started');
    const view = moves.moveView(refused.moveId);
    assert.match(view.error, /Container filebrowser on this server uses data of this copy/);
    assert.equal(step(refused.moveId, 'final_sync').attempt, 0);
    delete faults['deploy-status']; delete faults['deploy-teardown'];
    const clear = await finalRunning('unwatched');
    await executeJob(clear.job);
    assert.equal(captures[0]?.[0], 'capture', 'without such a container the final copy starts');
  } finally { transport.remote = original; }
});

test('a final copy that was refused before the stop holds no server, and one that failed after the stop still does', async () => {
  const { transport } = await import('../src/engine.js'), original = transport.remote;
  transport.remote = async (server, request, onStage) => {
    if (request.operation === 'plan') return { fingerprint: 'plan', services: [], restartOrder: [] };
    onStage('source_ready');
    throw Object.assign(new Error('no space left'), { remoteReported: true });
  };
  const others = scene => [enqueueBackup(scene.onSource).id, enqueueBackup(scene.onTarget).id];
  try {
    const lost = await finalRunning('refused-lost');
    unreachable.add(lost.target);
    await executeJob(lost.job);
    assert.ok(await work(() => step(lost.moveId, 'deploy_test').resources.waitsForServer));
    assert.equal(stateOf(lost.moveId), 'rolling_back');
    const free = others(lost);
    assert.deepEqual(free.map(jobClaimable), [true, true], 'the new server cannot be reached, but the app was never stopped');
    free.forEach(jobId => setJob(jobId, 'completed')); unreachable.clear();
    db.prepare("UPDATE site_moves SET state='cancelled' WHERE id=?").run(lost.moveId);

    const blocked = await finalRunning('refused-container');
    faults['deploy-status'] = faults['deploy-teardown'] = 'Container filebrowser on this server uses data of this copy, so DockNest removes nothing.';
    await executeJob(blocked.job);
    assert.ok(await work(() => stateOf(blocked.moveId) === 'recovery_required'));
    const open = others(blocked);
    assert.deepEqual(open.map(jobClaimable), [true, true], 'the container is still there, but the app was never stopped');
    assert.doesNotMatch(moves.moveView(blocked.moveId).statusLine, /wait for your choice/);
    open.forEach(jobId => setJob(jobId, 'completed')); delete faults['deploy-status']; delete faults['deploy-teardown'];

    const stopped = await finalRunning('failed-stopped');
    await executeJob(stopped.job);
    assert.equal(jobStatus(stopped.job.id), 'failed');
    const held = others(stopped);
    moves.tickMoves();
    assert.deepEqual([step(stopped.moveId, 'final_sync').state, step(stopped.moveId, 'final_sync').attempt], ['failed', 1]);
    assert.deepEqual(held.map(jobClaimable), [false, false], 'the app is stopped, so both servers stay held');
    faults['move-resume-source'] = 'did not start';
    await executeJob(claimJob()); moves.tickMoves();
    assert.equal(stateOf(stopped.moveId), 'recovery_required');
    assert.equal(jobClaimable(held[0]), false, 'the old server stays held while the app does not run');
  } finally { transport.remote = original; }
});

test('while the moved app is stopped no other app starts work on either server; the hold ends when the new copy is live', async () => {
  const { job, moveId, siteId, onSource, onTarget } = await finalRunning('gap');
  const waiting = [enqueueBackup(onSource).id, enqueueBackup(onTarget).id];
  assert.equal(claimJob(), undefined, 'nothing starts during the final copy');
  completeBackup(job);
  assert.equal(claimJob(), undefined, 'nothing slips in between the final copy and the start on the new server');
  moves.tickMoves();
  const live = claimJob();
  assert.equal(live?.type, 'site-move'); assert.equal(live.site_id, siteId);
  await executeJob(live);
  moves.tickMoves();
  assert.equal(step(moveId, 'switch_dns').state, 'done');
  assert.deepEqual([claimJob()?.id, claimJob()?.id].sort(), waiting.sort(), 'both servers are free again while DockNest waits for DNS');
});

test('the final copy stops the app only when both servers are free', async () => {
  const { moveId, onTarget } = await finalQueued('drain');
  const running = jobRow(onTarget, 'running', 'backup', { offset: -1000 });
  assert.equal(claimJob(), undefined, 'the new server is still busy, so the app stays online');
  const newer = jobRow(onTarget, 'queued', 'backup', { offset: 1000 });
  setJob(running, 'completed');
  assert.equal(claimJob()?.id, finalJobOf(moveId), 'the final copy keeps its place ahead of newer work');
  assert.equal(jobStatus(newer), 'queued');
});

test('starting the app again comes before older backups that wait on other servers', async () => {
  const { job, siteId } = await finalRunning('lane');
  const elsewhere = jobRow(siteRow(serverRow('lane-third'), 'lane-third'), 'queued', 'backup', { offset: -HOUR });
  completeBackup(job); moves.tickMoves();
  const next = claimJob();
  assert.equal(next?.site_id, siteId); assert.equal(next.type, 'site-move'); assert.equal(jobStatus(elsewhere), 'queued');
});

test('the hold survives a worker restart and ends on every final state', async () => {
  const restart = () => { db.prepare("UPDATE jobs SET status='failed',stage='failed',finished_at=? WHERE status='move_running'").run(at()); clearLaneHolds(); db.prepare("UPDATE jobs SET status='recovery_required',finished_at=? WHERE status='running'").run(at()); };
  const first = await finalRunning('restart');
  completeBackup(first.job); moves.tickMoves();
  const tenant = enqueueBackup(first.onTarget).id;
  assert.equal(claimJob()?.type, 'site-move');
  restart();
  assert.equal(claimJob(), undefined, 'after a restart in the middle of the start both servers are still held');
  moves.tickMoves();
  const again = claimJob();
  assert.equal(again?.type, 'site-move', 'and the move goes on by itself');
  setJob(again.id, 'failed');
  for (const state of ['completed', 'retention_expired', 'rolled_back', 'cancelled', 'failed', 'switched_back', 'cleaned', 'recovery_required']) {
    db.prepare('UPDATE site_moves SET state=? WHERE id=?').run(state, first.moveId);
    assert.equal(claimJob()?.id, tenant, `${state} holds nothing`);
    db.prepare("UPDATE jobs SET status='queued' WHERE id=?").run(tenant);
  }
  db.prepare("UPDATE site_moves SET state='cancelled' WHERE id=?").run(first.moveId); setJob(tenant, 'completed');

  const second = await finalRunning('crash');
  const other = enqueueBackup(second.onTarget).id;
  restart(); moves.tickMoves();
  assert.equal(stateOf(second.moveId), 'rolling_back');
  assert.equal(claimJob()?.id, other, 'a move that needs its owner first does not hold other apps back');
});

for (const lanes of [1, 4]) test(`two moves in opposite directions both finish with ${lanes} at a time, one job per server`, async () => {
  const a = serverRow('cross-a' + lanes), b = serverRow('cross-b' + lanes);
  const tenants = [siteRow(a, 'cross-ta' + lanes), siteRow(b, 'cross-tb' + lanes)];
  const ids = [await startMove(siteRow(a, 'cross-one' + lanes, []), b), await startMove(siteRow(b, 'cross-two' + lanes, []), a)];
  const backups = tenants.map(siteId => enqueueBackup(siteId).id);
  const busy = new Set(); let overlap = false, idles = 0;
  const run = holdingJob(async job => {
    const details = JSON.parse(job.details || '{}'), used = [details.targetServerId ?? db.prepare('SELECT server_id FROM sites WHERE id=?').get(job.site_id).server_id, details.sourceServerId].filter(Boolean);
    if (used.some(serverId => busy.has(serverId))) overlap = true;
    used.forEach(serverId => busy.add(serverId));
    await new Promise(resolve => setTimeout(resolve, 2));
    if (job.type === 'site-move') await executeJob(job); else completeBackup(job);
    used.forEach(serverId => busy.delete(serverId));
  }, holder);
  const finished = () => ids.every(moveId => stateOf(moveId) === 'completed') && backups.every(jobId => jobStatus(jobId) === 'completed');
  await runWorkerLoop({ active: () => !finished() && idles < 400, maxJobs: () => lanes, maintenanceOverdue: () => false, maintain: async () => {}, tick: () => moves.tickMoves(), claimSelfBackup: () => null, executeSelfBackup: async () => {}, claimJob: () => claimJob(), executeJob: run, idle: () => { idles++; return new Promise(resolve => setTimeout(resolve, 1)); } });
  assert.deepEqual(ids.map(stateOf), ['completed', 'completed']);
  assert.equal(overlap, false);
});

test('two moves that both have their app stopped never block each other for good', async () => {
  const first = await finalRunning('pair');
  completeBackup(first.job); moves.tickMoves();
  db.prepare("UPDATE site_moves SET state='recovery_required',updated_at=? WHERE id=?").run(at(-7 * HOUR), first.moveId);
  db.exec("UPDATE jobs SET status='failed' WHERE status='move_queued'");
  const back = siteRow(first.target, 'pair-back'), second = await startMove(back, first.source);
  assert.ok(await work(() => step(second, 'final_sync').state === 'running'));
  completeBackup(claimJob());
  db.prepare("UPDATE site_moves SET state='running' WHERE id=?").run(first.moveId);
  assert.ok(await work(() => [first.moveId, second].every(moveId => step(moveId, 'deploy_final').state === 'done')), 'both copies start');
});

test('go-live fails: the old app starts again at once although the new server is held or busy; removing the copy waits', async () => {
  for (const [label, status, type] of [['undo-held', 'recovery_required', 'restore'], ['undo-busy', 'running', 'backup']]) {
    const { moveId, source, target, onTarget } = await goLiveFailed(label);
    const unrelated = jobRow(onTarget, status, type);
    await work(() => false, 6);
    assert.deepEqual(resumed(moveId).map(call => call.serverId), [source], `${label}: the old app is started again`);
    assert.equal(stateOf(moveId), 'rolling_back');
    assert.equal(calls.slice(calls.findLastIndex(call => call.mode === 'live')).some(call => call.operation === 'deploy-teardown'), false, `${label}: nothing touches the new server yet`);
    assert.match(moves.moveView(moveId).statusLine, /runs on \S+-old again\. DockNest removes the copy on \S+-new as soon as that server is free\.$/);
    setJob(unrelated, 'failed');
    await work(() => false, 6);
    assert.equal(stateOf(moveId), 'rolled_back');
    assert.equal(calls.at(-1).operation, 'deploy-teardown'); assert.equal(calls.at(-1).serverId, target);
  }
});

test('a hold of another app on the old server does not keep the stopped app down, and does not delay removing the copy', async () => {
  const { moveId, onSource } = await goLiveFailed('source-held');
  jobRow(onSource, 'recovery_required', 'restore');
  await work(() => false, 8);
  assert.equal(resumed(moveId).length, 1); assert.equal(stateOf(moveId), 'rolled_back');
});

test('the stopped app waits with a clear reason while starting it is not known to be safe', async () => {
  const busy = await goLiveFailed('wait-busy'), running = jobRow(busy.onSource, 'running');
  await work(() => false, 4);
  assert.equal(resumed(busy.moveId).length, 0, 'one job at a time per server still holds');
  assert.match(moves.moveView(busy.moveId).statusLine, /^wait-busy is stopped on wait-busy-old\. DockNest starts it again as soon as no other job runs on that server\.$/);
  setJob(running, 'completed');
  await work(() => false, 6);
  assert.equal(stateOf(busy.moveId), 'rolled_back');

  const cleaning = await goLiveFailed('wait-clean');
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('cleanup_hold:' + cleaning.source, JSON.stringify({ expiresAt: Date.now() + HOUR }));
  await work(() => false, 4);
  assert.equal(resumed(cleaning.moveId).length, 0);
  assert.match(moves.moveView(cleaning.moveId).statusLine, /as soon as the cleanup of that server ends\.$/);
  db.prepare('DELETE FROM settings WHERE key=?').run('cleanup_hold:' + cleaning.source);
  await work(() => false, 6);
  assert.equal(stateOf(cleaning.moveId), 'rolled_back');

  const own = await finalRunning('wait-own');
  setJob(own.job.id, 'recovery_required');
  await work(() => false, 4);
  assert.equal(calls.filter(call => call.operation === 'move-resume-source' && call.serverId === own.source).length, 0);
  assert.match(moves.moveView(own.moveId).statusLine, /^wait-own may be stopped on wait-own-old: a job of this app stopped partway.*Review recovery/);
  setJob(own.job.id, 'failed');
  await work(() => false, 6);
  assert.equal(stateOf(own.moveId), 'rolled_back');
  assert.equal(calls.filter(call => call.operation === 'move-resume-source' && call.serverId === own.source).length, 1);
});

test('Cancel while the start on the new server is queued behind a hold starts the old app again', async () => {
  const { job, moveId, onTarget } = await finalRunning('cancel-live');
  completeBackup(job); moves.tickMoves();
  jobRow(onTarget, 'recovery_required', 'restore');
  assert.equal(claimJob(), undefined);
  moves.cancelMove(moveId, 'admin');
  await work(() => false, 4);
  assert.equal(calls.filter(call => call.operation === 'move-resume-source').length, 1);
  assert.equal(step(moveId, 'final_sync').state, 'undone');
});

test('a start on the new server that stays blocked gives up and starts the old app again', async () => {
  const { job, moveId, onTarget } = await finalRunning('blocked-live');
  completeBackup(job); moves.tickMoves();
  jobRow(onTarget, 'recovery_required', 'restore');
  await work(() => false, 3);
  assert.equal(stateOf(moveId), 'running');
  db.prepare("UPDATE jobs SET created_at=? WHERE status='move_queued'").run(at(-31 * MINUTE));
  await work(() => false, 4);
  assert.equal(stateOf(moveId), 'rolling_back');
  assert.equal(calls.filter(call => call.operation === 'move-resume-source').length, 1);
});

test('waiting in the queue is not step time: the limit counts from the start of the job', async () => {
  const { moveId, onSource } = await finalQueued('queue');
  const blocker = jobRow(onSource, 'running');
  db.prepare("UPDATE site_move_steps SET started_at=? WHERE move_id=? AND step='final_sync'").run(at(-31 * MINUTE), moveId);
  db.prepare('UPDATE jobs SET created_at=? WHERE id=?').run(at(-31 * MINUTE), finalJobOf(moveId));
  moves.tickMoves();
  assert.equal(stateOf(moveId), 'running', 'half an hour in the queue does not end the move');
  setJob(blocker, 'completed');
  assert.equal(claimJob()?.id, finalJobOf(moveId));
  moves.tickMoves();
  assert.equal(stateOf(moveId), 'running');
  db.prepare('UPDATE jobs SET started_at=? WHERE id=?').run(at(-31 * MINUTE), finalJobOf(moveId));
  moves.tickMoves();
  assert.equal(stateOf(moveId), 'rolling_back');
  assert.match(step(moveId, 'final_sync').result.error, /^Final copy took longer than 30 minutes/);
});

test('a final copy that waits too long is cancelled with its move and never stops the app', async () => {
  const { moveId, siteId, onSource } = await finalQueued('overdue');
  const blocker = jobRow(onSource, 'running'), finalId = finalJobOf(moveId);
  db.prepare('UPDATE jobs SET created_at=? WHERE id=?').run(at(-7 * HOUR), finalId);
  moves.tickMoves();
  assert.equal(jobStatus(finalId), 'failed'); assert.equal(db.prepare('SELECT stage FROM jobs WHERE id=?').get(finalId).stage, 'cancelled');
  assert.match(step(moveId, 'final_sync').result.error, /^Final copy waited more than 6 hours/);
  setJob(blocker, 'completed');
  await work(() => false, 6);
  assert.equal(stateOf(moveId), 'rolled_back');
  assert.equal(calls.some(call => call.operation === 'move-resume-source'), false, 'the app was never stopped');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE site_id=? AND status='queued'").get(siteId).n, 0);
});

test('a final copy claimed just before it is given up is left alone', async () => {
  const { moveId } = await finalQueued('race');
  const finalId = finalJobOf(moveId);
  db.prepare('UPDATE jobs SET created_at=? WHERE id=?').run(at(-7 * HOUR), finalId);
  assert.equal(claimJob()?.id, finalId);
  moves.tickMoves();
  assert.equal(jobStatus(finalId), 'running'); assert.equal(step(moveId, 'final_sync').state, 'running'); assert.equal(stateOf(moveId), 'running');
});

test('Cancel while the final copy is queued withdraws it, so the app is not stopped for a cancelled move', async () => {
  const { moveId, onSource } = await finalQueued('cancel');
  const blocker = jobRow(onSource, 'running'), finalId = finalJobOf(moveId);
  moves.cancelMove(moveId, 'admin'); moves.tickMoves();
  assert.equal(jobStatus(finalId), 'failed');
  setJob(blocker, 'completed');
  await work(() => false, 6);
  assert.equal(stateOf(moveId), 'cancelled');
  assert.equal(calls.some(call => call.operation === 'move-resume-source'), false);
});

test('an app without a domain is undone the same way when its start on the new server fails', async () => {
  const { moveId } = await goLiveFailed('nodomain', []);
  await work(() => false, 8);
  assert.equal(stateOf(moveId), 'rolled_back'); assert.equal(resumed(moveId).length, 1);
});

const kind = operation => calls.filter(call => call.operation === operation);
const actions = moveId => moves.moveView(moveId).actions;
const settle = rounds => work(() => false, rounds);
async function copyUnconfirmed(label, domains) {
  const scene = await finalRunning(label, domains);
  completeBackup(scene.job); moves.tickMoves();
  const live = claimJob();
  faults.live = 'the copy did not become healthy'; faults['move-stop-target'] = 'docker did not answer';
  await executeJob(live);
  delete faults['move-stop-target']; delete faults.live;
  unreachable.add(scene.target);
  await settle(6);
  return scene;
}

test('an app without a domain: once its copy is live a failed finish offers Switch back and never Undo', async () => {
  for (const [label, upgraded] of [['live-now', false], ['live-3011', true]]) {
    const { moveId, siteId, source, target } = await world(label, []);
    faults['move-retire-source'] = 'docker did not answer';
    assert.ok(await work(() => stateOf(moveId) === 'recovery_required'), label);
    delete faults['move-retire-source'];
    if (upgraded) db.prepare('UPDATE site_moves SET switched_at=NULL WHERE id=?').run(moveId);
    else assert.ok(moves.moveView(moveId).switchedAt, 'the switch is recorded when the copy goes live');
    assert.deepEqual([actions(moveId).resolve.includes('undo'), actions(moveId).switchBack], [false, true]);
    await assert.rejects(async () => moves.resolveMove(moveId, 'undo', 'admin', { confirmation: label }), { status: 409 });
    calls.length = 0;
    await moves.switchBack(moveId, 'admin');
    await settle(10);
    assert.equal(stateOf(moveId), 'switched_back');
    assert.deepEqual(calls.filter(call => ['move-stop-target', 'move-resume-source', 'deploy-teardown'].includes(call.operation)).map(call => [call.serverId, call.operation]), [[target, 'move-stop-target'], [source, 'move-resume-source']]);
    assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId).server_id, source);
    assert.doesNotMatch(moves.moveView(moveId).statusLine, /undefined|DNS/);
  }
});

test('a move that 3.0.11 was undoing after its copy went live stops and offers Switch back', async () => {
  const { moveId } = await world('undo-3011', []);
  faults['move-retire-source'] = 'docker did not answer';
  await work(() => stateOf(moveId) === 'recovery_required');
  db.prepare("UPDATE site_moves SET state='rolling_back',switched_at=NULL WHERE id=?").run(moveId);
  calls.length = 0;
  await settle(4);
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.equal(kind('move-resume-source').length, 0); assert.equal(actions(moveId).switchBack, true);
});

test('a Switch back that 3.0.11 started after the undo had removed the copy goes on as an undo', async () => {
  const { moveId, source } = await world('removed-3011', []);
  assert.ok(await work(() => step(moveId, 'deploy_final').state === 'done'));
  faults['move-finalize-target'] = 'docker did not answer';
  await work(() => stateOf(moveId) === 'recovery_required'); delete faults['move-finalize-target'];
  await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
  faults['move-resume-source'] = 'docker did not answer'; await settle(4); delete faults['move-resume-source'];
  db.prepare("UPDATE site_move_steps SET state=CASE step WHEN 'deploy_final' THEN 'undone' ELSE 'undo_failed' END WHERE move_id=? AND step IN ('deploy_final','final_sync')").run(moveId);
  db.prepare("UPDATE site_move_steps SET state='pending',attempt=0 WHERE move_id=? AND step='finalize'").run(moveId);
  db.prepare('UPDATE site_moves SET switched_at=NULL WHERE id=?').run(moveId);
  unreachable.add(source); await assert.rejects(moves.resolveMove(moveId, 'retry', 'admin'), { status: 409 });
  assert.equal(moves.moveView(moveId).withoutOldServer, 'leave-stopped', 'there is no copy to start again');
  unreachable.clear(); await moves.resolveMove(moveId, 'retry', 'admin');
  assert.equal(stateOf(moveId), 'rolling_back');
  await settle(6);
  assert.equal(stateOf(moveId), 'rolled_back'); assert.equal(kind('move-resume-source').at(-1).serverId, source);
});

test('a copy that was never started: the old app starts at once, even when the new server is gone', async () => {
  const { job, moveId, target } = await finalRunning('never');
  completeBackup(job); moves.tickMoves();
  faults.upload = true;
  await executeJob(claimJob());
  unreachable.add(target);
  await work(() => step(moveId, 'final_sync').state === 'undone', 6);
  assert.equal(step(moveId, 'final_sync').state, 'undone');
  assert.equal(kind('move-stop-target').length, 0, 'there is nothing to stop');
});

test('a copy that ran is stopped first, then the old app starts, then the copy is removed', async () => {
  const { moveId, source, target, onTarget } = await goLiveFailed('order');
  const tenant = jobRow(onTarget, 'running');
  await work(() => step(moveId, 'final_sync').state === 'undone', 8);
  const undo = calls.filter(call => ['move-stop-target', 'move-resume-source', 'deploy-teardown'].includes(call.operation) && call.moveId === moveId).slice(-2);
  assert.deepEqual(undo.map(call => [call.serverId, call.operation, call.copyRuns]), [[target, 'move-stop-target', true], [source, 'move-resume-source', false]], 'the stop does not wait for the job on the new server');
  setJob(tenant, 'completed');
  await settle(6);
  assert.equal(calls.at(-1).operation, 'deploy-teardown'); assert.equal(stateOf(moveId), 'rolled_back');
});

test('a stop that is not confirmed never starts the old app by itself; Undo needs the app name', async () => {
  const { moveId, source, target, onSource, onTarget } = await copyUnconfirmed('unsure');
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.equal(kind('move-resume-source').length, 0);
  assert.match(moves.moveView(moveId).statusLine, /^unsure is stopped on unsure-old\. DockNest could not confirm that the copy on unsure-new is stopped, so it did not start unsure by itself\./);
  assert.equal(actions(moveId).undoNeedsName, true);
  await assert.rejects(moves.resolveMove(moveId, 'undo', 'admin'), { status: 409 });
  await assert.rejects(moves.resolveMove(moveId, 'undo', 'admin', { confirmation: 'other' }), { status: 409 });
  assert.equal(stateOf(moveId), 'recovery_required');
  await moves.resolveMove(moveId, 'undo', 'admin', { confirmation: 'unsure' });
  assert.equal(JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='move.resolve' ORDER BY rowid DESC LIMIT 1").get().detail).copyStopUnconfirmed, true, 'the choice is in the audit log');
  await settle(6);
  assert.deepEqual(kind('move-resume-source').map(call => call.serverId), [source]);
  assert.equal(stateOf(moveId), 'rolling_back', 'the removal stays pending');
  assert.match(moves.moveView(moveId).statusLine, /^unsure runs on unsure-old\. DockNest cannot reach unsure-new; it removes the copy there as soon as that server answers\. Until then the copy may still be running there/);
  assert.equal(moves.moveView(moveId).removalWaits, true);
  const jobs = () => db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE type='site-move' AND json_extract(details,'$.moveId')=?").get(moveId).n, before = jobs();
  await settle(10);
  assert.equal(jobs(), before, 'waiting for a server does not fill the job list');
  const waiting = [enqueueBackup(onSource).id, enqueueBackup(onTarget).id];
  assert.deepEqual([claimJob()?.id, claimJob()?.id].sort(), waiting.sort(), 'the move holds no other app once the old app runs');
  waiting.forEach(jobId => setJob(jobId, 'completed'));
  unreachable.clear();
  const clock = Date.now; Date.now = () => clock() + 2 * MINUTE;
  try { await settle(6); } finally { Date.now = clock; }
  assert.equal(calls.filter(call => call.operation === 'deploy-teardown').at(-1).serverId, target);
  assert.equal(stateOf(moveId), 'rolled_back');
});

test('Try again after an unconfirmed stop stops the copy, starts the old app and removes the copy', async () => {
  const { moveId } = await copyUnconfirmed('again');
  await moves.resolveMove(moveId, 'retry', 'admin');
  await settle(4);
  assert.equal(stateOf(moveId), 'recovery_required', 'the new server still does not answer');
  unreachable.clear(); calls.length = 0;
  await moves.resolveMove(moveId, 'retry', 'admin');
  await settle(8);
  assert.deepEqual(calls.filter(call => ['move-stop-target', 'move-resume-source', 'deploy-teardown', 'deploy-restore'].includes(call.operation)).map(call => call.operation), ['move-stop-target', 'move-resume-source', 'deploy-teardown', 'deploy-teardown']);
  assert.equal(stateOf(moveId), 'rolled_back');
});

test('Undo needs only the old server; without it nothing changes', async () => {
  const { moveId, source } = await copyUnconfirmed('reach');
  unreachable.add(source);
  await assert.rejects(moves.resolveMove(moveId, 'undo', 'admin', { confirmation: 'reach' }), { status: 409, message: /reach-old/ });
  assert.equal(stateOf(moveId), 'recovery_required');
  unreachable.delete(source);
  await moves.resolveMove(moveId, 'undo', 'admin', { confirmation: 'reach' });
  assert.equal(stateOf(moveId), 'rolling_back');
});

test('while a move needs attention with its app stopped only its old server is held, until a decision or for 6 hours', async () => {
  const { moveId, onSource, onTarget } = await copyUnconfirmed('decide');
  const near = enqueueBackup(onSource).id, far = enqueueBackup(onTarget).id;
  assert.equal(claimJob()?.id, far, 'the new server is free'); assert.equal(claimJob(), undefined, 'nothing gets in front of the restart');
  assert.match(moves.moveView(moveId).statusLine, /Other jobs on decide-old wait for your choice, for up to 6 hours\.$/);
  await moves.resolveMove(moveId, 'undo', 'admin', { confirmation: 'decide' });
  moves.tickMoves();
  const restart = claimJob();
  assert.equal(restart?.type, 'site-move', 'the restart comes first');
  await executeJob(restart);
  assert.equal(claimJob()?.id, near, 'then the other app is free');

  const late = await copyUnconfirmed('expire');
  const neighbour = enqueueBackup(late.onSource).id;
  assert.equal(claimJob(), undefined);
  db.prepare('UPDATE site_moves SET updated_at=? WHERE id=?').run(at(-361 * MINUTE), late.moveId);
  assert.equal(claimJob()?.id, neighbour);
  assert.doesNotMatch(moves.moveView(late.moveId).statusLine, /Other jobs/);
});

test('Switch back checks the old server before it stops the new copy', async () => {
  const { moveId, source } = await world('back-check');
  await work(() => stateOf(moveId) === 'waiting');
  unreachable.add(source);
  await assert.rejects(async () => moves.switchBack(moveId, 'admin'), { status: 409, message: /back-check-old/ });
  assert.equal(stateOf(moveId), 'waiting');
  unreachable.delete(source);
  await moves.switchBack(moveId, 'admin');
  unreachable.add(source);
  await settle(4);
  assert.equal(kind('move-stop-target').length, 0, 'the new copy keeps running');
  assert.equal(stateOf(moveId), 'recovery_required');
  unreachable.delete(source);
  await moves.resolveMove(moveId, 'retry', 'admin');
  await settle(10);
  assert.equal(stateOf(moveId), 'switched_back');
});

test('Switch back holds both servers from the stop until the old app runs, and that start waits for nothing unrelated', async () => {
  const { moveId, source, onSource, onTarget } = await world('back-hold');
  await work(() => stateOf(moveId) === 'waiting');
  await moves.switchBack(moveId, 'admin'); moves.tickMoves();
  await executeJob(claimJob());
  assert.equal(step(moveId, 'sb_stop_new').state, 'done');
  const waiting = [enqueueBackup(onSource).id, enqueueBackup(onTarget).id];
  assert.equal(claimJob(), undefined, 'both servers are held while the app runs nowhere');
  const unrelated = [jobRow(onSource, 'recovery_required', 'restore'), jobRow(onTarget, 'running')];
  moves.tickMoves();
  const start = claimJob();
  assert.equal(JSON.parse(start?.details ?? '{}').moveId, moveId);
  await executeJob(start);
  assert.equal(kind('move-resume-source').at(-1)?.serverId, source); assert.equal(step(moveId, 'sb_start_old').state, 'done');
  unrelated.forEach(jobId => setJob(jobId, 'failed'));
  assert.ok(waiting.includes(claimJob()?.id), 'the hold ends with the start');
});

test('a queued step that could start now is not given up, however long it waited', async () => {
  const { moveId, onSource } = await finalQueued('starved');
  const finalId = finalJobOf(moveId);
  db.prepare('UPDATE jobs SET created_at=? WHERE id=?').run(at(-7 * HOUR), finalId);
  moves.tickMoves();
  assert.equal(jobStatus(finalId), 'queued'); assert.equal(stateOf(moveId), 'running');
  const blocker = jobRow(onSource, 'running');
  moves.tickMoves();
  assert.equal(jobStatus(finalId), 'failed', 'a busy server still ends it');
  setJob(blocker, 'completed');

  const live = await finalRunning('starved-live');
  completeBackup(live.job); moves.tickMoves();
  db.prepare("UPDATE jobs SET created_at=? WHERE status='move_queued'").run(at(-2 * HOUR));
  moves.tickMoves();
  assert.equal(stateOf(live.moveId), 'running');
  assert.equal(claimJob()?.site_id, live.siteId);
});

test('a start that was interrupted while the new server is gone is given up after 30 minutes', async () => {
  const { job, moveId, target } = await finalRunning('gone');
  completeBackup(job); moves.tickMoves();
  const live = claimJob();
  db.prepare("UPDATE site_move_steps SET state='running',attempt=1,started_at=? WHERE move_id=? AND step='deploy_final'").run(at(-50 * MINUTE), moveId);
  setJob(live.id, 'failed'); unreachable.add(target);
  await settle(3);
  assert.equal(stateOf(moveId), 'running', 'a short outage is waited out, also late in a long copy');
  const clock = Date.now;
  Date.now = () => clock() + 29 * MINUTE;
  try { await settle(3); assert.equal(stateOf(moveId), 'running'); Date.now = () => clock() + 31 * MINUTE; await settle(6); } finally { Date.now = clock; }
  assert.equal(stateOf(moveId), 'recovery_required', 'the copy may be running, so the owner decides');
  assert.match(step(moveId, 'deploy_final').result.error, /could not check it for 30 minutes/);
});

test('a final copy queued by 3.0.11 gets both servers before it can be claimed', async () => {
  const { moveId, source, target, onTarget } = await finalQueued('upgrade');
  const finalId = finalJobOf(moveId);
  db.prepare("UPDATE jobs SET details=json_remove(details,'$.sourceServerId','$.targetServerId') WHERE id=?").run(finalId);
  const tenant = jobRow(onTarget, 'running', 'backup');
  moves.tickMoves();
  const details = JSON.parse(db.prepare('SELECT details FROM jobs WHERE id=?').get(finalId).details);
  assert.deepEqual([details.sourceServerId, details.targetServerId, details.moveId], [source, target, moveId]);
  assert.equal(claimJob(), undefined, 'the new server is busy');
  setJob(tenant, 'completed');
  assert.equal(claimJob()?.id, finalId);
});

test('only a recovery job on the old server is named as the reason the app is not started', async () => {
  const { moveId, siteId, onSource } = await goLiveFailed('named');
  jobRow(siteId, 'recovery_required', 'restore', { details: { targetServerId: serverRow('named-third') } });
  const running = jobRow(onSource, 'running');
  moves.tickMoves(); moves.tickMoves();
  assert.match(moves.moveView(moveId).statusLine, /as soon as no other job runs on that server\.$/);
  setJob(running, 'completed');
  await settle(6);
  assert.equal(stateOf(moveId), 'rolled_back');
});

test('once the old app runs again its server is free, while the copy still waits to be removed', async () => {
  const { moveId, onSource, onTarget } = await goLiveFailed('released');
  const tenant = jobRow(onTarget, 'running');
  await work(() => step(moveId, 'final_sync').state === 'undone', 6);
  assert.equal(stateOf(moveId), 'rolling_back');
  const neighbour = enqueueBackup(onSource).id;
  assert.equal(claimJob()?.id, neighbour);
  setJob(tenant, 'completed');
});

test('a job queued for one step never runs another step on a server it did not claim', async () => {
  const { job, moveId, source } = await finalRunning('mismatch');
  completeBackup(job); moves.tickMoves();
  db.prepare("UPDATE jobs SET details=? WHERE status='move_queued'").run(JSON.stringify({ moveId, undo: 'resume-source', targetServerId: source }));
  const wrong = claimJob(); calls.length = 0;
  await executeJob(wrong);
  assert.deepEqual(calls, []); assert.equal(step(moveId, 'deploy_final').state, 'pending');
  assert.equal(jobStatus(wrong.id), 'completed');
});

async function removalPending(label) {
  const scene = await copyUnconfirmed(label);
  await moves.resolveMove(scene.moveId, 'undo', 'admin', { confirmation: label });
  await settle(6);
  assert.equal(moves.moveView(scene.moveId).removalWaits, true);
  return scene;
}
const finishWithoutNew = (moveId, confirmation) => moves.resolveMove(moveId, 'finish-without-new-server', 'admin', { confirmation });

test('the new server is gone for good: finishing without it ends the move, frees the app and both servers and touches no server', async () => {
  const { moveId, siteId, source, target } = await removalPending('gone');
  const view = moves.moveView(moveId);
  assert.deepEqual(view.actions.resolve, ['finish-without-new-server']);
  assert.deepEqual(view.copyOnTarget, { containers: ['web'], folders: ['app'] });
  assert.match(view.statusLine, /If gone-new is gone for good, choose Finish without the new server\.$/);
  assert.equal(moveActive(source), true); assert.equal(moveActive(target), true);
  await assert.rejects(moves.previewMove({ siteId, targetServerId: target }, 'admin'), { status: 409 });
  await assert.rejects(finishWithoutNew(moveId), { status: 409, message: /Type the app name/ });
  await assert.rejects(finishWithoutNew(moveId, 'other'), { status: 409, message: /Type the app name/ });
  assert.equal(stateOf(moveId), 'rolling_back');
  calls.length = 0;
  const ended = await finishWithoutNew(moveId, 'gone');
  assert.deepEqual([...new Set(calls.map(call => call.operation))], ['move-lock-status'], 'DockNest only checks that the server is still gone');
  assert.equal(ended.engineState, 'rolled_back'); assert.deepEqual(ended.actions.resolve, []); assert.ok(ended.finishedAt);
  assert.equal(ended.statusLine, 'gone runs on gone-old. DockNest did not remove the copy on gone-new: it may still exist there and may start again when that server returns. Remove it there by hand. Containers: web. Folders: app.');
  assert.equal(step(moveId, 'deploy_final').state, 'undo_failed', 'the copy is not shown as removed');
  const entry = db.prepare("SELECT actor,detail FROM audit_events WHERE action='move.resolve' ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(entry.actor, 'admin'); assert.deepEqual(JSON.parse(entry.detail), { move: moveId, action: 'finish-without-new-server', copyLeft: { containers: ['web'], folders: ['app'] } });
  assert.equal(moveActive(source), false); assert.equal(moveActive(target), false);
  calls.length = 0; unreachable.clear();
  const clock = Date.now; Date.now = () => clock() + 2 * MINUTE;
  try { await settle(6); } finally { Date.now = clock; }
  assert.deepEqual(calls, [], 'nothing runs for the ended move when the server returns');
  assert.equal(stateOf(moveId), 'rolled_back');
  assert.ok(await startMove(siteId, serverRow('gone-next')), 'the app can be moved again');
});

test('finishing without the new server is refused when that server answers or a step still runs', async () => {
  const { moveId, target } = await removalPending('back');
  unreachable.clear();
  await assert.rejects(finishWithoutNew(moveId, 'back'), { status: 409, message: 'back-new answers again. DockNest removes the copy there by itself within a few minutes.' });
  unreachable.add(target);
  jobRow(db.prepare('SELECT site_id FROM site_moves WHERE id=?').get(moveId).site_id, 'move_running', 'site-move', { details: { moveId } });
  await assert.rejects(finishWithoutNew(moveId, 'back'), { status: 409, message: /still working on this move/ });
  assert.equal(stateOf(moveId), 'rolling_back');
});

test('finishing without the new server is never offered while the old app is not confirmed running', async () => {
  const { moveId } = await copyUnconfirmed('down');
  assert.ok(!actions(moveId).resolve.includes('finish-without-new-server'));
  await assert.rejects(finishWithoutNew(moveId, 'down'), { status: 409 });
  db.prepare("UPDATE site_moves SET state='rolling_back' WHERE id=?").run(moveId);
  db.prepare("UPDATE site_move_steps SET state='failed',resources=json_set(resources,'$.waitsForServer',json('true')) WHERE move_id=? AND step='deploy_final'").run(moveId);
  db.prepare("UPDATE site_move_steps SET state='done' WHERE move_id=? AND step='final_sync'").run(moveId);
  assert.deepEqual(actions(moveId).resolve, []);
  await assert.rejects(finishWithoutNew(moveId, 'down'), { status: 409 });
  assert.notEqual(step(moveId, 'final_sync').state, 'undone');
});

test('a move cancelled before its app was stopped can be finished without the new server and stays cancelled', async () => {
  const { moveId, target } = await finalQueued('early');
  unreachable.add(target);
  moves.cancelMove(moveId, 'admin');
  await settle(6);
  assert.deepEqual(actions(moveId).resolve, ['finish-without-new-server']);
  assert.equal((await finishWithoutNew(moveId, 'early')).engineState, 'cancelled');
  assert.match(moves.moveView(moveId).statusLine, /^early runs on early-old\. DockNest did not remove the copy on early-new/);
});

test('removing the copy failed and then the new server is gone: Try again and Undo wait for it instead of being refused', async () => {
  for (const action of ['retry', 'undo']) {
    const { moveId, target } = await goLiveFailed('lost-' + action);
    faults['deploy-teardown'] = 'folder is busy';
    await settle(8);
    assert.equal(stateOf(moveId), 'recovery_required'); assert.equal(step(moveId, 'final_sync').state, 'undone');
    delete faults['deploy-teardown']; unreachable.add(target);
    await moves.resolveMove(moveId, action, 'admin');
    await settle(6);
    assert.deepEqual(actions(moveId).resolve, ['finish-without-new-server']);
    assert.equal((await finishWithoutNew(moveId, 'lost-' + action)).engineState, 'rolled_back');
    unreachable.clear();
  }
});

async function limited(operation, run) {
  stalled.add(operation); moves.moveLimits.scale = 0.0002;
  try { await run(); } finally { stalled.clear(); moves.moveLimits.scale = 1; }
}
const liveStarts = () => calls.filter(call => call.mode === 'live').length;

test('an undo that hit its time limit is continued by Try again and never goes live from the old final backup', async () => {
  for (const [label, operation, words] of [['late-start', 'move-resume-source', /^Starting late-start again on late-start-old took longer than .* Check late-start-old, then choose Try again or Undo\./], ['late-remove', 'deploy-teardown', /^Removing the copy on late-remove-new took longer than .* Check late-remove-new, then choose Try again or Undo\./]]) {
    const { job, moveId } = await finalRunning(label);
    completeBackup(job); moves.tickMoves();
    faults.upload = true; await executeJob(claimJob()); delete faults.upload;
    if (operation === 'deploy-teardown') await work(() => step(moveId, 'final_sync').state === 'undone', 6);
    await limited(operation, () => work(() => stateOf(moveId) === 'recovery_required', 6));
    assert.equal(stateOf(moveId), 'recovery_required', label);
    assert.match(moves.moveView(moveId).error, words);
    const before = liveStarts();
    await moves.resolveMove(moveId, 'retry', 'admin');
    await settle(12);
    assert.equal(liveStarts(), before, 'the old final backup never goes live');
    assert.equal(stateOf(moveId), 'rolled_back');
  }
});

test('the live copy is never started once the old app may have been started again', async () => {
  const { moveId } = await goLiveFailed('stale');
  await work(() => step(moveId, 'final_sync').state === 'undone', 8);
  db.prepare("UPDATE site_moves SET state='running' WHERE id=?").run(moveId);
  db.prepare("UPDATE site_move_steps SET state='done' WHERE move_id=? AND step='final_sync'").run(moveId);
  db.prepare("UPDATE site_move_steps SET state='pending' WHERE move_id=? AND step='deploy_final'").run(moveId);
  const before = liveStarts();
  await work(() => step(moveId, 'deploy_final').state === 'failed', 8);
  assert.equal(liveStarts(), before);
  assert.match(step(moveId, 'deploy_final').result.error, /was started again after this final copy/);
});

async function switched(label, domains) {
  const scene = await world(label, domains);
  assert.ok(await work(() => stateOf(scene.moveId) === (domains ? 'completed' : 'waiting')));
  return scene;
}

test('Switch back with a dead new server asks for the app name, starts the old app and says the copy may still run', async () => {
  for (const [label, lose, domains] of [['dead', unreachable], ['reinstalled', rejected, []]]) {
    const { moveId, siteId, source, target } = await switched(label, domains), was = stateOf(moveId);
    lose.add(target);
    await assert.rejects(moves.switchBack(moveId, 'admin'), { status: 409, code: 'SWITCH_BACK_NEEDS_NAME', message: new RegExp(`${label}-new.*may still run`) });
    await assert.rejects(moves.switchBack(moveId, 'admin', { confirmation: 'other' }), { status: 409, code: 'SWITCH_BACK_NEEDS_NAME' });
    assert.equal(stateOf(moveId), was, 'nothing changed');
    await moves.switchBack(moveId, 'admin', { confirmation: label });
    await settle(8);
    assert.equal(stateOf(moveId), 'switched_back');
    assert.equal(kind(domains ? 'move-unretire-source' : 'move-resume-source').at(-1).serverId, source);
    assert.equal(kind('move-stop-target').length, 0);
    assert.match(moves.moveView(moveId).statusLine, new RegExp(`The copy on ${label}-new was not stopped: it may still run there.* Containers: web\\.`));
    assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId).server_id, source);
    assert.equal(moveActive(source), false); assert.equal(moveActive(target), false);
    lose.clear();
  }
});

test('the typed name allows one start of the old app: after a failed start DockNest asks again', async () => {
  const back = await switched('once-back');
  unreachable.add(back.target); faults['move-resume-source'] = 'docker did not answer';
  await moves.switchBack(back.moveId, 'admin', { confirmation: 'once-back' });
  await settle(4);
  assert.equal(stateOf(back.moveId), 'recovery_required'); assert.equal(kind('move-resume-source').length, 1);
  delete faults['move-resume-source'];
  await assert.rejects(moves.resolveMove(back.moveId, 'retry', 'admin'), { status: 409, message: /once-back-new/ });
  await assert.rejects(moves.switchBack(back.moveId, 'admin'), { status: 409, code: 'SWITCH_BACK_NEEDS_NAME' });
  await moves.switchBack(back.moveId, 'admin', { confirmation: 'once-back' });
  await settle(8);
  assert.equal(stateOf(back.moveId), 'switched_back');

  const undo = await copyUnconfirmed('once-undo');
  faults['move-resume-source'] = 'docker did not answer'; calls.length = 0;
  await moves.resolveMove(undo.moveId, 'undo', 'admin', { confirmation: 'once-undo' });
  await settle(6);
  assert.equal(stateOf(undo.moveId), 'recovery_required'); assert.equal(kind('move-resume-source').length, 1);
  delete faults['move-resume-source'];
  assert.equal(actions(undo.moveId).undoNeedsName, true);
  await moves.resolveMove(undo.moveId, 'retry', 'admin');
  await settle(6);
  assert.equal(kind('move-resume-source').length, 1, 'Try again never uses the name that was typed for another start');
  await assert.rejects(moves.resolveMove(undo.moveId, 'undo', 'admin'), { status: 409, code: 'UNDO_NEEDS_NAME' });
});

test('a new server with a changed host key can be left behind; the new key is never accepted', async () => {
  const { moveId, target } = await copyUnconfirmed('newkey');
  unreachable.clear(); rejected.add(target);
  await moves.resolveMove(moveId, 'undo', 'admin', { confirmation: 'newkey' });
  await settle(6);
  assert.deepEqual(actions(moveId).resolve, ['finish-without-new-server']);
  assert.match(moves.moveView(moveId).statusLine, /newkey-new answers with a different host key, so DockNest does not connect to it/);
  await assert.rejects(finishWithoutNew(moveId, 'other'), { status: 409 });
  calls.length = 0;
  assert.equal((await finishWithoutNew(moveId, 'newkey')).engineState, 'rolled_back');
  assert.deepEqual([...new Set(calls.map(call => call.operation))], ['move-lock-status']);
  assert.equal(db.prepare('SELECT host_key FROM servers WHERE id=?').get(target).host_key, '0'.repeat(64));
});

const finishWithoutOld = (moveId, confirmation) => moves.resolveMove(moveId, 'finish-without-old-server', 'admin', { confirmation });
async function finishFails(label) {
  const scene = await world(label, []);
  assert.ok(await work(() => step(scene.moveId, 'deploy_final').state === 'done'));
  unreachable.add(scene.source);
  assert.ok(await work(() => stateOf(scene.moveId) === 'recovery_required'));
  return scene;
}

test('Finish without the old server is refused while that server answers, and is offered only when it does not', async () => {
  const { moveId, source } = await finishFails('answers');
  assert.deepEqual(actions(moveId).resolve, ['retry', 'finish-without-old-server']);
  unreachable.clear();
  await assert.rejects(finishWithoutOld(moveId, 'answers'), { status: 409, message: /^answers-old answers/ });
  assert.equal(stateOf(moveId), 'recovery_required'); assert.deepEqual(actions(moveId).resolve, ['retry']);
  faults['move-retire-source'] = 'docker did not answer';
  await moves.resolveMove(moveId, 'retry', 'admin'); await settle(6);
  assert.deepEqual([stateOf(moveId), actions(moveId).resolve], ['recovery_required', ['retry']]);
  unreachable.add(source);
  await assert.rejects(moves.resolveMove(moveId, 'retry', 'admin'), { status: 409, message: /answers-old/ });
  assert.deepEqual(actions(moveId).resolve, ['retry', 'finish-without-old-server']);
  await finishWithoutOld(moveId, 'answers'); await settle(6);
  assert.equal(stateOf(moveId), 'completed');
});

test('the old server is gone for good after a finished move: its old copy can be forgotten and both servers are free', async () => {
  const { moveId, siteId, source, target } = await finishFails('forget');
  await finishWithoutOld(moveId, 'forget'); await settle(6);
  assert.equal(stateOf(moveId), 'completed'); assert.deepEqual([actions(moveId).forgetOldCopy, actions(moveId).removeOldCopy], [true, false]);
  await assert.rejects(moves.forgetOldCopy(moveId, { confirmation: 'other' }, 'admin'), { status: 409, message: /Type the app name/ });
  unreachable.clear();
  await assert.rejects(moves.forgetOldCopy(moveId, { confirmation: 'forget' }, 'admin'), { status: 409, message: /^forget-old answers/ });
  assert.equal(actions(moveId).forgetOldCopy, false);
  unreachable.add(source);
  moves.disableOldCopy(moveId, 'admin'); await settle(4);
  assert.equal(actions(moveId).forgetOldCopy, true);
  calls.length = 0;
  const ended = await moves.forgetOldCopy(moveId, { confirmation: 'forget' }, 'admin');
  assert.deepEqual([...new Set(calls.map(call => call.operation))], ['move-lock-status'], 'nothing is deleted');
  assert.equal(ended.engineState, 'cleaned');
  assert.match(ended.statusLine, /^Done\. forget runs on forget-new\. DockNest did not stop or remove the old copy on forget-old: .* Containers: web\. Folders: app\.$/);
  assert.equal(db.prepare("SELECT actor FROM audit_events WHERE action='move.forget_old' ORDER BY rowid DESC LIMIT 1").get().actor, 'admin');
  assert.equal(moveActive(source), false); assert.equal(moveActive(target), false);
  unreachable.clear();
  assert.ok(await startMove(siteId, serverRow('forget-next')), 'the app can be moved again');
});

test('an interrupted test copy stops retrying when its new server is gone, and Cancel ends it at once', async () => {
  for (const cancel of [false, true]) {
    const { moveId, target } = await world(cancel ? 'stuck-cancel' : 'stuck');
    assert.ok(await work(() => step(moveId, 'backup').state === 'done'));
    db.prepare("UPDATE site_move_steps SET state='running',attempt=1,started_at=? WHERE move_id=? AND step='deploy_test'").run(at(), moveId);
    unreachable.add(target);
    if (cancel) moves.cancelMove(moveId, 'admin');
    await settle(4);
    const clock = Date.now;
    if (!cancel) { assert.equal(stateOf(moveId), 'running'); Date.now = () => clock() + 31 * MINUTE; }
    try { await settle(6); } finally { Date.now = clock; }
    assert.deepEqual([stateOf(moveId), actions(moveId).resolve], ['rolling_back', ['finish-without-new-server']]);
    unreachable.clear();
  }
});

test('the old server is gone while its app is stopped: the undo ends without it and says the app does not run', async () => {
  const { moveId, siteId, source, target } = await goLiveFailed('nohome');
  unreachable.add(source); await settle(6);
  assert.deepEqual([stateOf(moveId), actions(moveId).resolve], ['recovery_required', ['retry', 'undo', 'finish-without-old-server']]);
  assert.match(moves.moveView(moveId).statusLine, /If nohome-old is gone for good, choose End move, app stays off\./);
  calls.length = 0;
  await finishWithoutOld(moveId, 'nohome'); await settle(8);
  assert.equal(stateOf(moveId), 'rolled_back');
  assert.match(moves.moveView(moveId).statusLine, /^nohome does not run: DockNest could not start it on nohome-old\./);
  assert.equal(kind('deploy-teardown').length, 0, 'the copy may be the only one, so it is never deleted');
  assert.equal(stoppedWithTest.get(moveId), true, 'every copy of this move is stopped');
  assert.match(moves.moveView(moveId).statusLine, /The copy on nohome-new is stopped and kept, because it may hold the newest data\. The automatic restart of its containers is off and its maintenance page is on\. DockNest does not remove it: start or remove it there by hand\. Containers: web\. Folders: \/srv\/app\. Volumes: app-data\.$/);
  assert.equal(JSON.parse(db.prepare('SELECT preflight FROM site_moves WHERE id=?').get(moveId).preflight).copyLeft, true);
  assert.equal(moveActive(source), false); assert.equal(moveActive(target), false); assert.ok(siteId);
});

test('the old server is gone in the middle of Switch back: the new copy is started again and stays live', async () => {
  for (const domains of [undefined, []]) {
    const label = domains ? 'return-done' : 'return', { moveId, siteId, source, target } = await switched(label, domains);
    await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
    assert.equal(step(moveId, 'sb_stop_new').state, 'done');
    unreachable.add(source); await settle(4);
    assert.deepEqual([stateOf(moveId), actions(moveId).resolve], ['recovery_required', ['retry', 'finish-without-old-server']]);
    await finishWithoutOld(moveId, label); await settle(6);
    assert.equal(kind('move-start-target').at(-1).serverId, target);
    assert.equal(stateOf(moveId), domains ? 'completed' : 'waiting');
    assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId).server_id, domains ? target : source);
    if (domains) assert.match(moves.moveView(moveId).statusLine, /Warning: .*may start again/);
    unreachable.clear();
  }
});

test('the old copy may run again after a stopped Switch back: the finished move says so and offers Disable old copy', async () => {
  const { moveId, source } = await finishFails('both');
  faults['move-finalize-target'] = 'docker did not answer';
  await finishWithoutOld(moveId, 'both'); await settle(4);
  assert.equal(stateOf(moveId), 'recovery_required');
  delete faults['move-finalize-target']; unreachable.clear();
  await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
  unreachable.add(source); await settle(4);
  await finishWithoutOld(moveId, 'both'); await settle(8);
  assert.equal(stateOf(moveId), 'completed');
  assert.match(moves.moveView(moveId).statusLine, /Warning: both-old could not be reached, so the old copy there was not stopped and may start again/);
  assert.equal(actions(moveId).disableOldCopy, true);
  db.prepare("UPDATE site_moves SET state='retention_expired' WHERE id=?").run(moveId);
  assert.match(moves.moveView(moveId).statusLine, /may start again/, 'the warning stays after 7 days');
});

test('Cancel right after Try again removes the test copy that a timed-out step left behind', async () => {
  const { moveId } = await world('halfcopy');
  assert.ok(await work(() => step(moveId, 'backup').state === 'done'));
  deployed.set(moveId, new Set(['test']));
  db.prepare("UPDATE site_move_steps SET state='running',attempt=1,started_at=? WHERE move_id=? AND step='deploy_test'").run(at(), moveId);
  db.prepare("UPDATE site_moves SET state='recovery_required',error='limit' WHERE id=?").run(moveId);
  db.exec("UPDATE jobs SET status='failed' WHERE status='move_queued'");
  await moves.resolveMove(moveId, 'retry', 'admin');
  assert.equal(step(moveId, 'deploy_test').state, 'pending');
  moves.cancelMove(moveId, 'admin'); await settle(6);
  assert.equal(stateOf(moveId), 'cancelled');
  assert.equal(deployed.has(moveId), false, 'the copy is removed');
});

test('a move is never Done when its copy is not on the new server; Try again goes on when it is back, Switch back starts the old app', async () => {
  for (const [label, lost, back] of [['nocopy', false, false], ['nocopy-lost', true, false], ['nocopy-back', false, true]]) {
    const { moveId, siteId, source } = await world(label, []);
    assert.ok(await work(() => step(moveId, 'deploy_final').state === 'done'));
    if (back) missing.add(moveId); else deployed.delete(moveId);
    await settle(4);
    assert.equal(stateOf(moveId), 'recovery_required');
    assert.match(moves.moveView(moveId).statusLine, new RegExp(`^The copy of ${label} is not on ${label}-new any more\\. The app does not run now\\. Press Try again when it is back, or Switch back to start the app on ${label}-old again\\.`));
    assert.deepEqual([actions(moveId).switchBack, actions(moveId).resolve], [true, ['retry']]);
    assert.equal(kind('move-finalize-target').filter(call => call.moveId === moveId).length, 0);
    if (back) {
      missing.delete(moveId); faults['move-finalize-target'] = 'docker did not answer';
      await moves.resolveMove(moveId, 'retry', 'admin'); await settle(6);
      delete faults['move-finalize-target'];
      assert.doesNotMatch(moves.moveView(moveId).statusLine, /does not run now/, 'the copy is back');
      await moves.resolveMove(moveId, 'retry', 'admin'); await settle(6);
      assert.equal(stateOf(moveId), 'completed');
      continue;
    }
    faults['deploy-status'] = 'docker did not answer';
    await moves.resolveMove(moveId, 'retry', 'admin'); await settle(6);
    delete faults['deploy-status'];
    assert.match(moves.moveView(moveId).statusLine, /The app does not run now/, 'a check that fails says nothing new');
    if (lost) {
      unreachable.add(source);
      await assert.rejects(moves.switchBack(moveId, 'admin'), { status: 409 });
      await finishWithoutOld(moveId, label); await settle(6);
      assert.equal(stateOf(moveId), 'rolled_back');
      assert.match(moves.moveView(moveId).statusLine, new RegExp(`^${label} does not run`));
    } else {
      await moves.switchBack(moveId, 'admin'); await settle(8);
      assert.equal(stateOf(moveId), 'switched_back');
      assert.doesNotMatch(moves.moveView(moveId).statusLine, /stopped copy/);
    }
    assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId).server_id, source);
  }
});

test('an old server that answers but cannot be used is not gone: a refused login, a key that cannot be read, a dropped session', async () => {
  const errors = [Object.assign(new Error('All configured authentication methods failed'), { level: 'client-authentication' }), new Error('Unsupported state or unable to authenticate data'), Object.assign(new Error('Remote helper failed'), { remoteReported: false, exitCode: null }), Object.assign(new Error('The server closed the connection'), { code: 'ECONNRESET', hostKeyVerified: true }), Object.assign(new Error('Timed out while waiting for handshake'), { level: 'client-timeout', hostKeyVerified: true })];
  const stuck = await finishFails('login'), done = await finishFails('login-done');
  await finishWithoutOld(done.moveId, 'login-done'); await settle(8);
  assert.equal(stateOf(done.moveId), 'completed');
  for (const error of errors) {
    unreachable.clear(); refusesLogin.clear(); refusesLogin.error = error;
    for (const { moveId, source } of [stuck, done]) { unreachable.add(source); await assert.rejects(moveId === done.moveId ? moves.switchBack(moveId, 'admin') : moves.resolveMove(moveId, 'retry', 'admin'), { status: 409 }); unreachable.clear(); refusesLogin.add(source); }
    await assert.rejects(finishWithoutOld(stuck.moveId, 'login'), { status: 409, message: /^login-old answers, but DockNest cannot use it\. Open Servers and test the connection/ });
    await assert.rejects(moves.forgetOldCopy(done.moveId, { confirmation: 'login-done' }, 'admin'), { status: 409, message: /^login-done-old answers, but DockNest cannot use it/ });
    assert.deepEqual([actions(stuck.moveId).resolve, actions(done.moveId).forgetOldCopy], [['retry'], false]);
  }
  refusesLogin.clear();
  for (const error of [{ code: 'ETIMEDOUT' }, { code: 'EHOSTUNREACH' }, { code: 'ECONNRESET' }, { code: 'ENOTFOUND' }, { level: 'client-timeout' }]) {
    refusesLogin.error = Object.assign(new Error('connect'), error); refusesLogin.add(stuck.source);
    await assert.rejects(moves.resolveMove(stuck.moveId, 'retry', 'admin'), { status: 409 });
    assert.deepEqual(actions(stuck.moveId).resolve, ['retry', 'finish-without-old-server'], JSON.stringify(error));
    refusesLogin.clear(); await assert.rejects(finishWithoutOld(stuck.moveId, 'login'), { status: 409, message: /answers again/ });
  }
});

test('what DockNest learns about the old server is read and saved in one transaction', async () => {
  const { moveId, source } = await switched('atomic'), prepare = db.prepare.bind(db), open = [];
  unreachable.add(source);
  db.prepare = sql => { if (/^UPDATE site_moves SET state=/.test(sql)) open.push(db.isTransaction); return prepare(sql); };
  try { await assert.rejects(moves.switchBack(moveId, 'admin'), { status: 409 }); } finally { delete db.prepare; }
  assert.deepEqual(open, [true]);
});

test('a check of the copy that fails does not say the copy is missing', async () => {
  const { moveId } = await world('unchecked', []);
  assert.ok(await work(() => step(moveId, 'deploy_final').state === 'done'));
  faults['deploy-status'] = 'docker did not answer';
  await settle(4); delete faults['deploy-status'];
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.doesNotMatch(moves.moveView(moveId).statusLine, /does not run now/);
  await moves.resolveMove(moveId, 'retry', 'admin'); await settle(6);
  assert.equal(stateOf(moveId), 'completed');
});

test('a typed name that is used up is asked for again: Try again is not offered and the text names what helps', async () => {
  const { moveId, source, target } = await switched('nameused');
  await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
  faults['move-resume-source'] = 'docker did not answer'; await settle(4); delete faults['move-resume-source'];
  unreachable.add(source); await assert.rejects(moves.resolveMove(moveId, 'retry', 'admin'), { status: 409 });
  faults['move-start-target'] = 'docker did not answer';
  await finishWithoutOld(moveId, 'nameused'); await settle(4);
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.deepEqual([actions(moveId).resolve, actions(moveId).switchBack], [['finish-without-old-server'], true]);
  assert.match(moves.moveView(moveId).statusLine, /docker did not answer Press Switch back to start the app on nameused-old again\. If nameused-old is gone for good, choose Finish without the old server and type the app name again\./);
  assert.doesNotMatch(moves.moveView(moveId).statusLine, /Try again/);
  await assert.rejects(moves.resolveMove(moveId, 'retry', 'admin'), { status: 409, message: /Use Switch back, or Finish without the old server and type the name again/ });
  delete faults['move-start-target'];
  await finishWithoutOld(moveId, 'nameused'); await settle(4);
  assert.equal(kind('move-start-target').at(-1).serverId, target);
  assert.equal(stateOf(moveId), 'waiting');
  unreachable.clear();
});

test('a Switch back whose typed name is used up says how to go on', async () => {
  const { moveId, target } = await switched('backused');
  unreachable.add(target);
  await moves.switchBack(moveId, 'admin', { confirmation: 'backused' });
  faults['move-resume-source'] = 'docker did not answer'; await settle(4); delete faults['move-resume-source'];
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.match(moves.moveView(moveId).statusLine, /docker did not answer Press Try again when backused-new answers, or Switch back and type the app name\./);
  assert.deepEqual([actions(moveId).resolve, actions(moveId).switchBack], [['retry'], true]);
  unreachable.clear();
});

test('an earlier release was undoing a move after the switch: the text says the copy runs only once that is checked', async () => {
  const { moveId } = await world('halfundone', []);
  assert.ok(await work(() => step(moveId, 'deploy_final').state === 'done'));
  db.prepare("UPDATE site_moves SET state='rolling_back' WHERE id=?").run(moveId);
  db.exec("UPDATE jobs SET status='failed' WHERE status='move_queued'");
  await settle(4);
  assert.match(moves.moveView(moveId).statusLine, /The copy on halfundone-new may not run now/);
  for (const [fault, text] of [['deploy-status', /may not run now/], ['move-finalize-target', /already runs on halfundone-new/]]) {
    faults[fault] = 'docker did not answer';
    await moves.resolveMove(moveId, 'retry', 'admin'); await settle(6);
    delete faults[fault];
    assert.match(moves.moveView(moveId).statusLine, text);
  }
});

const FOREIGN = 'DockNest cannot confirm that container web on this server belongs to this app, so it does not touch it. Stop it there by hand, then try again.';
test('a copy whose stop cannot be confirmed never leads to a second running app: Switch back, undo and End move say why', async () => {
  const back = await switched('foreign'), startsOld = moveId => kind('move-resume-source').filter(call => call.moveId === moveId).length;
  const saved = JSON.parse(db.prepare('SELECT preflight FROM site_moves WHERE id=?').get(back.moveId).preflight);
  saved.plan.compose = { project: 'shop', workingDir: '/srv/shop', files: ['/srv/shop/compose.yaml'], services: { web: 'web' } };
  db.prepare('UPDATE site_moves SET preflight=? WHERE id=?').run(JSON.stringify(saved), back.moveId);
  faults['move-stop-target'] = FOREIGN;
  await moves.switchBack(back.moveId, 'admin'); await settle(6);
  assert.deepEqual([stateOf(back.moveId), startsOld(back.moveId)], ['recovery_required', 0]);
  assert.ok(moves.moveView(back.moveId).statusLine.includes(FOREIGN));
  assert.deepEqual(kind('move-stop-target').at(-1).compose, { project: 'shop', workingDir: '/srv/shop', files: ['/srv/shop/compose.yaml'] }, 'the helper is told which Compose project is the app');
  delete faults['move-stop-target'];
  await moves.resolveMove(back.moveId, 'retry', 'admin'); await settle(8);
  assert.equal(stateOf(back.moveId), 'switched_back');

  faults['move-stop-target'] = FOREIGN;
  const undone = await goLiveFailed('foreign-undo'); await settle(6);
  assert.deepEqual([stateOf(undone.moveId), startsOld(undone.moveId)], ['recovery_required', 0]);
  assert.ok(moves.moveView(undone.moveId).statusLine.includes(FOREIGN), moves.moveView(undone.moveId).statusLine);
  assert.equal(moves.moveView(undone.moveId).stopReason, FOREIGN, 'the Undo dialog shows why the stop failed');
  unreachable.add(undone.source); await assert.rejects(moves.resolveMove(undone.moveId, 'retry', 'admin'), { status: 409 });
  await finishWithoutOld(undone.moveId, 'foreign-undo'); await settle(6);
  assert.equal(stateOf(undone.moveId), 'recovery_required', 'the move does not end while a copy may run');
  assert.ok(moves.moveView(undone.moveId).statusLine.includes(FOREIGN));
  delete faults['move-stop-target']; unreachable.clear();
});

test('a typed name is not used up by a copy that is missing, and the move knows when the copy is back', async () => {
  const { moveId, source, target } = await switched('keepname');
  await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
  faults['move-resume-source'] = 'docker did not answer'; await settle(4); delete faults['move-resume-source'];
  unreachable.add(source); await assert.rejects(moves.resolveMove(moveId, 'retry', 'admin'), { status: 409 });
  missing.add(moveId);
  await finishWithoutOld(moveId, 'keepname'); await settle(4);
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.ok(actions(moveId).resolve.includes('retry'), 'the name was not used');
  missing.delete(moveId);
  await moves.resolveMove(moveId, 'retry', 'admin'); await settle(4);
  assert.equal(kind('move-start-target').at(-1).serverId, target);
  assert.equal(stateOf(moveId), 'waiting');
  unreachable.clear();
});

test('a typed name that was kept starts nothing once the old server answers again', async () => {
  const { moveId, source } = await switched('keptback');
  await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
  faults['move-resume-source'] = 'docker did not answer'; await settle(4); delete faults['move-resume-source'];
  unreachable.add(source); await assert.rejects(moves.resolveMove(moveId, 'retry', 'admin'), { status: 409 });
  missing.add(moveId);
  await finishWithoutOld(moveId, 'keptback'); await settle(4);
  missing.delete(moveId); unreachable.delete(source); calls.length = 0;
  await moves.resolveMove(moveId, 'retry', 'admin'); await settle(4);
  assert.deepEqual(kind('move-start-target'), []);
  assert.equal(stateOf(moveId), 'recovery_required');
  assert.match(moves.moveView(moveId).statusLine, /may run on .* again/);
  assert.deepEqual([actions(moveId).resolve.includes('retry'), actions(moveId).switchBack], [false, true]);
});

test('a copy that is back when Switch back stops it is not called missing any more', async () => {
  const { moveId, source } = await world('backagain', []);
  assert.ok(await work(() => step(moveId, 'deploy_final').state === 'done'));
  missing.add(moveId); await settle(4); missing.delete(moveId);
  await moves.switchBack(moveId, 'admin'); moves.tickMoves(); await executeJob(claimJob());
  unreachable.add(source); await settle(4);
  assert.deepEqual([stateOf(moveId), moves.moveView(moveId).withoutOldServer], ['recovery_required', 'keep-new']);
  unreachable.clear();
});
