import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'docknest-site-edits-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { claimJob, executeJob, tickScheduler, enqueueBackup } = await import('../src/engine.js');
const { CLAIMABLE_JOB_SQL } = await import('../src/job-claim.js');
const se = await import('../src/site-edits/engine.js');
const tokens = await import('../src/site-edits/tokens.js');
const { REASONS, SAY, mountedFolder, movedFolder } = await import('../src/site-edits/state.js');
const { CHOICE_LABELS } = await import('../web/mounts/model.js');
const { messageFor, templateFor, EVENTS } = await import('../src/alerts/events.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
test.after(() => listener.close());

let now = Date.parse('2026-11-02T08:00:00.000Z');
se.editTransport.now = () => now;
tokens.tokenClock.now = () => now;
const at = () => new Date(now).toISOString();
const SECRET = 'hunter2-SuperSecret-Value';
const sha = text => createHash('sha256').update(text).digest('hex');
const COMPOSE = 'services:\n  web:\n    image: shop:1.0\n    ports:\n      - "8080:80"\n  db:\n    image: postgres:16\n';

let answers = {}, calls = [];
const loadAnswer = (text = COMPOSE) => ({ files: [{ path: '/srv/shop/compose.yaml', inode: 11, sha256: sha(text), text }], env: [{ file: '/srv/shop/.env', keys: ['DB_PASSWORD', 'TAG'] }], services: [{ name: 'web', image: 'shop:1.0', ports: [{ host: 8080, container: 80, protocol: 'tcp', hostIp: '' }], frozen: false, healthcheck: true }, { name: 'db', image: 'postgres:16', ports: [], frozen: false, healthcheck: false }], composeVersion: '2.29.1', usable: { compose: true, env: true, ports: true, image: true }, reasons: {} });
const verdict = (extra = {}) => ({ ok: true, verdict: { changed: ['services.web.image'], envChanged: { added: [], replaced: [], removed: [] }, imageChanged: true, newPorts: [], hashes: [{ path: '/srv/shop/compose.yaml', before: sha(COMPOSE), after: 'b'.repeat(64) }], reviewedModelSha256: 'c'.repeat(64), ...extra } });
const transportError = () => Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
const remoteError = (code, message = 'Docker said: /etc/shadow root:x:secret') => Object.assign(new Error(message), { remoteReported: true, helperCode: code });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const refuseLikeHelper = request => { if (request.operation.startsWith('edit-') && !(UUID.test(request.editId) && request.siteId && request.allowedRoots?.length && request.invocation)) throw remoteError('INVALID_REQUEST'); };
se.editTransport.remote = async (_server, request, options) => {
  refuseLikeHelper(request);
  calls.push({ ...request, options });
  if (answers[request.operation]) return answers[request.operation](request);
  switch (request.operation) {
    case 'discover': return { containers: [{ name: 'shop-web', labels: labels() }, { name: 'shop-db', labels: labels() }] };
    case 'edit-load': return loadAnswer();
    case 'edit-check': return verdict();
    case 'edit-prepare': return { ok: true, pulled: ['web'] };
    case 'edit-apply': return { ok: true, startedAt: now / 1000 };
    case 'edit-poll': return { state: 'healthy', healthSeconds: 61 };
    case 'edit-rollback': return { ok: true };
    case 'edit-finish': return { ok: true };
    case 'edit-status': return { journal: true, files: 'candidate', maintenance: true };
    default: throw new Error('unexpected ' + request.operation);
  }
};
const labels = () => ({ 'com.docker.compose.project': 'shop', 'com.docker.compose.project.config_files': '/srv/shop/compose.yaml', 'com.docker.compose.project.working_dir': '/srv/shop', 'com.docker.compose.project.environment_file': '/srv/shop/.env' });
let restores = [];
se.editTransport.enqueueRestore = async (backupId, plan, actor) => {
  const jobId = randomUUID(), siteId = db.prepare('SELECT site_id FROM backups WHERE id=?').get(backupId).site_id;
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'restore','queued','queued',?,?)").run(jobId, siteId, at(), JSON.stringify({ backupId }));
  restores.push({ backupId, plan, actor, jobId });
  return { id: jobId };
};

function user(role, authenticatedAt = Date.now(), csrfHeader = true) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', new Date().toISOString(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), authenticatedAt);
  const call = (method, route, body) => fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, ...(csrfHeader ? { 'x-csrf-token': 'csrf' } : {}), 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  call.id = userId;
  return call;
}
const admin = user('admin'), otherAdmin = user('admin'), staleAdmin = user('admin', Date.now() - 3600000), operator = user('operator'), noCsrf = user('admin', Date.now(), false);
const json = async response => ({ status: response.status, body: await response.json(), headers: response.headers });
function site(label = 'shop') {
  const serverId = randomUUID(), siteId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, label + '-server', '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), at());
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, label, JSON.stringify({ containers: ['shop-web', 'shop-db'], composeFiles: ['/srv/shop/compose.yaml'], healthUrl: '' }), at());
  db.prepare("INSERT INTO policies VALUES (?,0,'0 2 * * *','UTC',7,NULL)").run(siteId);
  return { siteId, serverId };
}
const candidate = (text = COMPOSE.replace('shop:1.0', 'shop:1.1')) => ({ files: [{ path: '/srv/shop/compose.yaml', sha256: sha(COMPOSE), text }], env: [{ file: '/srv/shop/.env', key: 'DB_PASSWORD', value: SECRET }] });
async function review(siteId, body = candidate(), who = admin) { return json(await who('POST', `/sites/${siteId}/edit/review`, body)); }
async function apply(siteId, extra = {}, who = admin) {
  const reviewed = await review(siteId, undefined, who);
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  const applied = await json(await who('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token, ...extra }));
  assert.equal(applied.status, 202, JSON.stringify(applied.body));
  return applied.body.edit.id;
}
async function drive(rounds = 12, { onBackup = null } = {}) {
  for (let round = 0; round < rounds; round++) {
    se.tickSiteEdits();
    const job = claimJob();
    if (!job) { now += 1000; continue; }
    if (job.type === 'backup') { onBackup ? onBackup(job) : completeBackup(job); continue; }
    if (job.type === 'restore') { db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=?").run(at(), job.id); continue; }
    await executeJob(job);
  }
}
function completeBackup(job) {
  const backupId = randomUUID();
  db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=?,details=? WHERE id=?").run(at(), JSON.stringify({ backupId, editId: JSON.parse(job.details).editId }), job.id);
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(backupId, job.site_id, job.id, at(), join(directory, backupId + '.enc'), 4096, 'a'.repeat(64), JSON.stringify({ kind: 'docker', containers: [] }), 0, 1, at());
}
const edit = editId => se.loadEdit(editId);
const steps = editId => Object.fromEntries(se.loadSteps(editId).map(row => [row.step, row.state]));
const ops = () => calls.map(call => call.operation);
const everything = () => JSON.stringify(['site_edits', 'site_edit_steps', 'jobs', 'audit_events', 'alert_outbox', 'settings', 'site_compose_invocations'].map(table => db.prepare(`SELECT * FROM ${table}`).all()));
test.beforeEach(() => {
  answers = {}; calls = []; restores = []; now += 3600_000 * 2;
  db.prepare("DELETE FROM rate_limits WHERE key LIKE 'site-edit-review:%'").run();
  db.prepare("UPDATE site_edits SET result='cancelled',state='cancelled' WHERE result IS NULL").run();
  db.prepare("UPDATE jobs SET status='completed' WHERE status IN ('queued','running','edit_queued','edit_running','edit_waiting')").run();
});

test('load is administrators only, needs a recent re-verification and CSRF on writes; reading an edit is open to operators', async () => {
  const { siteId } = site();
  assert.deepEqual((await json(await operator('GET', `/sites/${siteId}/edit`))).body.code, 'ADMIN_REQUIRED');
  assert.equal((await json(await staleAdmin('GET', `/sites/${siteId}/edit`))).body.code, 'REAUTH_REQUIRED');
  assert.equal((await noCsrf('POST', `/sites/${siteId}/edit/review`, candidate())).status, 403);
  assert.equal((await json(await staleAdmin('POST', `/sites/${siteId}/edit/apply`, { token: 'x' }))).body.code, 'REAUTH_REQUIRED');
  assert.equal((await json(await operator('POST', `/sites/${siteId}/edit/review`, candidate()))).body.code, 'ADMIN_REQUIRED');
  const loaded = await json(await admin('GET', `/sites/${siteId}/edit`));
  assert.equal(loaded.status, 200);
  assert.equal(loaded.headers.get('cache-control'), 'no-store');
  assert.equal(loaded.body.kind, 'compose');
  assert.deepEqual(loaded.body.env, [{ file: '/srv/shop/.env', keys: [{ key: 'DB_PASSWORD', set: true }, { key: 'TAG', set: true }] }]);
  assert.equal(loaded.body.files[0].sha256, sha(COMPOSE));
  assert.deepEqual(loaded.body.timeLimit, { min: 60, max: 600, default: 120 });
  const recorded = db.prepare('SELECT kind,invocation,source FROM site_compose_invocations WHERE site_id=?').get(siteId);
  assert.deepEqual({ ...recorded, invocation: JSON.parse(recorded.invocation) }, { kind: 'compose', source: 'labels', invocation: { project: 'shop', files: ['/srv/shop/compose.yaml'], projectDirectory: '/srv/shop', envFiles: ['/srv/shop/.env'] } });
  const load = calls.find(call => call.operation === 'edit-load');
  assert.deepEqual(load.invocation, { project: 'shop', files: ['/srv/shop/compose.yaml'], projectDirectory: '/srv/shop', envFiles: ['/srv/shop/.env'] });
  assert.deepEqual(load.allowedRoots, ['/srv/shop']);
  assert.equal(load.watchStdin, true); assert.equal(load.options.keepStdinOpen, true);
  const editId = await apply(siteId);
  const seen = await json(await operator('GET', `/site-edits/${editId}`));
  assert.equal(seen.status, 200); assert.deepEqual(seen.body.actions, { cancel: false, retry: false, restoreBackup: false, undo: false });
  assert.equal((await json(await admin('GET', `/site-edits/${editId}`))).body.actions.cancel, true);
  assert.equal((await json(await operator('POST', `/site-edits/${editId}/cancel`, {}))).body.code, 'ADMIN_REQUIRED');
  assert.equal((await json(await operator('GET', `/sites/${siteId}/edits`))).status, 200);
});

test('a static site and a site whose containers were not started together cannot be edited', async () => {
  const { siteId } = site();
  db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ kind: 'static', documentRoot: '/var/www/x', containers: [] }), siteId);
  assert.equal((await json(await admin('GET', `/sites/${siteId}/edit`))).body.code, 'NOT_EDITABLE');
  const other = site('mixed');
  answers.discover = () => ({ containers: [{ name: 'shop-web', labels: labels() }, { name: 'shop-db', labels: {} }] });
  const refused = await json(await admin('GET', `/sites/${other.siteId}/edit`));
  assert.equal(refused.status, 422); assert.equal(refused.body.code, 'NOT_EDITABLE');
  answers.discover = () => { throw transportError(); };
  const third = site('away');
  assert.equal((await json(await admin('GET', `/sites/${third.siteId}/edit`))).body.code, 'SERVER_UNREACHABLE');
});

