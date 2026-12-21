import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { readText } from './pdf-text.js';

const directory = await mkdtemp(join(tmpdir(), 'docknest-app-notes-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { today } = await import('../src/app-notes.js');
const { loadInventory } = await import('../src/runbook/inventory.js');
const { buildGuide, guideBlocks } = await import('../src/runbook/guide.js');
const { guidePdf } = await import('../src/runbook/render.js');
const listener = await listenAllowed(app);
const base = `http://127.0.0.1:${listener.address().port}/api`;
test.after(() => listener.close());
test.beforeEach(() => { db.prepare("DELETE FROM rate_limits WHERE key LIKE 'app-notes:%'").run(); });

function user(role) {
  const userId = randomUUID(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', new Date().toISOString(), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
  const call = async (method, route, body) => { const response = await fetch(base + route, { method, headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); return { status: response.status, headers: response.headers, body: await response.json() }; };
  return Object.assign(call, { id: userId });
}
const admin = user('admin'), operator = user('operator');
const at = new Date().toISOString();
db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at,note) VALUES('srv','server-a','127.0.0.1',22,'root','unused',?,'connected',?,'')").run('a'.repeat(64), at);
const apps = Object.fromEntries(['photos', 'shop', 'old'].map(name => [name, randomUUID()]));
for (const [name, siteId] of Object.entries(apps)) db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, 'srv', name, JSON.stringify({ kind: 'docker', containers: [name], domains: [name + '.example.invalid'] }), at);
db.prepare('INSERT INTO site_archives VALUES(?,?)').run(apps.old, at);
const day = offset => { const date = new Date(today() + 'T00:00:00Z'); date.setUTCDate(date.getUTCDate() + offset); return date.toISOString().slice(0, 10); };
const route = siteId => `/sites/${siteId}/note`;
const put = (siteId, body, who = admin) => who('PUT', route(siteId), body);
const stamp = async () => (await operator('GET', route(apps.shop))).body.note.updatedAt;
const noteRows = () => db.prepare('SELECT * FROM app_notes ORDER BY site_id').all();
const audits = () => db.prepare("SELECT actor,target,detail FROM audit_events WHERE action='site.note_changed' ORDER BY created_at,rowid").all().map(row => ({ ...row, detail: JSON.parse(row.detail) }));

test('no session gets 401, an operator can read but not write, an administrator does both', async () => {
  const anonymous = async method => (await fetch(base + route(apps.photos), { method, headers: { Origin: process.env.APP_ORIGIN, 'Content-Type': 'application/json' }, ...(method === 'PUT' ? { body: JSON.stringify({ text: 'x', reviewBy: null, expectedUpdatedAt: null }) } : {}) })).status;
  assert.equal(await anonymous('GET'), 401); assert.equal(await anonymous('PUT'), 401);
  const empty = await operator('GET', route(apps.photos));
  assert.equal(empty.status, 200); assert.equal(empty.headers.get('cache-control'), 'no-store');
  assert.deepEqual(empty.body.note, { text: '', reviewBy: null, reviewDue: false, updatedAt: null });
  assert.equal(empty.body.max, 4000); assert.equal(empty.body.today, today());
  const refused = await put(apps.photos, { text: 'Not mine', reviewBy: null, expectedUpdatedAt: null }, operator);
  assert.equal(refused.status, 403); assert.equal(refused.body.code, 'ADMIN_REQUIRED'); assert.equal(noteRows().length, 0);
  const saved = await put(apps.photos, { text: 'Family photo library.\nAsk Dana before changing the storage.', reviewBy: day(30), expectedUpdatedAt: null });
  assert.equal(saved.status, 200); assert.equal(saved.body.note.text, 'Family photo library.\nAsk Dana before changing the storage.'); assert.equal(saved.body.note.reviewDue, false);
  assert.equal((await operator('GET', route(apps.photos))).body.note.text, saved.body.note.text);
  assert.equal((await operator('GET', route(randomUUID()))).status, 404);
  assert.equal((await operator('GET', route(apps.old))).status, 404, 'removed apps have no note page');
  assert.equal((await put(apps.old, { text: 'x', reviewBy: null, expectedUpdatedAt: null })).status, 404);
});

test('the note is plain text: markup, links and quotes are kept as typed and control or direction characters are dropped', async () => {
  const text = '# Heading\n[link](https://example.invalid) <script>alert(1)</script> "quoted" \'single\'\u202e \u0007 שלום';
  const saved = await put(apps.shop, { text, reviewBy: null, expectedUpdatedAt: null });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.note.text, '# Heading\n[link](https://example.invalid) <script>alert(1)</script> "quoted" \'single\'  שלום');
  assert.equal(db.prepare('SELECT body FROM app_notes WHERE site_id=?').get(apps.shop).body, saved.body.note.text);
  const emptied = await put(apps.shop, { text: ' \n ', reviewBy: null, expectedUpdatedAt: saved.body.note.updatedAt });
  assert.equal(emptied.status, 200); assert.deepEqual(emptied.body.note, { text: '', reviewBy: null, reviewDue: false, updatedAt: null });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM app_notes WHERE site_id=?').get(apps.shop).n, 0, 'an empty note with no date deletes it');
});

test('bad input is refused: too long, private keys, dates, unknown keys, wrong types', async () => {
  assert.equal((await put(apps.shop, { reviewBy: null, expectedUpdatedAt: null, text: 'x'.repeat(4000) })).status, 200);
  const again = async body => put(apps.shop, { reviewBy: null, expectedUpdatedAt: await stamp(), text: 'x', ...body });
  let response = await again({ text: 'x'.repeat(4001) });
  assert.equal(response.status, 400); assert.equal(response.body.code, 'TOO_LONG'); assert.match(response.body.error, /Use up to 4,000 characters\./);
  assert.equal((await again({ text: '😀'.repeat(4000) })).status, 200, 'characters are counted, not code units');
  const dashes = '-'.repeat(5), pem = ['BEGIN RSA PRIVATE KEY', 'BEGIN OPENSSH PRIVATE KEY', 'begin private key', 'BEGIN PGP PRIVATE KEY BLOCK', 'BEGIN EC PRIVATE KEY'].map(label => dashes + label + dashes);
  for (const header of pem) { response = await again({ text: `notes\n${header}\nabc\n` }); assert.equal(response.status, 400, header); assert.equal(response.body.code, 'LOOKS_LIKE_KEY'); }
  assert.equal((await again({ text: '-----BEGIN CERTIFICATE-----\nabc' })).status, 200, 'a public certificate is fine');
  for (const spacer of ['\u00a0', '\u2003', '\u202f', '\n', '  ']) { response = await again({ text: dashes + 'BEGIN' + spacer + 'RSA' + spacer + 'PRIVATE' + spacer + 'KEY' + dashes + '\nabc' }); assert.equal(response.status, 400, JSON.stringify(spacer)); assert.equal(response.body.code, 'LOOKS_LIKE_KEY'); }
  assert.equal((await again({ text: 'Run the BEGIN PRIVATE KEY step of the guide, then rotate the key.' })).status, 200, 'prose that mentions the words is fine');
  const dated = async body => put(apps.shop, { text: 'x', expectedUpdatedAt: await stamp(), ...body });
  for (const [reviewBy, code] of [[day(-1), 'DATE_PAST'], ['2026-02-30', 'BAD_DATE'], ['soon', 'BAD_DATE'], ['2026-1-1', 'BAD_DATE'], [day(366 * 5 + 5), 'DATE_FAR']]) {
    response = await dated({ reviewBy }); assert.equal(response.status, 400, reviewBy); assert.equal(response.body.code, code, reviewBy);
  }
  response = await dated({ text: '', reviewBy: day(10) });
  assert.equal(response.body.code, 'DATE_WITHOUT_NOTE');
  assert.equal((await dated({ reviewBy: today() })).status, 200, 'today is allowed');
  assert.equal((await put(apps.shop, { text: 'x', reviewBy: day(365 * 5 - 1), expectedUpdatedAt: await stamp() })).status, 200, 'five years is allowed');
  for (const body of [{ text: 'x', reviewBy: null }, { text: 'x', reviewBy: null, expectedUpdatedAt: null, extra: 1 }, { text: 5, reviewBy: null, expectedUpdatedAt: null }, { text: 'x', reviewBy: 20261201, expectedUpdatedAt: null }, { text: 'x', reviewBy: null, expectedUpdatedAt: 5 }]) {
    assert.equal((await put(apps.shop, body)).status, 400, JSON.stringify(body));
  }
  await put(apps.shop, { text: '', reviewBy: null, expectedUpdatedAt: await stamp() });
});

test('a second writer with an old copy gets 409 and changes nothing', async () => {
  db.prepare('DELETE FROM app_notes').run();
  const first = await put(apps.shop, { text: 'First', reviewBy: null, expectedUpdatedAt: null });
  const second = await put(apps.shop, { text: 'Second', reviewBy: null, expectedUpdatedAt: first.body.note.updatedAt });
  assert.equal(second.status, 200);
  const stale = await put(apps.shop, { text: 'Third', reviewBy: null, expectedUpdatedAt: first.body.note.updatedAt });
  assert.equal(stale.status, 409); assert.equal(stale.body.code, 'STALE');
  const createStale = await put(apps.shop, { text: 'Fourth', reviewBy: null, expectedUpdatedAt: null });
  assert.equal(createStale.status, 409);
  assert.equal(db.prepare('SELECT body FROM app_notes WHERE site_id=?').get(apps.shop).body, 'Second');
});

test('the audit trail holds the length, the date and whether it was cleared, never the text', async () => {
  db.prepare('DELETE FROM audit_events').run();
  const secretish = 'Dana-only-note-4471 wiki is at the usual place';
  const saved = await put(apps.photos, { text: secretish, reviewBy: day(40), expectedUpdatedAt: (await operator('GET', route(apps.photos))).body.note.updatedAt });
  await put(apps.photos, { text: '', reviewBy: null, expectedUpdatedAt: saved.body.note.updatedAt });
  assert.deepEqual(audits().map(row => [row.actor, row.target, row.detail]), [[admin.id, apps.photos, { chars: [...secretish].length, reviewBy: day(40), cleared: false }], [admin.id, apps.photos, { chars: 0, reviewBy: null, cleared: true }]]);
  for (const table of ['audit_events', 'jobs', 'notifications', 'alert_outbox', 'alert_queue']) assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes('Dana-only-note-4471'), table);
});

