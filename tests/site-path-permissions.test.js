import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
const directory = await mkdtemp(join(tmpdir(), 'docknest-paths-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app, sitePathChanges, discoveredSitePaths } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const server = await listenAllowed(app);
const base = `http://127.0.0.1:${server.address().port}/api`;
const token = randomBytes(32).toString('base64url'), csrf = 'fixture-csrf', user = id(), host = id(), other = id();
db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)").run(user, 'paths@example.invalid', 'fixture', 'fixture', '[]', new Date().toISOString(), 'Paths', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, csrf, Date.now() + 3600000, Date.now(), Date.now(), Date.now());
for (const server of [host, other]) db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(server, 'Fixture', '127.0.0.1', 1, 'root', 'fixture', '0'.repeat(64), new Date().toISOString());
const role = value => db.prepare('UPDATE users SET role=? WHERE id=?').run(value, user);
const call = (route, method, body) => fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const docker = { serverId: host, name: 'Path fixture', config: { containers: ['fixture-app'] } };
const staticSite = { serverId: host, name: 'Static fixture', config: { kind: 'static', containers: [], documentRoot: '/var/www/example.org' } };
const maintenance = { required: true, directory: '/var/www/example.org/maintenance', publicUrl: 'https://www.example.org', healthUrl: '' };
const edits = {
  configFiles: { ...docker.config, configFiles: ['/opt/other/.env'] },
  composeFiles: { ...docker.config, composeFiles: ['/opt/other/compose.yaml'] },
  stagingRoot: { ...docker.config, stagingRoot: '/srv/docknest-staging' },
  maintenanceDirectory: { ...docker.config, maintenance },
};

test('operators get 403 for each path field they add or change; administrators may set them', async () => {
  role('operator');
  try {
    for (const [field, config] of Object.entries(edits)) {
      const response = await call('/sites', 'POST', { ...docker, config });
      assert.equal(response.status, 403, field);
      const body = await response.json();
      assert.equal(body.code, 'ADMIN_REQUIRED'); assert.match(body.error, /^Only an administrator can change the /);
    }
    assert.equal((await call('/sites', 'POST', staticSite)).status, 403, 'documentRoot');
    assert.equal((await call('/sites', 'POST', docker)).status, 201, 'a site without host paths is still an operator action');
  } finally { role('admin'); }
  const created = {};
  for (const [field, config] of Object.entries(edits)) { const response = await call('/sites', 'POST', { ...docker, config: { ...config, containers: ['fixture-' + field.toLowerCase()] } }); assert.equal(response.status, 201, field); created[field] = await response.json(); }
  const savedStatic = await call('/sites', 'POST', staticSite); assert.equal(savedStatic.status, 201);
  created.documentRoot = await savedStatic.json();
  role('operator');
  try {
    for (const [field, site] of Object.entries(created)) {
      const response = await call('/sites/' + site.id, 'PATCH', { serverId: host, name: 'Renamed by operator', config: site.config });
      assert.equal(response.status, 200, field);
    }
    assert.equal((await call('/sites/' + created.configFiles.id, 'PATCH', { serverId: host, name: 'Removed', config: { ...created.configFiles.config, configFiles: [] } })).status, 200);
    const site = created.maintenanceDirectory;
    for (const config of [{ ...site.config, configFiles: ['/opt/app/.env'] }, { ...site.config, maintenance: { ...site.config.maintenance, directory: '/var/www/other' } }, { ...site.config, stagingRoot: '/srv/staging' }]) {
      const response = await call('/sites/' + site.id, 'PATCH', { serverId: host, name: 'Changed by operator', config });
      assert.equal(response.status, 403);
    }
    assert.equal((await call('/sites/' + created.composeFiles.id, 'PATCH', { serverId: other, name: 'Moved', config: created.composeFiles.config })).status, 403, 'moving a site to another server re-checks its paths');
    assert.equal(JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(site.id).config).maintenance.directory, maintenance.directory);
  } finally { role('admin'); }
  assert.equal((await call('/sites/' + created.composeFiles.id, 'PATCH', { serverId: other, name: 'Moved', config: created.composeFiles.config })).status, 200);
});

