import { listenAllowed } from './listen-allowed.js';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import ssh2 from 'ssh2';

const root = await mkdtemp(join(tmpdir(), 'docknest-old-server-gone-'));
Object.assign(process.env, { DATA_DIR: root, BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { seal, digest } = await import('../src/crypto.js');
const engine = await import('../src/engine.js');
const journal = await import('../src/artifact-journal.js');
const siteStorage = await import('../src/site-storage.js');
const storage = await import('../src/storage.js');
const detect = await import('../src/alerts/detect.js');
const { hostResolver } = await import('../src/domains/check.js');
const { backupFilename } = await import('../src/backup-layout.js');
const { edge, goneLimits } = await import('../src/old-server-gone.js');
const { recordDockLocation } = await import('../src/dock-location.js');
const { connect } = await import('../src/ssh.js');
const DOCK = 'abcdef012345', hostname = os.hostname;
const realEdge = { ...edge };
Object.assign(goneLimits, { tryMs: 40, retryMs: 5, lookupMs: 200, answerMs: 2000 });

const keys = ssh2.utils.generateKeyPairSync('ed25519'), hostKey = createHash('sha256').update(ssh2.utils.parseKey(keys.public).getPublicSSH()).digest('hex');
let targetAnswers = () => true, targetAsked = 0;
const clients = new Set(), targets = new ssh2.Server({ hostKeys: [keys.private] }, client => {
  clients.add(client);
  client.on('error', () => {});
  client.on('authentication', context => context.accept());
  client.on('ready', () => client.on('session', accept => accept().on('exec', acceptExec => {
    const stream = acceptExec();
    let input = '';
    stream.on('data', chunk => { input += chunk; });
    stream.on('end', () => {
      targetAsked++;
      if (!targetAnswers(targetAsked)) { client.end(); return; }
      stream.write(JSON.stringify({ result: { docker: '28.1.0', architecture: 'x86_64', uid: 0, freeBytes: 1e13, totalBytes: 2e13 } }) + '\n');
      stream.exit(0); stream.end();
    });
  })));
});
await new Promise(resolve => targets.listen(0, '127.0.0.1', resolve));
const targetPort = targets.address().port;
const listener = await listenAllowed(app), base = `http://127.0.0.1:${listener.address().port}/api`;
after(async () => { listener.close(); for (const client of clients) client.end(); targets.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const stamp = () => new Date().toISOString();
let network, connects, hostKeyChanged, sequence = 0;
const silent = async ms => { await wait(ms); return 'silent'; };
beforeEach(() => {
  network = { '127.0.0.1': ['2d00::f1'] }; connects = []; edge.bootId = () => null; hostKeyChanged = false; targetAsked = 0; targetAnswers = () => true; os.hostname = hostname;
  db.exec("DELETE FROM storage_targets; DELETE FROM settings WHERE key LIKE 'domain_routes:%' OR key='docknest_location'");
  edge.lookup = async host => { if (network[host] instanceof Error) throw network[host]; return Array.isArray(network[host]) ? network[host] : [host]; };
  edge.connect = async (address, port, ms) => { connects.push(`${address}:${port}`); return (network[`${address}:${port}`] ?? network[address] ?? silent)(ms); };
  edge.rebuilt = async () => hostKeyChanged;
  hostResolver.lookup = async host => edge.lookup(host);
  db.exec("UPDATE jobs SET status='failed' WHERE status='queued'");
  for (const row of db.prepare('SELECT id FROM servers').all()) db.prepare("UPDATE servers SET host='retired-'||id||'.example.invalid',host_key=substr(replace(id,'-','')||replace(id,'-',''),1,64) WHERE id=?").run(row.id);
});
function server(name, { host = `2d00::a${++sequence % 200 + 1}`, port = 22, key = randomBytes(32).toString('hex'), secret = 'fixture' } = {}) {
  const serverId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, host, port, 'root', secret, key, stamp());
  return serverId;
}
const target = (name = 'Spare') => server(name, { host: '127.0.0.1', port: targetPort, key: hostKey, secret: seal(keys.private) });
function addSite(serverId, name = 'Shop ' + (++sequence)) {
  const siteId = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ kind: 'docker', containers: ['shop'] }), stamp());
  db.prepare("INSERT INTO policies VALUES(?,0,'0 2 * * *','UTC',7,NULL)").run(siteId);
  return { siteId, name };
}
const addJob = (siteId, status = 'recovery_required', { type = 'backup', details = {} } = {}) => { const jobId = randomUUID(); db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,finished_at,details) VALUES(?,?,?,?,?,?,?,?)').run(jobId, siteId, type, status, status, stamp(), stamp(), JSON.stringify(details)); return jobId; };
async function publish(siteId) {
  const backupId = randomUUID(), jobId = randomUUID(), capturedAt = stamp(), row = db.prepare('SELECT * FROM sites WHERE id=?').get(siteId), host = db.prepare('SELECT id,name FROM servers WHERE id=?').get(row.server_id);
  const directory = storage.backupDirectory(host, { id: siteId, name: row.name }, siteStorage.siteMainStorage(siteId));
  await storage.makeDirectory(directory);
  const published = storage.storageJoin(directory, backupFilename(backupId, new Date(capturedAt))), temporary = published + '.partial';
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','running','verifying',?)").run(jobId, siteId, capturedAt);
  await engine.encryptStream(Readable.from([randomBytes(2000)]), await storage.openWrite(temporary)); await storage.syncFile(temporary);
  journal.preparePublication({ backupId, jobId, siteId, temporary, published, manifest: { architecture: 'x86_64', containers: [{ id: 'c1', name: 'shop', image: 'shop' }] }, capturedAt });
  journal.authenticatePublication(backupId, await engine.verifyEncrypted(temporary), (await storage.statFile(temporary)).size);
  await storage.renameFile(temporary, published);
  journal.finalizePublication(backupId);
  return backupId;
}
function session(role = 'admin') {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', stamp(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  const call = async (method, route, body) => { const response = await fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json().catch(() => null) }; };
  return Object.assign(call, { userId });
}
const admin = session(), operator = session('operator');
async function lockedApp({ old = server('Old host'), spare = target() } = {}) {
  const site = addSite(old), backupId = await publish(site.siteId), lock = addJob(site.siteId);
  return { ...site, old, spare, backupId, lock };
}
const restore = (fixture, { by = admin, serverId = fixture.spare, ...body } = {}) => by('POST', `/backups/${fixture.backupId}/restore`, { plan: { serverId, mode: 'new-copy' }, confirmation: fixture.name, oldServerGone: true, ...body });
const job = jobId => { const row = db.prepare('SELECT * FROM jobs WHERE id=?').get(jobId); return { ...row, details: JSON.parse(row.details) }; };
const restoresOf = siteId => db.prepare("SELECT id FROM jobs WHERE site_id=? AND type='restore'").all(siteId).length;
async function refused(fixture, options, status, pattern) {
  const before = restoresOf(fixture.siteId), result = await restore(fixture, options);
  assert.equal(result.status, status, JSON.stringify(result.body));
  assert.match(result.body.error, pattern);
  assert.equal(restoresOf(fixture.siteId), before, 'nothing was queued');
  if (fixture.lock) assert.equal(job(fixture.lock).status, 'recovery_required', 'the lock stays');
  return result.body;
}
async function runRestore(answer = request => (request.operation === 'prepare-restore' ? { remotePath: '/tmp/x' } : { containerIds: ['c'], networkMode: 'none' })) {
  const original = { ...engine.transport }, asked = [];
  engine.transport.remote = async (_server, request) => { asked.push(request.operation); return answer(request); };
  engine.transport.uploadStream = async (_server, input) => { for await (const _chunk of input); };
  try { const claimed = engine.claimJob(); assert.equal(claimed?.type, 'restore'); await engine.executeJob(claimed); return { ...job(claimed.id), asked }; }
  finally { Object.assign(engine.transport, original); }
}