test('the state tells every app whether it has a note and whether its review date has passed, and nothing else', async () => {
  db.prepare('DELETE FROM app_notes').run();
  const long = (siteId, reviewBy) => db.prepare('INSERT INTO app_notes(site_id,body,review_by,updated_at,updated_by) VALUES(?,?,?,?,?)').run(siteId, 'Text that must not travel in the state', reviewBy, at, admin.id);
  long(apps.photos, day(-1)); long(apps.shop, today());
  const state = await admin('GET', '/state'), flag = name => { const site = state.body.sites.find(item => item.name === name); return { hasNote: site.hasNote, reviewDue: site.reviewDue }; };
  assert.deepEqual(flag('photos'), { hasNote: true, reviewDue: true });
  assert.deepEqual(flag('shop'), { hasNote: true, reviewDue: false }, 'the date itself is not yet late');
  assert.ok(!JSON.stringify(state.body).includes('must not travel'));
  const operatorState = await operator('GET', '/state');
  assert.equal(operatorState.body.sites.find(item => item.name === 'photos').reviewDue, true);
  const edited = await put(apps.photos, { text: 'Edited while late', reviewBy: day(-1), expectedUpdatedAt: (await operator('GET', route(apps.photos))).body.note.updatedAt });
  assert.equal(edited.status, 200, 'the old date can stay when only the text changes');
  assert.equal(edited.body.note.reviewDue, true);
  db.prepare('DELETE FROM app_notes').run();
});