test('paths reported by discovery are accepted for operators; stagingRoot and the maintenance directory never are', () => {
  const found = discoveredSitePaths({ staticSites: [{ documentRoot: '/var/www/example.org', configFiles: ['/etc/nginx/sites-enabled/example.org'] }], containers: [{ backupConfiguration: { composeFiles: ['/opt/app/compose.yaml'], configFiles: ['/opt/app/.env'] } }] });
  assert.deepEqual([...found.configFiles], ['/opt/app/.env', '/etc/nginx/sites-enabled/example.org']);
  assert.deepEqual([...found.composeFiles], ['/opt/app/compose.yaml']);
  assert.deepEqual([...found.documentRoot], ['/var/www/example.org']);
  assert.deepEqual(discoveredSitePaths(null).configFiles.size, 0);
  const changes = sitePathChanges(null, { serverId: host, config: { configFiles: ['/opt/app/.env'], composeFiles: [], stagingRoot: '/var/lib/docknest', maintenance: { directory: '/var/lib/docknest/maintenance/s1' } } }, 's1');
  assert.deepEqual(Object.fromEntries(Object.entries(changes).filter(([, value]) => value.length)), { configFiles: ['/opt/app/.env'] }, 'the default staging root and derived maintenance directory are not changes');
  const saved = { serverId: host, config: { configFiles: ['/opt/app/.env'], stagingRoot: '/var/lib/docknest', maintenance: { directory: '/srv/m' } } };
  assert.deepEqual(sitePathChanges(saved, { serverId: host, config: { ...saved.config, configFiles: ['/opt/app/.env', '/opt/app/extra.env'] } }, 's1').configFiles, ['/opt/app/extra.env']);
  assert.deepEqual(sitePathChanges(saved, { serverId: other, config: saved.config }, 's1').maintenanceDirectory, ['/srv/m']);
});

test('an operator may save paths that discovery reports for the server, and nothing else', async () => {
  const { default: ssh2 } = await import('ssh2'), { generateHostKey } = await import('./sftp-fixture.js'), { createHash } = await import('node:crypto'), { seal } = await import('../src/crypto.js');
  const hostKey = generateHostKey(), clientKey = generateHostKey();
  const discovery = { staticSites: [{ kind: 'static', documentRoot: '/var/www/example.org', configFiles: ['/etc/nginx/sites-enabled/example.org'] }], containers: [{ name: 'fixture-app', backupConfiguration: { composeFiles: ['/opt/app/compose.yaml'], configFiles: ['/opt/app/.env'], directory: '/opt/app' } }] };
  const operations = [];
  const ssh = new ssh2.Server({ hostKeys: [hostKey] }, client => {
    client.on('error', () => {}).on('authentication', context => context.method === 'publickey' ? context.accept() : context.reject(['publickey']));
    client.on('ready', () => client.on('session', accept => accept().on('exec', accept => {
      const stream = accept(); let input = '';
      stream.on('data', chunk => {
        input += chunk;
        const lines = input.split('\n');
        if (lines.length < 3) return;
        operations.push(JSON.parse(lines[1]).operation);
        stream.write(JSON.stringify({ result: discovery }) + '\n'); stream.exit(0); stream.end();
      });
    })));
  });
  await new Promise(resolve => ssh.listen(0, '127.0.0.1', resolve));
  const discovered = id();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(discovered, 'Discovered', '127.0.0.1', ssh.address().port, 'root', seal(clientKey), createHash('sha256').update(ssh2.utils.parseKey(hostKey).getPublicSSH()).digest('hex'), new Date().toISOString());
  role('operator');
  try {
    const dockerSite = await call('/sites', 'POST', { serverId: discovered, name: 'Discovered app', config: { containers: ['fixture-app'], composeFiles: ['/opt/app/compose.yaml'], configFiles: ['/opt/app/.env'] } });
    assert.equal(dockerSite.status, 201);
    assert.equal((await call('/sites', 'POST', { serverId: discovered, name: 'Discovered static', config: { kind: 'static', containers: [], documentRoot: '/var/www/example.org', configFiles: ['/etc/nginx/sites-enabled/example.org'] } })).status, 201);
    assert.equal((await call('/sites', 'POST', { serverId: discovered, name: 'Not discovered', config: { containers: ['fixture-app'], configFiles: ['/opt/app/.env', '/opt/app/secret.key'] } })).status, 403);
    assert.equal((await call('/sites', 'POST', { serverId: discovered, name: 'Staging', config: { containers: ['fixture-app'], configFiles: ['/opt/app/.env'], stagingRoot: '/srv/staging' } })).status, 403, 'discovery never approves a staging directory');
    assert.ok(operations.length >= 3 && operations.every(operation => operation === 'discover'));
  } finally { role('admin'); await new Promise(resolve => ssh.close(resolve)); }
});