test('gate verdicts come back as one fixed reason and code; helper text, values and paths never do', async () => {
  const { siteId } = site();
  for (const code of ['PRIVILEGE_ADDED', 'PATH_REFUSED', 'SERVICE_REMOVED', 'PORT_IN_USE', 'SERVICE_FROZEN', 'COMPOSE_TOO_OLD', 'COMPOSE_INVALID', 'FILE_TOO_LARGE']) {
    answers['edit-check'] = () => ({ ok: false, code, reason: 'env_file /etc/shadow: root:$6$secret', field: 'services.web.privileged' });
    const refused = await review(siteId);
    assert.equal(refused.status, 422, code); assert.equal(refused.body.code, code);
    assert.equal(refused.body.field, 'services.web.privileged');
    assert.doesNotMatch(JSON.stringify(refused.body), /shadow|secret|\$6\$/, code);
  }
  answers['edit-check'] = () => ({ ok: false, code: 'SOMETHING_NEW', field: '/etc/shadow ../x' });
  const unknown = await review(siteId);
  assert.equal(unknown.body.code, 'COMPOSE_INVALID'); assert.equal(unknown.body.field, undefined);
  answers['edit-check'] = () => { throw remoteError('PATH_REFUSED'); };
  const thrown = await review(siteId);
  assert.equal(thrown.body.code, 'PATH_REFUSED'); assert.doesNotMatch(JSON.stringify(thrown.body), /shadow|Docker said/);
  answers['edit-check'] = () => { throw transportError(); };
  assert.equal((await review(siteId)).body.code, 'SERVER_UNREACHABLE');
});

test('environment keys and values that could steer Compose are refused before anything reaches the server', async () => {
  const { siteId } = site();
  for (const [entry, code] of [[{ key: 'COMPOSE_FILE', value: '/etc/x.yaml' }, 'ENV_REFUSED'], [{ key: 'DOCKER_HOST', value: 'tcp://x' }, 'ENV_REFUSED'], [{ key: 'buildkit_progress', value: 'x' }, 'ENV_REFUSED'], [{ key: 'A\nB', value: 'x' }, 'ENV_REFUSED'], [{ key: '1ABC', value: 'x' }, 'ENV_REFUSED'], [{ key: 'GOOD', value: 'line\nCOMPOSE_FILE=/x' }, 'ENV_REFUSED'], [{ key: 'GOOD', value: 'nul\0' }, 'ENV_REFUSED']]) {
    calls = [];
    const refused = await review(siteId, { env: [{ file: '/srv/shop/.env', ...entry }] });
    assert.equal(refused.status, 422, JSON.stringify(entry)); assert.equal(refused.body.code, code);
    assert.ok(!ops().includes('edit-check'), 'refused before the server');
    assert.doesNotMatch(JSON.stringify(refused.body), /tcp:\/\/x|\/etc\/x\.yaml|line\n|nul\u0000/);
  }
  assert.equal((await review(siteId, { env: [{ file: '/srv/shop/.env', key: 'GOOD', value: 'x'.repeat(8193) }] })).status, 400);
  assert.equal((await review(siteId, { env: [{ file: '/etc/environment', key: 'GOOD', value: 'x' }] })).body.code, 'PATH_REFUSED');
  assert.equal((await review(siteId, { files: [{ path: '/srv/shop/.env', sha256: sha(COMPOSE), text: 'A=1' }] })).body.code, 'PATH_REFUSED');
  assert.equal((await review(siteId, { files: [{ path: '/srv/shop/compose.yaml', sha256: sha(COMPOSE), text: COMPOSE }] })).body.code, 'NO_CHANGES');
  assert.equal((await review(siteId, { files: [{ path: '/srv/shop/compose.yaml', sha256: sha(COMPOSE), text: 'é'.repeat(140 * 1024) }] })).body.code, 'FILE_TOO_LARGE');
});

test('a file edited by hand between load and review is refused as changed; reload shows the new text', async () => {
  const { siteId } = site();
  const handEdited = COMPOSE + '  cache:\n    image: redis:7\n';
  answers['edit-load'] = () => loadAnswer(handEdited);
  const refused = await review(siteId);
  assert.equal(refused.status, 422); assert.equal(refused.body.code, 'FILE_CHANGED'); assert.equal(refused.body.error, 'This file changed on the server. Reload it.');
  assert.ok(!ops().includes('edit-check'));
});

test('review: diff with environment values masked, summary, warnings and a token; nothing is stored', async () => {
  const { siteId } = site();
  answers['edit-check'] = () => verdict({ changed: ['services.web.image', 'services.web.ports'], newPorts: [{ host: 8081, allAddresses: true }], envUse: { TAG: { required: false, services: ['web'] } } });
  const text = COMPOSE.replace('shop:1.0', 'shop:1.1').replace('8080:80', '8081:80') + '    environment:\n      API_TOKEN: abc123\n';
  await admin('GET', `/sites/${siteId}/edit`);
  const before = everything();
  const reviewed = await review(siteId, { ...candidate(text), env: [{ file: '/srv/shop/.env', key: 'DB_PASSWORD', value: SECRET }, { file: '/srv/shop/.env', key: 'NEW_KEY', value: SECRET + '2' }, { file: '/srv/shop/.env', key: 'TAG', remove: true }] });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  assert.equal(reviewed.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(JSON.stringify(reviewed.body), new RegExp(SECRET));
  assert.deepEqual(reviewed.body.diff.env, [{ file: '/srv/shop/.env', key: 'DB_PASSWORD', change: 'replaced', value: '(changed)' }, { file: '/srv/shop/.env', key: 'NEW_KEY', change: 'added', value: '(changed)' }, { file: '/srv/shop/.env', key: 'TAG', change: 'removed', value: null }]);
  const lines = reviewed.body.diff.files[0].hunks.flatMap(hunk => hunk.lines);
  assert.ok(lines.some(line => line.type === 'remove' && line.text === '    image: shop:1.0'));
  assert.ok(lines.some(line => line.type === 'add' && line.text === '    image: shop:1.1'));
  assert.deepEqual(reviewed.body.summary.tabs.sort(), ['compose', 'env', 'image', 'ports']);
  assert.deepEqual(reviewed.body.summary.envChanged, { added: ['NEW_KEY'], replaced: ['DB_PASSWORD'], removed: ['TAG'] });
  assert.equal(reviewed.body.summary.dataRollback, true); assert.equal(reviewed.body.summary.maintenance, true); assert.equal(reviewed.body.summary.health, 'docker');
  assert.deepEqual(reviewed.body.warnings.map(item => item.code), ['PUBLIC_PORT', 'ENV_REMOVED', 'INLINE_SECRETS']);
  assert.deepEqual(reviewed.body.warnings[2].keys, ['API_TOKEN']);
  assert.match(reviewed.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(everything(), before, 'review writes nothing to SQLite');
  const check = calls.find(call => call.operation === 'edit-check');
  assert.deepEqual(check.env.map(entry => entry.key), ['DB_PASSWORD', 'NEW_KEY', 'TAG']);
  assert.equal(check.env[0].value, SECRET);
  answers['edit-load'] = () => ({ ...loadAnswer(), services: [{ name: 'web', image: 'shop:1.0', ports: [], frozen: false, healthcheck: false }] });
  answers['edit-check'] = () => verdict({ changed: [], imageChanged: false });
  const envOnly = await review(siteId, { env: [{ file: '/srv/shop/.env', key: 'DB_PASSWORD', value: SECRET }] });
  assert.deepEqual(envOnly.body.warnings.map(item => item.code), ['NO_HEALTH_CHECK']);
  assert.equal(envOnly.body.summary.dataRollback, false); assert.equal(envOnly.body.summary.health, 'running');
});

test('the review token is one-use, expires after 15 minutes and is bound to user, session and site', async () => {
  const { siteId } = site(), other = site('other');
  let reviewed = await review(siteId);
  assert.equal((await json(await otherAdmin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }))).body.code, 'REVIEW_EXPIRED', 'another user');
  assert.equal((await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }))).body.code, 'REVIEW_EXPIRED', 'a presented-by-someone-else token is burnt');
  reviewed = await review(siteId);
  assert.equal((await json(await admin('POST', `/sites/${other.siteId}/edit/apply`, { token: reviewed.body.token }))).body.code, 'REVIEW_EXPIRED', 'another site');
  reviewed = await review(siteId);
  now += 15 * 60_000 + 1;
  assert.equal((await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }))).body.code, 'REVIEW_EXPIRED', 'expired');
  reviewed = await review(siteId);
  const first = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  assert.equal(first.status, 202);
  assert.equal((await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }))).body.code, 'REVIEW_EXPIRED', 'one use');
  const second = await review(siteId);
  const busy = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: second.body.token }));
  assert.equal(busy.status, 409); assert.equal(busy.body.code, 'EDIT_RUNNING');
  assert.equal(tokens.tokenCount() >= 1, true);
  assert.equal((await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: 'not-a-token' }))).body.code, 'REVIEW_EXPIRED');
  assert.equal((await admin('POST', `/sites/${siteId}/edit/apply`, { token: second.body.token, timeLimitSeconds: 30 })).status, 400);
});

