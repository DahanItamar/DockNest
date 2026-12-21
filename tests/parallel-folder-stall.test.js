import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const root = await mkdtemp(join(tmpdir(), 'docknest-parallel-stall-')), mounts = await mkdtemp(join(tmpdir(), 'docknest-parallel-mounts-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000', DOCKNEST_LOCAL_STORAGE: mounts });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { db, id } = await import('../src/db.js');
const { seal } = await import('../src/crypto.js');
const folder = await import('../src/storage/folder.js');
const { transport, enqueueBackup, claimJob, executeJob } = await import('../src/engine.js');
const { runWorkerLoop } = await import('../src/worker-loop.js');
const { enforceLimits, limitsDirty, limitsSet, limitRow } = await import('../src/storage-limit.js');
after(async () => { db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });

const at = new Date().toISOString();
function folderTarget(name, path) {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 'folder.invalid', 1, '', 'not-sftp', 'local', seal('{}'), '/docknest', 0, 'connected', at);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'folder',?)").run(targetId, JSON.stringify({ path, sameDisk: false }));
  return targetId;
}
function appOn(serverName, appName, targetId) {
  const serverId = id(), siteId = id();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(serverId, serverName, serverName + '.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), 'unchecked', at);
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, appName, '{}', at);
  db.prepare('INSERT INTO site_storage(site_id,main_target_id,updated_at) VALUES(?,?,?)').run(siteId, targetId, at);
  return siteId;
}
const never = () => new Promise(() => {});
const jobRow = jobId => db.prepare('SELECT status,error FROM jobs WHERE id=?').get(jobId);
const ended = jobId => ['completed', 'failed'].includes(jobRow(jobId).status);

test('a destination folder that stops responding fails only its own backup, while a backup on another server runs at the same time, and the space limit is enforced before the next backup starts', async t => {
  const stalledPath = join(mounts, 'usb-disk'), healthyPath = join(mounts, 'nas-share');
  await mkdir(stalledPath); await mkdir(healthyPath);
  const stalledReal = await realpath(stalledPath);
  const stalledTarget = folderTarget('USB disk', stalledPath), healthyTarget = folderTarget('NAS share', healthyPath);
  db.prepare('INSERT INTO storage_target_limits(target_id,limit_bytes,updated_at) VALUES(?,?,?)').run(healthyTarget, 2 * 1024 ** 3, at);
  const stalledApp = appOn('server-a', 'Wiki', stalledTarget), healthyApp = appOn('server-b', 'Shop', healthyTarget), healthyServer = db.prepare('SELECT server_id FROM sites WHERE id=?').get(healthyApp).server_id, nextApp = id();
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(nextApp, healthyServer, 'Blog', '{}', at);
  db.prepare('INSERT INTO site_storage(site_id,main_target_id,updated_at) VALUES(?,?,?)').run(nextApp, healthyTarget, at);

  const original = { ...transport }, reads = { ...folder.folderReads };
  t.after(() => { Object.assign(transport, original); Object.assign(folder.folderReads, reads); });
  transport.remote = async (_server, request) => {
    if (request.operation === 'plan') return { fingerprint: 'plan' };
    if (request.operation === 'cleanup') return { removed: true };
    if (request.operation === 'list-staging') return { root: '/var/lib/docknest', jobs: [] };
    return { remotePath: '/var/lib/docknest/job/payload.tar.gz', root: '/var/lib/docknest/job', manifest: { kind: 'docker', complete: true, capturedAt: Math.floor(Date.now() / 1000), downtimeSeconds: 1, originalImages: [], architecture: 'amd64', containers: [], consistency: { status: 'passed' } } };
  };
  transport.download = async (_server, _path, output) => { output.end(Buffer.from('synthetic payload')); };
  Object.assign(folder.folderReads, { timeoutMs: 3000, realpath: value => String(value).startsWith(stalledPath) || String(value).startsWith(stalledReal) ? never() : realpath(value) });

  const stalledJob = enqueueBackup(stalledApp, 'test').id, healthyJob = enqueueBackup(healthyApp, 'test').id, nextJob = enqueueBackup(nextApp, 'test').id;
  let running = 0, peak = 0, stalledWhenHealthyEnded = null;
  const enforcedWith = [], events = [];
  await runWorkerLoop({
    active: () => !([stalledJob, healthyJob, nextJob].every(ended) && !limitsDirty()),
    maxJobs: () => 2,
    maintain: async () => { if (limitsDirty()) { enforcedWith.push(running); events.push('limit'); await enforceLimits(); } },
    maintenanceOverdue: () => limitsDirty() && limitsSet(),
    tick: () => {}, claimSelfBackup: () => null, executeSelfBackup: async () => {},
    claimJob: () => claimJob(),
    executeJob: async job => {
      running++; peak = Math.max(peak, running); events.push(job.id);
      try { await executeJob(job); } finally { running--; }
      if (job.id === healthyJob) stalledWhenHealthyEnded = jobRow(stalledJob).status;
    },
    idle: () => new Promise(resolve => setTimeout(resolve, 5)),
  });

  assert.equal(peak, 2, 'both servers back up at the same time');
  assert.equal(jobRow(healthyJob).status, 'completed', jobRow(healthyJob).error);
  assert.equal(stalledWhenHealthyEnded, 'running', 'the other server finished while the silent folder was still being waited on');
  const failed = jobRow(stalledJob);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /not responding/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups WHERE site_id=?').get(stalledApp).n, 0, 'nothing is recorded for the folder that did not respond');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups WHERE site_id=? AND path LIKE ?').get(healthyApp, `folder:${healthyTarget}:%`).n, 1);
  assert.deepEqual(events, [stalledJob, healthyJob, 'limit', nextJob, 'limit'], 'the next backup on the free server waits until the space limit is enforced');
  assert.deepEqual(enforcedWith, [0, 0], 'the space limit is enforced only after every lane has finished');
  assert.equal(jobRow(nextJob).status, 'completed', jobRow(nextJob).error);
  assert.equal(limitsDirty(), false);
  assert.equal(limitRow(healthyTarget).state, 'ok');
});
