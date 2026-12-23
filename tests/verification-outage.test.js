import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, rename as renameOnce, readFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { startS3Fixture } from './s3-fixture.js';
import { startSftpFixture } from './sftp-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-outage-')), mounts = join(root, 'mounts'), drive = join(root, 'drive');
for (const folder of [mounts, drive, join(drive, 'store')]) await mkdir(folder);
await copyFile(new URL('./fake-rclone.js', import.meta.url), join(drive, 'rclone.js'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'unconfigured', MASTER_KEY_FILE: join(root, 'master.key'), NODE_ENV: 'test', DOCKNEST_LOCAL_STORAGE: mounts, DOCKNEST_RCLONE_BIN: join(drive, 'rclone.js') });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { db } = await import('../src/db.js');
const { seal } = await import('../src/crypto.js');
const engine = await import('../src/engine.js');
const journal = await import('../src/artifact-journal.js');
const storage = await import('../src/storage.js');
const { backupFilename } = await import('../src/backup-layout.js');
const { siteMainStorage } = await import('../src/site-storage.js');
const { recordVerification, backupVerification } = await import('../src/recovery-evidence.js');
const restoreTests = await import('../src/restore-tests/engine.js'), { latestTestableBackup } = restoreTests;
const { folderReads } = await import('../src/storage/folder.js');
const { sftpTimes } = await import('../src/sftp-session.js');
const check = await import('../src/storage-check/engine.js');
const { storageCheckView } = await import('../src/storage-check/views.js');
const { runWorkerLoop } = await import('../src/worker-loop.js');
const { destinationUsage, maintainCopies, onlyPackageBackups, requestDestinationCopyDeletion } = await import('../src/backup-copies.js');
const { planLimit } = await import('../src/storage-limit.js');
const s3 = await startS3Fixture({ bucket: 'docknest-outage' }), sftp = await startSftpFixture();
after(async () => { await s3.close(); await sftp.close?.(); db.close(); await rm(root, { recursive: true, force: true }); });

async function rename(from, to, tries = 40) {
  for (;;) try { return await renameOnce(from, to); } catch (error) { if (!['EPERM', 'EBUSY'].includes(error.code) || !--tries) throw error; await new Promise(done => setTimeout(done, 50)); }
}
const METHOD = 'startup published package existence and size check unavailable or failed';
const stamp = () => new Date().toISOString();
function target({ host = 'local', port = 443, username = '', hostKey = '', authType, credential = '{}', mode, settings }) {
  const targetId = randomUUID();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, 'fixture ' + targetId, host, port, username, hostKey, authType, seal(credential), '/docknest', 0, 'connected', stamp(), stamp());
  if (mode) db.prepare('INSERT INTO storage_target_settings VALUES(?,?,?)').run(targetId, mode, JSON.stringify(settings));
  return targetId;
}
async function folderTarget(name) {
  const disk = join(mounts, name);
  await mkdir(disk);
  return { disk, id: target({ authType: 'local', mode: 'folder', settings: { path: disk, sameDisk: false } }) };
}
const s3Target = () => { const url = new URL(s3.options.endpoint); return target({ host: url.hostname, port: Number(url.port), username: s3.options.bucket, authType: 's3-access-key', credential: JSON.stringify(s3.credentials), mode: 's3', settings: { endpoint: s3.options.endpoint, region: s3.options.region, bucket: s3.options.bucket, pathStyle: true, objectLock: null } }); };
const sftpTarget = () => target({ host: sftp.options.host, port: sftp.options.port, username: sftp.options.username, hostKey: sftp.options.hostKey, authType: 'password', credential: sftp.options.password });
const driveTarget = (settings = {}) => target({ host: 'rclone.invalid', port: 1, hostKey: 'not-sftp', authType: 'rclone', credential: JSON.stringify({ token: { access_token: 'fixture-access-token-0001', token_type: 'Bearer', refresh_token: 'fixture-refresh-token-0001' } }), mode: 'rclone', settings: { backend: 'drive', ...settings } });

function site(targetId, retention = 2) {
  const serverId = randomUUID(), siteId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server', 'server.example.invalid', 22, 'root', 'fixture', '0'.repeat(64), stamp());
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, 'app', '{}', stamp());
  db.prepare("INSERT INTO policies VALUES(?,0,'0 2 * * *','UTC',?,NULL)").run(siteId, retention);
  db.prepare("INSERT INTO settings(key,value) VALUES('backup_storage_target',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(targetId);
  return { siteId, serverId, targetId };
}
let clock = Date.parse('2026-10-01T02:00:00Z');
async function publish({ siteId, serverId, targetId }, { chain = null } = {}) {
  clock += 3600_000;
  db.prepare("UPDATE settings SET value=? WHERE key='backup_storage_target'").run(targetId);
  const capturedAt = new Date(clock).toISOString(), backupId = randomUUID(), jobId = randomUUID();
  const directory = storage.backupDirectory({ id: serverId, name: 'server' }, { id: siteId, name: 'app' }, siteMainStorage(siteId));
  await storage.makeDirectory(directory);
  const published = storage.storageJoin(directory, backupFilename(backupId, new Date(capturedAt))), temporary = published + '.partial';
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','running','verifying',?)").run(jobId, siteId, capturedAt);
  await engine.encryptStream(Readable.from([randomBytes(4000)]), await storage.openWrite(temporary)); await storage.syncFile(temporary);
  journal.preparePublication({ backupId, jobId, siteId, temporary, published, manifest: { consistency: { status: 'declared' } }, capturedAt });
  journal.authenticatePublication(backupId, await engine.verifyEncrypted(temporary), (await storage.statFile(temporary)).size);
  await storage.renameFile(temporary, published);
  journal.finalizePublication(backupId);
  if (chain) {
    const parent = chain.parent ? { parentBackupId: chain.parent, parentSha256: db.prepare('SELECT checksum FROM backups WHERE id=?').get(chain.parent).checksum } : {};
    db.prepare("UPDATE backups SET manifest=json_set(manifest,'$.chain',json(?)) WHERE id=?").run(JSON.stringify({ id: chain.id, position: chain.position, ...parent }), backupId);
    db.prepare('INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,?,?,?,?)').run(backupId, chain.parent ? 'incremental' : 'full', chain.id, chain.parent ?? null, chain.position);
  }
  return backupId;
}
function forget({ siteId }) {
  db.prepare('DELETE FROM artifact_operations WHERE site_id=?').run(siteId);
  db.prepare('DELETE FROM backup_verifications WHERE backup_id IN (SELECT id FROM backups WHERE site_id=?)').run(siteId);
}
async function copyTo(backupId, targetId) {
  const file = `folder:${targetId}:${keyOf(backupId)}`, bytes = [];
  for await (const chunk of await storage.openRead(pathOf(backupId))) bytes.push(chunk);
  await storage.makeDirectory(file.slice(0, file.lastIndexOf('/')));
  const output = await storage.openWrite(file); await new Promise((done, fail) => output.on('error', fail).on('close', done).end(Buffer.concat(bytes)));
  db.prepare("INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,file_owned,created_at,updated_at) VALUES(?,?,?,'verified',?,1,?,?)").run(backupId, targetId, file, stamp(), stamp(), stamp());
  return file;
}
async function removeMain(backupId) {
  await storage.removeFile(pathOf(backupId));
  db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(backupId, pathOf(backupId), stamp());
}
const copyState = (backupId, targetId) => db.prepare('SELECT status,last_error,damaged_file FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, targetId);
async function spoil(file) { const bytes = await readFile(file); bytes[200] ^= 1; await writeFile(file, bytes); }
const attention = () => storageCheckView({ admin: true }).attention;
async function scrub(backupId) {
  const { id } = engine.enqueueScrub(backupId, 'fixture');
  await engine.executeJob(engine.claimJob());
  return db.prepare('SELECT status,error,details FROM jobs WHERE id=?').get(id);
}
async function slowReads(work) {
  const poll = check.checkHooks.pollMs, real = folderReads.stat;
  check.checkHooks.pollMs = 5; folderReads.stat = async value => { await new Promise(done => setTimeout(done, 40)); return real(value); };
  try { return await work(); } finally { check.checkHooks.pollMs = poll; folderReads.stat = real; }
}
const cycle = () => journal.reconcileArtifacts(engine.verifyEncrypted, { checkCompleted: true });
const verified = ids => ids.map(backupId => db.prepare('SELECT verified FROM backups WHERE id=?').get(backupId)?.verified);
const failures = backupId => db.prepare("SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=? AND kind='integrity' AND status='failed'").get(backupId).n;
const reviews = backupId => db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='publication.completed_package_review_required' AND target=?").get(backupId).n;
const pathOf = backupId => db.prepare('SELECT path FROM backups WHERE id=?').get(backupId).path;
const keyOf = backupId => pathOf(backupId).split(':').slice(2).join(':');
const diskFile = (disk, backupId) => join(disk, ...keyOf(backupId).split('/').filter(Boolean));
function clearedByOldRelease(...ids) {
  for (const backupId of ids) for (let round = 0; round < 3; round++) {
    db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(backupId);
    recordVerification(backupId, 'integrity', { status: 'failed', method: METHOD });
  }
}

test('a disk that is away for a while leaves its good backups verified and writes no failed evidence', async () => {
  const { disk, id } = await folderTarget('usb'), app = site(id), ids = [await publish(app), await publish(app), await publish(app)];
  await rename(disk, disk + '-away');
  for (let round = 0; round < 3; round++) assert.equal((await cycle()).pending, 3, 'an update still waits while the packages cannot be confirmed');
  assert.deepEqual(verified(ids), [1, 1, 1]);
  assert.deepEqual(ids.map(failures), [0, 0, 0]);
  assert.deepEqual(ids.map(reviews), [0, 0, 0]);
  await rename(disk + '-away', disk);
  assert.equal((await cycle()).pending, 0);
  assert.equal(latestTestableBackup(app.siteId).id, ids[2]);
  await engine.retain(app.siteId);
  assert.deepEqual(verified(ids), [undefined, 1, 1], 'retention still removes the oldest backup');
  await rm(disk, { recursive: true }); forget(app);
});

test('an unmounted disk whose empty mount folder is still there is an outage, even when that folder carries the DockNest marker', async () => {
  const { disk, id } = await folderTarget('nas'), app = site(id), ids = [await publish(app), await publish(app)];
  await rename(disk, disk + '-away'); await mkdir(disk);
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'empty folder');
  await writeFile(join(disk, '.docknest-destination'), id + '\n');
  await mkdir(join(disk, 'docknest'));
  await assert.rejects(storage.statFile(pathOf(ids[0])), error => error.code === 'ENOENT');
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'marked empty folder');
  assert.deepEqual(ids.map(failures), [0, 0]);
  await rm(disk, { recursive: true }); await rename(disk + '-away', disk);
  assert.equal((await cycle()).pending, 0);
});

