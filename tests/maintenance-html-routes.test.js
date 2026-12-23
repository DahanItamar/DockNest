import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { maintenanceFixture } from './maintenance-fixture.js';

const f = await maintenanceFixture();
const { app, db, addApp, settle, wait } = f;
const { maintenancePage, PAGE_BYTES } = await import('../src/maintenance/page.js');
const { addLogo, saveDesign, designFor } = await import('../src/maintenance/designs.js');
const { cleanPage } = await import('../src/maintenance/html.js');
const { maintenanceDefaults, MAINTENANCE_LIMITS } = await import('../shared/maintenance-design.js');
const { startingLook } = await import('../shared/maintenance-look.js');
const { HTML_MESSAGES } = await import('../shared/maintenance-html.js');
const { LOGO_LIMITS } = await import('../src/maintenance/logo.js');
const listener = await listenAllowed(app); test.after(() => listener.close());
const address = `http://127.0.0.1:${listener.address().port}/api/maintenance`, people = { admin: f.user('admin'), operator: f.user('operator') };
const as = headers => async (method, route, body) => { const response = await fetch(address + route, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }); return { status: response.status, body: await response.json() }; };
const admin = as(people.admin.headers), operator = as(people.operator.headers);
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out; };
const png = (side, depth = 8, extra = []) => { const header = Buffer.alloc(13); header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4); header[8] = depth; header[9] = 6; return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...extra, chunk('IDAT', deflateSync(Buffer.alloc(side * (1 + side * depth / 2)))), chunk('IEND', Buffer.alloc(0))]); };
const data = bytes => 'data:image/png;base64,' + bytes.toString('base64');
const raw = { css: 'p{color:red;background:url(https://bad.example.com/)}', body: [['h1', { onclick: 'x()' }, ['{{title}}']], ['p', {}, ['Winter']], ['script', {}, ['secretAttack()']]] };
const add = async (name, page = raw) => { const answer = await admin('POST', '/html', { name, base: 'letter', page }); assert.equal(answer.status, 201, JSON.stringify(answer.body)); return answer.body.design; };
const audits = action => db.prepare('SELECT detail FROM audit_events WHERE action=? ORDER BY created_at,rowid').all(action).map(row => JSON.parse(row.detail));
const stored = id => db.prepare('SELECT look FROM maintenance_custom WHERE id=?').get(id).look;
test.beforeEach(() => db.exec("DELETE FROM rate_limits;DELETE FROM audit_events;DELETE FROM maintenance_designs;DELETE FROM maintenance_custom;DELETE FROM maintenance_logos;DELETE FROM settings WHERE key='maintenance';DELETE FROM maintenance_state"));

test('checking a file answers the clean page and what was removed, and keeps nothing', async () => {
  const { status, body } = await admin('POST', '/html/check', raw);
  assert.equal(status, 200); assert.deepEqual(body, { page: { lang: '', dir: '', class: '', id: '', style: '', css: 'p{color:red}', body: [['h1', {}, ['{{title}}']], ['p', {}, ['Winter']]] }, removed: { handlers: 1, scripts: 1, styles: 1 }, placeholders: ['title'] });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM maintenance_custom').get().n, 0); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_events').get().n, 0);
});

test('only an administrator imports or replaces a page; others can use, rename and delete it', async () => {
  const design = await add('Winter'), change = { name: 'Winter', page: raw, revision: 1 };
  for (const [method, route, body] of [['POST', '/html/check', raw], ['POST', '/html', { name: 'x', base: 'split', page: raw }], ['PUT', '/html/' + design.id, change], ['POST', '/HTML/check/', raw]]) {
    assert.deepEqual(await operator(method, route, body), { status: 403, body: { error: 'Administrator access required.', code: 'ADMIN_REQUIRED' } }, route); assert.equal((await as({ Origin: process.env.APP_ORIGIN, 'Content-Type': 'application/json' })(method, route, body)).status, 401); assert.equal((await as({ ...people.admin.headers, 'x-csrf-token': 'x' })(method, route, body)).status, 403);
  }
  for (const body of [{ name: 'x', base: 'split', kind: 'html', look: raw, picture: null }, { name: 'x', base: 'split', kind: 'html', page: raw }]) for (const person of [admin, operator]) assert.equal((await person('POST', '/custom', body)).status, 400);
  for (const extra of [{ look: startingLook('split'), picture: null }, { page: raw }, { kind: 'blocks' }]) assert.equal((await operator('PUT', '/custom/' + design.id, { name: 'x', revision: 1, ...extra })).status, 400);
  const before = stored(design.id), renamed = await operator('PUT', '/custom/' + design.id, { name: 'Ice', revision: 1 }); assert.deepEqual([renamed.status, renamed.body.design.name, renamed.body.design.revision, stored(design.id)], [200, 'Ice', 2, before]);
  const blocks = (await admin('POST', '/custom', { name: 'Blocks', base: 'split', look: startingLook('split'), picture: null })).body.design; assert.equal((await admin('PUT', '/html/' + blocks.id, change)).status, 404); assert.equal((await operator('PUT', '/custom/' + blocks.id, { name: 'x', revision: 1 })).status, 400);
  assert.equal((await operator('DELETE', '/custom/' + design.id)).status, 200);
});

