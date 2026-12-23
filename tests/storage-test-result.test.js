import { listenAllowed } from './listen-allowed.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';

const root = await mkdtemp(join(tmpdir(), 'docknest-test-result-')), mounts = await mkdtemp(join(tmpdir(), 'docknest-test-mounts-'));
const disk = join(mounts, 'disk1'), away = join(mounts, 'away');
await mkdir(disk, { recursive: true });
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000', DOCKNEST_LOCAL_STORAGE: mounts });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const { enqueueBackup } = await import('../src/engine.js');
const { siteMainStorage } = await import('../src/site-storage.js');
const { activeStorage, checkStorageReadiness } = await import('../src/storage.js');
const { targetOptions } = await import('../src/storage/index.js');
const { startTest, recordTest } = await import('../src/storage/test-result.js');
const server = await listenAllowed(app);
const base = `http://127.0.0.1:${server.address().port}/api`, at = new Date().toISOString();
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });
const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'admin@example.invalid', 'fixture', 'fixture', '[]', at, 'Admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const call = (method, route, body) => fetch(base + route, { method, headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const listed = async targetId => (await (await call('GET', '/storage-targets')).json()).targets.find(target => target.id === targetId);
const row = targetId => db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId);
const stored = targetId => db.prepare('SELECT value FROM settings WHERE key=?').get('storage_test_failed:' + targetId)?.value;

async function addFolder(name) {
  const created = await call('POST', '/storage-targets/local/connect', { name, path: disk, root: name.toLowerCase(), acceptSameDisk: true }), body = await created.json();
  assert.equal(created.status, 201, JSON.stringify(body));
  return body.id;
}
const first = await addFolder('Disk'), second = await addFolder('Other');
await call('POST', `/storage-targets/${first}/use`, {});
const serverId = id(), siteId = id();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'web-1', 'web-1.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at);
db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'Blog', JSON.stringify({ containers: ['app'] }), at);

test('a failed test is kept with its time and nothing else, and a passing test clears it', async () => {
  assert.ok(!(await listed(first)).lastTestFailedAt);
  await rename(disk, away);
  const before = Date.now(), failed = await call('POST', `/storage-targets/${first}/test`, {});
  assert.notEqual(failed.status, 200);
  const view = await listed(first);
  assert.ok(Date.parse(view.lastTestFailedAt) >= before, 'the Storage page and the Map must know that the last test failed');
  assert.equal(new Date(stored(first)).toISOString(), stored(first), 'only the time is stored');
  await rename(away, disk);
  assert.equal((await call('POST', `/storage-targets/${first}/test`, {})).status, 200);
  assert.equal((await listed(first)).lastTestFailedAt, null);
  assert.equal(stored(first), undefined);
});

test('a failed test changes nothing that a backup, copy, retention run or restore reads', async () => {
  const connected = row(first), options = targetOptions(first);
  await rename(disk, away);
  assert.notEqual((await call('POST', `/storage-targets/${first}/test`, {})).status, 200);
  assert.deepEqual(row(first), connected);
  assert.equal(connected.status, 'connected');
  assert.deepEqual(targetOptions(first), options);
  await rename(away, disk);
  assert.ok((await listed(first)).lastTestFailedAt, 'the disk is back but the last test still failed');
  assert.equal(activeStorage().id, first);
  assert.equal(siteMainStorage(siteId).id, first);
  assert.deepEqual(await checkStorageReadiness(siteMainStorage(siteId)), { reachable: true, writeTested: false });
  const job = enqueueBackup(siteId, 'scheduler');
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'queued');
  assert.equal((await call('POST', `/storage-targets/${first}/test`, {})).status, 200);
});

test('Use for backups records a failed test and clears it when it passes', async () => {
  await rename(disk, away);
  assert.notEqual((await call('POST', `/storage-targets/${second}/use`, {})).status, 200);
  assert.ok((await listed(second)).lastTestFailedAt);
  assert.equal((await listed(first)).lastTestFailedAt, null);
  await rename(away, disk);
  assert.equal((await call('POST', `/storage-targets/${second}/use`, {})).status, 200);
  assert.equal((await listed(second)).lastTestFailedAt, null);
});

test('an older test that ends late does not replace the result of a newer one', async () => {
  const held = createServer(), targetId = id(), columns = ['host', 'port', 'username', 'host_key', 'auth_type', 'credential', 'root'];
  held.listen(0, '127.0.0.1'); await once(held, 'listening');
  const good = row(second), hanging = { host: '127.0.0.1', port: held.address().port, username: 'backup', host_key: '0'.repeat(64), auth_type: 'password', credential: seal('fixture'), root: '/docknest' };
  const point = to => db.prepare(`UPDATE storage_targets SET ${columns.map(name => name + '=?').join(',')} WHERE id=?`).run(...columns.map(name => to[name]), targetId);
  db.prepare(`INSERT INTO storage_targets(id,name,${columns.join(',')},capacity_bytes,status,created_at) VALUES(?,?,${columns.map(() => '?').join(',')},0,'connected',?)`).run(targetId, 'Slow', ...columns.map(name => hanging[name]), at);
  db.prepare('INSERT INTO storage_target_settings SELECT ?,kind,settings FROM storage_target_settings WHERE target_id=?').run(targetId, second);
  const older = call('POST', `/storage-targets/${targetId}/test`, {}), [socket] = await once(held, 'connection');
  point(good);
  assert.equal((await call('POST', `/storage-targets/${targetId}/test`, {})).status, 200);
  socket.destroy(); held.close();
  assert.notEqual((await older).status, 200);
  assert.equal((await listed(targetId)).lastTestFailedAt, null);
  await call('DELETE', `/storage-targets/${targetId}`);
});

test('a newer failure stays when an older test passes late', () => {
  const targetId = id(), older = startTest(), newer = startTest();
  recordTest(targetId, newer, true);
  recordTest(targetId, older, false);
  assert.ok(stored(targetId));
  recordTest(targetId, startTest(), false);
  assert.equal(stored(targetId), undefined);
});

test('a cloud drive that needs a new sign-in keeps that status after a failed test', async () => {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, 'Drive', 'rclone.invalid', 1, '', 'not-sftp', 'rclone', seal('{}'), '/docknest', 0, 'needs_reconnect', at);
  assert.notEqual((await call('POST', `/storage-targets/${targetId}/test`, {})).status, 200);
  const view = await listed(targetId);
  assert.equal(view.status, 'needs_reconnect');
  assert.equal(view.needsReconnect, true);
  assert.ok(view.lastTestFailedAt);
});

test('removing a destination removes its test result, and testing an unknown one stores nothing', async () => {
  await rename(disk, away);
  await call('POST', `/storage-targets/${first}/test`, {});
  assert.ok(stored(first));
  await rename(away, disk);
  assert.equal((await call('DELETE', `/storage-targets/${first}`)).status, 200);
  assert.equal(stored(first), undefined);
  const unknown = id();
  assert.notEqual((await call('POST', `/storage-targets/${unknown}/test`, {})).status, 200);
  assert.equal(stored(unknown), undefined);
});
