import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat, realpath, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const root = await mkdtemp(join(tmpdir(), 'docknest-folder-guard-')), mounts = await mkdtemp(join(tmpdir(), 'docknest-guard-mounts-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000', DOCKNEST_LOCAL_STORAGE: mounts });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const folder = await import('../src/storage/folder.js');
const storage = await import('../src/storage.js');
const { fileExists, finishDeletion } = await import('../src/artifact-journal.js');
const { pruneSelfBackups } = await import('../src/self-backup.js');
const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`, at = new Date().toISOString();
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });

function session(role, { recent = true } = {}) {
  const user = id(), token = randomBytes(32).toString('base64url'), signedIn = recent ? Date.now() : Date.now() - 86400000;
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, `${role}-${user}@example.invalid`, 'fixture', 'fixture', '[]', at, role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), signedIn);
  return token;
}
const admin = session('admin');
const call = (route, { method = 'GET', body, token = admin } = {}) => fetch(base + route, { method, headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const never = () => new Promise(() => {});
async function withReads(changes, run) { const saved = { ...folder.folderReads }; Object.assign(folder.folderReads, changes); try { return await run(); } finally { Object.assign(folder.folderReads, saved); } }
const freshFolder = async name => { const value = join(mounts, name); await mkdir(value, { recursive: true }); return value; };
const exists = value => stat(value).then(() => true, () => false);
function addFolderTarget(name, path) {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 'folder.invalid', 1, '', 'not-sftp', 'local', seal('{}'), '/docknest', 0, 'connected', at);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'folder',?)").run(targetId, JSON.stringify({ path, sameDisk: false }));
  return targetId;
}
const useTarget = targetId => db.prepare("INSERT INTO settings(key,value) VALUES('backup_storage_target',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(targetId);
const serverId = id(), siteId = id();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', 'server-a.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at);
db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'Blog', JSON.stringify({ containers: ['app'] }), at);
function addBackup(targetId, { pinned = 0, name = randomUUID() } = {}) {
  const jobId = id(), backupId = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, at, at, at);
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, at, `folder:${targetId}:/docknest/site/${name}.enc`, 1234, 'a'.repeat(64), '{}', pinned, 1, at);
  return backupId;
}
const addCopy = (backupId, targetId, status = 'verified') => db.prepare('INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(backupId, targetId, `folder:${targetId}:/docknest/site/${backupId}.enc`, status, status === 'verified' ? at : null, at, at);
function addKit(targetId) {
  const kitId = randomUUID(), directory = storage.managerBackupDirectory(targetId, 'a'.repeat(16));
  db.prepare("INSERT INTO manager_backups(id,status,created_at,finished_at,target_id,path) VALUES(?,'completed',?,?,?,?)").run(kitId, at, at, targetId, `${directory}/docknest_${'a'.repeat(16)}_2026-12-01_10-00-00Z--${kitId}.dkit`);
  return kitId;
}

test('a folder that hangs is read once, however often the app polls it and however many job steps touch it', async () => {
  const silent = await freshFolder('silent-share'), targetId = addFolderTarget('Silent share', silent);
  useTarget(targetId);
  let calls = 0;
  const hang = value => { if (String(value).startsWith(silent)) { calls++; return never(); } return realpath(value); };
  await withReads({ timeoutMs: 30, realpath: hang }, async () => {
    for (let round = 0; round < 6; round++) {
      assert.equal((await call('/state')).status, 200);
      assert.equal((await call('/storage-targets')).status, 200);
    }
    const prefix = storage.targetPrefix(storage.targetOptions(targetId));
    for (const step of [storage.statFile(prefix + '/docknest/site/one.enc'), storage.makeDirectory(prefix + '/docknest/site'), storage.removeFile(prefix + '/docknest/site/two.enc')]) await assert.rejects(step, error => error.code === 'FOLDER_NOT_RESPONDING');
  });
  assert.equal(calls, 1);
  const stalled = await freshFolder('stalled-share'), stalledReal = await realpath(stalled), stalledId = addFolderTarget('Stalled share', stalled);
  useTarget(stalledId);
  let stats = 0;
  const stallStat = value => { if (String(value).startsWith(stalledReal)) { stats++; return never(); } return stat(value); };
  await withReads({ timeoutMs: 30, stat: stallStat }, async () => {
    for (let round = 0; round < 6; round++) {
      assert.equal((await call('/state')).status, 200);
      const listed = await (await call('/storage-targets')).json();
      assert.equal(listed.targets.find(target => target.id === stalledId).folderState, 'not_responding');
    }
  });
  assert.equal(stats, 1);
  db.prepare('DELETE FROM storage_targets WHERE id IN (?,?)').run(targetId, stalledId);
});

test('an existing folder from an older version, with backups and no marker, keeps working and gets the marker', async () => {
  const disk = await freshFolder('upgraded-disk'), targetId = addFolderTarget('Upgraded disk', disk);
  await mkdir(join(disk, 'docknest', 'site'), { recursive: true });
  await writeFile(join(disk, 'docknest', 'site', 'old.enc'), 'backup');
  addBackup(targetId, { name: 'old' });
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  assert.equal(await fileExists(prefix + '/docknest/site/old.enc'), true);
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), true);
  assert.equal((await (await call('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'ready');
});

test('a new empty folder with nothing recorded is ready and gets the marker', async () => {
  const disk = await freshFolder('new-disk'), targetId = addFolderTarget('New disk', disk);
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  await storage.makeDirectory(prefix + '/docknest/site');
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), true);
  assert.equal(await fileExists(prefix + '/docknest/site/none.enc'), false);
});

test('an empty mount point where DockNest recorded files is refused as unmounted, and nothing is dropped', async () => {
  const mountPoint = await freshFolder('empty-mount-point'), targetId = addFolderTarget('USB disk', mountPoint);
  const backupId = addBackup(targetId, { name: 'kept' }), kitId = addKit(targetId);
  db.prepare("INSERT INTO manager_backups(id,status,created_at,finished_at) VALUES(?,'completed',?,?)").run(randomUUID(), at, at);
  const options = storage.targetOptions(targetId), file = storage.targetPrefix(options) + '/docknest/site/kept.enc';
  const unmounted = error => error.code === 'FOLDER_UNMOUNTED' && error.message === folder.FOLDER_UNMOUNTED;
  await assert.rejects(fileExists(file), unmounted);
  await assert.rejects(storage.removeFile(file), unmounted);
  await assert.rejects(storage.checkStorageReadiness(options), unmounted);
  await assert.rejects(storage.storageCapacity({ options }), unmounted);
  db.prepare("INSERT INTO retention_operations VALUES(?,'pending',?)").run(backupId, at);
  await assert.rejects(finishDeletion(backupId), unmounted);
  await pruneSelfBackups();
  assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId), 'retention keeps the backup record');
  assert.ok(db.prepare('SELECT 1 FROM manager_backups WHERE id=?').get(kitId), 'Self Backup pruning keeps the kit record');
  useTarget(targetId);
  const body = await (await call('/state')).json();
  assert.equal(body.storage.problem, 'unmounted');
  assert.equal((await (await call('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'unmounted');
  const tested = await call(`/storage-targets/${targetId}/test`, { method: 'POST', body: {} }), text = await tested.text();
  assert.equal(tested.status, 409);
  assert.deepEqual([JSON.parse(text).error, JSON.parse(text).code], [folder.FOLDER_UNMOUNTED, 'folder_unmounted']);
  assert.ok(!text.includes(mountPoint) && !text.includes('empty-mount-point'));
  assert.deepEqual(await readdir(mountPoint), [], 'nothing is written to the empty mount point');
  await writeFile(join(mountPoint, folder.FOLDER_MARKER), 'DockNest storage destination\n');
  assert.equal(await fileExists(file), false, 'with the marker back, the folder is the real disk again');
});

test('only an administrator who signed in recently can remove the records of files in a lost folder, after confirming', async () => {
  const other = await freshFolder('other-disk'), otherId = addFolderTarget('Other disk', other);
  await writeFile(join(other, folder.FOLDER_MARKER), 'DockNest storage destination\n');
  const lostId = addFolderTarget('Lost disk', join(mounts, 'lost-disk'));
  useTarget(otherId);
  const onlyHere = addBackup(lostId, { pinned: 1, name: 'only-here' }), alsoCopied = addBackup(lostId, { name: 'also-copied' }), mainElsewhere = addBackup(otherId, { name: 'main-elsewhere' });
  addCopy(alsoCopied, otherId); addCopy(mainElsewhere, lostId); addKit(lostId);
  const route = `/storage-targets/${lostId}/lost-files/forget`;
  assert.equal((await call(route, { method: 'POST', body: { confirm: true }, token: session('operator') })).status, 403);
  const stale = await call(route, { method: 'POST', body: { confirm: true }, token: session('admin', { recent: false }) });
  assert.deepEqual([stale.status, (await stale.json()).code], [403, 'REAUTH_REQUIRED']);
  assert.equal((await call(route, { method: 'POST', body: {} })).status, 400);
  assert.equal((await call(route, { method: 'POST', body: { confirm: true, extra: 1 } })).status, 400);
  const reachable = await call(`/storage-targets/${otherId}/lost-files/forget`, { method: 'POST', body: { confirm: true } });
  assert.deepEqual([reachable.status, (await reachable.json()).code], [409, 'folder_reachable']);
  db.prepare('INSERT INTO downloads(id,backup_id,expires_at) VALUES(?,?,?)').run('download-1', onlyHere, Date.now() + 600000);
  const busy = await call(route, { method: 'POST', body: { confirm: true } });
  assert.deepEqual([busy.status, (await busy.json()).code], [409, 'lost_files_busy']);
  assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(onlyHere));
  db.prepare("DELETE FROM downloads WHERE id='download-1'").run();
  const done = await call(route, { method: 'POST', body: { confirm: true } });
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), { backupsRemoved: 1, backupsKeptByCopy: 1, copiesRemoved: 1, recoveryKitsRemoved: 1 });
  assert.equal(db.prepare('SELECT 1 FROM backups WHERE id=?').get(onlyHere), undefined);
  assert.ok(db.prepare('SELECT 1 FROM backup_main_removed WHERE backup_id=?').get(alsoCopied));
  assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(mainElsewhere));
  assert.equal(db.prepare('SELECT status FROM backup_copies WHERE backup_id=? AND target_id=?').get(mainElsewhere, lostId).status, 'deleted');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM manager_backups WHERE target_id=?').get(lostId).n, 0);
  const event = db.prepare("SELECT detail FROM audit_events WHERE action='storage.lost_files_forgotten' AND target=?").get(lostId);
  assert.deepEqual(JSON.parse(event.detail), { backupsRemoved: 1, backupsKeptByCopy: 1, copiesRemoved: 1, recoveryKitsRemoved: 1 });
  assert.ok(!event.detail.includes('lost-disk') && !event.detail.includes('.enc'));
  assert.equal(await exists(join(mounts, 'lost-disk')), false, 'the lost folder is never created');
  assert.equal((await call(`/storage-targets/${lostId}`, { method: 'DELETE' })).status, 200, 'the destination can now be removed');
});
