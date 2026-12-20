import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-api-token-leaks-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });

const captured = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => { captured.push(String(chunk)); return write(chunk, ...rest); };
}
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const rt = await import('../src/restore-tests/engine.js');
const { scrub, notify } = await import('../src/notifications/store.js');
const { recordConnectionTest } = await import('../src/alerts/connections.js');
const { tickApiTokenReminders } = await import('../src/api-tokens/reminders.js');
const { redact, excerptFrom } = await import('../web/report/redact.js');
const { hideApiTokens } = await import('../shared/api-token-pattern.js');
rt.testTransport.remote = async () => { throw new Error('No remote server in this test'); };

const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
const base = `http://127.0.0.1:${listener.address().port}`;
const iso = () => new Date().toISOString();
const adminId = randomUUID(), cookie = randomBytes(32).toString('base64url');
db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,'admin')").run(adminId, 'owner@example.invalid', 'fixture', 'fixture', '[]', iso(), 'Owner');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(cookie), adminId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const serverId = randomUUID(), testServerId = randomUUID(), siteId = randomUUID(), otherSite = randomUUID();
for (const [id, name] of [[serverId, 'server-a'], [testServerId, 'server-b']]) db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id, name, '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), iso());
for (const [id, name] of [[siteId, 'wiki'], [otherSite, 'shop']]) {
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(id, serverId, name, JSON.stringify({ containers: ['wiki-web'] }), iso());
  db.prepare("INSERT INTO policies VALUES (?,0,'0 2 * * *','UTC',7,NULL)").run(id);
  const jobId = randomUUID();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?,?)").run(jobId, id, iso(), iso(), iso());
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), id, jobId, iso(), join(directory, id + '.enc'), 4096, 'a'.repeat(64), JSON.stringify({ kind: 'docker', containers: [{ Name: '/wiki-web', State: { Running: true }, Config: {} }] }), 0, 1, iso());
}

