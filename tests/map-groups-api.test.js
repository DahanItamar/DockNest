import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-map-groups-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
const base = `http://127.0.0.1:${listener.address().port}/api`;
test.after(() => listener.close());
test.beforeEach(() => { db.prepare("DELETE FROM rate_limits WHERE key LIKE 'map-groups:%'").run(); });

function user(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', new Date().toISOString(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  const call = async (method, route, body) => { const response = await fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; };
  return Object.assign(call, { id: userId });
}
const admin = user('admin'), operator = user('operator');
const at = new Date().toISOString();
db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('srv','Server','127.0.0.1',22,'root','unused',?,?)").run('a'.repeat(64), at);
const apps = Object.fromEntries(['photos', 'media', 'shop', 'wiki', 'old'].map(name => [name, randomUUID()]));
for (const [name, siteId] of Object.entries(apps)) db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, 'srv', name, '{}', at);
db.prepare('INSERT INTO site_archives VALUES(?,?)').run(apps.old, at);
const audits = action => db.prepare('SELECT actor,target,detail FROM audit_events WHERE action=? ORDER BY created_at,rowid').all(action).map(row => ({ ...row, detail: JSON.parse(row.detail) }));
const counts = () => ({ sites: db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, archives: db.prepare('SELECT COUNT(*) AS n FROM site_archives').get().n, policies: db.prepare('SELECT COUNT(*) AS n FROM policies').get().n });

