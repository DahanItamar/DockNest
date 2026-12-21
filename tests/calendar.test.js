import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-calendar-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { calendarRange, calendarDay, startOfDay, dayKey, addDays } = await import('../src/calendar.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;

const iso = ms => new Date(ms).toISOString();
const NOW = Date.parse('2026-12-20T12:00:00.000Z');

function person(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', iso(NOW), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  return route => fetch(base + route, { headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf' } });
}
const admin = person('admin'), operator = person('operator');

const serverA = randomUUID(), serverB = randomUUID();
for (const [serverId, name] of [[serverA, 'server-a'], [serverB, 'server-b']]) db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), iso(NOW - 90 * 86400_000));
const sites = {};
for (const [name, serverId] of [['wiki', serverA], ['photos', serverA], ['shop-db', serverA], ['blog', serverB]]) {
  const siteId = randomUUID(); sites[name] = siteId;
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, name, '{}', iso(NOW - 90 * 86400_000));
}
const policy = (name, schedule, timezone = 'UTC', enabled = 1) => db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,?,?,?,7)').run(sites[name], enabled, schedule, timezone);
const job = (name, status, finishedAt, extra = {}) => {
  const jobId = randomUUID(), finished = Date.parse(finishedAt);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at,error) VALUES(?,?,?,?,?,?,?,?,?)").run(jobId, sites[name], extra.type || 'backup', status, status, iso(finished - 120_000), iso(finished - 90_000), finishedAt, extra.error ?? null);
  return jobId;
};
const day = (body, date) => body.days.find(entry => entry.date === date);

policy('wiki', '0 2 * * *');
policy('photos', '10 2 * * *');
policy('shop-db', '30 2 * * *', 'UTC', 0);
job('wiki', 'completed', '2026-12-14T02:00:30.000Z');
job('photos', 'completed', '2026-12-14T02:10:30.000Z');
job('shop-db', 'failed', '2026-12-14T02:30:30.000Z', { error: 'Target is full' });
job('blog', 'recovery_required', '2026-12-18T03:00:30.000Z');
job('wiki', 'completed', '2026-12-15T02:00:30.000Z', { type: 'restore' });
job('wiki', 'queued', '2026-12-15T02:00:30.000Z');
job('wiki', 'running', '2026-12-15T02:00:30.000Z');

test('startOfDay and dayKey follow the time zone, including daylight saving changes', () => {
  assert.equal(iso(startOfDay('2026-12-20', 'UTC')), '2026-12-20T00:00:00.000Z');
  assert.equal(iso(startOfDay('2026-12-20', 'Asia/Jerusalem')), '2026-12-19T22:00:00.000Z');
  assert.equal(startOfDay('2026-03-09', 'America/New_York') - startOfDay('2026-03-08', 'America/New_York'), 23 * 3600_000);
  assert.equal(startOfDay('2026-11-02', 'America/New_York') - startOfDay('2026-11-01', 'America/New_York'), 25 * 3600_000);
  assert.equal(startOfDay('2026-03-27', 'Asia/Jerusalem') - startOfDay('2026-03-26', 'Asia/Jerusalem'), 24 * 3600_000);
  assert.equal(startOfDay('2026-03-28', 'Asia/Jerusalem') - startOfDay('2026-03-27', 'Asia/Jerusalem'), 23 * 3600_000);
  assert.equal(dayKey(Date.parse('2026-12-19T22:30:00Z'), 'Asia/Jerusalem'), '2026-12-20');
  assert.equal(dayKey(Date.parse('2026-12-19T22:30:00Z'), 'UTC'), '2026-12-19');
});

test('addDays crosses month, year and leap-day edges', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-12-01', 41), '2027-01-11');
});

test('a month view counts results by worst state and plans only future days', () => {
  const body = calendarRange({ from: '2026-11-29', to: '2027-01-09', tz: 'UTC' }, NOW);
  assert.equal(body.days.length, 42);
  assert.equal(body.today, '2026-12-20');
  assert.deepEqual(day(body, '2026-12-14'), { date: '2026-12-14', succeeded: 2, failed: 1, review: 0, planned: 0, capped: false });
  assert.deepEqual(day(body, '2026-12-18'), { date: '2026-12-18', succeeded: 0, failed: 0, review: 1, planned: 0, capped: false });
  assert.equal(day(body, '2026-12-15').succeeded, 0);
  assert.equal(day(body, '2026-12-19').planned, 0);
  assert.equal(day(body, '2026-12-20').planned, 0);
  assert.equal(day(body, '2026-12-21').planned, 2);
  assert.equal(day(body, '2027-01-09').planned, 2);
  assert.equal(body.truncated, false);
});

