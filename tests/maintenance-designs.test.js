import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import files, { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateSync } from 'node:zlib';

const directory = await mkdtemp(join(tmpdir(), 'docknest-maintenance-designs-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const { transport } = await import('../src/engine.js');
const { addLogo, designFor, saveDesign, LOGO_KEEP_MS, LOGO_STORAGE_BYTES } = await import('../src/maintenance/designs.js');
const { maintenancePage, PAGE_BYTES } = await import('../src/maintenance/page.js');
const { exportRecoveryKit, restoreRecoveryKit } = await import('../src/recovery-kit.js');
const { maintenanceDefaults, MAINTENANCE_THEMES } = await import('../shared/maintenance-design.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`, at = new Date().toISOString();
test.after(async () => { await new Promise(resolve => listener.close(resolve)); db.close(); await rm(directory, { recursive: true, force: true }); });
test.beforeEach(() => {
  db.exec("DELETE FROM maintenance_designs; DELETE FROM maintenance_logos; DELETE FROM client_apps; DELETE FROM clients; DELETE FROM settings WHERE key='maintenance'; DELETE FROM rate_limits; DELETE FROM audit_events");
});

function user(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', seal('JBSWY3DPEHPK3PXP'), '[]', at, role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  const call = async (method, route, body, headers = {}) => {
    const raw = Buffer.isBuffer(body), response = await fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': raw ? 'image/png' : 'application/json', ...headers }, ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }) });
    const bytes = Buffer.from(await response.arrayBuffer()); let json = null; try { json = JSON.parse(bytes); } catch { json = null; }
    return { status: response.status, headers: response.headers, body: json, bytes };
  };
  return Object.assign(call, { id: userId });
}
const admin = user('admin'), operator = user('operator');
db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('srv','Server','127.0.0.1',22,'root',?,?,?)").run(seal('unused'), 'a'.repeat(64), at);
const site = (name, config = { containers: [name] }) => { const siteId = randomUUID(); db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, 'srv', name, JSON.stringify(config), at); return siteId; };
const shop = site('shop'), wiki = site('wiki'), page = site('page', { kind: 'static', documentRoot: '/var/www/page' }), old = site('old');
db.prepare('INSERT INTO site_archives VALUES(?,?)').run(old, at);
const client = (name, ...sites) => { const clientId = randomUUID(); db.prepare('INSERT INTO clients(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(clientId, name, at, at); for (const siteId of sites) db.prepare('INSERT INTO client_apps VALUES(?,?)').run(clientId, siteId); return clientId; };
const design = (businessName, extra = {}) => ({ ...maintenanceDefaults, businessName, ...extra });
const audits = action => db.prepare('SELECT actor,target,detail FROM audit_events WHERE action=? ORDER BY created_at,rowid').all(action).map(row => ({ ...row, detail: JSON.parse(row.detail) }));
const chunk = (type, data = Buffer.alloc(0)) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out; };
const adler = bytes => { let one = 1, two = 0; for (const byte of bytes) { one = (one + byte) % 65521; two = (two + one) % 65521; } const out = Buffer.alloc(4); out.writeUInt16BE(two); out.writeUInt16BE(one, 2); return out; };
const stored = (rows, last) => { const head = Buffer.from([last ? 1 : 0, 0, 0, 0, 0]); head.writeUInt16LE(rows.length, 1); head.writeUInt16LE(65535 - rows.length, 3); return Buffer.concat([head, rows]); };
function png(size = 0) {
  const width = 64, height = size ? 510 : 64, header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), randomBytes(width * 3)])));
  const make = (empty, parts) => { const picture = []; for (let at = 0; at < rows.length; at += 60_000) picture.push(stored(rows.subarray(at, at + 60_000), at + 60_000 >= rows.length)); return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', Buffer.concat([Buffer.from([0x78, 0x01]), ...Array(empty).fill(stored(Buffer.alloc(0), false)), ...picture, adler(rows)])), ...Array(parts).fill(chunk('IDAT')), chunk('IEND')]); };
  if (!size) return make(0, 0);
  const missing = size - make(0, 0).length, parts = [0, 1, 2, 3, 4].find(count => (missing - count * 12) % 5 === 0);
  return make((missing - parts * 12) / 5, parts);
}
const shownFor = async siteId => { const html = (await maintenancePage(siteId)).toString(); return html.match(/<span class="name"[^>]*>(.*?)<\/span>/)?.[1] ?? null; };

