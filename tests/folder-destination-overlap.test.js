import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, rename, symlink, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const root = await mkdtemp(join(tmpdir(), 'docknest-folder-overlap-')), mounts = await mkdtemp(join(tmpdir(), 'docknest-folder-overlap-mounts-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000', DOCKNEST_LOCAL_STORAGE: mounts });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const { config } = await import('../src/config.js');
const storage = await import('../src/storage.js');
const { COPY_ERRORS, retryCopy, copyPathProblem, copyFileHooks, recoverInterruptedCopies } = await import('../src/artifact-journal.js');
const { maintainCopies, executeCopy, copyHooks } = await import('../src/backup-copies.js');
const { sameLocation, copyPathFor, updateSiteStorage } = await import('../src/site-storage.js');
const { listenAllowed } = await import('./listen-allowed.js');
const server = await listenAllowed(app);
const base = `http://127.0.0.1:${server.address().port}/api`, at = new Date().toISOString();
copyHooks.capacity = async () => ({ unbounded: true });
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); await rm(mounts, { recursive: true, force: true }); });

const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, `admin-${user}@example.invalid`, 'fixture', 'fixture', '[]', at, 'admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const headers = { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'fixture-csrf' };
const post = (route, body = {}) => fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) }).then(async response => ({ status: response.status, body: await response.json() }));
const deleteCopies = targetId => post(`/storage-targets/${targetId}/copies/delete`, { includeLastPackages: true });
const exists = value => stat(value).then(() => true, () => false);

function addFolder(name, folder, rootValue = '/docknest') {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 'folder.invalid', 1, '', 'not-sftp', 'local', seal('{}'), rootValue, 0, 'connected', at);
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'folder',?)").run(targetId, JSON.stringify({ path: folder, sameDisk: false }));
  return targetId;
}
async function folderTarget(name) {
  const disk = join(mounts, randomUUID());
  await mkdir(disk, { recursive: true });
  const targetId = addFolder(name, disk), prefix = storage.targetPrefix(storage.targetOptions(targetId));
  await storage.makeDirectory(prefix + '/docknest/BACKUP/site');
  return { targetId, disk, prefix, file: name => join(disk, 'docknest', 'BACKUP', 'site', name) };
}
const serverId = id(), siteId = id(), serverRow = { id: serverId, name: 'server-a' }, siteRow = { id: siteId, name: 'Blog' };
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', 'server-a.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at);
db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'Blog', JSON.stringify({ containers: ['app'] }), at);
function backupRow(mainPath) {
  const jobId = id(), backupId = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, at, at, at);
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, at, mainPath(backupId), 6, 'a'.repeat(64), '{}', 0, 1, at);
  return backupId;
}
async function backupOn(main) {
  const backupId = backupRow(backupId => `${main.prefix}/docknest/BACKUP/site/${backupId}.enc`);
  await writeFile(main.file(backupId + '.enc'), 'backup');
  return backupId;
}
function copyOf(backupId, targetId, path, { status = 'verified', lastError = null, owned = status === 'verified', attempts = 0, damaged = false } = {}) {
  db.prepare('INSERT INTO backup_copies(backup_id,target_id,path,status,attempts,verified_at,last_error,file_owned,damaged_file,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, targetId, path, status, attempts, status === 'verified' || owned ? at : null, lastError, owned ? 1 : 0, damaged ? 1 : 0, at, at);
}
const copyRow = (backupId, targetId) => db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, targetId);
const copying = (backupId, targetId) => db.prepare("UPDATE backup_copies SET status='copying' WHERE backup_id=? AND target_id=?").run(backupId, targetId);
const job = backupId => ({ ...db.prepare('SELECT c.*,b.checksum,b.size,b.path AS source,b.site_id FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.backup_id=?').get(backupId) });
const jobOn = (backupId, targetId) => ({ ...copyRow(backupId, targetId), ...(({ checksum, size, path: source, site_id }) => ({ checksum, size, source, site_id }))(db.prepare('SELECT * FROM backups WHERE id=?').get(backupId)) });
async function readStored(file) { const parts = []; for await (const chunk of await storage.openRead(file)) parts.push(chunk); return Buffer.concat(parts).toString(); }
const verify = async file => (await readStored(file)) === 'backup' ? 'a'.repeat(64) : 'b'.repeat(64);

