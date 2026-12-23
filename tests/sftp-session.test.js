import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { generateHostKey, startSftpFixture } from './sftp-fixture.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-sftp-session-'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), MASTER_KEY_FILE: join(root, 'master.key'), NODE_ENV: 'test' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { seal } = await import('../src/crypto.js');
const sftp = await import('../src/storage/sftp.js');
const { openSftp, sftpTimes } = await import('../src/sftp-session.js');
const { connect, download, upload, uploadStream } = await import('../src/ssh.js');

const box = await startSftpFixture(), options = { ...box.options, root: '/store' }, FILE = '/store/app/one.enc', content = randomBytes(3 * 1024 * 1024);
const server = { host: box.options.host, port: box.options.port, username: 'fixture', host_key: box.options.hostKey, private_key: seal(generateHostKey()) };
const local = join(root, 'local.bin'); await writeFile(local, randomBytes(200_000));
box.features.keys = true;
after(async () => { box.cut(); await box.close(); await rm(root, { recursive: true, force: true }); });
beforeEach(() => {
  box.stalled.clear(); box.cutAt.clear(); box.late.clear(); box.files.clear(); box.opened.clear(); Object.assign(box.faults, { signIn: false, start: false, delayMs: 0 });
  for (const folder of ['/store', '/store/app', '/store/empty']) box.directories.add(folder);
  box.files.set(FILE, content); Object.assign(sftpTimes, { answerMs: 300, slowMs: 300 });
});

const outcome = (work, ms = 5000) => { let timer; return Promise.race([work.then(() => 'answered', error => error instanceof Error ? 'failed' : 'odd'), new Promise(done => { timer = setTimeout(done, ms, 'still waiting'); })]).finally(() => clearTimeout(timer)); };
const drain = async stream => { for await (const _ of stream); };
const sink = () => new Writable({ write: (_chunk, _encoding, done) => done() });
const write = async () => pipeline(Readable.from([randomBytes(300_000), randomBytes(300_000)]), await sftp.openWrite(options, '/store/app/new.enc'));
const read = async () => drain(await sftp.openRead(options, FILE));
const calls = [
  ['the folder check', 'STAT', () => sftp.readiness(options)], ['the folder test', 'STAT', () => sftp.statFolder(options, '/store/app')],
  ['a new folder', 'MKDIR', () => sftp.makeDirectory(options, '/store/app/new')], ['the folder that was just made', 'LSTAT', () => sftp.makeDirectory(options, '/store/app/new')],
  ['the real path of a file', 'REALPATH', () => sftp.statFile(options, FILE)], ['the link check of a file', 'LSTAT', () => sftp.statFile(options, FILE)], ['the size of a file', 'STAT', () => sftp.statFile(options, FILE)],
  ['opening a file', 'OPEN', read], ['the size of an open file', 'FSTAT', read], ['reading a file', 'READ', read],
  ['creating a file', 'OPEN', write], ['the rights of a new file', 'FSETSTAT', write], ['writing a file', 'WRITE', write], ['closing a new file', 'CLOSE', write, 'answered'],
  ['flushing a file', 'EXTENDED', () => sftp.syncFile(options, FILE)], ['closing a flushed file', 'CLOSE', () => sftp.syncFile(options, FILE)],
  ['a rename', 'RENAME', () => sftp.renameFile(options, FILE, '/store/app/two.enc')], ['a delete', 'REMOVE', () => sftp.removeFile(options, FILE)], ['deleting a folder', 'RMDIR', () => sftp.removeDirectory(options, '/store/empty')],
  ['the connection test', 'SETSTAT', () => sftp.test(options)],
  ['a download from an app server', 'READ', () => download(server, FILE, sink())], ['an upload to an app server', 'WRITE', () => upload(server, local, '/store/app/up.bin')], ['a stream to an app server', 'WRITE', () => uploadStream(server, Readable.from([randomBytes(100_000)]), '/store/app/up.bin')],
];
for (const [name, operation, work, expected = 'failed'] of calls) {
  test(`${name}: a server that stops answering or drops the connection never leaves the call waiting`, async () => {
    box.stalled.add(operation);
    const silent = await outcome(work());
    box.stalled.clear(); box.files.delete('/store/app/new.enc'); box.cutAt.add(operation);
    const started = Date.now(), gone = await outcome(work());
    assert.deepEqual({ silent, gone }, { silent: expected, gone: expected });
    assert.ok(Date.now() - started < 5000);
  });
}