test('an app shows its own design, then the design of its client, then the shared one', async () => {
  saveDesign({ scope: 'shared' }, design('Shared'), admin.id);
  assert.deepEqual([designFor(shop).source, await shownFor(shop)], ['shared', 'Shared']);
  const harbor = client('Harbor', shop);
  assert.equal(await shownFor(shop), 'Shared', 'a client without a design changes nothing');
  saveDesign({ scope: 'client', target: harbor }, design('Harbor'), admin.id);
  assert.deepEqual([designFor(shop).source, designFor(shop).clientId, await shownFor(shop), await shownFor(wiki)], ['client', harbor, 'Harbor', 'Shared']);
  saveDesign({ scope: 'app', target: shop }, design('Only the shop'), admin.id);
  assert.deepEqual([designFor(shop).source, designFor(shop).clientId, await shownFor(shop)], ['app', null, 'Only the shop']);
  assert.equal((await operator('DELETE', `/maintenance/designs/app/${shop}`)).status, 200); assert.equal(await shownFor(shop), 'Harbor');
  assert.equal((await operator('DELETE', `/maintenance/designs/client/${harbor}`)).status, 200); assert.equal(await shownFor(shop), 'Shared');
});

test('an app of several clients never shows one client to the visitors of another', async () => {
  saveDesign({ scope: 'shared' }, design('Shared'), admin.id);
  const first = client('First', shop), second = client('Second', shop, wiki), save = (target, value) => saveDesign({ scope: 'client', target }, value, admin.id);
  const expect = async (name, source, differ, label) => assert.deepEqual([await shownFor(shop), designFor(shop).source, designFor(shop).clientsDiffer], [name, source, differ], label);
  await expect('Shared', 'shared', false, 'none has a design');
  save(first, design('First')); await expect('Shared', 'shared', true, 'only one has a design');
  save(second, design('Second')); await expect('Shared', 'shared', true, 'two different designs');
  save(second, design('First', { phone: '+1 555 0100' })); await expect('Shared', 'shared', true, 'one field differs');
  save(second, design('First')); await expect('First', 'client', false, 'the same design');
  save(first, design('Shared')); save(second, design('Shared')); await expect('Shared', 'client', false, 'both equal to the shared one');
  save(first, design('First')); save(second, design('Second'));
  assert.equal(await shownFor(wiki), 'Second', 'an app of one client is not affected');
  db.prepare('DELETE FROM client_apps WHERE client_id=? AND site_id=?').run(second, shop); await expect('First', 'client', false, 'one client left');
  db.prepare('INSERT INTO client_apps VALUES(?,?)').run(second, shop);
  assert.equal((await admin('DELETE', '/clients/' + first)).status, 200); await expect('Second', 'client', false, 'the removed client is gone with its design');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM maintenance_designs').get().n, 1);
  const third = client('Third', shop); await expect('Shared', 'shared', true, 'a new client without a design');
  save(third, design('Second', { logo: null, title: 'Other words' })); await expect('Shared', 'shared', true, 'the same brand with other words');
  saveDesign({ scope: 'app', target: shop }, design('The shop'), admin.id); await expect('The shop', 'app', false, 'its own design decides');
});

test('two clients with the same words but different logos are different', async () => {
  const [one, two] = [png(), png()].map(file => addLogo(file, admin.id).logo), first = client('First', shop), second = client('Second', shop);
  saveDesign({ scope: 'client', target: first }, design('', { logo: one }), admin.id); saveDesign({ scope: 'client', target: second }, design('', { logo: two }), admin.id);
  assert.deepEqual([designFor(shop).source, designFor(shop).clientsDiffer], ['shared', true]); assert.ok(!(await maintenancePage(shop)).includes('<img'));
  saveDesign({ scope: 'client', target: second }, design('', { logo: one }), admin.id); assert.equal(designFor(shop).design.logo, one);
});

