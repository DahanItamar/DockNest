import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-restore-tests-summary-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { createToken } = await import('../src/api-tokens/tokens.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
test.after(() => listener.close());

const iso = offset => new Date(Date.parse('2026-12-01T08:00:00.000Z') + offset * 60_000).toISOString();
function user(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', iso(0), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  const call = (route = '/restore-tests/summary') => fetch(base + route, { headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf' } });
  call.id = userId;
  return call;
}
const admin = user('admin'), operator = user('operator');

const liveServer = randomUUID(), testServer = randomUUID();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(liveServer, 'Live box', '192.0.2.44', 22, 'root', 'private-key-fixture', '0'.repeat(64), iso(0));
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(testServer, 'Spare box', '192.0.2.45', 22, 'root', 'private-key-fixture', '0'.repeat(64), iso(0));
function site(name) {
  const siteId = randomUUID(), jobId = randomUUID(), backupId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, liveServer, name, JSON.stringify({ containers: [name + '-web'] }), iso(0));
  db.prepare("INSERT INTO policies VALUES (?,0,'0 2 * * *','UTC',7,NULL)").run(siteId);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, iso(0), iso(0), iso(0));
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, iso(0), join(directory, backupId + '.enc'), 4096, 'a'.repeat(64), JSON.stringify({ kind: 'docker', containers: [] }), 0, 1, iso(0));
  return { siteId, backupId };
}
function restoreTest({ siteId, backupId }, { at, result = null, reason = null, failedStep = null, startedAt = null, step = null, cleanup = null }) {
  const testId = randomUUID();
  db.prepare("INSERT INTO restore_tests(id,site_id,backup_id,backup_captured_at,server_id,trigger,limits,created_by,created_at,started_at,finished_at,result,reason,failed_step,step,restore_seconds,cleanup) VALUES(?,?,?,?,?,'manual',?,'fixture',?,?,?,?,?,?,?,?,?)")
    .run(testId, siteId, backupId, iso(0), testServer, JSON.stringify({ memoryMb: 1024, cpus: 1, timeLimitMinutes: 30, internet: true }), iso(at), startedAt, result ? iso(at + 5) : null, result, reason, failedStep, step, result ? 84 : null, cleanup);
  return testId;
}

const quiet = site('quiet-shop'), passed = site('passed-shop'), failed = site('failed-shop'), running = site('running-shop'), archived = site('archived-shop');
const oldPass = restoreTest(passed, { at: 1, result: 'passed', cleanup: 'done' });
const newPass = restoreTest(passed, { at: 20, result: 'passed', cleanup: 'done' });
const failedTest = restoreTest(failed, { at: 30, result: 'failed', reason: 'The database did not start in 30 minutes.', failedStep: 'check_health', cleanup: 'done' });
const earlier = restoreTest(running, { at: 2, result: 'couldnt_run', reason: 'The test server ran low on disk.', cleanup: 'done' });
const active = restoreTest(running, { at: 40, startedAt: iso(40), step: 'restore_copy' });
restoreTest(archived, { at: 3, result: 'passed', cleanup: 'done' });
db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES (?,?)').run(archived.siteId, iso(50));

test('the summary returns the last result and any active test for every visible app in one response', async () => {
  const response = await operator();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ['sites']);
  assert.deepEqual(Object.keys(body.sites).sort(), [quiet, passed, failed, running].map(x => x.siteId).sort(), 'archived apps are left out');
  assert.deepEqual(body.sites[quiet.siteId], { last: null, active: null });
  assert.equal(body.sites[passed.siteId].last.id, newPass);
  assert.notEqual(body.sites[passed.siteId].last.id, oldPass);
  assert.deepEqual(Object.keys(body.sites[passed.siteId].last).sort(), ['failedStep', 'finishedAt', 'id', 'reason', 'recovery', 'restoreSeconds', 'result', 'serverName']);
  assert.deepEqual(body.sites[failed.siteId], { last: { id: failedTest, result: 'failed', finishedAt: iso(35), restoreSeconds: 84, recovery: null, failedStep: 'check_health', reason: 'The database did not start in 30 minutes.', serverName: 'Spare box' }, active: null });
  assert.equal(body.sites[running.siteId].last.id, earlier);
  assert.deepEqual(body.sites[running.siteId].active, { id: active, state: 'running', step: 'restore_copy', waiting: null });
  assert.equal((await (await admin()).json()).sites[running.siteId].active.id, active);
});

