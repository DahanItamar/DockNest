import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { startS3Fixture } from './s3-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-protection-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { seal, digest } = await import('../src/crypto.js');
const storage = await import('../src/storage.js');
const { encryptStream } = await import('../src/engine.js');
const { testSaved } = await import('../src/storage-targets.js');
const protection = await import('../src/storage/protection.js');
const writeModes = await import('../src/storage/write-mode.js');
const { detectJobsAndMoves } = await import('../src/alerts/detect.js');
const { messageFor, templateFor } = await import('../src/alerts/events.js');
const connections = await import('../src/alerts/connections.js');
const checks = await import('../src/storage-check/engine.js');
const locking = await startS3Fixture({ bucket: 'docknest-locked', objectLock: true }), plain = await startS3Fixture({ bucket: 'docknest-plain' });
const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
after(async () => { listener.close(); await locking.close(); await plain.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const stamp = () => new Date().toISOString();
const admin = randomUUID(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(admin, 'owner@example.invalid', 'fixture', 'fixture', '[]', stamp(), 'Owner', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), admin, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const request = (route, body) => fetch(`http://127.0.0.1:${listener.address().port}/api${route}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' } });
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run('server-1', 'server-a', '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), stamp());
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run('site-1', 'server-1', 'wiki', '{}', stamp());

function s3Target(fixture, objectLock, name = 'offsite-bucket') {
  const targetId = randomUUID(), url = new URL(fixture.options.endpoint);
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, url.hostname, Number(url.port), fixture.options.bucket, '', 's3-access-key', seal(JSON.stringify(fixture.credentials)), '/' + targetId.slice(0, 8), 0, 'connected', stamp(), stamp());
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId, JSON.stringify({ endpoint: fixture.options.endpoint, region: fixture.options.region, bucket: fixture.options.bucket, pathStyle: true, objectLock }));
  return targetId;
}
function plainTarget(kind, name) {
  const targetId = randomUUID();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, '', 0, '', '', kind, '', '/docknest', 0, 'connected', stamp(), stamp());
  return targetId;
}
async function publish(targetId) {
  const backupId = randomUUID(), options = storage.targetOptions(targetId);
  const directory = storage.backupDirectory({ id: 'server-1', name: 'server-a' }, { id: 'site-1', name: 'wiki' }, options);
  const published = storage.storageJoin(directory, backupId + '.tar.gz.enc'), temporary = published + '.partial';
  await encryptStream(Readable.from([randomBytes(1000)]), await storage.openWrite(temporary)); await storage.syncFile(temporary);
  await storage.renameFile(temporary, published);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,'site-1','backup','completed','completed',?)").run(backupId, stamp());
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, 'site-1', backupId, stamp(), published, 1000, 'a'.repeat(64), '{}', 0, 1, stamp());
  return published;
}
const state = targetId => protection.protectionOf(db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId));
const lost = targetId => db.prepare("SELECT detail FROM audit_events WHERE action='storage.protection_lost' AND target=? ORDER BY rowid").all(targetId).map(row => JSON.parse(row.detail));
const listed = async () => (await (await request('/storage-targets')).json()).targets;

test('S3 with Object Lock: Unknown until a published backup proves its lock, then Protected with mode and days', async () => {
  const targetId = s3Target(locking, { mode: 'COMPLIANCE', days: 30 });
  assert.deepEqual(state(targetId), { state: 'unknown', reason: 'not-checked', checkedAt: null, mode: null, days: null }, 'nothing is assumed before a check');
  await testSaved(targetId, admin);
  assert.equal(state(targetId).state, 'unknown'); assert.equal(state(targetId).reason, 'no-backup');
  await publish(targetId);
  const now = state(targetId);
  assert.equal(now.state, 'protected'); assert.equal(now.reason, 'compliance'); assert.equal(now.mode, 'COMPLIANCE'); assert.equal(now.days, 30); assert.ok(now.checkedAt);
  const evidence = db.prepare('SELECT * FROM storage_lock_evidence WHERE target_id=?').get(targetId);
  assert.equal(evidence.bucket_lock, 'enabled'); assert.equal(evidence.object_mode, 'COMPLIANCE'); assert.ok(Date.parse(evidence.object_retain_until) > Date.now() + 29 * 86400000);
  assert.deepEqual(Object.keys(evidence).sort(), ['bucket_checked_at', 'bucket_lock', 'last_state', 'object_checked_at', 'object_mode', 'object_retain_until', 'target_id'], 'the evidence table holds no keys or credentials');
  assert.deepEqual(lost(targetId), []);
});

test('S3 Governance mode is Protected with its own reason; a lock that ended is Not protected', async () => {
  const targetId = s3Target(locking, { mode: 'GOVERNANCE', days: 7 });
  await testSaved(targetId, admin); await publish(targetId);
  assert.deepEqual([state(targetId).state, state(targetId).reason, state(targetId).mode], ['protected', 'governance', 'GOVERNANCE']);
  const later = Date.now() + 8 * 86400000;
  assert.deepEqual([protection.protectionOf(db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId), later).state, protection.protectionOf(db.prepare('SELECT * FROM storage_targets WHERE id=?').get(targetId), later).reason], ['not-protected', 'lock-ended']);
});

test('S3 without Object Lock is Not protected, even when the bucket itself has Object Lock turned on', async () => {
  for (const fixture of [plain, locking]) {
    const targetId = s3Target(fixture, null, 'no-lock');
    await testSaved(targetId, admin); await publish(targetId);
    assert.deepEqual([state(targetId).state, state(targetId).reason], ['not-protected', 'lock-off']);
  }
});

test('S3 lock facts DockNest cannot read are Unknown, never Protected: AccessDenied on the lock setting and a HEAD without lock headers', async () => {
  const denied = s3Target(locking, { mode: 'COMPLIANCE', days: 30 });
  locking.faults.lockConfigDenied = true;
  try { await assert.rejects(testSaved(denied, admin), /could not be verified/); } finally { locking.faults.lockConfigDenied = false; }
  assert.deepEqual([state(denied).state, state(denied).reason], ['unknown', 'bucket-unreadable']);

  const hidden = s3Target(locking, { mode: 'COMPLIANCE', days: 30 }, 'partner-bucket');
  await testSaved(hidden, admin); await publish(hidden);
  assert.equal(state(hidden).state, 'protected');
  locking.faults.hideLockHeaders = true;
  try { await testSaved(hidden, admin); } finally { locking.faults.hideLockHeaders = false; }
  assert.deepEqual([state(hidden).state, state(hidden).reason], ['unknown', 'object-unreadable']);
  assert.deepEqual(lost(hidden), [{ to: 'unknown', reason: 'object-unreadable' }]);
});

test('S3 lock setting on a bucket without Object Lock is Not protected', async () => {
  const targetId = s3Target(plain, { mode: 'COMPLIANCE', days: 30 });
  await assert.rejects(testSaved(targetId, admin), /Object Lock is not enabled/);
  assert.deepEqual([state(targetId).state, state(targetId).reason], ['not-protected', 'bucket-lock-off']);
});

test('losing protection alerts once, in the app by default; external lines only when a rule asks for it', async () => {
  const targetId = s3Target(locking, { mode: 'COMPLIANCE', days: 30 }, 'offsite <b>bucket</b>');
  await testSaved(targetId, admin); await publish(targetId);
  detectJobsAndMoves();
  locking.faults.hideLockHeaders = true;
  try { await testSaved(targetId, admin); await testSaved(targetId, admin); } finally { locking.faults.hideLockHeaders = false; }
  assert.equal(lost(targetId).length, 1, 'staying Unknown does not alert again');
  assert.equal(detectJobsAndMoves(), 0, 'no external line without a rule');
  const notes = db.prepare("SELECT * FROM notifications WHERE event_key='storage.protection_lost'").all();
  assert.equal(notes.length, 1); assert.equal(notes[0].severity, 'warning'); assert.equal(notes[0].category, 'storage'); assert.equal(notes[0].link, 'route:Storage');
  assert.match(notes[0].body, /can no longer prove that backups on offsite b bucket \/b cannot be deleted/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alert_outbox WHERE event='storage.protection_lost'").get().n, 0);
  await testSaved(targetId, admin);
  assert.equal(state(targetId).state, 'protected');
  assert.equal(lost(targetId).length, 1, 'getting protection back is not a loss');
  const connectionId = randomUUID(), nodeId = randomUUID();
  connections.insertConnection({ id: connectionId, provider: 'discord', name: 'Owner chat', secret: seal(JSON.stringify({ url: 'https://discord.com/api/webhooks/123456789012345678/' + 'x'.repeat(60) })), settings: {}, privateOk: false });
  db.prepare('INSERT INTO alert_nodes(id,provider,name,connection_id,prefill,created_at,updated_at) VALUES(?,?,?,?,NULL,?,?)').run(nodeId, 'discord', 'Owner chat', connectionId, stamp(), stamp());
  db.prepare("INSERT INTO alert_lines(id,node_id,source_kind,source_id,events,enabled,created_at,updated_at) VALUES(?,?,'docknest',NULL,?,1,?,?)").run(randomUUID(), nodeId, JSON.stringify(['storage.protection_lost']), stamp(), stamp());
  locking.faults.hideLockHeaders = true;
  try { await testSaved(targetId, admin); } finally { locking.faults.hideLockHeaders = false; }
  assert.equal(detectJobsAndMoves(), 1, 'an opted-in line gets the second loss');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM alert_outbox WHERE event='storage.protection_lost' AND connection_id=?").get(connectionId).n, 1);
  assert.match(messageFor({ type: 'storage.protection_lost', code: 'not-protected', destinationName: 'offsite' }), /^Delete protection lost: offsite no longer protects its backups from deletion/);
  assert.equal(templateFor({ type: 'storage.protection_lost', code: 'not-protected', destinationName: 'offsite', at: stamp() }).reason, 'Backups on offsite are no longer protected from deletion. Open DockNest to check the storage.');
});

test('a first look and moves between Not protected and Unknown never alert', () => {
  const targetId = plainTarget('password', 'storage-box');
  protection.settleProtection(targetId);
  writeModes.recordWriteMode(targetId, 'normal'); protection.settleProtection(targetId);
  writeModes.markDeletesRefused(targetId); protection.settleProtection(targetId);
  assert.deepEqual(lost(targetId), []);
});

test('after an upgrade the start of the worker records each state once, so the first loss alerts', async () => {
  const worker = await readFile(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.ok(worker.indexOf('settleAllProtection();') > 0 && worker.indexOf('settleAllProtection();') < worker.indexOf('runWorkerLoop({'), 'the worker records states before its loop');
  const targetId = plainTarget('password', 'vault-after-upgrade');
  writeModes.recordWriteMode(targetId, 'append-only');
  assert.equal(db.prepare('SELECT last_state FROM storage_lock_evidence WHERE target_id=?').get(targetId), undefined, 'an upgraded install has no recorded state yet');
  protection.settleAllProtection();
  assert.equal(db.prepare('SELECT last_state FROM storage_lock_evidence WHERE target_id=?').get(targetId).last_state, 'protected');
  protection.settleAllProtection();
  assert.deepEqual(lost(targetId), [], 'recording the state at start never alerts');
  writeModes.recordWriteMode(targetId, 'normal'); protection.settleProtection(targetId);
  assert.deepEqual(lost(targetId), [{ to: 'not-protected', reason: 'deletes-allowed' }]);
});

test('a finished storage check re-reads the newest S3 backup lock, so an ended lock alerts; SFTP is never probed', async () => {
  const targetId = s3Target(locking, { mode: 'GOVERNANCE', days: 1 }, 'ended-lock-bucket');
  await testSaved(targetId, admin); const published = await publish(targetId);
  assert.equal(state(targetId).state, 'protected');
  const vault = plainTarget('password', 'vault-not-probed'); writeModes.recordWriteMode(vault, 'append-only');
  const key = [...locking.objects.keys()].find(name => name.endsWith(published.split('/').pop()));
  assert.ok(key, 'the published object is in the fake bucket');
  locking.objects.get(key).retainUntil = new Date(Date.now() - 60000).toISOString();
  const runId = randomUUID(), backupId = db.prepare('SELECT id FROM backups WHERE path=?').get(published).id;
  db.prepare("INSERT INTO storage_check_runs(id,trigger,state,total,bytes,requested_by,started_at) VALUES(?,'manual','running',2,0,?,?)").run(runId, admin, stamp());
  db.prepare("INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size,state,checked_at) VALUES(?,?,?,'main',?,1000,'passed',?)").run(runId, backupId, targetId, published, stamp());
  db.prepare("INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size,state,checked_at) VALUES(?,?,?,'main','sftp:x:/f',1,'passed',?)").run(runId, randomUUID(), vault, stamp());
  const before = locking.requests.length;
  checks.tickStorageCheck(); await checks.checkHooks.protection;
  assert.equal(db.prepare('SELECT state FROM storage_check_runs WHERE id=?').get(runId).state, 'completed');
  assert.ok(locking.requests.slice(before).some(request => request.method === 'HEAD'), 'the newest backup lock is read again');
  assert.deepEqual([state(targetId).state, state(targetId).reason], ['not-protected', 'lock-ended']);
  assert.deepEqual(lost(targetId), [{ to: 'not-protected', reason: 'lock-ended' }]);
  assert.equal(db.prepare('SELECT 1 FROM storage_lock_evidence WHERE target_id=?').get(vault), undefined, 'an SFTP destination is never re-probed or settled by the check');
});

test('cloud drives are Not protected and local folders Not applicable, with no checks', async () => {
  const drive = plainTarget('rclone', 'cloud-drive'), folder = plainTarget('local', 'local-disk');
  assert.deepEqual(state(drive), { state: 'not-protected', reason: 'cloud-drive', checkedAt: null, mode: null, days: null });
  assert.deepEqual(state(folder), { state: 'not-applicable', reason: 'folder', checkedAt: null, mode: null, days: null });
});

test('the storage list carries protection for every destination and never the S3 keys', async () => {
  const response = await request('/storage-targets'), text = await response.text();
  assert.equal(response.status, 200);
  for (const secret of [locking.credentials.secretAccessKey, locking.credentials.accessKeyId, plain.credentials.secretAccessKey]) assert.ok(!text.includes(secret));
  const targets = JSON.parse(text).targets;
  assert.ok(targets.length >= 8);
  for (const target of targets) {
    assert.ok(['protected', 'not-protected', 'unknown', 'not-applicable'].includes(target.protection.state), target.name);
    assert.deepEqual(Object.keys(target.protection).sort(), ['checkedAt', 'days', 'mode', 'reason', 'state']);
  }
  assert.equal((await listed()).find(target => target.name === 'local-disk').protection.state, 'not-applicable');
});

test('removing a destination removes its lock evidence', () => {
  const targetId = s3Target(locking, { mode: 'COMPLIANCE', days: 30 }, 'removed');
  protection.recordBucketLock(targetId, 'enabled');
  db.prepare('DELETE FROM storage_target_settings WHERE target_id=?').run(targetId);
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(targetId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_lock_evidence WHERE target_id=?').get(targetId).n, 0);
  protection.recordBucketLock(targetId, 'enabled'); protection.recordObjectLock(targetId, { lockMode: 'COMPLIANCE', retainUntil: stamp() });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM storage_lock_evidence WHERE target_id=?').get(targetId).n, 0, 'no evidence for a destination that is gone');
});
