import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-worker-lanes-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { db } = await import('../src/db.js');
const { transport } = await import('../src/engine.js');
const { launchTransport } = await import('../src/launches/engine.js');
const { laneWork } = await import('../src/worker-lanes.js');
const { laneHeld } = await import('../src/lane-holds.js');
const { acquireLease } = await import('../src/worker-lease.js');
const { busyReason } = await import('../src/server-cleanup.js');

const at = () => new Date().toISOString();
const holder = randomUUID();
acquireLease(db, holder, { ttl: 3600000 });
const work = laneWork(holder);
const serverRow = name => { const serverId = randomUUID(); db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, name + '.example.invalid', 22, 'root', 'k', '0'.repeat(64), at()); return serverId; };
function observing(t, target, key) {
  const seen = [], original = target[key];
  t.after(() => { target[key] = original; });
  return { seen, stub: serverId => { target[key] = async () => { seen.push({ held: laneHeld(serverId), cleanup: busyReason(serverId) }); throw new Error('synthetic server refusal'); }; } };
}

test('the worker runs a backup with its server held for the whole job and frees it afterwards', async t => {
  const serverId = serverRow('lane-job'), siteId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, 'wiki', JSON.stringify({ kind: 'compose', containers: ['app'] }), at());
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'backup','queued','queued',?,'{}')").run(randomUUID(), siteId, at());
  const { seen, stub } = observing(t, transport, 'remote');
  stub(serverId);
  const claimed = work.claimJob();
  await work.executeJob(claimed);
  assert.ok(seen.length > 0, 'the job reached the server');
  assert.ok(seen.every(entry => entry.held && entry.cleanup), 'the server was held while the job worked on it');
  assert.equal(laneHeld(serverId), false);
});

test('the worker runs an install with its server held and frees it afterwards', async t => {
  const serverId = serverRow('lane-install'), installId = randomUUID();
  db.prepare("INSERT INTO server_installs(id,server_id,package,status,stage,steps,actor,created_at) VALUES(?,?,'git','queued','queued','[]','admin',?)").run(installId, serverId, at());
  const { seen, stub } = observing(t, transport, 'remote');
  stub(serverId);
  const claimed = work.claimInstall();
  assert.equal(claimed.id, installId);
  await work.executeInstall(claimed).catch(() => {});
  assert.ok(seen.length > 0, 'the install reached the server');
  assert.ok(seen.every(entry => entry.held), 'the server was held while the install worked on it');
  assert.equal(laneHeld(serverId), false);
});

test('the worker runs a launch step with its server held and frees it afterwards', async t => {
  const serverId = serverRow('lane-launch'), launchId = randomUUID();
  db.prepare("INSERT INTO site_launches(id,server_id,slug,source,domain,state,created_by,created_at,updated_at) VALUES(?,?,'shop','compose','shop.example.com','queued','admin',?,?)").run(launchId, serverId, at(), at());
  for (const step of ['check', 'fetch', 'build', 'start', 'check_health', 'web', 'certificate', 'save', 'maintenance', 'first_backup', 'teardown']) db.prepare('INSERT INTO site_launch_steps(launch_id,step,state) VALUES(?,?,?)').run(launchId, step, step === 'check' ? 'launch_queued' : 'pending');
  const { seen, stub } = observing(t, launchTransport, 'remote');
  stub(serverId);
  const claimed = work.claimLaunch();
  assert.equal(claimed.launchId, launchId);
  await work.executeLaunch(claimed).catch(() => {});
  assert.ok(seen.length > 0, 'the launch step reached the server');
  assert.ok(seen.every(entry => entry.held), 'the server was held while the launch step worked on it');
  assert.equal(laneHeld(serverId), false);
});