test('an administrator restores a locked app to another server after its server is confirmed gone, and the lock stays', async () => {
  const fixture = await lockedApp(), result = await restore(fixture);
  assert.equal(result.status, 202, JSON.stringify(result.body));
  assert.deepEqual(job(result.body.id).details.oldServerGone, { serverId: fixture.old, locks: [fixture.lock] });
  assert.equal(job(fixture.lock).status, 'recovery_required');
  assert.deepEqual(JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='restore.old_server_gone' AND target=? AND actor=?").get(fixture.siteId, admin.userId).detail), { job: result.body.id, serverId: fixture.old, targetServerId: fixture.spare });
  const ran = await runRestore();
  assert.equal(ran.status, 'completed', ran.error);
  assert.deepEqual(ran.asked, ['prepare-restore', 'restore']);
  assert.equal(job(fixture.lock).status, 'recovery_required');
  assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(fixture.siteId).server_id, fixture.old);
  const state = (await admin('GET', '/state')).body.backupStates[fixture.siteId];
  assert.equal(state.locked, true); assert.equal(state.attentionJob.id, fixture.lock);
  assert.deepEqual(state.restoredCopy, { serverId: fixture.spare, at: ran.finished_at });
  assert.equal((await admin('POST', `/sites/${fixture.siteId}/backup`, {})).status, 409);
});

test('without the confirmation, the name, the role or another server nothing is queued', async () => {
  const fixture = await lockedApp();
  await refused(fixture, { oldServerGone: undefined }, 422, /^App already has active work or unresolved recovery$/);
  await refused(fixture, { oldServerGone: false }, 400, /oldServerGone/);
  await refused(fixture, { confirmation: 'Other' }, 409, /^Type the app name/);
  assert.equal((await refused(fixture, { by: operator }, 403, /^Administrator access required/)).code, 'ADMIN_REQUIRED');
  const itself = await lockedApp({ old: target('Itself') });
  await refused(itself, { serverId: itself.old }, 409, /Choose another server/);
  assert.deepEqual(connects, [], 'nothing was probed');
});

test('the same machine under a second registration is refused, by address, by name and by host key', async () => {
  const spare = target('Second entry');
  const sameHost = await lockedApp({ old: server('Old host', { host: '127.0.0.1', port: 2222 }), spare });
  await refused(sameHost, {}, 409, /Second entry and Old host look like the same machine/);
  const sameKey = await lockedApp({ old: server('Old host', { key: hostKey }), spare });
  await refused(sameKey, {}, 409, /same machine/);
  network['old.example.invalid'] = ['2d00::f1'];
  const sameAddress = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }), spare });
  await refused(sameAddress, {}, 409, /same machine/);
  network['old.example.invalid'] = ['::ffff:1.1.1.1']; network['127.0.0.1'] = ['1.1.1.1'];
  await refused(sameAddress, {}, 409, /same machine/);
});

test('any answer from the old server refuses and points to Review recovery', async () => {
  const fixture = await lockedApp(), host = db.prepare('SELECT host FROM servers WHERE id=?').get(fixture.old).host;
  network[host] = async () => 'answered';
  await refused(fixture, {}, 409, /^Old host answered, so it is not gone\. Nothing was restored\. Choose Review recovery for this app\./);
  let tries = 0;
  network[host] = async ms => (++tries === 1 ? silent(ms) : 'answered');
  await refused(fixture, {}, 409, /^Old host answered/);
  assert.equal(tries, 2, 'one lost packet is not proof');
  network[host] = async () => 'answered'; hostKeyChanged = true;
  await refused(fixture, {}, 409, /^DockNest found a server at the address of Old host, but its SSH host key is different\..*does not count as gone/);
});

