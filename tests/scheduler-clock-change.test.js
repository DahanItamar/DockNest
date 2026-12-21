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

test('a two-hour spring-forward gap runs each missing time once, never twice', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  const runs = (schedule, zone, from, to) => { const out = []; for (let at = Date.parse(from); ;) { const next = nextRunAfter(schedule, zone, new Date(at)).getTime(); if (next >= Date.parse(to)) return out; out.push(new Date(next).toISOString()); at = next + 30_000; } };
  const day = ['2027-03-27T12:00:00Z', '2027-03-28T22:00:00Z'];
  assert.deepEqual(runs('0 2 * * *', 'Antarctica/Troll', ...day), ['2027-03-28T01:00:00.000Z']);
  assert.deepEqual(runs('30 2 * * *', 'Antarctica/Troll', ...day), ['2027-03-28T01:30:00.000Z']);
  assert.deepEqual(runs('0,30 2 * * *', 'Antarctica/Troll', ...day), ['2027-03-28T01:00:00.000Z', '2027-03-28T02:30:00.000Z']);
  assert.deepEqual(runs('0 2 * * 0', 'Antarctica/Troll', '2027-03-21T12:00:00Z', '2027-04-03T12:00:00Z'), ['2027-03-28T01:00:00.000Z']);
  assert.deepEqual(runs('0 2,3 * * *', 'Antarctica/Troll', ...day), ['2027-03-28T01:00:00.000Z', '2027-03-28T02:00:00.000Z']);
  assert.deepEqual(runs('*/20 2 * * *', 'Europe/Berlin', ...day), ['2027-03-28T01:00:00.000Z', '2027-03-28T01:20:00.000Z', '2027-03-28T01:40:00.000Z']);
});

test('the next run is always after the time it is asked from, also when the clock goes back', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  const cases = [['*/15 * * * *', 'Pacific/Chatham', '2027-04-03T13:00:00Z'], ['*/5 * * * *', 'Pacific/Chatham', '2027-04-03T13:00:00Z'], ['0 * * * *', 'Pacific/Chatham', '2027-04-03T13:00:00Z'], ['45 * * * *', 'Pacific/Chatham', '2027-04-03T13:00:00Z'], ['0 * * * *', 'Australia/Lord_Howe', '2027-04-03T14:00:00Z']];
  for (const [schedule, zone, start] of cases) {
    for (let at = Date.parse(start) + 60_000; at < Date.parse(start) + 30 * 60_000; at += 61_000) {
      const next = nextRunAfter(schedule, zone, new Date(at)).getTime();
      assert.ok(next > at, `${schedule} ${zone} from ${new Date(at).toISOString()} gave ${new Date(next).toISOString()}`);
    }
  }
  assert.equal(nextRunAfter('*/15 * * * *', 'Pacific/Chatham', new Date('2027-04-03T13:05:00Z')).toISOString(), '2027-04-03T13:15:00.000Z');
  assert.equal(nextRunAfter('0 * * * *', 'Pacific/Chatham', new Date('2027-04-03T13:05:00Z')).toISOString(), '2027-04-03T13:15:00.000Z');
});

test('the scheduler queues a run once when the clock goes back, not on every tick', () => {
  const siteId = plannedSite('*/15 * * * *', 'Pacific/Chatham', '2027-04-03T13:00:00.000Z');
  tickScheduler(new Date('2027-04-03T13:00:30Z'));
  for (let at = Date.parse('2027-04-03T13:01:00Z'); at < Date.parse('2027-04-03T13:14:00Z'); at += 60_000) {
    db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE site_id=? AND status='queued'").run(new Date(at).toISOString(), siteId);
    tickScheduler(new Date(at));
  }
  assert.equal(queued(siteId), 1);
  assert.equal(nextRun(siteId), '2027-04-03T13:15:00.000Z');
});

test('a schedule saved before time zones were required keeps running in UTC', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  assert.equal(nextRunAfter('0 2 * * *', '', new Date('2027-01-10T12:00:00Z')).toISOString(), '2027-01-11T02:00:00.000Z');
  const siteId = plannedSite('0 2 * * *', '', '2027-01-11T02:00:00.000Z');
  tickScheduler(new Date('2027-01-11T02:01:00Z'));
  assert.equal(queued(siteId), 1);
  assert.equal(nextRun(siteId), '2027-01-12T02:00:00.000Z');
  assert.equal(invalid(siteId), 0);
});

test('when the clock goes back, a fixed time runs once at its first occurrence and a repeating schedule keeps running', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  const runs = (schedule, zone, from, to) => { const out = []; for (let at = Date.parse(from); ;) { const next = nextRunAfter(schedule, zone, new Date(at)).getTime(); if (next >= Date.parse(to)) return out; out.push(new Date(next).toISOString().slice(11, 16)); at = next + 30_000; } };
  assert.deepEqual(runs('0 2 * * *', 'Antarctica/Troll', '2026-10-24T12:00:00Z', '2026-10-25T12:00:00Z'), ['00:00']);
  assert.deepEqual(runs('0 0 * * *', 'America/Havana', '2026-10-31T12:00:00Z', '2026-11-01T12:00:00Z'), ['04:00']);
  assert.deepEqual(runs('*/15 * * * *', 'Pacific/Chatham', '2027-04-03T13:40:00Z', '2027-04-03T15:05:00Z'), ['13:45', '14:00', '14:15', '14:30', '14:45', '15:00']);
  assert.deepEqual(runs('*/15 * * * *', 'Australia/Lord_Howe', '2027-04-03T14:40:00Z', '2027-04-03T15:35:00Z'), ['14:45', '15:00', '15:15', '15:30']);
  assert.deepEqual(runs('*/15 * * * *', 'America/New_York', '2026-11-01T05:40:00Z', '2026-11-01T06:20:00Z'), ['05:45', '06:00', '06:15']);
  assert.deepEqual(runs('0 * * * *', 'America/New_York', '2026-11-01T03:30:00Z', '2026-11-01T07:30:00Z'), ['04:00', '05:00', '06:00', '07:00']);
  assert.deepEqual(runs('30 1 * * *', 'America/New_York', '2026-10-31T12:00:00Z', '2026-11-01T12:00:00Z'), ['05:30']);
});