test('two folder destinations that reach the same disk folder never adopt or delete the main backup as a copy', async () => {
  const disk = join(mounts, 'shared-' + randomUUID());
  await mkdir(join(disk, 'docknest'), { recursive: true });
  const main = addFolder('Disk', disk, '/docknest'), inner = addFolder('Disk subfolder', join(disk, 'docknest'), '/');
  assert.equal(sameLocation(main, inner), true);
  assert.equal(sameLocation(inner, main), true);
  const mainPath = copyPathFor(main, serverRow, siteRow, 'backup_2026-12-21_00-00-00Z--overlap.tar.gz.enc'), copyPath = copyPathFor(inner, serverRow, siteRow, mainPath);
  await storage.makeDirectory(mainPath.slice(0, mainPath.lastIndexOf('/')));
  const output = await storage.openWrite(mainPath); await new Promise(done => output.end('backup', done));
  const backupId = backupRow(() => mainPath), physical = join(disk, 'docknest', 'BACKUP', ...mainPath.split('/BACKUP/')[1].split('/'));
  copyOf(backupId, inner, copyPath, { status: 'copying', owned: false });
  const result = await executeCopy(job(backupId), verify);
  assert.equal(result.reason, 'same_destination');
  assert.notEqual(copyRow(backupId, inner).status, 'verified');
  assert.equal(copyRow(backupId, inner).file_owned, 0);
  assert.equal(copyPathProblem({ backup_id: backupId, target_id: inner, path: copyPath }), 'main_path');
  assert.equal((await deleteCopies(inner)).status, 202);
  await maintainCopies();
  assert.equal(await readFile(physical, 'utf8'), 'backup', 'the main backup file is kept');
  assert.equal(copyRow(backupId, inner).status, 'deleted');
});

test('an existing copy record adopted through an overlapping folder is forgotten on delete and the main backup stays', async () => {
  const disk = join(mounts, 'old-' + randomUUID());
  await mkdir(join(disk, 'docknest'), { recursive: true });
  const main = addFolder('Old disk', disk, '/docknest'), inner = addFolder('Old subfolder', join(disk, 'docknest'), '/');
  const mainPath = copyPathFor(main, serverRow, siteRow, 'backup_2026-12-21_01-00-00Z--old.tar.gz.enc'), copyPath = copyPathFor(inner, serverRow, siteRow, mainPath);
  await storage.makeDirectory(mainPath.slice(0, mainPath.lastIndexOf('/')));
  const output = await storage.openWrite(mainPath); await new Promise(done => output.end('backup', done));
  const backupId = backupRow(() => mainPath), physical = join(disk, 'docknest', 'BACKUP', ...mainPath.split('/BACKUP/')[1].split('/'));
  copyOf(backupId, inner, copyPath);
  assert.equal((await deleteCopies(inner)).status, 202);
  assert.deepEqual(await maintainCopies(), { deleted: 0, forgotten: 1, deferred: 0, pending: 0 });
  assert.equal(await readFile(physical, 'utf8'), 'backup');
});

test('an app cannot use two overlapping folder destinations as main and copy, or as two copies', async () => {
  const disk = join(mounts, 'app-' + randomUUID());
  await mkdir(join(disk, 'docknest', 'inner'), { recursive: true });
  const other = join(mounts, 'other-' + randomUUID());
  await mkdir(other, { recursive: true });
  const outer = addFolder('Outer', disk, '/'), nested = addFolder('Nested', join(disk, 'docknest'), '/inner'), separate = addFolder('Separate', other), sibling = addFolder('Sibling', disk, '/docknest-two');
  assert.equal(sameLocation(outer, nested), true);
  assert.equal(sameLocation(outer, sibling), true);
  assert.equal(sameLocation(separate, nested), false);
  assert.equal(sameLocation(sibling, nested), false);
  assert.throws(() => updateSiteStorage(siteId, { mainTargetId: outer, copies: [{ targetId: nested }] }, user), error => error.code === 'copy_equals_main');
  assert.throws(() => updateSiteStorage(siteId, { mainTargetId: separate, copies: [{ targetId: outer }, { targetId: nested }] }, user), error => error.code === 'duplicate_copy');
  assert.deepEqual(updateSiteStorage(siteId, { mainTargetId: separate, copies: [{ targetId: nested }, { targetId: sibling }] }, user).copies.map(copy => copy.targetId), [nested, sibling]);
  updateSiteStorage(siteId, { mainTargetId: null, copies: [] }, user);
});