test('every address and every registration of the old machine has to stay silent', async () => {
  network['old.example.invalid'] = ['2d00::7', '2d00::b7'];
  const fixture = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }) });
  network['2d00::b7'] = async () => 'answered';
  await refused(fixture, {}, 409, /^Old host answered/);
  delete network['2d00::b7'];
  server('Old over VPN', { host: '2d00::9', key: db.prepare('SELECT host_key FROM servers WHERE id=?').get(fixture.old).host_key });
  network['2d00::9'] = async () => 'answered';
  await refused(fixture, {}, 409, /^Old host answered as Old over VPN/);
  delete network['2d00::9'];
  assert.equal((await restore(fixture)).status, 202);
  await runRestore();
});

test('an unclear result refuses: a failed lookup, a slow lookup and no route from DockNest itself', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }) });
  network['old.example.invalid'] = Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' });
  await refused(fixture, {}, 409, /could not look up the address of Old host/);
  network['old.example.invalid'] = [];
  await refused(fixture, {}, 409, /could not look up/);
  network['old.example.invalid'] = ['2d00::7'];
  const known = edge.lookup; edge.lookup = host => (host === 'old.example.invalid' ? wait(5000, ['2d00::7'], { ref: false }) : known(host));
  await refused(fixture, {}, 409, /could not look up/);
  edge.lookup = known;
  for (const state of ['no_route', 'unclear']) { network['2d00::7'] = async () => state; await refused(fixture, {}, 409, /could not tell whether Old host is gone/); }
  network['old.example.invalid'] = ['2d00::7', '2d00::b7']; network['2d00::b7'] = async () => 'no_route'; delete network['2d00::7'];
  assert.equal((await restore(fixture)).status, 202, 'an address family DockNest does not have is no answer');
  await runRestore();
});

test('at least two attempts with a full timeout are made, also when the network reports a failure at once', async () => {
  const fixture = await lockedApp(), host = db.prepare('SELECT host FROM servers WHERE id=?').get(fixture.old).host;
  network[host] = async () => 'silent';
  const started = performance.now();
  assert.equal((await restore(fixture)).status, 202);
  assert.ok(performance.now() - started >= 2 * goneLimits.tryMs);
  assert.ok(connects.length >= 2);
  await runRestore();
});

test('when the new server does not answer before or after the check, the problem may be DockNest itself', async () => {
  const fixture = await lockedApp();
  targetAnswers = () => false;
  await refused(fixture, {}, 409, /^Spare did not answer DockNest, so the problem may be the connection of DockNest itself/);
  targetAsked = 0; targetAnswers = asked => asked < 4;
  await refused(fixture, {}, 409, /^Spare did not answer DockNest/);
  assert.equal(targetAsked, 4, 'the new server is asked again after the old one stayed silent');
});

test('two requests at once queue one restore', async () => {
  const fixture = await lockedApp(), results = await Promise.all([restore(fixture), restore(fixture)]);
  assert.deepEqual(results.map(result => result.status).sort(), [202, 409]);
  assert.match(results.find(result => result.status === 409).body.error, /Another job of this app/);
  assert.equal(restoresOf(fixture.siteId), 1);
  await runRestore();
});

test('a change while the check runs refuses the restore', async () => {
  for (const [name, change, pattern, status = 409] of [
    ['lock reviewed', fixture => db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(fixture.lock), /does not wait for recovery any more/],
    ['server edited', fixture => db.prepare("UPDATE servers SET host='2d00::a250' WHERE id=?").run(fixture.old), /changed while DockNest was checking/],
    ['administrator removed', () => db.prepare("UPDATE users SET role='operator' WHERE id=?").run(admin.userId), /^Administrator access required/, 403],
  ]) {
    const fixture = await lockedApp(), host = db.prepare('SELECT host FROM servers WHERE id=?').get(fixture.old).host;
    let changed = false;
    network[host] = async ms => { if (!changed) { changed = true; change(fixture); } return silent(ms); };
    try {
      const result = await restore(fixture);
      assert.equal(result.status, status, name); assert.match(result.body.error, pattern, name);
      assert.equal(restoresOf(fixture.siteId), 0, name);
    } finally { db.prepare("UPDATE users SET role='admin' WHERE id=?").run(admin.userId); }
  }
});

test('only the lock of a backup is covered: other locks, open work and apps that are not locked keep refusing', async () => {
  const old = server('Old host'), spare = target(), make = async () => { const site = addSite(old); return { ...site, old, spare, backupId: await publish(site.siteId) }; };
  const restoring = await make(); addJob(restoring.siteId); addJob(restoring.siteId, 'recovery_required', { type: 'restore', details: { targetServerId: randomUUID() } });
  await refused(restoring, {}, 409, /A restore of this app stopped part way/);
  const moved = await make(); addJob(moved.siteId, 'recovery_required', { details: { moveId: 'move' } });
  await refused(moved, {}, 409, /belongs to a move/);
  for (const status of ['queued', 'running']) { const busy = await make(); addJob(busy.siteId); const active = addJob(busy.siteId, status); await refused(busy, {}, 409, /Another job of this app/); db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(active); }
  const open = await make();
  await refused(open, {}, 409, /does not wait for recovery any more/);
  assert.equal(connects.length, 0);
  assert.equal((await restore(open, { oldServerGone: undefined })).status, 202, 'a restore of an app that is not locked is unchanged');
  assert.equal((await runRestore()).details.oldServerGone, undefined);
  const edited = await make(); addJob(edited.siteId, 'recovery_required', { details: { editId: 'edit' } });
  assert.equal((await restore(edited)).status, 202, 'the backup of an ended Safe Edit is a backup');
  await runRestore();
});

