import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import ssh2 from 'ssh2';
import { z } from 'zod';

const directory = await mkdtemp(join(tmpdir(), 'docknest-folders-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const { transport, planRestore } = await import('../src/engine.js');
const { mountExclusionsSchema, leftOutFolders, restoreFolders } = await import('../src/mount-choices.js');
const { evaluateMove } = await import('../src/moves/preflight.js');

const keys = ssh2.utils.generateKeyPairSync('ed25519'), hostKey = createHash('sha256').update(ssh2.utils.parseKey(keys.public).getPublicSSH()).digest('hex');
const clients = new Set(), machine = new ssh2.Server({ hostKeys: [keys.private] }, client => {
  clients.add(client);
  client.on('error', () => {});
  client.on('authentication', context => context.accept());
  client.on('ready', () => client.on('session', accept => accept().on('exec', acceptExec => {
    const stream = acceptExec();
    stream.on('data', () => {});
    stream.on('end', () => { stream.write(JSON.stringify({ result: { docker: '28.1.0', architecture: 'x86_64', uid: 0, freeBytes: 1e13, totalBytes: 2e13 } }) + '\n'); stream.exit(0); stream.end(); });
  })));
});
await new Promise(resolve => machine.listen(0, '127.0.0.1', resolve));
const listener = await listenAllowed(app), base = `http://127.0.0.1:${listener.address().port}/api`;
test.after(() => { listener.close(); for (const client of clients) client.end(); machine.close(); db.close(); });

const now = () => new Date().toISOString(), operator = randomBytes(32).toString('base64url');
db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)").run('operator', 'operator@example.invalid', 'fixture', 'fixture', '[]', now(), 'Owner', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(operator), 'operator', 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const [host, other] = ['web-1', 'web-2'].map(name => {
  const serverId = randomUUID();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, '127.0.0.1', machine.address().port, 'root', seal(keys.private), hostKey, now());
  return serverId;
});
const call = async (method, route, body, token = operator) => {
  const response = await fetch(base + route, { method, headers: { ...(token ? { Cookie: 'dbm_session=' + token } : {}), Origin: process.env.APP_ORIGIN, 'X-CSRF-Token': 'csrf', 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json().catch(() => null) };
};
let answer = () => { throw new Error('unexpected request'); };
const requests = [];
transport.remote = async (_server, request) => { requests.push(request); return answer(request); };

const media = { source: '/mnt/media library', path: '/mnt/media library', reason: 'Kept on the media server', mode: 'external', confirmed: { filesystem: 'nfs4', destinations: [{ container: 'player', destination: '/media' }] } };
const cache = { source: '/srv/player/cache', path: '/srv/player/cache', reason: 'Made again by the app', mode: 'temporary', confirmed: { filesystem: 'ext4', destinations: [{ container: 'player', destination: '/cache' }] } };
const child = { source: '/srv/player', path: '/srv/player/thumbs', reason: 'Made again by the app' };
const appBody = (mountExclusions, serverId = host) => ({ serverId, name: 'Player', config: { containers: ['player'], stagingRoot: '/var/tmp/docknest', mountExclusions, mountExclusionsConfirmed: true } });
const linuxPath = z.string().regex(/^\/[A-Za-z0-9_./@+-]+$/);

test('folder choices: whole folders need a mode and a confirmation, child paths keep the rules they had', () => {
  const schema = mountExclusionsSchema(linuxPath), accepted = value => schema.safeParse(value).success;
  assert.deepEqual(schema.parse([child, { ...child, path: '/srv/player/raw', requiredForRestore: true }]), [child, { ...child, path: '/srv/player/raw', requiredForRestore: true }]);
  assert.deepEqual(schema.parse([media, cache]), [media, cache]);
  assert.ok(accepted([{ ...media, source: '/mnt/סרטים', path: '/mnt/סרטים' }]));
  assert.ok(accepted([{ ...media, requiredForRestore: true }]));
  for (const [name, value] of Object.entries({
    'no mode': [{ ...media, mode: undefined }], 'unknown mode': [{ ...media, mode: 'skip' }], 'no confirmation': [{ ...media, confirmed: undefined }],
    'mode on a child path': [{ ...child, mode: 'external' }], 'confirmation on a child path': [{ ...child, confirmed: media.confirmed }], 'space in a child path': [{ ...child, path: '/srv/player/a b' }],
    'two choices for one folder': [media, { ...media, mode: 'temporary' }], 'external not needed on a restore': [{ ...media, requiredForRestore: false }], 'temporary needed on a restore': [{ ...cache, requiredForRestore: true }],
    'root': [{ ...media, source: '/', path: '/' }], 'dots': [{ ...media, source: '/mnt/../etc', path: '/mnt/../etc' }], 'trailing slash': [{ ...media, source: '/mnt/media/', path: '/mnt/media/' }], 'line break': [{ ...media, source: '/mnt/a\nb', path: '/mnt/a\nb' }],
    'relative': [{ ...media, source: 'mnt/media', path: 'mnt/media' }], 'no destinations': [{ ...media, confirmed: { ...media.confirmed, destinations: [] } }], 'bad container': [{ ...media, confirmed: { ...media.confirmed, destinations: [{ container: '-rf', destination: '/media' }] } }],
    'bad filesystem': [{ ...media, confirmed: { ...media.confirmed, filesystem: 'nfs4 $(id)' } }], 'no reason': [{ ...media, reason: ' ' }],
  })) assert.equal(accepted(value), false, name);
});

test('an app is saved with its folder choices and keeps them on an edit; a bad choice is refused', async () => {
  answer = () => ({});
  const refused = await call('POST', '/sites', appBody([{ ...media, mode: undefined }]));
  assert.equal(refused.status, 400);
  const saved = await call('POST', '/sites', appBody([media, cache, child]));
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const stored = () => JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(saved.body.id).config).mountExclusions;
  assert.deepEqual(stored(), [media, cache, child]);
  const edited = await call('PATCH', '/sites/' + saved.body.id, appBody([cache, child]));
  assert.equal(edited.status, 200, JSON.stringify(edited.body)); assert.deepEqual(stored(), [cache, child]);
  db.prepare('DELETE FROM policies WHERE site_id=?').run(saved.body.id); db.prepare('DELETE FROM sites WHERE id=?').run(saved.body.id);
});

test('the folder list asks the server about the chosen containers, with the saved choices of the app only when it is edited', async () => {
  const folders = [{ source: media.source, type: 'bind', destinations: [{ container: 'player', destination: '/media', readOnly: false }], filesystem: 'nfs4', network: true, choice: null, suggestedChoice: 'external', canInclude: false, canExclude: true, reason: null, excludedInside: [], changed: null, confirm: media.confirmed }];
  answer = () => ({ folders });
  const adding = await call('GET', `/servers/${host}/folders?containers=player`);
  assert.equal(adding.status, 200); assert.deepEqual(adding.body, { folders });
  assert.deepEqual(requests.at(-1), { operation: 'list-folders', containers: ['player'], config: { composeFiles: [], configFiles: [], services: [], mountExclusions: [] } });
  const siteId = randomUUID(), services = [{ container: 'player', engine: 'generic', sqliteFiles: ['/config/player.db'] }];
  db.prepare('INSERT INTO sites VALUES (?,?,?,?,?)').run(siteId, host, 'Player', JSON.stringify({ containers: ['player'], composeFiles: ['/srv/player/compose.yaml'], configFiles: ['/srv/player/.env'], services, mountExclusions: [media], healthUrl: 'https://player.example.com' }), now());
  assert.equal((await call('GET', `/servers/${host}/folders?containers=player,db&siteId=${siteId}`)).status, 200);
  assert.deepEqual(requests.at(-1), { operation: 'list-folders', containers: ['player', 'db'], config: { composeFiles: ['/srv/player/compose.yaml'], configFiles: ['/srv/player/.env'], services, mountExclusions: [media] } });
  const before = requests.length;
  for (const query of ['', '?containers=', '?containers=../etc', '?containers=-rf', '?containers=player&siteId=1', '?containers=' + Array.from({ length: 31 }, (_, i) => 'c' + i).join(',')]) assert.equal((await call('GET', `/servers/${host}/folders${query}`)).status, 400, query);
  assert.equal((await call('GET', `/servers/${host}/folders?containers=player`, null, null)).status, 401);
  assert.equal((await call('GET', '/servers/unknown/folders?containers=player')).status, 404);
  assert.equal((await call('GET', `/servers/${host}/folders?containers=player&siteId=${randomUUID()}`)).status, 404);
  assert.equal((await call('GET', `/servers/${other}/folders?containers=player&siteId=${siteId}`)).status, 404);
  assert.equal(requests.length, before, 'a refused request never reaches the server');
});

test('only an administrator reads the name of a database file in a folder; other roles learn that there is one', async () => {
  const plain = { source: '/srv/player', choice: 'include' }, held = { source: '/srv/data', choice: 'include', sqliteFile: '/srv/data/private/app.db' };
  answer = () => ({ folders: [plain, held] });
  const read = async role => { db.prepare("UPDATE users SET role=? WHERE id='operator'").run(role); try { return (await call('GET', `/servers/${host}/folders?containers=player`)).body.folders; } finally { db.prepare("UPDATE users SET role='admin' WHERE id='operator'").run(); } };
  assert.deepEqual(await read('admin'), [plain, held]);
  for (const role of ['operator', 'viewer']) assert.deepEqual(await read(role), [plain, { source: '/srv/data', choice: 'include', sqliteInside: true }], role);
});

test('the folder list of an app in Podman or a rootless engine is read from that engine only', async () => {
  answer = () => ({ folders: [] });
  const podman = { engine: 'podman', rootless: true, user: 'app', uid: 1001 }, route = runtime => `/servers/${host}/folders?containers=player&runtime=${encodeURIComponent(typeof runtime === 'string' ? runtime : JSON.stringify(runtime))}`;
  const ready = { engines: [{ ...podman, version: '5.4.0', cgroupDelegated: true }] };
  const before = requests.length;
  for (const wrong of ['', 'podman', '{', { engine: 'lxc', rootless: false }, { ...podman, user: '../root' }]) assert.equal((await call('GET', route(wrong))).status, 400, JSON.stringify(wrong));
  assert.equal((await call('GET', route(podman))).status, 400, 'an engine that was not found on the server is refused');
  assert.equal(requests.length, before);
  db.prepare('UPDATE servers SET capabilities=? WHERE id=?').run(JSON.stringify(ready), host);
  const found = await call('GET', route(podman)); assert.equal(found.status, 200, JSON.stringify(found.body));
  assert.deepEqual(requests.at(-1).config.runtime, podman);
  db.prepare('UPDATE servers SET capabilities=NULL WHERE id=?').run(host);
});

const savedBackup = excludedPaths => {
  const siteId = randomUUID(), jobId = randomUUID(), backupId = randomUUID(), manifest = { formatVersion: 1, complete: true, architecture: 'x86_64', containers: [{ id: 'c1', name: '/player', image: 'player:1', mounts: [{ type: 'bind', destination: '/media' }] }], ...(excludedPaths ? { excludedPaths } : {}) };
  db.prepare('INSERT INTO sites VALUES (?,?,?,?,?)').run(siteId, host, 'Player', '{"containers":["player"]}', now());
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','completed',?)").run(jobId, siteId, now());
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,1,?)').run(backupId, siteId, jobId, now(), join(directory, backupId), 'c'.repeat(64), JSON.stringify(manifest), now());
  return backupId;
};
const captured = [{ ...media, requiredForRestore: true, mountType: 'bind' }, { ...cache, requiredForRestore: false, mountType: 'bind', folder: { type: 'folder', uid: 1000, gid: 1000, mode: 0o750 } }];