test('only signed-in people read groups, only administrators change them, with no session nothing is possible', async () => {
  const anonymous = async (method, route, body) => (await fetch(base + route, { method, headers: { Origin: process.env.APP_ORIGIN, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).status;
  assert.equal(await anonymous('GET', '/map-groups'), 401);
  assert.equal(await anonymous('POST', '/map-groups', { name: 'x', siteIds: [apps.photos] }), 401);
  assert.equal(await anonymous('PATCH', '/map-groups/x', { expectedUpdatedAt: 'x', name: 'y' }), 401);
  assert.equal(await anonymous('DELETE', '/map-groups/x?expectedUpdatedAt=x'), 401);
  const read = await operator('GET', '/map-groups');
  assert.equal(read.status, 200); assert.deepEqual(read.body, { groups: [], max: 50 });
  for (const [method, route, body] of [['POST', '/map-groups', { name: 'Media', siteIds: [apps.photos] }], ['PATCH', '/map-groups/x', { expectedUpdatedAt: 'x', name: 'Media' }], ['DELETE', '/map-groups/x?expectedUpdatedAt=x']]) {
    const response = await operator(method, route, body);
    assert.equal(response.status, 403, method); assert.equal(response.body.code, 'ADMIN_REQUIRED');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_groups').get().n, 0);
});

test('an administrator creates, renames and moves apps; each change is audited without anything else', async () => {
  let response = await admin('POST', '/map-groups', { name: '  Media  ', siteIds: [apps.photos, apps.media, apps.photos] });
  assert.equal(response.status, 201);
  const media = response.body.group;
  assert.deepEqual({ name: media.name, siteIds: media.siteIds.sort() }, { name: 'Media', siteIds: [apps.media, apps.photos].sort() });
  assert.deepEqual(audits('map_group.created').map(row => row.detail), [{ name: 'Media', apps: 2 }]);
  assert.equal((await operator('GET', '/map-groups')).body.groups.length, 1);

  response = await admin('POST', '/map-groups', { name: 'client a', siteIds: [apps.shop] });
  const client = response.body.group;
  assert.equal((await admin('POST', '/map-groups', { name: 'CLIENT A', siteIds: [apps.wiki] })).body.code, 'NAME_TAKEN', 'names are unique ignoring case');
  response = await admin('PATCH', `/map-groups/${client.id}`, { expectedUpdatedAt: client.updatedAt, name: 'Client A' });
  assert.equal(response.status, 200); assert.equal(response.body.group.name, 'Client A');
  assert.deepEqual(audits('map_group.renamed').map(row => row.detail), [{ from: 'client a', to: 'Client A' }]);

  const moved = await admin('PATCH', `/map-groups/${response.body.group.id}`, { expectedUpdatedAt: response.body.group.updatedAt, siteIds: [apps.shop, apps.photos] });
  assert.equal(moved.status, 200); assert.deepEqual(moved.body.group.siteIds.sort(), [apps.photos, apps.shop].sort());
  const list = (await admin('GET', '/map-groups')).body.groups;
  assert.deepEqual(list.find(group => group.name === 'Media').siteIds, [apps.media], 'one group per app: photos left Media');
  assert.deepEqual(audits('map_group.members').at(-1).detail, { name: 'Client A', added: 1, removed: 0, apps: 2 });
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM audit_events').all()).includes(apps.old), false);
});

test('a group left with no apps disappears, and the last app can be taken out', async () => {
  const { groups } = (await admin('GET', '/map-groups')).body, media = groups.find(group => group.name === 'Media'), client = groups.find(group => group.name === 'Client A');
  const response = await admin('PATCH', `/map-groups/${client.id}`, { expectedUpdatedAt: client.updatedAt, siteIds: [apps.media] });
  assert.equal(response.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_groups WHERE id=?').get(media.id).n, 0, 'Media lost its last app');
  assert.equal((await admin('GET', '/map-groups')).body.groups.length, 1);
  assert.ok(audits('map_group.removed').some(row => row.detail.reason === 'no apps' && row.detail.name === 'Media'));
  const gone = await admin('PATCH', `/map-groups/${client.id}`, { expectedUpdatedAt: (await admin('GET', '/map-groups')).body.groups[0].updatedAt, siteIds: [] });
  assert.deepEqual(gone.body, { group: null, removed: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_groups').get().n, 0);
});

test('bad input is refused with plain messages, nothing is saved', async () => {
  const good = { name: 'Media', siteIds: [apps.photos] };
  const bad = [
    { ...good, name: '' }, { ...good, name: '   ' }, { ...good, name: 'x'.repeat(61) }, { ...good, name: '\u202e\u200f' }, { ...good, extra: 1 }, { ...good, siteIds: [] },
    { ...good, siteIds: ['not-an-id'] }, { ...good, siteIds: [randomUUID()] }, { ...good, siteIds: [apps.old] }, { name: 'Media' }, { ...good, keepExisting: 'yes' },
  ];
  for (const body of bad) { const response = await admin('POST', '/map-groups', body); assert.equal(response.status, 400, JSON.stringify(body)); assert.ok(response.body.error && !/\bat \S+:\d+|\.js\b|sqlite/i.test(response.body.error), response.body.error); }
  assert.equal((await admin('PATCH', '/map-groups/nope', { expectedUpdatedAt: 'x', name: 'Y' })).status, 404);
  assert.equal((await admin('PATCH', '/map-groups/nope', { name: 'Y' })).status, 400);
  assert.equal((await admin('PATCH', '/map-groups/nope', { expectedUpdatedAt: 'x' })).status, 400);
  assert.equal((await admin('DELETE', '/map-groups/nope')).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_groups').get().n, 0);
});

test('names lose control and direction characters before they are stored', async () => {
  const response = await admin('POST', '/map-groups', { name: '<b>Team</b>\u202e\u0007 \n"A"', siteIds: [apps.wiki] });
  assert.equal(response.status, 201); assert.equal(response.body.group.name, '<b>Team</b> "A"');
  assert.equal(db.prepare('SELECT name FROM map_groups').get().name, '<b>Team</b> "A"');
  const list = await operator('GET', '/map-groups');
  assert.equal(list.body.groups[0].name, '<b>Team</b> "A"');
  assert.equal((await admin('DELETE', `/map-groups/${response.body.group.id}?expectedUpdatedAt=${encodeURIComponent(response.body.group.updatedAt)}`)).status, 200);
});

test('a change based on an old copy is refused with 409 and the current group', async () => {
  const made = (await admin('POST', '/map-groups', { name: 'Shared', siteIds: [apps.wiki] })).body.group;
  const first = await admin('PATCH', `/map-groups/${made.id}`, { expectedUpdatedAt: made.updatedAt, name: 'Shared 2' });
  assert.equal(first.status, 200); assert.notEqual(first.body.group.updatedAt, made.updatedAt);
  for (const response of [await admin('PATCH', `/map-groups/${made.id}`, { expectedUpdatedAt: made.updatedAt, name: 'Mine' }), await admin('DELETE', `/map-groups/${made.id}?expectedUpdatedAt=${encodeURIComponent(made.updatedAt)}`)]) {
    assert.equal(response.status, 409); assert.equal(response.body.code, 'STALE'); assert.equal(response.body.group.name, 'Shared 2');
  }
  assert.equal(db.prepare('SELECT name FROM map_groups WHERE id=?').get(made.id).name, 'Shared 2');
});

test('removing a group never touches the apps, and Undo puts it back without stealing apps from other groups', async () => {
  const before = counts();
  const made = (await admin('POST', '/map-groups', { name: 'Temp', siteIds: [apps.photos, apps.media] })).body.group;
  const removed = await admin('DELETE', `/map-groups/${made.id}?expectedUpdatedAt=${encodeURIComponent(made.updatedAt)}`);
  assert.deepEqual(removed.body, { removed: true });
  assert.deepEqual(counts(), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_group_members WHERE group_id=?').get(made.id).n, 0);
  assert.deepEqual(audits('map_group.removed').at(-1).detail, { name: 'Temp', apps: 2 });
  await admin('POST', '/map-groups', { name: 'Other', siteIds: [apps.media] });
  const back = await admin('POST', '/map-groups', { name: 'Temp', siteIds: [apps.photos, apps.media], keepExisting: true });
  assert.equal(back.status, 201); assert.deepEqual(back.body.group.siteIds, [apps.photos]);
  const all = await admin('POST', '/map-groups', { name: 'Nothing left', siteIds: [apps.media], keepExisting: true });
  assert.equal(all.status, 409); assert.equal(all.body.code, 'ALL_GROUPED');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM map_groups WHERE name='Nothing left'").get().n, 0);
});

test('apps that are removed from the install do not show in a group', async () => {
  const { groups } = (await admin('GET', '/map-groups')).body, other = groups.find(group => group.name === 'Other');
  db.prepare('INSERT INTO map_group_members(group_id,site_id) VALUES(?,?)').run(other.id, apps.old);
  assert.deepEqual((await operator('GET', '/map-groups')).body.groups.find(group => group.name === 'Other').siteIds, [apps.media]);
  db.prepare('DELETE FROM map_group_members WHERE site_id=?').run(apps.old);
});

test('a group whose apps were all removed from the install is deleted on the next change, frees its name and its place', async () => {
  const ghostApp = randomUUID(), ghostId = randomUUID();
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(ghostApp, 'srv', 'ghost-app', '{}', at);
  db.prepare('INSERT INTO map_groups(id,name,name_key,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(ghostId, 'Client A', 'client a', 'test', at, at);
  db.prepare('INSERT INTO map_group_members(group_id,site_id) VALUES(?,?)').run(ghostId, ghostApp);
  db.prepare('INSERT INTO site_archives VALUES(?,?)').run(ghostApp, at);
  assert.equal((await operator('GET', '/map-groups')).body.groups.some(group => group.name === 'Client A'), false);
  const fresh = randomUUID();
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(fresh, 'srv', 'fresh-app', '{}', at);
  const created = await admin('POST', '/map-groups', { name: 'client a', siteIds: [fresh] });
  assert.equal(created.status, 201);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_groups WHERE id=?').get(ghostId).n, 0);
  assert.ok(audits('map_group.removed').some(row => row.target === ghostId && row.detail.reason === 'no apps'));
  await admin('DELETE', '/map-groups/' + created.body.group.id + '?expectedUpdatedAt=' + encodeURIComponent(created.body.group.updatedAt));
  db.prepare('DELETE FROM sites WHERE id=?').run(fresh);
});

test('the state tells each app its group and how many others share it, for the impact previews', async () => {
  const pair = [randomUUID(), randomUUID()];
  for (const siteId of pair) db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, 'srv', 'pair-' + siteId.slice(0, 4), '{}', at);
  assert.equal((await admin('POST', '/map-groups', { name: 'Pair', siteIds: pair })).status, 201);
  const { groups } = (await admin('GET', '/map-groups')).body, group = groups.find(item => item.name === 'Pair');
  const state = (await admin('GET', '/state')).body, first = state.sites.find(site => site.id === group.siteIds[0]);
  assert.deepEqual(first.group, { name: group.name, others: group.siteIds.length - 1 });
  assert.equal(state.sites.find(site => !groups.some(item => item.siteIds.includes(site.id))).group, null);
});
test('there are at most 50 groups', async () => {
  const have = db.prepare('SELECT COUNT(*) AS n FROM map_groups').get().n;
  for (let index = have; index < 50; index++) {
    const groupId = randomUUID(), siteId = randomUUID();
    db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, 'srv', 'filler-' + index, '{}', at);
    db.prepare('INSERT INTO map_groups(id,name,name_key,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(groupId, 'Filler ' + index, 'filler ' + index, 'test', at, at);
    db.prepare('INSERT INTO map_group_members(group_id,site_id) VALUES(?,?)').run(groupId, siteId);
  }
  const response = await admin('POST', '/map-groups', { name: 'One too many', siteIds: [apps.shop] });
  assert.equal(response.status, 409); assert.equal(response.body.code, 'TOO_MANY');
  assert.throws(() => db.prepare('INSERT INTO map_groups(id,name,name_key,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(randomUUID(), 'Direct', 'direct', 'test', at, at), /At most 50 groups/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_groups').get().n, 50);
});

test('writes are rate limited per minute', async () => {
  let last;
  for (let index = 0; index < 40; index++) { last = await admin('PATCH', '/map-groups/nope', { expectedUpdatedAt: 'x', name: 'Y' }); if (last.status === 429) break; }
  assert.equal(last.status, 429);
  assert.equal((await operator('GET', '/map-groups')).status, 200, 'reading is not limited by it');
});
