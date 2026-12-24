import { listenAllowed } from './listen-allowed.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const root = await mkdtemp(join(tmpdir(), 'docknest-app-backup-state-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { recordVerification } = await import('../src/recovery-evidence.js');
const { appBackupStates } = await import('../src/app-backup-state.js');
const { busySite } = await import('../src/engine.js');
const { backupStorageOf } = await import('../web/map/backup-storage.js');
const server = await listenAllowed(app);
const base = `http://127.0.0.1:${server.address().port}/api`, start = Date.parse('2026-01-01T00:00:00Z'), at = minute => new Date(start + minute * 60_000).toISOString();
after(async () => { server.close(); db.close(); await rm(root, { recursive: true, force: true }); });
function session(role) {
  const user = id(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, role + '@example.invalid', 'fixture', 'fixture', '[]', at(0), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  return token;
}
const admin = session('admin'), operator = session('operator');
const state = async (token = admin) => { const response = await fetch(base + '/state', { headers: { Cookie: 'dbm_session=' + token } }), body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body)); return body; };

const serverId = id();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'web-1', 'web-1.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at(0));
function addSite(name) { const siteId = id(); db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ containers: ['app'] }), at(0)); return siteId; }
function addJob(siteId, minute, { type = 'backup', status = 'completed', error = null } = {}) {
  const jobId = id();
  db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,error) VALUES(?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, at(minute), error);
  return jobId;
}
function addBackup(siteId, minute, { target = 'main', size = 1234, verified = 1, status = 'completed' } = {}) {
  const jobId = addJob(siteId, minute, { status }), backupId = id();
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,0,?,?)').run(backupId, siteId, jobId, at(minute), `folder:${target}:/docknest/${backupId}.enc`, size, 'a'.repeat(64), '{}', verified, at(minute + 1));
  return backupId;
}
test('turning maintenance on or off never hides a failed job of the app, and a failed turn-off is not a failed backup', () => {
  const shop = addSite('Paused shop'), failed = addJob(shop, 1, { type: 'scrub', status: 'failed' }), calm = addSite('Calm shop'); addJob(shop, 2, { type: 'maintenance' }); addJob(calm, 2, { type: 'maintenance', status: 'failed' });
  const states = new Map(appBackupStates().map(row => [row.siteId, row]));
  assert.equal(states.get(shop).attentionJob?.id, failed); assert.deepEqual([states.get(calm).attentionJob, states.get(calm).failedBackupJob], [null, null]);
  db.prepare('DELETE FROM jobs WHERE site_id IN (?,?)').run(shop, calm); db.prepare('DELETE FROM sites WHERE id IN (?,?)').run(shop, calm);
});
const bulk = run => { db.exec('BEGIN'); run(); db.exec('COMMIT'); };

const quiet = addSite('Quiet'), failing = addSite('Failing'), locked = addSite('Locked'), busy = addSite('Busy'), empty = addSite('Empty'), archived = addSite('Archived');
const quietBackup = addBackup(quiet, 10, { target: 'nas', size: 777 });
const failingBackup = addBackup(failing, 20), failedJob = addJob(failing, 30, { status: 'failed', error: 'Synthetic failure.' });
addBackup(locked, 25); const lockedJob = addJob(locked, 35, { status: 'recovery_required', error: 'Synthetic lock.' });
addBackup(archived, 5); db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(archived, at(6));
bulk(() => { for (let index = 0; index < 1100; index++) addBackup(busy, 100 + index * 2); });

test('one busy app does not push the last backup or the failed backup of a quiet app out of the app state', async () => {
  const body = await state();
  assert.equal(body.backups.length, 1000);
  assert.equal(body.jobs.length, 502);
  assert.equal(body.backups.some(backup => backup.siteId === quiet), false);
  assert.deepEqual(body.jobs.slice(500).map(job => job.siteId), [locked, failing]);
  assert.deepEqual(body.backupStates[quiet], { lastBackup: { id: quietBackup, capturedAt: at(10), size: 777, targetId: 'nas', integrity: 'passed', downtimeSeconds: null }, hasCheckedBackup: true, lastGoodBackup: { id: quietBackup, capturedAt: at(10) }, locked: false, failedBackupJob: null, attentionJob: null });
  assert.equal(body.backupStates[failing].lastBackup.id, failingBackup);
  assert.deepEqual(body.backupStates[failing].failedBackupJob, { id: failedJob, status: 'failed', createdAt: at(30) });
  assert.equal(body.backupStates[failing].attentionJob.siteId, failing);
  assert.equal(body.backupStates[failing].attentionJob.error, 'Synthetic failure.');
  assert.equal(body.backupStates[locked].failedBackupJob.status, 'recovery_required');
  assert.equal(body.backupStates[locked].attentionJob.id, lockedJob);
  assert.deepEqual(body.backupStates[empty], { lastBackup: null, hasCheckedBackup: false, lastGoodBackup: null, locked: false, failedBackupJob: null, attentionJob: null });
  assert.deepEqual([failing, locked].map(siteId => body.backupStates[siteId].locked), [false, true]);
  assert.equal(archived in body.backupStates, false);
  assert.deepEqual(Object.keys(body.backupStates).sort(), body.sites.map(site => site.id).sort());
});