test('a missing or resized file on a reachable destination still fails, and is written down once', async () => {
  const { disk, id } = await folderTarget('reachable'), app = site(id), [good, gone, resized] = [await publish(app), await publish(app), await publish(app)];
  await rm(diskFile(disk, gone)); await writeFile(diskFile(disk, resized), 'truncated');
  for (let round = 0; round < 3; round++) assert.equal((await cycle()).pending, 2);
  assert.deepEqual(verified([good, gone, resized]), [1, 0, 0]);
  assert.deepEqual([good, gone, resized].map(failures), [0, 1, 1]);
  assert.deepEqual([[good, gone, resized].map(reviews), damage(resized)], [[0, 1, 0], ['damaged main']]);
  assert.equal(backupVerification(gone).integrity.status, 'failed');
  forget(app);
});

test('a disk that drops out between the check and its confirmation proves nothing', async () => {
  const { disk, id } = await folderTarget('flapping'), app = site(id), [first, second] = [await publish(app), await publish(app)];
  const real = folderReads.stat;
  let seen = 0;
  folderReads.stat = async value => {
    if (value === diskFile(disk, first) && ++seen === 1) return real(value);
    if ([first, second].some(backupId => value === diskFile(disk, backupId))) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    return real(value);
  };
  try { await cycle(); } finally { folderReads.stat = real; }
  assert.deepEqual(verified([first, second]), [1, 1]);
});

test('SFTP: a lost connection and an empty mount are outages; one missing file next to others is a loss', async () => {
  const id = sftpTarget(), app = site(id), ids = [await publish(app), await publish(app)];
  db.prepare('UPDATE storage_targets SET port=1 WHERE id=?').run(id);
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'connection refused');
  db.prepare('UPDATE storage_targets SET port=? WHERE id=?').run(sftp.options.port, id);
  const kept = new Map(sftp.files); sftp.files.clear();
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'nothing mounted behind the SFTP folder');
  for (const [file, content] of kept) sftp.files.set(file, content);
  sftp.files.delete(keyOf(ids[0]));
  await cycle();
  assert.deepEqual(verified(ids), [0, 1]);
  forget(app);
});

test('S3: errors, refused access and a bucket without any DockNest backup are outages; one missing object is a loss', async () => {
  const id = s3Target(), app = site(id), ids = [await publish(app), await publish(app)];
  for (const status of [503, 403]) {
    s3.faults.status = { status };
    try { await cycle(); } finally { s3.faults.status = null; }
    assert.deepEqual(verified(ids), [1, 1], String(status));
  }
  const kept = new Map(s3.objects); s3.objects.clear();
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'empty bucket');
  for (const [key, object] of kept) s3.objects.set(key, object);
  s3.objects.delete([...s3.objects.keys()].find(key => key.includes(ids[0].slice(0, 8)) || pathOf(ids[0]).endsWith(key.split('/').at(-1))));
  await cycle();
  assert.deepEqual(verified(ids), [0, 1]);
  forget(app);
});

test('cloud drive: a network error and files hidden by a new Google app are not losses; one missing file is', async () => {
  const id = driveTarget(), app = site(id), ids = [await publish(app), await publish(app)], control = join(drive, 'control.json');
  await writeFile(control, JSON.stringify({ fail: [{ cmd: 'lsjson', stderr: 'dial tcp: i/o timeout' }] }));
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'network');
  await writeFile(control, '{}');
  await rm(join(drive, 'store', ...keyOf(ids[0]).split('/').filter(Boolean)));
  const settings = db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(id).settings;
  db.prepare('UPDATE storage_target_settings SET settings=? WHERE target_id=?').run(JSON.stringify({ ...JSON.parse(settings), clientChangedAt: '2099-01-01T00:00:00.000Z' }), id);
  await cycle();
  assert.deepEqual(verified(ids), [1, 1], 'hidden by a client change');
  db.prepare('UPDATE storage_target_settings SET settings=? WHERE target_id=?').run(settings, id);
  await cycle();
  assert.deepEqual(verified(ids), [0, 1]);
  forget(app);
});

const repair = await import('../src/storage-check/repair.js').catch(() => ({ claimVerificationRepair: () => null }));
const restarted = () => import('../src/storage-check/repair.js?restart=' + randomUUID());
async function repairAll(at) {
  const states = [];
  for (let item; (item = repair.claimVerificationRepair(at)); ) states.push([item.id, (await repair.executeVerificationRepair(item)).state]);
  return states;
}

test('backups an older release cleared after an outage are authenticated and become usable again, newest first and only once', async () => {
  const { id } = await folderTarget('healed'), app = site(id), ids = [await publish(app), await publish(app), await publish(app)];
  clearedByOldRelease(...ids);
  assert.equal(latestTestableBackup(app.siteId), null);
  assert.deepEqual(await repairAll(), [[ids[2], 'passed'], [ids[1], 'passed'], [ids[0], 'passed']]);
  assert.deepEqual(verified(ids), [1, 1, 1]);
  assert.equal(latestTestableBackup(app.siteId).id, ids[2]);
  assert.equal(backupVerification(ids[0]).integrity.status, 'passed');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='backup.verification_restored' AND target=?").get(ids[0]).n, 1);
  assert.deepEqual(await repairAll(Date.now() + 86_400_000 * 30), [], 'nothing is left to repair');
  await engine.retain(app.siteId);
  assert.deepEqual(verified(ids), [undefined, 1, 1], 'retention works again');
});

