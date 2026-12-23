import { listenAllowed } from './listen-allowed.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const root = await mkdtemp(join(tmpdir(), 'docknest-full-history-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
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
const request = (path, token = admin) => fetch(base + path, { headers: token ? { Cookie: 'dbm_session=' + token } : {} });
const get = async (path, token) => { const response = await request(path, token), body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body)); return body; };

const serverId = id();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'web-1', 'web-1.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at(0));
function addSite(name) { const siteId = id(); db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, name, '{"containers":["app"]}', at(0)); return siteId; }
function addJob(siteId, minute, { type = 'backup', status = 'completed', details = {} } = {}) {
  const jobId = id();
  db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, at(minute), JSON.stringify(details));
  return jobId;
}
function addBackup(siteId, minute, { size = 100, downtimeSeconds, chain } = {}) {
  const backupId = id(), jobId = addJob(siteId, minute, { details: { backupId, downtimeSeconds } });
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,?,0,1,?)').run(backupId, siteId, jobId, at(minute), join(root, 'private-' + backupId), size, 'a'.repeat(64), JSON.stringify({ downtimeSeconds }), at(minute));
  if (chain) db.prepare('INSERT INTO backup_chain_links(backup_id,backup_kind,chain_id,parent_id,chain_position) VALUES(?,?,?,?,?)').run(backupId, chain.parentId ? 'incremental' : 'full', chain.id, chain.parentId ?? null, chain.position);
  return backupId;
}
const quiet = addSite('Quiet Café'), chained = addSite('Chained'), busy = addSite('Busy'), locked = addSite('Locked'), failing = addSite('Failing'), archived = addSite('Archived');
const quietBackups = Array.from({ length: 60 }, (_, index) => addBackup(quiet, 10 + index, { size: 10, downtimeSeconds: 42 }));
const chainId = id(), full = addBackup(chained, 5, { chain: { id: chainId, position: 0 } });
const archivedBackup = addBackup(archived, 6); db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(archived, at(7));
const lockedJob = addJob(locked, 80, { status: 'recovery_required' }), waitingEdit = addJob(locked, 81, { type: 'site-edit', status: 'edit_waiting' }), oldTest = addJob(locked, 82, { type: 'restore-test', status: 'recovery_required' });
const oldFailure = addJob(failing, 83, { status: 'failed' }), replaced = addJob(quiet, 9, { status: 'failed' });
db.exec('BEGIN');
for (let index = 0; index < 1100; index++) addBackup(busy, 100 + index * 2);
db.exec('COMMIT');
const increment = addBackup(chained, 5000, { chain: { id: chainId, position: 1, parentId: full } });
const orphan = addBackup(chained, 5001, { chain: { id: id(), position: 1, parentId: id() } });

