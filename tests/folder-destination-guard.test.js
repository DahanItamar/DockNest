import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, realpath, readdir } from 'node:fs/promises';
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
const owners = async value => (await readFile(join(value, folder.FOLDER_MARKER), 'utf8')).split(/\r?\n/).filter(Boolean);
function addFolderTarget(name, path, root = '/docknest') {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 'folder.invalid', 1, '', 'not-sftp', 'local', seal('{}'), root, 0, 'connected', at);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'folder',?)").run(targetId, JSON.stringify({ path, sameDisk: false }));
  return targetId;
}
const useTarget = targetId => db.prepare("INSERT INTO settings(key,value) VALUES('backup_storage_target',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(targetId);
const serverId = id(), siteId = id();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', 'server-a.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at);
db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'Blog', JSON.stringify({ containers: ['app'] }), at);
function addBackup(targetId, { pinned = 0, name = randomUUID(), rootPath = '/docknest/site' } = {}) {
  const jobId = id(), backupId = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, at, at, at);
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, at, `folder:${targetId}:${rootPath}/${name}.enc`, 1234, 'a'.repeat(64), '{}', pinned, 1, at);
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

test('an existing folder from an older version, with its backups present and no marker, keeps working and is marked on the next write only', async () => {
  const disk = await freshFolder('upgraded-disk'), targetId = addFolderTarget('Upgraded disk', disk);
  await mkdir(join(disk, 'docknest', 'site'), { recursive: true });
  await writeFile(join(disk, 'docknest', 'site', 'old.enc'), 'backup');
  addBackup(targetId, { name: 'old' });
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  assert.equal(await fileExists(prefix + '/docknest/site/old.enc'), true);
  assert.equal((await (await call('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'ready');
  useTarget(targetId);
  assert.equal((await (await call('/state')).json()).storage.unavailable, undefined);
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), false, 'reads never write the marker');
  await storage.makeDirectory(prefix + '/docknest/next');
  assert.deepEqual(await owners(disk), [targetId]);
});

test('a new empty folder with nothing recorded is ready, and the first write marks it with the destination', async () => {
  const disk = await freshFolder('new-disk'), targetId = addFolderTarget('New disk', disk);
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  assert.equal(await fileExists(prefix + '/docknest/site/none.enc'), false);
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), false);
  await storage.makeDirectory(prefix + '/docknest/site');
  assert.deepEqual(await owners(disk), [targetId]);
});

for (const [label, root, stray, rootPath] of [['a shadow DockNest folder left in the empty mount point', '/docknest', ['docknest', 'site', 'shadow.enc'], '/docknest/site'], ['a destination at the folder root with only a lost+found folder', '/', ['lost+found', 'note.txt'], '/site']]) {
  test(`an unmounted disk is refused even with ${label}, and retention keeps the record`, async () => {
    const mountPoint = await freshFolder(randomUUID()), targetId = addFolderTarget('Shadowed disk', mountPoint, root);
    await mkdir(join(mountPoint, ...stray.slice(0, -1)), { recursive: true }); await writeFile(join(mountPoint, ...stray), 'not a backup');
    const backupId = addBackup(targetId, { name: 'real', rootPath }), file = storage.targetPrefix(storage.targetOptions(targetId)) + rootPath + '/real.enc';
    await assert.rejects(fileExists(file), error => error.code === 'FOLDER_UNMOUNTED');
    await assert.rejects(storage.makeDirectory(storage.targetPrefix(storage.targetOptions(targetId)) + rootPath), error => error.code === 'FOLDER_UNMOUNTED');
    db.prepare("INSERT INTO retention_operations VALUES(?,'pending',?)").run(backupId, at);
    await assert.rejects(finishDeletion(backupId), error => error.code === 'FOLDER_UNMOUNTED');
    assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId));
    assert.equal(await exists(join(mountPoint, folder.FOLDER_MARKER)), false);
  });
}

