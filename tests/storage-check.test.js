import { listenAllowed } from './listen-allowed.js';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { startS3Fixture } from './s3-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-storage-check-'));
Object.assign(process.env, { DATA_DIR: root, BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { seal, digest } = await import('../src/crypto.js');
const engine = await import('../src/engine.js');
const journal = await import('../src/artifact-journal.js');
const copies = await import('../src/backup-copies.js');
const siteStorage = await import('../src/site-storage.js');
const storage = await import('../src/storage.js');
const check = await import('../src/storage-check/engine.js');
const { storageCheckView } = await import('../src/storage-check/views.js');
const { backupFilename } = await import('../src/backup-layout.js');
const rcloneState = await import('../src/storage/rclone-state.js');
const { rcloneError } = await import('../src/storage/rclone-errors.js');
const s3 = await startS3Fixture({ bucket: 'docknest-check' });
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
after(async () => { listener.close(); await s3.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const stamp = () => new Date().toISOString();
const bucketId = randomUUID(), url = new URL(s3.options.endpoint);
db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(bucketId, 'offsite-bucket', url.hostname, Number(url.port), s3.options.bucket, '', 's3-access-key', seal(JSON.stringify(s3.credentials)), '/docknest', 0, 'connected', stamp(), stamp());
db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(bucketId, JSON.stringify({ endpoint: s3.options.endpoint, region: s3.options.region, bucket: s3.options.bucket, pathStyle: true, objectLock: null }));

function site(name) {
  const serverId = randomUUID(), siteId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-' + name, 'server.example.invalid', 22, 'root', 'fixture', '0'.repeat(64), stamp());
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, '{}', stamp());
  db.prepare("INSERT INTO policies VALUES(?,0,'0 2 * * *','UTC',30,NULL)").run(siteId);
  return siteId;
}
let clock = Date.parse('2026-10-01T02:00:00Z');
async function publish(siteId, { chain = null } = {}) {
  clock += 3600_000;
  const capturedAt = new Date(clock).toISOString(), backupId = randomUUID(), jobId = randomUUID(), siteRow = db.prepare('SELECT * FROM sites WHERE id=?').get(siteId), server = db.prepare('SELECT id,name FROM servers WHERE id=?').get(siteRow.server_id);
  const directory = storage.backupDirectory(server, { id: siteId, name: siteRow.name }, siteStorage.siteMainStorage(siteId));
  await storage.makeDirectory(directory);
  const published = storage.storageJoin(directory, backupFilename(backupId, new Date(capturedAt))), temporary = published + '.partial';
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','running','verifying',?)").run(jobId, siteId, capturedAt);
  await engine.encryptStream(Readable.from([randomBytes(4000)]), await storage.openWrite(temporary)); await storage.syncFile(temporary);
  journal.preparePublication({ backupId, jobId, siteId, temporary, published, manifest: { consistency: { status: 'declared' } }, capturedAt });
  journal.authenticatePublication(backupId, await engine.verifyEncrypted(temporary), (await storage.statFile(temporary)).size);
  await storage.renameFile(temporary, published);
  journal.finalizePublication(backupId);
  if (chain) db.prepare('INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,?,?,?,?)').run(backupId, chain.parent ? 'incremental' : 'full', chain.id, chain.parent ?? null, chain.position);
  return backupId;
}
async function runCopies() { for (let copy; (copy = journal.claimCopy());) await copies.executeCopy(copy, engine.verifyEncrypted); }
async function runCheck() {
  const results = [];
  check.tickStorageCheck();
  for (let item; (item = check.claimStorageCheckItem());) results.push({ ...await check.executeStorageCheckItem(item), backupId: item.backup_id, role: item.role });
  check.tickStorageCheck();
  return results;
}
const pathOf = backupId => db.prepare('SELECT path FROM backups WHERE id=?').get(backupId).path;
const copyRow = backupId => db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, bucketId);
const verified = backupId => db.prepare('SELECT verified FROM backups WHERE id=?').get(backupId).verified;
const integrity = backupId => db.prepare("SELECT status,evidence FROM backup_verifications WHERE backup_id=? AND kind='integrity'").get(backupId);
const damage = async file => { const bytes = await readFile(file); bytes[40] ^= 0xff; await writeFile(file, bytes); };
const audits = action => db.prepare('SELECT * FROM audit_events WHERE action=? ORDER BY created_at,id').all(action).map(row => ({ ...row, detail: JSON.parse(row.detail) }));
function session(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', stamp(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  return async (method, route, body) => { const response = await fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json().catch(() => null) }; };
}
beforeEach(() => { db.prepare("UPDATE storage_check_runs SET state='stopped' WHERE state='running'").run(); db.prepare('DELETE FROM storage_check_settings').run(); });

test('the schedule is off by default; weekly and monthly next runs are in UTC and a due tick starts one run and moves the date on', () => {
  assert.deepEqual(check.settingsView(), { enabled: false, cadence: 'weekly', day: 0, time: '03:30', timeZone: 'UTC', nextDueAt: null });
  const at = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(new Date(check.firstDue({ cadence: 'weekly', day: 0, time: '03:30' }, at)).toISOString(), '2026-12-20T03:30:00.000Z');
  assert.equal(new Date(check.firstDue({ cadence: 'weekly', day: 3, time: '11:00' }, at)).toISOString(), '2026-12-23T11:00:00.000Z', 'today but already past');
  assert.equal(new Date(check.firstDue({ cadence: 'monthly', day: 28, time: '03:30' }, Date.parse('2026-12-29T00:00:00Z'))).toISOString(), '2027-01-28T03:30:00.000Z');
  check.saveSettings({ enabled: false, cadence: 'weekly', day: 0, time: '03:30' }, 'admin', at);
  check.tickStorageCheck(Date.parse('2027-01-01T00:00:00Z'));
  assert.equal(check.activeRun(), null, 'a saved but disabled schedule never starts');
  assert.equal(check.settingsView().nextDueAt, null);
  assert.deepEqual([check.settingsView().day, check.settingsView().time], [0, '03:30'], 'the chosen day and time are remembered while off');
  check.saveSettings({ enabled: true, cadence: 'weekly', day: 0, time: '03:30' }, 'admin', at);
  check.tickStorageCheck(Date.parse('2026-12-20T03:29:00Z'));
  assert.equal(check.activeRun(), null);
  check.tickStorageCheck(Date.parse('2026-12-28T00:00:00Z'));
  assert.equal(check.activeRun().trigger, 'schedule');
  assert.equal(check.settingsView().nextDueAt, '2027-01-03T03:30:00.000Z', 'a missed week is skipped, not run twice');
  assert.throws(() => check.saveSettings({ enabled: true, cadence: 'weekly', day: 7, time: '03:30' }, 'admin'), /day of the week/);
  assert.throws(() => check.saveSettings({ enabled: true, cadence: 'monthly', day: 0, time: '03:30' }, 'admin'), /1 to 28/);
  assert.throws(() => check.saveSettings({ enabled: true, cadence: 'daily', day: 1, time: '03:30' }, 'admin'));
  db.prepare('DELETE FROM storage_check_runs').run();
});

test('a clean run reads every main package and verified copy, changes nothing, and reports per destination', async () => {
  const siteId = site('shop-db');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const first = await publish(siteId), second = await publish(siteId);
  await runCopies();
  assert.equal(copyRow(first).status, 'verified');
  const before = check.estimate();
  assert.ok(before.items >= 4 && before.bytes > 0);
  check.startRun('manual', 'admin');
  const results = await runCheck();
  assert.ok(results.every(result => result.state === 'passed'), JSON.stringify(results));
  assert.deepEqual(results.filter(result => [first, second].includes(result.backupId)).map(result => result.role).sort(), ['copy', 'copy', 'main', 'main']);
  const view = storageCheckView();
  assert.equal(view.active, null); assert.equal(view.last.state, 'completed'); assert.equal(view.last.damaged, 0);
  assert.equal(view.targets[bucketId].damaged, 0); assert.ok(view.targets[bucketId].passed >= 2); assert.ok(view.targets.env.passed >= 2);
  assert.deepEqual(view.problems, { count: 0, items: [] });
  assert.equal(verified(first), 1); assert.equal(copyRow(first).status, 'verified');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE type='scrub'").get().n, 0, 'the check never uses the jobs table');
});

test('a damaged main package fails closed, a damaged copy gives up and is replaced on retry, a missing copy is reported', async () => {
  const siteId = site('wiki');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const damagedMain = await publish(siteId), damagedCopy = await publish(siteId), missingCopy = await publish(siteId);
  await runCopies();
  await damage(pathOf(damagedMain));
  const object = key => s3.objects.get(key.slice(key.indexOf('/docknest/') + 1));
  const copyKey = backupId => copyRow(backupId).path.replace(/^s3:[^:]+:/, '');
  object(copyKey(damagedCopy)).body[40] ^= 0xff;
  s3.objects.delete(copyKey(missingCopy).replace(/^\//, ''));
  check.startRun('manual', 'admin');
  const results = await runCheck(), stateOf = (backupId, role) => results.find(result => result.backupId === backupId && result.role === role)?.state;
  assert.equal(stateOf(damagedMain, 'main'), 'damaged'); assert.equal(stateOf(damagedMain, 'copy'), 'passed');
  assert.equal(stateOf(damagedCopy, 'copy'), 'damaged'); assert.equal(stateOf(missingCopy, 'copy'), 'missing');
  assert.equal(verified(damagedMain), 0); assert.equal(integrity(damagedMain).status, 'failed');
  assert.match(JSON.parse(integrity(damagedMain).evidence).method, /storage check/);
  assert.equal(copyRow(damagedCopy).status, 'gave_up'); assert.equal(copyRow(damagedCopy).last_error, journal.COPY_ERRORS.damaged);
  assert.equal(copyRow(missingCopy).status, 'gave_up'); assert.equal(copyRow(missingCopy).last_error, journal.COPY_ERRORS.missing);
  assert.equal(copyRow(damagedCopy).file_owned, 1, 'the damaged file is still the one DockNest wrote'); assert.equal(copyRow(missingCopy).file_owned, 0, 'a missing file is no longer DockNest\'s to delete');
  assert.equal(copyRow(damagedCopy).damaged_file, 1, 'the check remembers the damaged file is DockNest\'s own'); assert.equal(copyRow(missingCopy).damaged_file, 0);
  assert.equal(verified(damagedCopy), 1, 'a damaged copy leaves the good main package verified');
  const damagedAudits = audits('backup.damaged').filter(row => row.detail.siteId === siteId);
  assert.deepEqual(damagedAudits.map(row => row.detail.code).sort(), ['damaged', 'damaged', 'missing']);
  const view = storageCheckView();
  assert.equal(view.problems.count, 3);
  assert.deepEqual(view.problems.items.map(item => [item.backupId, item.role, item.state]).sort(), [[damagedMain, 'main', 'damaged'], [damagedCopy, 'copy', 'damaged'], [missingCopy, 'copy', 'missing']].sort());
  assert.equal(view.problems.items[0].siteName, 'wiki');
  assert.deepEqual(journal.retryCopy(damagedCopy, bucketId).found, true);
  await runCopies();
  assert.equal(copyRow(damagedCopy).status, 'verified', 'retry replaced the damaged copy'); assert.equal(copyRow(damagedCopy).damaged_file, 0);
  assert.equal(await engine.verifyEncrypted(copyRow(damagedCopy).path), db.prepare('SELECT checksum FROM backups WHERE id=?').get(damagedCopy).checksum);
  journal.retryCopy(missingCopy, bucketId); await runCopies();
  assert.equal(copyRow(missingCopy).status, 'verified');
  assert.equal(storageCheckView().problems.count, 1, 'repaired copies leave the list; the damaged main stays');
  const stopped = check.startRun('manual', 'admin'); check.stopRun(stopped.id, 'admin');
  assert.equal(storageCheckView().problems.count, 1, 'a stopped check that read nothing does not hide known damage');
});

test('a conflicting copy file that the check never called damaged is still never overwritten', async () => {
  const siteId = site('notes');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const backupId = await publish(siteId);
  await runCopies();
  const key = copyRow(backupId).path.replace(/^s3:[^:]+:\//, '');
  s3.objects.get(key).body[40] ^= 0xff;
  db.prepare("UPDATE backup_copies SET status='gave_up',last_error=? WHERE backup_id=? AND target_id=?").run(journal.COPY_ERRORS.unreachable, backupId, bucketId);
  journal.retryCopy(backupId, bucketId); await runCopies();
  assert.equal(copyRow(backupId).status, 'failed'); assert.equal(copyRow(backupId).last_error, journal.COPY_ERRORS.conflict);
  assert.equal(copyRow(backupId).file_owned, 0); assert.equal(copyRow(backupId).damaged_file, 0);
});

test('an unreachable destination or a missing managed folder changes nothing and raises one could-not-run event', async () => {
  const siteId = site('crm');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const backupId = await publish(siteId);
  await runCopies();
  const before = audits('storage_check.couldnt_run').length, known = storageCheckView().problems.count;
  s3.faults.status = { status: 503, code: 'ServiceUnavailable' };
  await rename(process.env.BACKUP_DIR, process.env.BACKUP_DIR + '-unmounted');
  try {
    check.startRun('manual', 'admin');
    const results = await runCheck();
    assert.ok(results.length > 0 && results.every(result => result.state === 'unreachable'), JSON.stringify(results));
  } finally { s3.faults.status = null; await rename(process.env.BACKUP_DIR + '-unmounted', process.env.BACKUP_DIR); }
  assert.equal(verified(backupId), 1); assert.equal(copyRow(backupId).status, 'verified');
  const raised = audits('storage_check.couldnt_run').slice(before);
  assert.deepEqual(raised.map(row => row.detail.targetId).sort(), ['env', bucketId].sort());
  assert.equal(raised.find(row => row.detail.targetId === bucketId).detail.targetName, 'offsite-bucket');
  const view = storageCheckView();
  assert.equal(view.last.unreachable, view.last.total); assert.equal(view.problems.count, known, 'an unreachable run neither adds problems nor hides known damage');
});

test('a damaged full backup with no other copy marks every increment that builds on it unverified', async () => {
  const siteId = site('ledger'), chainId = randomUUID();
  const full = await publish(siteId, { chain: { id: chainId, position: 0 } });
  const one = await publish(siteId, { chain: { id: chainId, parent: full, position: 1 } });
  const two = await publish(siteId, { chain: { id: chainId, parent: one, position: 2 } });
  await damage(pathOf(full));
  check.startRun('manual', 'admin');
  await runCheck();
  assert.deepEqual([verified(full), verified(one), verified(two)], [0, 0, 0]);
  assert.match(JSON.parse(integrity(two).evidence).method, /found during the storage check/);
  const chained = audits('backup.damaged').filter(row => row.detail.siteId === siteId && row.detail.code === 'chain_broken');
  assert.equal(chained.length, 1); assert.equal(chained[0].detail.dependents, 2);
});

test('a check yields to a waiting job at most three times, stops on request, resumes after a restart, and blocks deletion while reading', async () => {
  const siteId = site('media');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const backupId = await publish(siteId);
  await runCopies();
  const only = runId => db.prepare("UPDATE storage_check_items SET state='skipped' WHERE run_id=? AND NOT (backup_id=? AND target_id=?)").run(runId, backupId, bucketId);
  const run = check.startRun('manual', 'admin'); only(run.id);
  const item = check.claimStorageCheckItem();
  assert.deepEqual([item.backup_id, item.role], [backupId, 'copy']);
  assert.equal(journal.deletionBlocked(backupId), true); assert.equal(journal.readLeaseHeld(backupId), true);
  assert.equal(journal.claimDeletion(backupId), false, 'retention cannot take a package that is being read');
  assert.equal(check.recoverInterruptedStorageChecks(), 1, 'a restart puts the item back');
  assert.equal(journal.deletionBlocked(backupId), false);
  const saved = { ...check.checkHooks }, otherSite = site('queue');
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'backup','queued','queued',?,'{}')").run(randomUUID(), otherSite, stamp());
  Object.assign(check.checkHooks, { pollMs: 1 }); s3.faults.delayMs = 20;
  try {
    const states = [];
    for (let next; (next = check.claimStorageCheckItem());) states.push(await check.executeStorageCheckItem(next));
    assert.deepEqual(states.map(result => result.yielded ? 'yield' : result.state), ['yield', 'yield', 'yield', 'passed'], 'after three yields the item reads to the end');
  } finally { Object.assign(check.checkHooks, saved); s3.faults.delayMs = 0; db.prepare('DELETE FROM jobs WHERE site_id=?').run(otherSite); }
  check.tickStorageCheck();
  assert.equal(check.activeRun(), null);
  const stopped = check.startRun('manual', 'admin'); only(stopped.id);
  assert.throws(() => check.startRun('manual', 'admin'), error => error.status === 409);
  const inflight = check.claimStorageCheckItem();
  check.stopRun(stopped.id, 'admin');
  assert.throws(() => check.stopRun(stopped.id, 'admin'), error => error.status === 409);
  Object.assign(check.checkHooks, { pollMs: 1 }); s3.faults.delayMs = 20;
  try { assert.deepEqual(await check.executeStorageCheckItem(inflight), { state: 'pending', yielded: false }, 'a stop aborts the read'); }
  finally { Object.assign(check.checkHooks, saved); s3.faults.delayMs = 0; }
  assert.equal(check.claimStorageCheckItem(), null, 'a stopped run claims nothing');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM storage_check_items WHERE state='checking'").get().n, 0);
  assert.equal(copyRow(backupId).status, 'verified');
});

test('API: operators see and start checks, only admins change the schedule, and old run items are pruned', async () => {
  const admin = session('admin'), operator = session('operator');
  assert.equal((await operator('GET', '/storage-checks')).status, 200);
  assert.equal((await operator('PUT', '/storage-checks/settings', { enabled: true, cadence: 'weekly', day: 0, time: '03:30' })).status, 403);
  const invalid = await admin('PUT', '/storage-checks/settings', { enabled: true, cadence: 'weekly', day: 9, time: '03:30' });
  assert.equal(invalid.status, 400); assert.match(invalid.body.error, /day of the week/);
  const saved = await admin('PUT', '/storage-checks/settings', { enabled: true, cadence: 'monthly', day: 15, time: '04:10' });
  assert.equal(saved.status, 200); assert.equal(saved.body.cadence, 'monthly'); assert.match(saved.body.nextDueAt, /-15T04:10:00\.000Z$/);
  const started = await operator('POST', '/storage-checks/runs', {});
  assert.equal(started.status, 202);
  assert.equal((await admin('POST', '/storage-checks/runs', {})).status, 409);
  const status = (await admin('GET', '/storage-checks')).body;
  assert.equal(status.active.id, started.body.id); assert.ok(status.estimate.bytes > 0); assert.equal(status.settings.enabled, true);
  assert.equal((await operator('POST', '/storage-checks/runs/not-a-run/stop', {})).status, 400);
  assert.equal((await operator('POST', `/storage-checks/runs/${started.body.id}/stop`, {})).status, 202);
  assert.equal((await operator('POST', `/storage-checks/runs/${started.body.id}/stop`, {})).status, 409);
  for (let index = 0; index < 4; index++) { check.startRun('manual', 'admin'); await runCheck(); }
  const kept = db.prepare('SELECT COUNT(DISTINCT run_id) AS n FROM storage_check_items').get().n;
  assert.equal(kept, 3, 'items of the last three runs are kept');
});

const keyOfCopy = backupId => copyRow(backupId).path.replace(/^s3:[^:]+:\//, '');
test('the app state carries a small storage check summary so the page reloads only when a check moves on', async () => {
  const admin = session('admin');
  const siteId = site('pulse');
  await publish(siteId); await publish(siteId);
  const pulse = async () => (await admin('GET', '/state')).body.storageCheck;
  const idle = await pulse();
  assert.equal(idle.activeId, null);
  const run = check.startRun('manual', 'admin');
  const started = await pulse();
  assert.deepEqual([started.activeId, started.state, started.done], [run.id, 'running', 0]);
  assert.ok(started.total >= 2);
  await runCheck();
  const finished = await pulse();
  assert.deepEqual([finished.activeId, finished.state, finished.done, finished.total], [null, 'completed', started.total, started.total]);
  assert.deepEqual(Object.keys(finished).sort(), ['activeId', 'done', 'runId', 'state', 'total']);
});
test('retrying a damaged copy keeps the old copy when the source cannot be authenticated', async () => {
  const siteId = site('retry-source');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const backupId = await publish(siteId);
  await runCopies();
  const object = s3.objects.get(keyOfCopy(backupId));
  object.body[40] ^= 0xff;
  const before = Buffer.from(object.body);
  check.startRun('manual', 'admin'); await runCheck();
  assert.equal(copyRow(backupId).last_error, journal.COPY_ERRORS.damaged);
  await damage(pathOf(backupId));
  journal.retryCopy(backupId, bucketId); await runCopies();
  assert.notEqual(copyRow(backupId).status, 'verified');
  assert.ok(s3.objects.get(keyOfCopy(backupId)), 'the old copy is still there');
  assert.ok(Buffer.from(s3.objects.get(keyOfCopy(backupId)).body).equals(before), 'the old copy is untouched');
});
const restrict = (runId, keep) => db.prepare(`UPDATE storage_check_items SET state='skipped' WHERE run_id=? AND NOT (${keep})`).run(runId);

test('a destination where nothing is found is reported as could not run, never as missing backups', async () => {
  const siteId = site('wiped');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const first = await publish(siteId), second = await publish(siteId);
  await runCopies();
  for (const backupId of [first, second]) s3.objects.delete(keyOfCopy(backupId));
  const before = audits('backup.damaged').length, couldnt = audits('storage_check.couldnt_run').length;
  const run = check.startRun('manual', 'admin');
  restrict(run.id, `role='copy' AND backup_id IN ('${first}','${second}')`);
  const results = await runCheck();
  assert.deepEqual(db.prepare('SELECT state FROM storage_check_items WHERE run_id=? AND role=\'copy\' AND backup_id IN (?,?) ORDER BY backup_id').all(run.id, first, second).map(row => row.state), ['unreachable', 'unreachable']);
  assert.ok(results.length === 2, JSON.stringify(results));
  assert.equal(audits('backup.damaged').length, before, 'no damage is reported');
  assert.deepEqual([copyRow(first).status, copyRow(second).status], ['verified', 'verified'], 'nothing is changed');
  const raised = audits('storage_check.couldnt_run').slice(couldnt);
  assert.deepEqual(raised.map(row => [row.detail.targetId, row.detail.reason]), [[bucketId, 'empty']]);
});

test('missing files are reported once another file on the same destination is found', async () => {
  const siteId = site('partly');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const gone = await publish(siteId), there = await publish(siteId);
  await runCopies();
  s3.objects.delete(keyOfCopy(gone));
  const run = check.startRun('manual', 'admin');
  restrict(run.id, `role='copy' AND backup_id IN ('${gone}','${there}')`);
  await runCheck();
  assert.deepEqual([gone, there].map(backupId => db.prepare('SELECT state FROM storage_check_items WHERE run_id=? AND role=\'copy\' AND backup_id=?').get(run.id, backupId).state), ['missing', 'passed']);
  assert.equal(copyRow(gone).status, 'gave_up');
  journal.retryCopy(gone, bucketId); await runCopies();
});

test('a file parked as not found and then removed by retention during the check is skipped, not reported missing', async () => {
  const siteId = site('pruned-meanwhile');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const deleted = await publish(siteId), deleting = await publish(siteId), there = await publish(siteId);
  await runCopies();
  for (const backupId of [deleted, deleting]) s3.objects.delete(keyOfCopy(backupId));
  const before = audits('backup.damaged').length;
  const run = check.startRun('manual', 'admin');
  restrict(run.id, `role='copy' AND backup_id IN ('${deleted}','${deleting}','${there}')`);
  const states = [];
  for (let item; (item = check.claimStorageCheckItem());) {
    if (item.backup_id === there) {
      db.prepare('DELETE FROM backup_copies WHERE backup_id=?').run(deleted); db.prepare('DELETE FROM backups WHERE id=?').run(deleted);
      db.prepare("UPDATE backup_copies SET delete_state='pending' WHERE backup_id=? AND target_id=?").run(deleting, bucketId);
    }
    states.push((await check.executeStorageCheckItem(item)).state);
  }
  check.tickStorageCheck();
  const stateOf = backupId => db.prepare("SELECT state FROM storage_check_items WHERE run_id=? AND role='copy' AND backup_id=?").get(run.id, backupId).state;
  assert.deepEqual([stateOf(deleted), stateOf(deleting), stateOf(there)], ['skipped', 'skipped', 'passed']);
  assert.equal(audits('backup.damaged').length, before, 'nothing is reported damaged or missing');
  assert.equal(copyRow(deleting).status, 'verified');
  db.prepare('UPDATE backup_copies SET delete_state=NULL WHERE backup_id=? AND target_id=?').run(deleting, bucketId);
});

test('at the end of a check, a parked file whose backup retention removed meanwhile is skipped and raises no alert', async () => {
  const siteId = site('pruned-at-end');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const deleted = await publish(siteId);
  await runCopies();
  s3.objects.delete(keyOfCopy(deleted));
  const couldnt = audits('storage_check.couldnt_run').length;
  const run = check.startRun('manual', 'admin');
  restrict(run.id, `role='copy' AND backup_id='${deleted}'`);
  for (let item; (item = check.claimStorageCheckItem());) await check.executeStorageCheckItem(item);
  db.prepare('DELETE FROM backup_copies WHERE backup_id=?').run(deleted); db.prepare('DELETE FROM backups WHERE id=?').run(deleted);
  check.tickStorageCheck();
  assert.equal(db.prepare("SELECT state FROM storage_check_items WHERE run_id=? AND role='copy' AND backup_id=?").get(run.id, deleted).state, 'skipped');
  assert.equal(db.prepare('SELECT state FROM storage_check_runs WHERE id=?').get(run.id).state, 'completed');
  assert.equal(audits('storage_check.couldnt_run').length, couldnt);
});

test('a read error is classified: a file hidden by a changed Google client is skipped, a missing file is missing, anything else is unreachable', () => {
  const driveId = randomUUID();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(driveId, 'drive', 'drive', 0, 'drive', '', 'rclone', seal('{}'), 'docknest', 0, 'connected', stamp(), stamp());
  rcloneState.saveSettings(driveId, { backend: 'drive', clientChangedAt: '2026-10-05T00:00:00.000Z' });
  const notFound = rcloneError({ reason: 'not_found', missing: true, needsReconnect: false, message: 'gone' }, { backend: 'drive' });
  const item = createdAt => ({ path: `rclone:${driveId}:docknest/x.enc`, backup_created_at: createdAt });
  assert.equal(check.readFailure(item('2026-10-01T00:00:00.000Z'), notFound), 'skipped');
  assert.equal(check.readFailure(item('2026-10-06T00:00:00.000Z'), notFound), 'missing');
  assert.equal(check.readFailure(item('2026-10-01T00:00:00.000Z'), Object.assign(new Error('x'), { code: 'ENOENT' })), 'missing');
  assert.equal(check.readFailure(item('2026-10-01T00:00:00.000Z'), Object.assign(new Error('x'), { code: 'ECONNRESET' })), 'unreachable');
});

test('known damage survives pruning and the same unfixed damage is reported once, not on every check', async () => {
  const siteId = site('stale');
  const backupId = await publish(siteId);
  await damage(pathOf(backupId));
  const mine = `backup_id='${backupId}'`;
  for (let round = 0; round < 2; round++) { const run = check.startRun('manual', 'admin'); restrict(run.id, mine); await runCheck(); }
  assert.equal(audits('backup.damaged').filter(row => row.target === backupId).length, 1, 'reported once');
  for (let round = 0; round < check.KEEP_ITEM_RUNS + 2; round++) { const run = check.startRun('manual', 'admin'); check.stopRun(run.id, 'admin'); }
  assert.ok(storageCheckView().problems.items.some(item => item.backupId === backupId), 'still listed after older checks are pruned');
  await writeFile(pathOf(backupId), await readFile(pathOf(backupId)));
});

test('backups removed after a check no longer count in the last check or in the per-destination totals', async () => {
  const siteId = site('counts-app');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [] }, 'test');
  const kept = await publish(siteId), gone = await publish(siteId), gone2 = await publish(siteId);
  check.startRun('manual', 'admin');
  await runCheck();
  const before = storageCheckView();
  for (const id of [gone, gone2]) db.prepare('DELETE FROM backups WHERE id=?').run(id);
  const after = storageCheckView();
  assert.equal(after.last.passed, before.last.passed - 2);
  assert.equal(after.targets.env.passed, before.targets.env.passed - 2);
  assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(kept));
});

test('copies removed from a destination no longer count there, while a copy that gave up still does', async () => {
  const siteId = site('copy-counts-app');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const first = await publish(siteId), second = await publish(siteId), third = await publish(siteId);
  await runCopies();
  check.startRun('manual', 'admin');
  await runCheck();
  const before = storageCheckView();
  db.prepare("UPDATE backup_copies SET status='deleted' WHERE backup_id=? AND target_id=?").run(first, bucketId);
  db.prepare("UPDATE backup_copies SET status='gave_up' WHERE backup_id=? AND target_id=?").run(second, bucketId);
  const after = storageCheckView();
  assert.equal(after.targets[bucketId].passed, before.targets[bucketId].passed - 1);
  assert.equal(after.last.passed, before.last.passed - 1);
  assert.equal(after.targets.env.passed, before.targets.env.passed);
  assert.ok(db.prepare('SELECT 1 FROM backups WHERE id=?').get(third));
});

const settledParts = view => ({ targets: view.targets, last: view.last, runs: view.runs });
function assertCurrent(message) {
  const shown = settledParts(storageCheckView());
  db.prepare('UPDATE storage_check_changes SET n=n+1 WHERE id=1').run();
  assert.deepEqual(shown, settledParts(storageCheckView()), message);
  return shown;
}
const itemState = (backupId, targetId, state) => db.prepare('UPDATE storage_check_items SET state=? WHERE run_id=? AND backup_id=? AND target_id=?').run(state, storageCheckView().last.id, backupId, targetId);
test('the check summary stays current when retention, copies, removed records, results or a restore swap rows and every count stays the same', async () => {
  const plain = site('swap-plain-app');
  siteStorage.updateSiteStorage(plain, { mainTargetId: null, copies: [] }, 'test');
  const oldest = await publish(plain), removedLater = await publish(plain), removedEarlier = await publish(plain);
  db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(removedEarlier, pathOf(removedEarlier), stamp());
  const copied = site('swap-copy-app');
  siteStorage.updateSiteStorage(copied, { mainTargetId: null, copies: [{ targetId: bucketId, retention: null }] }, 'test');
  const kept = await publish(copied), parent = await publish(copied), child = await publish(copied);
  await runCopies();
  journal.markCopyDeleted(copyRow(child));
  check.startRun('manual', 'admin'); await runCheck();
  const start = storageCheckView();

  db.prepare('DELETE FROM backups WHERE id=?').run(oldest);
  await publish(plain);
  const retention = assertCurrent('retention removed the oldest backup while a new one was published');
  assert.equal(retention.targets.env.passed, start.targets.env.passed - 1);
  assert.equal(retention.last.passed, start.last.passed - 1);

  journal.markCopyDeleted(copyRow(parent));
  db.prepare("UPDATE backup_copies SET status='pending' WHERE backup_id=? AND target_id=?").run(child, bucketId);
  const swapped = assertCurrent('one copy was removed while another was queued again');
  assert.equal(swapped.targets[bucketId].passed, start.targets[bucketId].passed - 1);

  db.prepare('DELETE FROM backup_main_removed WHERE backup_id=?').run(removedEarlier);
  db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(removedLater, pathOf(removedLater), stamp());
  const removed = assertCurrent('one removed record was replaced by another');
  assert.equal(removed.targets.env.passed, swapped.targets.env.passed - 1);

  itemState(kept, bucketId, 'damaged');
  const saved = join(root, 'check-results.sqlite');
  db.prepare('VACUUM INTO ?').run(saved);
  const flagged = assertCurrent('a copy result changed to damaged');
  itemState(kept, bucketId, 'passed'); itemState(kept, 'env', 'damaged');
  const moved = assertCurrent('the damaged result moved from the copy to the main backup');
  assert.deepEqual([moved.targets.env.damaged, moved.targets[bucketId].damaged], [flagged.targets.env.damaged + 1, flagged.targets[bucketId].damaged - 1]);

  db.prepare('ATTACH DATABASE ? AS saved').run(saved);
  try {
    db.prepare('DELETE FROM storage_check_items WHERE run_id=?').run(moved.last.id);
    db.prepare('INSERT INTO storage_check_items SELECT * FROM saved.storage_check_items WHERE run_id=?').run(moved.last.id);
  } finally { db.exec('DETACH DATABASE saved'); await rm(saved, { force: true }); }
  const restored = assertCurrent('the check results were restored from a saved copy');
  assert.deepEqual(restored, flagged);
  itemState(kept, bucketId, 'passed');
});

test('while a check runs, the damage list and the totals come from the last finished check; what the running check finds shows in its progress and joins the list when it ends', async () => {
  const siteId = site('live-app');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [] }, 'test');
  const backupId = await publish(siteId);
  check.startRun('manual', 'admin'); await runCheck();
  const before = storageCheckView(), listed = view => view.problems.items.some(item => item.backupId === backupId);
  await damage(pathOf(backupId));
  const run = check.startRun('manual', 'admin');
  restrict(run.id, `backup_id='${backupId}'`);
  const item = check.claimStorageCheckItem();
  assert.equal((await check.executeStorageCheckItem(item)).state, 'damaged');
  const during = storageCheckView();
  assert.equal(during.active.damaged, 1, 'the progress shows what the running check found');
  assert.equal(listed(during), false);
  assert.equal(during.problems.count, before.problems.count);
  assert.deepEqual(settledParts(during), settledParts(before));
  check.tickStorageCheck();
  const after = storageCheckView();
  assert.equal(after.active, null);
  assert.equal(listed(after), true);
  assert.equal(after.problems.count, before.problems.count + 1);
  assert.equal(after.targets.env.damaged, 1);
});

