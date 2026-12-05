import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-locked-recheck-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { db } = await import('../src/db.js');
const engine = await import('../src/engine.js');
const { CLAIMABLE_JOB_SQL } = await import('../src/job-claim.js');
const detect = await import('../src/alerts/detect.js');
const { messageFor, templateFor } = await import('../src/alerts/events.js');

const at = '2026-12-01T08:00:00.000Z';
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(randomUUID(), 'admin@example.invalid', 'fixture', 'fixture', '[]', at, 'admin', 'admin');
const server = () => { const serverId = randomUUID(); db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'srv', '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), at); return serverId; };
const config = { kind: 'docker', containers: ['shop'], stagingRoot: '/var/lib/docknest', healthUrl: 'http://127.0.0.1:3000/', domains: ['shop.example.invalid'], maintenance: { required: true, directory: '/var/lib/docknest/maintenance/x', healthUrl: 'http://127.0.0.1:3000/', publicUrl: 'https://shop.example.invalid/' } };
const site = serverId => { const siteId = randomUUID(); db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'shop-' + siteId.slice(0, 6), JSON.stringify(config), at); return siteId; };
const job = (siteId, status, { type = 'backup', finished = at, details = {} } = {}) => { const jobId = randomUUID(); db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,finished_at,details) VALUES(?,?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, at, finished, JSON.stringify(details)); return jobId; };
const row = jobId => { const value = db.prepare('SELECT * FROM jobs WHERE id=?').get(jobId); return { ...value, details: JSON.parse(value.details || '{}') }; };
const claimable = () => db.prepare(CLAIMABLE_JOB_SQL).get()?.id ?? null;
const clear = () => db.exec("DELETE FROM jobs");

test('a locked app holds only its own jobs: other apps on the same server keep backing up', () => {
  clear();
  const serverId = server(), locked = site(serverId), other = site(serverId);
  job(locked, 'recovery_required');
  const queued = job(other, 'queued');
  assert.equal(claimable(), queued);
  clear();
  job(locked, 'recovery_required');
  job(locked, 'queued', { type: 'restore-test' });
  assert.equal(claimable(), null);
});

test('a restore waiting for recovery still holds its whole server, and a running job still does', () => {
  clear();
  const serverId = server(), first = site(serverId), second = site(serverId);
  job(first, 'recovery_required', { type: 'restore' });
  job(second, 'queued');
  assert.equal(claimable(), null);
  clear();
  job(first, 'running');
  job(second, 'queued');
  assert.equal(claimable(), null);
});

test('when the next backup is due, a locked app is checked once and unlocked when every check passes', async () => {
  clear();
  const siteId = site(server()), jobId = job(siteId, 'recovery_required');
  const calls = [];
  const original = engine.transport.remote;
  engine.transport.remote = async (_server, request) => { calls.push(request.operation); return { recoveryReviewed: true, healthVerified: true }; };
  try {
    assert.equal(await engine.recheckLockedSite(siteId, '2026-12-01T09:00:00.000Z'), true);
    assert.deepEqual(calls, ['verify-recovery']);
    const after = row(jobId);
    assert.equal(after.status, 'failed');
    assert.equal(after.error, 'Remote recovery verified automatically');
    assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='job.recovery_verified_automatically' AND target=?").get(jobId));
    assert.equal(engine.busySite(siteId), false);
  } finally { engine.transport.remote = original; }
});

test('a failed check keeps the app locked, records the reason, and runs again only for the next due time', async () => {
  clear();
  const siteId = site(server()), jobId = job(siteId, 'recovery_required');
  let calls = 0;
  const original = engine.transport.remote;
  engine.transport.remote = async () => { calls++; throw new Error('Application health has not recovered: the health URL returned HTTP 401 instead of 200'); };
  try {
    assert.equal(await engine.recheckLockedSite(siteId, '2026-12-01T09:00:00.000Z'), false);
    assert.equal(await engine.recheckLockedSite(siteId, '2026-12-01T09:00:00.000Z'), null);
    assert.equal(calls, 1);
    const after = row(jobId);
    assert.equal(after.status, 'recovery_required');
    assert.equal(after.details.recoveryCheck.passed, false);
    assert.match(after.details.recoveryCheck.reason, /HTTP 401/);
    assert.equal(await engine.recheckLockedSite(siteId, '2026-12-02T09:00:00.000Z'), false);
    assert.equal(calls, 2);
  } finally { engine.transport.remote = original; }
});

test('a locked app gets reminders at 6 hours, 1 day and 3 days, each once, and only the latest after a long outage', () => {
  clear();
  const siteId = site(server()), finished = Date.parse(at), jobId = job(siteId, 'recovery_required');
  const sent = () => db.prepare("SELECT dedupe_key FROM notifications WHERE dedupe_key LIKE ?").all(`backup.failed:occ:locked:${jobId}:%`).map(item => item.dedupe_key.split(':').pop()).sort();
  const run = hours => { detect.resetLockCheck(); detect.detectStillLocked(finished + hours * 3600_000); };
  run(5); assert.equal(row(jobId).details.lockReminder, undefined);
  run(6); assert.equal(row(jobId).details.lockReminder, 6);
  run(7); run(24); run(30); assert.equal(row(jobId).details.lockReminder, 24);
  const late = job(siteId, 'recovery_required');
  detect.resetLockCheck(); detect.detectStillLocked(finished + 80 * 3600_000);
  assert.equal(row(late).details.lockReminder, 72);
  assert.equal(row(jobId).details.lockReminder, 72);
  assert.deepEqual(sent(), ['24', '6', '72']);
});

test('the reminder says how long the app has waited and what to do', () => {
  const event = { type: 'backup.failed', code: 'still_locked', lockedHours: 24, siteName: 'shop', serverName: 'srv', key: 'occ:locked:x:24' };
  assert.equal(messageFor(event), 'App still locked: shop on srv has waited for Review recovery for 1 day, so its backups are not running. Open DockNest to check it.');
  assert.equal(messageFor({ ...event, lockedHours: 6 }).includes('for 6 hours'), true);
  assert.equal(messageFor({ ...event, lockedHours: 72 }).includes('for 3 days'), true);
  const template = templateFor(event, { origin: 'http://127.0.0.1:3000' });
  assert.equal(template.title, 'App still locked');
  assert.match(template.reason, /Review recovery/);
});