test('settings saved while a slow path check runs are refused when the app changed, got work or started to move meanwhile', async () => {
  const { transport } = await import('../src/engine.js'), original = transport.remote, at = new Date().toISOString();
  const discovery = { staticSites: [], containers: [{ name: 'slow-app', backupConfiguration: { composeFiles: ['/opt/slow/compose.yaml'], configFiles: ['/opt/slow/.env'], directory: '/opt/slow' } }] };
  const created = await call('/sites', 'POST', { serverId: host, name: 'Slow check', config: { containers: ['slow-app'] } });
  assert.equal(created.status, 201);
  const site = await created.json(), row = () => ({ ...db.prepare('SELECT * FROM sites WHERE id=?').get(site.id) });
  const during = {
    'a queued backup': [() => db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES('slow-job',?,'backup','queued','queued',?)").run(site.id, at), () => db.prepare("DELETE FROM jobs WHERE id='slow-job'").run()],
    'a move': [() => db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at) VALUES('slow-move',?,?,?,'running','{}','{}','x','admin',?,?)").run(site.id, host, other, at, at), () => db.prepare("DELETE FROM site_moves WHERE id='slow-move'").run()],
    'a removal': [() => db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(site.id, at), () => db.prepare('DELETE FROM site_archives WHERE site_id=?').run(site.id)],
    'another save': [() => db.prepare("UPDATE sites SET config=json_set(config,'$.healthUrl','http://127.0.0.1:8080/ready') WHERE id=?").run(site.id), () => {}],
    'a finished move': [() => db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(other, site.id), () => db.prepare('UPDATE sites SET server_id=? WHERE id=?').run(host, site.id)],
  };
  const save = () => call('/sites/' + site.id, 'PATCH', { serverId: host, name: 'Slow check', config: { containers: ['slow-app'], composeFiles: ['/opt/slow/compose.yaml'] } });
  role('operator');
  try {
    for (const [what, [happen, revert]] of Object.entries(during)) {
      let changed = null;
      transport.remote = async (_server, request) => { assert.equal(request.operation, 'discover'); happen(); changed = row(); return discovery; };
      const response = await save();
      assert.equal(response.status, 409, what);
      assert.match((await response.json()).error, /^[A-Z][^{}]+\.$/);
      assert.deepEqual(row(), changed, `${what}: nothing was written`);
      revert();
    }
    transport.remote = async () => discovery;
    assert.equal((await save()).status, 200, 'an undisturbed save still works');
  } finally { transport.remote = original; role('admin'); }
});

test('staging roots in system folders and paths starting with // are refused for everyone', async () => {
  for (const stagingRoot of ['/root/docknest', '/etc/docknest', '/usr/bin/x', '/home/a/.ssh/x']) assert.equal((await call('/sites', 'POST', { ...docker, config: { ...docker.config, stagingRoot } })).status, 400, stagingRoot);
  assert.equal((await call('/sites', 'POST', { ...docker, config: { ...docker.config, configFiles: ['//etc/shadow'] } })).status, 400);
  assert.equal((await call('/sites', 'POST', { ...docker, config: { ...docker.config, containers: ['staging-app'], stagingRoot: '/srv/docknest' } })).status, 201);
});

test.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); await rm(directory, { recursive: true, force: true }); });