test('only the clean page is stored, shown and recorded', async () => {
  const design = await add('Winter'), one = (await operator('GET', '/custom/' + design.id)).body.design, list = (await operator('GET', '/custom')).body.designs;
  assert.deepEqual([one.kind, one.base, one.look, one.picture, one.page], ['html', 'letter', null, null, cleanPage(raw).page]); assert.equal(stored(design.id), JSON.stringify(one.page)); assert.deepEqual([list[0].kind, 'page' in list[0]], ['html', false]);
  const replaced = await admin('PUT', '/html/' + design.id, { name: 'Winter', page: { body: ['New', ['form', {}, []]] }, revision: 1 }); assert.deepEqual([replaced.status, replaced.body.removed, replaced.body.design.page.body, replaced.body.design.revision], [200, { forms: 1 }, ['New'], 2]);
  assert.deepEqual(await admin('PUT', '/html/' + design.id, { name: 'Winter', page: raw, revision: 1 }), { status: 409, body: { error: 'This design was changed by someone else. Reload it, or save yours as a copy.', code: 'DESIGN_CHANGED' } });
  const [added] = audits('maintenance.custom_added'), [changed] = audits('maintenance.custom_changed'); assert.deepEqual([added.kind, added.base, added.removed, changed.fields, changed.removed], ['html', 'letter', { handlers: 1, scripts: 1, styles: 1 }, ['look'], { forms: 1 }]); assert.match(added.sha256, /^[0-9a-f]{64}$/);
  const everything = JSON.stringify([one, list, db.prepare('SELECT * FROM audit_events').all(), db.prepare('SELECT * FROM maintenance_custom').all()]); assert.ok(!/secretAttack|bad\.example|onclick/.test(everything));
});

test('an app shows the page, a replaced file makes it old, and damage in the database falls back to the design it started from', async t => {
  t.mock.method(console, 'error', () => {});
  const shop = addApp(), design = await add('Winter'), text = async () => (await maintenancePage(shop.siteId)).toString(), status = async () => (await admin('GET', '/apps')).body.apps.find(item => item.siteId === shop.siteId).status;
  saveDesign({ scope: 'app', target: shop.siteId }, { ...maintenanceDefaults, title: 'Closed <today>', custom: design.id }, 'person'); assert.equal(designFor(shop.siteId).design.template, 'letter');
  assert.ok((await text()).includes('<h1>Closed &lt;today&gt;</h1><p>Winter</p>') && (await text()).includes("Content-Security-Policy") && (await text()).includes('Powered by DockNest'));
  await admin('POST', '/publish', {}); await settle(); assert.equal(await status(), 'ready'); await admin('PUT', '/html/' + design.id, { name: 'Winter', page: { body: ['New'] }, revision: 1 }); assert.equal(await status(), 'old_design'); wait(1); await admin('POST', '/publish', {}); await settle(); assert.equal(await status(), 'ready');
  for (const page of ['{', '{"body":["x"]}', JSON.stringify({ ...cleanPage(raw).page, body: ['x', ['script', {}, ['x']]] }), JSON.stringify({ ...cleanPage(raw).page, css: 'p{background:url(x)}' }), stored(design.id) + ' ']) {
    db.prepare('UPDATE maintenance_custom SET look=?').run(page); assert.ok((await text()).includes('<body class="letter">'), page); assert.equal((await admin('GET', '/custom/' + design.id)).body.design.page, null);
  }
});

