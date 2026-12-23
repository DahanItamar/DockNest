import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHmac, hkdfSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';

const directory = await mkdtemp(join(tmpdir(), 'docknest-api-tokens-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000', TRUST_PROXY: '127.0.0.1' });
const master = randomBytes(32);
await writeFile(process.env.MASTER_KEY_FILE, master.toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });

const layerPaths = new Map();
const originalUse = express.Router.prototype.use;
express.Router.prototype.use = function use(...args) {
  const path = typeof args[0] === 'string' ? args[0] : '/', before = this.stack.length, result = originalUse.apply(this, args);
  for (const layer of this.stack.slice(before)) layerPaths.set(layer, path);
  return result;
};
const { app } = await import('../src/server.js');
express.Router.prototype.use = originalUse;
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { migrations, migrate, compatFloor } = await import('../src/migrations.js');
const rt = await import('../src/restore-tests/engine.js');
const { tickApiTokenReminders } = await import('../src/api-tokens/reminders.js');
const { authenticate } = await import('../src/api-tokens/tokens.js');
const { auditActionLabel, auditActorLabel } = await import('../web/audit-labels.js');

const listener = await listenAllowed(app);
test.after(() => listener.close());
const base = `http://127.0.0.1:${listener.address().port}`;
const iso = () => new Date().toISOString();
rt.testTransport.remote = async () => { throw new Error('No remote server in this test'); };