test('a restore plan lists the storage to attach again and the folders that start empty', async () => {
  const backupId = savedBackup(captured), mappings = { externalReadOnly: [{ capturedPath: media.source, source: '/var/lib/docker-backup-manager/external-restore/1' }] };
  answer = request => { assert.equal(request.operation, 'plan-external-restore'); assert.deepEqual(request.externalReadOnly, mappings.externalReadOnly); return { references: [{ capturedPath: media.source, source: mappings.externalReadOnly[0].source, destinations: [], readOnly: true, empty: false }], fingerprint: 'f' }; };
  const ready = await planRestore(backupId, { serverId: host, mappings });
  assert.deepEqual(ready.externalFolders, [{ path: media.source, filesystem: 'nfs4', destinations: [{ container: 'player', destination: '/media' }], attachedFrom: mappings.externalReadOnly[0].source, empty: false }]);
  assert.deepEqual(ready.temporaryFolders, [{ path: cache.source, destinations: [{ container: 'player', destination: '/cache' }] }]);
  assert.ok(!ready.blockers.some(text => /storage/i.test(text)), ready.blockers.join('; ')); assert.ok(!ready.warnings.some(text => text.includes('is empty')));
  const full = answer; answer = request => { const result = full(request); result.references[0].empty = true; return result; };
  const empty = await planRestore(backupId, { serverId: host, mappings });
  assert.equal(empty.externalFolders[0].empty, true); assert.equal(empty.executable, ready.executable, 'empty storage is a warning only');
  assert.ok(empty.warnings.includes(`The storage attached for ${media.source} is empty. Check that the right storage is connected at ${mappings.externalReadOnly[0].source} before you restore.`));
});