test('a locked app with an open move or an open Safe Edit keeps refusing', async () => {
  const moving = await lockedApp(), moveId = randomUUID(), editing = await lockedApp(), editId = randomUUID();
  db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at) VALUES(?,?,?,?,'recovery_required','{}','{}','x','a',?,?)").run(moveId, moving.siteId, moving.old, moving.spare, stamp(), stamp());
  db.prepare("INSERT INTO site_edits(id,site_id,server_id,state,created_by,created_at) VALUES(?,?,?,'checking','a',?)").run(editId, editing.siteId, editing.old, stamp());
  try {
    await refused(moving, {}, 409, /being moved/); await refused(editing, {}, 409, /being changed by a Safe Edit/);
    assert.equal(connects.length, 0);
  } finally { db.prepare('DELETE FROM site_moves WHERE id=?').run(moveId); db.prepare("UPDATE site_edits SET state='done',result='failed' WHERE id=?").run(editId); }
});

test('an old server that answers before the job starts fails the job and leaves the new server untouched', async () => {
  const fixture = await lockedApp(), host = db.prepare('SELECT host FROM servers WHERE id=?').get(fixture.old).host, queued = await restore(fixture);
  assert.equal(queued.status, 202);
  const checks = () => db.prepare("SELECT COUNT(*) AS n FROM backup_verification_history WHERE backup_id=? AND kind='isolatedRestore'").get(fixture.backupId).n, before = checks();
  network[host] = async () => 'answered';
  const ran = await runRestore();
  assert.equal(ran.status, 'failed'); assert.match(ran.error, /^Old host answered/);
  assert.deepEqual(ran.asked, []); assert.equal(checks(), before, 'the backup is not blamed');
  assert.equal(db.prepare('SELECT status FROM restores WHERE id=?').get(ran.details.restoreId).status, 'failed');
  assert.equal(job(fixture.lock).status, 'recovery_required');
});

test('an old server that returns during the restore changes nothing, and the lock is never lifted by itself afterwards', async () => {
  const fixture = await lockedApp(), host = db.prepare('SELECT host FROM servers WHERE id=?').get(fixture.old).host;
  assert.equal((await restore(fixture)).status, 202);
  const ran = await runRestore(request => { network[host] = async () => 'answered'; return request.operation === 'prepare-restore' ? { remotePath: '/tmp/x' } : { containerIds: ['c'], networkMode: 'none' }; });
  assert.equal(ran.status, 'completed', ran.error);
  const original = engine.transport.remote; let asked = 0;
  engine.transport.remote = async () => { asked++; return { recoveryReviewed: true }; };
  try {
    const restarted = await import('../src/engine.js?restarted');
    for (const run of [engine, restarted]) assert.equal(await run.recheckLockedSite(fixture.siteId, '2026-12-25T02:00:00.000Z'), null);
    assert.equal(asked, 0); assert.equal(job(fixture.lock).status, 'recovery_required');
    const reviewed = await admin('POST', `/jobs/${fixture.lock}/recovery`, { confirmation: fixture.name, reviewedRemoteRecovery: true });
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body)); assert.equal(job(fixture.lock).status, 'failed');
    const later = addJob(fixture.siteId);
    assert.equal(await engine.recheckLockedSite(fixture.siteId, '2026-12-26T02:00:00.000Z'), true, 'a later lock is checked as before');
    assert.equal(job(later).status, 'failed');
  } finally { engine.transport.remote = original; }
});

test('an automatic check that was already running does not lift a lock that a restore has used', async () => {
  const fixture = await lockedApp(), original = engine.transport.remote;
  let answer; engine.transport.remote = () => new Promise(resolve => { answer = resolve; });
  try {
    const running = engine.recheckLockedSite(fixture.siteId, '2026-12-25T02:00:00.000Z');
    assert.equal((await restore(fixture)).status, 202);
    answer({ recoveryReviewed: true }); await running;
    assert.equal(job(fixture.lock).status, 'recovery_required');
  } finally { engine.transport.remote = original; }
  await runRestore();
});

test('a failed restore can be tried again with a new confirmation, and the lock is still not lifted by itself', async () => {
  const fixture = await lockedApp();
  assert.equal((await restore(fixture)).status, 202);
  assert.equal((await runRestore(() => { throw new Error('No space left'); })).status, 'failed');
  assert.equal(await engine.recheckLockedSite(fixture.siteId, '2026-12-25T02:00:00.000Z'), null);
  assert.equal((await admin('GET', '/state')).body.backupStates[fixture.siteId].restoredCopy, undefined, 'a failed restore made no copy');
  await refused(fixture, { oldServerGone: undefined }, 422, /unresolved recovery/);
  connects = [];
  assert.equal((await restore(fixture)).status, 202);
  assert.ok(connects.length >= 2, 'the retry checks again');
  assert.equal((await runRestore()).status, 'completed');
});

test('the same backup can be restored twice: each restore is checked and makes its own copy', async () => {
  const fixture = await lockedApp(), first = await restore(fixture); assert.equal(first.status, 202); await runRestore();
  connects = [];
  const second = await restore(fixture); assert.equal(second.status, 202); assert.ok(connects.length >= 2);
  assert.notEqual(first.body.id, second.body.id); assert.notEqual(first.body.restoreId, second.body.restoreId);
  assert.equal((await runRestore()).status, 'completed');
  assert.equal(job(fixture.lock).status, 'recovery_required');
});

test('a restore that DockNest was stopped in has to be reviewed before another one', async () => {
  const fixture = await lockedApp(), first = await restore(fixture);
  db.prepare("UPDATE jobs SET status='recovery_required' WHERE id=?").run(first.body.id);
  await refused(fixture, {}, 409, /A restore of this app stopped part way/);
  const original = engine.transport.remote;
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(first.body.id);
  assert.equal(await engine.recheckLockedSite(fixture.siteId, '2026-12-25T02:00:00.000Z'), null);
  engine.transport.remote = original;
  assert.equal((await restore(fixture)).status, 202);
  await runRestore();
});