test('the summary matches the last result and active test of the per-app card', async () => {
  const body = await (await operator()).json();
  for (const { siteId } of [quiet, passed, failed, running]) {
    const card = await (await operator(`/sites/${siteId}/restore-tests`)).json();
    const { internet: _internet, source: _source, ...last } = card.last ?? {};
    assert.deepEqual(body.sites[siteId].last, card.last ? last : null);
    assert.deepEqual(body.sites[siteId].active, card.active);
  }
});

test('the summary has no secret or host fields', async () => {
  const text = await (await operator()).text();
  for (const secret of ['192.0.2.', 'private-key-fixture', 'root', '0'.repeat(64), 'limits', 'memoryMb', 'internet', 'host', 'backupId', 'createdBy', 'fixture']) assert.ok(!text.includes(secret), `no ${secret} in the summary`);
});

test('the summary needs a session and refuses API tokens like every other non-automation route', async () => {
  const signedOut = await fetch(base + '/restore-tests/summary');
  assert.equal(signedOut.status, 401);
  const { token } = createToken({ name: 'summary-probe', apps: [passed.siteId], actions: ['backup', 'restore-test'], expiresInDays: 10 }, admin.id);
  const refused = await fetch(base + '/restore-tests/summary', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(refused.status, 403);
  const body = await refused.json();
  assert.equal(body.code, 'TOKEN_SCOPE');
  assert.ok(!JSON.stringify(body).includes(passed.siteId));
});

test('finding the apps with a failed restore test reads them through an index', async () => {
  const { failedTestSites } = await import('../src/restore-tests/views.js');
  const prepare = db.prepare, seen = [];
  db.prepare = sql => { seen.push(sql); return prepare.call(db, sql); };
  try { failedTestSites(); } finally { delete db.prepare; }
  assert.equal(seen.length, 1);
  const plan = prepare.call(db, 'EXPLAIN QUERY PLAN ' + seen[0]).all().map(row => row.detail);
  assert.equal(plan.filter(detail => /^SEARCH restore_tests USING COVERING INDEX restore_tests_site_result /.test(detail)).length >= 2, true, plan.join('\n'));
  assert.equal(plan.some(detail => /^SCAN restore_tests\b/.test(detail)), false, plan.join('\n'));
});

test('the app state marks an app whose newest finished restore test failed, for every role', async () => {
  const history = (name, ...results) => {
    const made = site(name);
    results.forEach((result, index) => restoreTest(made, result === 'running' ? { at: 100 + index * 10, startedAt: iso(100 + index * 10), step: 'restore_copy' } : { at: 100 + index * 10, result, cleanup: 'done' }));
    return made.siteId;
  };
  const expected = new Map([
    [history('untested'), false],
    [history('broke', 'passed', 'failed'), true],
    [history('mended', 'failed', 'passed'), false],
    [history('broke-then-cancelled', 'failed', 'cancelled'), true],
    [history('broke-then-could-not-run', 'failed', 'couldnt_run'), true],
    [history('only-cancelled', 'cancelled', 'couldnt_run'), false],
  ]);
  db.prepare("UPDATE restore_tests SET result='cancelled',cleanup='done',finished_at=? WHERE result IS NULL").run(iso(90));
  expected.set(history('broke-then-running', 'failed', 'running'), true);
  for (const call of [admin, operator]) {
    const { sites } = await (await call('/state')).json();
    for (const [siteId, failed] of expected) assert.equal(sites.find(x => x.id === siteId).restoreTestFailed === true, failed, sites.find(x => x.id === siteId).name);
  }
});