test('today counts the runs still to come', () => {
  const early = calendarRange({ from: '2026-12-20', to: '2026-12-20', tz: 'UTC' }, Date.parse('2026-12-20T01:00:00Z'));
  assert.equal(early.days[0].planned, 2);
  const mid = calendarRange({ from: '2026-12-20', to: '2026-12-20', tz: 'UTC' }, Date.parse('2026-12-20T02:05:00Z'));
  assert.equal(mid.days[0].planned, 1);
});

test('a result lands on the viewer day, not the UTC day', () => {
  const utc = calendarRange({ from: '2026-12-14', to: '2026-12-14', tz: 'UTC' }, NOW).days[0];
  assert.equal(utc.succeeded, 2);
  const west = calendarRange({ from: '2026-12-13', to: '2026-12-14', tz: 'Pacific/Pago_Pago' }, NOW).days;
  assert.equal(west[1].succeeded + west[1].failed, 0);
  assert.deepEqual([west[0].succeeded, west[0].failed], [2, 1]);
});

test('a planned run follows its schedule time zone across a daylight saving change', () => {
  db.prepare('UPDATE policies SET schedule=?,timezone=? WHERE site_id=?').run('0 2 * * *', 'America/New_York', sites.photos);
  const now = Date.parse('2027-03-01T00:00:00Z');
  const items = calendarDay({ date: '2027-03-15', tz: 'UTC' }, now).items.filter(item => item.siteName === 'photos');
  assert.deepEqual(items.map(item => item.at), ['2027-03-15T06:00:00.000Z']);
  const before = calendarDay({ date: '2027-03-13', tz: 'UTC' }, now).items.filter(item => item.siteName === 'photos');
  assert.deepEqual(before.map(item => item.at), ['2027-03-13T07:00:00.000Z']);
  db.prepare('UPDATE policies SET schedule=?,timezone=? WHERE site_id=?').run('10 2 * * *', 'UTC', sites.photos);
});

test('a day lists its items in time order with the details a person needs', () => {
  const body = calendarDay({ date: '2026-12-14', tz: 'UTC' }, NOW);
  assert.deepEqual(body.items.map(item => [item.siteName, item.state, item.serverName]), [['wiki', 'succeeded', 'server-a'], ['photos', 'succeeded', 'server-a'], ['shop-db', 'failed', 'server-a']]);
  assert.equal(body.items[2].reason, 'Target is full');
  assert.equal(body.items[0].durationSeconds, 90);
  assert.ok(body.items[0].jobId);
  assert.equal(body.total, 3);
  const future = calendarDay({ date: '2026-12-21', tz: 'UTC' }, NOW);
  assert.deepEqual(future.items.map(item => [item.siteName, item.state, item.at]), [['wiki', 'scheduled', '2026-12-21T02:00:00.000Z'], ['photos', 'scheduled', '2026-12-21T02:10:00.000Z']]);
  assert.equal(calendarDay({ date: '2026-12-10', tz: 'UTC' }, NOW).items.length, 0);
});

