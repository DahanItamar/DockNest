import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';

const root = await mkdtemp(join(tmpdir(), 'docknest-state-storage-')), mounts = await mkdtemp(join(tmpdir(), 'docknest-state-mounts-'));
const disk = join(mounts, 'disk1'), gone = join(mounts, 'unmounted');
await mkdir(disk, { recursive: true });
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000', DOCKNEST_LOCAL_STORAGE: mounts });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const { config } = await import('../src/config.js');
const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`, at = new Date().toISOString();
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });
const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'admin@example.invalid', 'fixture', 'fixture', '[]', at, 'Admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const get = route => fetch(base + route, { headers: { Cookie: 'dbm_session=' + token } });
const closedPort = async () => { const probe = createServer(); probe.listen(0, '127.0.0.1'); await new Promise(resolve => probe.once('listening', resolve)); const { port } = probe.address(); await new Promise(resolve => probe.close(resolve)); return port; };

function addTarget(name, authType, { host = 'storage.example.invalid', port = 443, username = '', credential = seal('{}'), settings } = {}) {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, host, port, username, '0'.repeat(64), authType, credential, '/docknest', 0, 'connected', at);
  if (settings) db.prepare('INSERT INTO storage_target_settings VALUES(?,?,?)').run(targetId, settings.kind, JSON.stringify(settings.value));
  return targetId;
}
const useTarget = targetId => db.prepare("INSERT INTO settings(key,value) VALUES('backup_storage_target',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(targetId);
function addBackup(targetId) {
  const serverId = id(), siteId = id(), jobId = id(), backupId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'web-1', 'web-1.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at);
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'Blog', JSON.stringify({ containers: ['app'] }), at);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, at, at, at);
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, at, `folder:${targetId}:/docknest/site/${backupId}.enc`, 1234, 'a'.repeat(64), '{}', 0, 1, at);
  return backupId;
}
async function state() {
  const response = await get('/state');
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

test('a local folder destination whose folder is missing does not stop the app state from loading', async () => {
  const targetId = addTarget('USB disk', 'local', { settings: { kind: 'folder', value: { path: gone, sameDisk: false } } });
  useTarget(targetId);
  const backupId = addBackup(targetId), before = db.prepare('SELECT * FROM backups WHERE id=?').get(backupId);
  const body = await state();
  assert.equal(body.storage.targetId, targetId);
  assert.equal(body.storage.name, 'USB disk');
  assert.equal(body.storage.backend, 'folder');
  assert.equal(body.storage.unavailable, true);
  assert.equal(body.storage.capacitySource, 'unavailable');
  assert.equal(body.storage.available, null);
  assert.equal(body.storage.total, null);
  assert.equal(body.storage.managedBytes, 1234);
  assert.ok(Array.isArray(body.sites) && Array.isArray(body.backups));
  await assert.rejects(stat(gone), error => error.code === 'ENOENT', 'the missing folder is never created');
  assert.deepEqual(db.prepare('SELECT * FROM backups WHERE id=?').get(backupId), before, 'stored backups are left untouched');
  const listed = await get('/storage-targets');
  assert.equal(listed.status, 200);
  const view = (await listed.json()).targets.find(target => target.id === targetId);
  assert.equal(view.kind, 'local');
  assert.equal(view.folderMissing, true);
});

test('a folder destination that is present reports its folder as present', async () => {
  const targetId = addTarget('Second disk', 'local', { settings: { kind: 'folder', value: { path: disk, sameDisk: false } } });
  useTarget(targetId);
  const body = await state();
  assert.equal(body.storage.targetId, targetId);
  assert.equal(body.storage.capacitySource, 'filesystem');
  assert.ok(!body.storage.unavailable);
  const view = (await (await get('/storage-targets')).json()).targets.find(target => target.id === targetId);
  assert.equal(view.folderMissing, false);
});

test('destinations with lost settings or unreadable sign-in details do not stop the app state or the Storage page from loading', async () => {
  const cases = [
    ['folder without settings', addTarget('Folder without settings', 'local')],
    ['S3 without settings', addTarget('Bucket without settings', 's3-access-key')],
    ['cloud drive without settings', addTarget('Drive without settings', 'rclone')],
    ['SFTP with unreadable password', addTarget('Box with broken password', 'password', { username: 'u1', port: 23, credential: 'not-a-sealed-value' })],
  ];
  for (const [label, targetId] of cases) {
    useTarget(targetId);
    const body = await state();
    assert.equal(body.storage.targetId, targetId, label);
    assert.equal(body.storage.unavailable, true, label);
    assert.equal(body.storage.capacitySource, 'unavailable', label);
    assert.equal(typeof body.storage.name, 'string', label);
    const listed = await get('/storage-targets');
    assert.equal(listed.status, 200, label);
    assert.equal((await listed.json()).activeTargetId, targetId, label);
  }
});

test('an unreachable SFTP destination reports its capacity as unavailable without failing the app state', async () => {
  const targetId = addTarget('Offline box', 'password', { host: '127.0.0.1', port: await closedPort(), username: 'u1', credential: seal('fixture-password') });
  useTarget(targetId);
  const body = await state();
  assert.equal(body.storage.targetId, targetId);
  assert.equal(body.storage.capacitySource, 'unavailable');
  assert.equal(body.storage.unavailable, true);
  assert.equal(body.storage.available, null);
});

test('a default destination that no longer exists reports storage as unavailable without failing the app state', async () => {
  useTarget(id());
  const body = await state();
  assert.equal(body.storage.unavailable, true);
  assert.equal(body.storage.capacitySource, 'unavailable');
  assert.equal((await get('/storage-targets')).status, 200);
});

test('a missing built-in backup folder does not stop the app state from loading', async () => {
  db.prepare("DELETE FROM settings WHERE key='backup_storage_target'").run();
  const saved = { storage: config.storage, backupDir: config.backupDir };
  config.storage = { ...config.storage, mode: 'local' }; config.backupDir = join(mounts, 'no-such-backups');
  try {
    const body = await state();
    assert.equal(body.storage.backend, 'local');
    assert.equal(body.storage.unavailable, true);
    assert.equal(body.storage.capacitySource, 'unavailable');
    await assert.rejects(stat(config.backupDir), error => error.code === 'ENOENT');
  } finally { config.storage = saved.storage; config.backupDir = saved.backupDir; }
});
