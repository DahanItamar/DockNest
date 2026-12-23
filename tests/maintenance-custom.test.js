import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { app, db, calls, addApp, addServer, settle, wait, at } = f;
const { maintenancePage, PAGE_BYTES } = await import('../src/maintenance/page.js');
const { currentPage } = await import('../src/maintenance/current-page.js');
const { designFor, saveDesign, addLogo, addPicture, LOGO_KEEP_MS } = await import('../src/maintenance/designs.js');
const { exportRecoveryKit, restoreRecoveryKit } = await import('../src/recovery-kit.js');
const { MAINTENANCE_THEMES, maintenanceDefaults, storedMaintenance } = await import('../shared/maintenance-design.js');
const { startingLook } = await import('../shared/maintenance-look.js');
const listener = await listenAllowed(app); test.after(() => listener.close());
const address = `http://127.0.0.1:${listener.address().port}/api`, admin = f.user('admin'), operator = f.user('operator');
const as = person => async (method, route, body, headers = {}) => {
  const raw = Buffer.isBuffer(body), response = await fetch(address + route, { method, headers: { ...person.headers, ...(raw ? { 'Content-Type': 'image/webp' } : {}), ...headers }, ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
};
const send = as(admin), PICTURE_LOOK = { ...startingLook('split'), background: { type: 'picture', focus: 'top', shade: 'dark', strength: 60 } };
const webp = (width, height = 16, size = 40) => {
  const body = Buffer.alloc(size - 20 - (size % 2)); body.writeUIntBE(0x9d012a, 3, 3); body.writeUInt16LE(width, 6); body.writeUInt16LE(height, 8); randomBytes(8).copy(body, 11);
  const head = Buffer.alloc(20); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 12, 4); head.write('WEBPVP8 ', 8, 'latin1'); head.writeUInt32LE(body.length, 16); return Buffer.concat([head, body]);
};
const blocks = (name, extra = {}) => ({ name, base: 'split', look: startingLook('split'), picture: null, ...extra });
const add = async (name, extra) => { const answer = await send('POST', '/maintenance/custom', blocks(name, extra)); assert.equal(answer.status, 201, JSON.stringify(answer.body)); return answer.body.design; };
const design = (extra = {}) => ({ ...maintenanceDefaults, businessName: 'Harbor', ...extra });
const audits = action => db.prepare('SELECT target,detail FROM audit_events WHERE action=? ORDER BY created_at,rowid').all(action).map(row => ({ ...row, detail: JSON.parse(row.detail) }));
const statuses = async (...apps) => { const list = (await send('GET', '/maintenance/apps')).body.apps; return apps.map(({ siteId }) => list.find(item => item.siteId === siteId).status); };
const text = async siteId => (await maintenancePage(siteId)).toString();
test.beforeEach(() => {
  db.exec("DELETE FROM rate_limits;DELETE FROM audit_events;DELETE FROM maintenance_designs;DELETE FROM maintenance_custom;DELETE FROM maintenance_logos;DELETE FROM client_apps;DELETE FROM clients;DELETE FROM settings WHERE key='maintenance';DELETE FROM maintenance_state;INSERT OR IGNORE INTO site_archives(site_id,archived_at) SELECT id,'2026-12-01' FROM sites");
  calls.length = 0;
});
function threeApps() {
  const serverId = addServer(), clientId = randomUUID(), [own, ofClient, plain] = ['Own', 'Of client', 'Plain'].map(name => addApp({ serverId, name }));
  db.prepare('INSERT INTO clients(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(clientId, 'Client', at(), at());
  db.prepare('INSERT INTO client_apps VALUES(?,?)').run(clientId, ofClient.siteId);
  return { clientId, own, ofClient, plain };
}

test('a design of your own is added, listed, changed and read back', async () => {
  const added = await add('  Summer\u202e ', { base: 'letter', look: startingLook('letter') });
  assert.deepEqual(added, { id: added.id, name: 'Summer', kind: 'blocks', base: 'letter', look: startingLook('letter'), picture: null, revision: 1, createdAt: added.createdAt, updatedAt: added.createdAt, usedBy: { scopes: [], apps: [] } });
  const changed = await as(operator)('PUT', `/maintenance/custom/${added.id}`, { name: 'Autumn', look: startingLook('bold'), picture: null, revision: 1 });
  assert.equal(changed.status, 200); assert.deepEqual([changed.body.design.name, changed.body.design.base, changed.body.design.look, changed.body.design.revision], ['Autumn', 'letter', startingLook('bold'), 2]);
  assert.deepEqual((await send('GET', '/maintenance/custom')).body, { designs: [changed.body.design], limit: 50 }); assert.deepEqual((await send('GET', `/maintenance/custom/${added.id}`)).body, { design: changed.body.design });
  assert.deepEqual([...audits('maintenance.custom_added'), ...audits('maintenance.custom_changed')], [{ target: added.id, detail: { kind: 'blocks', base: 'letter' } }, { target: added.id, detail: { fields: ['name', 'look'] } }]);
});

test('nothing works without a session or from another origin, and wrong bodies get fixed sentences', async () => {
  const { id } = await add('Summer');
  for (const [method, route, body] of [['GET', '/custom'], ['GET', '/custom/' + id], ['POST', '/custom', blocks('x')], ['PUT', '/custom/' + id, {}], ['DELETE', '/custom/' + id], ['POST', '/pictures', webp(16)]]) {
    assert.equal((await as({ headers: { Origin: process.env.APP_ORIGIN, 'Content-Type': 'application/json' } })(method, '/maintenance' + route, body)).status, 401, method + route);
    if (method !== 'GET') assert.equal((await send(method, '/maintenance' + route, body, { 'x-csrf-token': 'x' })).status, 403, method + route);
  }
  const again = 'Choose this again.', picture = 'Add the picture again.', cases = [
    [{ name: '' }, { name: 'Use 1 to 60 characters.' }], [{ name: 'x'.repeat(61) }, { name: 'Use 1 to 60 characters.' }], [{ base: 'x' }, { base: 'Choose a design to start from.' }], [{ kind: 'html' }, { kind: 'Choose a kind of design.' }], [{ look: null }, { look: again }], [{ look: { ...startingLook('split'), css: 'x' } }, { look: again }],
    [{ look: { ...startingLook('split'), layout: 'x' } }, { layout: again }], [{ look: { ...startingLook('split'), background: { type: 'color', color: 'red;}' } } }, { background: again }], [{ look: { ...startingLook('split'), blocks: [] } }, { blocks: again }],
    [{ picture: 'x' }, { picture }], [{ look: PICTURE_LOOK }, { picture }], [{ look: PICTURE_LOOK, picture: 'b'.repeat(64) }, { picture }], [{ picture: 'b'.repeat(64) }, { picture }],
  ];
  for (const [change, fields] of cases) assert.deepEqual(await send('POST', '/maintenance/custom', blocks('Other', change)), { status: 400, body: { error: Object.values(fields)[0], fields } }, JSON.stringify(change));
  assert.equal((await send('POST', '/maintenance/custom', { ...blocks('Other'), html: '<b>' })).status, 400);
  for (const change of [{ base: 'letter' }, { kind: 'blocks' }, { revision: 0 }, { revision: '1' }]) assert.equal((await send('PUT', `/maintenance/custom/${id}`, { name: 'Summer', look: startingLook('split'), picture: null, revision: 1, ...change })).status, 400, JSON.stringify(change));
  for (const [method, body] of [['GET'], ['PUT', { name: 'x', look: startingLook('split'), picture: null, revision: 1 }], ['DELETE']]) assert.deepEqual(await send(method, `/maintenance/custom/${randomUUID()}`, body), { status: 404, body: { error: 'This design no longer exists.' } });
  assert.equal((await send('GET', '/maintenance/custom')).body.designs.length, 1);
});

test('a name is used once, whatever its capitals, and there are at most 50 designs', async () => {
  const summer = await add('Summer'), other = await add('Other'), taken = { status: 409, body: { error: 'You already have a design with this name.', fields: { name: 'You already have a design with this name.' } } };
  assert.deepEqual(await send('POST', '/maintenance/custom', blocks('SUMMER')), taken);
  assert.deepEqual(await send('PUT', `/maintenance/custom/${other.id}`, { name: 'summer', look: other.look, picture: null, revision: 1 }), taken);
  assert.equal((await send('PUT', `/maintenance/custom/${summer.id}`, { name: 'SUMMER', look: summer.look, picture: null, revision: 1 })).status, 200);
  const insert = db.prepare("INSERT INTO maintenance_custom(id,name,kind,base,look,created_at,updated_at) VALUES(?,?,'blocks','split',?,?,?)");
  for (let number = 3; number <= 50; number++) insert.run(randomUUID(), 'Design ' + number, JSON.stringify(startingLook('split')), at(), at());
  assert.deepEqual(await send('POST', '/maintenance/custom', blocks('One more')), { status: 409, body: { error: 'You have 50 designs. Delete one first.' } });
  await send('DELETE', `/maintenance/custom/${other.id}`); assert.equal((await send('POST', '/maintenance/custom', blocks('One more'))).status, 201);
});

test('two people changing one design never overwrite each other', async () => {
  const { id, look } = await add('Summer'), change = (name, revision) => ({ name, look, picture: null, revision });
  assert.equal((await send('PUT', `/maintenance/custom/${id}`, change('First', 1))).status, 200);
  assert.deepEqual(await as(operator)('PUT', `/maintenance/custom/${id}`, change('Second', 1)), { status: 409, body: { error: 'This design was changed by someone else. Reload it, or save yours as a copy.', code: 'DESIGN_CHANGED' } });
  assert.equal((await send('GET', `/maintenance/custom/${id}`)).body.design.name, 'First');
});

test('an app shows its own look with its own words, and changing the look marks every app that uses it', async () => {
  const { clientId, own, ofClient, plain } = threeApps(), all = [own, ofClient, plain], { id, look } = await add('Summer', { base: 'letter' });
  saveDesign({ scope: 'client', target: clientId }, design({ businessName: 'Client', custom: id }), 'person'); saveDesign({ scope: 'app', target: own.siteId }, design({ businessName: 'Own', custom: id, template: 'bold' }), 'person');
  assert.equal(designFor(own.siteId).design.template, 'letter', 'the design it started from');
  const { usedBy } = (await send('GET', `/maintenance/custom/${id}`)).body.design, sorted = list => list.toSorted((a, b) => (a.id ?? a).localeCompare(b.id ?? b));
  assert.deepEqual([sorted(usedBy.scopes), sorted(usedBy.apps)], [sorted([{ scope: 'client', id: clientId }, { scope: 'app', id: own.siteId }]), sorted([own.siteId, ofClient.siteId])]);
  assert.ok((await text(own.siteId)).includes('<body class="own">') && (await text(own.siteId)).includes('>Own<') && (await text(ofClient.siteId)).includes('>Client<')); assert.ok(!(await text(plain.siteId)).includes('<body class="own">'));
  await send('POST', '/maintenance/publish', {}); await settle(); assert.deepEqual(await statuses(...all), ['ready', 'ready', 'ready']);
  await send('PUT', `/maintenance/custom/${id}`, { name: 'New name', look, picture: null, revision: 1 }); assert.deepEqual(await statuses(...all), ['ready', 'ready', 'ready'], 'a new name changes no page');
  await send('PUT', `/maintenance/custom/${id}`, { name: 'New name', look: { ...look, corners: 'square' }, picture: null, revision: 2 }); assert.deepEqual(await statuses(...all), ['old_design', 'old_design', 'ready']);
  wait(1); await send('POST', '/maintenance/publish', {}); await settle(); assert.deepEqual(await statuses(...all), ['ready', 'ready', 'ready']); assert.equal(own.host.page, (await currentPage(own.siteId)).sha256);
});

test('deleting a design in use returns every user of it to the design it started from, with the words kept', async () => {
  const { clientId, own, ofClient, plain } = threeApps(), all = [own, ofClient, plain], { id } = await add('Summer', { base: 'terminal' }), other = await add('Other');
  saveDesign({ scope: 'shared' }, design({ businessName: 'All', custom: id }), 'person'); saveDesign({ scope: 'client', target: clientId }, design({ businessName: 'Client', custom: id }), 'person'); saveDesign({ scope: 'app', target: own.siteId }, design({ businessName: 'Own', custom: other.id }), 'person');
  await send('POST', '/maintenance/publish', {}); await settle();
  assert.deepEqual(await send('DELETE', `/maintenance/custom/${id}`), { status: 200, body: { removed: true, scopes: 2 } });
  assert.deepEqual(designFor(plain.siteId).design, design({ businessName: 'All', template: 'terminal' })); assert.deepEqual(designFor(ofClient.siteId).design, design({ businessName: 'Client', template: 'terminal' })); assert.equal(designFor(own.siteId).design.custom, other.id);
  assert.ok((await text(plain.siteId)).includes('<body class="terminal">')); assert.deepEqual(await statuses(...all), ['ready', 'old_design', 'old_design']);
  assert.deepEqual(audits('maintenance.custom_removed'), [{ target: id, detail: { scopes: 2 } }]);
});

test('a design that cannot be saved or removed as a whole changes nothing', async t => {
  t.mock.method(console, 'error', () => {});
  const { own } = threeApps(), { id } = await add('Summer', { base: 'terminal' }); saveDesign({ scope: 'app', target: own.siteId }, design({ custom: id }), 'person');
  db.exec("CREATE TRIGGER fixture_custom BEFORE DELETE ON maintenance_custom BEGIN SELECT RAISE(ABORT,'fixture'); END");
  try { assert.equal((await send('DELETE', `/maintenance/custom/${id}`)).status, 500); } finally { db.exec('DROP TRIGGER fixture_custom'); }
  assert.equal(designFor(own.siteId).design.custom, id);
});

test('a scope can only use a design that exists, and the old settings form keeps the look until its layout is changed', async () => {
  const { own } = threeApps(), route = `/maintenance/designs/app/${own.siteId}`, { id } = await add('Summer', { base: 'status' });
  for (const custom of [randomUUID(), 'x', 5]) assert.deepEqual(await send('PUT', route, design({ custom })), { status: 400, body: { error: 'Choose a design again.', fields: { custom: 'Choose a design again.' } } });
  assert.deepEqual((await send('PUT', route, design({ custom: id }))).body.design, design({ custom: id, template: 'status' }));
  assert.equal((await send('PUT', route, design())).body.design.custom, null);
  saveDesign({ scope: 'shared' }, design({ custom: id }), 'person');
  const shown = (await send('GET', '/state')).body.maintenance;
  await send('PATCH', '/maintenance', { ...shown, title: 'New words' }); assert.deepEqual([designFor(threeApps().plain.siteId).design.custom, designFor(own.siteId).design.custom], [id, null]);
  await send('PATCH', '/maintenance', { ...shown, layout: 'editorial' }); assert.deepEqual([designFor(threeApps().plain.siteId).design.custom, designFor(threeApps().plain.siteId).design.template], [null, 'centered']);
});

test('after a rollback version 3.0.11 finds its fields, and a save there drops the look and keeps the words', async () => {
  const { id } = await add('Summer', { base: 'centered' }), stored = JSON.parse(JSON.stringify(storedMaintenance(design({ custom: id, template: 'centered' }))));
  assert.deepEqual([stored.layout, stored.theme, stored.typeScale, stored.title], ['editorial', 'light', 'balanced', maintenanceDefaults.title]);
  const { v2: _v2, ...savedThere } = stored; db.prepare("INSERT INTO settings VALUES('maintenance',?)").run(JSON.stringify(savedThere));
  const { design: after } = designFor(threeApps().plain.siteId); assert.deepEqual([after.custom, after.template, after.title], [null, 'centered', maintenanceDefaults.title]);
});

test('a missing or damaged design never blocks an app: visitors get the design it started from', async t => {
  const said = t.mock.method(console, 'error', () => {}), { own } = threeApps(), { id } = await add('Summer', { base: 'letter' });
  saveDesign({ scope: 'app', target: own.siteId }, design({ custom: id }), 'person');
  for (const damage of [`UPDATE maintenance_custom SET look='{broken'`, `UPDATE maintenance_custom SET look='{"layout":"x}</style>"}'`, `UPDATE maintenance_custom SET kind='html',look='<b>'`]) {
    db.exec(damage); assert.ok((await text(own.siteId)).includes('<body class="letter">'), damage); assert.equal((await send('GET', '/maintenance/custom')).body.designs[0].look, null);
  }
  db.exec('DELETE FROM maintenance_custom'); assert.ok((await text(own.siteId)).includes('<body class="letter">'));
  assert.deepEqual([...new Set(said.mock.calls.map(call => call.arguments.join(' ')))].sort(), ['MAINTENANCE_CUSTOM_MISSING', 'MAINTENANCE_CUSTOM_UNREADABLE']);
});

test('a picture is cleaned like a logo, may be wider, and is in the page itself', async () => {
  const { own } = threeApps(), upload = await send('POST', '/maintenance/pictures', Buffer.concat([webp(1920, 1080), Buffer.from('<script>')])), { picture } = upload.body;
  assert.equal(upload.status, 201); assert.deepEqual(upload.body, { picture, type: 'image/webp', width: 1920, height: 1080, size: 40 }); assert.deepEqual(audits('maintenance.picture_added'), [{ target: null, detail: { type: 'image/webp', size: 40 } }]);
  assert.deepEqual(await send('POST', '/maintenance/pictures', webp(1921)), { status: 400, body: { error: 'The picture must be between 16 and 1920 pixels on each side.' } }); assert.deepEqual(await send('POST', '/maintenance/pictures', Buffer.alloc(102_401)), { status: 413, body: { error: 'The picture is larger than 100 KB.' } });
  assert.deepEqual(await send('POST', '/maintenance/logos', webp(1201)), { status: 400, body: { error: 'The logo must be between 16 and 1200 pixels on each side.' } }); assert.equal((await send('POST', '/maintenance/pictures', Buffer.from('<svg/>'))).status, 400);
  const { id } = await add('Photo', { look: PICTURE_LOOK, picture }); saveDesign({ scope: 'app', target: own.siteId }, design({ custom: id }), 'person');
  const page = await text(own.siteId); assert.ok(page.includes(`url('data:image/webp;base64,`) && !page.includes('/api/') && !page.includes(picture));
});

test('a picture in use stays, a replaced one goes a day later, and a deleted design frees its picture', async () => {
  const start = Date.now(), stored = () => db.prepare('SELECT sha256 FROM maintenance_logos').all().map(row => row.sha256).sort(), later = "UPDATE maintenance_logos SET created_at='2026-01-01T00:00:00.000Z'";
  const [first, second] = [webp(20), webp(30)].map(file => addPicture(file, 'person', start).picture), { id } = await add('Photo', { look: PICTURE_LOOK, picture: first });
  db.exec(later); const third = addPicture(webp(40), 'person', start + LOGO_KEEP_MS + 1).picture; assert.deepEqual(stored(), [first, third].sort());
  assert.equal((await send('PUT', `/maintenance/custom/${id}`, { name: 'Photo', look: PICTURE_LOOK, picture: second, revision: 1 })).status, 400);
  assert.equal((await send('PUT', `/maintenance/custom/${id}`, { name: 'Photo', look: PICTURE_LOOK, picture: third, revision: 1 })).status, 200); assert.deepEqual(stored(), [first, third].sort(), 'the old picture stays for a day');
  db.exec(later); await send('DELETE', `/maintenance/custom/${id}`); assert.deepEqual(stored(), [third], 'so does the picture of a deleted design');
  db.exec(later); addLogo(webp(50), 'person'); assert.equal(stored().length, 1);
});

test('the largest page fits, and the program on the server takes more than DockNest ever sends', async () => {
  const { own } = threeApps(), logo = addLogo(webp(1200, 1200, 102_400), 'person').logo, { picture } = addPicture(webp(1920, 1920, 102_400), 'person');
  const words = { title: '"'.repeat(150), message: '"'.repeat(1000), businessName: '"'.repeat(80), mode: 'auto', logo, email: 'a'.repeat(60) + '@example.com', phone: '+1 555 0100', statusUrl: 'https://status.example.com/' + 'a'.repeat(200) };
  for (const base of MAINTENANCE_THEMES) {
    const { id } = await add(base, { base, look: { ...PICTURE_LOOK, ...startingLook(base), font: 'modern', background: PICTURE_LOOK.background }, picture });
    saveDesign({ scope: 'app', target: own.siteId }, design({ ...words, custom: id }), 'person'); const { length } = await maintenancePage(own.siteId); assert.ok(length > 256 * 1024 && length < PAGE_BYTES, `${base} ${length}`);
  }
  assert.equal(PAGE_BYTES, 409_600);
  const limits = await Promise.all([['maintenance', /MAINTENANCE_PAGE_LIMIT=(\d+)\*1024/], ['move', /len\(content\)>(\d+)\*1024:raise ValueError\('Maintenance asset/]].map(async ([name, limit]) => Number(limit.exec(await readFile(new URL(`../remote/helper/${name}.py`, import.meta.url), 'utf8'))[1]) * 1024));
  assert.deepEqual(limits, [524_288, 524_288]);
});

test('a self backup keeps your own designs and their pictures', async () => {
  db.exec("UPDATE servers SET private_key='';UPDATE users SET totp_secret=''");
  const { picture } = addPicture(webp(20), 'person'), { id } = await add('Photo', { look: PICTURE_LOOK, picture }), directory = join(process.env.DATA_DIR, 'kit-' + randomUUID()), output = directory + '.dkit', passphrase = randomBytes(32).toString('base64url');
  await exportRecoveryKit({ database: db, masterKey: process.env.MASTER_KEY_FILE, output, passphrase }); await restoreRecoveryKit({ input: output, directory, passphrase, ignoreUpdater: true });
  const restored = new DatabaseSync(join(directory, 'state.sqlite'));
  try { assert.deepEqual({ ...restored.prepare('SELECT c.id,c.look,length(l.bytes) AS size FROM maintenance_custom c JOIN maintenance_logos l ON l.sha256=c.picture_sha256').get() }, { id, look: JSON.stringify(PICTURE_LOOK), size: 40 }); } finally { restored.close(); }
});