test('restore tests count as results and as planned runs, and restores are left out', () => {
  const testId = randomUUID(), jobId = job('blog', 'completed', '2026-12-16T05:00:00.000Z', { type: 'restore-test' });
  db.prepare("INSERT INTO restore_tests(id,site_id,backup_captured_at,server_id,job_id,trigger,result,total_seconds,limits,created_by,created_at,started_at,finished_at) VALUES(?,?,?,?,?,'schedule','passed',75,'{}','system',?,?,?)").run(testId, sites.blog, '2026-12-16T02:00:00.000Z', serverB, jobId, '2026-12-16T04:50:00.000Z', '2026-12-16T04:58:00.000Z', '2026-12-16T05:00:00.000Z');
  const failedId = randomUUID();
  db.prepare("INSERT INTO restore_tests(id,site_id,backup_captured_at,server_id,trigger,result,reason,limits,created_by,created_at,finished_at) VALUES(?,?,?,?,'manual','couldnt_run','The test server was busy','{}','system',?,?)").run(failedId, sites.blog, '2026-12-16T02:00:00.000Z', serverB, '2026-12-17T04:50:00.000Z', '2026-12-17T05:00:00.000Z');
  const cancelledId = randomUUID();
  db.prepare("INSERT INTO restore_tests(id,site_id,backup_captured_at,server_id,trigger,result,limits,created_by,created_at,finished_at) VALUES(?,?,?,?,'manual','cancelled','{}','system',?,?)").run(cancelledId, sites.blog, '2026-12-16T02:00:00.000Z', serverB, '2026-12-17T06:50:00.000Z', '2026-12-17T07:00:00.000Z');
  db.prepare("INSERT INTO restore_test_settings(site_id,enabled,cadence,server_id,next_due_at,updated_at) VALUES(?,1,'weekly',?,?,?)").run(sites.blog, serverB, '2026-12-23T04:00:00.000Z', iso(NOW));
  const body = calendarRange({ from: '2026-12-13', to: '2026-12-31', tz: 'UTC' }, NOW);
  assert.equal(day(body, '2026-12-16').succeeded, 1);
  assert.equal(day(body, '2026-12-17').review, 1);
  assert.equal(day(body, '2026-12-17').failed, 0);
  assert.equal(day(body, '2026-12-15').succeeded + day(body, '2026-12-15').failed + day(body, '2026-12-15').review, 0);
  assert.equal(day(body, '2026-12-23').planned, 3);
  assert.equal(day(body, '2026-12-30').planned, 3);
  assert.equal(day(body, '2026-12-24').planned, 2);
  const listed = calendarDay({ date: '2026-12-16', tz: 'UTC' }, NOW).items;
  assert.deepEqual(listed.map(item => [item.kind, item.state, item.jobId]), [['restore-test', 'succeeded', jobId]]);
  assert.equal(calendarDay({ date: '2026-12-17', tz: 'UTC' }, NOW).items[0].reason, 'The test server was busy');
});

test('an overdue restore test is planned from the next step after now', () => {
  db.prepare('UPDATE restore_test_settings SET next_due_at=? WHERE site_id=?').run('2026-12-10T04:00:00.000Z', sites.blog);
  const items = calendarDay({ date: '2026-12-24', tz: 'UTC' }, NOW).items.filter(item => item.kind === 'restore-test');
  assert.deepEqual(items.map(item => item.at), ['2026-12-24T04:00:00.000Z']);
  db.prepare('UPDATE restore_test_settings SET next_due_at=? WHERE site_id=?').run('2026-12-23T04:00:00.000Z', sites.blog);
});

test('archived apps keep their history and have nothing planned', () => {
  db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(sites.photos, iso(NOW));
  const body = calendarRange({ from: '2026-12-13', to: '2026-12-22', tz: 'UTC' }, NOW);
  assert.equal(day(body, '2026-12-14').succeeded, 2);
  assert.equal(day(body, '2026-12-21').planned, 1);
  assert.deepEqual(calendarDay({ date: '2026-12-21', tz: 'UTC' }, NOW).items.map(item => item.siteName), ['wiki']);
  db.prepare('DELETE FROM site_archives WHERE site_id=?').run(sites.photos);
});

test('a very frequent schedule is capped and flagged', () => {
  policy('blog', '* * * * *');
  const body = calendarRange({ from: '2026-12-21', to: '2026-12-23', tz: 'UTC' }, NOW);
  assert.equal(body.truncated, true);
  assert.ok(body.days[0].planned <= 6000);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a broken stored schedule is skipped instead of failing the page', () => {
  db.prepare('UPDATE policies SET schedule=? WHERE site_id=?').run('not a schedule', sites.wiki);
  const body = calendarRange({ from: '2026-12-21', to: '2026-12-21', tz: 'UTC' }, NOW);
  assert.equal(body.days[0].planned, 1);
  db.prepare('UPDATE policies SET schedule=? WHERE site_id=?').run('0 2 * * *', sites.wiki);
});