test('a design that cannot be read is not used and never replaced by the design of another client', async t => {
  const log = t.mock.method(console, 'error', () => {}), first = client('First', shop), second = client('Second', shop);
  saveDesign({ scope: 'shared' }, design('Shared'), admin.id);
  for (const target of [first, second]) saveDesign({ scope: 'client', target }, design('Same'), admin.id);
  db.prepare("UPDATE maintenance_designs SET design='{broken' WHERE client_id=?").run(second);
  assert.equal(await shownFor(shop), 'Shared');
  assert.deepEqual((await admin('GET', '/maintenance/designs')).body.own.map(item => item.id), [first]);
  db.prepare("UPDATE settings SET value='{broken' WHERE key='maintenance'").run();
  assert.equal(await shownFor(shop), null); assert.equal((await admin('GET', '/state')).status, 200);
  assert.ok(log.mock.calls.every(call => /^MAINTENANCE_[A-Z_]+$/.test(call.arguments.join(' '))), 'the log names the problem, not the content');
});

test('both roles can read and save designs, and nothing works without a session or from another origin', async () => {
  for (const person of [admin, operator]) {
    assert.equal((await person('GET', '/maintenance/designs')).status, 200);
    const saved = await person('PUT', `/maintenance/designs/app/${shop}`, design('Shop ' + person.id.slice(0, 4))); assert.equal(saved.status, 200); assert.deepEqual(saved.body.design, design('Shop ' + person.id.slice(0, 4)));
    assert.equal(audits('maintenance.design').at(-1).actor, person.id);
    assert.equal((await person('POST', '/maintenance/logos', png())).status, 201);
  }
  const { logo } = addLogo(png(), admin.id);
  for (const [method, route] of [['GET', '/designs'], ['PUT', '/designs/shared'], ['PUT', `/designs/app/${shop}`], ['DELETE', `/designs/app/${shop}`], ['POST', '/logos'], ['GET', '/logos/' + logo], ['PATCH', '']]) {
    const response = await fetch(base + '/maintenance' + route, { method, headers: { Origin: process.env.APP_ORIGIN, 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) });
    assert.equal(response.status, 401, method + ' ' + route); await response.arrayBuffer();
  }
  assert.equal((await admin('PUT', '/maintenance/designs/shared', design('x'), { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await admin('PUT', '/maintenance/designs/shared', design('x'), { 'x-csrf-token': 'wrong' })).status, 403);
  assert.equal((await admin('POST', '/maintenance/logos', png(), { 'x-csrf-token': 'wrong' })).status, 403);
  assert.equal(designFor(wiki).design.businessName, '');
});

test('the list names each design and which one every app uses', async () => {
  const harbor = client('Harbor', shop, wiki, old);
  saveDesign({ scope: 'client', target: harbor }, design('Harbor'), admin.id); saveDesign({ scope: 'app', target: wiki }, design('Wiki'), admin.id);
  const { body } = await operator('GET', '/maintenance/designs');
  assert.deepEqual(body.shared, maintenanceDefaults);
  assert.deepEqual(body.own.map(({ scope, id, design: value }) => [scope, id, value.businessName]).sort(), [['app', wiki, 'Wiki'], ['client', harbor, 'Harbor']]);
  assert.deepEqual(body.apps.sort((a, b) => a.source.localeCompare(b.source)), [{ id: wiki, source: 'app', clientId: null, clientsDiffer: false }, { id: shop, source: 'client', clientId: harbor, clientsDiffer: false }], 'no static site and no removed app');
});

test('unknown, removed and static targets are refused with a plain sentence', async () => {
  const put = (route, body = design('x')) => admin('PUT', '/maintenance/designs/' + route, body);
  for (const [route, status, error] of [[`app/${randomUUID()}`, 404, 'App not found.'], [`app/${old}`, 404, 'App not found.'], [`client/${randomUUID()}`, 404, 'Client not found.'], [`client/${shop}`, 404, 'Client not found.'], [`app/${page}`, 400, 'Static sites have no maintenance page.'], ["app/'%20OR%201=1", 404, 'App not found.']]) {
    const answer = await put(route); assert.deepEqual([answer.status, answer.body.error], [status, error], route);
  }
  assert.equal((await put('server/srv')).status, 404); assert.equal((await put('shared/x')).status, 404); assert.equal((await admin('DELETE', '/maintenance/designs/shared')).status, 404);
  const none = await admin('DELETE', `/maintenance/designs/app/${shop}`); assert.deepEqual([none.status, none.body.error], [404, 'This has no design of its own.']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM maintenance_designs').get().n, 0);
});

test('one complete design is needed, and each wrong field is named without repeating its value', async () => {
  const put = body => admin('PUT', '/maintenance/designs/shared', body), before = JSON.stringify(designFor(wiki));
  for (const field of Object.keys(maintenanceDefaults)) { const { [field]: _left, ...rest } = maintenanceDefaults, answer = await put(rest); assert.equal(answer.status, 400, field); assert.deepEqual(Object.keys(answer.body.fields), [field]); }
  for (const body of [{ ...maintenanceDefaults, extra: 1 }, { ...maintenanceDefaults, layout: 'studio' }, [], {}]) assert.equal((await put(body)).status, 400);
  const wrong = { title: [' ', 'x'.repeat(151), 5, null, '\u200b'], message: ['', 'x'.repeat(1001), Array(21).fill('x').join('\n')], color: ['red', '#12345', '#12345G', 'url(x)'], template: ['studio', '__proto__', ''], custom: ['x', '', 'A1B2C3D4-0000-4000-8000-000000000000', 'a1b2c3d4-0000-4000-8000-000000000000'], mode: ['system'], typeScale: ['huge'], businessName: ['x'.repeat(81)], logo: ['x', 'A'.repeat(64), '../x', '', 'b'.repeat(64)], logoPlate: ['none'], email: ['secret-address@localhost', 'a@example.com?bcc=b@example.com'], phone: ['#21#', '12'], statusUrl: ['http://status.example.com', 'javascript:alert(1)', 'https://user:pass@example.com', 'https://192.0.2.7/'] };
  for (const [field, values] of Object.entries(wrong)) for (const value of values) {
    const answer = await put({ ...maintenanceDefaults, [field]: value }), label = `${field} ${JSON.stringify(value)?.slice(0, 30)}`;
    assert.equal(answer.status, 400, label); assert.deepEqual(Object.keys(answer.body.fields), [field], label); assert.equal(answer.body.error, answer.body.fields[field]);
    if (typeof value === 'string' && value.length > 8) assert.ok(!answer.bytes.toString().includes(value), label);
  }
  assert.deepEqual((await put({ ...maintenanceDefaults, email: 'x', phone: 'x', statusUrl: 'x', message: 'a\n'.repeat(20) + 'b' })).body.fields, { message: 'Use at most 20 lines.', email: 'Enter an email address, like info@example.com.', phone: 'Enter a phone number with 3 to 15 digits.', statusUrl: 'Enter a public address that starts with https://.' });
  assert.equal(JSON.stringify(designFor(wiki)), before); assert.equal(audits('maintenance.design').length, 0);
  const longest = await put({ ...maintenanceDefaults, title: 'x'.repeat(150), message: 'x'.repeat(1000), businessName: 'x'.repeat(80), color: '#abcdef' }); assert.equal(longest.status, 200); assert.equal(longest.body.design.color, '#ABCDEF');
});

test('every refused field has a fixed sentence, never the text of the validator', async () => {
  const sentences = { title: ['Use 1 to 150 characters.'], message: ['Use 1 to 1000 characters.', 'Use at most 20 lines.'], color: ['Choose a color.'], template: ['Choose a theme.'], custom: ['Choose a design again.'], mode: ['Choose Light, Dark or Match device.'], typeScale: ['Choose a heading style.'], businessName: ['Use at most 80 characters.'], logo: ['Add the logo again.'], logoPlate: ['Choose a background for the logo.'], email: ['Enter an email address, like info@example.com.'], phone: ['Enter a phone number with 3 to 15 digits.'], statusUrl: ['Enter a public address that starts with https://.'] };
  assert.deepEqual(Object.keys(sentences), Object.keys(maintenanceDefaults));
  for (const [field, allowed] of Object.entries(sentences)) for (const value of [undefined, 5, true, [], {}, { toString: 'x' }, 'x'.repeat(5000), ...(['logo', 'custom'].includes(field) ? [] : [null])]) {
    db.exec('DELETE FROM rate_limits'); const answer = await admin('PUT', '/maintenance/designs/shared', { ...maintenanceDefaults, [field]: value });
    assert.equal(answer.status, 400); assert.deepEqual(Object.keys(answer.body.fields), [field]); assert.ok(allowed.includes(answer.body.error), `${field}: ${answer.body.error}`); assert.equal(answer.body.fields[field], answer.body.error);
  }
  for (const body of [{ ...maintenanceDefaults, extra: 1 }, [], 5]) assert.ok(['Send one complete design.', ...Object.values(sentences).flat()].includes((await admin('PUT', '/maintenance/designs/shared', body)).body.error) || typeof body === 'number');
});

test('a damaged shared design never blocks the app', async () => {
  for (const value of ['["x"]', '5', 'null', '{"title":["x"],"color":["#123456"],"layout":{"toString":"x"},"v2":{"logo":["' + 'a'.repeat(64) + '"],"email":{"toString":"x"}}}', JSON.stringify({ v2: { color: '#123456', businessName: { toString: 1 }, statusUrl: ['https://status.example.com'] } })]) {
    db.prepare("INSERT INTO settings VALUES('maintenance',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(value);
    const state = await admin('GET', '/state'); assert.equal(state.status, 200, value); assert.equal(state.body.maintenance.title, maintenanceDefaults.title); assert.equal(state.body.maintenance.color, maintenanceDefaults.color);
    assert.deepEqual((await admin('GET', '/maintenance/designs')).body.shared, maintenanceDefaults); assert.ok((await maintenancePage(shop)).includes('dbm-maintenance-v1'));
  }
});

test('an error of the database never reaches the user as it is', async t => {
  const log = t.mock.method(console, 'error', () => {});
  db.exec("CREATE TRIGGER fixture_logo BEFORE INSERT ON maintenance_logos BEGIN SELECT RAISE(ABORT,'fixture internal text'); END; CREATE TRIGGER fixture_design BEFORE INSERT ON maintenance_designs BEGIN SELECT RAISE(ABORT,'CHECK constraint failed: fixture'); END");
  try {
    for (const answer of [await admin('POST', '/maintenance/logos', png()), await admin('PUT', `/maintenance/designs/app/${shop}?note=private`, design('x'))]) assert.deepEqual([answer.status, answer.body], [500, { error: 'DockNest could not use its database. Try again. If it happens again, check the free disk space.' }]);
  const logged = log.mock.calls.map(call => call.arguments);
  assert.deepEqual(logged.map(line => line.slice(0, 4)), [['DATABASE_ERROR', 1811, 'POST', '/logos'], ['DATABASE_ERROR', 1811, 'PUT', '/designs/app/:id']], 'the log names the route, never an id or a value');
  for (const line of logged) { assert.equal(line.length, 5); assert.match(line[4], /^src\/maintenance\/designs\.js:\d+$/, 'and the place in the code'); }
  } finally { db.exec('DROP TRIGGER fixture_logo; DROP TRIGGER fixture_design'); }
  assert.equal((await admin('POST', '/maintenance/logos', png())).status, 201);
});

test('the audit names the fields that changed and never their values', async () => {
  const secret = { businessName: 'Harbor Lane', email: 'person@example.com', phone: '+1 555 0100', statusUrl: 'https://status.example.com/private-path', title: 'Private words' };
  assert.equal((await operator('PUT', `/maintenance/designs/app/${shop}`, { ...maintenanceDefaults, ...secret })).status, 200);
  assert.equal((await operator('PUT', `/maintenance/designs/app/${shop}`, { ...maintenanceDefaults, ...secret, mode: 'dark' })).status, 200);
  assert.equal((await operator('PUT', `/maintenance/designs/app/${shop}`, { ...maintenanceDefaults, email: 'wrong@@example.com' })).status, 400);
  assert.equal((await operator('DELETE', `/maintenance/designs/app/${shop}`)).status, 200);
  assert.deepEqual(audits('maintenance.design').at(-1), { actor: operator.id, target: shop, detail: { scope: 'app', fields: ['mode'] } });
  assert.deepEqual(audits('maintenance.design_removed'), [{ actor: operator.id, target: shop, detail: { scope: 'app' } }]);
  const all = JSON.stringify(db.prepare('SELECT * FROM audit_events').all()); for (const value of Object.values(secret)) assert.ok(!all.includes(value), value); assert.ok(!all.includes('wrong@@'));
});

test('the state still carries the design in the shape of earlier releases', async () => {
  const { logo } = addLogo(png(), admin.id);
  saveDesign({ scope: 'shared' }, design('Harbor', { logo, template: 'business' }), admin.id);
  const { title, message, color } = designFor(wiki).design;
  assert.deepEqual((await admin('GET', '/state')).body.maintenance, { title, message, color, layout: 'compact', theme: 'light', typeScale: 'balanced' });
});

test('a logo is cleaned, stored once and served as a picture that can run nothing', async () => {
  const file = png(), upload = await operator('POST', '/maintenance/logos', Buffer.concat([file, Buffer.from('<script>evil()</script>')]), { 'Content-Type': 'text/html', 'Content-Disposition': 'attachment; filename="../../x.svg"' });
  assert.equal(upload.status, 201); assert.deepEqual(upload.body, { logo: upload.body.logo, type: 'image/png', width: 64, height: 64, size: file.length }); assert.match(upload.body.logo, /^[0-9a-f]{64}$/);
  assert.equal((await admin('POST', '/maintenance/logos', file)).body.logo, upload.body.logo); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM maintenance_logos').get().n, 1);
  assert.deepEqual(audits('maintenance.logo_added'), [{ actor: operator.id, target: null, detail: { type: 'image/png', size: file.length } }]);
  const served = await operator('GET', '/maintenance/logos/' + upload.body.logo);
  assert.deepEqual(served.bytes, file); assert.equal(served.status, 200);
  assert.deepEqual(['content-type', 'x-content-type-options', 'content-security-policy', 'content-disposition', 'cross-origin-resource-policy', 'cache-control'].map(name => served.headers.get(name)), ['image/png', 'nosniff', "default-src 'none'; sandbox", 'inline; filename="logo.png"', 'same-origin', 'no-store']);
  for (const wrong of ['b'.repeat(64), upload.body.logo.toUpperCase().replace(/^\d*$/, 'x'), upload.body.logo.slice(1), '..%2f..%2fstate', upload.body.logo + '%00']) { const answer = await admin('GET', '/maintenance/logos/' + wrong); assert.equal(answer.status, 404, wrong); }
});

test('refused uploads: type, size at the exact limit, compressed bodies, and too many', async () => {
  const post = (body, headers) => admin('POST', '/maintenance/logos', body, headers);
  for (const body of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('GIF89a'), Buffer.alloc(0)]) { const answer = await post(body); assert.deepEqual([answer.status, answer.body.error], [400, 'Use a PNG, JPEG or WebP picture.']); }
  const exact = png(102_400); assert.equal(exact.length, 102_400); assert.equal((await post(exact)).status, 201);
  const larger = await post(Buffer.concat([exact, Buffer.alloc(1)])); assert.deepEqual([larger.status, larger.body.error], [413, 'The logo is larger than 100 KB.']);
  assert.equal((await post(deflateSync(png()), { 'Content-Encoding': 'deflate' })).status, 400);
  assert.equal((await post({ logo: 'text' })).status, 400);
  for (let count = 0; count < 13; count++) assert.equal((await post(Buffer.from('x'))).status, 400);
  const limited = await post(png()); assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal((await operator('POST', '/maintenance/logos', png())).status, 201, 'the limit is per person');
});

test('unused logos go after 24 hours, used ones stay, and all together stay under 5 MB', async () => {
  const start = Date.now(), logos = () => db.prepare('SELECT sha256 FROM maintenance_logos').all().map(row => row.sha256).sort();
  const [shared, both, unused] = [png(), png(), png()].map(file => addLogo(file, admin.id, start).logo), harbor = client('Harbor', wiki);
  saveDesign({ scope: 'shared' }, design('', { logo: shared }), admin.id);
  saveDesign({ scope: 'app', target: shop }, design('', { logo: both }), admin.id); saveDesign({ scope: 'client', target: harbor }, design('', { logo: both }), admin.id);
  const next = addLogo(png(), admin.id, start + LOGO_KEEP_MS - 1000).logo; assert.deepEqual(logos(), [shared, both, unused, next].sort());
  const last = addLogo(png(), admin.id, start + LOGO_KEEP_MS + 1000).logo; assert.deepEqual(logos(), [shared, both, next, last].sort());
  db.prepare("UPDATE maintenance_logos SET created_at='2026-01-01T00:00:00.000Z'").run();
  await admin('DELETE', `/maintenance/designs/app/${shop}`); assert.ok(logos().includes(both), 'the client still uses it');
  await admin('DELETE', `/maintenance/designs/client/${harbor}`); assert.deepEqual(logos(), [shared, both].sort(), 'a logo taken off a design stays for another day');
  assert.equal((await admin('PUT', `/maintenance/designs/app/${shop}`, design('', { logo: unused }))).body.fields.logo, 'Add the logo again.');
  const insert = db.prepare("INSERT INTO maintenance_logos VALUES(?,'image/png',16,16,?,?)"), room = LOGO_STORAGE_BYTES - db.prepare('SELECT SUM(length(bytes)) AS n FROM maintenance_logos').get().n, file = png();
  for (let left = room - file.length + 1; left > 0; left -= 102_400) insert.run(randomBytes(32).toString('hex'), Buffer.alloc(Math.min(left, 102_400)), new Date().toISOString());
  const full = await admin('POST', '/maintenance/logos', file); assert.deepEqual([full.status, full.body.error], [409, 'Logo storage is full (5 MB). Use smaller logos or remove one.']);
  db.prepare('DELETE FROM maintenance_logos WHERE rowid=(SELECT MAX(rowid) FROM maintenance_logos)').run(); assert.equal((await admin('POST', '/maintenance/logos', file)).status, 201);
});

test('the design of a removed app goes with the next change and frees its logo', async () => {
  const gone = site('gone'), { logo } = addLogo(png(), admin.id);
  saveDesign({ scope: 'app', target: gone }, design('', { logo }), admin.id);
  db.prepare('INSERT INTO site_archives VALUES(?,?)').run(gone, at); db.prepare("UPDATE maintenance_logos SET created_at='2026-01-01T00:00:00.000Z'").run();
  assert.equal((await admin('GET', '/maintenance/designs')).body.own.length, 0);
  saveDesign({ scope: 'shared' }, design('Next'), admin.id);
  assert.equal(db.prepare('SELECT (SELECT COUNT(*) FROM maintenance_designs)+(SELECT COUNT(*) FROM maintenance_logos) AS n').get().n, 0);
});

test('the page of an app holds its logo and font, stays under the limit, and is what publishing sends', async t => {
  const upload = await admin('POST', '/maintenance/logos', png(102_400)), { logo } = upload.body, sent = [];
  t.mock.method(transport, 'remote', async (_server, request) => { sent.push(request); return { deployed: true }; });
  const full = { ...maintenanceDefaults, logo, title: '"'.repeat(150), message: '"'.repeat(1000), businessName: '"'.repeat(80), mode: 'auto', email: 'a'.repeat(60) + ('@' + 'b'.repeat(60)) + ('.' + 'c'.repeat(60)) + ('.' + 'd'.repeat(60)) + '.com', phone: '+1 555 0100', statusUrl: 'https://status.example.com/' + 'a'.repeat(200) };
  for (const template of MAINTENANCE_THEMES) {
    assert.equal((await admin('PUT', `/maintenance/designs/app/${shop}`, { ...full, template })).status, 200);
    const bytes = await maintenancePage(shop); assert.ok(bytes.length < PAGE_BYTES, `${template} ${bytes.length}`); assert.ok(bytes.includes('src="data:image/png;base64,') && bytes.includes("url('data:font/woff2;base64,") !== ['letter', 'terminal'].includes(template) && !bytes.includes('/api/') && !bytes.includes('/fonts/'));
  }
  assert.equal((await admin('POST', `/sites/${shop}/maintenance/setup`, {})).status, 200); assert.equal((await admin('POST', `/sites/${wiki}/maintenance/setup`, {})).status, 200);
  const published = sent.filter(request => request.operation === 'deploy-maintenance');
  assert.deepEqual(sent.map(request => request.operation), ['deploy-maintenance', 'setup-maintenance', 'deploy-maintenance', 'setup-maintenance']);
  assert.deepEqual(Buffer.from(published[0].html, 'base64'), await maintenancePage(shop)); assert.deepEqual(Buffer.from(published[1].html, 'base64'), await maintenancePage(wiki)); assert.notEqual(published[0].html, published[1].html);
});

test('with nothing saved an app gets the new default page', async () => {
  assert.deepEqual(designFor(shop), { design: maintenanceDefaults, source: 'shared', clientId: null, clientsDiffer: false });
  assert.deepEqual(await maintenancePage(shop), await readFile(new URL('../remote/maintenance.html', import.meta.url)), 'the page in the helper folder is the same default');
});

test('a checkout that was never built makes the same page, and a missing font is still an error', async t => {
  const read = files.readFile, missing = Object.assign(new Error('missing'), { code: 'ENOENT' }), denied = Object.assign(new Error('denied'), { code: 'EACCES' }), without = (pattern, error = missing) => t.mock.method(files, 'readFile', async (path, ...rest) => { if (pattern.test(String(path))) throw error; return read(path, ...rest); });
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  without(/\/dist\/fonts\//); syncBuiltinESMExports();
  assert.deepEqual(await maintenancePage(shop), await read(new URL('../remote/maintenance.html', import.meta.url)));
  t.mock.restoreAll(); without(/\/fonts\//); syncBuiltinESMExports();
  await assert.rejects(maintenancePage(shop), missing);
  t.mock.restoreAll(); without(/\/dist\/fonts\//, denied); syncBuiltinESMExports();
  await assert.rejects(maintenancePage(shop), denied, 'only a missing file is read from public');
});

test('the ready-made page keeps its exact bytes in every checkout', async () => {
  assert.match(await readFile(new URL('../.gitattributes', import.meta.url), 'utf8'), /^remote\/maintenance\.html text eol=lf\r?$/m); assert.ok(!(await readFile(new URL('../remote/maintenance.html', import.meta.url))).includes('\r'));
});

test('a self backup keeps designs and logos', async () => {
  const { logo } = addLogo(png(), admin.id), harbor = client('Harbor', shop); saveDesign({ scope: 'client', target: harbor }, design('Harbor', { logo }), admin.id);
  const bytes = db.prepare('SELECT bytes FROM maintenance_logos').get().bytes, output = join(directory, 'kit.dkit'), passphrase = randomBytes(32).toString('base64url'), target = join(directory, 'restored');
  await exportRecoveryKit({ database: db, masterKey: process.env.MASTER_KEY_FILE, output, passphrase });
  await restoreRecoveryKit({ input: output, directory: target, passphrase, ignoreUpdater: true });
  const restored = new DatabaseSync(join(target, 'state.sqlite'));
  try { assert.deepEqual(restored.prepare('SELECT bytes FROM maintenance_logos').get().bytes, bytes); assert.deepEqual({ ...restored.prepare('SELECT client_id,logo_sha256 FROM maintenance_designs').get() }, { client_id: harbor, logo_sha256: logo }); } finally { restored.close(); }
});