test('a folder marked by another destination is refused as a different disk', async () => {
  const disk = await freshFolder('swapped-disk'), targetId = addFolderTarget('Swapped disk', disk);
  await mkdir(join(disk, 'docknest', 'site'), { recursive: true });
  await writeFile(join(disk, 'docknest', 'site', 'other.enc'), 'another destination');
  await writeFile(join(disk, folder.FOLDER_MARKER), randomUUID() + '\n');
  const backupId = addBackup(targetId, { name: 'mine' }), options = storage.targetOptions(targetId), prefix = storage.targetPrefix(options);
  const otherDisk = error => error.code === 'FOLDER_OTHER_DISK' && error.message === folder.FOLDER_OTHER_DISK;
  await assert.rejects(fileExists(prefix + '/docknest/site/mine.enc'), otherDisk);
  await assert.rejects(storage.makeDirectory(prefix + '/docknest/site'), otherDisk);
  assert.equal((await (await call('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'other_disk');
  const tested = await call(`/storage-targets/${targetId}/test`, { method: 'POST', body: {} }), text = await tested.text();
  assert.deepEqual([tested.status, JSON.parse(text).code], [409, 'folder_other_disk']);
  assert.ok(!text.includes(disk) && !text.includes('swapped-disk'));
  assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId));
  assert.equal((await owners(disk)).includes(targetId), false);
});

test('a folder that refuses the marker is still used, and the write is not retried on every step', async () => {
  const disk = await freshFolder('read-only-marker'), targetId = addFolderTarget('Read-only marker', disk), prefix = storage.targetPrefix(storage.targetOptions(targetId));
  let writes = 0;
  const refused = () => { writes++; return Promise.reject(Object.assign(new Error('read-only'), { code: 'EROFS' })); };
  await withReads({ appendFile: refused }, async () => {
    for (let step = 0; step < 4; step++) await storage.makeDirectory(prefix + '/docknest/site');
  });
  assert.equal(writes, 1);
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), false);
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
  await writeFile(join(mountPoint, folder.FOLDER_MARKER), targetId + '\n');
  assert.equal(await fileExists(file), false, 'with its marker back, the folder is the real disk again');
});

test('an upgraded folder whose newest backup file was removed by hand is still the real disk when an older recorded file is there', async () => {
  const disk = await freshFolder('newest-removed'), targetId = addFolderTarget('Newest removed', disk);
  await mkdir(join(disk, 'docknest', 'site'), { recursive: true });
  await writeFile(join(disk, 'docknest', 'site', 'older.enc'), 'backup');
  const older = addBackup(targetId, { name: 'older' });
  db.prepare("UPDATE backups SET captured_at='2026-01-01T00:00:00.000Z' WHERE id=?").run(older);
  addBackup(targetId, { name: 'newest-removed' });
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  assert.equal(await fileExists(prefix + '/docknest/site/older.enc'), true);
  assert.equal(await fileExists(prefix + '/docknest/site/newest-removed.enc'), false);
  assert.equal((await (await call('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'ready');
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), false, 'reads never write the marker');
  await storage.makeDirectory(prefix + '/docknest/next');
  assert.deepEqual(await owners(disk), [targetId]);
});

test('a real disk whose latest recorded files are all gone stays refused until an administrator confirms it, and confirming keeps every record', async () => {
  const disk = await freshFolder('all-latest-gone'), targetId = addFolderTarget('Cleaned disk', disk);
  await mkdir(join(disk, 'docknest', 'site'), { recursive: true });
  await writeFile(join(disk, 'docknest', 'site', 'oldest.enc'), 'backup');
  const oldest = addBackup(targetId, { name: 'oldest' });
  db.prepare("UPDATE backups SET captured_at='2025-01-01T00:00:00.000Z' WHERE id=?").run(oldest);
  const removed = Array.from({ length: folder.folderReads.recordedChecks }, (_, index) => addBackup(targetId, { name: 'removed-' + index }));
  const prefix = storage.targetPrefix(storage.targetOptions(targetId));
  await assert.rejects(fileExists(prefix + '/docknest/site/oldest.enc'), error => error.code === 'FOLDER_UNMOUNTED');
  assert.ok(folder.FOLDER_UNMOUNTED.includes('Check that the right disk is mounted') && folder.FOLDER_UNMOUNTED.includes('This is the right disk'));
  const route = `/storage-targets/${targetId}/folder/confirm`;
  assert.equal((await call(route, { method: 'POST', body: { confirm: true }, token: session('operator') })).status, 403);
  const stale = await call(route, { method: 'POST', body: { confirm: true }, token: session('admin', { recent: false }) });
  assert.deepEqual([stale.status, (await stale.json()).code], [403, 'REAUTH_REQUIRED']);
  assert.equal((await call(route, { method: 'POST', body: {} })).status, 400);
  assert.equal((await call(route, { method: 'POST', body: { confirm: true, extra: 1 } })).status, 400);
  assert.equal(await exists(join(disk, folder.FOLDER_MARKER)), false);
  const confirmed = await call(route, { method: 'POST', body: { confirm: true } }), text = await confirmed.text();
  assert.deepEqual([confirmed.status, JSON.parse(text)], [200, { folderState: 'ready' }]);
  assert.ok(!text.includes(disk) && !text.includes('all-latest-gone'));
  assert.deepEqual(await owners(disk), [targetId]);
  for (const backupId of [oldest, ...removed]) assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId), 'confirming removes no record');
  assert.equal(await fileExists(prefix + '/docknest/site/oldest.enc'), true);
  const event = db.prepare("SELECT detail FROM audit_events WHERE action='storage.folder_confirmed' AND target=?").get(targetId);
  assert.deepEqual(JSON.parse(event.detail), { previousState: 'unmounted' });
  const again = await call(route, { method: 'POST', body: { confirm: true } });
  assert.deepEqual([again.status, (await again.json()).code], [409, 'folder_not_held']);
  const gone = addFolderTarget('Gone disk', join(mounts, 'gone-disk'));
  addBackup(gone, { name: 'gone' });
  const missing = await call(`/storage-targets/${gone}/folder/confirm`, { method: 'POST', body: { confirm: true } });
  assert.deepEqual([missing.status, (await missing.json()).code], [409, 'folder_not_held']);
  assert.equal(await exists(join(mounts, 'gone-disk')), false, 'confirming never creates a missing folder');
});