test('a repaired flag needs an authentic file: a changed file is recorded as failed and never read again', async () => {
  const { disk, id } = await folderTarget('tampered'), app = site(id), backupId = await publish(app), file = diskFile(disk, backupId);
  const bytes = await readFile(file); bytes[200] ^= 1; await writeFile(file, bytes);
  clearedByOldRelease(backupId);
  assert.deepEqual(await repairAll(), [[backupId, 'damaged']]);
  assert.deepEqual(verified([backupId]), [0]);
  assert.notEqual(backupVerification(backupId).integrity.method, METHOD);
  assert.deepEqual(await repairAll(Date.now() + 86_400_000 * 30), []);
});

test('a backup that failed a real verification is never repaired, whether that came before or after the outage', async () => {
  const { id } = await folderTarget('failed'), app = site(id), [before, later, reverified] = [await publish(app), await publish(app), await publish(app)];
  const failed = backupId => { db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(backupId); recordVerification(backupId, 'integrity', { status: 'failed', method: 'full package authentication unavailable or failed' }); };
  failed(before); clearedByOldRelease(before);
  clearedByOldRelease(later); failed(later);
  failed(reverified); recordVerification(reverified, 'integrity', { status: 'passed', method: 'full AES-256-GCM authentication and SHA256' }); clearedByOldRelease(reverified);
  await repairAll(); await repairAll(Date.now() + 86_400_000 * 30);
  assert.deepEqual(verified([before, later, reverified]), [0, 0, 1]);
  forget(app);
});

test('an incremental backup is repaired only after the backups it builds on', async () => {
  const { disk, id } = await folderTarget('chain'), app = site(id), chain = randomUUID();
  const base = await publish(app, { chain: { id: chain, position: 0 } }), middle = await publish(app, { chain: { id: chain, position: 1, parent: base } }), tip = await publish(app, { chain: { id: chain, position: 2, parent: middle } });
  clearedByOldRelease(base, middle, tip);
  const away = diskFile(disk, base) + '.away';
  await rename(diskFile(disk, base), away);
  assert.deepEqual(await repairAll(), [[base, 'missing']]);
  assert.deepEqual(verified([base, middle, tip]), [0, 0, 0]);
  await rename(away, diskFile(disk, base));
  assert.deepEqual(await repairAll(), [], 'a failed attempt waits before the next one');
  assert.deepEqual(await repairAll(Date.now() + 3600_000), [[base, 'passed'], [middle, 'passed'], [tip, 'passed']]);
  assert.deepEqual(verified([base, middle, tip]), [1, 1, 1]);
});

test('attempts on storage that stays away get rarer, up to once a day', async () => {
  const { disk, id } = await folderTarget('long-outage'), app = site(id), backupId = await publish(app);
  clearedByOldRelease(backupId); await rename(disk, disk + '-away');
  let attempts = 0;
  const start = Date.now() + 86_400_000 * 100;
  for (let at = start; at < start + 86_400_000 * 10; at += 300_000) attempts += (await repairAll(at)).length;
  assert.ok(attempts >= 10 && attempts <= 20, `${attempts} attempts in ten days`);
  await rename(disk + '-away', disk);
  assert.deepEqual(await repairAll(start + 86_400_000 * 12), [[backupId, 'passed']]);
});

test('reading a package stops at once when a job is waiting or DockNest stops, and the flag stays off', async () => {
  const { id } = await folderTarget('yielding'), app = site(id), backupId = await publish(app);
  const { checkHooks } = await import('../src/storage-check/engine.js');
  const poll = checkHooks.pollMs, real = folderReads.stat;
  checkHooks.pollMs = 5; folderReads.stat = async value => { await new Promise(done => setTimeout(done, 40)); return real(value); };
  try {
    clearedByOldRelease(backupId);
    let item = repair.claimVerificationRepair();
    assert.equal((await repair.executeVerificationRepair(item, { active: () => false })).state, 'pending');
    item = repair.claimVerificationRepair(Date.now() + 3600_000);
    const job = engine.enqueueBackup(app.siteId, 'fixture');
    assert.equal(repair.claimVerificationRepair(Date.now() + 86_400_000), null, 'no read starts while a job waits');
    assert.equal((await repair.executeVerificationRepair(item)).state, 'pending');
    assert.deepEqual(verified([backupId]), [0]);
    db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id);
  } finally { checkHooks.pollMs = poll; folderReads.stat = real; }
  assert.deepEqual(await repairAll(Date.now() + 86_400_000 * 2), [[backupId, 'passed']]);
});

test('no package is read for repair during a deployment hold', async () => {
  const { id } = await folderTarget('held'), app = site(id), backupId = await publish(app);
  clearedByOldRelease(backupId);
  db.prepare("INSERT INTO settings(key,value) VALUES('deployment_hold','true')").run();
  assert.equal(repair.claimVerificationRepair(), null);
  db.prepare("DELETE FROM settings WHERE key='deployment_hold'").run();
  assert.deepEqual(await repairAll(), [[backupId, 'passed']]);
});