test('connecting a folder destination that overlaps another folder destination is refused with a plain reason', async () => {
  const disk = join(mounts, 'connect-' + randomUUID());
  await mkdir(join(disk, 'docknest'), { recursive: true });
  const first = await post('/storage-targets/local/connect', { name: 'USB disk', path: disk, root: 'docknest', acceptSameDisk: true });
  assert.equal(first.status, 201);
  for (const [path, folder] of [[join(disk, 'docknest'), ''], [disk, 'docknest/inner'], [disk, 'docknest'], [mounts, '']]) {
    const refused = await post('/storage-targets/local/connect', { name: 'Second', path, root: folder, acceptSameDisk: true });
    assert.equal(refused.status, 409, `${path} ${folder}`);
    assert.equal(refused.body.code, 'folder_overlap');
    assert.match(refused.body.error, /already uses this folder/);
  }
  const apart = await post('/storage-targets/local/connect', { name: 'Same disk, other folder', path: disk, root: 'other', acceptSameDisk: true });
  assert.equal(apart.status, 201);
});

test('a folder reached through a link to the main disk is caught by file identity: no adoption, no deletion', async () => {
  const main = await folderTarget('Linked main');
  const link = join(mounts, 'link-' + randomUUID());
  await symlink(main.disk, link, 'junction');
  const linked = addFolder('Linked copy', link), linkedPrefix = storage.targetPrefix(storage.targetOptions(linked));
  assert.equal(sameLocation(main.targetId, linked), false, 'the paths do not look alike');
  const adopted = await backupOn(main);
  copyOf(adopted, linked, `${linkedPrefix}/docknest/BACKUP/site/${adopted}.enc`, { status: 'copying', owned: false });
  const result = await executeCopy(jobOn(adopted, linked), verify);
  assert.equal(result.reason, 'same_destination');
  assert.equal(copyRow(adopted, linked).file_owned, 0);
  assert.equal(await readFile(main.file(adopted + '.enc'), 'utf8'), 'backup');
  const recorded = await backupOn(main);
  copyOf(recorded, linked, `${linkedPrefix}/docknest/BACKUP/site/${recorded}.enc`);
  assert.equal((await deleteCopies(linked)).status, 202);
  const outcome = await maintainCopies();
  assert.equal(outcome.forgotten, 2);
  assert.equal(outcome.pending, 0);
  assert.equal(await readFile(main.file(recorded + '.enc'), 'utf8'), 'backup', 'the main backup file is kept');
  assert.equal(copyRow(recorded, linked).status, 'deleted');
});

test('a copy record on a destination that shares the place of the configured storage is matched against main paths stored with the env prefix', async () => {
  const saved = { ...config.storage };
  Object.assign(config.storage, { mode: 'sftp', host: 'storage.example.invalid', port: 23, root: '/home/docknest' });
  try {
    const twin = id();
    db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(twin, 'Same box', 'storage.example.invalid', 23, 'backup', '0'.repeat(64), 'key', seal('synthetic'), '/home/docknest', 0, 'connected', at);
    const backupId = backupRow(backupId => `sftp:env:/home/docknest/BACKUP/site/${backupId}.enc`);
    assert.equal(copyPathProblem({ backup_id: backupId, target_id: twin, path: `sftp:${twin}:/home/docknest/BACKUP/site/${backupId}.enc` }), 'main_path');
    assert.equal(copyPathProblem({ backup_id: backupId, target_id: twin, path: `sftp:${twin}:/home/docknest/BACKUP/site/other.enc` }), null);
  } finally { Object.assign(config.storage, saved); }
});