for (const [label, prepare] of [['an empty mount point', async () => {}], ['a mount point with an empty DockNest folder and lost+found', async disk => { await mkdir(join(disk, 'docknest'), { recursive: true }); await mkdir(join(disk, 'lost+found')); }]]) {
  test(`confirming the right disk is refused on ${label}, and nothing is written or dropped`, async () => {
    const disk = await freshFolder(randomUUID()), targetId = addFolderTarget('Wrong disk', disk);
    await prepare(disk);
    const backupId = addBackup(targetId, { name: 'on-real-disk' }), before = await readdir(disk);
    const refused = await call(`/storage-targets/${targetId}/folder/confirm`, { method: 'POST', body: { confirm: true } }), text = await refused.text();
    assert.deepEqual([refused.status, JSON.parse(text).code, JSON.parse(text).error], [409, 'folder_empty', folder.FOLDER_EMPTY]);
    assert.ok(folder.FOLDER_EMPTY.includes('Remove the records only') && !text.includes(disk));
    await assert.rejects(folder.confirmFolder({ id: targetId, folder: disk, root: '/docknest' }), error => error.code === 'FOLDER_EMPTY');
    assert.deepEqual(await readdir(disk), before, 'no marker is written');
    assert.equal(await folder.folderState({ id: targetId, folder: disk, root: '/docknest' }), 'unmounted');
    db.prepare("INSERT INTO retention_operations VALUES(?,'pending',?)").run(backupId, at);
    await assert.rejects(finishDeletion(backupId), error => error.code === 'FOLDER_UNMOUNTED');
    assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='storage.folder_confirmed' AND target=?").get(targetId).n, 0);
  });
}

test('a folder whose recorded files hang is checked at most two files at a time, within one deadline', async () => {
  const disk = await freshFolder('hanging-files'), targetId = addFolderTarget('Hanging files', disk);
  await mkdir(join(disk, 'docknest', 'site'), { recursive: true });
  for (let index = 0; index < folder.folderReads.recordedChecks; index++) addBackup(targetId, { name: 'hanging-' + index });
  let started = 0;
  const hangFiles = value => { if (String(value).includes('hanging-')) { started++; return never(); } return stat(value); };
  await withReads({ timeoutMs: 50, stat: hangFiles }, async () => {
    assert.equal(await folder.folderState({ id: targetId, folder: disk, root: '/docknest' }), 'not_responding');
  });
  assert.equal(started, 2);
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(targetId);
});

test('an administrator can confirm a folder that two destinations share', async () => {
  const disk = await freshFolder('shared-disk'), firstId = randomUUID(), targetId = addFolderTarget('Second destination', disk, '/second');
  await writeFile(join(disk, folder.FOLDER_MARKER), firstId + '\n');
  addBackup(targetId, { name: 'second', rootPath: '/second/site' });
  assert.equal((await (await call('/storage-targets')).json()).targets.find(target => target.id === targetId).folderState, 'other_disk');
  const confirmed = await call(`/storage-targets/${targetId}/folder/confirm`, { method: 'POST', body: { confirm: true } });
  assert.deepEqual([confirmed.status, await confirmed.json()], [200, { folderState: 'ready' }]);
  assert.deepEqual(await owners(disk), [firstId, targetId]);
});

