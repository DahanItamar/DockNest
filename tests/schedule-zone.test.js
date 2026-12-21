import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-schedule-zone-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { tickScheduler } = await import('../src/engine.js');
const { detectJobsAndMoves } = await import('../src/alerts/detect.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
const at = () => new Date().toISOString();

const userId = randomUUID(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, 'owner@example.invalid', 'fixture', 'fixture', '[]', at(), 'Owner', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const call = (route, method = 'GET', body) => fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
detectJobsAndMoves(new Date(Date.now() - 60_000).toISOString());

const serverId = randomUUID();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', '203.0.113.7', 22, 'root', 'fixture', '0'.repeat(64), at());
function plannedSite(name, schedule, timezone, nextRun) {
  const siteId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, '{}', at());
  db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention,next_run) VALUES(?,1,?,?,7,?)').run(siteId, schedule, timezone, nextRun);
  return siteId;
}
const nextRun = siteId => db.prepare('SELECT next_run FROM policies WHERE site_id=?').get(siteId).next_run;
const queued = siteId => db.prepare("SELECT count(*) AS n FROM jobs WHERE site_id=? AND type='backup'").get(siteId).n;
const finishAll = (siteId, when) => db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE site_id=? AND status='queued'").run(when, siteId);
const paused = siteId => db.prepare("SELECT detail FROM audit_events WHERE action='schedule.invalid' AND target=? ORDER BY created_at").all(siteId).map(row => JSON.parse(row.detail).reason);
const ticks = (siteId, times) => { for (const when of times) { tickScheduler(new Date(when)); finishAll(siteId, when); } };

test('an app whose schedule time zone this server does not know is paused once instead of backing up on every tick', () => {
  const siteId = plannedSite('zone-app', '0 2 * * *', 'Mars/Olympus_Mons', '2026-12-20T02:00:00.000Z');
  ticks(siteId, ['2026-12-20T02:01:00Z', '2026-12-20T02:02:00Z', '2026-12-20T02:03:00Z', '2026-12-21T02:01:00Z']);
  assert.equal(queued(siteId), 0, 'no backup is queued for a schedule that cannot be planned');
  assert.equal(nextRun(siteId), null, 'the schedule shows as not planned');
  assert.deepEqual(paused(siteId), ['unknown_zone'], 'the pause is recorded once');
});

test('an upgraded app with an unknown zone and a future next run is paused before that run', () => {
  const siteId = plannedSite('legacy-app', '0 2 * * *', 'Mars/Olympus_Mons', '2026-12-22T02:00:00.000Z');
  ticks(siteId, ['2026-12-21T12:00:00Z', '2026-12-22T02:01:00Z', '2026-12-23T02:01:00Z']);
  assert.equal(queued(siteId), 0);
  assert.equal(nextRun(siteId), null);
  assert.deepEqual(paused(siteId), ['unknown_zone']);
});

test('a stored schedule that cannot be read is paused once instead of backing up on every tick', () => {
  const siteId = plannedSite('broken-app', 'not a schedule', 'UTC', '2026-12-20T02:00:00.000Z');
  ticks(siteId, ['2026-12-20T02:01:00Z', '2026-12-20T02:02:00Z', '2026-12-20T02:03:00Z']);
  assert.equal(queued(siteId), 0);
  assert.equal(nextRun(siteId), null);
  assert.deepEqual(paused(siteId), ['invalid_schedule']);
});

test('a paused schedule raises one clear notification that asks for a time zone', () => {
  const siteId = plannedSite('notice-app', '0 2 * * *', 'Mars/Olympus_Mons', '2026-12-20T02:00:00.000Z');
  ticks(siteId, ['2026-12-20T02:01:00Z']);
  detectJobsAndMoves();
  ticks(siteId, ['2026-12-20T02:05:00Z', '2026-12-20T02:09:00Z']);
  detectJobsAndMoves();
  const rows = db.prepare("SELECT title,body,link,count FROM notifications WHERE user_id=? AND body LIKE '%notice-app%'").all(userId);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].title, 'Backups paused');
  assert.equal(rows[0].count, 1);
  assert.match(rows[0].body, /^notice-app on server-a .*time zone.*does not know/);
  assert.match(rows[0].body, /[Cc]hoose a time zone/);
  assert.equal(rows[0].link, 'route:Apps & Schedules');
});