test('a damaged copy DockNest wrote stays its own after a retry finds the destination unreachable, and the next retry replaces it', async () => {
  const main = await folderTarget('Main damaged'), spare = await folderTarget('Copy damaged');
  const backupId = await backupOn(main);
  copyOf(backupId, spare.targetId, `${spare.prefix}/docknest/BACKUP/site/${backupId}.enc`, { status: 'gave_up', lastError: COPY_ERRORS.damaged, owned: true, damaged: true });
  await writeFile(spare.file(backupId + '.enc'), 'bitrot');
  retryCopy(backupId, spare.targetId);
  await rename(spare.disk, spare.disk + '-away');
  copying(backupId, spare.targetId);
  const unreachable = await executeCopy(jobOn(backupId, spare.targetId), verify);
  await rename(spare.disk + '-away', spare.disk);
  assert.equal(unreachable.reason, 'unreachable');
  assert.equal(copyRow(backupId, spare.targetId).file_owned, 1, 'an unreachable destination does not change who owns the file');
  assert.equal(copyRow(backupId, spare.targetId).last_error, COPY_ERRORS.unreachable, 'the row says what went wrong this time');
  assert.equal(copyRow(backupId, spare.targetId).damaged_file, 1, 'and still remembers that the damaged file there is its own');
  copying(backupId, spare.targetId);
  const replaced = await executeCopy(jobOn(backupId, spare.targetId), verify);
  assert.equal(replaced.status, 'verified');
  assert.equal(await readFile(spare.file(backupId + '.enc'), 'utf8'), 'backup');
  assert.equal(copyRow(backupId, spare.targetId).file_owned, 1);
  assert.equal(copyRow(backupId, spare.targetId).damaged_file, 0);
});

test('removing a copy destination from an app removes the files DockNest wrote there and keeps files it did not write', async () => {
  const main = await folderTarget('Main removed'), spare = await folderTarget('Copy removed');
  updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: spare.targetId }] }, user);
  const damaged = await backupOn(main), partial = await backupOn(main), foreign = await backupOn(main), kept = await backupOn(main);
  const pathOf = backupId => `${spare.prefix}/docknest/BACKUP/site/${backupId}.enc`;
  copyOf(damaged, spare.targetId, pathOf(damaged), { status: 'gave_up', lastError: COPY_ERRORS.damaged, owned: true, damaged: true }); await writeFile(spare.file(damaged + '.enc'), 'bitrot');
  copyOf(partial, spare.targetId, pathOf(partial), { status: 'failed', lastError: COPY_ERRORS.unreachable, owned: false, attempts: 1 }); await writeFile(spare.file(partial + '.enc.partial'), 'half');
  copyOf(foreign, spare.targetId, pathOf(foreign), { status: 'failed', lastError: COPY_ERRORS.conflict, owned: false, attempts: 1 }); await writeFile(spare.file(foreign + '.enc'), 'someone else');
  copyOf(kept, spare.targetId, pathOf(kept)); await writeFile(spare.file(kept + '.enc'), 'backup');
  updateSiteStorage(siteId, { mainTargetId: null, copies: [] }, user);
  await maintainCopies();
  assert.equal(await exists(spare.file(damaged + '.enc')), false, 'the damaged copy DockNest wrote is removed');
  assert.equal(await exists(spare.file(partial + '.enc.partial')), false, 'the unfinished copy is removed');
  assert.equal(await exists(spare.file(foreign + '.enc')), true, 'a file DockNest did not write is kept');
  for (const backupId of [damaged, partial, foreign]) assert.equal(copyRow(backupId, spare.targetId).status, 'deleted');
  assert.equal(copyRow(kept, spare.targetId).status, 'verified', 'verified copies stay until retention removes them');
  assert.equal(await exists(spare.file(kept + '.enc')), true);
  for (const backupId of [damaged, partial, foreign, kept]) assert.equal(await readFile(main.file(backupId + '.enc'), 'utf8'), 'backup');
});