test('only an administrator who signed in recently can remove the records of files in a lost folder, after confirming', async () => {
  const other = await freshFolder('other-disk'), otherId = addFolderTarget('Other disk', other);
  await writeFile(join(other, folder.FOLDER_MARKER), otherId + '\n');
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

test('removing the records of a lost folder keeps a backup only when its whole chain stays available', async () => {
  const spare = await freshFolder('spare-disk'), spareId = addFolderTarget('Spare disk', spare), lostId = addFolderTarget('Lost chain disk', join(mounts, 'lost-chain-disk'));
  await writeFile(join(spare, folder.FOLDER_MARKER), spareId + '\n');
  const link = (backupId, parent, position) => db.prepare('INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,?,?,?,?)').run(backupId, parent ? 'incremental' : 'full', 'chain-' + (parent ?? backupId), parent, position);
  const brokenFull = addBackup(lostId, { name: 'broken-full' }), brokenIncrement = addBackup(lostId, { name: 'broken-increment' });
  link(brokenFull, null, 0); link(brokenIncrement, brokenFull, 1); addCopy(brokenIncrement, spareId);
  const safeFull = addBackup(lostId, { name: 'safe-full' }), safeIncrement = addBackup(lostId, { name: 'safe-increment' });
  link(safeFull, null, 0); db.prepare('INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,?,?,?,?)').run(safeIncrement, 'incremental', 'chain-' + safeFull, safeFull, 1);
  addCopy(safeFull, spareId); addCopy(safeIncrement, spareId);
  const done = await call(`/storage-targets/${lostId}/lost-files/forget`, { method: 'POST', body: { confirm: true } });
  assert.equal(done.status, 200);
  assert.deepEqual(await done.json(), { backupsRemoved: 2, backupsKeptByCopy: 2, copiesRemoved: 0, recoveryKitsRemoved: 0 });
  for (const gone of [brokenFull, brokenIncrement]) assert.equal(db.prepare('SELECT 1 FROM backups WHERE id=?').get(gone), undefined);
  for (const kept of [safeFull, safeIncrement]) assert.ok(db.prepare('SELECT 1 FROM backup_main_removed WHERE backup_id=?').get(kept));
});

test('a storage check and a space limit on a missing, unmounted, other-disk or silent folder report could not run, never missing, and delete nothing', async () => {
  const check = await import('../src/storage-check/engine.js'), limits = await import('../src/storage-limit.js'), GiB = 1024 ** 3;
  const unmounted = await freshFolder('check-unmounted'), other = await freshFolder('check-other'), silent = await freshFolder('check-silent'), silentReal = await realpath(silent);
  for (const value of [unmounted, other, silent]) await mkdir(join(value, 'docknest', 'BACKUP'), { recursive: true });
  await writeFile(join(other, folder.FOLDER_MARKER), id() + '\n');
  const targets = { missing: addFolderTarget('Gone disk', join(mounts, 'check-gone')), unmounted: addFolderTarget('Unplugged disk', unmounted), other_disk: addFolderTarget('Swapped disk', other), not_responding: addFolderTarget('Silent disk', silent) };
  const ids = Object.values(targets), backups = ids.flatMap(targetId => [addBackup(targetId), addBackup(targetId)]);
  db.prepare(`UPDATE backups SET size=? WHERE id IN (${backups.map(() => '?').join(',')})`).run(2 * GiB, ...backups);
  const hang = value => String(value).startsWith(silentReal) ? never() : stat(value);
  await withReads({ timeoutMs: 30, stat: hang }, async () => {
    for (const [state, targetId] of Object.entries(targets)) assert.equal(await folder.folderState(storage.targetOptions(targetId)), state);
    const started = check.startRun('manual', 'test');
    db.prepare(`DELETE FROM storage_check_items WHERE run_id=? AND target_id NOT IN (${ids.map(() => '?').join(',')})`).run(started.id, ...ids);
    for (let item; (item = check.claimStorageCheckItem());) await check.executeStorageCheckItem(item);
    check.tickStorageCheck();
    assert.deepEqual([...new Set(db.prepare('SELECT state FROM storage_check_items WHERE run_id=?').all(started.id).map(row => row.state))], ['unreachable']);
    assert.deepEqual(ids.map(targetId => db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='storage_check.couldnt_run' AND target=? AND json_extract(detail,'$.runId')=?").get(targetId, started.id).n), [1, 1, 1, 1]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='backup.damaged' AND json_extract(detail,'$.runId')=?").get(started.id).n, 0);
    for (const targetId of ids) {
      db.prepare("INSERT INTO storage_target_limits(target_id,limit_bytes,state,updated_at) VALUES(?,?,'ok',?)").run(targetId, 3 * GiB, at);
      assert.equal(limits.planLimit(targetId).canBeMet, true);
      assert.deepEqual(await limits.enforceLimit(targetId), { state: 'unmet', reason: 'unreachable', removed: 0 });
      db.prepare('DELETE FROM storage_target_limits WHERE target_id=?').run(targetId);
    }
  });
  assert.deepEqual(backups.map(backupId => db.prepare('SELECT verified FROM backups WHERE id=?').get(backupId)?.verified), backups.map(() => 1), 'every backup is kept and still counts as verified');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM retention_operations WHERE backup_id IN (${backups.map(() => '?').join(',')})`).get(...backups).n, 0);
  assert.deepEqual(await readdir(join(unmounted, 'docknest', 'BACKUP')), [], 'nothing is written to the unmounted folder');
});