const prepare = db.prepare, walks = () => {
  const read = [];
  db.prepare = sql => { const statement = prepare.call(db, sql); if (!/v\.kind='integrity'[\s\S]*b\.site_id=/.test(sql)) return statement; return { get: (...values) => { read.push(values[0]); return statement.get(...values); }, all: (...values) => { read.push('all apps'); return statement.all(...values); } }; };
  try { appBackupStates(); } finally { delete db.prepare; }
  return read;
};
test('without any recorded check the backups are still read only once', () => {
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backup_verification_history').get().n, 0);
  appBackupStates();
  assert.deepEqual(walks(), []);
});

test('an operator gets the same summary, and no storage path is in it', async () => {
  const [asAdmin, asOperator] = [await state(admin), await state(operator)];
  assert.deepEqual(asOperator.backupStates, asAdmin.backupStates);
  assert.doesNotMatch(JSON.stringify(asOperator.backupStates), /docknest|\.enc|folder:/);
});

test('the Map draws a quiet app to the storage that holds its last backup', async () => {
  const body = await state();
  assert.equal(backupStorageOf({ sites: body.sites, states: body.backupStates, backups: body.backups, activeTargetId: 'main', known: new Set(['main', 'nas']) })[quiet], 'nas');
});

test('a later finished backup clears the failure even when its file is gone; a queued one does not', () => {
  const siteId = addSite('Retried'), of = () => appBackupStates().find(entry => entry.siteId === siteId);
  addBackup(siteId, 5000); const failed = addJob(siteId, 5010, { status: 'failed' });
  assert.equal(of().failedBackupJob.id, failed);
  const queued = addJob(siteId, 5020, { status: 'queued' });
  assert.equal(of().failedBackupJob.id, failed);
  assert.equal(of().attentionJob, null);
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(queued);
  assert.equal(of().failedBackupJob, null);
  const restore = addJob(siteId, 5030, { type: 'restore', status: 'failed' });
  assert.equal(of().failedBackupJob, null);
  assert.equal(of().attentionJob.id, restore);
  for (const type of ['self-heal', 'domain-check', 'restore-test']) addJob(siteId, 5040, { type, status: 'failed' });
  assert.equal(of().attentionJob.id, restore);
});

test('a failed integrity check does not count as a checked backup, and a removed main file keeps its storage', () => {
  const siteId = addSite('Damaged'), of = () => appBackupStates().find(entry => entry.siteId === siteId), backupId = addBackup(siteId, 5100, { target: 'nas' });
  recordVerification(backupId, 'integrity', { status: 'failed' });
  assert.equal(of().hasCheckedBackup, false);
  recordVerification(backupId, 'integrity', { status: 'passed' });
  assert.equal(of().hasCheckedBackup, true);
  db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(backupId, `folder:nas:/docknest/${backupId}.enc`, at(5101));
  db.prepare('UPDATE backups SET path=? WHERE id=?').run(`folder:copy:/docknest/${backupId}.enc`, backupId);
  assert.equal(of().lastBackup.targetId, 'nas');
});