async function linkedPair(name) {
  const main = await folderTarget(name + ' main'), link = join(mounts, 'link-' + randomUUID());
  await symlink(main.disk, link, 'junction');
  const linked = addFolder(name + ' copy', link), linkedPrefix = storage.targetPrefix(storage.targetOptions(linked));
  await appendFile(join(main.disk, '.docknest-destination'), linked + '\n');
  return { main, linked, pathOn: backupId => `${linkedPrefix}/docknest/BACKUP/site/${backupId}.enc` };
}
async function withHooks(hooks, work) {
  const saved = { ...copyFileHooks };
  Object.assign(copyFileHooks, hooks);
  try { return await work(); } finally { Object.assign(copyFileHooks, saved); }
}
const forgotten = backupId => db.prepare("SELECT detail FROM audit_events WHERE action='retention.copy_record_forgotten' AND target=?").all(backupId).map(row => JSON.parse(row.detail).reason);

test('the same device and inode count as the same file even when size or change time read differently', async () => {
  const { main, linked, pathOn } = await linkedPair('Stale cache');
  const adopted = await backupOn(main), recorded = await backupOn(main);
  const stale = async file => { const attrs = await storage.statFile(file); return file.startsWith('folder:' + linked + ':') ? { ...attrs, dev: attrs.dev, ino: attrs.ino, size: attrs.size + 1, mtimeMs: attrs.mtimeMs + 60_000 } : attrs; };
  await withHooks({ stat: stale }, async () => {
    copyOf(adopted, linked, pathOn(adopted), { status: 'copying', owned: false });
    assert.equal((await executeCopy(jobOn(adopted, linked), verify)).reason, 'same_destination');
    copyOf(recorded, linked, pathOn(recorded));
    assert.equal((await deleteCopies(linked)).status, 202);
    assert.equal((await maintainCopies()).forgotten, 2);
  });
  assert.deepEqual(forgotten(recorded), ['main_path']);
  for (const backupId of [adopted, recorded]) assert.equal(await readFile(main.file(backupId + '.enc'), 'utf8'), 'backup');
});

test('a copy that is the main file under another name is renamed, found to take the main backup with it, put back and forgotten', async () => {
  const { main, linked, pathOn } = await linkedPair('Alias');
  const backupId = await backupOn(main);
  copyOf(backupId, linked, pathOn(backupId));
  const blind = async file => { const attrs = await storage.statFile(file); return file.startsWith('folder:' + linked + ':') ? { ...attrs, dev: attrs.dev, ino: attrs.ino + 1 } : attrs; };
  await withHooks({ stat: blind }, async () => {
    assert.equal((await deleteCopies(linked)).status, 202);
    assert.deepEqual(await maintainCopies(), { deleted: 0, forgotten: 1, deferred: 0, pending: 0 });
  });
  assert.equal(await readFile(main.file(backupId + '.enc'), 'utf8'), 'backup', 'the main backup is back under its own name');
  assert.equal(await exists(main.file(backupId + '.enc.deleting')), false);
  assert.equal(copyRow(backupId, linked).status, 'deleted');
  assert.deepEqual(forgotten(backupId), ['shared_file'], 'one audit with the reason');
});

test('a copy file that cannot be renamed for deletion is kept and retried later', async () => {
  const main = await folderTarget('Rename main'), spare = await folderTarget('Rename copy');
  const backupId = await backupOn(main);
  copyOf(backupId, spare.targetId, `${spare.prefix}/docknest/BACKUP/site/${backupId}.enc`); await writeFile(spare.file(backupId + '.enc'), 'backup');
  assert.equal((await deleteCopies(spare.targetId)).status, 202);
  const at = Date.now();
  await withHooks({ rename: async () => { throw Object.assign(new Error('rename refused'), { code: 'EIO' }); } }, async () => {
    assert.deepEqual(await maintainCopies(at), { deleted: 0, forgotten: 0, deferred: 0, pending: 1 });
  });
  assert.equal(await exists(spare.file(backupId + '.enc')), true, 'the copy file is kept');
  assert.equal(copyRow(backupId, spare.targetId).status, 'verified');
  assert.equal(copyRow(backupId, spare.targetId).delete_problem, 'remove_failed');
  assert.deepEqual(await maintainCopies(at + 16 * 60_000), { deleted: 1, forgotten: 0, deferred: 0, pending: 0 });
  assert.equal(await exists(spare.file(backupId + '.enc')), false);
  assert.equal(await exists(spare.file(backupId + '.enc.deleting')), false);
  assert.equal(await readFile(main.file(backupId + '.enc'), 'utf8'), 'backup');
});