test('a restore without its external storage is refused with the reason of the server; older backups keep their message', async () => {
  const reason = `External storage is not connected: ${media.source}`;
  answer = () => { throw Object.assign(new Error(reason), { remoteReported: true }); };
  const missing = await planRestore(savedBackup(captured), { serverId: host });
  assert.equal(missing.executable, false); assert.ok(missing.blockers.includes(reason)); assert.equal(missing.externalFolders[0].attachedFrom, null);
  const old = await planRestore(savedBackup([{ ...child, requiredForRestore: true }]), { serverId: host });
  assert.ok(old.blockers.includes('Required external storage is unavailable or not a reviewed read-only mount on the restore target.'));
  answer = () => { throw new Error('connect to 192.0.2.1 failed'); };
  const lost = await planRestore(savedBackup(captured), { serverId: host });
  assert.ok(lost.blockers.includes('Required external storage is unavailable or not a reviewed read-only mount on the restore target.'));
});

test('a backup without folder choices asks for nothing and lists nothing', async () => {
  answer = () => { throw new Error('unexpected request'); };
  for (const excludedPaths of [undefined, [], [child]]) {
    const plan = await planRestore(savedBackup(excludedPaths), { serverId: host });
    assert.deepEqual([plan.externalFolders, plan.temporaryFolders, plan.externalReferences], [[], [], undefined]);
  }
});