test('damaged job details are shown as missing, but every decision about them still refuses', async () => {
  const damage = jobId => db.prepare("UPDATE jobs SET details='{\"moveId\":\"mo' WHERE id=?").run(jobId), status = jobId => db.prepare('SELECT status FROM jobs WHERE id=?').get(jobId).status;
  const original = engine.transport.remote; let asked = 0;
  engine.transport.remote = async () => { asked++; return { recoveryReviewed: true }; };
  try {
    const lock = await lockedApp(); damage(lock.lock);
    assert.ok((await restore(lock)).status >= 400); assert.equal(restoresOf(lock.siteId), 0, 'nothing was queued'); assert.equal(status(lock.lock), 'recovery_required');
    const stopped = await lockedApp(), restoring = addJob(stopped.siteId, 'recovery_required', { type: 'restore' }); damage(restoring);
    assert.ok((await admin('POST', `/jobs/${restoring}/recovery`, { confirmation: stopped.name, reviewedRemoteRecovery: true })).status >= 400);
    assert.equal(status(restoring), 'recovery_required');
    assert.throws(() => engine.recheckLockedSite(stopped.siteId, '2026-12-25T02:00:00.000Z'), /malformed JSON/);
    assert.equal(status(stopped.lock), 'recovery_required');
    const waiting = await lockedApp(), queued = addJob(waiting.siteId, 'queued', { type: 'restore' }); damage(queued);
    assert.throws(() => engine.claimJob(), /malformed JSON/); assert.equal(status(queued), 'queued');
    assert.equal(asked, 0, 'no server was asked');
    assert.equal((await admin('GET', '/state')).status, 200);
    db.prepare('DELETE FROM jobs WHERE id IN (?,?)').run(restoring, queued); db.prepare("UPDATE jobs SET details='{}' WHERE id=?").run(lock.lock);
  } finally { engine.transport.remote = original; }
});

test('no reminder, automatic check or running backup replaces damaged details, so the restore stays refused', async () => {
  const cut = '{"serverAddresses":[{"address":"2d00::9', damage = jobId => db.prepare('UPDATE jobs SET details=? WHERE id=?').run(cut, jobId), row = jobId => db.prepare('SELECT status,details FROM jobs WHERE id=?').get(jobId);
  const fixture = await lockedApp(), plain = await lockedApp(), original = engine.transport.remote, reminders = jobId => db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE dedupe_key LIKE ?').get(`%occ:locked:${jobId}:%`).n; let asked = 0;
  damage(fixture.lock);
  for (const hours of [7, 8, 25]) { detect.resetLockCheck(); detect.detectStillLocked(Date.now() + hours * 3600_000); }
  assert.deepEqual([row(fixture.lock).details, reminders(fixture.lock)], [cut, 0]);
  assert.deepEqual([job(plain.lock).details.lockReminder, reminders(plain.lock)], [24, 2], 'another lock is reminded as before');
  engine.transport.remote = async () => { asked++; throw new Error('Application health has not recovered'); };
  try { assert.equal(await engine.recheckLockedSite(fixture.siteId, '2026-12-25T02:00:00.000Z'), null); } finally { engine.transport.remote = original; }
  assert.equal(asked, 0);
  const refuses = async () => { assert.ok((await restore(fixture)).status >= 400); assert.equal(restoresOf(fixture.siteId), 0); assert.deepEqual({ ...row(fixture.lock) }, { status: 'recovery_required', details: cut }); };
  await refuses();
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(fixture.lock); fixture.lock = addJob(fixture.siteId, 'running');
  engine.transport.remote = async (_server, request, onStage) => {
    if (request.operation === 'plan') return { fingerprint: 'f' };
    onStage('stopping'); damage(fixture.lock); throw new Error('Connection lost');
  };
  try { await engine.executeJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(fixture.lock)); } finally { engine.transport.remote = original; }
  await refuses();
  db.prepare("UPDATE jobs SET details='{}'").run();
});

test('Review recovery of a server that cannot be reached says what an administrator can do', async () => {
  const fixture = await lockedApp(), original = engine.transport.remote, review = (by = admin) => by('POST', `/jobs/${fixture.lock}/recovery`, { confirmation: fixture.name, reviewedRemoteRecovery: true });
  try {
    engine.transport.remote = async () => { throw Object.assign(new Error('Timed out while waiting for handshake'), { level: 'client-timeout' }); };
    const lost = await review();
    assert.equal(lost.status, 422); assert.match(lost.body.error, /^DockNest could not connect to Old host \(Timed out while waiting for handshake\)\. The app stays locked\. If the server is gone for good, an administrator can open Backups and choose Restore to another server/);
    engine.transport.remote = async () => { throw Object.assign(new Error('connect ETIMEDOUT 198.51.100.77:22'), { code: 'ETIMEDOUT', level: 'client-socket' }); };
    assert.match((await review()).body.error, /198\.51\.100\.77/);
    const seen = (await review(operator)).body.error;
    assert.match(seen, /^DockNest could not connect to Old host\. The app stays locked\./); assert.doesNotMatch(seen, /198\.51/);
    assert.equal(await engine.recheckLockedSite(fixture.siteId, '2026-12-25T02:00:00.000Z'), false);
    assert.equal(job(fixture.lock).details.recoveryCheck.reason, 'DockNest could not connect to the server (ETIMEDOUT).');
    engine.transport.remote = async () => { throw Object.assign(new Error('Application health has not recovered'), { remoteReported: true }); };
    assert.equal((await review()).body.error, 'Application health has not recovered');
  } finally { engine.transport.remote = original; }
});