test('a backup or a self backup that becomes due during a repair stops the read, in the real worker loop', async () => {
  const { id } = await folderTarget('scheduled'), app = site(id), backupId = await publish(app);
  clearedByOldRelease(backupId);
  await slowReads(async () => {
    const seen = []; let rounds = 0, reading = false;
    await runWorkerLoop({
      active: () => rounds < 400, maintain: async () => {}, tick: () => { if (reading && !seen.includes('due')) { seen.push('due'); db.prepare('UPDATE policies SET enabled=1,next_run=? WHERE site_id=?').run(new Date(Date.now() - 1000).toISOString(), app.siteId); engine.tickScheduler(new Date()); } },
      claimSelfBackup: () => null, claimJob: () => engine.claimJob(), executeJob: async job => { seen.push(job.type); db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(job.id); rounds = 400; },
      claimRepair: () => reading ? null : repair.claimVerificationRepair(), executeRepair: async item => { reading = true; seen.push((await repair.executeVerificationRepair(item)).state); },
      tickMs: 5, idle: () => { rounds++; return new Promise(done => setTimeout(done, 5)); },
    });
    assert.deepEqual(seen, ['due', 'pending', 'backup']);
    db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(app.siteId);
    db.prepare("INSERT INTO settings(key,value) VALUES('self_backup',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run('{}');
    const item = repair.claimVerificationRepair(Date.now() + 3600_000);
    db.prepare("INSERT INTO manager_backups(id,status,created_at) VALUES('kit','queued',?)").run(stamp());
    assert.equal((await repair.executeVerificationRepair(item)).state, 'pending', 'a self backup goes first');
    db.prepare("DELETE FROM manager_backups WHERE id='kit'").run(); db.prepare("DELETE FROM settings WHERE key='self_backup'").run();
  });
  forget(app);
});

for (const [name, fault] of [['drops the connection', 'cutAt'], ['stays connected but stops answering', 'stalled']]) test(`a storage server that ${name} during an automatic repair does not hold up the next backup, in the real worker loop`, async () => {
  const id = sftpTarget(), app = site(id), backupId = await publish(app), limit = sftpTimes.answerMs, seen = [];
  clearedByOldRelease(backupId); sftpTimes.answerMs = 300; sftp[fault].add('READ');
  let rounds = 0, job, timer;
  const loop = runWorkerLoop({
    active: () => rounds < 400, maintain: async () => {}, tick: () => {}, claimSelfBackup: () => null, claimJob: () => engine.claimJob(),
    executeJob: async claimed => { seen.push(claimed.id === job?.id); db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(claimed.id); rounds = 400; },
    claimRepair: () => seen.length ? null : repair.claimVerificationRepair(), executeRepair: async item => { setTimeout(() => { job = engine.enqueueBackup(app.siteId, 'fixture'); }, 100); seen.push((await repair.executeVerificationRepair(item)).state); },
    tickMs: 5, idle: () => { rounds++; return new Promise(done => setTimeout(done, 5)); },
  }).then(() => 'ended');
  try { assert.equal(await Promise.race([loop, new Promise(done => { timer = setTimeout(done, 10_000, 'still waiting'); })]), 'ended'); }
  finally { clearTimeout(timer); sftp[fault].clear(); sftpTimes.answerMs = limit; }
  assert.equal(seen.length, 2); assert.match(seen[0], /^(pending|unreachable)$/); assert.equal(seen[1], true);
  assert.deepEqual([verified([backupId]), failures(backupId)], [[0], 3], 'a lost connection is not damage');
  forget(app);
});

test('three interrupted reads end the automatic repair, also across restarts, and the Storage page asks for a check', async () => {
  const { id } = await folderTarget('interrupted'), app = site(id), [backupId, child] = [await publish(app), await publish(app)];
  db.prepare("INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,'incremental',?,?,1)").run(child, randomUUID(), backupId);
  clearedByOldRelease(backupId, child);
  const day = 86_400_000;
  await slowReads(async () => {
    for (let round = 1; round <= 3; round++) {
      assert.equal(attention().targets[id], undefined, 'no notice while DockNest still tries');
      const fresh = await restarted(), item = fresh.claimVerificationRepair(Date.now() + round * 2 * day);
      assert.equal(item?.id, backupId);
      assert.equal((await restarted()).claimVerificationRepair(Date.now() + round * 2 * day), null, 'the wait before the next attempt survives a restart');
      assert.equal((await fresh.executeVerificationRepair(item, { active: () => false })).state, 'pending');
    }
  });
  assert.equal((await restarted()).claimVerificationRepair(Date.now() + 90 * day), null);
  assert.equal(attention().targets[id].unverified, 2, 'the backup that builds on it is counted too');
  assert.equal(storageCheckView({}).attention, null, 'only administrators see it');
  forget(app);
});

test('storage that is away does not use up the three reads', async () => {
  const { disk, id } = await folderTarget('away-often'), app = site(id), backupId = await publish(app);
  clearedByOldRelease(backupId); await rename(disk, disk + '-away');
  for (let round = 0; round < 6; round++) await repairAll(Date.now() + round * 2 * 86_400_000);
  await rename(disk + '-away', disk);
  assert.deepEqual(await repairAll(Date.now() + 20 * 86_400_000), [[backupId, 'passed']]);
});

test('S3 and cloud drives are never downloaded by the repair; the notice and Check now verify them again', async () => {
  const bucket = s3Target(), app = site(bucket), ids = [await publish(app), await publish(app)], cloud = driveTarget(), other = site(cloud), onDrive = await publish(other);
  clearedByOldRelease(...ids, onDrive);
  s3.requests.length = 0;
  assert.deepEqual(await repairAll(Date.now() + 86_400_000 * 30), []);
  assert.equal(s3.requests.length, 0);
  const shown = attention();
  assert.deepEqual([shown.targets[bucket].unverified, shown.targets[cloud].unverified, shown.costs], [2, 1, true]);
  check.startRun('manual', 'fixture');
  for (let item; (item = check.claimStorageCheckItem());) await check.executeStorageCheckItem(item);
  check.tickStorageCheck();
  assert.deepEqual(verified([...ids, onDrive]), [1, 1, 1]);
  assert.equal(attention().targets[bucket], undefined);
  forget(app); forget(other);
});

test('with the main file removed, every verified copy is tried: a damaged copy is recorded and a good one verifies the backup', async () => {
  const main = await folderTarget('copies-main'), one = await folderTarget('copies-one'), two = await folderTarget('copies-two'), app = site(main.id);
  const base = await publish(app, { chain: { id: 'copies', position: 0 } }), child = await publish(app, { chain: { id: 'copies', position: 1, parent: base } });
  await copyTo(base, two.id); await copyTo(base, one.id); await removeMain(base);
  await spoil(diskFile(one.disk, base));
  clearedByOldRelease(base);
  assert.deepEqual(await repairAll(), [[base, 'passed']]);
  assert.deepEqual(verified([base, child]), [1, 1]);
  assert.deepEqual({ ...copyState(base, one.id) }, { status: 'gave_up', last_error: journal.COPY_ERRORS.damaged, damaged_file: 1 });
  assert.equal(copyState(base, two.id).status, 'verified');
  assert.equal(db.prepare("SELECT json_extract(detail,'$.role') AS role FROM audit_events WHERE action='backup.damaged' AND target=?").get(base).role, 'copy');
  await spoil(diskFile(two.disk, base)); clearedByOldRelease(base);
  assert.deepEqual(await repairAll(Date.now() + 86_400_000), [[base, 'damaged']]);
  assert.deepEqual(verified([base, child]), [0, 0], 'no copy is left, so the backup that builds on it fails too');
  forget(app);
});

test('a damaged main file with a verified copy elsewhere fails alone, not the backups that build on it', async () => {
  const main = await folderTarget('base-main'), away = await folderTarget('base-copy'), app = site(main.id);
  const base = await publish(app, { chain: { id: 'base', position: 0 } }), child = await publish(app, { chain: { id: 'base', position: 1, parent: base } });
  await copyTo(base, away.id); await spoil(diskFile(main.disk, base)); clearedByOldRelease(base);
  assert.deepEqual(await repairAll(), [[base, 'damaged']]);
  assert.deepEqual(verified([base, child]), [0, 1]);
  assert.equal(copyState(base, away.id).status, 'verified');
  forget(app);
});

test('Check now verifies a backup again from its copy when the main file was removed', async () => {
  const main = await folderTarget('check-main'), kept = await folderTarget('check-copy'), app = site(main.id), backupId = await publish(app);
  await copyTo(backupId, kept.id); await removeMain(backupId); clearedByOldRelease(backupId);
  check.startRun('manual', 'fixture');
  for (let item; (item = check.claimStorageCheckItem());) await check.executeStorageCheckItem(item);
  check.tickStorageCheck();
  assert.deepEqual(verified([backupId]), [1]);
  forget(app);
});

test('an integrity check while the storage is away fails without touching the backup; real damage and a lost file are recorded', async () => {
  const { disk, id } = await folderTarget('scrubbed'), app = site(id), [first, second] = [await publish(app), await publish(app)];
  await rename(disk, disk + '-away');
  const away = await scrub(first);
  assert.equal(away.status, 'failed');
  assert.equal(away.error, 'DockNest could not reach the storage of this backup, so it was not checked. Nothing was changed. Check the connection on the Storage page, then run the check again.');
  await mkdir(disk); await writeFile(join(disk, '.docknest-destination'), id + '\n'); await mkdir(join(disk, 'docknest'));
  assert.equal((await scrub(first)).error, away.error, 'an empty folder at the mount point');
  await rm(disk, { recursive: true }); await rename(disk + '-away', disk);
  assert.deepEqual([verified([first, second]), failures(first)], [[1, 1], 0]);
  assert.equal((await scrub(first)).status, 'completed');
  await spoil(diskFile(disk, first)); await rm(diskFile(disk, second));
  assert.match((await scrub(first)).error, /^Package integrity could not be verified/);
  assert.match((await scrub(second)).error, /^Package integrity could not be verified/);
  assert.deepEqual([verified([first, second]), failures(first), failures(second)], [[0, 0], 1, 1]);
  forget(app);
});

test('an integrity check of a chain changes nothing when the storage of its base is away', async () => {
  const near = await folderTarget('chain-near'), far = await folderTarget('chain-far'), app = site(far.id);
  const base = await publish(app, { chain: { id: 'far', position: 0 } });
  const child = await publish({ ...app, targetId: near.id }, { chain: { id: 'far', position: 1, parent: base } });
  await rename(far.disk, far.disk + '-away');
  assert.match((await scrub(child)).error, /^DockNest could not reach the storage/);
  assert.deepEqual([verified([base, child]), failures(base), failures(child)], [[1, 1], 0, 0]);
  await rename(far.disk + '-away', far.disk);
  forget(app);
});

test('when every backup on a reachable storage is missing, the Storage page and one alert say so and nothing is marked failed', async () => {
  const id = sftpTarget(), app = site(id), ids = [await publish(app), await publish(app)];
  const save = async () => db.prepare("INSERT INTO settings VALUES('artifact_reconciliation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(await cycle()));
  const told = () => db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='storage_check.couldnt_run' AND target=?").get(id).n;
  await save();
  assert.equal(attention().targets[id], undefined);
  const kept = new Map(sftp.files); sftp.files.clear();
  await save(); await save();
  assert.equal(attention().targets[id].gone, 2);
  assert.equal(told(), 1);
  db.prepare('UPDATE storage_targets SET port=1 WHERE id=?').run(id); await save();
  db.prepare('UPDATE storage_targets SET port=? WHERE id=?').run(sftp.options.port, id); await save();
  assert.equal(told(), 1, 'a lost connection in between does not repeat the alert');
  assert.deepEqual([verified(ids), ids.map(failures)], [[1, 1], [0, 0]]);
  for (const [file, content] of kept) sftp.files.set(file, content);
  await save();
  assert.equal(attention().targets[id], undefined);
  forget(app);
});

const plannable = async backupId => { try { await engine.uploadBackupTo({ id: 'srv' }, backupId, 'plan', { prepare: () => { throw new Error('ready'); } }); } catch (error) { return error.message === 'ready'; } return false; };
const damage = backupId => db.prepare("SELECT json_extract(detail,'$.code') AS code,json_extract(detail,'$.role') AS role FROM audit_events WHERE action='backup.damaged' AND target=? ORDER BY rowid").all(backupId).map(row => [row.code, row.role].filter(Boolean).join(' '));
async function chainWithCopy(name) {
  const main = await folderTarget(name + '-main'), away = await folderTarget(name + '-copy'), app = site(main.id);
  const base = await publish(app, { chain: { id: name, position: 0 } }), child = await publish(app, { chain: { id: name, position: 1, parent: base } }), tip = await publish(app, { chain: { id: name, position: 2, parent: child } });
  await copyTo(base, away.id); await spoil(diskFile(main.disk, base));
  return { main, away, app, base, child, tip };
}

test('a manual check of an incremental passes when the damaged base has a good copy, and restore agrees', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('scrub-child');
  const job = await scrub(child);
  assert.deepEqual([job.status, job.error], ['completed', null]);
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1]);
  assert.deepEqual([await plannable(child), await plannable(tip)], [true, true]);
  assert.deepEqual(damage(base), ['damaged main'], 'the damaged main file is reported');
  await scrub(child);
  assert.deepEqual([verified([base, child, tip]), damage(base)], [[0, 1, 1], ['damaged main']], 'a second check says nothing new');
  await spoil(diskFile(away.disk, base));
  assert.equal((await scrub(child)).status, 'failed');
  assert.deepEqual(verified([base, child, tip]), [0, 0, 0], 'no good file of the base is left');
  assert.equal(copyState(base, away.id).status, 'gave_up');
  assert.deepEqual([await plannable(child), await plannable(tip)], [false, false]);
  forget(app);
});