test('a day that starts at a jump in the clock still begins on that day', () => {
  assert.equal(iso(startOfDay('2026-09-06', 'America/Santiago')), '2026-09-06T04:00:00.000Z');
  assert.equal(iso(startOfDay('2026-09-05', 'America/Santiago')), '2026-09-05T04:00:00.000Z');
  assert.equal(iso(startOfDay('2026-03-08', 'America/Havana')), '2026-03-08T05:00:00.000Z');
  assert.equal(dayKey(startOfDay('2026-09-06', 'America/Santiago'), 'America/Santiago'), '2026-09-06');
  assert.equal(dayKey(startOfDay('2026-03-08', 'America/Havana'), 'America/Havana'), '2026-03-08');
});

test('the month counts and the day list agree where the clock jumps at midnight', () => {
  job('wiki', 'completed', '2026-09-06T03:30:00.000Z');
  job('wiki', 'failed', '2026-09-06T04:30:00.000Z', { error: 'Disk full' });
  const body = calendarRange({ from: '2026-09-05', to: '2026-09-07', tz: 'America/Santiago' }, NOW);
  assert.deepEqual([day(body, '2026-09-05').succeeded, day(body, '2026-09-05').failed], [1, 0]);
  assert.deepEqual([day(body, '2026-09-06').succeeded, day(body, '2026-09-06').failed], [0, 1]);
  for (const date of ['2026-09-05', '2026-09-06']) {
    const listed = calendarDay({ date, tz: 'America/Santiago' }, NOW).items;
    assert.equal(listed.length, day(body, date).succeeded + day(body, date).failed, date);
  }
});

test('a backup shows its size without a lookup per job', () => {
  const jobId = job('wiki', 'completed', '2026-12-12T02:00:30.000Z');
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(randomUUID(), sites.wiki, jobId, '2026-12-12T02:00:10.000Z', 'p', 38_000_000, 'c', '{}', '2026-12-12T02:00:20.000Z');
  const old = job('wiki', 'completed', '2020-01-01T02:00:30.000Z');
  db.exec('BEGIN');
  const insert = db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,created_at) VALUES(?,?,?,?,?,?,?,?,?)');
  for (let index = 0; index < 30000; index++) insert.run(randomUUID(), sites.wiki, old, '2020-01-01T02:00:10.000Z', 'p', 1, 'c', '{}', '2020-01-01T02:00:20.000Z');
  db.exec('COMMIT');
  const started = performance.now();
  const items = calendarDay({ date: '2026-12-12', tz: 'UTC' }, NOW).items;
  calendarRange({ from: '2026-11-29', to: '2027-01-09', tz: 'UTC' }, NOW);
  assert.ok(performance.now() - started < 1500, 'the month view does not scan every backup');
  assert.equal(items.find(item => item.jobId === jobId).sizeBytes, 38_000_000);
});

test('time zone names are normalised, so case variants share one answer', async () => {
  const lower = await (await admin('/calendar?from=2026-12-01&to=2026-12-02&tz=asia%2Fjerusalem')).json();
  const upper = await (await admin('/calendar?from=2026-12-01&to=2026-12-02&tz=ASIA%2FJERUSALEM')).json();
  assert.equal(lower.tz, 'Asia/Jerusalem');
  assert.deepEqual(upper, lower);
});