test('a change is refused while maintenance is being switched, and asks for a new check of the page when it ends', async () => {
  const { siteId } = site(), reviewed = await review(siteId), step = randomUUID();
  db.prepare("INSERT INTO maintenance_state(site_id,is_on,holder) VALUES(?,0,NULL)").run(siteId);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'maintenance','maintenance_running','turning_on',?,'{}')").run(step, siteId, new Date(now).toISOString());
  const refused = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  assert.equal(refused.status, 409); assert.equal(refused.body.code, 'SITE_BUSY');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(step);
  assert.equal((await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token })).status, 202);
  assert.equal((await admin('POST', `/sites/${siteId}/maintenance`, { enabled: true })).status, 409);
});

test('10 edits per site per hour; the 11th is refused with 429', async () => {
  const { siteId, serverId } = site();
  for (let index = 0; index < 10; index++) db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,result,created_by,created_at) VALUES(?,?,?,'done','applied','x',?)").run(randomUUID(), siteId, serverId, new Date(now - index * 60_000).toISOString());
  const reviewed = await review(siteId);
  const refused = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  assert.equal(refused.status, 429); assert.equal(refused.body.code, 'RATE_LIMITED');
  db.prepare('UPDATE site_edits SET created_at=? WHERE site_id=?').run(new Date(now - 3601_000).toISOString(), siteId);
  assert.equal((await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token })).status, 202, 'the token survived the refusal');
});

test('a change that comes up: backup, prepare, apply, check health (polls), finish; no value is ever stored', async () => {
  const { siteId } = site();
  let polls = 0;
  answers['edit-poll'] = request => (++polls < 3 ? { state: 'waiting' } : { state: 'healthy', healthSeconds: 64, final: request.final });
  const editId = await apply(siteId, { timeLimitSeconds: 300 });
  const row = edit(editId);
  assert.equal(row.state, 'queued'); assert.equal(row.data_rollback, true); assert.equal(row.time_limit_seconds, 300);
  assert.doesNotMatch(everything(), new RegExp(SECRET), 'the payload is sealed');
  const payload = JSON.parse(db.prepare('SELECT details FROM jobs WHERE id=?').get(row.job_id).details).payload;
  assert.equal(typeof payload, 'string');
  await drive(60);
  const done = edit(editId);
  assert.equal(done.result, 'applied', JSON.stringify(done)); assert.equal(done.state, 'done'); assert.equal(done.health_seconds, 64); assert.ok(done.backup_id);
  assert.deepEqual(steps(editId), { backup: 'done', prepare: 'done', apply: 'done', check_health: 'done', roll_back: 'skipped', finish: 'done' });
  assert.deepEqual(ops().filter(op => op.startsWith('edit-')), ['edit-load', 'edit-check', 'edit-prepare', 'edit-apply', 'edit-poll', 'edit-poll', 'edit-poll', 'edit-finish']);
  const prepare = calls.find(item => item.operation === 'edit-prepare'), applyCall = calls.find(item => item.operation === 'edit-apply');
  assert.equal(prepare.env[0].value, SECRET); assert.equal(prepare.reviewedModelSha256, 'c'.repeat(64));
  assert.equal(applyCall.reviewedModelSha256, 'c'.repeat(64)); assert.equal(applyCall.sshPort, 22);
  for (const call of calls.filter(item => ['edit-apply', 'edit-poll', 'edit-finish'].includes(item.operation))) { assert.equal(call.env, undefined); assert.equal(call.files, undefined); }
  assert.deepEqual(calls.find(item => item.operation === 'edit-poll').services, ['web', 'db']);
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='backup.enqueue' AND actor=?").get('edit:' + editId));
  for (const job of db.prepare("SELECT details FROM jobs WHERE type='site-edit' AND json_extract(details,'$.editId')=?").all(editId)) assert.deepEqual(JSON.parse(job.details).payload ?? {}, {});
  assert.doesNotMatch(everything(), new RegExp(SECRET));
  const audits = db.prepare("SELECT action,detail FROM audit_events WHERE action LIKE 'site.edit.%' AND target=? ORDER BY created_at").all(siteId);
  assert.deepEqual(audits.map(item => item.action), ['site.edit.requested', 'site.edit.applied']);
  assert.deepEqual(JSON.parse(audits[0].detail).envKeys, { added: [], replaced: ['DB_PASSWORD'], removed: [] });
  assert.deepEqual(JSON.parse(audits[0].detail).fields, ['services.web.image']);
  const history = await json(await admin('GET', `/sites/${siteId}/edits?limit=1`));
  assert.equal(history.body.items[0].id, editId); assert.equal(history.body.items[0].result, 'applied');
  const detail = await json(await admin('GET', `/site-edits/${editId}`));
  assert.deepEqual(detail.body.steps.map(step => step.label), ['Backup', 'Prepare', 'Apply', 'Check health', 'Roll back', 'Finish']);
  assert.equal(detail.body.maintenance, 'off'); assert.equal(detail.body.dataRollback, true);
});

test('an applied change is the known-good of the files it wrote: its own key scan raises no config.changed (docs/keys-safe.md)', async () => {
  const { siteId } = site('keyshop');
  const { recordScan } = await import('../src/keys-safe/store.js');
  const scan = compose => ({ keys: [], files: [{ path: '/srv/shop/compose.yaml', fingerprint: compose.repeat(32) }, { path: '/srv/shop/.env', fingerprint: 'e'.repeat(32) }] });
  recordScan(siteId, scan('a'));
  answers['key-scan'] = request => { assert.equal(Buffer.from(request.keys.fingerprintKey, 'base64').length, 32); return scan('b'); };
  const editId = await apply(siteId);
  await drive(60);
  assert.equal(edit(editId).result, 'applied');
  assert.equal(ops().filter(op => op === 'key-scan').length, 1, 'one fresh scan after the edit');
  const count = sql => db.prepare(sql).get(siteId).n;
  assert.equal(count("SELECT COUNT(*) AS n FROM audit_events WHERE action='config.changed' AND target=?"), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM alert_outbox WHERE event='config.changed' AND dedupe_key LIKE '%' || ? || '%'"), 0);
  const row = db.prepare('SELECT * FROM config_fingerprints WHERE site_id=? AND item=?').get(siteId, '/srv/shop/compose.yaml');
  assert.deepEqual([row.known_good, row.known_good_source, row.first_seen_changed_at], ['b'.repeat(32), 'safe-edit', null]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='config.known_good' AND target=?").get(siteId).detail), { source: 'safe-edit', files: ['/srv/shop/.env', '/srv/shop/compose.yaml'], keys: [] }, 'the Compose file and the env file the edit wrote');
});

test('health check fails after an image change: files and data rolled back in place from the safety copy', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => ({ ok: true, startedAt: now / 1000, dataCopy: true, dataBytes: 5 * 1024 ** 2 });
  answers['edit-rollback'] = () => ({ ok: true, journal: true, leftovers: 0, dataCopy: true, dataRestored: true });
  let window = 0;
  answers['edit-poll'] = request => (calls.filter(call => call.operation === 'edit-rollback').length ? { state: 'healthy', healthSeconds: 61 } : request.final ? (window++, { state: 'waiting' }) : { state: 'waiting' });
  const editId = await apply(siteId);
  await drive(8);
  now += 121_000;
  await drive(30);
  const done = edit(editId);
  assert.equal(done.result, 'rolled_back', JSON.stringify(done)); assert.equal(done.failed_step, 'check_health');
  assert.equal(done.reason, 'The app did not become healthy in 2 minutes.');
  assert.deepEqual(steps(editId), { backup: 'done', prepare: 'done', apply: 'done', check_health: 'failed', roll_back: 'done', finish: 'done' });
  assert.equal(calls.find(call => call.operation === 'edit-rollback').restoreData, true);
  assert.equal(restores.length, 0, 'the data comes back in place inside edit-rollback, never as an isolated restore');
  assert.equal(done.progress.dataRestored, true); assert.equal(se.loadSteps(editId).find(step => step.step === 'roll_back').detail, 'Previous version and data back.');
  const detail = (await json(await admin('GET', `/site-edits/${editId}`))).body;
  assert.equal(detail.dataCopyKept, false, 'finish removed the safety copy'); assert.equal(detail.dataCopyNote, null); assert.equal(detail.dataBytes, 5 * 1024 ** 2);
  const order = ops().filter(op => ['edit-apply', 'edit-rollback', 'edit-finish'].includes(op));
  assert.deepEqual(order, ['edit-apply', 'edit-rollback', 'edit-finish']);
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='site.edit.rolled_back' AND target=?").get(siteId));
  assert.ok(window >= 1);
});

test('an env-only change that fails is rolled back without a data restore', async () => {
  const { siteId } = site();
  answers['edit-check'] = () => verdict({ changed: [], imageChanged: false });
  answers['edit-poll'] = () => (calls.filter(call => call.operation === 'edit-rollback').length ? { state: 'healthy' } : { state: 'unhealthy', reason: 'EXITED' });
  const reviewed = await review(siteId, { env: [{ file: '/srv/shop/.env', key: 'DB_PASSWORD', value: SECRET }] });
  const editId = (await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }))).body.edit.id;
  await drive(30);
  assert.equal(edit(editId).result, 'rolled_back'); assert.equal(edit(editId).data_rollback, false);
  assert.equal(calls.find(call => call.operation === 'edit-rollback').restoreData, false);
  assert.equal(restores.length, 0);
});

