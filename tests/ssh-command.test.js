import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import ssh2 from 'ssh2';
import { generateHostKey } from './sftp-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-ssh-command-'));
await mkdir(join(root, 'backups'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(root, 'master.key'), NODE_ENV: 'test' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { db } = await import('../src/db.js');
const { seal } = await import('../src/crypto.js');
const engine = await import('../src/engine.js');
const { executeInstall } = await import('../src/installs.js');
const { cleanServer, scanServer } = await import('../src/server-cleanup.js');
const { executeHealJob } = await import('../src/self-heal/engine.js');
const { ServerStream } = await import('../src/self-heal/streams.js');
const { connect, remote, remoteCaptureStream } = await import('../src/ssh.js');
const { helperDownload, helperUpload, helperUploadFile } = await import('../src/nas/stage-io.js');
const { sshRunner } = await import('../src/nas/service.js');
const { ensureRuntimeImage, execWithInput } = await import('../src/nas/runtime-image.js');
const { commandTimes, startCommand } = await import('../src/ssh-command.js');

const hostKey = generateHostKey(), clients = new Set(), seen = [], started = [], script = { modes: [], answers: {}, delayMs: 0 };
const box = new ssh2.Server({ hostKeys: [hostKey] }, client => {
  clients.add(client); client.on('error', () => {}).on('close', () => clients.delete(client));
  client.on('authentication', context => context.method === 'publickey' ? context.accept() : context.reject());
  client.on('ready', () => client.on('session', accept => {
    const mode = script.modes.shift() ?? 'answer';
    if (mode === 'no channel') return;
    accept().on('exec', start => {
      started.push(mode);
      if (mode === 'silent') return;
      const stream = start();
      if (mode === 'running') return;
      if (mode === 'lost') { setTimeout(() => client._sock.destroy(), 20); return; }
      let text = ''; stream.on('data', chunk => {
        text += chunk; const line = text.split('\n')[1]; if (!line || !text.endsWith('\n')) return;
        const request = JSON.parse(line); seen.push(request.operation); text = '';
        setTimeout(() => { stream.write(JSON.stringify({ result: script.answers[request.operation] ?? {} }) + '\n'); stream.exit(0); stream.end(); }, script.delayMs);
      });
    });
  }));
});
box.listen(0, '127.0.0.1'); await new Promise(done => box.once('listening', done));
const server = { host: '127.0.0.1', port: box.address().port, username: 'root', host_key: createHash('sha256').update(ssh2.utils.parseKey(hostKey).getPublicSSH()).digest('hex'), private_key: seal(generateHostKey()) };
after(async () => { for (const client of clients) client._sock.destroy(); await new Promise(done => box.close(done)); db.close(); await rm(root, { recursive: true, force: true }); });
beforeEach(() => { Object.assign(script, { modes: [], answers: {}, delayMs: 0 }); seen.length = 0; started.length = 0; commandTimes.startMs = 200; });

const WAITING = Symbol('still waiting');
const within = (work, ms = 4000) => { let timer; return Promise.race([work, new Promise(done => { timer = setTimeout(done, ms, WAITING); })]).finally(() => clearTimeout(timer)); };
const failure = work => within(work.then(() => null, error => error));
const known = error => ({ remoteReported: Boolean(error?.remoteReported), aborted: Boolean(error?.aborted), hostKeyRejected: Boolean(error?.hostKeyRejected), exitCode: Number.isInteger(error?.exitCode), code: error?.code, level: error?.level, status: error?.status, helperCode: error?.helperCode });
const deps = { connect, withRuntime: async (_server, _request, options) => options };
const onClient = work => async () => { const client = await connect(server); try { return await work(client); } finally { client.end(); } };
const calls = {
  'a helper command': () => remote(server, { operation: 'capture' }), 'a direct backup': () => remoteCaptureStream(server, {}, new PassThrough()),
  'a download through the helper': () => helperDownload(server, '/x', new PassThrough().on('error', () => {}), null, deps), 'an upload through the helper': () => helperUpload(server, Readable.from([Buffer.from('x')]), '/x', deps),
  'a NAS command': onClient(client => sshRunner(client)(['docker', 'image', 'rm', 'x'])), 'loading the helper image': onClient(client => execWithInput(client, ['docker', 'load'], Readable.from([Buffer.from('x')]))),
};
for (const [name, call] of Object.entries(calls)) for (const mode of ['silent', 'no channel']) test(`${name}: a server that accepts the sign-in but does not start the command (${mode}) ends the call as an unknown outcome`, async () => {
  script.modes = [mode];
  const error = await failure(call());
  assert.notEqual(error, WAITING); assert.ok(error instanceof Error);
  assert.equal(error.message, 'The server did not answer when DockNest started a command, so it is not known whether the command ran. Check the server before you try again.');
  const nothing = { remoteReported: false, aborted: false, hostKeyRejected: false, exitCode: false, code: undefined, level: undefined, status: undefined, helperCode: undefined };
  assert.deepEqual(known(error), nothing);
  if (['a NAS command', 'loading the helper image'].includes(name)) return;
  script.modes = ['lost']; const lost = await failure(call()); assert.ok(lost instanceof Error); assert.deepEqual(known(lost), nothing, 'the same as a lost connection');
});

test('a connection whose command does not start is really closed, also when the caller ends it at once', async () => {
  for (const mode of ['silent', 'no channel']) {
    script.modes = [mode];
    const client = await connect(server), socket = client._sock;
    const closed = await within(new Promise(done => startCommand(client, 'true', () => { client.end(); done(socket.destroyed); })));
    assert.equal(closed, true, mode);
  }
});

test('a step that is stopped while the server does not start the command ends at once and closes the connection', async () => {
  commandTimes.startMs = 60_000;
  for (const mode of ['silent', 'no channel']) {
    script.modes = [mode];
    const stop = new AbortController(); setTimeout(() => stop.abort(), 300);
    const error = await failure(remote(server, { operation: 'move-test' }, undefined, undefined, { signal: stop.signal }));
    assert.notEqual(error, WAITING, mode); assert.equal(error.aborted, true); assert.equal(error.message, 'DockNest stopped waiting for this step.');
    for (let round = 0; clients.size && round < 100; round++) await new Promise(done => setTimeout(done, 10));
    assert.equal(clients.size, 0, 'the connection is closed');
  }
});

test('a step that was already stopped sends no command', async () => {
  const error = await failure(remote(server, { operation: 'move-test' }, undefined, undefined, { signal: AbortSignal.abort() }));
  assert.equal(error.aborted, true); assert.deepEqual(started, []);
});

test('a command that started can still be stopped', async () => {
  script.modes = ['running'];
  const stop = new AbortController(); setTimeout(() => stop.abort(), 300);
  const error = await failure(remote(server, { operation: 'move-test' }, undefined, undefined, { signal: stop.signal, keepStdinOpen: true }));
  assert.equal(error.aborted, true); assert.deepEqual(started, ['running']);
});

test('a NAS command whose connection is lost while it runs is an error, not a failed command', async () => {
  script.modes = ['lost'];
  const error = await failure(calls['a NAS command']());
  assert.equal(error?.message, 'The connection to the server was lost before the command finished.');
});

const NOT_STARTED = /^The server did not answer when DockNest started a command/;
test('preparing the helper image on a server that does not start a command gives the real reason and closes the image file', async () => {
  const layers = ['sha256:' + 'c'.repeat(64)], held = 'sha256:' + 'd'.repeat(64), tarPath = join(root, 'runtime.tar'); await writeFile(tarPath, 'image');
  const pinned = { layers, ids: [held], tarPath, tarSha256: createHash('sha256').update('image').digest('hex') }, opened = [];
  const original = fs.createReadStream;
  fs.createReadStream = (...args) => { const stream = original(...args); opened.push(stream); return stream; }; syncBuiltinESMExports();
  try {
    script.modes = ['silent'];
    assert.match((await failure(onClient(client => ensureRuntimeImage({ client, run: sshRunner(client), ...pinned }))())).message, NOT_STARTED);
    script.modes = ['silent'];
    assert.match((await failure(onClient(client => ensureRuntimeImage({ client, run: async () => ({ code: 1, stdout: '' }), ...pinned }))())).message, NOT_STARTED);
    assert.ok(opened.length); assert.ok(opened.every(stream => stream.destroyed), 'the image file is closed');
    opened.length = 0; script.modes = ['silent'];
    assert.match((await failure(helperUploadFile({ ...server, username: 'admin', capabilities: JSON.stringify({ nas: { kind: 'truenas' }, helperRuntime: 'host' }) }, tarPath, '/x'))).message, NOT_STARTED);
    assert.deepEqual(opened.map(stream => stream.destroyed), [true], 'the uploaded file is closed');
  } finally { fs.createReadStream = original; syncBuiltinESMExports(); }
});

test('a command that has started may run longer than the limit for the start', async () => {
  script.delayMs = 700; script.answers.plan = { fine: true };
  assert.deepEqual(await within(remote(server, { operation: 'plan' })), { fine: true });
});
test('the real limit is two minutes', async () => {
  const { commandTimes: fresh } = await import('../src/ssh-command.js?limits');
  assert.deepEqual(fresh, { startMs: 120_000 });
});

const at = new Date().toISOString();
function app(deliveryMode = 'staged') {
  const serverId = randomUUID(), siteId = randomUUID(), jobId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(serverId, 'server ' + serverId, server.host, server.port, server.username, server.private_key, server.host_key, 'connected', at);
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, 'app', JSON.stringify({ kind: 'docker', containers: ['web'], deliveryMode, maintenance: {} }), at);
  db.prepare("INSERT INTO policies VALUES(?,0,'0 2 * * *','UTC',2,NULL)").run(siteId);
  return { serverId, siteId, jobId };
}
const jobRow = id => db.prepare('SELECT status,error FROM jobs WHERE id=?').get(id);
const outcomes = {
  'a staged backup': async () => backup('staged'), 'a direct backup': async () => backup('direct'),
  async 'a restore'() {
    const { serverId, siteId, jobId } = app(), backupId = randomUUID(), restoreId = randomUUID(), file = join(root, 'backups', backupId + '.enc');
    await engine.encryptStream(Readable.from([randomBytes(500)]), (await import('node:fs')).createWriteStream(file));
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','completed',?)").run(jobId, siteId, at);
    db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,created_at,verified) VALUES(?,?,?,?,?,?,?,?,?,1)').run(backupId, siteId, jobId, at, file, 532, await engine.verifyEncrypted(file), '{}', at);
    db.prepare("INSERT INTO restores(id,backup_id,server_id,mode,plan,status,created_at) VALUES(?,?,?,'new-copy','{}','running',?)").run(restoreId, backupId, serverId, at);
    const restoreJob = randomUUID();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'restore','running','running',?,?)").run(restoreJob, siteId, at, JSON.stringify({ restoreId, backupId }));
    await engine.executeJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(restoreJob));
    return [jobRow(restoreJob).status, db.prepare('SELECT status FROM restores WHERE id=?').get(restoreId).status];
  },
  async 'an install'() {
    const { serverId } = app(), id = randomUUID();
    db.prepare("INSERT INTO server_installs(id,server_id,package,status,stage,steps,actor,created_at) VALUES(?,?,'docker','running','queued',?,'test',?)").run(id, serverId, JSON.stringify(['a', 'b', 'c', 'd'].map(name => ({ name, status: 'queued' }))), at);
    await executeInstall(db.prepare('SELECT * FROM server_installs WHERE id=?').get(id));
    return Object.values(db.prepare('SELECT status,error FROM server_installs WHERE id=?').get(id)).map(value => String(value).replaceAll(serverId, 'x'));
  },
  async 'a server clean-up'() {
    const { serverId } = app(), id = 'sha256:' + 'b'.repeat(64);
    script.modes.unshift('answer'); script.answers['cleanup-scan'] = { items: [{ kind: 'images', id, name: 'old', bytes: 5, fingerprint: 'f' }], protected: [] };
    const { token } = await scanServer(serverId, 'admin');
    const error = await failure(cleanServer(serverId, { token, items: [{ kind: 'images', id }] }, 'admin'));
    assert.notEqual(error, WAITING);
    return [error.status, error.code, JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='server.cleanup' AND target=?").get(serverId).detail)];
  },
  async 'a self-heal restart'() {
    const { siteId } = app(), id = randomUUID();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'self-heal','heal_running','running',?,?)").run(id, siteId, at, JSON.stringify({ container: 'web', containerId: 'a'.repeat(64) }));
    await executeHealJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));
    return [jobRow(id).status, jobRow(id).error];
  },
};
test('the health watch of a server that never starts the command is ended and planned again', async () => {
  script.modes = ['silent'];
  const { serverId } = app(), stream = new ServerStream({ serverId, server, watch: [{ siteId: 'x', name: 'web', project: null, service: null }], fingerprint: 'f' }).start();
  try {
    const until = Date.now() + 4000;
    while (!stream.timer && Date.now() < until) await new Promise(done => setTimeout(done, 20));
    assert.ok(stream.timer, 'a new try is planned'); assert.equal(stream.client, null);
  } finally { stream.stop(); }
});
async function backup(mode) {
  const { siteId } = app(mode); script.modes.unshift('answer'); script.answers.plan = { fingerprint: 'f' };
  const { id } = engine.enqueueBackup(siteId, 'test');
  db.prepare("UPDATE jobs SET status='running' WHERE id=?").run(id);
  await engine.executeJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));
  return [jobRow(id).status];
}
const expected = { 'a staged backup': ['recovery_required'], 'a direct backup': ['recovery_required'], 'a restore': ['failed', 'failed'] };
for (const [name, run] of Object.entries(outcomes)) test(`${name} whose start is not answered ends exactly like one that lost its connection`, async () => {
  script.modes = ['lost']; const lost = await within(run());
  seen.length = 0; script.modes = ['silent']; const silent = await within(run());
  assert.notEqual(silent, WAITING); assert.deepEqual(silent, lost);
  if (expected[name]) assert.deepEqual(silent, expected[name]);
});