test('a manual check of a damaged base with a good copy fails the base alone; without a good copy the backups that build on it fail too', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('scrub-base');
  const job = await scrub(base);
  assert.deepEqual([job.status, job.error], ['failed', 'The main file of this backup is damaged. Its copy on another storage is good, and a restore uses that copy.']);
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1]);
  assert.equal(JSON.parse(job.details).chainBroken, undefined);
  assert.deepEqual([await plannable(base), await plannable(tip)], [true, true]);
  await spoil(diskFile(away.disk, base));
  assert.match((await scrub(base)).error, /^Package integrity could not be verified/);
  assert.deepEqual(verified([base, child, tip]), [0, 0, 0]);
  forget(app);
});

test('an incremental that was marked failed because of its base is verified again by Check now, a manual check and the repair once a good copy of the base exists', async () => {
  const { app, base, child, tip } = await chainWithCopy('dead-end');
  const mark = () => { journal.applyIntegrityOutcome({ failed: [{ id: base, method: 'full package authentication unavailable or failed' }], dependents: [tip, child], origin: 'the scrub of ' + base }); };
  mark();
  check.startRun('manual', 'fixture');
  for (let item; (item = check.claimStorageCheckItem());) await check.executeStorageCheckItem(item);
  check.tickStorageCheck();
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1], 'Check now');
  mark();
  assert.equal((await scrub(tip)).status, 'completed');
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1], 'manual check');
  clearedByOldRelease(child, tip);
  assert.deepEqual(await repairAll(), [[child, 'passed'], [tip, 'passed']]);
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1], 'repair');
  assert.equal(await plannable(tip), true);
  forget(app);
});

test('when the storage of the only copy is away, a manual check records the damaged main file and leaves the rest alone', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('copy-away');
  await rename(away.disk, away.disk + '-off');
  const job = await scrub(child);
  assert.deepEqual([job.status, job.error], ['failed', 'A file that this backup needs is damaged, and DockNest could not read another one. Check the storage destinations on the Storage page, then run the check again.']);
  assert.deepEqual([verified([base, child, tip]), failures(child), copyState(base, away.id).status], [[0, 1, 1], 0, 'verified']);
  await rename(away.disk + '-off', away.disk);
  assert.equal((await scrub(child)).status, 'completed');
  forget(app);
});

test('when the last good copy of a damaged base is removed, the backups that build on it are no longer shown as verified', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('copy-removed');
  await scrub(base);
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1]);
  db.prepare("UPDATE backup_copies SET delete_state='pending' WHERE backup_id=? AND target_id=?").run(base, away.id);
  await maintainCopies();
  assert.equal(copyState(base, away.id).status, 'deleted');
  assert.deepEqual([verified([base, child, tip]), await plannable(tip)], [[0, 0, 0], false]);
  assert.ok(damage(base).includes('chain_broken'));
  forget(app);
});

test('a space limit never removes the last good copy of a damaged base that other backups need', async () => {
  const { away, app, base } = await chainWithCopy('copy-limit'), newer = await publish(app);
  await copyTo(newer, away.id);
  const planned = () => planLimit(away.id, 1).units.flatMap(unit => unit.steps.map(step => step.backupId));
  assert.deepEqual(planned(), [base], 'a healthy base does not need its copy');
  await scrub(base);
  assert.deepEqual(planned(), []);
  forget(app);
});