test('an app goes into maintenance with an imported page, and the page goes off by itself at its time limit', async () => {
  const shop = addApp(), design = await add('Winter'); saveDesign({ scope: 'app', target: shop.siteId }, { ...maintenanceDefaults, title: 'Back at noon', custom: design.id }, 'person');
  assert.equal((await operator('POST', `/../sites/${shop.siteId}/maintenance`, { enabled: true, limitMinutes: 30, publishFirst: true })).status, 202); await settle();
  const sent = f.calls.findLast(call => call.operation === 'maintenance'), page = Buffer.from(sent.page, 'base64'), hash = createHash('sha256').update(page).digest('hex'), shown = async () => (await admin('GET', '/apps')).body.apps.find(item => item.siteId === shop.siteId);
  assert.ok(page.includes(`<h1>Back at noon</h1><p>Winter</p>`)); assert.deepEqual([sent.pageSha256, shop.host.page, shop.host.flag], [hash, hash, 'manual']); const on = await shown(); assert.deepEqual([on.status, on.oldDesign, on.limitMinutes], ['on', false, 30]);
  wait(29); await settle(); assert.equal(shop.host.flag, 'manual'); wait(2); await settle(); const off = await shown(); assert.deepEqual([shop.host.flag, off.status, off.oldDesign, off.endsAt, shop.host.page], [null, 'ready', false, null, hash]); assert.equal(audits('maintenance.ended').length, 1);
});

test('pictures go through the cleaner: hidden data is cut out, a picture that is too large or damaged goes', async () => {
  const secret = chunk('tEXt', Buffer.from('gps\0secret-place')), dirty = png(16, 8, [secret]), pictures = [dirty, png(1921), dirty.subarray(0, 60), Buffer.from('<svg onload=x>')].map(bytes => ['img', { src: data(bytes), alt: 'x' }]);
  const { page, removed } = cleanPage({ body: ['x', ...pictures, ['img', { src: data(dirty).replace('png', 'webp') }]] });
  assert.deepEqual(page.body.slice(1), [['img', { src: data(png(16)), alt: 'x' }], ['img', { src: data(png(16)) }]]); assert.deepEqual(removed, { pictures: 3 });
  assert.deepEqual(cleanPage({ body: Array.from({ length: 12 }, () => ['img', { src: data(png(16)) }]) }).removed, { pictures: 2 });
  const tried = cleanPage({ body: ['x', ...Array.from({ length: 10 }, () => ['img', { src: data(dirty.subarray(0, 60)) }]), ['img', { src: data(png(16)) }]] }); assert.deepEqual([tried.page.body, tried.removed], [['x'], { pictures: 11 }], 'a picture that was refused counts too');
});

test('limits: size before reading, size after cleaning, time, and how often', async () => {
  assert.deepEqual(await admin('POST', '/html/check', JSON.stringify({ body: ['x'.repeat(1_500_000)] })), { status: 413, body: { error: 'This file is too large. An HTML file has at most 600 KB.' } });
  assert.deepEqual(await admin('POST', '/html/check', '{"body":'), { status: 400, body: { error: 'This is not an HTML page.' } }); assert.deepEqual(await admin('POST', '/html/check', { body: ['x'.repeat(245_760)] }), { status: 413, body: { error: 'This file is too large. A page has at most 240 KB after cleaning.' } });
  assert.deepEqual(await admin('POST', '/html/check', '{"body":' + '['.repeat(700_000) + ']'.repeat(700_000) + '}'), { status: 400, body: { error: 'This is not an HTML page.' } }); assert.deepEqual(await admin('POST', '/html/check', { body: [['script']] }), { status: 400, body: { error: 'Nothing is left of this page after cleaning.' } });
  assert.deepEqual(await admin('POST', '/html', { name: '', base: 'x', page: { body: [] } }), { status: 400, body: { error: 'Use 1 to 60 characters.', fields: { name: 'Use 1 to 60 characters.', base: 'Choose a design to start from.', page: 'Nothing is left of this page after cleaning.' } } });
  const start = performance.now(), heavy = data(png(1920, 16)); await admin('POST', '/html/check', { body: ['x', ...Array.from({ length: 30 }, () => ['img', { src: heavy }])] }); assert.ok(performance.now() - start < 5000, String(performance.now() - start));
  db.exec('DELETE FROM rate_limits'); for (let count = 0; count < 30; count++) assert.equal((await admin('POST', '/html/check', { body: ['x'] })).status, 200); assert.equal((await admin('POST', '/html/check', { body: ['x'] })).status, 429);
});