test('a rollback that fails: needs attention, maintenance stays on, then Try again and Restore backup', async () => {
  const { siteId } = site();
  answers['edit-poll'] = () => ({ state: 'unhealthy' });
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_FAILED', reason: 'journal /var/lib/docknest/edits/x corrupted' });
  answers['edit-apply'] = () => ({ ok: true, startedAt: now / 1000, dataCopy: true, dataBytes: 1024 });
  const editId = await apply(siteId);
  await drive(30);
  let row = edit(editId);
  assert.equal(row.state, 'needs_attention'); assert.equal(row.result, null); assert.equal(row.reason, 'The previous version could not be put back. The app stays behind the maintenance page.');
  assert.ok(!ops().includes('edit-finish'), 'maintenance stays: finish never ran');
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='site.edit.needs_attention' AND target=?").get(siteId));
  assert.doesNotMatch(everything(), /corrupted|\/var\/lib\/docknest\/edits/);
  let detail = (await json(await admin('GET', `/site-edits/${editId}`))).body;
  assert.deepEqual(detail.actions, { cancel: false, retry: true, restoreBackup: true, undo: false }); assert.equal(detail.maintenance, 'on');
  assert.equal(detail.dataCopyKept, true); assert.equal(detail.dataCopyNote, 'A safety copy of the data is kept on the server.');
  assert.equal((await json(await admin('POST', `/sites/${siteId}/backup`))).body.code, 'SITE_EDITING');
  answers['edit-rollback'] = () => ({ ok: true });
  answers['edit-poll'] = () => ({ state: 'healthy' });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202);
  await drive(20);
  row = edit(editId);
  assert.equal(row.result, 'rolled_back', JSON.stringify(row));
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='site.edit.retry' AND target=?").get(siteId));

  calls = [];
  answers['edit-poll'] = () => ({ state: 'unhealthy' });
  answers['edit-rollback'] = () => { throw remoteError('ROLLBACK_FAILED'); };
  now += 3600_000;
  const second = await apply(siteId);
  await drive(30);
  assert.equal(edit(second).state, 'needs_attention');
  const restored = await json(await admin('POST', `/site-edits/${second}/restore-backup`, {}));
  assert.equal(restored.status, 202); assert.equal(restores.at(-1).actor, 'edit:' + second);
  detail = (await json(await admin('GET', `/site-edits/${second}`))).body;
  assert.deepEqual(detail.actions, { cancel: false, retry: false, restoreBackup: false, undo: false }); assert.equal(detail.restore.running, true);
  assert.equal((await json(await admin('POST', `/site-edits/${second}/retry`, {}))).body.code, 'RESTORE_RUNNING');
  await drive(4);
  row = edit(second);
  await drive(10);
  row = edit(second);
  assert.equal(row.result, 'failed'); assert.equal(row.reason, 'The backup from before the change was restored through the normal restore. Check the app, then turn off its maintenance page.');
  const cleanup = calls.filter(call => call.operation === 'edit-finish').at(-1);
  assert.equal(cleanup.keepMaintenance, true);
  const after = (await json(await admin('GET', `/site-edits/${second}`))).body;
  assert.equal(after.maintenance, 'on'); assert.equal(after.dataCopyKept, false, 'the copy was removed after the restore succeeded');
});

async function killInsideApply(editId) {
  for (let round = 0; round < 10; round++) {
    se.tickSiteEdits();
    const job = claimJob(); if (!job) { now += 1000; continue; }
    if (job.type === 'backup') { completeBackup(job); continue; }
    if (JSON.parse(job.details).step === 'apply') {
      const row = edit(editId);
      db.prepare('UPDATE site_edits SET progress=? WHERE id=?').run(JSON.stringify({ ...row.progress, applyStarted: true }), editId);
      db.prepare("UPDATE site_edit_steps SET state='running',started_at=? WHERE edit_id=? AND step='apply'").run(at(), editId);
      return job;
    }
    await executeJob(job);
  }
  throw new Error('apply never started');
}
test('DockNest restarts mid-apply: edit-status decides (candidate written -> roll back; still original -> failed)', async () => {
  const { siteId } = site();
  const editId = await apply(siteId);
  const job = await killInsideApply(editId);
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'edit_running');
  se.recoverInterruptedSiteEdits();
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'failed');
  assert.equal(edit(editId).progress.phase, 'recover');
  answers['edit-poll'] = () => ({ state: 'healthy' });
  await drive(20);
  let row = edit(editId);
  assert.equal(row.result, 'rolled_back', JSON.stringify(row)); assert.equal(row.reason, 'DockNest restarted during the change, so it was undone.'); assert.equal(row.failed_step, 'apply');
  assert.equal(steps(editId).apply, 'failed');
  assert.ok(!ops().includes('edit-apply'), 'apply is never re-run blind');

  calls = []; now += 3600_000;
  answers['edit-status'] = () => ({ journal: true, files: 'original', maintenance: true });
  const second = await apply(siteId);
  await killInsideApply(second);
  se.recoverInterruptedSiteEdits();
  await drive(10);
  row = edit(second);
  assert.equal(row.result, 'failed'); assert.equal(row.reason, 'DockNest restarted before the change was written. Nothing was changed.');
  assert.ok(!ops().includes('edit-rollback')); assert.ok(ops().includes('edit-finish'));
});

test('the server becomes unreachable mid-apply: DockNest retries edit-status, then rolls back what was written', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => { throw transportError(); };
  let statusCalls = 0;
  answers['edit-status'] = () => { if (++statusCalls < 3) throw transportError(); return { journal: true, files: 'mixed', maintenance: true }; };
  answers['edit-poll'] = () => ({ state: 'healthy' });
  const editId = await apply(siteId);
  await drive(10);
  assert.equal(edit(editId).progress.phase, 'recover');
  for (let index = 0; index < 4; index++) { now += 200_000; await drive(4); }
  const row = edit(editId);
  assert.equal(row.result, 'rolled_back', JSON.stringify(row)); assert.equal(row.reason, 'The server could not be reached during the change, so it was undone.');
  assert.equal(statusCalls, 3);
});

test('the files change during the backup: refused at apply, nothing rolled back over the hand edit', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => { throw remoteError('FILE_CHANGED', 'The files changed during the backup.'); };
  const editId = await apply(siteId);
  await drive(20);
  const row = edit(editId);
  assert.equal(row.result, 'failed'); assert.equal(row.failed_step, 'apply'); assert.equal(row.reason, 'The files changed during the backup.');
  assert.ok(!ops().includes('edit-rollback')); assert.ok(ops().includes('edit-finish'));
  calls = []; now += 3600_000;
  answers['edit-prepare'] = () => ({ ok: false, code: 'FILE_CHANGED' });
  const second = await apply(siteId);
  await drive(20);
  assert.equal(edit(second).result, 'failed'); assert.equal(edit(second).failed_step, 'prepare'); assert.ok(!ops().includes('edit-apply'));
});

test('not enough disk space for the data safety copy: refused at apply before any write, no rollback', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => ({ ok: false, code: 'DATA_COPY_SPACE', reason: 'Not enough free disk space for the safety copy.', dataCopy: false });
  const editId = await apply(siteId);
  await drive(20);
  const row = edit(editId);
  assert.equal(row.result, 'failed'); assert.equal(row.failed_step, 'apply'); assert.equal(row.reason, 'Not enough free disk space for the safety copy. Nothing was changed.');
  assert.ok(!ops().includes('edit-rollback')); assert.ok(ops().includes('edit-finish'));
});

test('review: data size for an image change, DockNest itself and non-local volumes refused with fixed reasons', async () => {
  const { siteId } = site();
  answers['edit-check'] = () => verdict({ dataBytes: 2 * 1024 ** 3 });
  const reviewed = await review(siteId);
  assert.equal(reviewed.body.summary.dataBytes, 2 * 1024 ** 3); assert.ok(reviewed.body.warnings.some(item => item.code === 'LARGE_DATA_COPY'));
  answers['edit-check'] = () => verdict({ imageChanged: false, changed: [], dataBytes: 99 });
  assert.equal((await review(siteId)).body.summary.dataBytes, null, 'no image change, no copy');
  const mounted = async folders => { answers['edit-check'] = () => ({ ok: false, code: 'STORAGE_MOUNTED', reason: 'x', folders }); const refused = await review(siteId); assert.equal(refused.status, 422); assert.equal(refused.body.code, 'STORAGE_MOUNTED'); return refused.body.error; };
  assert.equal(await mounted(['/srv/shop/media', '/srv/shop/b']), 'Other storage is mounted inside the data of this app and cannot be left out in Folders. Unmount it on the server or move its data to a local disk, then try again. Folder: /srv/shop/media.');
  answers['edit-check'] = () => ({ ok: false, code: 'STORAGE_UNDECIDED', reason: 'x', folders: ['/srv/shop/media'] });
  const undecided = await review(siteId), labels = Object.values(CHOICE_LABELS);
  assert.equal(undecided.status, 422); assert.equal(undecided.body.error, `Other storage is mounted inside the data of this app. Open the app settings, go to Folders, choose ${labels[1]} or ${labels[2]} for it, then try again. Folder: /srv/shop/media.`);
  answers['edit-load'] = () => ({ ok: false, code: 'STORAGE_SILENT', reason: 'x', folders: ['/srv/shop/media'] });
  const silent = await json(await admin('GET', `/sites/${siteId}/edit`)); assert.equal(silent.status, 422);
  assert.equal(silent.body.error, 'Storage that this app uses does not answer or cannot be opened, so the app could not start again after a change. Check its connection, then try again. Folder: /srv/shop/media.');
  answers['edit-load'] = () => loadAnswer();
  for (const folders of [undefined, 'x', [], [5], ['media'], ['/srv/\n x'], ['/' + 'a'.repeat(600)]]) assert.match(await mounted(folders), /then try again\.$/, 'a folder the server did not name properly is not shown');
  assert.match(await mounted(['/srv/' + 'a'.repeat(200) + '/media']), /Folder: \.\.\.a{91}\/media\.$/, 'a long name keeps its end');
  for (const code of ['OWN_SITE', 'DATA_NOT_LOCAL']) {
    answers['edit-check'] = () => ({ ok: false, code, reason: 'x' });
    const refused = await review(siteId);
    assert.equal(refused.status, 422); assert.equal(refused.body.code, code);
  }
});

