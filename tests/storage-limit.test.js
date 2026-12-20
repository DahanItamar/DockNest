import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { startS3Fixture } from './s3-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-storage-limit-'));
Object.assign(process.env, { DATA_DIR: root, BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
await import('../src/server.js');
const { db } = await import('../src/db.js');
const { seal } = await import('../src/crypto.js');
const engine = await import('../src/engine.js');
const journal = await import('../src/artifact-journal.js');
const copies = await import('../src/backup-copies.js');
const siteStorage = await import('../src/site-storage.js');
const storage = await import('../src/storage.js');
const limits = await import('../src/storage-limit.js');
const writeModes = await import('../src/storage/write-mode.js');
const { backupFilename } = await import('../src/backup-layout.js');
const GiB = 1024 ** 3;
const fixtures = [];
after(async () => { for (const fixture of fixtures) await fixture.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const stamp = () => new Date().toISOString();
async function bucket(name) {
  const fixture = await startS3Fixture({ bucket: 'docknest-' + name }); fixtures.push(fixture);
  const targetId = randomUUID(), url = new URL(fixture.options.endpoint);
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, url.hostname, Number(url.port), fixture.options.bucket, '', 's3-access-key', seal(JSON.stringify(fixture.credentials)), '/docknest', 0, 'connected', stamp(), stamp());
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId, JSON.stringify({ endpoint: fixture.options.endpoint, region: fixture.options.region, bucket: fixture.options.bucket, pathStyle: true, objectLock: null }));
  return { targetId, fixture };
}
function site(name, storageChoice) {
  const serverId = randomUUID(), siteId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-' + name, 'server.example.invalid', 22, 'root', 'fixture', '0'.repeat(64), stamp());
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, '{}', stamp());
  db.prepare("INSERT INTO policies VALUES(?,0,'0 2 * * *','UTC',30,NULL)").run(siteId);
  siteStorage.updateSiteStorage(siteId, storageChoice, 'test');
  return siteId;
}
let clock = Date.parse('2026-09-01T02:00:00Z');
async function publish(siteId, { chain = null } = {}) {
  clock += 3600_000;
  const capturedAt = new Date(clock).toISOString(), backupId = randomUUID(), jobId = randomUUID(), siteRow = db.prepare('SELECT * FROM sites WHERE id=?').get(siteId), server = db.prepare('SELECT id,name FROM servers WHERE id=?').get(siteRow.server_id);
  const directory = storage.backupDirectory(server, { id: siteId, name: siteRow.name }, siteStorage.siteMainStorage(siteId));
  await storage.makeDirectory(directory);
  const published = storage.storageJoin(directory, backupFilename(backupId, new Date(capturedAt))), temporary = published + '.partial';
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','completed',?)").run(jobId, siteId, capturedAt);
  await engine.encryptStream(Readable.from([randomBytes(2000)]), await storage.openWrite(temporary)); await storage.syncFile(temporary);
  journal.preparePublication({ backupId, jobId, siteId, temporary, published, manifest: { consistency: { status: 'declared' } }, capturedAt });
  journal.authenticatePublication(backupId, await engine.verifyEncrypted(temporary), (await storage.statFile(temporary)).size);
  await storage.renameFile(temporary, published);
  journal.finalizePublication(backupId);
  if (chain) db.prepare('INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,?,?,?,?)').run(backupId, chain.parent ? 'incremental' : 'full', chain.id, chain.parent ?? null, chain.position);
  return backupId;
}
async function runCopies() { for (let copy; (copy = journal.claimCopy());) await copies.executeCopy(copy, engine.verifyEncrypted); }
const inflate = (ids, gib = 1) => { for (const backupId of ids) db.prepare('UPDATE backups SET size=? WHERE id=?').run(gib * GiB, backupId); };
const setLimit = (targetId, bytes) => db.prepare("INSERT INTO storage_target_limits(target_id,limit_bytes,updated_at) VALUES(?,?,?) ON CONFLICT(target_id) DO UPDATE SET limit_bytes=excluded.limit_bytes,state='ok',reason=NULL").run(targetId, bytes, stamp());
const exists = backupId => Boolean(db.prepare('SELECT 1 FROM backups WHERE id=?').get(backupId));
const objectCount = fixture => [...fixture.objects.keys()].filter(key => key.endsWith('.enc')).length;
const audits = (action, targetId) => db.prepare('SELECT detail FROM audit_events WHERE action=? AND target=? ORDER BY created_at,id').all(action, targetId).map(row => JSON.parse(row.detail));

test('oldest first, never pinned or the newest backup of an app, and only as much as the limit needs', async () => {
  const { targetId, fixture } = await bucket('main-disk');
  const siteId = site('shop-db', { mainTargetId: targetId, copies: [] });
  const [oldest, pinned, middle, newer, newest] = [await publish(siteId), await publish(siteId), await publish(siteId), await publish(siteId), await publish(siteId)];
  inflate([oldest, pinned, middle, newer, newest]);
  db.prepare('UPDATE backups SET pinned=1 WHERE id=?').run(pinned);
  const preview = limits.planLimit(targetId, 3 * GiB);
  assert.equal(preview.usageBytes, 5 * GiB); assert.equal(preview.protectedBytes, 2 * GiB); assert.equal(preview.canBeMet, true);
  assert.deepEqual([preview.wouldDelete.backups, preview.wouldDelete.bytes], [2, 2 * GiB]); assert.match(preview.wouldDelete.token, /^[a-f0-9]{32}$/);
  assert.deepEqual(preview.units.map(unit => unit.steps[0].backupId), [oldest, middle]);
  assert.deepEqual([limits.planLimit(targetId, null).wouldDelete.backups, limits.planLimit(targetId, null).wouldDelete.bytes], [0, 0]);
  setLimit(targetId, 3 * GiB);
  const result = await limits.enforceLimit(targetId);
  assert.deepEqual(result, { state: 'ok', removed: 2 });
  assert.deepEqual([oldest, pinned, middle, newer, newest].map(exists), [false, true, false, true, true]);
  assert.equal(objectCount(fixture), 3);
  assert.equal(limits.limitRow(targetId).state, 'ok');
  assert.deepEqual(audits('storage.limit_pruned', targetId).map(detail => [detail.count, detail.bytes, detail.targetName]), [[2, 2 * GiB, 'main-disk']]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM retention_operations').get().n, 0);
});

test('a limit the newest and pinned backups already exceed deletes nothing and reports why, once', async () => {
  const { targetId, fixture } = await bucket('small-disk');
  const siteA = site('wiki', { mainTargetId: targetId, copies: [] }), siteB = site('crm', { mainTargetId: targetId, copies: [] });
  const a = await publish(siteA), b = await publish(siteB), c = await publish(siteB);
  inflate([a, b, c]);
  db.prepare('UPDATE backups SET pinned=1 WHERE id=?').run(b);
  const plan = limits.planLimit(targetId, GiB);
  assert.equal(plan.canBeMet, false); assert.equal(plan.protectedBytes, 3 * GiB);
  setLimit(targetId, GiB);
  assert.deepEqual(await limits.enforceLimit(targetId), { state: 'unmet', reason: 'protected', removed: 0 });
  await limits.enforceLimit(targetId);
  assert.deepEqual([a, b, c].map(exists), [true, true, true]); assert.equal(objectCount(fixture), 3);
  assert.deepEqual(audits('storage.limit_unmet', targetId).map(detail => detail.reason), ['protected'], 'one event, not one per pass');
  assert.equal(limits.limitView(targetId).percent, 300);
});

test('on the main destination only the main file goes when a verified copy exists elsewhere; a last package on a limited copy destination goes with its backup', async () => {
  const main = await bucket('primary'), offsite = await bucket('offsite');
  const siteId = site('media', { mainTargetId: main.targetId, copies: [{ targetId: offsite.targetId, retention: null }] });
  const first = await publish(siteId), second = await publish(siteId), third = await publish(siteId);
  await runCopies();
  inflate([first, second, third]);
  setLimit(main.targetId, 2 * GiB);
  assert.deepEqual(await limits.enforceLimit(main.targetId), { state: 'ok', removed: 1 });
  assert.equal(exists(first), true, 'the backup lives on through its copy');
  assert.equal(journal.mainRemoved(first), true);
  assert.equal(db.prepare('SELECT status FROM backup_copies WHERE backup_id=? AND target_id=?').get(first, offsite.targetId).status, 'verified');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_limit_operations').get().n, 0);
  assert.equal(engine.restoreSources({ ...db.prepare('SELECT * FROM backups WHERE id=?').get(first) }).find(source => source.role === 'copy').status, 'verified');
  setLimit(offsite.targetId, 2 * GiB);
  assert.deepEqual(await limits.enforceLimit(offsite.targetId), { state: 'ok', removed: 1 });
  assert.equal(exists(first), false, 'its last package was the oldest copy, so the old backup is removed as a whole');
  assert.deepEqual([second, third].map(exists), [true, true]);
});

test('copies on a limited copy destination go oldest first while the main package stays', async () => {
  const offsite = await bucket('copies-only');
  const siteId = site('notes', { mainTargetId: null, copies: [{ targetId: offsite.targetId, retention: null }] });
  const ids = [await publish(siteId), await publish(siteId), await publish(siteId)];
  await runCopies();
  inflate(ids);
  setLimit(offsite.targetId, GiB);
  assert.deepEqual(await limits.enforceLimit(offsite.targetId), { state: 'ok', removed: 2 });
  assert.deepEqual(ids.map(backupId => db.prepare('SELECT status FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, offsite.targetId).status), ['deleted', 'deleted', 'verified']);
  assert.deepEqual(ids.map(exists), [true, true, true]);
  assert.equal(objectCount(offsite.fixture), 1);
});

test('an incremental chain is one unit: removed newest to oldest only when every member may go', async () => {
  const { targetId } = await bucket('chains');
  const siteId = site('ledger', { mainTargetId: targetId, copies: [] }), chainId = randomUUID(), laterChain = randomUUID();
  const full = await publish(siteId, { chain: { id: chainId, position: 0 } }), one = await publish(siteId, { chain: { id: chainId, parent: full, position: 1 } });
  const nextFull = await publish(siteId, { chain: { id: laterChain, position: 0 } }), nextOne = await publish(siteId, { chain: { id: laterChain, parent: nextFull, position: 1 } });
  inflate([full, one, nextFull, nextOne]);
  const plan = limits.planLimit(targetId, 2 * GiB);
  assert.equal(plan.units.length, 1); assert.deepEqual(plan.units[0].steps.map(step => step.backupId), [one, full]);
  assert.equal(plan.protectedBytes, 2 * GiB, 'the chain holding the newest backup is protected as a whole');
  setLimit(targetId, 2 * GiB);
  assert.deepEqual(await limits.enforceLimit(targetId), { state: 'ok', removed: 2 });
  assert.deepEqual([full, one, nextFull, nextOne].map(exists), [false, false, true, true]);
});

test('an unreachable destination or a step another deletion already owns deletes nothing it does not own', async () => {
  const { targetId, fixture } = await bucket('flaky');
  const siteId = site('queue', { mainTargetId: targetId, copies: [] });
  const ids = [await publish(siteId), await publish(siteId), await publish(siteId)];
  inflate(ids);
  setLimit(targetId, GiB);
  fixture.faults.status = { status: 503, code: 'ServiceUnavailable' };
  try { assert.deepEqual(await limits.enforceLimit(targetId), { state: 'unmet', reason: 'unreachable', removed: 0 }); }
  finally { fixture.faults.status = null; }
  assert.deepEqual(ids.map(exists), [true, true, true]);
  assert.deepEqual(audits('storage.limit_unmet', targetId).map(detail => detail.reason), ['unreachable']);
  db.prepare("INSERT INTO retention_operations VALUES(?,'pending',?)").run(ids[0], stamp());
  const plan = limits.planLimit(targetId, GiB);
  assert.equal(plan.units.some(unit => unit.steps.some(step => step.backupId === ids[0])), false, 'a backup retention is already deleting is not planned again');
  db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(ids[0]);
});

test('an interrupted main-file removal finishes when the file is gone and is undone when it is still there', async () => {
  const main = await bucket('journal-main'), offsite = await bucket('journal-copy');
  const siteId = site('docs', { mainTargetId: main.targetId, copies: [{ targetId: offsite.targetId, retention: null }] });
  const gone = await publish(siteId), kept = await publish(siteId);
  await runCopies();
  const goneRow = db.prepare('SELECT path FROM backups WHERE id=?').get(gone);
  await storage.removeFile(goneRow.path);
  for (const backupId of [gone, kept]) db.prepare('INSERT INTO storage_limit_operations VALUES(?,?,?,?)').run(backupId, main.targetId, offsite.targetId, stamp());
  assert.deepEqual(await limits.recoverLimitOperations(), { completed: 1, aborted: 1 });
  assert.equal(journal.mainRemoved(gone), true); assert.equal(journal.mainRemoved(kept), false);
  assert.equal(await journal.fileExists(db.prepare('SELECT path FROM backups WHERE id=?').get(kept).path), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_limit_operations').get().n, 0);
});

const keyOf = path => path.slice(path.indexOf('/docknest/') + 1);
const lock = (fixture, path) => Object.assign(fixture.objects.get(keyOf(path)), { lockMode: 'COMPLIANCE', retainUntil: new Date(Date.now() + 86400000).toISOString() });
const unlock = (fixture, path) => Object.assign(fixture.objects.get(keyOf(path)), { lockMode: undefined, retainUntil: undefined });
const copyOf = (backupId, targetId) => db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, targetId);

test('the newest backup of an app on this destination is kept, even when a newer backup of the app lives only elsewhere', async () => {
  const main = await bucket('newest-main'), offsite = await bucket('newest-offsite');
  const siteId = site('billing', { mainTargetId: main.targetId, copies: [{ targetId: offsite.targetId, retention: null }] });
  const older = await publish(siteId);
  await runCopies();
  const newer = await publish(siteId);
  db.prepare("UPDATE backup_copies SET status='failed' WHERE backup_id=? AND target_id=?").run(newer, offsite.targetId);
  inflate([older], 2);
  const plan = limits.planLimit(offsite.targetId, GiB);
  assert.equal(plan.canBeMet, false, "the older backup's copy is the newest of this app on the offsite destination");
  assert.equal(plan.protectedBytes, 2 * GiB);
  setLimit(offsite.targetId, GiB);
  assert.deepEqual(await limits.enforceLimit(offsite.targetId), { state: 'unmet', reason: 'protected', removed: 0 });
  assert.equal(copyOf(older, offsite.targetId).status, 'verified');
  assert.equal(objectCount(offsite.fixture), 1);
});

test('a delete refused by S3 Object Lock leaves nothing deferred, so nothing is deleted later after the limit changes', async () => {
  const main = await bucket('locked-main'), offsite = await bucket('locked-copies');
  const fullSite = site('archive', { mainTargetId: main.targetId, copies: [] });
  const oldFull = await publish(fullSite), newFull = await publish(fullSite);
  inflate([oldFull, newFull]);
  const oldPath = db.prepare('SELECT path FROM backups WHERE id=?').get(oldFull).path;
  lock(main.fixture, oldPath);
  setLimit(main.targetId, GiB);
  assert.deepEqual(await limits.enforceLimit(main.targetId), { state: 'unmet', reason: 'refused', removed: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM retention_deferrals WHERE backup_id=?').get(oldFull).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM retention_operations WHERE backup_id=?').get(oldFull).n, 0);
  const copySite = site('reports', { mainTargetId: null, copies: [{ targetId: offsite.targetId, retention: null }] });
  const oldCopy = await publish(copySite), newCopy = await publish(copySite);
  await runCopies();
  inflate([oldCopy, newCopy]);
  const before = copyOf(oldCopy, offsite.targetId);
  lock(offsite.fixture, before.path);
  setLimit(offsite.targetId, GiB);
  assert.deepEqual(await limits.enforceLimit(offsite.targetId), { state: 'unmet', reason: 'refused', removed: 0 });
  const after = copyOf(oldCopy, offsite.targetId);
  assert.deepEqual([after.status, after.delete_state, after.delete_after, after.retain_until], [before.status, before.delete_state, before.delete_after, before.retain_until]);
  db.prepare('DELETE FROM storage_target_limits WHERE target_id IN (?,?)').run(main.targetId, offsite.targetId);
  unlock(main.fixture, oldPath); unlock(offsite.fixture, before.path);
  await journal.reconcileArtifacts(engine.verifyEncrypted);
  await copies.maintainCopies();
  assert.equal(exists(oldFull), true, 'the limit is gone, so the once-refused backup stays');
  assert.equal(copyOf(oldCopy, offsite.targetId).status, 'verified');
  assert.equal(objectCount(main.fixture), 2); assert.equal(objectCount(offsite.fixture), 2);
});

test('on append-only storage that already kept an aged-out backup, the limit reports refused deletes, not a limit to raise, and reads nothing', async () => {
  const targetId = randomUUID(), siteId = site('ledger', { mainTargetId: null, copies: [] });
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, 'append-box', 'sftp.example.invalid', 22, 'docknest', '0'.repeat(64), 'password', seal('fixture-password'), '/home/docknest', 0, 'connected', stamp(), stamp());
  writeModes.recordWriteMode(targetId, 'append-only', 'test');
  const [kept, newest] = [0, 1].map(index => {
    const backupId = randomUUID(), capturedAt = new Date(clock += 3600_000).toISOString();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','completed',?)").run(backupId, siteId, capturedAt);
    db.prepare("INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,'{}',0,1,?)").run(backupId, siteId, backupId, capturedAt, `sftp:${targetId}:/home/docknest/ledger/${index}.enc`, 2 * GiB, 'a'.repeat(64), capturedAt);
    return backupId;
  });
  journal.keepForStorage(kept);
  setLimit(targetId, 3 * GiB);
  assert.deepEqual(await limits.enforceLimit(targetId), { state: 'unmet', reason: 'refused', removed: 0 });
  assert.deepEqual([kept, newest].map(exists), [true, true]);
  assert.deepEqual(audits('storage.limit_unmet', targetId).map(detail => detail.reason), ['refused']);
});

test('a backup another deletion already owns or deferred is not planned, and a lost claim stops the run as changed', async () => {
  const { targetId } = await bucket('owned');
  const siteId = site('forum', { mainTargetId: targetId, copies: [] });
  const ids = [await publish(siteId), await publish(siteId), await publish(siteId)];
  inflate(ids);
  db.prepare('INSERT INTO retention_deferrals VALUES(?,?,NULL,?)').run(ids[0], Date.now() + 86400000, Date.now());
  assert.equal(limits.planLimit(targetId, GiB).units.some(unit => unit.steps.some(step => step.backupId === ids[0])), false);
  db.prepare('DELETE FROM retention_deferrals WHERE backup_id=?').run(ids[0]);
  setLimit(targetId, 2 * GiB);
  limits.limitHooks.beforeStep = backupId => db.prepare("INSERT OR IGNORE INTO retention_operations VALUES(?,'pending',?)").run(backupId, stamp());
  try { assert.equal((await limits.enforceLimit(targetId)).changed, true); }
  finally { limits.limitHooks.beforeStep = () => {}; }
  assert.equal(limits.limitsDirty(), true);
  db.prepare('DELETE FROM retention_operations WHERE backup_id=?').run(ids[0]);
  assert.deepEqual(ids.map(exists), [true, true, true]);
});

test('a limit raised while it runs stops removing as soon as the destination fits', async () => {
  const { targetId } = await bucket('raised');
  const siteId = site('mail', { mainTargetId: targetId, copies: [] });
  const ids = [await publish(siteId), await publish(siteId), await publish(siteId), await publish(siteId)];
  inflate(ids);
  setLimit(targetId, GiB);
  limits.limitHooks.beforeStep = () => setLimit(targetId, 3 * GiB);
  try { assert.deepEqual(await limits.enforceLimit(targetId), { state: 'ok', removed: 1 }); }
  finally { limits.limitHooks.beforeStep = () => {}; }
  assert.deepEqual(ids.map(exists), [false, true, true, true]);
});

test('the main file is removed only when the copy it relies on is really there with the right size', async () => {
  const main = await bucket('relies-main'), offsite = await bucket('relies-copy');
  const siteId = site('wiki2', { mainTargetId: main.targetId, copies: [{ targetId: offsite.targetId, retention: null }] });
  const first = await publish(siteId), second = await publish(siteId);
  await runCopies();
  inflate([first, second]);
  offsite.fixture.objects.delete(keyOf(copyOf(first, offsite.targetId).path));
  setLimit(main.targetId, GiB);
  const result = await limits.enforceLimit(main.targetId);
  assert.equal(result.removed, 0); assert.deepEqual([result.state, result.reason], ['unmet', 'mismatch']);
  assert.equal(journal.mainRemoved(first), false);
  assert.equal(await journal.fileExists(db.prepare('SELECT path FROM backups WHERE id=?').get(first).path), true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_limit_operations').get().n, 0);
  assert.deepEqual(audits('storage.limit_unmet', main.targetId).map(detail => detail.reason), ['mismatch']);
});

test('a size mismatch or a missing main file is reported as a mismatch, a storage error as unreachable, and nothing is deleted', async () => {
  const main = await bucket('mismatch-main'), offsite = await bucket('mismatch-copy');
  const siteId = site('wiki3', { mainTargetId: main.targetId, copies: [{ targetId: offsite.targetId, retention: null }] });
  const first = await publish(siteId), second = await publish(siteId);
  await runCopies();
  inflate([first, second]);
  const mainKey = keyOf(db.prepare('SELECT path FROM backups WHERE id=?').get(first).path), copyKey = keyOf(copyOf(first, offsite.targetId).path);
  const enforce = async () => { setLimit(main.targetId, GiB); return limits.enforceLimit(main.targetId); };
  const copyObject = offsite.fixture.objects.get(copyKey), copyBody = copyObject.body;
  copyObject.body = copyBody.subarray(0, copyBody.length - 1);
  assert.deepEqual(await enforce().then(result => [result.reason, result.removed]), ['mismatch', 0]);
  copyObject.body = copyBody;
  offsite.fixture.faults.status = { status: 503, code: 'ServiceUnavailable' };
  try { assert.deepEqual(await enforce().then(result => [result.reason, result.removed]), ['unreachable', 0]); }
  finally { offsite.fixture.faults.status = null; }
  const mainObject = main.fixture.objects.get(mainKey);
  main.fixture.objects.delete(mainKey);
  assert.deepEqual(await enforce().then(result => [result.reason, result.removed]), ['mismatch', 0]);
  main.fixture.objects.set(mainKey, mainObject);
  assert.equal(journal.mainRemoved(first), false);
  assert.ok(offsite.fixture.objects.get(copyKey), 'the copy is never touched');
  assert.equal(exists(first), true);
});

test('enforceLimits clears the dirty flag and runs every limited destination', async () => {
  limits.markLimitsDirty();
  assert.equal(limits.limitsDirty(), true);
  const results = await limits.enforceLimits();
  assert.equal(limits.limitsDirty(), false);
  assert.ok(Object.keys(results).length >= 5);
});