test('what the import accepts can always be published: the finished page is measured with the largest logo and texts', async () => {
  const shop = addApp(), logo = addLogo(png(16), 'person').logo; db.prepare('UPDATE maintenance_logos SET bytes=? WHERE sha256=?').run(Buffer.alloc(LOGO_LIMITS.bytes), logo);
  const { title, message, lines, businessName } = MAINTENANCE_LIMITS, dense = size => ('א' + '"/a'.repeat(size)).slice(0, size), statusUrl = 'https://status.example.com/?' + '&'.repeat(272);
  const design = { ...maintenanceDefaults, logo, title: dense(title), message: '\n'.repeat(lines - 1) + dense(message - lines), businessName: '"'.repeat(businessName), email: 'a'.repeat(60) + '@' + 'b'.repeat(60) + '.example.com', phone: '+1 555 0100', statusUrl };
  const all = '{{title}}{{message}}{{business}}{{logo}}{{contact}}{{retry}}'.repeat(5), kinds = {
    selectors: size => ({ css: Array.from({ length: size }, () => 'a{top:1px}').join(''), body: [all] }), lists: size => ({ css: Array.from({ length: size }, () => 'a,b,i,u{top:1px}').join(''), body: [all] }), stars: size => ({ css: '*{top:1px}'.repeat(size), body: ['x'] }),
    text: size => ({ body: [all, '<'.repeat(size)] }), links: size => ({ body: [all, ...Array.from({ length: 100 }, () => ['a', { href: 'https://a.example.com/?' + '&'.repeat(size / 100) }, ['x']])] }),
  };
  for (const [kind, make] of Object.entries(kinds)) {
    let fits = 0, over = 200_000, refused = null;
    while (over - fits > 1) { const size = Math.floor((fits + over) / 2); try { cleanPage(make(size)); fits = size; } catch (error) { refused = error; over = size; } }
    db.exec('DELETE FROM rate_limits'); const saved = await add(kind, make(fits)); saveDesign({ scope: 'app', target: shop.siteId }, { ...design, custom: saved.id }, 'person'); assert.equal(designFor(shop.siteId).design.statusUrl, statusUrl);
    const page = (await maintenancePage(shop.siteId)).toString(); assert.ok(page.includes('class="docknest-frame"') && Buffer.byteLength(page) <= PAGE_BYTES, kind); assert.equal(refused.status, 413);
    if (kind === 'selectors') assert.deepEqual(await admin('POST', '/html/check', make(over)), { status: 413, body: { error: HTML_MESSAGES.finished } });
  }
});

test('the list of apps works out each page once and keeps only its hash', async t => {
  const design = await add('Winter'), apps = Array.from({ length: 4 }, () => addApp()); apps.forEach(({ siteId }, at) => saveDesign({ scope: 'app', target: siteId }, { ...maintenanceDefaults, title: 'Shop ' + at % 3, custom: design.id }, 'person'));
  const { currentHashes, currentPage } = await import('../src/maintenance/current-page.js'), ids = apps.map(({ siteId }) => siteId), first = await currentHashes(ids), read = t.mock.method(Buffer, 'from');
  assert.deepEqual([...first.values()], await Promise.all(ids.map(async siteId => (await currentPage(siteId)).sha256))); assert.equal(new Set(first.values()).size, 3);
  read.mock.resetCalls(); assert.deepEqual(await currentHashes(ids), first); assert.equal(read.mock.callCount(), 0, 'nothing is made again');
  saveDesign({ scope: 'app', target: ids[0] }, { ...maintenanceDefaults, title: 'New', custom: design.id }, 'person'); const next = await currentHashes(ids); assert.notEqual(next.get(ids[0]), first.get(ids[0])); assert.equal(next.get(ids[1]), first.get(ids[1])); assert.equal(next.get(ids[0]), (await currentPage(ids[0])).sha256);
});