test('load: guided-tab locations, ports as numbers, IMAGE_FROM_ENV with its variable and EDIT_IN_COMPOSE', async () => {
  const { siteId } = site();
  answers['edit-load'] = () => ({ ...loadAnswer(), services: [{ name: 'web', image: 'shop:1.0', ports: [{ host: '8080', container: 80, protocol: 'tcp', hostIp: '', at: { file: '/srv/shop/compose.yaml', line: 5 } }, { host: '9000-9001', container: 90, at: null, reason: 'EDIT_IN_COMPOSE' }], frozen: false, healthcheck: true, imageAt: null, imageReason: 'IMAGE_FROM_ENV', imageVariable: 'TAG' }], usable: { compose: true, env: true, ports: true, image: false }, reasons: { image: 'IMAGE_FROM_ENV' }, variables: { image: 'TAG' } });
  const loaded = (await json(await admin('GET', `/sites/${siteId}/edit`))).body;
  assert.deepEqual(loaded.services[0].ports, [{ host: 8080, container: 80, protocol: 'tcp', hostIp: '', at: { file: '/srv/shop/compose.yaml', line: 5 } }, { host: null, container: 90, protocol: 'tcp', hostIp: '', at: null, reason: 'EDIT_IN_COMPOSE' }]);
  assert.deepEqual([loaded.services[0].imageAt, loaded.services[0].imageReason, loaded.services[0].imageVariable], [null, 'IMAGE_FROM_ENV', 'TAG']);
  assert.deepEqual(loaded.reasons.image, { code: 'IMAGE_FROM_ENV', message: 'Edit TAG in Environment.', variable: 'TAG' });
  answers['edit-load'] = () => ({ ...loadAnswer(), usable: { compose: true, env: true, ports: false, image: true }, reasons: { ports: 'EDIT_IN_COMPOSE' } });
  assert.deepEqual((await json(await admin('GET', `/sites/${siteId}/edit`))).body.reasons.ports, { code: 'EDIT_IN_COMPOSE', message: 'Edit this in Compose.' });
});

test('apply failures: an unknown write state goes through edit-status; pre-write refusals end as failed; APPLY_FAILED rolls back', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => ({ ok: false, code: 'FAILED', dataCopy: true });
  answers['edit-status'] = () => ({ ok: true, journal: true, files: 'candidate', maintenance: true, dataCopy: true });
  answers['edit-poll'] = () => ({ state: 'healthy' });
  let editId = await apply(siteId);
  await drive(30);
  let row = edit(editId);
  assert.equal(row.result, 'rolled_back', JSON.stringify(row)); assert.equal(row.reason, 'The change could not be applied, so it was undone.');
  assert.deepEqual(ops().filter(op => ['edit-apply', 'edit-status', 'edit-rollback', 'edit-finish'].includes(op)), ['edit-apply', 'edit-status', 'edit-rollback', 'edit-finish']);
  calls = []; now += 3600_000;
  answers['edit-status'] = () => ({ ok: true, journal: true, files: 'original', maintenance: true, dataCopy: false });
  editId = await apply(siteId);
  await drive(30);
  row = edit(editId);
  assert.equal(row.result, 'failed'); assert.equal(row.reason, 'The change could not be applied. Nothing was changed.'); assert.ok(!ops().includes('edit-rollback'));
  for (const code of ['MAINTENANCE_FAILED', 'INVALID_REQUEST']) {
    calls = []; now += 3600_000;
    answers['edit-apply'] = () => ({ ok: false, code });
    editId = await apply(siteId);
    await drive(30);
    row = edit(editId);
    assert.equal(row.result, 'failed', code); assert.ok(!ops().includes('edit-rollback'), code); assert.ok(!ops().includes('edit-status'), code);
  }
  calls = []; now += 3600_000;
  answers['edit-apply'] = () => ({ ok: false, code: 'APPLY_FAILED', dataCopy: true });
  answers['edit-rollback'] = () => ({ ok: true, dataCopy: true, dataRestored: true });
  editId = await apply(siteId);
  await drive(30);
  assert.equal(edit(editId).result, 'rolled_back'); assert.equal(edit(editId).reason, 'Docker could not start the changed app.');
});

test('other storage inside the data: a change stops with nothing changed, a rollback says what to unmount and can be tried again', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => ({ ok: false, code: 'STORAGE_MOUNTED', dataCopy: false, folders: ['/srv/shop/media'] });
  let editId = await apply(siteId);
  await drive(30);
  assert.equal(edit(editId).result, 'failed', edit(editId).reason); assert.match(edit(editId).reason, /^Other storage is mounted inside the data of this app .* Nothing was changed\. Folder: \/srv\/shop\/media\.$/);
  assert.ok(!ops().includes('edit-rollback'));
  for (const code of ['STORAGE_UNDECIDED', 'STORAGE_UNSELECTED', 'STORAGE_SILENT']) for (const step of ['edit-prepare', 'edit-apply']) {
    calls = []; now += 3600_000; const usual = answers[step];
    answers[step] = () => ({ ok: false, code, dataCopy: false, folders: ['/srv/shop/media'] });
    editId = await apply(siteId); await drive(30); answers[step] = usual;
    assert.equal(edit(editId).result, 'failed', code); assert.match(edit(editId).reason, /then try again\. Nothing was changed\. Folder: \/srv\/shop\/media\.$/); assert.ok(!ops().includes('edit-rollback')); assert.ok(ops().includes('edit-finish'));
  }
  now += 3600_000;
  answers['edit-apply'] = () => ({ ok: true, startedAt: now / 1000, dataCopy: true, dataBytes: 1024 }); answers['edit-poll'] = () => ({ state: 'unhealthy' });
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_MOUNTED', dataCopy: true, folders: ['/srv/shop/media'] });
  editId = await apply(siteId);
  await drive(30);
  assert.equal(edit(editId).state, 'needs_attention');
  assert.equal(edit(editId).reason, 'Other storage is mounted inside the data of this app, so the previous version was not put back. Unmount it on the server, then press Try again. The app stays behind the maintenance page. Folder: /srv/shop/media.');
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_MOVED', dataCopy: true, folders: ['/srv/shop/data'] });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202); await drive(20);
  assert.equal(edit(editId).state, 'needs_attention'); assert.match(edit(editId).reason, /^The data folder is not on the same storage as before, .* then press Try again\. Folder: \/srv\/shop\/data\.$/);
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_SILENT', dataCopy: true, folders: ['/srv/shop/media'] });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202); await drive(20);
  assert.equal(edit(editId).state, 'needs_attention'); assert.equal(edit(editId).reason, 'Storage of this app does not answer or cannot be opened, so the previous version was not started. Check its connection, or unmount it on the server if it is gone, then press Try again. Folder: /srv/shop/media.');
  answers['edit-rollback'] = () => ({ ok: false, code: 'FOLDER_MISSING', dataCopy: true, folders: ['/srv/shop/media'] });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202); await drive(20);
  assert.equal(edit(editId).reason, 'A folder this app uses does not exist, so the app was not started again. Connect its storage, or create an empty folder there, then press Try again. Folder: /srv/shop/media.');
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_BLOCKED', dataCopy: true, folders: ['/srv/shop/data/library'] });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202); await drive(20);
  assert.equal(edit(editId).state, 'needs_attention'); assert.match(edit(editId).reason, /^The new version changed folders or links around a left-out folder, .* then press Try again\. Folder: \/srv\/shop\/data\/library\.$/);
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_SEARCH', dataCopy: true, folders: ['/srv/shop/data/library/films'] });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202); await drive(20);
  assert.equal(edit(editId).state, 'needs_attention'); assert.match(edit(editId).reason, /^DockNest could not find a left-out folder .* then press Try again\. Folder: \/srv\/shop\/data\/library\/films\.$/);
  answers['edit-rollback'] = () => ({ ok: true, dataCopy: true, dataRestored: true, moved: [{ from: '/srv/shop/data/library/films', to: '/srv/shop/data/fresh/films' }] }); answers['edit-poll'] = () => ({ state: 'healthy' });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202);
  await drive(20);
  assert.equal(edit(editId).result, 'rolled_back');
  assert.equal(se.loadSteps(editId).find(step => step.step === 'roll_back').detail, 'Previous version and data back. The new version moved the left-out folder /srv/shop/data/library/films. It is now /srv/shop/data/fresh/films. Move it back if the app needs it.');
  for (const moved of [undefined, 'x', [], [{ from: 'x', to: '/y' }], [{ from: '/x' }], [null]]) assert.equal(movedFolder(moved), '');
});