test('a destination whose backups were all removed after a check keeps its last check time with nothing counted; a destination never checked has no entry', async () => {
  const addTarget = (name, root) => {
    const targetId = randomUUID();
    db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, url.hostname, Number(url.port), s3.options.bucket, '', 's3-access-key', seal(JSON.stringify(s3.credentials)), root, 0, 'connected', stamp(), stamp());
    db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId, JSON.stringify({ endpoint: s3.options.endpoint, region: s3.options.region, bucket: s3.options.bucket, pathStyle: true, objectLock: null }));
    return targetId;
  };
  const emptied = addTarget('emptied-bucket', '/docknest-emptied'), unused = addTarget('unused-bucket', '/docknest-unused');
  const siteId = site('emptied-app');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [{ targetId: emptied, retention: null }] }, 'test');
  const first = await publish(siteId), second = await publish(siteId);
  await runCopies();
  check.startRun('manual', 'admin'); await runCheck();
  const before = storageCheckView();
  assert.equal(before.targets[emptied].passed, 2);
  for (const backupId of [first, second]) journal.markCopyDeleted(db.prepare('SELECT * FROM backup_copies WHERE backup_id=? AND target_id=?').get(backupId, emptied));
  const after = storageCheckView();
  assert.deepEqual(after.targets[emptied], { checkedAt: before.targets[emptied].checkedAt, passed: 0, damaged: 0, missing: 0, unreachable: 0, skipped: 0 });
  assert.equal(after.targets[unused], undefined);
  assert.equal(after.last.passed, before.last.passed - 2);
});

test('when a change trigger is missing, the summary is read fresh every time instead of from the cache', async () => {
  const { storageCheckChangesSchema } = await import('../src/migrations.js');
  const siteId = site('unguarded-app');
  siteStorage.updateSiteStorage(siteId, { mainTargetId: null, copies: [] }, 'test');
  const gone = await publish(siteId); await publish(siteId);
  check.startRun('manual', 'admin'); await runCheck();
  db.exec('DROP TRIGGER storage_check_changes_backups_delete');
  try {
    const before = storageCheckView(), mark = db.prepare('SELECT n FROM storage_check_changes').get().n;
    db.prepare('DELETE FROM backups WHERE id=?').run(gone);
    assert.equal(db.prepare('SELECT n FROM storage_check_changes').get().n, mark, 'nothing moved the counter');
    const after = storageCheckView();
    assert.equal(after.targets.env.passed, before.targets.env.passed - 1);
    assert.equal(after.last.passed, before.last.passed - 1);
  } finally { db.exec(storageCheckChangesSchema); }
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='storage_check_changes_backups_delete'").get());
});