const editServer = async (serverId, change) => {
  const row = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId), result = await admin('PATCH', '/servers/' + serverId, { name: row.name, host: row.host, port: row.port, username: row.username, hostKey: row.host_key, ...change });
  assert.equal(result.status, 200, JSON.stringify(result.body));
};
const scan = (serverId, ...addresses) => db.prepare('INSERT INTO settings VALUES(?,?)').run('domain_routes:' + serverId, JSON.stringify({ format: 1, addresses, routes: [], notUnderstood: [], proxies: [], containers: [], incomplete: false }));
const remoteTarget = (address = '2d00::2') => { network['127.0.0.1'] = [address]; return target(); };
const addStorage = (name, host, port) => db.prepare("INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,?,'u',?,'password','synthetic','/backups',0,'connected',?)").run(randomUUID(), name, host, port, randomBytes(32).toString('hex'), stamp());
async function exposed(fixture, secret) {
  for (const by of [admin, operator]) for (const route of ['/state', '/jobs', '/jobs/' + fixture.lock, '/audit', '/backups', '/restores']) {
    const text = JSON.stringify((await by('GET', route)).body);
    assert.ok(!text.includes(secret) && !text.includes('serverAddresses') && !text.includes('server_addresses'), route);
  }
}

test('an address that the old server had when it was locked still counts after an edit', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: '2d00::40', port: 2222 }) });
  network['2d00::40:2222'] = async () => 'answered';
  await editServer(fixture.old, { host: '2d00::41' });
  await editServer(fixture.old, { host: '2d00::42', port: 22 });
  const body = await refused(fixture, {}, 409, /^Old host answered at an earlier address, so it is not gone\./);
  assert.doesNotMatch(JSON.stringify(body), /2d00/);
  await exposed(fixture, '2d00::40'); await exposed(fixture, '2d00::41');
  delete network['2d00::40:2222'];
  assert.equal((await restore(fixture)).status, 202, 'all addresses are silent');
  assert.ok(['2d00::40:2222', '2d00::41:2222', '2d00::42:22'].every(place => connects.includes(place)));
  await editServer(fixture.old, { host: '2d00::43' });
  network['2d00::42:22'] = async () => 'answered';
  assert.match((await runRestore()).error, /^Old host answered at an earlier address/, 'an edit while the restore waits');
});

test('only the locked apps of an edited server keep its earlier address', async () => {
  const fixture = await lockedApp(), other = await lockedApp({ spare: fixture.spare }), done = addJob(fixture.siteId, 'failed');
  await editServer(fixture.old, { name: 'Renamed' });
  assert.equal(job(fixture.lock).details.serverAddresses, undefined, 'a new name is no new address');
  await editServer(fixture.old, { port: 2200 });
  assert.equal(job(fixture.lock).details.serverAddresses.length, 1);
  for (const jobId of [other.lock, done]) assert.equal(job(jobId).details.serverAddresses, undefined);
});

test('a backup records the address it connected to, and a DNS change does not hide it', async () => {
  network['old.example.invalid'] = ['2d00::50'];
  const old = server('Old host', { host: 'old.example.invalid', port: 2022 }), site = addSite(old), fixture = { ...site, old, spare: target(), backupId: await publish(site.siteId) };
  const original = engine.transport.remote, run = async (stage, error) => {
    fixture.lock = addJob(site.siteId, 'running');
    let during;
    engine.transport.remote = async (row, request, onStage) => {
      row.onAddress?.('2d00::50');
      if (request.operation === 'plan') return { fingerprint: 'f' };
      during = job(fixture.lock).details.serverAddresses; onStage(stage); throw error;
    };
    try { await engine.executeJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(fixture.lock)); } finally { engine.transport.remote = original; }
    assert.deepEqual(during?.map(({ host, port, address }) => [host, port, address]), [['old.example.invalid', 2022, null], ['old.example.invalid', 2022, '2d00::50']]);
    return job(fixture.lock);
  };
  const plain = await run('packing', new Error('Disk full'));
  assert.equal(plain.status, 'failed'); assert.equal(plain.details.serverAddresses, undefined, 'only a lock keeps it');
  const locked = await run('stopping', new Error('Connection lost'));
  assert.equal(locked.status, 'recovery_required'); assert.equal(locked.details.serverAddresses.length, 2);
  await exposed(fixture, '2d00::50');
  network['old.example.invalid'] = ['2d00::51']; network['2d00::50:2022'] = async () => 'answered';
  await refused(fixture, {}, 409, /^Old host answered at an earlier address/);
  await editServer(old, { host: '2d00::51' });
  network['old.example.invalid'] = Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' });
  await refused(fixture, {}, 409, /^Old host answered at an earlier address/);
  delete network['2d00::50:2022'];
  assert.equal((await restore(fixture)).status, 202, 'a deleted name whose address is known does not block');
  await runRestore();
});

test('an earlier name that DockNest cannot look up and has no address for refuses', async () => {
  network['old.example.invalid'] = ['2d00::60'];
  const fixture = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }) });
  await editServer(fixture.old, { host: '2d00::61' });
  network['old.example.invalid'] = [];
  const body = await refused(fixture, {}, 409, /could not look up an earlier address of Old host/);
  assert.doesNotMatch(body.error, /example\.invalid|2d00/);
});

test('the SSH connection reports the address it really reached', async () => {
  const reached = [], client = await connect({ host: 'localhost', port: targetPort, username: 'root', private_key: seal(keys.private), host_key: hostKey, onAddress: address => reached.push(address) });
  client.end();
  assert.deepEqual(reached, ['127.0.0.1']);
});

const DOCKER = [{ id: DOCK + '0'.repeat(52) }], CONNECTION = /^DockNest could not prove that its own connection works, so Old host may only look gone\. Nothing was restored\./;
const plan = async (fixture, by = admin) => (await by('POST', `/backups/${fixture.backupId}/restore-plan`, { serverId: fixture.spare })).body.connection;
const unproven = async fixture => assert.equal((await refused(fixture, {}, 409, CONNECTION)).code, 'connection_unproven');
const consent = fixture => JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='restore.old_server_gone' AND target=? ORDER BY rowid DESC LIMIT 1").get(fixture.siteId).detail).connectionUnproven;