test('a read error on one file of a reachable storage is named as such, not as storage that is away', async () => {
  const { disk, id } = await folderTarget('bad-sector'), app = site(id), [first, second] = [await publish(app), await publish(app)], real = folderReads.stat;
  folderReads.stat = async value => { if (value === diskFile(disk, first)) throw Object.assign(new Error('i/o error, read'), { code: 'EIO' }); return real(value); };
  let job;
  try { job = await scrub(first); } finally { folderReads.stat = real; }
  assert.deepEqual([job.status, job.error], ['failed', 'DockNest could not read a file of this backup, although its storage can be reached. The backup keeps its earlier result. The disk may have a problem: check it, then run the check again.']);
  assert.deepEqual([verified([first, second]), failures(first)], [[1, 1], 0]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='backup.scrub.unreadable' AND target=?").get(first).n, 1);
  forget(app);
});

test('a file with another size is damaged: recorded once with the normal alert, without a download, also on S3 and for backups an older release cleared', async () => {
  const bucket = s3Target(), app = site(bucket), [base, old] = [await publish(app, { chain: { id: 'sizes', position: 0 } }), await publish(app)];
  const next = await publish(app, { chain: { id: 'sizes', position: 1, parent: base } });
  clearedByOldRelease(old);
  for (const backupId of [base, old]) { const key = [...s3.objects.keys()].find(item => pathOf(backupId).endsWith(item.split('/').at(-1))), object = s3.objects.get(key); s3.objects.set(key, object.body ? { ...object, body: object.body.subarray(0, 100) } : object.subarray(0, 100)); }
  s3.requests.length = 0;
  for (let round = 0; round < 3; round++) await cycle();
  assert.equal(s3.requests.filter(request => request.method === 'GET' && pathOf(base).endsWith(String(request.path ?? request.url).split('?')[0].split('/').at(-1))).length, 0, 'nothing is downloaded');
  assert.deepEqual(verified([base, old, next]), [0, 0, 0]);
  assert.deepEqual([damage(base), damage(old)], [['damaged main', 'chain_broken'], ['damaged main']]);
  assert.notEqual(backupVerification(old).integrity.method, METHOD);
  assert.equal(attention().targets[bucket], undefined, 'a proven loss does not ask for another check');
  forget(app);
});

test('a resized copy that stands in for a removed main file is recorded on that copy, and a second copy keeps the backup', async () => {
  const main = await folderTarget('resized-main'), one = await folderTarget('resized-one'), two = await folderTarget('resized-two'), app = site(main.id), backupId = await publish(app);
  await copyTo(backupId, two.id); await copyTo(backupId, one.id); await removeMain(backupId);
  await writeFile(diskFile(one.disk, backupId), 'short');
  await cycle();
  assert.deepEqual([verified([backupId]), copyState(backupId, one.id).status, copyState(backupId, two.id).status], [[1], 'gave_up', 'verified']);
  await writeFile(diskFile(two.disk, backupId), 'short');
  await cycle();
  assert.deepEqual([verified([backupId]), copyState(backupId, two.id).status], [[0], 'gave_up']);
  assert.equal(attention().targets[main.id], undefined);
  forget(app);
});

test('a queued install that cannot start does not stop the repair; one that can start goes first', async () => {
  const { id } = await folderTarget('install-held'), app = site(id), backupId = await publish(app);
  clearedByOldRelease(backupId);
  const review = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','recovery_required','recovery_required',?)").run(review, app.siteId, stamp());
  db.prepare("INSERT INTO server_installs(id,server_id,package,status,stage,steps,actor,created_at) VALUES('held',?,'nginx','queued','queued','[]','fixture',?)").run(app.serverId, stamp());
  const claimed = repair.claimVerificationRepair();
  assert.equal(claimed?.id, backupId);
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(review);
  assert.equal(repair.claimVerificationRepair(Date.now() + 86_400_000), null, 'the install can start now');
  assert.equal(db.prepare("SELECT status FROM server_installs WHERE id='held'").get().status, 'queued', 'looking does not claim it');
  db.prepare("DELETE FROM server_installs WHERE id='held'").run();
  assert.equal((await repair.executeVerificationRepair(claimed)).state, 'passed');
  forget(app);
});

test('when a base is missing, the backups that build on it are not shown as verified either, and all of them recover when the file is back', async () => {
  const { disk, id } = await folderTarget('base-gone'), app = site(id);
  const base = await publish(app, { chain: { id: 'gone', position: 0 } }), child = await publish(app, { chain: { id: 'gone', position: 1, parent: base } }), other = await publish(app);
  await rename(diskFile(disk, base), diskFile(disk, base) + '.away');
  await cycle();
  assert.deepEqual([verified([base, child, other]), await plannable(child)], [[0, 0, 1], false]);
  await rename(diskFile(disk, base) + '.away', diskFile(disk, base));
  assert.deepEqual(await repairAll(), [[base, 'passed'], [child, 'passed']]);
  assert.equal(await plannable(child), true);
  forget(app);
});

const helperCalls = [];
restoreTests.testTransport.remote = async (_server, request) => {
  helperCalls.push(request.operation);
  if (request.operation === 'restore-test-check') return { ok: true, problems: [], facts: { nproc: 2 } };
  if (request.operation === 'restore-test-teardown') return { removed: true, counts: {}, keptImages: 0 };
  if (request.operation === 'restore-test-status') return { present: false };
  throw Object.assign(new Error('The fixture test server stops here.'), { remoteReported: true });
};
async function restoreTest(app, backupId) {
  const { id: testId } = restoreTests.createRestoreTest({ siteId: app.siteId, serverId: app.serverId, liveServer: true, backupId, actor: 'fixture' });
  for (let round = 0; round < 12; round++) {
    restoreTests.tickRestoreTests();
    const job = engine.claimJob();
    if (job) await engine.executeJob(job);
    const row = restoreTests.loadTest(testId);
    if (row.result && row.cleanup !== 'pending') return row;
  }
  throw new Error('the restore test did not end');
}
async function restoreJob(app, backupId, details = {}) {
  const restoreId = randomUUID(), jobId = randomUUID();
  db.prepare("INSERT INTO restores(id,backup_id,server_id,mode,plan,status,created_at) VALUES(?,?,?,'new-copy','{}','queued',?)").run(restoreId, backupId, app.serverId, stamp());
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'restore','queued','queued',?,?)").run(jobId, app.siteId, stamp(), JSON.stringify({ restoreId, backupId, targetServerId: app.serverId, ...details }));
  const { remote } = engine.transport, sent = [];
  engine.transport.remote = async (_server, request) => { sent.push(request.operation); throw new Error('nothing may be sent'); };
  try { await engine.executeJob(engine.claimJob()); } finally { engine.transport.remote = remote; }
  return { ...db.prepare('SELECT status,error FROM jobs WHERE id=?').get(jobId), restore: db.prepare('SELECT status FROM restores WHERE id=?').get(restoreId).status, sent };
}
async function checkNow() {
  check.startRun('manual', 'fixture');
  for (let item; (item = check.claimStorageCheckItem());) await check.executeStorageCheckItem(item);
  check.tickStorageCheck();
}

test('a restore test while the storage is away ends as couldn\'t run and leaves the backup verified; a file that was read and is wrong fails', async () => {
  const { disk, id } = await folderTarget('tested'), app = site(id), backupId = await publish(app);
  const away = async () => { const row = await restoreTest(app, backupId); return [row.result, row.failed_step, row.reason, verified([backupId]), failures(backupId)]; };
  const expected = ['couldnt_run', 'copy_backup', 'DockNest could not read this backup from its storage, so the test did not run. Check the storage destinations on the Storage page, then run the test again.', [1], 0];
  await rename(disk, disk + '-away');
  assert.deepEqual(await away(), expected, 'unmounted');
  await mkdir(disk); await writeFile(join(disk, '.docknest-destination'), id + '\n');
  assert.deepEqual(await away(), expected, 'an empty folder at the mount point');
  await rm(disk, { recursive: true }); await rename(disk + '-away', disk);
  assert.equal(latestTestableBackup(app.siteId).id, backupId);
  const other = await publish(app);
  await rename(diskFile(disk, backupId), diskFile(disk, backupId) + '.gone');
  assert.deepEqual(await away(), expected, 'a missing file was not read either; the package check judges it');
  await rename(diskFile(disk, backupId) + '.gone', diskFile(disk, backupId));
  await spoil(diskFile(disk, backupId));
  const bad = await restoreTest(app, backupId);
  assert.deepEqual([bad.result, bad.failed_step, verified([backupId, other]), failures(backupId)], ['failed', 'copy_backup', [0, 1], 1]);
  forget(app);
});

test('S3 errors and a lost SFTP connection during a restore test prove nothing either', async () => {
  const bucket = s3Target(), first = site(bucket), stored = await publish(first), box = sftpTarget(), second = site(box), kept = await publish(second);
  s3.faults.status = { status: 503 };
  try { assert.equal((await restoreTest(first, stored)).result, 'couldnt_run'); } finally { s3.faults.status = null; }
  db.prepare('UPDATE storage_targets SET port=1 WHERE id=?').run(box);
  try { assert.equal((await restoreTest(second, kept)).result, 'couldnt_run'); } finally { db.prepare('UPDATE storage_targets SET port=? WHERE id=?').run(sftp.options.port, box); }
  assert.deepEqual([verified([stored, kept]), failures(stored), failures(kept)], [[1, 1], 0, 0]);
  forget(first); forget(second);
});

test('a restore test of an incremental ends as couldn\'t run while the storage of its base is away', async () => {
  const near = await folderTarget('test-near'), far = await folderTarget('test-far'), app = site(far.id);
  const base = await publish(app, { chain: { id: 'test-far', position: 0 } });
  const child = await publish({ ...app, targetId: near.id }, { chain: { id: 'test-far', position: 1, parent: base } });
  await rename(far.disk, far.disk + '-away');
  const row = await restoreTest(app, child);
  assert.deepEqual([row.result, row.reason], ['couldnt_run', `DockNest could not read backup ${base}, which this backup builds on, from its storage, so the test did not run. Check the storage destinations on the Storage page, then run the test again.`]);
  assert.deepEqual([verified([base, child]), failures(base), failures(child)], [[1, 1], 0, 0]);
  await rename(far.disk + '-away', far.disk);
  forget(app);
});

