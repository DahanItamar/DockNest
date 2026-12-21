import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-sched-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { db } = await import('../src/db.js');
const { tickScheduler } = await import('../src/engine.js');
const at = () => new Date().toISOString();

function plannedSite(schedule, timezone, nextRun) {
  const serverId = randomUUID(), siteId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', '203.0.113.7', 22, 'root', 'fixture', '0'.repeat(64), at());
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, 'blog', '{}', at());
  db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention,next_run) VALUES(?,1,?,?,7,?)').run(siteId, schedule, timezone, nextRun);
  return siteId;
}
const nextRun = siteId => db.prepare('SELECT next_run FROM policies WHERE site_id=?').get(siteId).next_run;
const invalid = siteId => db.prepare("SELECT count(*) AS n FROM audit_events WHERE action='schedule.invalid' AND target=?").get(siteId).n;
const queued = siteId => db.prepare("SELECT count(*) AS n FROM jobs WHERE site_id=? AND type='backup'").get(siteId).n;

test('a daily schedule in a zone with a half-hour clock change is planned before and after the change', () => {
  const siteId = plannedSite('0 2 * * *', 'Australia/Lord_Howe', '2027-04-02T15:00:00.000Z');
  tickScheduler(new Date('2027-04-02T15:01:00Z'));
  assert.equal(invalid(siteId), 0, 'the schedule is not reported invalid');
  assert.equal(nextRun(siteId), '2027-04-03T15:30:00.000Z');
  assert.equal(queued(siteId), 1);
  const started = Date.now();
  for (const now of ['2027-04-03T12:00:00Z', '2027-04-03T15:29:00Z']) tickScheduler(new Date(now));
  assert.equal(queued(siteId), 1, 'the run is not queued again before it is due');
  db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE site_id=?").run('2027-04-02T15:05:00.000Z', siteId);
  tickScheduler(new Date('2027-04-03T15:31:00Z'));
  assert.equal(queued(siteId), 2);
  assert.equal(nextRun(siteId), '2027-04-04T15:30:00.000Z');
  assert.equal(invalid(siteId), 0);
  assert.ok(Date.now() - started < 4000, 'planning stays cheap');
});

test('ordinary schedules keep their next run, and a broken expression still fails', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  assert.equal(nextRunAfter('0 3 * * *', 'UTC', new Date('2026-02-01T03:00:00Z')).toISOString(), '2026-02-02T03:00:00.000Z');
  assert.equal(nextRunAfter('0 2 * * *', 'America/New_York', new Date('2027-03-13T12:00:00Z')).toISOString(), '2027-03-14T07:00:00.000Z');
  assert.equal(nextRunAfter('0 * * * *', 'Australia/Lord_Howe', new Date('2027-04-03T12:00:00Z')).toISOString(), '2027-04-03T13:00:00.000Z');
  assert.throws(() => nextRunAfter('not a schedule', 'UTC', new Date('2027-04-03T12:00:00Z')));
});

test('a genuinely missed run next to a half-hour clock change still raises a missed alert', () => {
  const siteId = plannedSite('0 2 * * *', 'Australia/Lord_Howe', '2027-04-02T15:00:00.000Z');
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','running','copying',?)").run(randomUUID(), siteId, '2027-04-02T14:00:00.000Z');
  tickScheduler(new Date('2027-04-02T17:00:00Z'));
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_events WHERE action='backup.missed' AND target=?").get(siteId).n, 1);
});

test('a run inside a half-hour spring-forward gap moves forward by the gap, like in one-hour zones', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  const after = (schedule, zone, from) => nextRunAfter(schedule, zone, new Date(from)).toISOString();
  assert.equal(after('0 2 * * *', 'America/New_York', '2027-03-13T12:00:00Z'), '2027-03-14T07:00:00.000Z');
  assert.equal(after('30 2 * * *', 'America/New_York', '2027-03-13T12:00:00Z'), '2027-03-14T07:30:00.000Z');
  assert.equal(after('0 2 * * *', 'Australia/Lord_Howe', '2027-10-02T12:00:00Z'), '2027-10-02T15:30:00.000Z');
  assert.equal(after('15 2 * * *', 'Australia/Lord_Howe', '2027-10-02T12:00:00Z'), '2027-10-02T15:45:00.000Z');
  assert.equal(after('0 2 * * 0', 'Australia/Lord_Howe', '2027-10-01T12:00:00Z'), '2027-10-02T15:30:00.000Z');
  assert.equal(after('0,15 2 * * *', 'Australia/Lord_Howe', '2027-10-02T15:30:00Z'), '2027-10-02T15:45:00.000Z');
  assert.equal(after('0 2 * * *', 'Australia/Lord_Howe', '2027-10-02T15:30:00Z'), '2027-10-03T15:00:00.000Z');
  assert.equal(after('45 2 * * *', 'Australia/Lord_Howe', '2027-10-02T12:00:00Z'), '2027-10-02T15:45:00.000Z');
});

test('the scheduler backs up on the half-hour spring-forward day instead of skipping it', () => {
  const siteId = plannedSite('0 2 * * *', 'Australia/Lord_Howe', '2027-10-01T15:30:00.000Z');
  tickScheduler(new Date('2027-10-01T15:31:00Z'));
  assert.equal(nextRun(siteId), '2027-10-02T15:30:00.000Z');
  db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE site_id=?").run('2027-10-01T15:35:00.000Z', siteId);
  tickScheduler(new Date('2027-10-02T15:31:00Z'));
  assert.equal(queued(siteId), 2);
  assert.equal(nextRun(siteId), '2027-10-03T15:00:00.000Z');
  assert.equal(invalid(siteId), 0);
});