test('the server that DockNest runs on is not gone, also under a second entry', async () => {
  os.hostname = () => DOCK;
  const fixture = await lockedApp(), key = db.prepare('SELECT host_key FROM servers WHERE id=?').get(fixture.old).host_key;
  recordDockLocation(fixture.old, DOCKER);
  await refused(fixture, { connectionUnproven: true }, 409, /^DockNest itself runs on Old host, so that server is not gone\. Nothing was restored\./);
  db.exec("DELETE FROM settings WHERE key='docknest_location'");
  recordDockLocation(server('Old over VPN', { key }), DOCKER);
  await refused(fixture, {}, 409, /^DockNest itself runs on Old host/);
  db.exec("DELETE FROM settings WHERE key='docknest_location'");
  recordDockLocation(server('Third'), DOCKER);
  assert.equal((await restore(fixture)).status, 202, 'DockNest on another server');
  await runRestore();
});

test('the old server stays known as the machine of DockNest after an edit and after a new container', async () => {
  const boot = randomUUID(), itself = /^DockNest itself runs on Old host/;
  os.hostname = () => DOCK; edge.bootId = () => boot;
  const edited = await lockedApp(); recordDockLocation(edited.old, DOCKER);
  await editServer(edited.old, { host: '2d00::90' }); await editServer(edited.old, { host: '2d00::91' });
  await refused(edited, { connectionUnproven: true }, 409, itself);
  await exposed(edited, boot);

  const site = addSite(server('Old host')), old = db.prepare('SELECT server_id FROM sites WHERE id=?').get(site.siteId).server_id, started = { ...site, old, spare: edited.spare, backupId: await publish(site.siteId), lock: addJob(site.siteId, 'running') }, original = engine.transport.remote;
  db.exec("DELETE FROM settings WHERE key='docknest_location'"); recordDockLocation(old, DOCKER);
  engine.transport.remote = async (_row, request, onStage) => { if (request.operation === 'plan') return { fingerprint: 'f' }; onStage('stopping'); throw new Error('Connection lost'); };
  try { await engine.executeJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(started.lock)); } finally { engine.transport.remote = original; }
  os.hostname = () => '0123456789ab';
  await refused(started, {}, 409, itself);
  edge.bootId = () => null;
  assert.equal((await restore(started)).status, 202, 'without a boot id the other checks stand'); await runRestore();
  edge.bootId = () => randomUUID();
  for (const fixture of [edited, started]) { assert.equal((await restore(fixture)).status, 202, 'DockNest runs on another machine now'); await runRestore(); }
});

test('only the server of DockNest itself is remembered as its machine', async () => {
  os.hostname = () => DOCK; edge.bootId = () => randomUUID();
  const fixture = await lockedApp(); recordDockLocation(fixture.spare, DOCKER);
  await editServer(fixture.old, { host: '2d00::92' });
  assert.equal(job(fixture.lock).details.serverAddresses[0].bootId, undefined);
});

test('two remote servers need nothing else: the new server proves the connection', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: '2d00::1' }), spare: remoteTarget() });
  server('Office', { host: '192.168.1.9' });
  assert.equal(await plan(fixture), 'ok'); assert.equal(await plan(fixture, operator), undefined);
  assert.equal((await restore(fixture)).status, 202); assert.equal(consent(fixture), undefined);
  assert.ok(connects.every(place => place === '2d00::1:22'), 'nothing else is contacted');
  assert.equal((await runRestore()).status, 'completed');
});

test('without a registered proof the connection has to be confirmed separately, and every other check still counts', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: '2d00::1' }), spare: remoteTarget('192.168.1.2') });
  server('Neighbour', { host: '192.168.1.3' }); network['192.168.1.3'] = async () => 'open';
  assert.equal(await plan(fixture), 'confirm', 'a server on the same network proves nothing');
  await unproven(fixture);
  await refused(fixture, { connectionUnproven: 'on' }, 400, /connectionUnproven/);
  await refused(fixture, { connectionUnproven: true, by: operator }, 403, /^Administrator/);
  network['2d00::1'] = async () => 'answered';
  await refused(fixture, { connectionUnproven: true }, 409, /^Old host answered/);
  delete network['2d00::1']; targetAnswers = () => false;
  await refused(fixture, { connectionUnproven: true }, 409, /^Spare did not answer DockNest/);
  targetAnswers = () => true; connects = [];
  assert.equal((await restore(fixture, { connectionUnproven: true })).status, 202);
  assert.ok(connects.length >= 2, 'checked again'); assert.equal(consent(fixture), true);
  assert.equal((await runRestore()).status, 'completed', 'the confirmation counts until the restore starts');
  await unproven(fixture);
});

test('a registered server or storage on another network proves the connection, and dead ones do not block for ever', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: '2d00::1' }), spare: remoteTarget('192.168.1.2') }), witness = server('Remote', { host: '2d00::3', port: 2200 });
  assert.equal(await plan(fixture), 'ok');
  await unproven(fixture);
  network['2d00::3:2200'] = async () => 'answered';
  await unproven(fixture);
  assert.equal((await restore(fixture, { connectionUnproven: true })).status, 202); await runRestore();
  network['2d00::3:2200'] = async () => 'open';
  assert.equal((await restore(fixture)).status, 202);
  assert.equal((await runRestore()).status, 'completed');
  let asked = 0; network['2d00::3:2200'] = async () => (++asked === 1 ? 'open' : 'silent');
  await unproven(fixture);
  db.prepare('UPDATE servers SET host=? WHERE id=?').run('remote.example.invalid', witness); network['remote.example.invalid'] = [];
  await unproven(fixture);
  addStorage('Offsite', '1.1.1.1', 2300); network['1.1.1.1:2300'] = async () => 'open';
  assert.equal((await restore(fixture)).status, 202, 'a storage counts too');
  await runRestore();
  network['2d00::1'] = async () => 'answered'; network['1.1.1.1:2300'] = async () => 'silent';
  await refused(fixture, {}, 409, /^Old host answered/);
});