test('left-out folders are read from a manifest without trusting its shape', () => {
  assert.deepEqual(leftOutFolders({ excludedPaths: captured }).map(({ path, mode }) => [path, mode]), [[media.source, 'external'], [cache.source, 'temporary']]);
  assert.deepEqual(leftOutFolders({ backupPlan: { coverage: { excludedPaths: [cache] } } })[0].folder, { type: 'folder', uid: 0, gid: 0, mode: 0o755 });
  for (const excludedPaths of [null, 'x', [null], ['/mnt'], [{ path: '/mnt' }], [{ source: '/mnt', path: '/mnt', mode: 'skip' }]]) assert.deepEqual([leftOutFolders({ excludedPaths }), restoreFolders({ excludedPaths })], [[], { externalFolders: [], temporaryFolders: [] }]);
  assert.deepEqual(leftOutFolders(null), []);
  assert.deepEqual(restoreFolders({ excludedPaths: [{ ...child, requiredForRestore: true }] }).externalFolders, [{ path: child.path, filesystem: null, destinations: [], attachedFrom: null, empty: false }]);
});

test('a move stops at external storage and says which folders start empty', () => {
  const facts = leftOut => ({ site: { id: 'site', name: 'Player', kind: 'docker', domains: [], containerCount: 1, architecture: 'x86_64', packageBytes: 1, ports: [], bindPaths: [], names: {}, nginxDirectives: [], env: [], ...(leftOut ? { leftOut } : {}) }, source: { id: 'old', name: 'web-1', addresses: [] }, target: { id: 'new', name: 'web-2', reachable: true, hostKeyOk: true, uid: 0, architecture: 'x86_64', dockerVersion: '28.1.1', freeBytes: 1e13, totalBytes: 2e13, usedPorts: [], reservedPorts: [], existingPaths: [], conflicts: {}, stagingWritable: true, addresses: [] }, state: {}, backupStorage: { freeBytes: 1e13 }, dns: { mode: 'manual', records: [] } });
  const checks = leftOut => evaluateMove(facts(leftOut)).details.checks.filter(item => item.id === 'left-out').map(item => item.status);
  assert.deepEqual(checks(), []);
  assert.deepEqual(checks([{ source: cache.source, mode: 'temporary' }]), ['warn']);
  assert.deepEqual(checks([{ source: cache.source, mode: 'temporary', filesystem: 'nfs4' }]), ['block', 'warn']);
  assert.deepEqual(checks([{ source: cache.source, mode: 'temporary', holds: ['/srv/player/cache/keep'] }]), ['block', 'warn']);
  const share = evaluateMove(facts([{ source: cache.source, mode: 'temporary', filesystem: 'nfs4' }]));
  assert.equal(share.canStart, false); assert.ok(share.details.checks.some(item => JSON.stringify(item).includes('is on other storage (nfs4)')));
  assert.deepEqual(checks([{ source: media.source, mode: 'external' }, { source: cache.source, mode: 'temporary' }]), ['block', 'warn']);
  assert.equal(evaluateMove(facts([{ source: media.source, mode: 'external' }])).canStart, false);
  const parts = facts(); parts.site.requiredOutside = ['/srv/player/raw'];
  const held = evaluateMove(parts), [check] = held.details.checks.filter(item => item.id === 'left-out');
  assert.equal(held.canStart, false); assert.equal(check.status, 'block'); assert.match(JSON.stringify(check), /needs for a restore: \/srv\/player\/raw/);
});