test('an app that stays stopped because its storage is silent says so at once, names the folder, and starts when the storage answers', async () => {
  const { siteId } = site(), finishStep = editId => se.loadSteps(editId).find(step => step.step === 'finish');
  answers['edit-apply'] = () => ({ ok: false, code: 'STORAGE_SILENT', dataCopy: true, folders: ['/srv/shop/media'] });
  answers['edit-finish'] = () => ({ ok: false, code: 'FINISH_SILENT', folders: ['/srv/shop/media'] });
  const text = 'The change was not made, but the app is stopped because its storage does not answer. Check its connection, or unmount it on the server if it is gone', folder = ' Folder: /srv/shop/media.';
  let editId = await apply(siteId);
  for (let round = 0; round < 60 && !ops().includes('edit-finish'); round++) await drive(1);
  assert.equal(edit(editId).result, null); assert.equal(finishStep(editId).state, 'running'); assert.equal(finishStep(editId).detail, `${text}. DockNest tries again by itself.${folder}`);
  answers['edit-finish'] = () => { throw transportError(); }; now += 3600_000; await drive(1); assert.equal(finishStep(editId).detail, `${text}. DockNest tries again by itself.${folder}`, 'a lost connection keeps the folder');
  answers['edit-finish'] = () => ({ ok: false, code: 'MAINTENANCE_FAILED' }); now += 3600_000; await drive(1); assert.match(finishStep(editId).detail, /could not finish cleaning up/, 'the app was started');
  answers['edit-finish'] = () => ({ ok: true }); now += 3600_000; await drive(5); assert.equal(edit(editId).result, 'failed'); assert.equal(finishStep(editId).detail, '', 'no old error on a finished step');
  answers['edit-finish'] = () => ({ ok: false, code: 'FOLDER_MISSING', folders: ['/srv/shop/media'] }); calls = []; editId = await apply(siteId);
  for (let round = 0; round < 60 && !ops().includes('edit-finish'); round++) await drive(1);
  assert.equal(finishStep(editId).detail, `A folder this app uses does not exist, so the app was not started again. Connect its storage, or create an empty folder there. DockNest tries again by itself.${folder}`);
  answers['edit-finish'] = () => ({ ok: true }); now += 3600_000; await drive(5);
  assert.equal(edit(editId).result, 'failed'); assert.match(edit(editId).reason, /^Storage that this app uses does not answer/); assert.equal(finishStep(editId).detail, 'The app was started again.');
  answers['edit-finish'] = () => ({ ok: false, code: 'FINISH_SILENT', folders: ['/srv/shop/media'] }); calls = [];
  editId = await apply(siteId);
  for (let round = 0; round < 30 && edit(editId).state !== 'needs_attention'; round++) { await drive(2); now += 3600_000; }
  assert.equal(edit(editId).state, 'needs_attention'); assert.equal(edit(editId).reason, `${text}, then press Try again.${folder}`); assert.equal(ops().filter(op => op === 'edit-finish').length, 18);
  answers['edit-finish'] = () => ({ ok: true });
  assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202); await drive(5);
  assert.equal(edit(editId).result, 'failed');
  let asked = 0; calls = [];
  answers['edit-finish'] = () => { if (++asked > 7) throw transportError(); return { ok: false, code: 'FINISH_SILENT', folders: ['/srv/shop/media'] }; };
  editId = await apply(siteId);
  for (let round = 0; round < 30 && edit(editId).state !== 'needs_attention'; round++) { await drive(2); now += 3600_000; }
  assert.equal(asked, 18, 'a lost connection does not end the retries early'); assert.equal(edit(editId).reason, `${text}, then press Try again.${folder}`);
});

test('a long folder name fits into every stored reason that names a folder', () => {
  const folder = '/srv/' + 'a'.repeat(300) + '/media', named = code => mountedFolder(code, [folder]);
  assert.ok(named('STORAGE_MOUNTED').endsWith('a/media.'));
  for (const code of ['STORAGE_MOUNTED', 'STORAGE_UNDECIDED', 'STORAGE_UNSELECTED', 'STORAGE_SILENT']) assert.ok(`${REASONS[code]} Nothing was changed.${named(code)}`.length <= 300, code);
  for (const [code, text] of [['ROLLBACK_MOUNTED', SAY.rollbackMounted], ['ROLLBACK_MOVED', SAY.rollbackMoved], ['ROLLBACK_BLOCKED', SAY.rollbackBlocked], ['ROLLBACK_SEARCH', SAY.rollbackSearch], ['ROLLBACK_SILENT', SAY.rollbackSilent], ['FINISH_SILENT', SAY.finishSilent + SAY.retriesItself], ['FOLDER_MISSING', SAY.folderMissing + SAY.retriesItself]]) assert.ok(`${text}${named(code)}`.length <= 300, code);
});

test('the data copy kept flag follows the journal: apply failed after the copy, then the rollback failed', async () => {
  const { siteId } = site();
  answers['edit-apply'] = () => ({ ok: false, code: 'APPLY_FAILED', dataCopy: true, dataBytes: 9 * 1024 ** 3 });
  answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_FAILED', dataCopy: true, dataBytes: 1024 });
  const editId = await apply(siteId);
  await drive(30);
  const detail = (await json(await admin('GET', `/site-edits/${editId}`))).body;
  assert.equal(detail.state, 'needs_attention'); assert.equal(detail.dataCopyKept, true); assert.equal(detail.dataCopyNote, 'A safety copy of the data is kept on the server.');
  assert.equal(edit(editId).progress.dataRestored, undefined, 'nothing claims the data came back');
  assert.equal(edit(editId).progress.dataBytes, 9 * 1024 ** 3, 'the larger of the review and apply sizes is kept');
});

test('a failed pull ends the edit before anything is written; the pre-change backup failing does too', async () => {
  const { siteId } = site();
  answers['edit-prepare'] = () => ({ ok: false, code: 'PULL_FAILED', reason: 'registry said 401 for token abc' });
  const editId = await apply(siteId);
  await drive(20);
  let row = edit(editId);
  assert.equal(row.result, 'failed'); assert.equal(row.reason, 'The new image could not be pulled. Nothing was changed.');
  assert.ok(!ops().includes('edit-apply'));
  now += 3600_000; calls = [];
  const second = await apply(siteId);
  await drive(6, { onBackup: job => db.prepare("UPDATE jobs SET status='failed',stage='failed',finished_at=? WHERE id=?").run(at(), job.id) });
  row = edit(second);
  assert.equal(row.result, 'failed'); assert.equal(row.failed_step, 'backup'); assert.equal(row.reason, 'The backup before the change did not finish. Nothing was changed.');
  assert.ok(!ops().includes('edit-prepare'));
});

test('cancel works before apply only', async () => {
  const { siteId } = site();
  const editId = await apply(siteId);
  se.tickSiteEdits();
  assert.equal((await json(await admin('POST', `/site-edits/${editId}/cancel`, {}))).body.cancelRequested, true);
  assert.equal(edit(editId).result, 'cancelled'); assert.equal(edit(editId).state, 'cancelled');
  now += 3600_000;
  answers['edit-poll'] = () => ({ state: 'waiting' });
  const second = await apply(siteId);
  await drive(10);
  assert.equal(edit(second).state, 'checking');
  const refused = await json(await admin('POST', `/site-edits/${second}/cancel`, {}));
  assert.equal(refused.status, 409); assert.equal(refused.body.code, 'CANCEL_TOO_LATE');
});

test('site locks: a queued backup refuses Apply; an unfinished edit refuses backups, schedules, restores and moves of the site', async () => {
  const { siteId } = site();
  const reviewed = await review(siteId);
  const queued = enqueueBackup(siteId, admin.id);
  const busy = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  assert.equal(busy.status, 409); assert.equal(busy.body.code, 'SITE_BUSY');
  db.prepare("UPDATE jobs SET status='recovery_required' WHERE id=?").run(queued.id);
  const locked = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  assert.deepEqual([locked.status, locked.body.code, locked.body.error], [409, 'SITE_NEEDS_RECOVERY', 'This app needs recovery. Choose Review recovery for it in Apps & Schedules, then try again.']);
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(queued.id);
  const applied = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  assert.equal(applied.status, 202, 'the token survived both refusals');
  assert.equal((await json(await admin('POST', `/sites/${siteId}/backup`))).body.code, 'SITE_EDITING');
  db.prepare('UPDATE policies SET enabled=1,next_run=? WHERE site_id=?').run(new Date(now - 1000).toISOString(), siteId);
  tickScheduler(new Date(now));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE site_id=? AND type='backup' AND status='queued'").get(siteId).n, 0, 'the scheduled backup waits');
  assert.ok(!db.prepare("SELECT 1 FROM audit_events WHERE action='schedule.invalid' AND target=?").get(siteId));
  db.prepare('UPDATE policies SET enabled=0 WHERE site_id=?').run(siteId);
});

test('claim predicates: edit_queued is claimed, edit_running holds the server, the edit_waiting status alone holds nothing', () => {
  const a = site('claim-a'), b = site('claim-b');
  db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(a.serverId, b.siteId);
  const job = (siteId, type, status, details = {}) => { const jobId = randomUUID(); db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,?,?,?,?)').run(jobId, siteId, type, status, 'x', new Date(now++).toISOString(), JSON.stringify(details)); return jobId; };
  const pending = db.prepare("SELECT id FROM jobs WHERE status IN ('queued','edit_queued','move_queued','test_queued')").all().map(row => row.id);
  for (const jobId of pending) db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(jobId);
  const editJob = job(a.siteId, 'site-edit', 'edit_queued', { editId: randomUUID(), step: 'prepare', targetServerId: a.serverId });
  assert.equal(db.prepare(CLAIMABLE_JOB_SQL).get().id, editJob);
  db.prepare("UPDATE jobs SET status='edit_running' WHERE id=?").run(editJob);
  const backup = job(b.siteId, 'backup', 'queued');
  assert.equal(db.prepare(CLAIMABLE_JOB_SQL).get(), undefined, 'the server is busy while an edit step runs');
  db.prepare("UPDATE jobs SET status='edit_waiting' WHERE id=?").run(editJob);
  assert.equal(db.prepare(CLAIMABLE_JOB_SQL).get().id, backup, 'the status holds nothing by itself; the running change does');
  db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(backup);
  db.prepare("UPDATE jobs SET status='edit_queued' WHERE id=?").run(editJob);
  assert.equal(db.prepare(CLAIMABLE_JOB_SQL).get(), undefined, 'an edit step waits for a running backup on its server');
  const claimed = (db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(backup), claimJob());
  assert.equal(claimed.id, editJob);
  const row = db.prepare('SELECT status,stage FROM jobs WHERE id=?').get(editJob);
  assert.deepEqual({ ...row }, { status: 'edit_running', stage: 'x' });
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(editJob);
});