const responses = [];
async function call(method, route, { token, body, headers = {}, session = false } = {}) {
  const response = await fetch(base + route, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(session ? { Cookie: 'dbm_session=' + cookie, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf' } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  const text = await response.text();
  responses.push({ route, status: response.status, text, headers: [...response.headers].map(pair => pair.join(': ')).join('\n') });
  let json = null; try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, body: json, text };
}

test('create, use, misuse and revoke tokens: the token and its secret never appear in output, responses, the database or its files', async () => {
  assert.equal((await call('PUT', `/api/sites/${otherSite}/restore-tests/settings`, { session: true, body: { enabled: false, cadence: 'weekly', serverId: testServerId, allowLiveServer: false, allowInternet: false, timeLimitMinutes: 30, memoryMb: 1024, cpus: 1, probe: null } })).status, 200);
  const created = await call('POST', '/api/api-tokens', { session: true, body: { name: 'leak-check', apps: [siteId, otherSite], actions: ['backup', 'restore-test'], expiresInDays: 10 } });
  assert.equal(created.status, 201);
  const token = created.body.token, secret = token.slice(21), tokenId = created.body.item.id;
  const raw = Buffer.from(secret, 'base64url');
  const second = (await call('POST', '/api/api-tokens', { session: true, body: { name: 'second', apps: [siteId], actions: ['backup'], expiresInDays: 30 } })).body.token;
  const secrets = [token, secret, second, second.slice(21)];
  const backup = await call('POST', `/api/automation/apps/${siteId}/backup`, { token });
  assert.equal(backup.status, 202);
  db.prepare("UPDATE jobs SET status='failed',stage='failed',error='Remote helper failed' WHERE id=?").run(backup.body.jobId);
  assert.equal((await call('GET', backup.body.statusUrl, { token })).status, 200);
  assert.equal((await call('POST', `/api/automation/apps/${otherSite}/restore-test`, { token, body: {} })).status, 202);
  const misuse = [
    ['POST', `/api/automation/apps/${siteId}/backup?token=${token}`, {}], ['GET', `/api/automation/jobs/${token}`, { token }], ['GET', `/api/automation/jobs/${secret}`, { token }],
    ['POST', `/api/automation/apps/${siteId}/backup`, { token, body: { token } }], ['POST', `/api/automation/apps/${siteId}/backup`, { token, body: `{"token":"${token}"` }],
    ['POST', `/api/automation/apps/${siteId}/backup`, { token: token + 'x' }], ['POST', `/api/automation/apps/${siteId}/backup`, { token: `dnt_${tokenId}_${'A'.repeat(43)}` }],
    ['POST', `/api/automation/apps/${siteId}/backup`, { token, session: true }], ['POST', `/api/automation/apps/${siteId}/backup`, { token, headers: { Origin: 'https://evil.example.invalid' } }],
    ['GET', `/api/state?access_token=${token}`, {}], ['GET', `/api/${token}`, { token }], ['DELETE', `/api/storage-targets/${randomUUID()}`, { token }], ['POST', `/api/sites/${siteId}/backup`, { token, body: { token } }],
    ['GET', `/api/automation/jobs/${randomUUID()}`, { token }], ['POST', `/api/automation/apps/${randomUUID()}/backup`, { token }], ['POST', `/api/api-tokens`, { token, body: { token } }],
    ['POST', `/api/automation/apps/${siteId}/backup`, { headers: { Authorization: 'Bearer ' + token + ' ' + token } }], ['POST', `/api/automation/apps/${siteId}/backup`, { headers: { Authorization: 'Basic ' + Buffer.from('x:' + token).toString('base64') } }],
  ];
  for (const [method, route, options] of misuse) {
    const result = await call(method, route, options);
    assert.ok(result.status >= 400, `${method} ${route.slice(0, 60)} -> ${result.status}`);
  }
  db.prepare("INSERT INTO connections(id,provider,name,secret,settings,created_at,updated_at) VALUES('hook','webhook','Hook','sealed','{}',?,?)").run(iso(), iso());
  recordConnectionTest('hook', false, `Webhook replied: ${token}`);
  assert.equal(db.prepare("SELECT last_error FROM connections WHERE id='hook'").get().last_error, 'Webhook replied: [hidden]');
  notify({ type: 'api_token.expiring', key: tokenId, siteName: `leak ${token}`, when: '2026-12-30' });
  db.prepare('UPDATE api_tokens SET created_at=?,expires_at=? WHERE id=?').run(new Date(Date.now() - 30 * 86400000).toISOString(), new Date(Date.now() + 2 * 86400000).toISOString(), tokenId);
  tickApiTokenReminders(Date.now(), { force: true });
  assert.equal((await call('POST', `/api/api-tokens/${tokenId}/revoke`, { session: true })).status, 200);
  assert.equal((await call('POST', `/api/automation/apps/${siteId}/backup`, { token })).status, 401);
  assert.equal((await call('GET', '/api/api-tokens', { session: true })).status, 200);
  assert.equal((await call('GET', '/api/state', { session: true })).status, 200);
  assert.equal((await call('GET', '/api/audit?limit=200', { session: true })).status, 200);
  assert.equal((await call('GET', '/api/notifications', { session: true })).status, 200);

  const leaks = (label, text) => { for (const value of secrets) assert.ok(!String(text).includes(value), `${label} contains a token or its secret`); };
  const creations = responses.filter(item => item.route === '/api/api-tokens' && item.status === 201);
  assert.equal(creations.length, 2);
  for (const item of responses) { leaks(`response headers ${item.route.slice(0, 40)}`, item.headers); if (!creations.includes(item)) leaks(`response ${item.status} ${item.route.slice(0, 40)}`, item.text); }
  assert.ok(creations[0].text.includes(token) && !creations[0].text.includes(second) && creations[1].text.includes(second), 'each token is shown once, in the response that created it');
  leaks('stdout/stderr', captured.join(''));
  for (const [table, columns] of Object.entries({ audit_events: '*', jobs: 'details,error', notifications: '*', alert_outbox: '*', alert_queue: '*', rate_limits: '*', connections: '*', api_tokens: '*', api_token_runs: '*', restore_tests: '*', settings: '*' })) {
    leaks(table, JSON.stringify(db.prepare(`SELECT ${columns} FROM ${table}`).all()));
  }
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action LIKE 'api_token.%'").get().n >= 10, 'token use and misuse were audited');
  db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
  for (const name of (await readdir(directory)).filter(file => /^state\.sqlite(-wal|-shm)?$/.test(file))) {
    const bytes = await readFile(join(directory, name));
    for (const value of secrets) assert.equal(bytes.indexOf(Buffer.from(value)), -1, `${name} holds a token or secret`);
    assert.equal(bytes.indexOf(raw), -1, `${name} holds the secret bytes`);
  }
});

test('the dnt_ pattern is hidden by problem reports, notification text, alert errors and the shared helper', () => {
  const token = ['dnt', '0123456789abcdef', 'Ab1-_'.repeat(8) + 'xyz'].join('_');
  for (const [name, text] of [['redact', redact(`curl -H "Authorization: Bearer ${token}"`)], ['redact bare', redact(`failed with ${token} today`)], ['excerpt', excerptFrom({ error: `token ${token}` })], ['scrub', scrub(`see ${token}`, 400)], ['helper', hideApiTokens(`x ${token} y`)]]) {
    assert.ok(!text.includes(token) && !text.includes(token.slice(21)) && !text.includes('0123456789abcdef_'), `${name}: ${text}`);
  }
  assert.equal(hideApiTokens(`x ${token} y`), 'x [hidden] y');
  assert.equal(redact(`failed with ${token} today`), 'failed with [redacted] today');
});

test.after(() => listener.close());