const closing = stream => new Promise(done => { let failure = null; stream.on('error', error => { failure = error; }).on('close', () => done(failure)); });
test('a connection that is cut between two reads ends the stream with an error and closes it', async () => {
  sftpTimes.answerMs = 60_000;
  const stream = await sftp.openRead(options, FILE), ended = closing(stream);
  await new Promise(done => stream.once('readable', done)); stream.read();
  await new Promise(done => setTimeout(done, 100));
  box.cut(); await new Promise(done => setTimeout(done, 100)); stream.resume();
  assert.equal(await outcome(ended.then(error => { if (error) throw error; })), 'failed');
  assert.equal(stream.destroyed, true);
});

test('a server that closes only the SFTP channel, sends nonsense or never starts SFTP does not leave a call waiting', async () => {
  sftpTimes.answerMs = 60_000;
  const started = async end => {
    box.stalled.add('READ');
    const reading = read(); while (!box.opened.size) await new Promise(done => setTimeout(done, 5));
    await new Promise(done => setTimeout(done, 50));
    for (const channel of box.channels) end(channel);
    const result = await outcome(reading); box.opened.clear(); return result;
  };
  assert.equal(await started(channel => channel.end()), 'failed', 'closed channel');
  assert.equal(await started(channel => channel._protocol.channelData(channel.outgoing.id, Buffer.from([0, 0, 0, 1, 250]))), 'failed', 'nonsense');
  sftpTimes.answerMs = 300; box.faults.start = true;
  assert.equal(await outcome(sftp.statFile(options, FILE)), 'failed', 'SFTP never starts');
});

test('a slow server that keeps answering is not cut off', async () => {
  sftpTimes.answerMs = 1500; box.faults.delayMs = 25;
  const started = Date.now(); assert.equal(await outcome(read(), 20_000), 'answered');
  assert.ok(Date.now() - started > sftpTimes.answerMs, 'the whole read takes longer than the limit for one answer');
});

for (const [name, operation, work] of [
  ['a flush', 'EXTENDED', () => sftp.syncFile(options, FILE)], ['a rename', 'RENAME', () => sftp.renameFile(options, FILE, '/store/app/two.enc')],
  ['a delete', 'REMOVE', () => sftp.removeFile(options, FILE)], ['deleting a folder', 'RMDIR', () => sftp.removeDirectory(options, '/store/empty')],
]) test(`${name} may take longer than every other request, and still not for ever`, async () => {
  sftpTimes.slowMs = 1500; box.late.set(operation, 800);
  assert.equal(await outcome(work()), 'answered');
  box.files.set(FILE, content); box.directories.add('/store/empty'); box.late.clear(); box.stalled.add(operation);
  const started = Date.now(); assert.equal(await outcome(work()), 'failed');
  assert.ok(Date.now() - started > 1200);
});

test('a storage that does not finish the flush in the connection test is reported as not answering in time, not as missing fsync support', async () => {
  box.stalled.add('EXTENDED');
  await assert.rejects(sftp.test(options), /^Error: The SFTP server did not answer in time$/);
  box.stalled.clear(); box.cutAt.add('EXTENDED');
  await assert.rejects(sftp.test(options), /^Error: The SFTP connection was lost before the server answered$/);
  box.cutAt.clear(); box.faults.fsync = true;
  try { await assert.rejects(sftp.test(options), /requires working fsync@openssh\.com support/); } finally { box.faults.fsync = false; }
});