test('a restore test that finds a damaged base marks the base and everything that builds on it, as a restore refuses them', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('tested-base');
  await rename(away.disk, away.disk + '-off');
  assert.equal((await restoreTest(app, child)).result, 'couldnt_run', 'its copy could not be read');
  assert.deepEqual([verified([base, child, tip]), copyState(base, away.id).status, damage(base)], [[0, 1, 1], 'verified', ['damaged main']]);
  await rename(away.disk + '-off', away.disk);
  await spoil(diskFile(away.disk, base));
  const row = await restoreTest(app, child);
  assert.deepEqual([row.result, row.failed_step], ['failed', 'copy_backup']);
  assert.match(row.reason, new RegExp(base));
  assert.deepEqual([verified([base, child, tip]), copyState(base, away.id).status], [[0, 0, 0], 'gave_up']);
  assert.deepEqual([await plannable(child), await plannable(tip)], [false, false]);
  db.prepare('UPDATE backups SET verified=1 WHERE id IN (?,?)').run(child, tip);
  assert.equal((await restoreTest(app, child)).result, 'failed');
  assert.deepEqual(verified([base, child, tip]), [0, 0, 0], 'also when the base was already known as damaged');
  forget(app);
});

test('a restore refuses while a file cannot be read, says so, and does not write that the backup failed', async () => {
  const { disk, id } = await folderTarget('restored'), app = site(id), backupId = await publish(app);
  await rename(disk, disk + '-away');
  const away = await restoreJob(app, backupId);
  assert.deepEqual([away.status, away.restore, away.sent], ['failed', 'failed', []]);
  assert.equal(away.error, 'DockNest could not read this backup from its storage. Check the storage destinations on the Storage page, then try again.');
  assert.deepEqual([verified([backupId]), failures(backupId), backupVerification(backupId).isolatedRestore.status], [[1], 0, 'not-tested']);
  await rename(disk + '-away', disk);
  await spoil(diskFile(disk, backupId));
  const bad = await restoreJob(app, backupId);
  assert.deepEqual([bad.status, bad.error, bad.sent], ['failed', 'Encrypted backup checksum differs from stored checksum', []]);
  assert.equal(backupVerification(backupId).isolatedRestore.status, 'failed');
  forget(app);
});

test('a restore of an incremental refuses on a damaged base whose copy is away, and names the storage, not damage', async () => {
  const { away, app, base, tip } = await chainWithCopy('restore-doubt');
  await rename(away.disk, away.disk + '-off');
  const job = await restoreJob(app, tip);
  assert.deepEqual([job.status, job.sent, job.error], ['failed', [], `DockNest could not read backup ${base}, which this backup builds on, from its storage. Check the storage destinations on the Storage page, then try again.`]);
  await rename(away.disk + '-off', away.disk);
  assert.equal(await plannable(tip), true);
  forget(app);
});

test('Check now: a base already known as damaged, its storage away now, and its only copy found damaged leaves nothing that builds on it verified', async () => {
  const main = await folderTarget('known-main'), near = await folderTarget('known-near'), away = await folderTarget('known-copy'), app = site(main.id);
  const base = await publish(app, { chain: { id: 'known', position: 0 } }), child = await publish({ ...app, targetId: near.id }, { chain: { id: 'known', position: 1, parent: base } });
  await copyTo(base, away.id); await spoil(diskFile(main.disk, base));
  await scrub(base);
  assert.deepEqual(verified([base, child]), [0, 1]);
  await rename(main.disk, main.disk + '-off'); await spoil(diskFile(away.disk, base));
  await checkNow();
  assert.deepEqual([copyState(base, away.id).status, verified([base, child]), await plannable(child)], ['gave_up', [0, 0], false]);
  assert.ok(damage(base).includes('chain_broken'));
  await rename(main.disk + '-off', main.disk);
  forget(app);
});

async function readingSizes(file, readings, work) {
  const real = folderReads.stat, sizes = [...readings];
  folderReads.stat = async value => {
    const attrs = await real(value);
    if (value !== file || !sizes.length) return attrs;
    const size = sizes.shift(); if (size === 'right') return attrs;
    if (size === 'error') throw Object.assign(new Error('i/o error'), { code: 'EIO' });
    return new Proxy(attrs, { get: (target, key) => key === 'size' ? size : typeof target[key] === 'function' ? target[key].bind(target) : target[key] });
  };
  try { return await work(); } finally { folderReads.stat = real; }
}
test('Check now: one wrong size reading proves nothing, for a main file and for a copy; the same wrong size twice is damage', async () => {
  const main = await folderTarget('check-sizes'), away = await folderTarget('check-sizes-copy'), app = site(main.id), backupId = await publish(app);
  await copyTo(backupId, away.id);
  const files = { main: diskFile(main.disk, backupId), copy: diskFile(away.disk, backupId) };
  const checked = role => db.prepare('SELECT state FROM storage_check_items WHERE backup_id=? AND role=? ORDER BY rowid DESC LIMIT 1').get(backupId, role).state;
  const state = () => [verified([backupId])[0], copyState(backupId, away.id).status, failures(backupId), damage(backupId)];
  for (const role of ['main', 'copy']) for (const [name, sizes] of [['right the second time', [0]], ['two different sizes', [0, 100]], ['no second reading', [0, 'error']]]) {
    await readingSizes(files[role], sizes, checkNow);
    assert.deepEqual([checked(role), state()], ['unreachable', [1, 'verified', 0, []]], role + ': ' + name);
  }
  await checkNow();
  assert.deepEqual([checked('main'), checked('copy')], ['passed', 'passed']);
  await readingSizes(files.copy, [100, 100], checkNow);
  assert.deepEqual([checked('copy'), state()], ['damaged', [1, 'gave_up', 0, ['damaged copy']]]);
  await readingSizes(files.main, [100, 100], checkNow);
  assert.deepEqual([checked('main'), state()], ['damaged', [0, 'gave_up', 1, ['damaged copy', 'damaged main']]]);
  forget(app);
});

test('an integrity check, a restore, a restore test and the storage check read a wrong size again before they call a file damaged', async () => {
  const { disk, id } = await folderTarget('inspected-sizes'), app = site(id), backupId = await publish(app), file = diskFile(disk, backupId);
  const good = () => [verified([backupId])[0], failures(backupId), damage(backupId), backupVerification(backupId).isolatedRestore.status];
  const unread = 'DockNest could not read this backup from its storage. Check the storage destinations on the Storage page, then try again.';
  for (const [name, sizes] of [['right the second time', [1000]], ['two different sizes', [1000, 100]], ['too small, then no answer', [0, 'error']]]) {
    const job = await readingSizes(file, sizes, () => scrub(backupId));
    assert.deepEqual([job.status, JSON.parse(job.details).unreadable, good()], ['failed', true, [1, 0, [], 'not-tested']], 'integrity check: ' + name);
    const restored = await readingSizes(file, sizes, () => restoreJob(app, backupId));
    assert.deepEqual([restored.error, restored.sent, good()], [unread, [], [1, 0, [], 'not-tested']], 'restore: ' + name);
    const tested = await readingSizes(file, sizes, () => restoreTest(app, backupId));
    assert.deepEqual([tested.result, good()], ['couldnt_run', [1, 0, [], 'not-tested']], 'restore test: ' + name);
    await readingSizes(file, ['right', ...sizes], checkNow);
    assert.deepEqual(good(), [1, 0, [], 'not-tested'], 'storage check: ' + name);
  }
  assert.equal((await scrub(backupId)).status, 'completed');
  const failed = await readingSizes(file, [1000, 1000], () => scrub(backupId));
  assert.deepEqual([failed.status, verified([backupId]), failures(backupId)], ['failed', [0], 1], 'the same wrong size twice is damage');
  forget(app);
});

