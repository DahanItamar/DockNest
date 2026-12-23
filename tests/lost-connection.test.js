import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import ssh2 from 'ssh2';
import { generateHostKey } from './sftp-fixture.js';
import { allowedPort } from './listen-allowed.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-lost-connection-'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), BACKUP_DIR: join(root, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(root, 'master.key'), NODE_ENV: 'test' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { db } = await import('../src/db.js');
const { seal } = await import('../src/crypto.js');
const { transport } = await import('../src/engine.js');
const { executeHealJob } = await import('../src/self-heal/engine.js');
const { reasonText } = await import('../src/self-heal/limits.js');
const { cleanServer, scanServer } = await import('../src/server-cleanup.js');

const hostKey = generateHostKey(), clients = new Set(), sent = [];
let mode = 'answer';
const image = 'sha256:' + 'b'.repeat(64);
const answers = { 'cleanup-scan': { items: [{ kind: 'images', id: image, name: 'old', bytes: 5, fingerprint: 'f' }], protected: [] } };
const box = new ssh2.Server({ hostKeys: [hostKey] }, client => {
  clients.add(client); client.on('error', () => {}).on('close', () => clients.delete(client));
  const cut = () => client._sock.destroy();
  client.on('authentication', context => {
    if (mode === 'closed at sign-in') return cut();
    if (mode === 'sign-in refused' || context.method !== 'publickey') return context.reject();
    context.accept();
  });
  client.on('ready', () => client.on('session', accept => accept().on('exec', start => {
    if (mode === 'cut before the start is confirmed') return cut();
    const stream = start(); let text = '';
    stream.on('data', chunk => {
      text += chunk; const line = text.split('\n')[1]; if (!line || !text.endsWith('\n')) return;
      const request = JSON.parse(line); sent.push(request.operation); text = '';
      if (mode === 'cut while it runs') return cut();
      if (mode === 'ended without a result') { stream.exit(1); stream.end(); return; }
      stream.write(JSON.stringify({ result: answers[request.operation] }) + '\n'); stream.exit(0); stream.end();
    });
  })));
});
box.listen(0, '127.0.0.1'); await new Promise(done => box.once('listening', done));
const fingerprint = createHash('sha256').update(ssh2.utils.parseKey(hostKey).getPublicSSH()).digest('hex'), closedPort = await allowedPort();
after(async () => { for (const client of clients) client._sock.destroy(); await new Promise(done => box.close(done)); db.close(); await rm(root, { recursive: true, force: true }); });
beforeEach(() => { mode = 'answer'; sent.length = 0; });

const at = new Date().toISOString();
function app() {
  mode = 'answer';
  const serverId = randomUUID(), siteId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(serverId, 'Demo host', '127.0.0.1', box.address().port, 'root', seal(generateHostKey()), fingerprint, 'connected', at);
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, 'app', JSON.stringify({ kind: 'docker', containers: ['web'], maintenance: {} }), at);
  return { serverId, siteId };
}
function breakServer(serverId, how) {
  mode = how;
  if (how === 'port closed') db.prepare('UPDATE servers SET port=? WHERE id=?').run(closedPort, serverId);
  if (how === 'other host key') db.prepare('UPDATE servers SET host_key=? WHERE id=?').run('0'.repeat(64), serverId);
}
async function heal(how) {
  const { serverId, siteId } = app(), id = randomUUID();
  breakServer(serverId, how);
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'self-heal','heal_running','running',?,?)").run(id, siteId, at, JSON.stringify({ container: 'web', containerId: 'a'.repeat(64) }));
  await executeHealJob(db.prepare('SELECT * FROM jobs WHERE id=?').get(id));
  const job = db.prepare('SELECT status,error FROM jobs WHERE id=?').get(id), event = db.prepare('SELECT kind,reason FROM self_heal_events WHERE job_id=?').get(id);
  return { status: job.status, error: job.error, event: `${event.kind}:${event.reason}` };
}
async function clean(how) {
  const { serverId } = app(), { token } = await scanServer(serverId, 'admin');
  breakServer(serverId, how);
  const error = await cleanServer(serverId, { token, items: [{ kind: 'images', id: image }] }, 'admin').then(() => null, failure => failure);
  return { status: error.status, code: error.code, message: error.message, audit: JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='server.cleanup' AND target=?").get(serverId).detail) };
}

for (const how of ['cut while it runs', 'cut before the start is confirmed', 'ended without a result']) {
  test(`self-heal, ${how}: the restart may have run, and its result is unknown`, async () => {
    assert.deepEqual(await heal(how), { status: 'failed', event: 'restart_failed:unconfirmed', error: 'The restart may have run. DockNest did not get its result, so the result is unknown.' });
    assert.equal(reasonText('unconfirmed'), 'The restart may have run. DockNest did not get its result, so the result is unknown.');
  });
  test(`server clean-up, ${how}: items may already be gone, in the message and in the audit log`, async () => {
    assert.deepEqual(await clean(how), {
      status: 502, code: 'CLEANUP_UNCONFIRMED', message: 'DockNest did not get the result of the cleanup on Demo host. Some items may already have been removed. Scan again to see what is left.',
      audit: { result: 'failed', reason: 'DockNest did not get the result of the cleanup. Some items may already have been removed.', requested: 1 },
    });
  });
}
for (const how of ['port closed', 'other host key', 'closed at sign-in', 'sign-in refused']) test(`${how}: nothing was sent, so self-heal and the clean-up say the server could not be reached`, async () => {
  assert.deepEqual(await heal(how), { status: 'failed', event: 'skipped:unreachable', error: 'The server could not be reached.' });
  assert.deepEqual(sent, []);
  const { status, code, message, audit } = await clean(how);
  assert.deepEqual([status, code, audit], [502, 'SERVER_UNREACHABLE', { result: 'failed', requested: 1, removed: 0, bytes: 0 }]);
  assert.match(message, how === 'other host key' ? /^The saved host key for Demo host no longer matches\./ : /^DockNest could not reach Demo host\./);
  assert.deepEqual(sent, ['cleanup-scan']);
});
test('an error DockNest does not know counts as sent; one the server reports proves that nothing was restarted', async () => {
  const real = transport.remote;
  try {
    transport.remote = async () => { throw new Error('something new'); };
    assert.equal((await heal('answer')).event, 'restart_failed:unconfirmed');
    transport.remote = async () => { throw Object.assign(new Error('Docker did not answer'), { remoteReported: true, exitCode: 1 }); };
    assert.equal((await heal('answer')).event, 'skipped:not_started');
    transport.remote = async () => { throw Object.assign(new Error('The start was not confirmed'), { remoteReported: false, exitCode: null }); };
    assert.equal((await heal('answer')).event, 'restart_failed:unconfirmed');
  } finally { transport.remote = real; }
});