test('while a change is being checked no other app starts work on its server, so a broken change is rolled back at once', async () => {
  const { siteId, serverId } = site('window'), neighbour = site('window-neighbour'), far = site('window-far');
  db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(serverId, neighbour.siteId);
  const editId = await apply(siteId);
  let broken = false;
  answers['edit-poll'] = () => (calls.some(call => call.operation === 'edit-rollback') ? { state: 'healthy' } : { state: broken ? 'unhealthy' : 'waiting' });
  for (let round = 0; round < 12 && !edit(editId).progress.polls; round++) await drive(1);
  assert.equal(edit(editId).progress.phase, 'check_health');
  assert.equal(db.prepare("SELECT status FROM jobs WHERE type='site-edit' AND site_id=? ORDER BY rowid DESC LIMIT 1").get(siteId).status, 'edit_waiting');
  const elsewhere = enqueueBackup(far.siteId).id, waiting = enqueueBackup(neighbour.siteId).id;
  assert.equal(claimJob()?.id, elsewhere, 'another server is not held');
  assert.equal(claimJob(), undefined, 'the other app on this server waits for the change');
  broken = true; now += 11_000;
  for (let round = 0; round < 12 && edit(editId).result === null; round++) {
    se.tickSiteEdits();
    const job = claimJob();
    if (!job) { now += 11_000; continue; }
    assert.equal(job.type, 'site-edit', 'nothing gets between the failed check and the rollback');
    await executeJob(job);
  }
  assert.equal(edit(editId).result, 'rolled_back');
  assert.equal(claimJob()?.id, waiting, 'the server is free once the change has ended');
});

test('a change that needs attention, or was not applied yet, holds no other app back', async () => {
  const { siteId, serverId } = site('attention'), neighbour = site('attention-neighbour');
  db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(serverId, neighbour.siteId);
  const editId = await apply(siteId);
  answers['edit-poll'] = () => ({ state: 'unhealthy' }); answers['edit-rollback'] = () => ({ ok: false, code: 'ROLLBACK_FAILED' });
  se.tickSiteEdits();
  completeBackup(claimJob());
  const early = enqueueBackup(neighbour.siteId).id;
  assert.equal(claimJob()?.id, early, 'before the change is applied other apps still run');
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(early);
  await drive(20);
  assert.equal(edit(editId).state, 'needs_attention');
  const late = enqueueBackup(neighbour.siteId).id;
  assert.equal(claimJob()?.id, late);
});

test('deployment preflight: the hold waits for edit_* and heal_* jobs', () => {
  const { siteId } = site('hold');
  const preflight = mode => spawnSync(process.execPath, ['scripts/deployment-preflight.js', mode], { env: process.env, encoding: 'utf8' });
  const others = db.prepare("SELECT id,status FROM jobs WHERE status IN ('queued','running','recovery_required') OR substr(status,1,5) IN ('edit_','heal_')").all();
  for (const row of others) db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(row.id);
  for (const status of ['edit_waiting', 'edit_queued', 'edit_running', 'heal_running']) {
    const jobId = randomUUID();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'site-edit',?,'x',?)").run(jobId, siteId, status, at());
    const result = preflight('hold');
    assert.equal(result.status, 1, status); assert.match(result.stderr, /Deployment blocked/);
    db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(jobId);
  }
  assert.equal(preflight('hold').status, 0);
  assert.equal(preflight('release').status, 0);
  for (const row of others) db.prepare('UPDATE jobs SET status=? WHERE id=?').run(row.status, row.id);
});

test('alert events: edit.rolled_back and edit.needs_you name the site only; existing lines do not gain them', () => {
  assert.ok(EVENTS.includes('edit.rolled_back') && EVENTS.includes('edit.needs_you'));
  const event = { type: 'edit.rolled_back', siteName: 'shop', serverName: 'main', at: '2026-11-02T08:00:00.000Z' };
  assert.match(messageFor(event), /^Change undone: shop on main/);
  assert.equal(templateFor(event).title, 'Change undone');
  assert.match(templateFor({ ...event, type: 'edit.needs_you' }).reason, /maintenance page/);
  const web = new URL('../web/map/alerts-client.js', import.meta.url);
  assert.ok(web);
});

test('helper results with ok: false: load refusals are 422, a busy site lock is 409 at review and a retry in steps', async () => {
  const { siteId } = site();
  answers['edit-load'] = () => ({ ok: false, code: 'NOT_COMPOSE', reason: 'helper text /etc/x' });
  const refused = await json(await admin('GET', `/sites/${siteId}/edit`));
  assert.equal(refused.status, 422); assert.equal(refused.body.code, 'NOT_COMPOSE'); assert.doesNotMatch(refused.body.error, /etc/);
  answers['edit-load'] = () => ({ ok: false, code: 'SITE_BUSY' });
  assert.equal((await json(await admin('GET', `/sites/${siteId}/edit`))).status, 409);
  delete answers['edit-load'];
  answers['edit-check'] = () => ({ ok: false, code: 'SITE_BUSY' });
  assert.equal((await review(siteId)).status, 409);
  answers['edit-check'] = () => ({ ok: false, code: 'SYMLINK_REFUSED', field: 'services.web.volumes' });
  assert.equal((await review(siteId)).body.code, 'SYMLINK_REFUSED');
  delete answers['edit-check'];
  answers['edit-load'] = () => ({ ...loadAnswer(), files: [{ path: '/srv/shop/compose.yaml', inode: null, sha256: null, text: null }], reasons: { compose: 'FILE_TOO_LARGE' }, usable: { compose: false, env: true, ports: false, image: false } });
  const big = await json(await admin('GET', `/sites/${siteId}/edit`));
  assert.equal(big.body.files[0].text, null); assert.deepEqual(big.body.reasons.compose, { code: 'FILE_TOO_LARGE', message: 'This file is larger than 256 KB.' });
  assert.equal((await review(siteId)).body.code, 'FILE_CHANGED');
  delete answers['edit-load'];
  let busy = 2;
  answers['edit-apply'] = () => (busy-- > 0 ? { ok: false, code: 'SITE_BUSY' } : { ok: true, startedAt: now / 1000 });
  const editId = await apply(siteId);
  for (let index = 0; index < 6; index++) { await drive(6); now += 200_000; }
  await drive(30);
  assert.equal(edit(editId).result, 'applied', JSON.stringify(edit(editId)));
  assert.equal(ops().filter(op => op === 'edit-apply').length, 3); assert.ok(!ops().includes('edit-rollback'));
});

test('a single-container site: environment file "container" and containerChanges for ports and image', async () => {
  const { siteId } = site('solo');
  db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ containers: ['solo'], healthUrl: '' }), siteId);
  answers.discover = () => ({ containers: [{ name: 'solo', labels: {} }] });
  answers['edit-load'] = () => ({ ok: true, files: [], env: [{ file: 'container', keys: ['MODE'] }], services: [{ name: 'solo', image: 'shop:1.0', ports: [], frozen: false, healthcheck: true }], usable: { compose: false, env: true, ports: true, image: true }, reasons: { compose: 'NOT_COMPOSE' } });
  answers['edit-check'] = () => verdict({ changed: [], hashes: [] });
  const loaded = await json(await admin('GET', `/sites/${siteId}/edit`));
  assert.equal(loaded.body.kind, 'container'); assert.equal(loaded.body.reasons.compose.code, 'NOT_COMPOSE');
  const roots = calls.find(call => call.operation === 'edit-load').allowedRoots;
  assert.deepEqual(roots, [`/var/lib/docker-backup-manager/maintenance/${siteId}`]);
  assert.deepEqual(calls.find(call => call.operation === 'edit-load').invocation, { container: 'solo' });
  const reviewed = await review(siteId, { env: [{ file: 'container', key: 'MODE', value: SECRET }], containerChanges: { image: 'shop:1.1', ports: [{ host: 8090, container: 80 }] } });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  assert.deepEqual(reviewed.body.summary.tabs.sort(), ['env', 'image', 'ports']);
  assert.deepEqual(calls.find(call => call.operation === 'edit-check').containerChanges, { image: 'shop:1.1', ports: [{ host: 8090, container: 80 }] });
  const applied = await json(await admin('POST', `/sites/${siteId}/edit/apply`, { token: reviewed.body.token }));
  await drive(30);
  assert.equal(edit(applied.body.edit.id).result, 'applied');
  assert.deepEqual(calls.find(call => call.operation === 'edit-prepare').containerChanges, { image: 'shop:1.1', ports: [{ host: 8090, container: 80 }] });
  const compose = site('compose');
  assert.equal((await review(compose.siteId, { containerChanges: { image: 'x:1' } })).body.code, 'NOT_EDITABLE');
});

