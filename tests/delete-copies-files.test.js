import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const root = await mkdtemp(join(tmpdir(), 'docknest-delete-copies-')), mounts = await mkdtemp(join(tmpdir(), 'docknest-delete-copies-mounts-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000', DOCKNEST_LOCAL_STORAGE: mounts });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const storage = await import('../src/storage.js');
const { COPY_ERRORS } = await import('../src/artifact-journal.js');
const { maintainCopies } = await import('../src/backup-copies.js');
const { listenAllowed } = await import('./listen-allowed.js');
const server = await listenAllowed(app);
const base = `http://127.0.0.1:${server.address().port}/api`, at = new Date().toISOString();
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });

const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, `admin-${user}@example.invalid`, 'fixture', 'fixture', '[]', at, 'admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const deleteCopies = targetId => fetch(`${base}/storage-targets/${targetId}/copies/delete`, { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' }, body: '{}' });

const exists = value => stat(value).then(() => true, () => false);
async function folderTarget(name) {
  const disk = join(mounts, randomUUID()), targetId = id();
  await mkdir(disk, { recursive: true });
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 'folder.invalid', 1, '', 'not-sftp', 'local', seal('{}'), '/docknest', 0, 'connected', at);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'folder',?)").run(targetId, JSON.stringify({ path: disk, sameDisk: false }));
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  await storage.makeDirectory(prefix + '/docknest/BACKUP/site');
  return { targetId, disk, prefix, file: name => join(disk, 'docknest', 'BACKUP', 'site', name) };
}
const serverId = id(), siteId = id();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', 'server-a.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at);
db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'Blog', JSON.stringify({ containers: ['app'] }), at);
async function backupOn(main) {
  const jobId = id(), backupId = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, at, at, at);
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, at, `${main.prefix}/docknest/BACKUP/site/${backupId}.enc`, 6, 'a'.repeat(64), '{}', 0, 1, at);
  await writeFile(main.file(backupId + '.enc'), 'backup');
  return backupId;
}
function copyOf(backupId, target, { status = 'verified', verified = true, lastError = null, path = `${target.prefix}/docknest/BACKUP/site/${backupId}.enc` } = {}) {
  db.prepare('INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,last_error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(backupId, target.targetId, path, status, verified ? at : null, lastError, at, at);
}
const copyRow = (backupId, targetId) => db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, targetId);

test('Delete copies removes the file of every copy it marks deleted, damaged copies included, and keeps files DockNest did not write', async () => {
  const main = await folderTarget('Main disk'), spare = await folderTarget('Copy disk');
  const healthy = await backupOn(main), damaged = await backupOn(main), missing = await backupOn(main), conflict = await backupOn(main), partial = await backupOn(main);
  copyOf(healthy, spare); await writeFile(spare.file(healthy + '.enc'), 'backup');
  copyOf(damaged, spare, { status: 'gave_up', lastError: COPY_ERRORS.damaged }); await writeFile(spare.file(damaged + '.enc'), 'bitrot');
  copyOf(missing, spare, { status: 'gave_up', lastError: COPY_ERRORS.missing });
  copyOf(conflict, spare, { status: 'failed', verified: false, lastError: COPY_ERRORS.conflict }); await writeFile(spare.file(conflict + '.enc'), 'someone else');
  copyOf(partial, spare, { status: 'pending', verified: false }); await writeFile(spare.file(partial + '.enc.partial'), 'half');

  const response = await deleteCopies(spare.targetId);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { deleting: 5 });
  const result = await maintainCopies();
  assert.deepEqual(result, { deleted: 5, deferred: 0, pending: 0 });

  for (const backupId of [healthy, damaged, missing, conflict, partial]) assert.equal(copyRow(backupId, spare.targetId).status, 'deleted');
  assert.equal(await exists(spare.file(healthy + '.enc')), false);
  assert.equal(await exists(spare.file(damaged + '.enc')), false, 'the damaged copy file is removed too');
  assert.equal(await exists(spare.file(partial + '.enc.partial')), false);
  assert.equal(await exists(spare.file(conflict + '.enc')), true, 'a file DockNest never wrote is kept');
  for (const backupId of [healthy, damaged, missing, conflict, partial]) {
    assert.equal(await exists(main.file(backupId + '.enc')), true, 'main backups are never deleted');
    assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId));
  }
});

test('a damaged copy file DockNest cannot remove, or whose record points outside its destination, stays listed and is reported', async () => {
  const main = await folderTarget('Main disk two'), spare = await folderTarget('Copy disk two');
  const stuck = await backupOn(main), escaping = await backupOn(main), elsewhere = await backupOn(main);
  copyOf(stuck, spare, { status: 'gave_up', lastError: COPY_ERRORS.damaged }); await mkdir(spare.file(stuck + '.enc'));
  const outside = join(spare.disk, 'outside.enc'); await writeFile(outside, 'not a copy');
  copyOf(escaping, spare, { status: 'gave_up', lastError: COPY_ERRORS.damaged, path: `${spare.prefix}/docknest/BACKUP/../../outside.enc` });
  copyOf(elsewhere, spare, { status: 'gave_up', lastError: COPY_ERRORS.damaged, path: db.prepare('SELECT path FROM backups WHERE id=?').get(elsewhere).path });

  assert.equal((await deleteCopies(spare.targetId)).status, 202);
  const before = db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='retention.reconciliation_pending'").get().n;
  const result = await maintainCopies();
  assert.deepEqual(result, { deleted: 0, deferred: 0, pending: 3 });
  for (const backupId of [stuck, escaping, elsewhere]) {
    const row = copyRow(backupId, spare.targetId);
    assert.equal(row.status, 'gave_up', 'not marked deleted while its file may still be there');
    assert.equal(row.delete_state, 'pending', 'the deletion is retried later');
  }
  const reported = db.prepare("SELECT detail FROM audit_events WHERE action='retention.reconciliation_pending' ORDER BY created_at DESC,rowid DESC LIMIT 3").all().map(row => JSON.parse(row.detail).targetId);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='retention.reconciliation_pending'").get().n - before, 3);
  assert.deepEqual(reported, [spare.targetId, spare.targetId, spare.targetId]);
  assert.equal(await exists(spare.file(stuck + '.enc')), true);
  assert.equal(await exists(outside), true, 'nothing outside the destination folder is touched');
  for (const backupId of [stuck, escaping, elsewhere]) assert.equal(await exists(main.file(backupId + '.enc')), true, 'main backups are never deleted');
  const usage = await (await fetch(`${base}/storage-targets/${spare.targetId}/usage`, { headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' } })).json();
  assert.equal(usage.copies, 3, 'the destination still lists the copies it could not remove');
});