test('a run at exactly midnight is planned, in the month counts and in the day list', () => {
  policy('blog', '0 0 * * *');
  const listed = calendarDay({ date: '2026-12-21', tz: 'UTC' }, NOW).items.map(item => [item.siteName, item.at]);
  assert.deepEqual(listed.find(entry => entry[0] === 'blog'), ['blog', '2026-12-21T00:00:00.000Z']);
  assert.equal(listed.length, 3);
  const month = calendarRange({ from: '2026-12-21', to: '2026-12-22', tz: 'UTC' }, NOW);
  assert.equal(day(month, '2026-12-21').planned, 3);
  assert.equal(day(month, '2026-12-22').planned, 3);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('an hourly app counts the same in every cell and in the day list for the whole window', () => {
  policy('blog', '0 * * * *');
  const body = calendarRange({ from: '2026-11-29', to: '2027-01-09', tz: 'UTC' }, NOW);
  assert.equal(body.truncated, false);
  for (const date of ['2026-12-21', '2026-12-25', '2027-01-05', '2027-01-09']) {
    assert.equal(day(body, date).planned, 26, date);
    assert.equal(calendarDay({ date, tz: 'UTC' }, NOW).items.length, 26, date);
  }
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('an unknown option gets a plain message', async () => {
  const body = await (await admin('/calendar?from=2026-12-01&to=2026-12-31&tz=UTC&extra=1')).json();
  assert.equal(body.error, 'Unknown option: extra.');
  const bad = await (await admin('/calendar/day?date=2026-12-32&tz=UTC')).json();
  assert.doesNotMatch(bad.error, /^:/);
});

test('a half-hour daylight saving change does not stop the planned runs', () => {
  policy('blog', '0 * * * *', 'Australia/Lord_Howe');
  const now = Date.parse('2027-03-31T00:00:00Z');
  const body = calendarRange({ from: '2027-03-30', to: '2027-04-12', tz: 'UTC' }, now);
  assert.equal(body.truncated, false);
  for (const date of ['2027-04-03', '2027-04-04', '2027-04-05', '2027-04-08', '2027-04-12']) {
    const listed = calendarDay({ date, tz: 'UTC' }, now).items;
    assert.equal(day(body, date).planned, listed.length, date);
    assert.ok(listed.filter(item => item.siteName === 'blog').length >= 24, date);
  }
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a stored schedule zone this server does not know is not planned, and the app is named instead', () => {
  policy('blog', '0 3 * * *', 'Mars/Base');
  const listed = calendarDay({ date: '2026-12-21', tz: 'UTC' }, NOW);
  assert.equal(listed.items.some(item => item.siteName === 'blog'), false, 'no run is guessed in UTC');
  assert.deepEqual(listed.unplanned, [{ siteId: sites.blog, siteName: 'blog', serverName: 'server-b', reason: 'unknown_zone' }]);
  const month = calendarRange({ from: '2026-12-21', to: '2026-12-22', tz: 'UTC' }, NOW);
  assert.equal(day(month, '2026-12-21').planned, 2);
  assert.deepEqual(month.unplanned.map(entry => [entry.siteName, entry.reason]), [['blog', 'unknown_zone']]);
  db.prepare('UPDATE policies SET timezone=?,schedule=? WHERE site_id=?').run('UTC', 'not a schedule', sites.blog);
  assert.deepEqual(calendarRange({ from: '2026-12-21', to: '2026-12-22', tz: 'UTC' }, NOW).unplanned.map(entry => [entry.siteName, entry.reason]), [['blog', 'invalid_schedule']]);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a run inside a half-hour spring-forward gap is planned, shifted like the scheduler runs it', () => {
  policy('blog', '0 2 * * *', 'Australia/Lord_Howe');
  const now = Date.parse('2027-09-29T00:00:00Z');
  const body = calendarRange({ from: '2027-09-29', to: '2027-10-06', tz: 'UTC' }, now);
  for (const date of ['2027-09-30', '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04']) {
    const listed = calendarDay({ date, tz: 'UTC' }, now).items.filter(item => item.siteName === 'blog');
    assert.equal(listed.length, 1, date);
    assert.equal(day(body, date).planned, calendarDay({ date, tz: 'UTC' }, now).items.length, date);
  }
  assert.deepEqual(calendarDay({ date: '2027-10-02', tz: 'UTC' }, now).items.filter(item => item.siteName === 'blog').map(item => item.at), ['2027-10-02T15:30:00.000Z']);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('when the clock goes back over a planned time, it runs once at the first occurrence, in the calendar and the scheduler', async () => {
  const { nextRunAfter } = await import('../src/next-run.js');
  policy('blog', '0 0 * * *', 'America/Havana');
  const now = Date.parse('2026-10-25T00:00:00Z');
  const runs = calendarDay({ date: '2026-11-01', tz: 'America/Havana' }, now).items.filter(item => item.siteName === 'blog').map(item => item.at);
  assert.deepEqual(runs, [nextRunAfter('0 0 * * *', 'America/Havana', new Date('2026-10-31T04:00:30Z')).toISOString()]);
  assert.deepEqual(runs, ['2026-11-01T04:00:00.000Z']);
  assert.equal(day(calendarRange({ from: '2026-10-31', to: '2026-11-02', tz: 'America/Havana' }, now), '2026-11-01').planned, calendarDay({ date: '2026-11-01', tz: 'America/Havana' }, now).items.length);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a two-hour spring-forward gap plans one run for a daily time', () => {
  policy('blog', '0 2 * * *', 'Antarctica/Troll');
  const now = Date.parse('2027-03-20T00:00:00Z');
  assert.deepEqual(calendarDay({ date: '2027-03-28', tz: 'Antarctica/Troll' }, now).items.filter(item => item.siteName === 'blog').map(item => item.at), ['2027-03-28T01:00:00.000Z']);
  assert.equal(day(calendarRange({ from: '2027-03-27', to: '2027-03-29', tz: 'Antarctica/Troll' }, now), '2027-03-28').planned, calendarDay({ date: '2027-03-28', tz: 'Antarctica/Troll' }, now).items.length);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a schedule saved before time zones were required is planned in UTC', () => {
  policy('blog', '0 3 * * *', '');
  const listed = calendarDay({ date: '2026-12-21', tz: 'UTC' }, NOW);
  assert.deepEqual(listed.items.filter(item => item.siteName === 'blog').map(item => item.at), ['2026-12-21T03:00:00.000Z']);
  assert.deepEqual(listed.unplanned, []);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a day counts the same planned runs whichever month is shown', () => {
  const extra = [];
  try {
    for (let index = 1; index <= 30; index++) {
      const siteId = randomUUID(); extra.push(siteId);
      db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverA, `zz-hourly-${index}`, '{}', iso(NOW - 90 * 86400_000));
      db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,1,?,?,7)').run(siteId, `${index} * * * *`, 'Europe/Berlin');
    }
    const december = calendarRange({ from: '2026-11-29', to: '2027-01-09', tz: 'UTC' }, NOW), january = calendarRange({ from: '2026-12-27', to: '2027-02-06', tz: 'UTC' }, NOW);
    for (const date of ['2026-12-27', '2026-12-31', '2027-01-09']) {
      assert.equal(day(december, date).planned, day(january, date).planned, date);
      assert.equal(day(december, date).planned, 30 * 24 + 2, date);
      assert.equal(calendarDay({ date, tz: 'UTC' }, NOW).total, 30 * 24 + 2, date);
    }
    assert.equal(december.truncated, false);
  } finally {
    for (const siteId of extra) { db.prepare('DELETE FROM policies WHERE site_id=?').run(siteId); db.prepare('DELETE FROM sites WHERE id=?').run(siteId); }
  }
});

test('a day with more runs than can be listed is marked as capped, the same in every view', () => {
  policy('blog', '* * * * *');
  const december = calendarRange({ from: '2026-11-29', to: '2027-01-09', tz: 'UTC' }, NOW), january = calendarRange({ from: '2026-12-27', to: '2027-02-06', tz: 'UTC' }, NOW);
  assert.equal(day(december, '2026-12-31').capped, true);
  assert.equal(day(december, '2026-12-31').planned, day(january, '2026-12-31').planned);
  assert.equal(day(december, '2026-12-19').capped, false);
  assert.equal(calendarDay({ date: '2026-12-31', tz: 'UTC' }, NOW).truncated, true);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('a long failure reason is cut at a word with an ellipsis, and the full text is kept', () => {
  const words = 'The storage server refused the upload because the bucket policy denies writes from this address range; check the bucket policy and the access key permissions, then run the backup again so the next copy is saved';
  const jobId = job('shop-db', 'failed', '2026-12-11T02:30:30.000Z', { error: words });
  const item = calendarDay({ date: '2026-12-11', tz: 'UTC' }, NOW).items.find(entry => entry.jobId === jobId);
  assert.ok(item.reason.endsWith('…'), item.reason);
  const kept = item.reason.slice(0, -1);
  assert.ok(words.startsWith(kept) && /^[\s,.;:]/.test(words.slice(kept.length)) && !/[\s,;]$/.test(kept), item.reason);
  assert.ok(item.reason.length <= 161);
  assert.equal(item.reasonFull, words);
  assert.equal(calendarDay({ date: '2026-12-14', tz: 'UTC' }, NOW).items.find(entry => entry.state === 'failed').reasonFull, null);
});

test('the planning budget is shared, so every app is listed and the page says when some runs are left out', () => {
  const extra = [];
  for (let index = 1; index <= 8; index++) {
    const siteId = randomUUID(); extra.push(siteId);
    db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverA, `zz-busy-${index}`, '{}', iso(NOW - 90 * 86400_000));
    db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,1,?,?,7)').run(siteId, '*/5 * * * *', 'UTC');
  }
  const body = calendarRange({ from: '2026-11-29', to: '2027-01-09', tz: 'UTC' }, NOW);
  assert.equal(body.truncated, true);
  const listed = calendarDay({ date: '2026-12-21', tz: 'UTC' }, NOW).items;
  for (const name of ['wiki', 'photos', 'zz-busy-1', 'zz-busy-8']) assert.ok(listed.some(item => item.siteName === name), name);
  assert.equal(listed.filter(item => item.siteName === 'wiki').length, 1);
  for (const siteId of extra) db.prepare('DELETE FROM policies WHERE site_id=?').run(siteId);
});

test('both signed-in roles read the calendar and the day list', async () => {
  for (const who of [admin, operator]) {
    const response = await who('/calendar?from=2026-12-01&to=2026-12-31&tz=Asia%2FJerusalem');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.days.length, 31);
    assert.equal(body.tz, 'Asia/Jerusalem');
    const dayResponse = await who('/calendar/day?date=2026-12-14&tz=UTC');
    assert.equal(dayResponse.status, 200);
    assert.equal((await dayResponse.json()).items.length, 3);
  }
});

test('the calendar needs a signed-in user', async () => {
  const response = await fetch(base + '/calendar?from=2026-12-01&to=2026-12-31&tz=UTC');
  assert.equal(response.status, 401);
  assert.equal((await fetch(base + '/calendar/day?date=2026-12-01&tz=UTC')).status, 401);
});

test('bad input is rejected with 400', async () => {
  const bad = [
    '/calendar?from=2026-12-01&to=2027-01-12&tz=UTC',
    '/calendar?from=2026-12-02&to=2026-12-01&tz=UTC',
    '/calendar?from=2026-12-01&to=2026-12-31&tz=Not%2FAZone',
    '/calendar?from=2026-12-01&to=2026-12-31',
    '/calendar?from=2026-13-01&to=2026-12-31&tz=UTC',
    '/calendar?from=2026-02-30&to=2026-03-10&tz=UTC',
    '/calendar?from=20261201&to=2026-12-31&tz=UTC',
    '/calendar?from=2026-12-01&from=2026-12-02&to=2026-12-31&tz=UTC',
    '/calendar?from=2026-12-01&to=2026-12-31&tz=UTC&extra=1',
    '/calendar?from=1999-12-01&to=1999-12-31&tz=UTC',
    '/calendar/day?date=2026-12-32&tz=UTC',
    '/calendar/day?date=2026-12-01&tz=',
    '/calendar/day?date=2026-12-01&tz=Mars%2FBase'
  ];
  for (const route of bad) assert.equal((await admin(route)).status, 400, route);
  assert.equal((await admin('/calendar?from=2026-12-01&to=2027-01-11&tz=UTC')).status, 200);
});

test('the 42 day limit counts days, not hours, across a daylight saving change', async () => {
  assert.equal((await admin('/calendar?from=2027-03-01&to=2027-04-11&tz=America%2FNew_York')).status, 200);
  assert.equal((await admin('/calendar?from=2027-03-01&to=2027-04-12&tz=America%2FNew_York')).status, 400);
});

test('the calendar is rate limited on its own', async () => {
  let blocked = null;
  for (let call = 0; call < 140 && !blocked; call++) { const response = await admin('/calendar/day?date=2026-12-14&tz=UTC'); if (response.status === 429) blocked = response; }
  assert.ok(blocked, 'a flood of calendar calls is refused');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('daily runs across a half-hour clock change are all planned, quickly, and repeat calls are cheap', () => {
  db.prepare('UPDATE policies SET schedule=?,timezone=? WHERE site_id=?').run('15 2 * * *', 'Australia/Lord_Howe', sites.photos);
  policy('blog', '0 2 * * *', 'Australia/Lord_Howe');
  const now = Date.parse('2027-03-31T00:00:00Z'), range = { from: '2027-03-30', to: '2027-04-12', tz: 'UTC' };
  const started = performance.now();
  const body = calendarRange(range, now);
  assert.ok(performance.now() - started < 6000, 'planning across the change stays short');
  assert.equal(body.truncated, false);
  const again = performance.now();
  calendarRange(range, now);
  assert.ok(performance.now() - again < 250, 'a repeated request is answered from memory');
  for (const date of ['2027-04-03', '2027-04-04', '2027-04-05', '2027-04-12']) {
    const listed = calendarDay({ date, tz: 'UTC' }, now).items;
    assert.equal(day(body, date).planned, listed.length, date);
    for (const name of ['photos', 'blog']) assert.equal(listed.filter(item => item.siteName === name && item.kind === 'backup').length, 1, date + ' ' + name);
  }
  db.prepare('UPDATE policies SET schedule=?,timezone=? WHERE site_id=?').run('10 2 * * *', 'UTC', sites.photos);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(sites.blog);
});

test('ten apps sharing one daily time across a half-hour clock change are all planned, every day', () => {
  const extra = [];
  try {
    const now = Date.parse('2027-03-19T00:00:00Z'), range = { from: '2027-03-20', to: '2027-04-30', tz: 'UTC' };
    const baseline = calendarRange(range, now).days.reduce((sum, entry) => sum + entry.planned, 0);
    for (let index = 1; index <= 10; index++) {
      const siteId = randomUUID(); extra.push(siteId);
      db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverA, `zz-lord-${index}`, '{}', iso(NOW - 90 * 86400_000));
      db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,1,?,?,7)').run(siteId, '0 2 * * *', 'Australia/Lord_Howe');
    }
    const started = performance.now();
    const body = calendarRange(range, now);
    assert.ok(performance.now() - started < 5000, 'sharing a schedule costs one failure, not one per app');
    assert.equal(body.truncated, false);
    assert.equal(body.days.reduce((sum, entry) => sum + entry.planned, 0) - baseline, 420);
    for (const date of ['2027-03-25', '2027-04-03', '2027-04-10']) assert.equal(calendarDay({ date, tz: 'UTC' }, now).items.filter(item => item.siteName.startsWith('zz-lord-') && item.kind === 'backup').length, 10, date);
  } finally {
    for (const siteId of extra) { db.prepare('DELETE FROM policies WHERE site_id=?').run(siteId); db.prepare('DELETE FROM sites WHERE id=?').run(siteId); }
  }
});

test('fifty apps with different daily times in a half-hour clock change zone cost a bounded amount of work and say so', () => {
  const extra = [];
  try {
    for (let index = 1; index <= 50; index++) {
      const siteId = randomUUID(); extra.push(siteId);
      db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverA, `zz-lord-${index}`, '{}', iso(NOW - 90 * 86400_000));
      db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,1,?,?,7)').run(siteId, `${index} 2 * * *`, 'Australia/Lord_Howe');
    }
    const now = Date.parse('2027-03-31T00:00:00Z'), range = { from: '2027-03-30', to: '2027-04-12', tz: 'UTC' };
    const started = performance.now();
    const body = calendarRange(range, now);
    assert.ok(performance.now() - started < 8000, 'work stays bounded');
    assert.equal(body.truncated, true);
    assert.ok(day(body, '2027-03-31').planned >= 50, 'runs before the clock change are kept for every app');
    const again = performance.now();
    calendarRange(range, now);
    assert.ok(performance.now() - again < 250, 'a repeated request is answered from memory');
  } finally {
    for (const siteId of extra) { db.prepare('DELETE FROM policies WHERE site_id=?').run(siteId); db.prepare('DELETE FROM sites WHERE id=?').run(siteId); }
  }
});

test.after(() => { listener.close(); db.close?.(); });
