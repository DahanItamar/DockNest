import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const directory = await mkdtemp(join(tmpdir(), 'docknest-server-links-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { migrations, migrate, compatFloor } = await import('../src/migrations.js');
const { cleanContainerLinks, cleanScan, recordDiscoveredLinks, serverLinksView, LIMITS } = await import('../src/server-links.js');
const { restoreOrder } = await import('../src/runbook/guide.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
test.after(() => listener.close());

function user(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', new Date().toISOString(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  return route => fetch(base + route, { headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN } }).then(async response => ({ status: response.status, body: await response.json() }));
}
const admin = user('admin'), operator = user('operator');

const links = (fields = {}) => ({ format: 1, project: null, service: null, networks: [], volumes: [], binds: [], links: [], dependsOn: [], ...fields });
const container = (name, fields = {}, image = 'demo/app:1') => ({ id: 'f'.repeat(64), name, image, labels: { secret: 'label-secret' }, links: links(fields) });
const at = '2026-11-19T08:00:00.000Z';
const server = id => db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,'192.0.2.10',22,'root','unused',?,?)").run(id, id, 'a'.repeat(64), at);
const site = (id, serverId, config) => db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(id, serverId, id, JSON.stringify(config), at);

const migration = migrations.find(item => item.name === 'server-app-links');
const objects = database => database.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name").all().map(row => ({ ...row }));

test('the migration is 20, compatible, adds only server_app_links, keeps every row and restarts as a no-op', async () => {
  assert.equal(migration.version, 20); assert.equal(migration.compatible, true); assert.equal(compatFloor(migrations), 1);
  const folder = await mkdtemp(join(tmpdir(), 'docknest-links-migration-')), file = join(folder, 'state.sqlite'), database = new DatabaseSync(file);
  try {
    database.exec('PRAGMA foreign_keys=ON');
    const before = migrations.filter(item => item.version < migration.version), upTo = [...before, migration], quiet = () => {};
    migrate(database, { file, list: before, log: quiet });
    database.exec(`INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('srv','Server','192.0.2.20',22,'root','sealed','${'a'.repeat(64)}','${at}')`);
    const old = objects(database), servers = database.prepare('SELECT * FROM servers').all().map(row => ({ ...row }));
    const result = migrate(database, { file, list: upTo, log: quiet });
    assert.equal(result.to, migration.version); assert.ok(result.snapshot);
    for (const row of old) assert.deepEqual(objects(database).find(item => item.name === row.name), row, 'unchanged: ' + row.name);
    assert.deepEqual(objects(database).map(row => row.name).filter(name => !old.some(row => row.name === name)), ['server_app_links']);
    assert.deepEqual(database.prepare('SELECT * FROM servers').all().map(row => ({ ...row })), servers);
    const after = objects(database);
    assert.deepEqual(migrate(database, { file, list: upTo, log: quiet }), { from: migration.version, to: migration.version, snapshot: null });
    migration.up(database); assert.deepEqual(objects(database), after);
    assert.deepEqual(migrate(database, { file, list: before, log: quiet }), { from: migration.version, to: migration.version, snapshot: null });
    const insert = database.prepare('INSERT OR REPLACE INTO server_app_links VALUES(?,?,1,?,?)');
    insert.run('srv', '[]', at, 0);
    assert.throws(() => insert.run('srv', '[]', at, 2), /CHECK/);
    assert.throws(() => insert.run('srv', 'x'.repeat(2097153), at, 0), /CHECK/);
    assert.throws(() => insert.run('missing', '[]', at, 0), /FOREIGN KEY/);
    database.prepare("DELETE FROM servers WHERE id='srv'").run();
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM server_app_links').get().n, 0, 'deleting a server deletes its facts');
  } finally { database.close(); await rm(folder, { recursive: true, force: true }); }
});

test('facts are cleaned: unexpected values are dropped and mark the scan partial, unreadable containers are left out', () => {
  assert.deepEqual(cleanContainerLinks(container('web', { project: 'demo-shop', networks: ['shop-net'], binds: ['/srv/demo shop/media'] })), {
    facts: { name: 'web', image: 'demo/app:1', project: 'demo-shop', service: null, networks: ['shop-net'], volumes: [], binds: ['/srv/demo shop/media'], links: [], dependsOn: [] }, dropped: false });
  for (const bad of [{ volumes: ['ok', '../x'] }, { binds: ['relative/path'] }, { binds: ['/srv/\u0007bell'] }, { links: [42] }, { networks: ['bad network'] },
    { networks: 'shop-net' }, { project: 'bad project' }, { volumes: Array.from({ length: LIMITS.volumes + 1 }, (_, index) => 'v' + index) }]) {
    const cleaned = cleanContainerLinks(container('web', bad));
    assert.ok(cleaned && cleaned.dropped, JSON.stringify(bad));
  }
  assert.equal(cleanContainerLinks(container('web', { volumes: Array(LIMITS.volumes + 1).fill('v') })).facts.volumes.length, LIMITS.volumes);
  assert.equal(cleanContainerLinks(container('web', {}, 'bad image\n')).facts.image, '');
  for (const bad of [{ ...container('web'), links: null }, { ...container('web'), links: { ...links(), format: 2 } }, container('-bad'), null]) assert.equal(cleanContainerLinks(bad), null);
  assert.deepEqual(cleanScan({ containers: [container('a'), container('a'), { name: 'b' }] }), { facts: [cleanContainerLinks(container('a')).facts], partial: true });
  assert.deepEqual(cleanScan({ containers: [] }), { facts: [], partial: false });
  assert.equal(cleanScan({}), null); assert.equal(cleanScan(null), null);
});

test('read-only folders and the shared-mount label are kept only when the scan says so, and unexpected values count as writable and unlabelled', () => {
  const facts = fields => cleanContainerLinks(container('web', { binds: ['/srv/a', '/srv/b'], ...fields })).facts;
  assert.deepEqual(facts({ readOnlyBinds: ['/srv/b', '/srv/other'], sharedMountIgnored: true }), { ...facts({}), readOnlyBinds: ['/srv/b'], sharedMountIgnored: true });
  for (const odd of [{}, { readOnlyBinds: [], sharedMountIgnored: false }, { readOnlyBinds: '/srv/a', sharedMountIgnored: 'ignore' }, { readOnlyBinds: null, sharedMountIgnored: 1 }]) assert.deepEqual(facts(odd), facts({}));
  assert.ok(!('readOnlyBinds' in facts({})) && !('sharedMountIgnored' in facts({})));
});

test('the reporter\'s server: old scans lose the links between neighbours at once, a new scan clears the rest and the Recovery Guide order is back (#473)', () => {
  server('srv-f');
  const names = Array.from({ length: 50 }, (_, index) => 'fleet-' + index);
  for (const name of names) site(name, 'srv-f', { containers: [name], ...(name === 'fleet-1' ? { services: [{ container: name, engine: 'postgres' }] } : {}) });
  const scan = parent => ({ containers: [...names.map(name => container(name, { binds: ['/home/appdata/' + name], networks: ['fleet-0', 'fleet-1'].includes(name) ? ['data'] : [] })), container('restic', { binds: ['/home/appdata'], ...parent })] });
  const databaseLink = [[['fleet-0', 'fleet-1'], 'database', 'fleet-1']], order = links => restoreOrder(names.map(id => ({ id, name: id, containers: [id] })), links)[0].reason;
  recordDiscoveredLinks('srv-f', scan(), at);
  const old = serverLinksView('srv-f');
  assert.deepEqual(old.links.map(link => [link.appIds, link.kind, link.via]), databaseLink);
  assert.deepEqual(old.unowned.map(entry => entry.container), ['restic']); assert.equal(order(old.links), 'Restore it first: fleet-0 uses its database.');
  for (const restic of [{ readOnlyBinds: ['/home/appdata'] }, { sharedMountIgnored: true }]) {
    recordDiscoveredLinks('srv-f', scan(restic), at);
    const view = serverLinksView('srv-f');
    assert.deepEqual(view.links.map(link => [link.appIds, link.kind, link.via]), databaseLink); assert.deepEqual(view.unowned, []); assert.equal(view.partial, false);
  }
});

test('a scan replaces the row, a non-scan keeps the previous one, and the view computes links from the current apps', () => {
  server('srv-a'); site('shop', 'srv-a', { containers: ['shop-web'] }); site('data', 'srv-a', { containers: ['pg'], services: [{ container: 'pg', engine: 'postgres' }] });
  site('static', 'srv-a', { kind: 'static', containers: [] });
  assert.deepEqual(serverLinksView('srv-a'), { checkedAt: null, partial: false, links: [], unowned: [], hubs: [] }, 'not scanned yet');
  const scan = { containers: [container('shop-web', { networks: ['data-net'], links: ['cache'] }), container('pg', { networks: ['data-net'] }, 'custom/db:2'), container('cache')] };
  assert.equal(recordDiscoveredLinks('srv-a', scan, at), true);
  const stored = db.prepare("SELECT facts FROM server_app_links WHERE server_id='srv-a'").get().facts;
  assert.doesNotMatch(stored, /label-secret|"id"/, 'only the cleaned facts are stored');
  assert.deepEqual(serverLinksView('srv-a'), {
    checkedAt: at, partial: false,
    links: [{ appIds: ['data', 'shop'], kind: 'database', via: 'pg', warns: true, details: [{ kind: 'database', via: 'pg', containers: ['pg', 'shop-web'] }] }],
    unowned: [{ container: 'cache', appIds: ['shop'], kind: 'link', via: 'cache', details: [{ kind: 'link', via: 'cache', containers: ['cache', 'shop-web'] }] }],
    hubs: [],
  }, 'the engine chosen in the app makes pg a database although its image name does not say so');
  assert.equal(recordDiscoveredLinks('srv-a', { error: 'nope' }, '2026-11-20T00:00:00.000Z'), false);
  assert.equal(serverLinksView('srv-a').checkedAt, at, 'the last good scan stays with its time');
  db.prepare("INSERT INTO site_archives VALUES('data',?)").run(at);
  assert.deepEqual(serverLinksView('srv-a').links, []);
  assert.deepEqual(serverLinksView('srv-a').unowned.map(entry => entry.container), ['cache'], 'without the archived app, nothing says pg is a database');
  db.prepare("DELETE FROM site_archives WHERE site_id='data'").run();
  recordDiscoveredLinks('srv-a', { containers: [container('shop-web'), { name: 'broken', links: 'x' }] }, at);
  assert.equal(serverLinksView('srv-a').partial, true);
  for (const facts of ['not json', '{"a":1}']) {
    db.prepare("UPDATE server_app_links SET facts=? WHERE server_id='srv-a'").run(facts);
    assert.deepEqual(serverLinksView('srv-a'), { checkedAt: null, partial: true, links: [], unowned: [], hubs: [] });
  }
  db.prepare("UPDATE server_app_links SET facts='[]',format=2 WHERE server_id='srv-a'").run();
  assert.equal(serverLinksView('srv-a').checkedAt, null);
});

test('a damaged stored row or app setting never fails the view: odd entries are dropped and the result is partial', () => {
  server('srv-c'); site('odd', 'srv-c', { containers: { not: 'a list' } });
  const good = { name: 'odd-web', image: 'demo/app:1', project: null, service: null, networks: [], volumes: ['v'], binds: [], links: [], dependsOn: [] };
  db.prepare('INSERT INTO server_app_links VALUES(?,?,1,?,0)').run('srv-c', JSON.stringify([null, 5, 'x', [], good]), at);
  assert.deepEqual(serverLinksView('srv-c'), { checkedAt: null, partial: true, links: [], unowned: [], hubs: [] }, 'an app whose containers are not a list: not scanned, partial');
  db.prepare("UPDATE sites SET config=? WHERE id='odd'").run(JSON.stringify({ containers: ['odd-web'], services: { not: 'a list' } }));
  const view = serverLinksView('srv-c');
  assert.equal(view.checkedAt, at); assert.equal(view.partial, true, 'entries that are not objects were dropped; odd services are ignored');
});

test('facts over the size limit are cut to what fits, with the new time and partial', () => {
  server('srv-d');
  recordDiscoveredLinks('srv-d', { containers: [container('a')] }, '2026-11-01T00:00:00.000Z');
  const binds = Array.from({ length: LIMITS.binds }, (_, index) => '/srv/' + 'd'.repeat(1000) + index);
  const containers = Array.from({ length: 40 }, (_, index) => container('c' + index, { binds }));
  assert.equal(recordDiscoveredLinks('srv-d', { containers }, at), true);
  const row = db.prepare("SELECT facts,checked_at,partial FROM server_app_links WHERE server_id='srv-d'").get();
  assert.equal(row.checked_at, at); assert.equal(row.partial, 1); assert.ok(row.facts.length <= 2097152);
  const kept = JSON.parse(row.facts);
  assert.ok(kept.length > 0 && kept.length < 40); assert.equal(kept[0].name, 'c0');
});

test('bind paths may use letters of any script but never control characters', () => {
  assert.deepEqual(cleanContainerLinks(container('web', { binds: ['/srv/מדיה/תמונות', '/srv/médias', '/srv/写真'] })).facts.binds, ['/srv/מדיה/תמונות', '/srv/médias', '/srv/写真']);
  for (const bad of ['/srv/a\u0000b', '/srv/a\nb', '/srv/a\u202eb']) assert.equal(cleanContainerLinks(container('web', { binds: [bad] })).dropped, true, JSON.stringify(bad));
});

test('two apps that list one container: the last listed owns it, and they do not link through it', () => {
  server('srv-e'); site('first', 'srv-e', { containers: ['shared-db', 'first-web'] }); site('second', 'srv-e', { containers: ['shared-db', 'second-web'] });
  recordDiscoveredLinks('srv-e', { containers: [container('shared-db', { networks: ['data'] }, 'postgres:16'), container('first-web', { networks: ['data'] }), container('second-web', { networks: ['data'] })] }, at);
  assert.deepEqual(serverLinksView('srv-e').links.map(link => [link.appIds, link.kind, link.via]), [[['first', 'second'], 'database', 'shared-db']]);
});

test('GET /api/state gives every signed-in role appLinks on each server, never the raw facts', async () => {
  server('srv-b'); site('blog', 'srv-b', { containers: ['blog-web'] }); site('wiki', 'srv-b', { containers: ['wiki-web'] });
  recordDiscoveredLinks('srv-b', { containers: [container('blog-web', { volumes: ['media'] }), container('wiki-web', { volumes: ['media'] })] }, at);
  for (const as of [admin, operator]) {
    const { status, body } = await as('/state');
    assert.equal(status, 200);
    const entry = body.servers.find(item => item.id === 'srv-b');
    assert.deepEqual(entry.appLinks, { checkedAt: at, partial: false, links: [{ appIds: ['blog', 'wiki'], kind: 'volume', via: 'media', warns: true, details: [{ kind: 'volume', via: 'media', containers: ['blog-web', 'wiki-web'] }] }], unowned: [], hubs: [] });
    assert.equal(body.servers.find(item => item.id === 'srv-a').appLinks.checkedAt, null);
    assert.doesNotMatch(JSON.stringify(body), /"facts"|label-secret/);
  }
});