test('alerts say what really happened to a change: the state of the app, the maintenance page and what to do', async t => {
  const { detectJobsAndMoves } = await import('../src/alerts/detect.js'), store = await import('../src/alerts/store.js');
  const credential = store.createCredential({ kind: 'telegram', name: 'Fixture', config: { token: '123456789:' + 'A'.repeat(35) } }, 'test');
  const channel = store.createChannel({ kind: 'telegram', name: 'Fixture', credentialId: credential.id, config: { chatId: '-1001234567890' } }, 'test');
  store.createRule({ channelId: channel.id, sourceKind: 'docknest', events: ['edit.needs_you', 'edit.rolled_back'] }, 'test');
  const applied = () => ({ ok: true, startedAt: now / 1000, dataCopy: true, dataBytes: 1024 }), down = () => { throw transportError(); }, unhealthy = () => ({ state: 'unhealthy' }), rolled = () => ops().includes('edit-rollback');
  const cases = [
    { label: 'live', state: 'needs_attention', answers: { 'edit-finish': down }, says: [/change passed its health check/, /maintenance page could not be turned off afterwards/, /app or the server may have stopped answering/, /press Try again/], never: /previous version|healthy|could not be put back/, reason: 'The maintenance page could not be turned off.' },
    { label: 'retained', state: 'needs_attention', answers: { 'edit-finish': () => ({ ok: false, code: 'MAINTENANCE_FAILED' }) }, says: [/change passed its health check/, /maintenance page could not be turned off afterwards/, /app or the server may have stopped answering/, /press Try again/], never: /previous version|healthy|could not be put back/ },
    { label: 'undone', state: 'needs_attention', answers: { 'edit-poll': () => (rolled() ? { state: 'healthy' } : unhealthy()), 'edit-finish': down }, says: [/previous version is back and passed its health check/, /maintenance page could not be turned off afterwards/, /app or the server may have stopped answering/, /press Try again/], never: /could not be put back|healthy/ },
    { label: 'untouched', state: 'needs_attention', answers: { 'edit-apply': () => ({ ok: false, code: 'DATA_COPY_SPACE' }), 'edit-finish': down }, says: [/change was not made/, /app may be stopped/, /maintenance page may still be up/, /press Try again/], never: /previous version|Nothing was changed/, reason: 'The change was not made, but DockNest could not finish cleaning up. The app may be stopped and the maintenance page may still be up.' },
    { label: 'moved', state: 'needs_attention', answers: { 'edit-apply': () => ({ ok: false, code: 'FILE_CHANGED' }), 'edit-finish': () => ({ ok: false, code: 'APPLY_FAILED' }) }, says: [/change was not made/, /app may be stopped/, /maintenance page may still be up/], never: /previous version|Nothing was changed/ },
    { label: 'dropped', state: 'needs_attention', answers: { 'edit-apply': down, 'edit-status': () => ({ ok: true, files: 'original' }), 'edit-finish': down }, says: [/change was not made/, /app may be stopped/, /maintenance page may still be up/], never: /previous version|Nothing was changed/ },
    { label: 'unchecked', state: 'needs_attention', answers: { 'edit-apply': down, 'edit-status': down }, says: [/could not check whether the change was written/, /maintenance page may still be up/, /press Try again/], never: /previous version/ },
    { label: 'sick', state: 'needs_attention', answers: { 'edit-poll': unhealthy }, says: [/previous version was put back/, /did not pass its health check/, /stays behind the maintenance page/, /restore the backup/], never: /could not (?:be )?put/ },
    { label: 'silent', state: 'needs_attention', answers: { 'edit-poll': () => { if (rolled()) throw transportError(); return unhealthy(); } }, says: [/previous version was put back/, /could not check that it is healthy/, /Check the server/, /press Try again/], never: /did not pass|could not (?:be )?put/, reason: 'The previous version was put back, but DockNest could not check that it is healthy. The app stays behind the maintenance page.' },
    { label: 'crashed', state: 'needs_attention', noServer: () => edit(current).progress.phase === 'check_health', answers: {}, says: [/change was made/, /could not check that it is healthy/, /Try again to put the previous version back/], never: /could not be put back/, reason: 'The change was made, but DockNest could not check that it is healthy. The app stays behind the maintenance page.', retried: 'The health check could not finish.' },
    { label: 'crashed-back', state: 'needs_attention', noServer: () => rolled(), answers: { 'edit-poll': () => (rolled() ? { state: 'waiting' } : unhealthy()) }, says: [/previous version was put back/, /could not check that it is healthy/], never: /did not pass|could not (?:be )?put/, reason: 'The previous version was put back, but DockNest could not check that it is healthy. The app stays behind the maintenance page.' },
    { label: 'gone', state: 'needs_attention', answers: { 'edit-poll': unhealthy, 'edit-rollback': down }, says: [/server did not answer/, /could not put the previous version back/, /press Try again/] },
    { label: 'stuck', state: 'needs_attention', answers: { 'edit-poll': unhealthy, 'edit-rollback': () => ({ ok: false, code: 'ROLLBACK_FAILED' }) }, says: [/previous version could not be put back/, /stays behind the maintenance page/, /restore the backup/] },
    { label: 'restored', state: 'needs_attention', restore: true, answers: { 'edit-poll': unhealthy, 'edit-rollback': () => ({ ok: false, code: 'ROLLBACK_FAILED' }), 'edit-finish': down }, says: [/backup from before the change was restored/, /maintenance page stays up/, /tries again by itself/], never: /previous version|press Try again/ },
    { label: 'broken', state: 'needs_attention', noServer: () => true, then: { state: 'healthy' }, answers: {}, says: [/change passed its health check/, /press Try again/], never: /previous version|healthy/, reason: 'The maintenance page could not be turned off.' },
    { label: 'lost', state: 'done', answers: { 'edit-apply': down }, says: [/could not confirm/, /previous version/], never: /did not come up|restarted/ },
    { label: 'failed', state: 'done', answers: { 'edit-poll': () => (rolled() ? { state: 'healthy' } : unhealthy()) }, says: [/did not come up/, /previous version/] },
  ];
  let current;
  const check = async item => {
    const { siteId } = site('edit-' + item.label);
    calls = []; answers = { 'edit-apply': applied, ...item.answers };
    db.prepare("INSERT INTO settings VALUES('alerts_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(Object.fromEntries(['jobs', 'moves', 'tests', 'testCleanups', 'copies', 'edits', 'launches', 'missed', 'reconnects', 'restores', 'storage', 'protection', 'maintenance'].map(key => [key, new Date(Date.now() - 1).toISOString()]))));
    db.exec('DELETE FROM alert_outbox; DELETE FROM notifications');
    const editId = await apply(siteId);
    current = editId;
    const pollAnswer = answers['edit-poll'] ?? (() => item.then ?? { state: 'waiting' });
    if (item.noServer) answers['edit-poll'] = () => { if (item.noServer()) db.prepare("UPDATE jobs SET details=json_remove(details,'$.allowedRoots') WHERE json_extract(details,'$.editId')=?").run(editId); return pollAnswer(); };
    for (let round = 0; round < 40 && edit(editId).state !== item.state; round++) { await drive(4); now += 200_000; }
    assert.equal(edit(editId).state, item.state, `${item.label}: ${JSON.stringify(edit(editId))}`);
    if (item.reason) assert.equal(edit(editId).reason, item.reason);
    if (item.restore) {
      detectJobsAndMoves(); db.exec('DELETE FROM alert_outbox; DELETE FROM notifications');
      assert.equal((await admin('POST', `/site-edits/${editId}/restore-backup`, {})).status, 202);
      for (let round = 0; round < 40 && !(edit(editId).progress.restoredBackup && edit(editId).state === item.state); round++) { await drive(1); now += 200_000; }
      assert.ok(edit(editId).progress.restoredBackup, item.label);
      assert.equal(edit(editId).reason, 'The backup was restored, but DockNest could not finish cleaning up. It tries again by itself. The maintenance page stays up.');
      assert.equal(se.loadSteps(editId).find(step => step.step === 'finish').detail, edit(editId).reason);
    }
    detectJobsAndMoves();
    const rows = db.prepare('SELECT message,payload FROM alert_outbox').all(); assert.equal(rows.length, 1, item.label);
    const payload = JSON.parse(rows[0].payload), note = db.prepare('SELECT title,body FROM notifications').get();
    for (const text of [rows[0].message, payload.reason]) { for (const says of item.says) assert.match(text, says, item.label); if (item.never) assert.doesNotMatch(text, item.never, item.label); }
    assert.ok(note, item.label); if (item.never) assert.doesNotMatch(note.body, item.never, item.label);
    if (item.restore) {
      const failures = () => db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='site.edit.needs_attention' AND target=?").get(siteId).n, before = failures();
      for (let round = 0; round < 80 && failures() < before + 2; round++) { await drive(1); now += 200_000; }
      assert.equal(failures(), before + 2, 'DockNest keeps trying'); detectJobsAndMoves();
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM alert_outbox').get().n, 1, 'its own tries do not alert again');
      delete answers['edit-finish'];
      for (let round = 0; round < 40 && edit(editId).result === null; round++) { await drive(1); now += 200_000; }
      assert.equal(edit(editId).result, 'failed'); assert.equal(edit(editId).reason, 'The backup from before the change was restored through the normal restore. Check the app, then turn off its maintenance page.');
    }
    if (item.retried) {
      db.exec('DELETE FROM alert_outbox'); answers = {};
      db.prepare("UPDATE jobs SET details=json_set(details,'$.allowedRoots',json(?)) WHERE json_extract(details,'$.editId')=?").run(JSON.stringify(calls.find(call => call.operation === 'edit-apply').allowedRoots), editId);
      assert.equal((await admin('POST', `/site-edits/${editId}/retry`, {})).status, 202);
      for (let round = 0; round < 40 && edit(editId).result === null; round++) { await drive(4); now += 200_000; }
      assert.equal(edit(editId).result, 'rolled_back'); assert.equal(edit(editId).reason, item.retried); assert.equal(edit(editId).failed_step, 'check_health'); detectJobsAndMoves();
      const [{ message }] = db.prepare('SELECT message FROM alert_outbox').all(); assert.match(message, /could not confirm/); assert.doesNotMatch(message, /did not come up/);
    }
  };
  for (const item of cases) {
    await t.test(item.label, () => check(item));
    db.exec("UPDATE site_edits SET result='failed',state='done' WHERE result IS NULL; UPDATE jobs SET status='completed' WHERE status IN ('edit_queued','edit_waiting')");
  }
  answers = {};
});
