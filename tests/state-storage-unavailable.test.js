import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat, statfs, realpath } from 'node:fs/promises';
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
const folder = await import('../src/storage/folder.js');
const storage = await import('../src/storage.js');
const { fileExists } = await import('../src/artifact-journal.js');
const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`, at = new Date().toISOString();
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });
const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'admin@example.invalid', 'fixture', 'fixture', '[]', at, 'Admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const get = route => fetch(base + route, { headers: { Cookie: 'dbm_session=' + token } });
const post = route => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' }, body: '{}' });
const never = () => new Promise(() => {});
const hangsUnder = (folderPath, read) => value => String(value).startsWith(folderPath) ? never() : read(value);
const freshFolder = async name => { const value = join(mounts, name); await mkdir(value, { recursive: true }); return value; };
async function withReads(changes, run) { const saved = { ...folder.folderReads }; Object.assign(folder.folderReads, changes); try { return await run(); } finally { Object.assign(folder.folderReads, saved); } }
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
  assert.equal(body.storage.problem, 'missing');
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
  assert.equal(view.folderState, 'missing');
});

test('a folder destination that is present reports its folder as present', async () => {
  const targetId = addTarget('Second disk', 'local', { settings: { kind: 'folder', value: { path: disk, sameDisk: false } } });
  useTarget(targetId);
  const body = await state();
  assert.equal(body.storage.targetId, targetId);
  assert.equal(body.storage.capacitySource, 'filesystem');
  assert.ok(!body.storage.unavailable);
  const view = (await (await get('/storage-targets')).json()).targets.find(target => target.id === targetId);
  assert.equal(view.folderState, 'ready');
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

test('a folder that does not answer is reported as not responding within the time limit, without creating or deleting anything', async () => {
  const share = await freshFolder('share-silent'), targetId = addTarget('Network share', 'local', { settings: { kind: 'folder', value: { path: share, sameDisk: false } } });
  useTarget(targetId);
  const options = storage.targetOptions(targetId);
  const shareReal = await realpath(share);
  await withReads({ timeoutMs: 50, statfs: hangsUnder(shareReal, statfs), stat: hangsUnder(shareReal, stat) }, async () => {
    const started = Date.now(), body = await state();
    assert.ok(Date.now() - started < 3000, 'the app state does not wait for the folder');
    assert.equal(body.storage.targetId, targetId);
    assert.equal(body.storage.unavailable, true);
    assert.equal(body.storage.problem, 'not_responding');
    const listed = await get('/storage-targets');
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).targets.find(target => target.id === targetId).folderState, 'not_responding');
    await assert.rejects(storage.storageCapacity({ options }), error => error.code === 'FOLDER_NOT_RESPONDING' && error.message === folder.FOLDER_NOT_RESPONDING, 'backups still refuse when capacity cannot be checked');
    await assert.rejects(storage.checkStorageReadiness(options), error => error.code === 'FOLDER_NOT_RESPONDING');
    const tested = await post(`/storage-targets/${targetId}/test`), result = await tested.json();
    assert.equal(tested.status, 503);
    assert.deepEqual([result.error, result.code], [folder.FOLDER_NOT_RESPONDING, 'folder_not_responding']);
  });
  assert.equal((await stat(share)).isDirectory(), true);
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(targetId);
});

test('the app state stays bounded when a destination takes too long to report its capacity', async () => {
  const { capacityViewLimits } = storage, saved = capacityViewLimits.timeoutMs;
  const share = await freshFolder('share-slow'), targetId = addTarget('Slow share', 'local', { settings: { kind: 'folder', value: { path: share, sameDisk: false } } });
  useTarget(targetId);
  capacityViewLimits.timeoutMs = 50;
  try {
    await withReads({ timeoutMs: 60000, statfs: hangsUnder(await realpath(share), statfs) }, async () => {
      const started = Date.now(), body = await state();
      assert.ok(Date.now() - started < 3000);
      assert.equal(body.storage.unavailable, true);
      assert.equal(body.storage.problem, 'not_responding');
    });
  } finally { capacityViewLimits.timeoutMs = saved; }
});

test('Test and backup checks on a missing folder give plain steps without the folder path', async () => {
  const hidden = join(mounts, 'private-share-name'), targetId = addTarget('Unmounted disk', 'local', { settings: { kind: 'folder', value: { path: hidden, sameDisk: false } } });
  const options = storage.targetOptions(targetId);
  const tested = await post(`/storage-targets/${targetId}/test`), text = await tested.text(), result = JSON.parse(text);
  assert.equal(tested.status, 409);
  assert.deepEqual([result.error, result.code], [folder.FOLDER_MISSING, 'folder_missing']);
  for (const leak of ['private-share-name', mounts, 'ENOENT']) assert.ok(!text.includes(leak), leak);
  for (const check of [storage.storageCapacity({ options }), storage.checkStorageReadiness(options), storage.makeDirectory(storage.targetPrefix(options) + '/docknest/site')]) {
    await assert.rejects(check, error => error.message === folder.FOLDER_MISSING && error.code === 'FOLDER_MISSING' && !error.message.includes('private-share-name'));
  }
  await assert.rejects(stat(hidden), error => error.code === 'ENOENT', 'the missing folder is never created');
});

test('a missing folder never makes a stored backup look deleted', async () => {
  const targetId = addTarget('Detached disk', 'local', { settings: { kind: 'folder', value: { path: join(mounts, 'detached'), sameDisk: false } } });
  const file = `folder:${targetId}:/docknest/site/backup.enc`;
  await assert.rejects(fileExists(file), error => error.code === 'FOLDER_MISSING');
  await assert.rejects(storage.removeFile(file), error => error.code === 'FOLDER_MISSING');
});

test('a refused folder check names the problem in plain words without the folder path', async () => {
  const locked = await freshFolder('share-locked'), targetId = addTarget('Locked disk', 'local', { settings: { kind: 'folder', value: { path: locked, sameDisk: false } } });
  const refused = () => Promise.reject(Object.assign(new Error(`EACCES: permission denied, stat '${locked}'`), { code: 'EACCES' }));
  await withReads({ stat: refused }, async () => {
    const tested = await post(`/storage-targets/${targetId}/test`), text = await tested.text();
    assert.equal(tested.status, 409);
    assert.match(JSON.parse(text).error, /^DockNest cannot write to this folder\. Check its permissions/);
    assert.ok(!text.includes(locked) && !text.includes('EACCES: permission denied'));
    assert.equal((await (await get('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'unreachable');
  });
});

test('the Storage list and folder Test stay admin only, and the app state needs a session', async () => {
  const operator = id(), operatorToken = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(operator, 'operator@example.invalid', 'fixture', 'fixture', '[]', at, 'Operator', 'operator');
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(operatorToken), operator, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  const targetId = addTarget('Admin only disk', 'local', { settings: { kind: 'folder', value: { path: gone, sameDisk: false } } });
  useTarget(targetId);
  const as = (cookie, route, method = 'GET') => fetch(base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { Cookie: 'dbm_session=' + cookie } : {}), Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' }, ...(method === 'POST' ? { body: '{}' } : {}) });
  assert.equal((await as(operatorToken, '/storage-targets')).status, 403);
  assert.equal((await as(operatorToken, `/storage-targets/${targetId}/test`, 'POST')).status, 403);
  assert.equal((await as(null, '/storage-targets')).status, 401);
  assert.equal((await as(null, '/state')).status, 401);
  const operatorState = await as(operatorToken, '/state'), text = await operatorState.text();
  assert.equal(operatorState.status, 200);
  assert.ok(!text.includes(gone) && !text.includes('ENOENT'), 'the app state carries no folder path or system error');
});
