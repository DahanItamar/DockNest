import { listenAllowed } from './listen-allowed.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { startS3Fixture } from './s3-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-storage-limit-api-'));
Object.assign(process.env, { DATA_DIR: root, BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { seal, digest } = await import('../src/crypto.js');
const { recordWriteMode } = await import('../src/storage/write-mode.js');
const limits = await import('../src/storage-limit.js');
const fixture = await startS3Fixture({ bucket: 'docknest-limit-api' });
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
after(async () => { listener.close(); await fixture.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const GiB = 1024 ** 3, stamp = () => new Date().toISOString();
function session(role, { recent = true } = {}) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', stamp(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), recent ? Date.now() : Date.now() - 3600000);
  return async (method, route, body) => { const response = await fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json().catch(() => null) }; };
}
const bucketId = randomUUID(), url = new URL(fixture.options.endpoint);
db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(bucketId, 'archive-disk', url.hostname, Number(url.port), fixture.options.bucket, '', 's3-access-key', seal(JSON.stringify(fixture.credentials)), '/docknest', 0, 'connected', stamp(), stamp());
db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(bucketId, JSON.stringify({ endpoint: fixture.options.endpoint, region: fixture.options.region, bucket: fixture.options.bucket, pathStyle: true, objectLock: null }));
const serverId = randomUUID(), siteId = randomUUID();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', 'server.example.invalid', 22, 'root', 'fixture', '0'.repeat(64), stamp());
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, 'shop-db', '{}', stamp());
const backups = [];
for (let index = 0; index < 4; index++) {
  const backupId = randomUUID(), at = new Date(Date.parse('2026-11-01T02:00:00Z') + index * 86400000).toISOString();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','completed',?)").run(backupId, siteId, at);
  db.prepare("INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,'{}',0,1,?)").run(backupId, siteId, backupId, at, `s3:${bucketId}:/docknest/BACKUP/server-a/shop-db/${backupId}.enc`, 2 * GiB, 'a'.repeat(64), at);
  backups.push(backupId);
}

test('preview, confirm and save a limit: the server re-plans and refuses a stale confirmation', async () => {
  const admin = session('admin');
  const preview = await admin('GET', `/storage-targets/${bucketId}/limit?bytes=${5 * GiB}`);
  assert.equal(preview.status, 200);
  assert.deepEqual({ usage: preview.body.usageBytes, protected: preview.body.protectedBytes, canBeMet: preview.body.canBeMet, wouldDelete: { backups: preview.body.wouldDelete.backups, bytes: preview.body.wouldDelete.bytes }, kept: preview.body.keptByStorage, limit: preview.body.limit }, { usage: 8 * GiB, protected: 2 * GiB, canBeMet: true, wouldDelete: { backups: 2, bytes: 4 * GiB }, kept: false, limit: null });
  const tooLow = await admin('GET', `/storage-targets/${bucketId}/limit?bytes=${GiB}`);
  assert.equal(tooLow.body.canBeMet, false);
  assert.equal((await admin('GET', `/storage-targets/${bucketId}/limit?bytes=1000`)).status, 400);
  for (const bad of ['1e10', '5e9', '0x40000000', '1.5e10', '+6000000000', ' 6000000000', '6000000000.0']) assert.equal((await admin('GET', `/storage-targets/${bucketId}/limit?bytes=${encodeURIComponent(bad)}`)).status, 400, bad);
  const unconfirmed = await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 5 * GiB });
  assert.equal(unconfirmed.status, 409); assert.equal(unconfirmed.body.code, 'confirm_deletes'); assert.deepEqual(unconfirmed.body.wouldDelete, preview.body.wouldDelete);
  db.prepare('UPDATE backups SET pinned=1 WHERE id=?').run(backups[0]);
  const stale = await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 5 * GiB, confirmDeletes: preview.body.wouldDelete });
  assert.equal(stale.status, 409, 'pinning a backup changed which backups go, though not how many'); assert.equal(stale.body.wouldDelete.backups, 2); assert.notEqual(stale.body.wouldDelete.token, preview.body.wouldDelete.token);
  db.prepare('UPDATE backups SET pinned=0 WHERE id=?').run(backups[0]);
  assert.equal(limits.limitsDirty(), false);
  const saved = await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 5 * GiB, confirmDeletes: preview.body.wouldDelete });
  assert.equal(saved.status, 200);
  assert.deepEqual({ limitBytes: saved.body.limit.limitBytes, state: saved.body.limit.state, usage: saved.body.limit.usageBytes, protectedBytes: saved.body.limit.protectedBytes, percent: saved.body.limit.percent }, { limitBytes: 5 * GiB, state: 'ok', usage: 8 * GiB, protectedBytes: 2 * GiB, percent: 160 });
  assert.equal(limits.limitsDirty(), true, 'the worker is asked to enforce it now; the API itself deletes nothing');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups').get().n, 4);
  const list = await admin('GET', '/storage-targets');
  assert.equal(list.body.targets.find(target => target.id === bucketId).limit.limitBytes, 5 * GiB);
  assert.equal(list.body.targets.find(target => target.id === bucketId).trackedBytes, 8 * GiB);
  const higher = await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 20 * GiB });
  assert.equal(higher.status, 200, 'a limit that removes nothing needs no confirmation');
  const removed = await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: null });
  assert.deepEqual(removed.body, { limit: null });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_target_limits').get().n, 0);
  assert.deepEqual(db.prepare("SELECT action FROM audit_events WHERE action LIKE 'storage.limit_%' ORDER BY created_at,id").all().map(row => row.action), ['storage.limit_set', 'storage.limit_set', 'storage.limit_removed']);
});