test('saving an unknown time zone is refused, and choosing a real one plans the app again', async () => {
  const siteId = plannedSite('fix-app', '0 2 * * *', 'Mars/Olympus_Mons', null);
  tickScheduler(new Date());
  const refused = await call(`/sites/${siteId}/policy`, 'POST', { enabled: true, schedule: '0 2 * * *', timezone: 'Mars/Olympus_Mons', retention: 7 });
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error, 'Choose a valid time zone.');
  const state = await (await call('/state')).json();
  assert.equal(state.policies.find(policy => policy.siteId === siteId).zoneUnknown, true);
  const saved = await call(`/sites/${siteId}/policy`, 'POST', { enabled: true, schedule: '0 2 * * *', timezone: 'Europe/Berlin', retention: 7 });
  assert.equal(saved.status, 200);
  assert.ok(nextRun(siteId));
  const after = await (await call('/state')).json();
  assert.equal(after.policies.find(policy => policy.siteId === siteId).zoneUnknown, false);
  tickScheduler(new Date(Date.parse(nextRun(siteId)) + 60_000));
  assert.equal(queued(siteId), 1);
});

test('pause records left by an older version neither flood the alerts nor hide a new pause', () => {
  const stormy = plannedSite('stormy-app', '0 2 * * *', 'Mars/Olympus_Mons', '2026-12-20T02:00:00.000Z');
  const quiet = plannedSite('quiet-app', '0 2 * * *', 'Mars/Olympus_Mons', '2026-12-20T02:00:00.000Z');
  const legacy = db.prepare('INSERT INTO audit_events VALUES (?,?,?,?,?,?)'), start = Date.now();
  for (let index = 0; index < 300; index++) {
    legacy.run(randomUUID(), 'scheduler', 'schedule.invalid', stormy, '{}', new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString());
    legacy.run(randomUUID(), 'scheduler', 'schedule.invalid', stormy, '{}', new Date(start + index).toISOString());
  }
  for (let index = 0; index < 5; index++) legacy.run(randomUUID(), 'scheduler', 'schedule.invalid', quiet, '{}', new Date(start + index).toISOString());
  ticks(stormy, ['2026-12-20T02:01:00Z', '2026-12-20T02:02:00Z', '2026-12-21T02:01:00Z']);
  for (let pass = 0; pass < 10; pass++) detectJobsAndMoves();
  for (const [siteId, name] of [[stormy, 'stormy-app'], [quiet, 'quiet-app']]) {
    assert.deepEqual(paused(siteId).filter(Boolean), ['unknown_zone'], name);
    const rows = db.prepare('SELECT title,count FROM notifications WHERE user_id=? AND body LIKE ?').all(userId, `%${name}%`);
    assert.deepEqual(rows.map(row => ({ ...row })), [{ title: 'Backups paused', count: 1 }], name);
  }
});

test('a schedule that is fixed and later loses its time zone again raises a new alert', () => {
  const siteId = plannedSite('again-app', '0 2 * * *', 'Mars/Olympus_Mons', '2026-12-20T02:00:00.000Z');
  ticks(siteId, ['2026-12-20T02:01:00Z']);
  db.prepare("UPDATE policies SET timezone='Europe/Berlin' WHERE site_id=?").run(siteId);
  ticks(siteId, ['2026-12-20T03:00:00Z']);
  assert.ok(nextRun(siteId));
  db.prepare("UPDATE policies SET timezone='Mars/Olympus_Mons' WHERE site_id=?").run(siteId);
  ticks(siteId, ['2026-12-20T04:00:00Z', '2026-12-20T05:00:00Z']);
  assert.deepEqual(paused(siteId), ['unknown_zone', 'unknown_zone']);
});

test('a schedule saved before time zones were required runs in UTC and is not paused', async () => {
  const siteId = plannedSite('blank-app', '0 2 * * *', '', '2026-12-20T02:00:00.000Z');
  ticks(siteId, ['2026-12-20T02:01:00Z']);
  assert.equal(queued(siteId), 1);
  assert.equal(nextRun(siteId), '2026-12-21T02:00:00.000Z');
  assert.deepEqual(paused(siteId), []);
  const state = await (await call('/state')).json();
  assert.equal(state.policies.find(policy => policy.siteId === siteId).zoneUnknown, false);
});

test.after(() => { listener.close(); db.close?.(); });