test('two servers on private networks need no proof, and dead entries do not block them', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: '10.8.0.3' }), spare: remoteTarget('192.168.1.2') });
  server('Dead remote', { host: '2d00::3' }); server('Dead office', { host: '192.168.1.4' });
  assert.equal(await plan(fixture), 'warn');
  assert.equal((await restore(fixture)).status, 202);
  assert.ok(connects.every(place => place === '10.8.0.3:22'));
  assert.equal((await runRestore()).status, 'completed');
});

test('a private old server and a remote new one need a proof from a private network', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: '10.8.0.3' }), spare: remoteTarget() });
  server('Remote', { host: '2d00::3' }); network['2d00::3'] = async () => 'open';
  assert.equal(await plan(fixture), 'confirm'); await unproven(fixture);
  server('Office', { host: '10.8.0.4' }); network['10.8.0.4'] = async () => 'open';
  assert.equal(await plan(fixture), 'ok');
  assert.equal((await restore(fixture)).status, 202); await runRestore();
});

test('the own server of DockNest as the new server proves nothing, also at its public address', async () => {
  os.hostname = () => DOCK;
  const fixture = await lockedApp(); recordDockLocation(fixture.spare, DOCKER);
  assert.equal(await plan(fixture), 'confirm'); await unproven(fixture);
  server('Office', { host: '192.168.1.9' }); network['192.168.1.9'] = async () => 'open';
  await unproven(fixture);
  server('Remote', { host: '2d00::3' }); network['2d00::3'] = async () => 'open';
  assert.equal(await plan(fixture), 'ok');
  assert.equal((await restore(fixture)).status, 202); await runRestore();
});

test('the real boot id is an id or nothing', () => assert.ok(realEdge.bootId() === null || /^[0-9a-f-]{36}$/.test(realEdge.bootId())));

test('two machines are told apart only with different host keys and a clear difference in their addresses', async () => {
  const make = async ({ host = '2d00::1', port = 22, here = '2d00::2', key, oldScan = [], spareScan = [] }) => {
    const fixture = await lockedApp({ old: server('Old host', { host, port, key }), spare: remoteTarget(here) });
    if (oldScan.length) scan(fixture.old, ...oldScan);
    if (spareScan.length) scan(fixture.spare, ...spareScan);
    return fixture;
  };
  const allowed = {
    'the same private address in two networks': { oldScan: ['2d00::1', '192.168.1.5'], spareScan: ['2d00::2', '192.168.1.5'] },
    'two servers behind one public address': { host: '2d00::2', port: 2222, oldScan: ['192.168.1.5'], spareScan: ['192.168.1.6'] },
  };
  for (const [name, options] of Object.entries(allowed)) {
    const fixture = await make(options), result = await restore(fixture);
    assert.equal(result.status, 202, name + ': ' + JSON.stringify(result.body)); await runRestore();
    db.prepare("UPDATE servers SET host='retired.example.invalid' WHERE id IN (?,?)").run(fixture.old, fixture.spare); db.exec("DELETE FROM settings WHERE key LIKE 'domain_routes:%'");
  }
  const same = {
    'one public address, not scanned': { host: '2d00::2', port: 2222, oldScan: ['192.168.1.5'] },
    'one public address and one scanned address': { host: '2d00::2', port: 2222, oldScan: ['192.168.1.5'], spareScan: ['192.168.1.5', '10.0.0.4'] },
    'one public address and one port': { host: '2d00::2', port: targetPort, oldScan: ['192.168.1.5'], spareScan: ['192.168.1.6'] },
    'the old address is an address of the new server': { oldScan: ['2d00::1'], spareScan: ['2d00::1', '2d00::2'] },
    'one host key': { key: hostKey, oldScan: ['2d00::1'], spareScan: ['2d00::2'] },
    'one private address with two ports': { host: '192.168.1.2', port: 2222, here: '192.168.1.2' },
  };
  for (const [name, options] of Object.entries(same)) {
    const fixture = await make(options), result = await restore(fixture);
    assert.equal(result.status, 409, name); assert.match(result.body.error, /look like the same machine/, name);
    db.prepare("UPDATE servers SET host='retired.example.invalid',host_key=? WHERE id=?").run('1'.repeat(64), fixture.old); db.prepare("UPDATE servers SET host='retired.example.invalid' WHERE id=?").run(fixture.spare);
  }
});

test('the restore alert names the server that got the copy', async () => {
  const fixture = await lockedApp(); await restore(fixture); const since = new Date(Date.now() - 5).toISOString(), ran = await runRestore();
  db.prepare("INSERT INTO settings VALUES('alerts_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ jobs: since, moves: since, restores: since }));
  detect.detectJobsAndMoves();
  assert.match(db.prepare('SELECT body AS text FROM notifications WHERE dedupe_key LIKE ?').get(`%occ:restore:${ran.id}%`)?.text ?? '', /on Spare/);
});

test('the real probe counts an open and a refused port as an answer', async () => {
  const open = createServer(socket => socket.destroy()); await new Promise(resolve => open.listen(0, '127.0.0.1', resolve)); open.unref();
  const { port } = open.address();
  assert.equal(await realEdge.connect('127.0.0.1', port, 2000), 'open');
  await new Promise(resolve => open.close(resolve));
  assert.equal(await realEdge.connect('127.0.0.1', port, 5000), 'answered');
  const row = { host: '127.0.0.1', port: targetPort, username: 'root', private_key: seal(keys.private) };
  assert.equal(await realEdge.rebuilt({ ...row, host_key: hostKey }), false);
  assert.equal(await realEdge.rebuilt({ ...row, host_key: '0'.repeat(64) }), true);
});