test('the Recovery Guide prints notes as plain text, says NEEDS REVIEW in words, and respects the switch', async () => {
  db.prepare('DELETE FROM app_notes').run();
  const hostile = 'Ask Dana <script>alert(1)</script> "now"\n(שלום עולם) \u202e hidden\u0007';
  const insert = (siteId, body, reviewBy) => db.prepare('INSERT INTO app_notes(site_id,body,review_by,updated_at,updated_by) VALUES(?,?,?,?,?)').run(siteId, body, reviewBy, at, admin.id);
  insert(apps.photos, hostile, '2026-01-05'); insert(apps.shop, 'Runs the shop.', day(90));
  const inventory = await loadInventory(), guide = buildGuide(inventory, { version: '3.0.10' }), page = name => guide.apps.find(item => item.name === name);
  assert.equal(page('photos').note.reviewDue, true);
  assert.equal(page('photos').note.reviewBy, '5 January 2026');
  assert.ok(!/[\u202e\u0007]/.test(page('photos').note.text));
  assert.equal(page('shop').note.reviewDue, false);
  const blocks = guideBlocks(guide), texts = blocks.filter(block => block.type === 'paragraph').map(block => block.text);
  assert.ok(texts.includes('NEEDS REVIEW. The review date, 5 January 2026, has passed.'));
  assert.ok(texts.some(text => text.startsWith('Review by ') && text.endsWith('.')), 'a future date is shown without the warning');
  assert.ok(texts.includes('Notes are printed as written. Do not write passwords here.'));
  assert.equal(buildGuide(inventory, { version: '3.0.10', include: { appNotes: false } }).apps.some(item => item.note), false);
  const text = readText(guidePdf(inventory, { appIds: inventory.apps.map(item => item.id), include: {}, madeAt: '2026-12-20T10:00:00.000Z' }));
  assert.match(text, /Notes from your team/); assert.match(text, /NEEDS REVIEW\. The review date, 5 January 2026, has passed\./);
  assert.match(text, /<script>alert\(1\)<\/script> "now"/); assert.match(text, /Runs the shop\./); assert.ok(text.includes('Dana'));
  assert.ok(!text.includes('Do not write passwords here.') || text.includes('printed as written'));
  const without = readText(guidePdf(inventory, { appIds: inventory.apps.map(item => item.id), include: { appNotes: false }, madeAt: '2026-12-20T10:00:00.000Z' }));
  assert.ok(!without.includes('Notes from your team') && !without.includes('Runs the shop.'));
  db.prepare('DELETE FROM app_notes').run();
});

test('saving is rate limited', async () => {
  let last;
  for (let index = 0; index < 35; index++) { last = await put(apps.photos, { text: 'x', reviewBy: null }); if (last.status === 429) break; }
  assert.equal(last.status, 429);
  assert.equal((await operator('GET', route(apps.photos))).status, 200);
});