test('the summary matches a full read of every job and backup for random histories', () => {
  let seed = 7; const next = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * limit); };
  const sites = Array.from({ length: 40 }, (_, index) => addSite('Random ' + index)), TYPES = ['backup', 'backup', 'backup', 'restore', 'scrub', 'restore-test', 'self-heal'], STATUSES = ['completed', 'completed', 'failed', 'recovery_required', 'running', 'queued'];
  bulk(() => { for (let minute = 6000; minute < 7200; minute++) { const siteId = sites[next(next(40) + 1)]; if (next(3) === 0) addBackup(siteId, minute, { status: ['completed', 'completed', 'recovery_required', 'failed'][next(4)], verified: next(2) }); else addJob(siteId, minute, { type: TYPES[next(TYPES.length)], status: STATUSES[next(STATUSES.length)] }); } });
  const compare = () => {
  const states = new Map(appBackupStates().map(entry => [entry.siteId, entry]));
  for (const siteId of sites) {
    const jobs = db.prepare("SELECT * FROM jobs WHERE site_id=? AND type NOT IN ('self-heal','domain-check','restore-test') ORDER BY created_at DESC,id DESC").all(siteId);
    const lastBackup = db.prepare('SELECT id FROM backups WHERE site_id=? ORDER BY captured_at DESC,id DESC LIMIT 1').get(siteId)?.id;
    const lastJob = jobs.find(job => job.type === 'backup' && !['queued', 'running'].includes(job.status)), bad = job => (job && ['failed', 'recovery_required'].includes(job.status) ? job.id : undefined);
    const entry = states.get(siteId), lock = db.prepare("SELECT id FROM jobs WHERE site_id=? AND type NOT IN ('site-move','restore-test') AND status='recovery_required' ORDER BY created_at DESC,id DESC LIMIT 1").get(siteId)?.id;
    assert.deepEqual([entry.lastBackup?.id, entry.failedBackupJob?.id, entry.attentionJob?.id], [lastBackup, bad(lastJob), lock ?? bad(jobs[0])]);
    assert.equal(entry.locked, Boolean(lock));
    const integrityOf = backup => { const status = db.prepare("SELECT status FROM backup_verifications WHERE backup_id=? AND kind='integrity'").get(backup.id)?.status ?? 'not-tested'; return status === 'not-tested' && backup.verified ? 'passed' : status; };
    const backups = db.prepare('SELECT * FROM backups WHERE site_id=? ORDER BY captured_at DESC,id DESC').all(siteId), good = backups.find(backup => integrityOf(backup) === 'passed');
    assert.deepEqual([entry.lastGoodBackup && { ...entry.lastGoodBackup }, entry.hasCheckedBackup, entry.lastBackup?.integrity], [good ? { id: good.id, capturedAt: good.captured_at } : null, Boolean(good), backups[0] && integrityOf(backups[0])]);
  }
  };
  compare();
  for (let round = 0; round < 60; round++) {
    const rows = db.prepare('SELECT id FROM backups WHERE site_id IN (SELECT value FROM json_each(?)) ORDER BY id').all(JSON.stringify(sites)), pick = () => rows[next(rows.length)].id;
    for (let change = next(4); change >= 0; change--) {
      const roll = next(4);
      if (roll === 0) addBackup(sites[next(39) + 1], 7200 + round * 5 + change, { verified: next(2) });
      else if (roll === 1) db.prepare('DELETE FROM backups WHERE id=?').run(next(2) ? pick() : db.prepare('SELECT b.id FROM backup_verification_history h JOIN backups b ON b.id=h.backup_id ORDER BY h.id DESC LIMIT 1').get()?.id ?? pick());
      else { const target = pick(); if (db.prepare('SELECT 1 FROM backups WHERE id=?').get(target)) recordVerification(target, 'integrity', { status: ['passed', 'failed', 'not-tested'][next(3)] }); }
    }
    compare();
  }
});

test('a backup published by a job that still needs recovery does not hide the lock', () => {
  const siteId = addSite('Restarted'); addBackup(siteId, 5200);
  const backupId = addBackup(siteId, 5210, { status: 'recovery_required' }), entry = appBackupStates().find(item => item.siteId === siteId);
  assert.equal(entry.lastBackup.id, backupId);
  assert.equal(entry.failedBackupJob?.status, 'recovery_required');
  assert.equal(entry.attentionJob?.status, 'recovery_required');
  const lock = entry.attentionJob.id;
  for (const newer of [{ type: 'site-move', status: 'queued' }, { type: 'restore', status: 'failed' }, { type: 'backup', status: 'completed' }]) {
    addJob(siteId, 5220, newer);
    const later = appBackupStates().find(item => item.siteId === siteId);
    assert.deepEqual([later.locked, later.attentionJob?.id], [true, lock]);
  }
});