test('a flush of a backup file that the storage does not finish names the real reason and still fails', async () => {
  Object.assign(sftpTimes, { slowMs: 500 }); box.stalled.add('EXTENDED');
  await assert.rejects(sftp.syncFile(options, FILE), /^Error: The SFTP server did not answer in time$/);
  box.stalled.clear(); box.cutAt.add('EXTENDED');
  await assert.rejects(sftp.syncFile(options, FILE), /^Error: The SFTP connection was lost before the server answered$/);
  box.cutAt.clear(); box.faults.fsync = true;
  try { await assert.rejects(sftp.syncFile(options, FILE), /requires working fsync@openssh\.com support/); } finally { box.faults.fsync = false; }
});

for (const operation of ['EXTENDED', 'RENAME', 'REMOVE', 'RMDIR']) test(`the connection test does not wait an hour for ${operation}`, async () => {
  sftpTimes.slowMs = 60_000; box.stalled.add(operation);
  const result = await outcome(sftp.test(options), 3000); box.cut();
  assert.equal(result, operation === 'RMDIR' ? 'answered' : 'failed');
});

test('a long flush does not extend the limit of another request that is stuck on the same connection', async () => {
  sftpTimes.slowMs = 60_000; box.late.set('EXTENDED', 200); box.stalled.add('STAT');
  const client = await connect(server), channel = await openSftp(client), ask = (name, ...args) => new Promise((done, fail) => channel[name](...args, (error, value) => (error ? fail(error) : done(value))));
  try {
    const handle = await ask('open', FILE, 'r'), started = Date.now(), stuck = outcome(ask('stat', FILE));
    assert.equal(await outcome(ask('ext_openssh_fsync', handle)), 'answered');
    box.late.clear(); box.stalled.add('EXTENDED');
    const flushing = outcome(ask('ext_openssh_fsync', handle));
    assert.deepEqual([await stuck, await flushing], ['failed', 'failed']);
    assert.ok(Date.now() - started < 450, 'neither the flush that ended nor the one that runs moved the limit');
  } finally { client.end(); }
});

test('the real limits are five minutes, and an hour for a flush, a rename and a delete', async () => {
  const { sftpTimes: fresh } = await import('../src/sftp-session.js?limits');
  assert.deepEqual(fresh, { answerMs: 300_000, slowMs: 3_600_000 });
});

test('every file a healthy server opened is closed again, also after a stopped read', async () => {
  await read(); await write(); await sftp.syncFile(options, FILE);
  for await (const _ of await sftp.openRead(options, FILE)) break;
  await assert.rejects(pipeline(await sftp.openRead(options, FILE), new Writable({ write: (_chunk, _encoding, done) => done(new Error('stopped')) })), /stopped/);
  for (let round = 0; box.opened.size && round < 100; round++) await new Promise(done => setTimeout(done, 10));
  assert.equal(box.opened.size, 0);
});

test('an app server that closes the connection during sign-in ends the call', async () => {
  box.faults.signIn = true;
  assert.equal(await outcome(connect(server)), 'failed');
});

test('a server that proved its host key and then hangs up or stays silent during sign-in is known to have answered', async () => {
  const failure = (target, options) => connect(target, options).then(client => { client.end(); return null; }, error => error);
  box.faults.signIn = true;
  const hungUp = await failure(server);
  assert.deepEqual([hungUp.code, hungUp.hostKeyVerified], ['ECONNRESET', true]);
  box.faults.signIn = 'silent';
  const silent = await failure(server, { readyTimeout: 300 });
  assert.deepEqual([silent.level, silent.hostKeyVerified], ['client-timeout', true]);
  const other = await failure({ ...server, host_key: '0'.repeat(64) });
  assert.deepEqual([other.hostKeyRejected, !!other.hostKeyVerified], [true, false]);
  const closed = await startSftpFixture(), port = closed.options.port; await closed.close();
  const refused = await failure({ ...server, port });
  assert.deepEqual([refused.code, !!refused.hostKeyVerified], ['ECONNREFUSED', false]);
});
