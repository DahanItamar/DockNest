import { listenAllowed } from './listen-allowed.js';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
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
  network = {}; connects = []; hostKeyChanged = false; targetAsked = 0; targetAnswers = () => true;
  edge.lookup = async host => { if (network[host] instanceof Error) throw network[host]; return Array.isArray(network[host]) ? network[host] : [host]; };
  edge.connect = async (address, port, ms) => { connects.push(`${address}:${port}`); return (network[`${address}:${port}`] ?? network[address] ?? silent)(ms); };
  edge.rebuilt = async () => hostKeyChanged;
  hostResolver.lookup = async host => edge.lookup(host);
  db.exec("UPDATE jobs SET status='failed' WHERE status='queued'");
  for (const row of db.prepare('SELECT id FROM servers').all()) db.prepare("UPDATE servers SET host='retired-'||id||'.example.invalid',host_key=substr(replace(id,'-','')||replace(id,'-',''),1,64) WHERE id=?").run(row.id);
});
function server(name, { host = `192.0.2.${++sequence % 200 + 1}`, port = 22, key = randomBytes(32).toString('hex'), secret = 'fixture' } = {}) {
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
  network['old.example.invalid'] = ['127.0.0.1'];
  const sameAddress = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }), spare });
  await refused(sameAddress, {}, 409, /same machine/);
  network['old.example.invalid'] = ['::ffff:127.0.0.1'];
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
  network['old.example.invalid'] = ['198.51.100.7', '2001:db8::7'];
  const fixture = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }) });
  network['2001:db8::7'] = async () => 'answered';
  await refused(fixture, {}, 409, /^Old host answered/);
  delete network['2001:db8::7'];
  server('Old over VPN', { host: '198.51.100.9', key: db.prepare('SELECT host_key FROM servers WHERE id=?').get(fixture.old).host_key });
  network['198.51.100.9'] = async () => 'answered';
  await refused(fixture, {}, 409, /^Old host answered as Old over VPN/);
  delete network['198.51.100.9'];
  assert.equal((await restore(fixture)).status, 202);
  await runRestore();
});

test('an unclear result refuses: a failed lookup, a slow lookup and no route from DockNest itself', async () => {
  const fixture = await lockedApp({ old: server('Old host', { host: 'old.example.invalid' }) });
  network['old.example.invalid'] = Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' });
  await refused(fixture, {}, 409, /could not look up the address of Old host/);
  network['old.example.invalid'] = [];
  await refused(fixture, {}, 409, /could not look up/);
  network['old.example.invalid'] = ['198.51.100.7'];
  const known = edge.lookup; edge.lookup = host => (host === 'old.example.invalid' ? wait(5000, ['198.51.100.7'], { ref: false }) : known(host));
  await refused(fixture, {}, 409, /could not look up/);
  edge.lookup = known;
  for (const state of ['no_route', 'unclear']) { network['198.51.100.7'] = async () => state; await refused(fixture, {}, 409, /could not tell whether Old host is gone/); }
  network['old.example.invalid'] = ['198.51.100.7', '2001:db8::7']; network['2001:db8::7'] = async () => 'no_route'; delete network['198.51.100.7'];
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
    ['server edited', fixture => db.prepare("UPDATE servers SET host='192.0.2.250' WHERE id=?").run(fixture.old), /changed while DockNest was checking/],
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

test('Review recovery of a server that cannot be reached says what an administrator can do', async () => {
  const fixture = await lockedApp(), original = engine.transport.remote, review = () => admin('POST', `/jobs/${fixture.lock}/recovery`, { confirmation: fixture.name, reviewedRemoteRecovery: true });
  try {
    engine.transport.remote = async () => { throw Object.assign(new Error('Timed out while waiting for handshake'), { level: 'client-timeout' }); };
    const lost = await review();
    assert.equal(lost.status, 422); assert.match(lost.body.error, /^DockNest could not connect to Old host \(Timed out while waiting for handshake\)\. The app stays locked\. If the server is gone for good, an administrator can open Backups and choose Restore to another server/);
    engine.transport.remote = async () => { throw Object.assign(new Error('Application health has not recovered'), { remoteReported: true }); };
    assert.equal((await review()).body.error, 'Application health has not recovered');
  } finally { engine.transport.remote = original; }
});

test('the restore alert names the server that got the copy', async () => {
  const fixture = await lockedApp(); await restore(fixture); const since = new Date(Date.now() - 5).toISOString(), ran = await runRestore();
  db.prepare("INSERT INTO settings VALUES('alerts_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ jobs: since, moves: since, restores: since }));
  detect.detectJobsAndMoves();
  assert.match(db.prepare('SELECT body AS text FROM notifications WHERE dedupe_key LIKE ?').get(`%occ:restore:${ran.id}%`)?.text ?? '', /on Spare/);
});

test('the real probe counts an open and a refused port as an answer', async () => {
  const open = createServer(socket => socket.destroy()); await new Promise(resolve => open.listen(0, '127.0.0.1', resolve));
  const { port } = open.address();
  assert.equal(await realEdge.connect('127.0.0.1', port, 2000), 'answered');
  await new Promise(resolve => open.close(resolve));
  assert.equal(await realEdge.connect('127.0.0.1', port, 5000), 'answered');
  const row = { host: '127.0.0.1', port: targetPort, username: 'root', private_key: seal(keys.private) };
  assert.equal(await realEdge.rebuilt({ ...row, host_key: hostKey }), false);
  assert.equal(await realEdge.rebuilt({ ...row, host_key: '0'.repeat(64) }), true);
});