function person(role, { authenticatedAt = Date.now() } = {}) {
  const userId = randomUUID(), cookie = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', iso(), role + '-' + userId.slice(0, 4), role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(cookie), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), authenticatedAt);
  const call = async (method, route, body) => { const response = await fetch(base + '/api' + route, { method, headers: { Cookie: 'dbm_session=' + cookie, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) }; };
  return Object.assign(call, { id: userId, cookie });
}
const admin = person('admin'), staleAdmin = person('admin', { authenticatedAt: Date.now() - 3600000 }), operator = person('operator');
let forwarded = 0;
async function bearer(method, route, token, { body, headers = {}, raw = false, from } = {}) {
  const response = await fetch(base + route, { method, headers: { ...(token === undefined ? {} : { Authorization: 'Bearer ' + token }), 'X-Forwarded-For': from ?? `198.51.100.${(forwarded++ % 250) + 1}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }) });
  const text = await response.text();
  let json = null; try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, headers: response.headers, body: json, text };
}

function server(label) {
  const serverId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, label, '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), iso());
  return serverId;
}
const manifest = { kind: 'docker', architecture: 'x86_64', containers: [{ Name: '/shop-web', State: { Running: true }, Config: { ExposedPorts: { '8080/tcp': {} } } }] };
function app_(label) {
  const live = server(label + '-live'), siteId = randomUUID(), jobId = randomUUID(), backupId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, live, label, JSON.stringify({ containers: ['shop-web'] }), iso());
  db.prepare("INSERT INTO policies VALUES (?,0,'0 2 * * *','UTC',7,NULL)").run(siteId);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, siteId, iso(), iso(), iso());
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, siteId, jobId, iso(), join(directory, backupId + '.enc'), 4096, 'a'.repeat(64), JSON.stringify(manifest), 0, 1, iso());
  return { siteId, live, testServer: server(label + '-test') };
}
const wiki = app_('wiki'), shop = app_('shop'), media = app_('media'), gone = app_('gone');
db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(gone.siteId, iso());
const testSettings = serverId => ({ enabled: false, cadence: 'weekly', serverId, allowLiveServer: false, allowInternet: false, timeLimitMinutes: 30, memoryMb: 1024, cpus: 1, probe: null });
assert.equal((await admin('PUT', `/sites/${shop.siteId}/restore-tests/settings`, testSettings(shop.testServer))).status, 200);

async function issue(body = {}) {
  db.exec("DELETE FROM rate_limits WHERE key LIKE 'token-create:%'");
  const result = await admin('POST', '/api-tokens', { name: 'nightly-script', apps: [wiki.siteId], actions: ['backup'], expiresInDays: 90, ...body });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return result.body;
}
const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name);
const counts = () => Object.fromEntries(tables().map(name => [name, db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n]));
const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
const quiet = () => db.exec("DELETE FROM rate_limits WHERE key LIKE 'api-token%'");

test('migration 30 only adds the token tables, is compatible, and a v29 database upgrades with its rows kept', () => {
  const entry = migrations.find(item => item.version === 30);
  assert.deepEqual(entry, { version: 30, name: 'api-tokens', compatible: true, up: entry.up });
  assert.equal(compatFloor(migrations), compatFloor(migrations, 29), 'older releases keep opening a database with token tables');
  const old = new DatabaseSync(':memory:');
  old.exec('PRAGMA foreign_keys=ON');
  migrate(old, { file: join(directory, 'old.sqlite'), list: migrations.filter(item => item.version <= 29), log: () => {} });
  old.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,role) VALUES('u','x@example.invalid','h','s','[]',1,'2026-01-01','admin')").run();
  const before = old.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')").all().map(row => row.name);
  migrate(old, { file: join(directory, 'old.sqlite'), list: migrations.filter(item => item.version <= 30), log: () => {} });
  const added = old.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')").all().map(row => row.name).filter(name => !before.includes(name) && !name.startsWith('sqlite_autoindex')).sort();
  assert.deepEqual(added, ['api_token_runs', 'api_token_runs_test', 'api_token_runs_token', 'api_token_sites', 'api_tokens', 'api_tokens_expiry'].filter(name => !before.includes(name)).sort());
  assert.equal(old.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  assert.equal(old.prepare('SELECT COUNT(*) AS n FROM api_tokens').get().n, 0, 'nothing changes until an administrator creates a token');
  assert.throws(() => old.prepare("INSERT INTO api_tokens(id,name,salt,secret_hash,can_backup,can_test,created_by,created_at,expires_at) VALUES('0123456789abcdef','x',?,?,0,0,'u','t','t')").run('a'.repeat(32), 'b'.repeat(64)), /CHECK/, 'a token needs at least one action');
});

test('only an administrator with a fresh sign-in check can issue a token; input is strict and an expiry is required', async () => {
  assert.equal((await operator('GET', '/api-tokens')).status, 403);
  assert.equal((await operator('POST', '/api-tokens', { name: 'x', apps: [wiki.siteId], actions: ['backup'], expiresInDays: 30 })).status, 403);
  const stale = await staleAdmin('POST', '/api-tokens', { name: 'x', apps: [wiki.siteId], actions: ['backup'], expiresInDays: 30 });
  assert.deepEqual([stale.status, stale.body.code], [403, 'REAUTH_REQUIRED']);
  const anonymous = await fetch(base + '/api/api-tokens', { headers: {} });
  assert.equal(anonymous.status, 401);
  const bad = async (body, pattern) => { db.exec("DELETE FROM rate_limits WHERE key LIKE 'token-create:%'"); const result = await admin('POST', '/api-tokens', { name: 'x', apps: [wiki.siteId], actions: ['backup'], expiresInDays: 30, ...body }); assert.equal(result.status, 400, JSON.stringify(body)); if (pattern) assert.match(result.body.error, pattern); };
  await bad({ expiresInDays: undefined }, /expires/);
  await bad({ expiresInDays: 0 });
  await bad({ expiresInDays: 366 }, /365/);
  await bad({ expiresInDays: 30.5 });
  await bad({ expiresInDays: null });
  await bad({ apps: [] }, /at least one app/);
  await bad({ apps: ['all'] });
  await bad({ apps: [wiki.siteId, wiki.siteId] });
  await bad({ apps: [gone.siteId] }, /no longer exists/);
  await bad({ apps: [randomUUID()] }, /no longer exists/);
  await bad({ actions: [] }, /at least one action/);
  await bad({ actions: ['restore'] });
  await bad({ name: '   ' }, /name/);
  await bad({ name: 'x'.repeat(61) });
  await bad({ scope: 'admin' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM api_tokens').get().n, 0);
});

test('the raw token is returned once with no-store; only a salted HMAC with a key derived from the master key is stored', async () => {
  const result = await admin('POST', '/api-tokens', { name: '  nightly\u202e-script\u0007 ', apps: [wiki.siteId, shop.siteId], actions: ['backup', 'restore-test'], expiresInDays: 30 });
  assert.equal(result.status, 201);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.headers.get('set-cookie'), null);
  const match = /^dnt_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/.exec(result.body.token);
  assert.ok(match, 'token format dnt_<id>_<secret>');
  assert.equal(result.body.item.name, 'nightly-script', 'control and direction characters are removed from the name');
  assert.deepEqual(result.body.item.actions, ['backup', 'restore-test']);
  assert.equal(Math.round((Date.parse(result.body.item.expiresAt) - Date.now()) / 86400000), 30);
  const row = db.prepare('SELECT * FROM api_tokens WHERE id=?').get(match[1]);
  const pepper = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), 'docknest-api-token', 32));
  assert.equal(row.secret_hash, createHmac('sha256', pepper).update(Buffer.from(row.salt, 'hex')).update(match[2]).digest('hex'));
  assert.ok(!JSON.stringify(row).includes(match[2]), 'the secret is never stored');
  const list = await admin('GET', '/api-tokens');
  assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.body).includes(match[2]));
  for (const field of ['salt', 'secret_hash', 'secretHash', 'token']) assert.ok(!(field in list.body.tokens[0]), field);
  const second = await issue({ name: 'second' });
  assert.notEqual(db.prepare('SELECT salt FROM api_tokens WHERE id=?').get(second.item.id).salt, row.salt, 'every token has its own salt');
  const audit = db.prepare("SELECT * FROM audit_events WHERE action='api_token.created' AND target=?").get(match[1]);
  assert.equal(audit.actor, admin.id);
  assert.ok(!audit.detail.includes(match[2]));
});

test('deny by default: every /api route refuses a valid token with 403 and a bad one with 401, with no change but one audit row', async () => {
  const walker = await issue({ name: 'walker', apps: [wiki.siteId, shop.siteId], actions: ['backup', 'restore-test'] }), valid = walker.token, validId = walker.item.id;
  const wrong = `dnt_${'e'.repeat(16)}_${valid.slice(21)}`;
  const routes = [];
  const join_ = (prefix, path) => (prefix.replace(/\/$/, '') + (path === '/' ? '' : path)) || '/';
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) for (const path of [layer.route.path].flat()) { if (typeof path === 'string') for (const method of Object.keys(layer.route.methods).filter(name => name !== '_all')) routes.push([method.toUpperCase(), join_(prefix, path)]); }
      else if (layer.handle?.stack && layerPaths.has(layer)) walk(layer.handle.stack, join_(prefix, layerPaths.get(layer)));
    }
  };
  walk(app.router.stack, '');
  const concrete = path => path.replace(/\{[^}]*\}/g, '').replace(/:[A-Za-z]+/g, wiki.siteId);
  const api = [...new Set(routes.filter(([, path]) => /^\/api(\/|$)/.test(path)).map(([method, path]) => method + ' ' + concrete(path)))].map(line => line.split(' '));
  assert.ok(api.length > 150, `found ${api.length} /api routes`);
  const allowed = new Set([`POST /api/automation/apps/${wiki.siteId}/backup`, `POST /api/automation/apps/${wiki.siteId}/restore-test`, `GET /api/automation/jobs/${wiki.siteId}`]);
  for (const path of ['/api/storage-targets/x', '/api/settings/backup-defaults', '/api/access/password', '/api/updates/requests', '/api/backups/x/restore', '/api/sites/x/keys', '/api/runbook/notes']) assert.ok(api.some(([, route]) => route.startsWith(path.split('/x')[0])), 'the walk covers ' + path);
  const before = counts();
  for (const [method, path] of api) {
    if (allowed.has(method + ' ' + path)) continue;
    for (const [token, expected, code] of [[valid, 403, 'TOKEN_SCOPE'], [wrong, 401, 'TOKEN_INVALID']]) {
      quiet();
      const audits = counts().audit_events, start = changes();
      const result = await bearer(method, path, token, ['GET', 'HEAD'].includes(method) ? {} : { body: {} });
      assert.equal(result.status, expected, `${method} ${path} -> ${result.status} ${result.text.slice(0, 120)}`);
      if (method !== 'HEAD') assert.equal(result.body.code, code, `${method} ${path}`);
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const counted = token === valid ? 1 : 0, delta = changes() - start - counted, audited = counts().audit_events - audits;
      assert.ok(delta <= 1 && audited === delta, `${method} ${path} changed ${delta} rows besides its audit row and request counter`);
      if (token === valid) assert.equal(db.prepare('SELECT attempts FROM rate_limits WHERE key=?').get('api-token:' + validId)?.attempts, 1, `${method} ${path} counts against the token`);
    }
  }
  const after = counts();
  for (const table of Object.keys(before).filter(name => !['audit_events', 'rate_limits'].includes(name))) assert.equal(after[table], before[table], `${table} unchanged`);
  assert.ok(after.audit_events - before.audit_events <= 30 + 200, 'denial audit rows are bounded');
  const gate = app.router.stack.findIndex(layer => layer.name === 'apiTokenGate' || layerPaths.get(layer) === '/api' && /authenticate\(req\.headers\.authorization\)/.test(String(layer.handle)));
  const firstRoute = app.router.stack.findIndex(layer => layer.route && /^\/api/.test(String(layer.route.path)));
  assert.ok(gate >= 0 && gate < firstRoute, 'the token gate runs before every /api route');
});

test('a backup-only token gets 403 on storage deletion, settings, restore, users, secrets, Update Center and other apps', async () => {
  const { token, item } = await issue({ name: 'backup-only' });
  const before = counts(), start = changes();
  const target = randomUUID(), backup = db.prepare('SELECT id FROM backups WHERE site_id=?').get(wiki.siteId).id;
  const cases = [
    ['POST', `/API/Automation/apps/${shop.siteId}/backup`], ['DELETE', `/api/storage-targets/${target}`], ['DELETE', `/api/sites/${wiki.siteId}`], ['PUT', '/api/settings/backup-defaults'], ['PUT', '/api/maintenance/designs/shared'],
    ['POST', `/api/backups/${backup}/restore`], ['POST', `/api/backups/${backup}/restore-plan`], ['GET', `/api/backups/${backup}/download`], ['POST', `/api/sites/${wiki.siteId}/backup`],
    ['GET', '/api/access'], ['POST', '/api/access/invitations'], ['POST', '/api/access/password'], ['GET', '/api/api-tokens'], ['POST', '/api/api-tokens'],
    ['GET', '/api/state'], ['GET', '/api/jobs/' + randomUUID()], ['GET', '/api/audit'], ['GET', '/api/runbook'], ['GET', `/api/sites/${wiki.siteId}/keys`], ['GET', '/api/connections'],
    ['GET', '/api/updates'], ['POST', '/api/updates/requests'], ['GET', '/api/version'], ['GET', '/api/auth/status'], ['POST', '/api/auth/reauth'],
    ['POST', `/api/automation/apps/${shop.siteId}/backup`], ['POST', `/api/automation/apps/${media.siteId}/backup`], ['POST', `/api/automation/apps/${wiki.siteId}/restore-test`],
    ['POST', `/api/automation/apps/${gone.siteId}/backup`], ['POST', `/api/automation/apps/${randomUUID()}/backup`], ['POST', '/api/automation/apps/not-an-id/backup'],
    ['GET', `/api/automation/apps/${wiki.siteId}/backup`], ['DELETE', `/api/automation/apps/${wiki.siteId}/backup`], ['POST', '/api/automation/restore'], ['GET', '/api/automation'],
    ['GET', `/api/automation/jobs/${randomUUID()}`], ['GET', `/api/automation/jobs/${db.prepare('SELECT job_id FROM backups WHERE id=?').get(backup).job_id}`],
    ['POST', `/api/storage-targets/${target}/test`],
  ];
  let counters = 0;
  for (const [method, path] of cases) {
    const cleared = db.prepare("DELETE FROM rate_limits WHERE key LIKE 'api-token%'").run().changes;
    counters += Number(cleared);
    const result = await bearer(method, path, token, method === 'GET' ? {} : { body: {} });
    assert.equal(result.status, 403, `${method} ${path} -> ${result.status} ${result.text.slice(0, 160)}`);
    assert.equal(result.body.code, 'TOKEN_SCOPE');
    assert.equal(db.prepare('SELECT attempts FROM rate_limits WHERE key=?').get('api-token:' + item.id)?.attempts, 1, `${method} ${path} counts against the token`);
    counters += 1;
  }
  const after = counts();
  for (const table of Object.keys(before).filter(name => !['audit_events', 'rate_limits'].includes(name))) assert.equal(after[table], before[table], `${table} unchanged`);
  assert.equal(changes() - start - counters, after.audit_events - before.audit_events);
  const routes = db.prepare("SELECT json_extract(detail,'$.route') AS route FROM audit_events WHERE action='api_token.denied' AND target=?").all(item.id).map(row => row.route);
  assert.ok(routes.includes(`POST /API/Automation/apps/${shop.siteId}/backup`), 'the refused route is audited without changing case');
});

test('missing, malformed, unknown, wrong, expired, revoked and orphaned tokens get one generic 401; cookies, Origin and the query string never carry a token', async () => {
  const { token, item } = await issue({ name: 'lifecycle' });
  const id = item.id, secret = token.slice(21);
  const path = `/api/automation/apps/${wiki.siteId}/backup`;
  const generic = result => { assert.equal(result.status, 401, result.text); assert.equal(result.body.code, 'TOKEN_INVALID'); assert.equal(result.headers.get('set-cookie'), null); };
  const jobs = () => db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, start = jobs();
  generic(await bearer('POST', path, undefined));
  generic(await bearer('POST', path, 'dnt_nothing'));
  generic(await bearer('POST', path, `dnt_${'0'.repeat(16)}_${secret}`));
  generic(await bearer('POST', path, `dnt_${id}_${'A'.repeat(43)}`));
  generic(await bearer('POST', path, token + 'x'));
  generic(await bearer('POST', path, undefined, { headers: { Authorization: 'Basic ' + Buffer.from('user:' + token).toString('base64') } }));
  generic(await bearer('POST', path + '?access_token=' + token, undefined));
  generic(await bearer('POST', path + '?token=' + token, undefined, { headers: { Cookie: 'token=' + token } }));
  generic(await bearer('POST', path, token, { headers: { Cookie: 'dbm_session=' + admin.cookie } }));
  generic(await bearer('POST', path, token, { headers: { Origin: process.env.APP_ORIGIN } }));
  const session = await fetch(base + path, { method: 'POST', headers: { Cookie: 'dbm_session=' + admin.cookie, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf' } });
  assert.equal(session.status, 401, 'a browser session cannot use the automation routes');
  const stateWithQuery = await fetch(base + '/api/state?access_token=' + token);
  assert.equal(stateWithQuery.status, 401, 'a token in the query string is not a sign-in');
  db.prepare('UPDATE api_tokens SET expires_at=? WHERE id=?').run(new Date(Date.now() - 1000).toISOString(), id);
  generic(await bearer('POST', path, token));
  db.prepare('UPDATE api_tokens SET expires_at=? WHERE id=?').run(new Date(Date.now() + 86400000).toISOString(), id);
  db.prepare('UPDATE users SET disabled=1 WHERE id=?').run(admin.id);
  generic(await bearer('POST', path, token));
  db.prepare('UPDATE users SET disabled=0 WHERE id=?').run(admin.id);
  assert.equal((await admin('POST', `/api-tokens/${id}/revoke`)).status, 200);
  generic(await bearer('POST', path, token));
  assert.equal(jobs(), start, 'no job was started by any refused request');
  assert.equal(db.prepare('SELECT revoked_by FROM api_tokens WHERE id=?').get(id).revoked_by, admin.id);
  const reasons = db.prepare("SELECT json_extract(detail,'$.reason') AS reason FROM audit_events WHERE action='api_token.denied' AND target=?").all(id).map(row => row.reason);
  for (const reason of ['wrong', 'expired', 'creator', 'revoked']) assert.ok(reasons.includes(reason), reason);
  assert.deepEqual([authenticate(`Bearer dnt_${'f'.repeat(16)}_${secret}`).reason, authenticate('Bearer dnt_x').reason, authenticate(undefined).reason], ['unknown', 'malformed', 'malformed']);
});

test('a scoped token starts a backup and reads only its own run with minimal fields; a restore test uses the latest checked backup', async () => {
  quiet();
  const { token, item } = await issue({ name: 'runner', apps: [wiki.siteId, shop.siteId], actions: ['backup', 'restore-test'] });
  const started = await bearer('POST', `/api/automation/apps/${wiki.siteId}/backup`, token);
  assert.equal(started.status, 202, started.text);
  assert.equal(started.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(started.body).sort(), ['jobId', 'statusUrl']);
  const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(started.body.jobId);
  assert.deepEqual([job.type, job.status, job.site_id], ['backup', 'queued', wiki.siteId]);
  assert.equal(db.prepare("SELECT actor FROM audit_events WHERE action='backup.enqueue' AND json_extract(detail,'$.job')=?").get(job.id).actor, 'token:' + item.id);
  const used = JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='api_token.used' AND target=?").get(item.id).detail);
  assert.deepEqual(used, { tokenId: item.id, name: 'runner', route: 'POST /api/automation/apps/:id/backup', siteId: wiki.siteId, status: 202, jobId: job.id });
  const status = await bearer('GET', started.body.statusUrl, token);
  assert.equal(status.status, 200);
  assert.deepEqual(Object.keys(status.body).sort(), ['done', 'finishedAt', 'kind', 'reason', 'result', 'stage', 'startedAt', 'state']);
  assert.deepEqual([status.body.kind, status.body.state, status.body.done], ['backup', 'queued', false]);
  db.prepare("UPDATE jobs SET status='failed',stage='failed',error=? WHERE id=?").run('ssh root@192.0.2.10 failed at /var/lib/docknest/staging with Bearer abc.def', job.id);
  const failed = await bearer('GET', started.body.statusUrl, token);
  assert.deepEqual([failed.body.done, failed.body.result], [true, 'failed']);
  assert.doesNotMatch(failed.body.reason, /192\.0\.2|\/var\/lib|abc\.def/);
  db.prepare("UPDATE jobs SET status='failed',stage=?,error=? WHERE id=?").run('backup-01.corp.example', 'Pull of registry.internal.example/shop/web:1.4 failed on backup-01.corp.example', job.id);
  const named = await bearer('GET', started.body.statusUrl, token);
  assert.equal(named.body.reason, 'The backup did not finish. Open DockNest to see why.', 'the reason is a fixed sentence, never the job error');
  assert.equal(named.body.stage, null, 'a stage that is not a plain step name is not returned');
  assert.doesNotMatch(named.text, /corp\.example|registry\.internal|shop\/web/);
  db.prepare("UPDATE jobs SET status='recovery_required',stage='recovery_required' WHERE id=?").run(job.id);
  assert.equal((await bearer('GET', started.body.statusUrl, token)).body.reason, 'The backup stopped part way. Open DockNest and review the app before you use it.');
  db.prepare("UPDATE jobs SET status='completed',stage='completed',error=NULL WHERE id=?").run(job.id);
  const other = await issue({ name: 'other', apps: [wiki.siteId] });
  const peek = await bearer('GET', started.body.statusUrl, other.token);
  assert.equal(peek.status, 403, 'another token cannot read this run');
  assert.equal((await bearer('POST', `/api/automation/apps/${wiki.siteId}/backup`, token, { body: { force: true } })).status, 400);
  assert.equal((await bearer('POST', `/api/automation/apps/${wiki.siteId}/backup`, token, { body: '{bad', raw: true })).status, 400);
  assert.equal((await bearer('POST', `/api/automation/apps/${wiki.siteId}/backup`, token, { body: 'x'.repeat(5000), raw: true })).status, 400);
  const queued = () => db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n + db.prepare('SELECT COUNT(*) AS n FROM restore_tests').get().n, before = queued();
  for (const [kind, siteId] of [['backup', wiki.siteId], ['restore-test', shop.siteId]]) {
    for (const [type, text] of [['text/plain', 'hello'], ['text/plain', '{}'], ['application/x-www-form-urlencoded', 'a=1'], ['application/octet-stream', '\u0000'], ['application/json', '[]'], ['application/json', 'null']]) {
      const sent = await fetch(`${base}/api/automation/apps/${siteId}/${kind}`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'X-Forwarded-For': '198.51.100.250', 'Content-Type': type }, body: text });
      assert.equal(sent.status, 400, `${kind} with ${type} ${JSON.stringify(text)}`);
      assert.equal((await sent.json()).code, 'BAD_REQUEST');
    }
  }
  assert.equal(queued(), before, 'a body other than JSON {} starts nothing');
  quiet();
  const lock = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','recovery_required','recovery_required',?)").run(lock, shop.siteId, iso());
  for (const kind of ['restore-test', 'backup']) {
    const refused = await bearer('POST', `/api/automation/apps/${shop.siteId}/${kind}`, token, { body: {} });
    assert.deepEqual([refused.status, refused.body], [409, { error: 'This app needs recovery. Choose Review recovery for it in Apps & Schedules, then try again.', code: 'APP_BUSY', needsRecovery: true }], kind + ': the documented code stays, and a script learns not to try again');
  }
  db.prepare("UPDATE jobs SET status='queued' WHERE id=?").run(lock);
  assert.deepEqual((await bearer('POST', `/api/automation/apps/${shop.siteId}/restore-test`, token, { body: {} })).body, { error: 'This app is busy with other work. Try again when it finishes.', code: 'APP_BUSY' });
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(lock);
  const test_ = await bearer('POST', `/api/automation/apps/${shop.siteId}/restore-test`, token, { body: {} });
  assert.equal(test_.status, 202, test_.text);
  const row = rt.loadTest(test_.body.testId);
  assert.deepEqual([row.site_id, row.trigger, row.created_by], [shop.siteId, 'manual', 'token:' + item.id]);
  assert.equal(row.backup_id, db.prepare('SELECT id FROM backups WHERE site_id=? AND verified=1 ORDER BY captured_at DESC LIMIT 1').get(shop.siteId).id);
  const testStatus = await bearer('GET', test_.body.statusUrl, token);
  assert.deepEqual([testStatus.status, testStatus.body.kind, testStatus.body.testId], [200, 'restore-test', test_.body.testId]);
  assert.equal((await bearer('POST', `/api/automation/apps/${shop.siteId}/restore-test`, token, { body: { backupId: randomUUID() } })).status, 400, 'a token cannot pick another backup');
  const again = await bearer('POST', `/api/automation/apps/${shop.siteId}/restore-test`, token);
  assert.deepEqual([again.status, again.body.code], [409, 'TEST_ACTIVE']);
  const noServer = await bearer('POST', `/api/automation/apps/${wiki.siteId}/restore-test`, token);
  assert.deepEqual([noServer.status, noServer.body.code], [409, 'NO_TEST_SERVER']);
  assert.equal(noServer.body.error, 'This app has no test server yet. Choose one in DockNest first.');
  db.prepare("UPDATE restore_tests SET result='failed',reason=? WHERE id=?").run('Health check of backup-01.corp.example via registry.internal.example/shop/web:1.4 timed out', test_.body.testId);
  const testFailed = await bearer('GET', test_.body.statusUrl, token);
  assert.deepEqual([testFailed.body.done, testFailed.body.result, testFailed.body.reason], [true, 'failed', 'The restored copy did not pass its checks. Open DockNest to see the details.']);
  assert.doesNotMatch(testFailed.text, /corp\.example|registry\.internal|shop\/web/);
});

test('per-token limits come after scope checks; failed attempts per address are limited without locking out a valid token', async () => {
  quiet();
  const { token, item } = await issue({ name: 'limits', apps: [media.siteId] });
  const path = `/api/automation/apps/${media.siteId}/backup`;
  const first = await bearer('POST', path, token);
  assert.equal(first.status, 202);
  let last;
  for (let attempt = 1; attempt < 12; attempt++) { last = await bearer('POST', path, token); assert.equal(last.status, 409, last.text); }
  last = await bearer('POST', path, token);
  assert.deepEqual([last.status, last.body.code], [429, 'RATE_LIMITED']);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  const keys = db.prepare("SELECT key FROM rate_limits WHERE key LIKE 'api-token%'").all().map(row => row.key).sort();
  assert.deepEqual(keys, ['api-token-trigger:' + item.id, 'api-token:' + item.id], 'rate limit keys hold the token id only');
  quiet();
  for (let read = 0; read < 30; read++) assert.equal((await bearer('GET', '/api/automation/jobs/' + first.body.jobId, token)).status, 200);
  assert.equal((await bearer('GET', '/api/automation/jobs/' + first.body.jobId, token)).status, 429);
  quiet();
  const from = '203.0.113.77';
  for (let attempt = 0; attempt < 20; attempt++) assert.equal((await bearer('POST', path, `dnt_${'1'.repeat(16)}_${'B'.repeat(43)}`, { from })).status, 401);
  const blocked = await bearer('POST', path, `dnt_${'1'.repeat(16)}_${'B'.repeat(43)}`, { from });
  assert.deepEqual([blocked.status, blocked.body.code], [429, 'TOKEN_RATE_LIMITED']);
  quiet();
  assert.equal((await bearer('GET', '/api/automation/jobs/' + first.body.jobId, token, { from })).status, 200, 'a valid token is not locked out by someone guessing from the same address');
});

test('refused and bad-body requests from a valid token count against its request limit, without changing what is refused', async () => {
  quiet();
  const { token, item } = await issue({ name: 'noisy', apps: [media.siteId] });
  const jobs = () => db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, start = jobs();
  const mix = [
    ['POST', `/api/automation/apps/${wiki.siteId}/backup`, {}], ['POST', `/api/automation/apps/${media.siteId}/restore-test`, {}], ['GET', `/api/automation/jobs/${randomUUID()}`],
    ['GET', '/api/state'], ['DELETE', `/api/sites/${media.siteId}`, {}], ['POST', '/api/automation/nowhere', {}], ['POST', `/api/automation/apps/${media.siteId}/backup`, { force: true }],
  ];
  for (let request = 0; request < 30; request++) {
    const [method, path, body] = mix[request % mix.length];
    const result = await bearer(method, path, token, body === undefined ? {} : { body });
    assert.equal(result.status, path.endsWith('/backup') && body?.force ? 400 : 403, `${method} ${path}`);
  }
  assert.equal(db.prepare('SELECT attempts FROM rate_limits WHERE key=?').get('api-token:' + item.id).attempts, 30);
  for (const [method, path, body] of mix) {
    const result = await bearer(method, path, token, body === undefined ? {} : { body });
    assert.deepEqual([result.status, result.body.code], [429, 'RATE_LIMITED'], `${method} ${path} once the limit is used up`);
    assert.ok(Number(result.headers.get('retry-after')) > 0);
  }
  const blocked = await bearer('POST', `/api/automation/apps/${media.siteId}/backup`, token);
  assert.deepEqual([blocked.status, blocked.body.code], [429, 'RATE_LIMITED'], 'the token cannot start work while it is limited');
  assert.equal(jobs(), start, 'no request started anything');
  assert.equal(db.prepare('SELECT attempts FROM rate_limits WHERE key=?').get('api-token-trigger:' + item.id), undefined, 'refused requests never used a start');
  quiet();
});

test('wrong secrets for a known token id never use up that token\'s audit budget', async () => {
  quiet();
  const { token, item } = await issue({ name: 'watched', apps: [media.siteId] });
  const guess = `dnt_${item.id}_${'G'.repeat(43)}`;
  for (let attempt = 0; attempt < 40; attempt++) assert.equal((await bearer('POST', `/api/automation/apps/${media.siteId}/backup`, guess)).status, 401);
  const before = db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='api_token.denied' AND target=? AND json_extract(detail,'$.status')=403").get(item.id).n;
  for (const path of ['/api/state', '/api/access', `/api/sites/${media.siteId}`]) assert.equal((await bearer('GET', path, token)).status, 403);
  const after = db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='api_token.denied' AND target=? AND json_extract(detail,'$.status')=403").get(item.id).n;
  assert.equal(after - before, 3, 'the real token\'s refusals are still audited after 40 wrong guesses for its id');
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='api_token.denied' AND target=? AND json_extract(detail,'$.reason')='wrong'").get(item.id).n > 0, 'wrong guesses are audited too, from their own budget');
  quiet();
});

test('update locks and deployment holds stop token jobs before they start; last use is written at most once a minute', async () => {
  quiet();
  const { token, item } = await issue({ name: 'holds', apps: [media.siteId] });
  db.prepare("UPDATE jobs SET status='completed' WHERE site_id=? AND status='queued'").run(media.siteId);
  const path = `/api/automation/apps/${media.siteId}/backup`, jobs = () => db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, start = jobs();
  db.prepare("INSERT INTO settings VALUES('deployment_hold','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
  const held = await bearer('POST', path, token);
  db.prepare("UPDATE settings SET value='false' WHERE key='deployment_hold'").run();
  assert.deepEqual([held.status, held.body.code], [409, 'DEPLOYMENT_HOLD']);
  const { updates } = await import('../src/server.js');
  const locked = updates.locked;
  updates.locked = () => true;
  const blocked = await bearer('POST', path, token);
  updates.locked = locked;
  assert.equal(blocked.status, 423);
  assert.equal(jobs(), start);
  const firstUse = db.prepare('SELECT last_used_at FROM api_tokens WHERE id=?').get(item.id).last_used_at;
  assert.ok(firstUse);
  const ok = await bearer('POST', path, token);
  assert.equal(ok.status, 202);
  assert.equal(db.prepare('SELECT last_used_at FROM api_tokens WHERE id=?').get(item.id).last_used_at, firstUse, 'last use is not rewritten within a minute');
});

test('expired and revoked tokens can be removed; working ones must be revoked first; at most 25 work at once', async () => {
  const { item } = await issue({ name: 'remove-me' });
  const refused = await admin('DELETE', `/api-tokens/${item.id}`);
  assert.deepEqual([refused.status, refused.body.code], [409, 'TOKEN_ACTIVE']);
  assert.equal((await operator('POST', `/api-tokens/${item.id}/revoke`)).status, 403);
  assert.equal((await admin('POST', `/api-tokens/${item.id}/revoke`)).body.status, 'revoked');
  assert.equal((await admin('DELETE', `/api-tokens/${item.id}`)).status, 200);
  assert.equal((await admin('DELETE', `/api-tokens/${item.id}`)).status, 404);
  assert.equal((await admin('POST', '/api-tokens/not-a-token/revoke')).status, 404);
  const working = db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL AND expires_at>?').get(iso()).n;
  for (let index = working; index < 25; index++) await issue({ name: 'fill-' + index });
  db.exec("DELETE FROM rate_limits WHERE key LIKE 'token-create:%'");
  const over = await admin('POST', '/api-tokens', { name: 'one-too-many', apps: [wiki.siteId], actions: ['backup'], expiresInDays: 30 });
  assert.deepEqual([over.status, over.body.code], [409, 'TOKEN_LIMIT']);
  db.exec("UPDATE api_tokens SET revoked_at='2026-01-01T00:00:00.000Z' WHERE name LIKE 'fill-%'");
});

test('administrators get one in-app reminder seven days before a token expires', async () => {
  db.exec('DELETE FROM notifications');
  const { item } = await issue({ name: 'expiring-soon' });
  const now = Date.now(), soon = new Date(now + 5 * 86400000).toISOString();
  db.prepare('UPDATE api_tokens SET created_at=?,expires_at=? WHERE id=?').run(new Date(now - 60 * 86400000).toISOString(), soon, item.id);
  const short = await issue({ name: 'short-lived', expiresInDays: 3 });
  tickApiTokenReminders(now, { force: true });
  tickApiTokenReminders(now + 1000, { force: true });
  const rows = db.prepare("SELECT * FROM notifications WHERE event_key='api_token.expiring'").all();
  const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND disabled=0").get().n;
  assert.equal(rows.length, admins);
  assert.equal(rows[0].title, 'API token expires soon');
  assert.equal(rows[0].body, `expiring-soon stops working on ${soon.slice(0, 10)}. Make a new token before then.`);
  assert.equal(rows[0].link, 'route:Access');
  assert.ok(!rows.some(row => row.body.includes('short-lived')), 'a token made to last under a week is not reminded');
  assert.equal(db.prepare('SELECT reminded_at FROM api_tokens WHERE id=?').get(short.item.id).reminded_at, null);
});

test('audit labels name token events and token actors without showing ids', () => {
  assert.equal(auditActionLabel('api_token.created'), 'API token created');
  assert.equal(auditActionLabel('api_token.denied'), 'API token refused');
  const actor = 'token:' + 'ab'.repeat(8);
  assert.equal(auditActorLabel(actor, { [actor]: 'nightly-script' }), 'API token nightly-script');
  assert.equal(auditActorLabel(actor, {}), 'API token');
});
