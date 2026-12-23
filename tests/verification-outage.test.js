import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, rename, readFile, copyFile } from 'node:fs/promises';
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
const { latestTestableBackup } = await import('../src/restore-tests/engine.js');
const { folderReads } = await import('../src/storage/folder.js');
const s3 = await startS3Fixture({ bucket: 'docknest-outage' }), sftp = await startSftpFixture();
after(async () => { await s3.close(); await sftp.close?.(); db.close(); await rm(root, { recursive: true, force: true }); });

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
  assert.deepEqual([good, gone, resized].map(reviews), [0, 1, 1]);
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
    const job = engine.enqueueBackup(app.siteId, 'fixture');
    item = repair.claimVerificationRepair(Date.now() + 3600_000);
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