test('a limit needs an administrator who signed in recently, at least 1.1 GB, and a destination that allows deletes', async () => {
  assert.equal((await session('operator')('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 20 * GiB })).status, 403);
  const stale = await session('admin', { recent: false })('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 20 * GiB });
  assert.equal(stale.status, 403); assert.equal(stale.body.code, 'REAUTH_REQUIRED');
  const admin = session('admin');
  assert.equal((await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: GiB - 1 })).status, 400);
  assert.equal((await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 20 * GiB, extra: true })).status, 400);
  assert.equal((await admin('PUT', `/storage-targets/${randomUUID()}/limit`, { limitBytes: 20 * GiB })).status, 404);
  const sftpId = randomUUID();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(sftpId, 'nas-share', 'nas.example.invalid', 22, 'docknest', 'a'.repeat(64), 'password', seal('fixture-password'), '/backups', 1e12, 'connected', stamp(), stamp());
  recordWriteMode(sftpId, 'append-only', 'test');
  const refused = await admin('PUT', `/storage-targets/${sftpId}/limit`, { limitBytes: 20 * GiB });
  assert.equal(refused.status, 409); assert.equal(refused.body.code, 'kept_by_storage');
  assert.equal((await admin('GET', `/storage-targets/${sftpId}/limit?bytes=${20 * GiB}`)).body.keptByStorage, true);
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(sftpId);
});

test('the destination list shows the figures from the last limit check instead of planning deletions on every request', async () => {
  const admin = session('admin');
  const preview = await admin('GET', `/storage-targets/${bucketId}/limit?bytes=${5 * GiB}`);
  assert.equal((await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: 5 * GiB, confirmDeletes: preview.body.wouldDelete })).status, 200);
  db.prepare('UPDATE backups SET pinned=1').run();
  const listed = async () => (await admin('GET', '/storage-targets')).body.targets.find(target => target.id === bucketId).limit;
  assert.deepEqual([(await listed()).usageBytes, (await listed()).protectedBytes], [8 * GiB, 2 * GiB], 'pinning alone does not re-plan the list');
  await limits.enforceLimits();
  const checked = await listed();
  assert.deepEqual([checked.state, checked.reason, checked.protectedBytes], ['unmet', 'protected', 8 * GiB]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups').get().n, 4);
  db.prepare('UPDATE backups SET pinned=0').run();
  await admin('PUT', `/storage-targets/${bucketId}/limit`, { limitBytes: null });
});

test('the limit preview is rate limited', async () => {
  const admin = session('admin');
  let refused = 0;
  for (let index = 0; index < 70 && !refused; index++) if ((await admin('GET', `/storage-targets/${bucketId}/limit?bytes=${5 * GiB}`)).status === 429) refused = index + 1;
  assert.ok(refused > 0 && refused <= 61, String(refused));
});