test('a move or a restore test that needs recovery does not lock the app, as the server still accepts its backup', () => {
  const siteId = addSite('Tested'); addBackup(siteId, 5300);
  for (const type of ['restore-test', 'site-move']) addJob(siteId, 5310, { type, status: 'recovery_required' });
  assert.equal(busySite(siteId), false);
  assert.equal(appBackupStates().find(item => item.siteId === siteId).locked, false);
});

test('backups that never passed are read once, and again only for the app whose check changed', () => {
  const sites = Array.from({ length: 5 }, (_, index) => addSite('Unchecked ' + index)), backups = [];
  bulk(() => { for (const siteId of sites) for (let minute = 0; minute < 200; minute++) backups.push(addBackup(siteId, 8000 + minute, { verified: 0 })); });
  walks();
  assert.deepEqual(walks(), []);
  recordVerification(backups[0], 'integrity', { status: 'failed' });
  assert.deepEqual(walks(), [sites[0]]);
  assert.deepEqual(walks(), []);
  recordVerification(backups[1], 'integrity', { status: 'failed' });
  assert.deepEqual(walks(), [sites[0]]);
  db.prepare('DELETE FROM backups WHERE id=?').run(backups[1]);
  assert.deepEqual(walks(), [], 'removing the backup that was checked last reads nothing again');
  recordVerification(backups[250], 'integrity', { status: 'passed' });
  assert.deepEqual(walks(), [sites[1]]);
  assert.equal(appBackupStates().find(entry => entry.siteId === sites[1]).lastGoodBackup.id, backups[250]);
  db.prepare('DELETE FROM backups WHERE id=?').run(backups[250]);
  assert.equal(appBackupStates().find(entry => entry.siteId === sites[1]).lastGoodBackup, null);
});

test('a check is noticed when its history number was used before by a removed backup', () => {
  const siteId = addSite('Reused'), of = () => appBackupStates().find(entry => entry.siteId === siteId).lastGoodBackup, removed = addBackup(siteId, 8300), kept = addBackup(siteId, 8310, { verified: 0 }), newest = () => db.prepare('SELECT MAX(id) AS id FROM backup_verification_history').get().id;
  recordVerification(removed, 'integrity', { status: 'failed' });
  assert.equal(of(), null);
  const used = newest();
  db.prepare('DELETE FROM backups WHERE id=?').run(removed);
  recordVerification(kept, 'integrity', { status: 'passed' });
  assert.equal(newest(), used);
  assert.equal(of()?.id, kept);
});

test('the per-app queries never read a whole table of backups or jobs', () => {
  const plans = [], prepare = db.prepare;
  db.prepare = sql => { if (/^\s*SELECT/.test(sql)) plans.push(sql); return prepare.call(db, sql); };
  try { appBackupStates(); } finally { delete db.prepare; }
  assert.ok(plans.length >= 5);
  for (const sql of plans) for (const row of db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...Array(sql.split('?').length - 1).fill('[]'))) assert.doesNotMatch(row.detail, /^SCAN (backups|jobs|b|j|n)\b/, sql);
});

test('a job with cut-off details is shown without them and does not take the whole app down', async () => {
  const cut = '{"serverAddresses":[{"address":"198.51.100.7","hostKey":"', damage = jobId => { db.prepare('UPDATE jobs SET details=? WHERE id=?').run(cut, jobId); return jobId; };
  const siteId = addSite('Damaged'), jobs = [db.prepare('SELECT job_id FROM backups WHERE id=?').get(addBackup(siteId, 96000)).job_id, addJob(siteId, 96010, { type: 'restore' }), addJob(siteId, 96020, { type: 'restore', status: 'running' }), addJob(siteId, 96030, { status: 'recovery_required' })].map(damage);
  const body = await state(), one = await fetch(base + '/jobs/' + jobs[3], { headers: { Cookie: 'dbm_session=' + operator } });
  for (const jobId of jobs) assert.equal(body.jobs.find(job => job.id === jobId).details, null);
  const own = body.backupStates[siteId];
  assert.deepEqual([own.locked, own.attentionJob.id, own.attentionJob.details, own.lastBackup.downtimeSeconds, own.restoredCopy], [true, jobs[3], null, null, undefined]);
  assert.equal((await one.json()).details, null);
  assert.doesNotMatch(JSON.stringify(body), /198\.51\.100\.7/);
  db.prepare('DELETE FROM backups WHERE site_id=?').run(siteId); db.prepare('DELETE FROM jobs WHERE site_id=?').run(siteId); db.prepare('DELETE FROM sites WHERE id=?').run(siteId);
});