test('a file left renamed for deletion by a crash is removed only while the main backup is still in place', async () => {
  const main = await folderTarget('Crash main'), spare = await folderTarget('Crash copy');
  const left = await backupOn(main), copying = await backupOn(main);
  copyOf(left, spare.targetId, `${spare.prefix}/docknest/BACKUP/site/${left}.enc`); await writeFile(spare.file(left + '.enc.deleting'), 'backup');
  db.prepare("UPDATE backup_copies SET delete_state='pending' WHERE backup_id=? AND target_id=?").run(left, spare.targetId);
  assert.deepEqual(await maintainCopies(), { deleted: 1, forgotten: 0, deferred: 0, pending: 0 });
  assert.equal(await exists(spare.file(left + '.enc.deleting')), false);
  assert.equal(copyRow(left, spare.targetId).status, 'deleted');
  copyOf(copying, spare.targetId, `${spare.prefix}/docknest/BACKUP/site/${copying}.enc`, { status: 'copying', owned: true, damaged: true }); await writeFile(spare.file(copying + '.enc.deleting'), 'bitrot');
  await recoverInterruptedCopies(verify);
  assert.equal(await exists(spare.file(copying + '.enc.deleting')), false, 'recovery removes the leftover of a replaced damaged copy');
  assert.equal(copyRow(copying, spare.targetId).status, 'pending');
  const { main: aliasMain, linked, pathOn } = await linkedPair('Crash alias');
  const alias = await backupOn(aliasMain);
  copyOf(alias, linked, pathOn(alias));
  await rename(aliasMain.file(alias + '.enc'), aliasMain.file(alias + '.enc.deleting'));
  db.prepare("UPDATE backup_copies SET delete_state='pending' WHERE backup_id=? AND target_id=?").run(alias, linked);
  assert.deepEqual(await maintainCopies(), { deleted: 0, forgotten: 1, deferred: 0, pending: 0 });
  assert.equal(await readFile(aliasMain.file(alias + '.enc'), 'utf8'), 'backup', 'a leftover whose main is missing is put back, never deleted');
  assert.equal(await exists(aliasMain.file(alias + '.enc.deleting')), false);
  assert.deepEqual(forgotten(alias), ['shared_file']);
});

test('S3 destinations whose endpoints differ only in scheme, trailing slash, default port, case or bucket host style are the same place', () => {
  const bucket = (name, endpoint, bucketName, root) => {
    const targetId = id();
    db.prepare('INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 's3.invalid', 443, '', 'not-sftp', 's3-access-key', seal('{}'), root, 0, 'connected', at);
    db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId, JSON.stringify({ endpoint, bucket: bucketName, region: 'us-east-1' }));
    return targetId;
  };
  const first = bucket('Bucket', 'https://s3.example.invalid', 'backups', '/docknest');
  for (const [endpoint, bucketName, root] of [['https://S3.Example.invalid/', 'Backups', 'docknest/'], ['s3.example.invalid:443', 'backups', '/docknest//inner'], ['https://backups.s3.example.invalid', 'backups', '/'], ['HTTPS://s3.example.invalid:443/', 'backups', '/docknest']]) {
    assert.equal(sameLocation(first, bucket('Twin', endpoint, bucketName, root)), true, endpoint);
  }
  assert.equal(sameLocation(first, bucket('Other bucket', 'https://s3.example.invalid', 'archive', '/docknest')), false);
  assert.equal(sameLocation(first, bucket('Other port', 'https://s3.example.invalid:9000', 'backups', '/docknest')), false);
  assert.equal(sameLocation(first, bucket('Other prefix', 'https://s3.example.invalid', 'backups', '/docknest-two')), false);
});