test('one wrong size reading proves nothing; the same wrong size twice is damage', async () => {
  const { disk, id } = await folderTarget('sizes'), app = site(id), backupId = await publish(app);
  const cycleWith = async sizes => (await readingSizes(diskFile(disk, backupId), sizes, cycle)).pending;
  for (const [name, sizes] of [['right the second time', [0]], ['two different sizes', [0, 100]], ['no second reading', [0, 'error']]]) {
    assert.equal(await cycleWith(sizes), 1, name);
    assert.deepEqual([verified([backupId]), failures(backupId), damage(backupId)], [[1], 0, []], name);
  }
  assert.equal(await cycleWith([]), 0);
  assert.equal(await cycleWith([100, 100]), 1);
  assert.deepEqual([verified([backupId]), failures(backupId), damage(backupId)], [[0], 1, ['damaged main']]);
  forget(app);
});

test('a file size that is wrong and different at every reading asks for a check after two cycles in a row, and is never called damage', async () => {
  const { disk, id } = await folderTarget('odd-sizes'), app = site(id), backupId = await publish(app), file = diskFile(disk, backupId);
  const maintain = async (sizes = []) => { const result = await readingSizes(file, sizes, cycle); db.prepare("INSERT INTO settings(key,value) VALUES('artifact_reconciliation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ ...result, checkedAt: stamp() })); return attention()?.targets[id]; };
  try {
    assert.equal(await maintain([100, 200]), undefined, 'one odd cycle says nothing');
    assert.equal(await maintain(), undefined, 'a good cycle in between starts again');
    assert.equal(await maintain([100, 200]), undefined);
    assert.equal(await maintain([100]), undefined, 'a second reading that is right starts again too');
    await maintain([100, 200]);
    await rename(disk, disk + '-away'); await maintain(); await rename(disk + '-away', disk);
    const shown = { unverified: 1, gone: 0, odd: 1 }, { name, ...needed } = await maintain([300, 100]) ?? {};
    assert.deepEqual(needed, shown, 'a cycle without the storage in between does not start again');
    assert.deepEqual([verified([backupId]), failures(backupId), damage(backupId), reviews(backupId)], [[1], 0, [], 0]);
    const { name: again, ...still } = await maintain([100, 200]) ?? {}; assert.deepEqual(still, shown);
    await new Promise(done => setTimeout(done, 5)); assert.equal((await scrub(backupId)).status, 'completed');
    assert.equal(attention().targets[id], undefined, 'a check that passed ends the notice at once');
    assert.equal(await maintain(), undefined);
    await maintain([100, 200]); await maintain([100, 100]);
    assert.deepEqual([damage(backupId), attention().targets[id]], [['damaged main'], undefined], 'the same wrong size twice is still damage');
  } finally { db.prepare("DELETE FROM settings WHERE key='artifact_reconciliation'").run(); }
  forget(app);
});

test('removing the last good copy of a damaged base warns for the base and for every backup that builds on it', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('last-copy'), spare = await folderTarget('last-copy-spare');
  await copyTo(tip, away.id);
  assert.equal(onlyPackageBackups(away.id), 0, 'nothing is known as damaged yet');
  await scrub(base);
  assert.equal(onlyPackageBackups(away.id), 3);
  assert.throws(() => requestDestinationCopyDeletion(away.id, {}, 'fixture'), error => error.code === 'last_packages' && error.lastPackages === 3 && error.message === 'After these copies are deleted, 3 backups can no longer be restored: the main file they need is damaged or not verified. Confirm to continue.');
  assert.deepEqual([destinationUsage(away.id).onlyPackageBackups, destinationUsage(away.id).unrestorableBackups], [3, 3]);
  await copyTo(base, spare.id);
  assert.equal(onlyPackageBackups(away.id), 0, 'another good copy is left');
  assert.deepEqual(verified([base, child, tip]), [0, 1, 1]);
  forget(app);
});

test('the warning before copies are deleted says which backups are deleted and which can no longer be restored, and that is what happens', async () => {
  const { away, app, base, child, tip } = await chainWithCopy('last-both'), alone = await publish(app);
  await copyTo(alone, away.id); await removeMain(alone); await scrub(base);
  assert.throws(() => requestDestinationCopyDeletion(away.id, {}, 'fixture'), error => error.lastPackages === 4 && error.message === '1 backup exists only on this destination. Deleting these copies deletes it. After these copies are deleted, 3 backups can no longer be restored: the main file they need is damaged or not verified. Confirm to continue.');
  assert.deepEqual([destinationUsage(away.id).onlyPackageBackups, destinationUsage(away.id).unrestorableBackups], [4, 3]);
  requestDestinationCopyDeletion(away.id, { includeLastPackages: true }, 'fixture'); await maintainCopies();
  assert.deepEqual(verified([alone]), [undefined], 'the only file is gone, so the backup is gone');
  assert.deepEqual(verified([base, child, tip]).map(value => value !== undefined), [true, true, true], 'the others stay listed');
  assert.deepEqual([await plannable(base), await plannable(child), await plannable(tip)], [false, false, false], 'and cannot be restored');
  forget(app);
});

test('an integrity check says missing when the main file is missing, and damaged when it is damaged', async () => {
  const main = await folderTarget('gone-main'), away = await folderTarget('gone-copy'), app = site(main.id);
  const base = await publish(app, { chain: { id: 'gone-main', position: 0 } }), child = await publish(app, { chain: { id: 'gone-main', position: 1, parent: base } });
  await copyTo(base, away.id);
  await rm(diskFile(main.disk, base));
  await rename(away.disk, away.disk + '-off');
  assert.equal((await scrub(child)).error, 'A file that this backup needs is missing, and DockNest could not read another one. Check the storage destinations on the Storage page, then run the check again.');
  assert.match(backupVerification(base).integrity.method, /missing/);
  await rename(away.disk + '-off', away.disk);
  const job = await scrub(base);
  assert.deepEqual([job.status, job.error], ['failed', 'The main file of this backup is missing. Its copy on another storage is good, and a restore uses that copy.']);
  assert.match(backupVerification(base).integrity.method, /missing/);
  assert.deepEqual(verified([base, child]), [0, 1]);
  forget(app);
});

test('the Storage page answer stays quick with a hundred cleared backups and a long history, and follows new checks', () => {
  const bucket = s3Target(), app = site(bucket), ids = Array.from({ length: 100 }, () => randomUUID()), evidence = JSON.stringify({ status: 'failed', method: METHOD }), at = stamp();
  db.exec('BEGIN');
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES('history',?,'backup','completed','completed',?)").run(app.siteId, at);
  const history = db.prepare("INSERT INTO backup_verification_history(backup_id,kind,status,evidence,checked_at) VALUES(?,'integrity',?,?,?)");
  for (const [index, backupId] of ids.entries()) {
    db.prepare("INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,'history',?,?,1,'c','{}',0,0,?)").run(backupId, app.siteId, at, `s3:${bucket}:/docknest/${backupId}`, at);
    history.run(backupId, index % 2 ? 'failed' : 'passed', JSON.stringify({ status: index % 2 ? 'failed' : 'passed', method: 'full package authentication unavailable or failed' }), at);
    db.prepare("INSERT INTO backup_verifications(backup_id,kind,status,evidence,checked_at) VALUES(?,'integrity','failed',?,?)").run(backupId, evidence, at);
  }
  for (let round = 0; round < 2000; round++) for (const backupId of ids) history.run(backupId, 'failed', evidence, at);
  db.exec('COMMIT');
  const started = performance.now(), shown = attention(), took = performance.now() - started;
  assert.ok(took < 50, `${took} ms`);
  assert.equal(shown.targets[bucket].unverified, 50);
  recordVerification(ids[0], 'integrity', { status: 'failed', method: 'full package authentication unavailable or failed' });
  recordVerification(ids[0], 'integrity', { status: 'failed', method: METHOD });
  assert.equal(attention().targets[bucket].unverified, 49, 'a real failure since then is seen at once');
  forget(app);
});