test('every backup of a quiet app is reachable page by page with the app filter', async () => {
  assert.equal((await get('/state')).backups.some(backup => backup.siteId === quiet), false);
  const items = []; let cursor = null;
  do { const page = await get(`/backups?siteId=${quiet}&limit=25` + (cursor ? '&cursor=' + cursor : ''), operator); items.push(...page.items); cursor = page.nextCursor; } while (cursor);
  assert.deepEqual(items.map(item => item.id), [...quietBackups].reverse());
  assert.equal(items.every(item => item.siteId === quiet && item.path === undefined && item.verification && item.restoreTest), true);
});
test('the app totals count every backup, removed apps included', async () => {
  const { apps } = await get('/backups/apps', operator), of = siteId => apps.find(item => item.siteId === siteId);
  assert.deepEqual(of(quiet), { siteId: quiet, count: 60, bytes: 600, latestCapturedAt: at(69) });
  assert.equal(of(busy).count, 1100);
  assert.equal(of(archived).count, 1);
  assert.equal(of(locked), undefined);
  assert.deepEqual(apps.map(item => item.latestCapturedAt), apps.map(item => item.latestCapturedAt).toSorted().reverse());
});
test('a search looks through every backup by app name, app id, backup id and time', async () => {
  const ids = async search => (await get('/backups?limit=200&search=' + encodeURIComponent(search))).items.map(item => item.id);
  assert.deepEqual(await ids('quiet CAFÉ'), [...quietBackups].reverse());
  assert.deepEqual(await ids(archivedBackup.toUpperCase()), [archivedBackup]);
  assert.deepEqual(await ids(archived), [archivedBackup]);
  assert.deepEqual(await ids('2026-01-01T00:05'), [full]);
  assert.deepEqual(await ids('%'), []);
  assert.deepEqual(await ids('nothing like this'), []);
  assert.deepEqual(await ids('café  2026-01-01T00:1'), quietBackups.slice(0, 10).reverse(), 'each word is matched on its own, in any order');
  assert.deepEqual(await ids('2026-01-01T00:1 quiet'), quietBackups.slice(0, 10).reverse());
  assert.deepEqual(await ids('quiet busy'), [], 'every word has to match');
  const first = await get(`/backups?siteId=${quiet}&search=quiet&limit=59`), second = await get(`/backups?siteId=${quiet}&search=quiet&limit=59&cursor=${first.nextCursor}`);
  assert.deepEqual(second.items.map(item => item.id), [quietBackups[0]]);
});
test('a search finds a date the way the page shows it, in the time zone of the browser', async () => {
  const count = async (search, zone = '') => (await get('/backups?limit=200&search=' + encodeURIComponent(search) + zone)).items.length;
  assert.equal(await count('quiet 01/01/2026'), 60);
  assert.equal(await count('quiet 01/2026'), 60);
  assert.equal(await count('quiet 31/12/2025'), 0);
  assert.equal(await count('quiet 31/12/2025', '&timeZone=America%2FNew_York'), 60);
  assert.equal(await count('quiet 2026-01-01', '&timeZone=America%2FNew_York'), 60);
  assert.equal(await count('quiet 01/01/2026', '&timeZone=Not%2FAZone'), 60);
  assert.equal((await request('/backups?search=a&timeZone=' + 'a'.repeat(65))).status, 400);
});
test('the dates of the backups are read once per search, and only for a date', async () => {
  const prepare = db.prepare, reads = async search => {
    let count = 0;
    db.prepare = function (sql, ...rest) { if (/^SELECT id,captured_at FROM backups/.test(sql)) count++; return prepare.call(this, sql, ...rest); };
    try { await get('/backups?limit=1&search=' + encodeURIComponent(search)); } finally { db.prepare = prepare; }
    return count;
  };
  assert.deepEqual([await reads('01/01/2026 01/2026 /2026 1/1'), await reads('quiet 2026-01')], [1, 0]);
});
test('a search takes eight different words and refuses more instead of answering wrongly', async () => {
  const eight = 'quiet café 2026 01 2026-01 t00 00: 01-01';
  assert.equal((await get('/backups?search=' + encodeURIComponent(eight + ' QUIET'))).items.length > 0, true);
  const response = await request('/backups?search=' + encodeURIComponent(eight + ' -01'));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /up to 8 different words/);
});
test('the filters are validated and need a session', async () => {
  for (const query of ['siteId=', 'siteId=' + 'a'.repeat(65), "siteId='%20OR%201", 'siteId=a&siteId=b', 'chainId=..%2F', 'search=' + 'a'.repeat(121)]) { const response = await request('/backups?' + query); assert.equal(response.status, 400, query); }
  assert.deepEqual((await get('/backups?siteId=' + id())).items, []);
  for (const path of ['/backups/apps', '/backups?siteId=' + quiet]) assert.equal((await request(path, null)).status, 401);
});
test('a backup knows its real parent even when the parent is outside the list', async () => {
  const { backups } = await get('/state'), of = backupId => backups.find(item => item.id === backupId);
  assert.equal(of(full), undefined);
  assert.equal(of(increment).parentCapturedAt, at(5));
  assert.equal(of(orphan).parentCapturedAt, null);
  assert.deepEqual((await get('/backups?chainId=' + chainId)).items.map(item => item.id), [increment, full]);
});
test('jobs that still need a person stay in the list, and replaced failures do not', async () => {
  const { jobs, limited } = await get('/state', operator), ids = jobs.map(job => job.id);
  for (const jobId of [lockedJob, waitingEdit, oldTest, oldFailure]) assert.equal(ids.filter(item => item === jobId).length, 1);
  assert.equal(ids.includes(replaced), false);
  assert.equal(jobs.length, 504);
  assert.deepEqual(jobs.map(job => job.createdAt), jobs.map(job => job.createdAt).toSorted().reverse());
  assert.deepEqual(limited, { backups: true, jobs: true });
});
test('the state of an app has the downtime of its last backup', async () => {
  const { backupStates } = await get('/state');
  assert.equal(backupStates[quiet].lastBackup.downtimeSeconds, 42);
  assert.equal(backupStates[busy].lastBackup.downtimeSeconds, null);
});
test('the app filter and the job lookup use an index', () => {
  const plans = [], prepare = db.prepare;
  db.prepare = function (sql, ...rest) { const statement = prepare.call(this, sql, ...rest); if (/^SELECT/.test(sql)) { const all = statement.all.bind(statement); statement.all = (...values) => { plans.push(...prepare.call(db, 'EXPLAIN QUERY PLAN ' + sql).all(...values).map(row => [sql, row.detail])); return all(...values); }; } return statement; };
  let ofState;
  return get('/state').then(() => { ofState = plans.length; return get('/backups?siteId=' + quiet); }).finally(() => { db.prepare = prepare; }).then(() => {
    assert.ok(plans.slice(ofState).some(([, detail]) => /^SEARCH backups USING INDEX backups_site/.test(detail)), JSON.stringify(plans.slice(ofState)));
    assert.deepEqual(plans.filter(([, detail]) => /^SCAN (jobs|backups)(?! USING INDEX (jobs_created|backups_captured))/.test(detail)), []);
  });
});
