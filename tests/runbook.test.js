import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { startSftpFixture } from './sftp-fixture.js';
import { readText as pdfText, readLines } from './pdf-text.js';
const unfold = text => text.replace(/'\\\n'/g, '').replace(/ \\\n {2}/g, ' ');
const readText = pdf => unfold(pdfText(pdf));
const root = await mkdtemp(join(tmpdir(), 'docknest-runbook-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const printed = [];
for (const method of ['log', 'error', 'warn', 'info']) { const original = console[method]; console[method] = (...args) => { printed.push(args.map(String).join(' ')); original.apply(console, args); }; }
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest, seal } = await import('../src/crypto.js');
const { recordVerification, recordTestVerification } = await import('../src/recovery-evidence.js');
const { saveSelfBackupSettings, enqueueSelfBackup, claimSelfBackup, executeSelfBackup } = await import('../src/self-backup.js');
const { splitEmergencyKit } = await import('../src/emergency/keys.js');
const { noteInventoryChange } = await import('../src/runbook/state.js');
const { loadInventory } = await import('../src/runbook/inventory.js');
const { buildGuide, restoreOrder } = await import('../src/runbook/guide.js');
const { guidePdf } = await import('../src/runbook/render.js');
const { guideCopies, COPY_OPTIONS } = await import('../src/runbook/copy.js');

const fixture = await startSftpFixture(), target = id(), now = () => new Date().toISOString();
const LOGIN_NOTE = 'Sign in as dana with Shop-Pass-0042.', SECRET = fixture.options.password, SERVER_ADDRESS = '203.0.113.7', STORAGE_ADDRESS = fixture.options.host;
db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(target, 'Home storage', fixture.options.host, fixture.options.port, fixture.options.username, fixture.options.hostKey, 'password', seal(SECRET), '/backups', 1e12, 'connected', now(), now());
db.prepare("INSERT INTO settings VALUES('backup_storage_target',?)").run(target);
const [administrator, operator, stale] = [id(), id(), id()], csrf = 'fixture-csrf', tokens = [0, 1, 2].map(() => randomBytes(32).toString('base64url'));
for (const [index, user] of [administrator, operator, stale].entries()) {
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, `user${index}@example.com`, 'fixture', seal('JBSWY3DPEHPK3PXP'), '[]', now(), `Owner ${index}`, index === 1 ? 'operator' : 'admin');
  const verified = index === 2 ? Date.now() - 3600_000 : Date.now();
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(tokens[index]), user, csrf, Date.now() + 3600_000, Date.now(), verified, verified);
}
const server = id();
db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at,note) VALUES(?,?,?,22,'root',?,?,'connected',?,?)").run(server, 'web-1', SERVER_ADDRESS, seal('fixture-private-key'), 'ab'.repeat(32), now(), 'The rented server');
let added = Date.parse('2026-11-01T00:00:00.000Z');
const site = (name, config) => { const siteId = id(); db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, server, name, JSON.stringify(config), new Date(added++).toISOString()); return siteId; };
const shop = site('Shop', { kind: 'docker', containers: ['shop-web', 'shop-db'], composeFiles: ['/srv/shop/compose.yaml'], domains: ['shop.example.com'], services: [{ container: 'shop-db', engine: 'postgres' }] });
const blog = site('בלוג', { kind: 'docker', containers: ['blog'], domains: ['blog.example.net'], services: [{ container: 'blog', engine: 'generic', sqliteFiles: ['/data/blog.sqlite'] }] });
const docs = site('Docs', { kind: 'static', containers: [], documentRoot: '/var/www/docs', configFiles: ['/etc/nginx/sites-enabled/docs'], domains: ['docs.example.com'] });
db.prepare("INSERT INTO policies VALUES(?,1,'0 3 * * *','UTC',7,NULL)").run(shop);
const backup = (siteId, containers, at) => {
  const jobId = id(), backupId = id();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','completed',?)").run(jobId, siteId, at);
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,1,?)').run(backupId, siteId, jobId, at, `sftp:${target}:/backups/BACKUP/web-1--${server}/${siteId}/backup_2026-11-19_03-00-00Z--${backupId}.tar.gz.enc`, 'c'.repeat(64), JSON.stringify({ formatVersion: 1, containers }), at);
  return { backupId, jobId };
};
const chained = (full, increment, chain) => {
  const manifest = position => JSON.stringify({ ...JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(full.backupId).manifest), chain: { id: chain, position, ...(position ? { parentBackupId: full.backupId, parentSha256: 'c'.repeat(64) } : {}) } });
  for (const [position, { backupId }] of [full, increment].entries()) {
    db.prepare('INSERT INTO backup_chain_links VALUES(?,?,?,?,?)').run(backupId, position ? 'incremental' : 'full', chain, position ? full.backupId : null, position);
    db.prepare('UPDATE backups SET manifest=? WHERE id=?').run(manifest(position), backupId);
  }
};
const copyOf = (backupId, targetId) => db.prepare("INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,created_at,updated_at) VALUES(?,?,?,'verified',?,?,?)").run(backupId, targetId, `sftp:${targetId}:/copies/BACKUP/copy--${backupId}.tar.gz.enc`, now(), now(), now());
const secondTarget = () => {
  const targetId = id();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, 'Second storage', '198.51.100.20', 22, 'backup', 'ab'.repeat(32), 'password', seal('fixture-second'), '/copies', 1e12, 'connected', now(), now());
  return targetId;
};
const pageOf = async (siteId, options = {}) => buildGuide(await loadInventory(), { version: '3.0.0', appIds: [siteId], ...options }).apps[0];
const byHand = page => unfold(page.restore.independent.map(item => item.command).join('\n'));
const retire = (siteId, targetId) => {
  db.prepare('INSERT INTO site_archives VALUES(?,?)').run(siteId, now());
  if (targetId) db.prepare('DELETE FROM storage_targets WHERE id=?').run(targetId);
};
const shopBackup = backup(shop, [{ name: '/shop-web', image: 'nginx:1.27', mounts: [{ type: 'bind', destination: '/usr/share/nginx/html' }] }, { name: '/shop-db', image: 'postgres:16', mounts: [{ type: 'volume', destination: '/var/lib/postgresql/data' }] }], '2026-11-19T03:00:00.000Z');
backup(blog, [{ name: '/blog', image: 'ghost:5', mounts: [{ type: 'bind', destination: '/data' }] }], '2026-11-18T03:00:00.000Z');
recordTestVerification(shopBackup.backupId, 'isolatedRestore', { status: 'passed' }, shopBackup.jobId);
recordVerification(db.prepare('SELECT id FROM backups WHERE site_id=?').get(blog).id, 'isolatedRestore', { status: 'passed', method: 'manual restore' });

const listener = await listenAllowed(app);
const request = (route, { index = 0, body } = {}) => fetch(`http://127.0.0.1:${listener.address().port}/api${route}`, { method: body ? 'POST' : 'GET', headers: { Cookie: 'dbm_session=' + tokens[index], Origin: process.env.APP_ORIGIN, 'x-csrf-token': csrf, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const pdf = async (body, index = 0) => { const response = await request('/runbook/pdf', { index, body }); return { response, bytes: Buffer.from(await response.arrayBuffer()) }; };
const allApps = [shop, blog, docs];
const settle = () => new Promise(resolve => setTimeout(resolve, 50));

test('the page data is for administrators only, starts as never made and holds no address or login', async () => {
  assert.equal((await request('/runbook', { index: 1 })).status, 403);
  const response = await request('/runbook'), page = await response.json(), text = JSON.stringify(page);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual([page.made, page.outdated, page.changes], [false, false, []]);
  for (const secret of [SECRET, SERVER_ADDRESS, `${STORAGE_ADDRESS}:${fixture.options.port}`, fixture.options.username, 'fixture-private-key']) assert.ok(!text.includes(secret), 'no address or login in the page data');
  assert.deepEqual(page.guide.apps.map(item => [item.name, item.statusText]), [
    ['Shop', `Verified: a restore test passed on ${new Date().getUTCDate()} ${new Date().toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${new Date().getUTCFullYear()}, from the main backup.`],
    ['בלוג', 'Backed up, not tested yet.'],
    ['Docs', 'Not backed up yet.'],
  ]);
  assert.equal(page.guide.fleet.kit.summary, 'One kit, opened with your recovery passphrase.');
  assert.equal(page.guide.fleet.kit.holders, undefined, 'no parts or labels without the split');
  assert.ok(page.guide.startHere.install.some(item => item.command?.includes('git clone --branch v')));
  const restore = page.guide.apps[0].restore.independent.map(item => item.command).join('\n');
  assert.match(restore, /'<storage-user>:<storage-password>'/);
  assert.match(restore, /'sftp:\/\/<storage-address>:<storage-port>\/backups\/BACKUP\/web-1--/);
  assert.match(page.guide.apps[0].works.command, /docker exec shop-db pg_isready/);
});

test('the PDF is an attachment that is never cached, audited with ids and flags only, and holds no secret by default', async () => {
  const { response, bytes } = await pdf({ apps: allApps });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(response.headers.get('content-disposition'), /^attachment; filename="?recovery-guide\.pdf"?$/);
  assert.ok(bytes.subarray(0, 8).toString('latin1').startsWith('%PDF-1.7'));
  const text = readText(bytes);
  for (const expected of ['Start here', 'Restore everything in this order', 'Fleet overview', 'Shop', 'בלוג', 'Docs', 'Backed up, not tested yet.', 'One kit, opened with your recovery passphrase.', '<storage-password>']) assert.ok(text.includes(expected), expected);
  for (const secret of [SECRET, SERVER_ADDRESS, 'fixture-private-key', 'Contains secrets']) assert.ok(!text.includes(secret), `no ${secret === 'Contains secrets' ? 'secrets mark' : 'secret'} by default`);
  const entry = db.prepare("SELECT actor,target,detail FROM audit_events WHERE action='runbook.pdf' ORDER BY created_at DESC,rowid DESC LIMIT 1").get();
  assert.equal(entry.actor, administrator);
  assert.deepEqual(JSON.parse(entry.detail), { apps: [...allApps].sort(), include: { addresses: false, logins: false, commands: true, tests: true, schedules: true, notes: true, appNotes: true } });
  const page = await (await request('/runbook')).json();
  assert.deepEqual([page.made, page.outdated, page.madeBy], [true, false, 'Owner 0']);
  for (const table of ['settings', 'audit_events', 'runbook_state', 'jobs']) assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()).includes('%PDF'), `no PDF kept in ${table}`);
});

test('login details need an administrator who re-verified, checked on the server, and mark every page', async () => {
  assert.equal((await pdf({ apps: [shop], include: { logins: true } }, 1)).response.status, 403, 'operators cannot');
  const refused = await pdf({ apps: [shop], include: { logins: true } }, 2);
  assert.equal(refused.response.status, 403);
  assert.equal(JSON.parse(refused.bytes.toString()).code, 'REAUTH_REQUIRED');
  const { response, bytes } = await pdf({ apps: [shop], include: { logins: true, addresses: true } });
  assert.equal(response.status, 200);
  const text = readText(bytes), lines = readLines(bytes), pages = Math.max(...lines.map(line => line.page));
  assert.ok(text.includes(SECRET) && text.includes(SERVER_ADDRESS), 'the login and the addresses are in it when asked for');
  for (let page = 1; page <= pages; page++) assert.ok(lines.some(line => line.page === page && line.text.startsWith('Contains secrets')), `page ${page} is marked`);
  assert.ok(!text.includes('fixture-private-key'), 'never the SSH private keys of servers');
  const entry = JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='runbook.pdf' ORDER BY created_at DESC,rowid DESC LIMIT 1").get().detail);
  assert.deepEqual(entry, { apps: [shop], include: { addresses: true, logins: true, commands: true, tests: true, schedules: true, notes: true, appNotes: true } });
  const addressOnly = readText((await pdf({ apps: [shop], include: { addresses: true } })).bytes);
  assert.ok(addressOnly.includes(SERVER_ADDRESS) && !addressOnly.includes(SECRET) && addressOnly.includes('<storage-password>'));
  const withoutCommands = readText((await pdf({ apps: [shop], include: { commands: false } })).bytes);
  assert.ok(!withoutCommands.includes('git clone') && !withoutCommands.includes('curl'), 'commands can be left out');
});

test('bad requests are refused: no apps, over 200 apps, unknown apps or options', async () => {
  assert.equal((await pdf({ apps: [] })).response.status, 400);
  assert.equal((await pdf({ apps: Array.from({ length: 201 }, () => id()) })).response.status, 400);
  assert.equal((await pdf({ apps: [id()] })).response.status, 400);
  assert.equal((await pdf({ apps: [shop], include: { masterKey: true } })).response.status, 400);
  assert.equal((await request('/runbook/notes', { body: { notes: 'x'.repeat(4001) } })).status, 400);
});

test('login notes per app: re-verified administrators write them, sealed, never read back, only in a PDF with logins', async () => {
  const note = (body, index = 0, app = shop) => request(`/runbook/apps/${app}/login-note`, { index, body });
  assert.equal((await note({ note: LOGIN_NOTE }, 1)).status, 403, 'operators cannot');
  const stale = await note({ note: LOGIN_NOTE }, 2);
  assert.equal(stale.status, 403); assert.equal((await stale.json()).code, 'REAUTH_REQUIRED');
  assert.equal((await note({ note: LOGIN_NOTE }, 0, id())).status, 404);
  assert.equal((await note({ note: 'x'.repeat(4001) })).status, 400);
  const saved = await note({ note: LOGIN_NOTE });
  assert.equal(saved.status, 200); assert.deepEqual(await saved.json(), { saved: true, hasLoginNote: true });
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM app_login_notes').all()).includes('Dana'), 'sealed in the database');
  assert.deepEqual(JSON.parse(db.prepare("SELECT detail FROM audit_events WHERE action='runbook.login_note'").get().detail), { cleared: false });
  const page = await (await request('/runbook')).json();
  assert.equal(page.guide.apps.find(item => item.id === shop).hasLoginNote, true);
  assert.ok(!JSON.stringify(page).includes(LOGIN_NOTE), 'never sent back');
  assert.ok(!readText((await pdf({ apps: allApps })).bytes).includes(LOGIN_NOTE), 'not in a PDF without login details');
  const lines = readLines((await pdf({ apps: [shop], include: { logins: true } })).bytes), at = lines.find(line => line.text === LOGIN_NOTE || line.actual === LOGIN_NOTE);
  assert.ok(at, 'in the PDF with login details');
  assert.ok(lines.some(line => line.page === at.page && line.text.startsWith('Contains secrets')), 'inside the secrets marking');
});

test('out of date: categories of what changed, the Overview line, and runbook.outdated once per digest', async () => {
  db.prepare("INSERT INTO connections(id,provider,name,secret,settings,created_at,updated_at) VALUES('phone','telegram','phone','sealed','{}',?,?)").run(now(), now());
  db.prepare("INSERT INTO alert_nodes(id,provider,name,connection_id,created_at,updated_at) VALUES('node-phone','telegram','phone','phone',?,?)").run(now(), now());
  db.prepare("INSERT INTO alert_lines(id,node_id,source_kind,source_id,events,enabled,created_at,updated_at) VALUES('line','node-phone','docknest',NULL,?,1,?,?)").run(JSON.stringify(['runbook.outdated']), now(), now());
  await pdf({ apps: allApps });
  assert.equal((await (await request('/state')).json()).runbook.outdated, false);
  assert.equal((await request('/runbook/notes', { body: { notes: 'Ask Dana at dana@example.com.' } })).status, 200);
  await settle();
  db.prepare('UPDATE servers SET host=? WHERE id=?').run('198.51.100.9', server);
  site('Wiki', { kind: 'docker', containers: ['wiki'], domains: ['wiki.example.com'] });
  await noteInventoryChange();
  const page = await (await request('/runbook')).json();
  assert.equal(page.outdated, true);
  assert.deepEqual(page.changes.map(change => change.code), ['app_added', 'server_address_changed', 'notes_changed']);
  assert.ok(page.changes.every(change => change.label.endsWith('.')));
  assert.equal((await (await request('/state')).json()).runbook.outdated, true);
  assert.equal((await (await request('/state', { index: 1 })).json()).runbook, undefined, 'operators do not get the line');
  const alerts = () => db.prepare("SELECT COUNT(*) AS n FROM alert_outbox WHERE event='runbook.outdated'").get().n, sent = alerts();
  assert.equal(sent, 2, 'the note (through the API) and then the other changes each made a new digest');
  await noteInventoryChange();
  assert.equal(alerts(), sent, 'one alert per digest');
  db.prepare('UPDATE servers SET name=? WHERE id=?').run('web-one', server);
  await noteInventoryChange();
  assert.equal(alerts(), sent + 1, 'a new digest alerts again');
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM runbook_state').all()).includes('198.51.100.9'), 'only hashes of the inventory are kept');
});

test('keys safe: how many app keys the backup of this guide holds, and each missing key as a known gap, never a fingerprint', async () => {
  const fingerprint = 'a1b2c3d4'.repeat(4);
  db.prepare("INSERT INTO app_keys(site_id,rule_id,location,fingerprint,in_backup,first_seen_at) VALUES(?,'laravel-app-key','env:shop-web',?,?,'2026-01-01T00:00:00.000Z')").run(shop, fingerprint, shopBackup.backupId);
  db.prepare("INSERT INTO app_keys(site_id,rule_id,location,fingerprint,in_backup,first_seen_at) VALUES(?,'n8n-encryption-key','env:blog',?,NULL,'2026-01-01T00:00:00.000Z')").run(blog, fingerprint);
  const guide = buildGuide(await loadInventory(), { version: '3.0.0' }), page = name => guide.apps.find(item => item.name === name);
  assert.equal(page('Shop').keys, 'App keys: 1 of 1 in this backup.');
  assert.deepEqual(page('Shop').keyGaps, []);
  assert.equal(page('בלוג').keys, 'App keys: 0 of 1 in this backup.');
  assert.match(page('בלוג').keyGaps[0], /^the key .+ (is not in|changed or was first seen after) this backup\. /);
  const text = readText((await pdf({ apps: allApps })).bytes);
  assert.ok(text.includes('App keys: 1 of 1 in this backup.') && text.includes('Known gap: the key'));
  assert.ok(!text.includes(fingerprint.slice(0, 8)) && !JSON.stringify(guide).includes(fingerprint.slice(0, 8)), 'never a fingerprint');
  db.prepare('DELETE FROM app_keys').run();
});

test('an incremental backup: its whole chain is downloaded; a package not on storage leaves it to DockNest; without its parent the full backup is used', async () => {
  const siteId = site('Chained', { kind: 'docker', containers: ['chained'], domains: [] });
  const container = [{ name: '/chained', image: 'app:1', mounts: [] }];
  const full = backup(siteId, container, '2026-11-17T03:00:00.000Z'), increment = backup(siteId, container, '2026-11-18T03:00:00.000Z');
  chained(full, increment, 'chain-1');
  const restore = async () => (await pageOf(siteId)).restore;
  const whole = (await restore()).independent.map(item => item.command).join('\n');
  assert.equal(whole.match(/^docker run --rm --user 0:0 /gm).length, 2, 'the full backup and the increment');
  assert.match(whole, /decrypt-backup\.js --chain/);
  db.prepare('UPDATE backups SET path=? WHERE id=?').run('/var/lib/docknest/backups/full.tar.gz.enc', full.backupId);
  let page = await restore();
  assert.equal(page.independent, undefined, 'no commands when a package of the chain is not on a known storage destination');
  assert.match(page.note, /only DockNest can restore it/);
  db.prepare('UPDATE backups SET path=? WHERE id=?').run(`sftp:${target}:/backups/full--${full.backupId}.tar.gz.enc`, full.backupId);
  db.prepare('UPDATE backup_chain_links SET parent_id=? WHERE backup_id=?').run(id(), increment.backupId);
  page = await restore();
  assert.doesNotMatch(page.independent.map(item => item.command).join('\n'), /--chain/, 'the full backup alone when the parent of the newer one is missing');
  assert.ok(page.steps.includes('Open Backups and choose the backup from 17 November 2026, 03:00 UTC. The newer ones cannot be used.'));
  retire(siteId);
});

test('the guide uses the newest backup with a verified file, takes a copy when the main file cannot be used, and says when nothing is usable', async () => {
  const siteId = site('Fallback', { kind: 'docker', containers: ['fallback'], domains: [] }), container = [{ name: '/fallback', image: 'app:1', mounts: [] }], second = secondTarget();
  const older = backup(siteId, container, '2026-11-17T03:00:00.000Z'), newest = backup(siteId, container, '2026-11-18T03:00:00.000Z'), files = page => [older, newest].map(item => byHand(page).includes(item.backupId));
  const verify = (item, value) => db.prepare('UPDATE backups SET verified=? WHERE id=?').run(value, item.backupId);
  let page = await pageOf(siteId);
  assert.deepEqual([files(page), page.lastBackup], [[false, true], '18 November 2026, 03:00 UTC']);
  assert.ok(page.restore.steps.includes('Open Backups and choose the newest backup.'));
  verify(newest, 0);
  page = await pageOf(siteId);
  assert.deepEqual([files(page), page.lastBackup], [[true, false], '17 November 2026, 03:00 UTC'], 'the newest one did not pass its check');
  assert.ok(page.restore.steps.includes('Open Backups and choose the backup from 17 November 2026, 03:00 UTC. The newer ones cannot be used.'));
  copyOf(newest.backupId, second);
  page = await pageOf(siteId);
  assert.deepEqual(files(page), [false, true]);
  assert.match(byHand(page), /\/copies\/BACKUP\/copy--/, 'the copy, because the main file did not pass its check');
  assert.ok(page.restore.steps.includes('Open Backups and choose the newest backup.'));
  verify(newest, 1);
  assert.doesNotMatch(byHand(await pageOf(siteId)), /\/copies\//, 'the main file when it is good');
  db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(newest.backupId, 'gone', now());
  assert.match(byHand(await pageOf(siteId)), /\/copies\/BACKUP\/copy--/, 'the copy when the main file was removed');
  db.prepare('DELETE FROM backup_main_removed').run();
  db.prepare('UPDATE backups SET path=? WHERE id=?').run('/var/lib/docknest/backups/newest.tar.gz.enc', newest.backupId);
  assert.match(byHand(await pageOf(siteId)), /\/copies\/BACKUP\/copy--/, 'the copy when the main file is not on storage this guide lists');
  db.prepare("INSERT INTO retention_operations VALUES(?,'pending',?)").run(newest.backupId, now());
  assert.deepEqual(files(await pageOf(siteId)), [true, false], 'never a backup that is being deleted');
  db.prepare('DELETE FROM retention_operations').run();
  db.prepare('DELETE FROM backup_copies').run();
  for (const item of [older, newest]) verify(item, 0);
  page = await pageOf(siteId);
  assert.deepEqual([page.status, page.statusText, page.lastBackup, page.restore.independent, page.restore.note], ['unusable', 'None of its backups can be used now.', null, undefined, undefined]);
  assert.deepEqual(page.restore.steps, ['None of its backups can be used now: each one is missing, damaged or not verified.', 'If the app still runs, make a new backup.', 'If it does not, run the storage check on the Storage page, then open this guide again.']);
  const guide = buildGuide(await loadInventory(), { version: '3.0.0', appIds: [siteId] });
  assert.equal(guide.fleet.apps[0].lastBackup, 'None that can be used');
  retire(siteId, second);
});

test('the app keys are counted in the backup and the chain the guide uses', async () => {
  const siteId = site('Keyed', { kind: 'docker', containers: ['keyed'], domains: [] }), container = [{ name: '/keyed', image: 'app:1', mounts: [] }], second = secondTarget(), fingerprint = 'b2c3d4e5'.repeat(4);
  const older = backup(siteId, container, '2026-11-17T03:00:00.000Z'), newest = backup(siteId, container, '2026-11-18T03:00:00.000Z');
  const proof = (item, inBackup, reason) => db.prepare("UPDATE backups SET manifest=json_set(manifest,'$.keys',json(?)) WHERE id=?").run(JSON.stringify([{ rule: 'laravel-app-key', location: 'env:keyed', fingerprint, inBackup, ...(reason ? { reason } : {}) }]), item.backupId);
  const verify = (item, value) => db.prepare('UPDATE backups SET verified=? WHERE id=?').run(value, item.backupId), keysOf = async () => { const page = await pageOf(siteId); return [page.keys, page.keyGaps]; };
  db.prepare("INSERT INTO app_keys(site_id,rule_id,location,fingerprint,in_backup,first_seen_at) VALUES(?,'laravel-app-key','env:keyed',?,?,'2026-01-01T00:00:00.000Z')").run(siteId, fingerprint, newest.backupId);
  proof(older, false, 'excluded'); proof(newest, true);
  assert.deepEqual(await keysOf(), ['App keys: 1 of 1 in this backup.', []]);
  verify(newest, 0);
  const [count, gaps] = await keysOf();
  assert.equal(count, 'App keys: 0 of 1 in this backup.', 'the older backup does not hold the key');
  assert.match(gaps[0], /^the key .+ is not in this backup\. The file is in a path this app leaves out of its backups\.$/);
  copyOf(newest.backupId, second);
  assert.deepEqual(await keysOf(), ['App keys: 1 of 1 in this backup.', []], 'the newest backup through its copy');
  db.prepare('DELETE FROM backup_copies').run(); verify(newest, 1);
  chained(older, newest, 'chain-keys');
  proof(older, true); proof(newest, false, 'not-in-package');
  db.prepare('UPDATE app_keys SET in_backup=NULL').run();
  assert.deepEqual(await keysOf(), ['App keys: 1 of 1 in this backup.', []], 'an earlier package of the chain holds it');
  db.prepare("UPDATE app_keys SET fingerprint=?,changed_at='2026-11-19T03:00:00.000Z'").run('c3d4e5f6'.repeat(4));
  assert.match((await keysOf())[1][0], /changed or was first seen after this backup\. Make a new backup\.$/);
  for (const item of [older, newest]) verify(item, 0);
  assert.deepEqual(await keysOf(), [null, []], 'nothing is counted without a usable backup');
  db.prepare('DELETE FROM app_keys').run();
  retire(siteId, second);
});

test('a chain uses the good file of each of its packages', async () => {
  const siteId = site('Chain copies', { kind: 'docker', containers: ['copies'], domains: [] }), container = [{ name: '/copies', image: 'app:1', mounts: [] }], second = secondTarget();
  const full = backup(siteId, container, '2026-11-17T03:00:00.000Z'), increment = backup(siteId, container, '2026-11-18T03:00:00.000Z');
  chained(full, increment, 'chain-copies');
  copyOf(full.backupId, second);
  db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(full.backupId);
  const commands = byHand(await pageOf(siteId));
  assert.match(commands, new RegExp(`/copies/BACKUP/copy--${full.backupId}`));
  assert.match(commands, new RegExp(`/backups/BACKUP/\\S+--${increment.backupId}`));
  db.prepare('DELETE FROM backup_copies').run();
  assert.equal((await pageOf(siteId)).status, 'unusable', 'the later package is of no use without the full backup');
  retire(siteId, second);
});

test('storage the backup leaves out is named before the app is started', async () => {
  const siteId = site('Outside', { kind: 'docker', containers: ['outside'], domains: [] }), made = backup(siteId, [{ name: '/outside', image: 'app:1', mounts: [{ type: 'bind', destination: '/data' }] }], '2026-11-18T03:00:00.000Z');
  const manifest = JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(made.backupId).manifest), save = value => db.prepare('UPDATE backups SET manifest=? WHERE id=?').run(JSON.stringify({ ...manifest, ...value }), made.backupId);
  const place = appId => `/var/lib/docker-backup-manager/external-restore/${appId.slice(0, 8)}/1`, required = { source: '/srv/outside', path: '/srv/outside/media', reason: 'Kept on the NAS', requiredForRestore: true }, cache = { source: '/srv/outside', path: '/srv/outside/cache', reason: 'Can be made again' };
  save({ excludedPaths: [required, cache] });
  let page = await pageOf(siteId), texts = page.restore.independent.map(item => item.text);
  assert.deepEqual(texts.slice(-3), [
    'Put these folders back yourself. The app needs them, and this backup does not hold them: /srv/outside/media. Do not start the app before they are there.',
    'For your information: this backup also leaves out /srv/outside/cache. It is not marked as needed for a restore.',
    'Create the container from its saved snapshot and start it. Ports and networks are set as the expert guide in the package says.',
  ]);
  assert.deepEqual(page.restore.steps.slice(2, 6), [
    { text: `As root on the server you restore to, mount the content of /srv/outside/media read-only at ${place(siteId)}. This backup does not hold it, and DockNest refuses the restore without it. If the content is already on that server, use mount --bind -o ro with its folder there. Add the mount to /etc/fstab too, with the option nofail, so that it is there after a restart. Without nofail, a wrong line can stop the server from booting.`, command: page.restore.steps[2].command },
    'Open Backups and choose the newest backup.',
    { text: 'Choose Restore and the server. Replace {} in Port and directory mappings (JSON) with this, then choose Prepare restore plan.', command: page.restore.steps[4].command, wrap: true },
    'Type the app name and choose Confirm restore. If DockNest still refuses, use the steps without DockNest below.',
  ]);
  assert.deepEqual(JSON.parse(page.restore.steps[4].command), { externalReadOnly: [{ capturedPath: '/srv/outside/media', source: place(siteId) }] });
  assert.equal(page.restore.steps[2].command.replaceAll("'\\\n'", '').replaceAll(' \\\n  ', ' ').replaceAll("'", ''), `mkdir -p ${place(siteId)}\nmount -o ro <disk-or-share> ${place(siteId)}`);
  const twin = site('Outside', { kind: 'docker', containers: ['twin'], domains: [] }), odd = site('../חנות של "דנה" $(x)', { kind: 'docker', containers: ['odd'], domains: [] });
  for (const other of [twin, odd]) db.prepare('UPDATE backups SET manifest=? WHERE id=?').run(JSON.stringify({ ...manifest, excludedPaths: [required] }), backup(other, [{ name: '/other', image: 'app:1', mounts: [] }], '2026-11-18T03:00:00.000Z').backupId);
  const sources = await Promise.all([siteId, twin, odd].map(async appId => JSON.parse((await pageOf(appId)).restore.steps[4].command).externalReadOnly[0].source));
  assert.equal(sources[1], place(twin));
  assert.equal(new Set(sources).size, 3, 'two apps never share a folder');
  for (const source of sources) assert.match(source, /^\/var\/lib\/docker-backup-manager\/external-restore\/[a-zA-Z0-9_-]+\/1$/);
  retire(twin); retire(odd);
  const inventory = loadInventory(), own = inventory.apps.find(item => item.id === siteId), near = { ...own, id: siteId.slice(0, 12) + 'x'.repeat(24) };
  const close = buildGuide({ ...inventory, apps: [...inventory.apps, near] }, { appIds: [siteId, near.id], version: '3.0.0' }).apps.map(item => JSON.parse(item.restore.steps[4].command).externalReadOnly[0].source.split('/').at(-2));
  assert.deepEqual(close, [siteId.slice(0, 13), near.id.slice(0, 13)], 'two apps whose ids start alike get longer folders');
  const mapping = async paths => {
    save({ excludedPaths: paths.map(path => ({ ...required, path })) });
    const lines = readLines(guidePdf(loadInventory(), { appIds: [siteId] })).map(line => line.text.trim()), from = lines.findIndex((line, index) => line === '{' && lines[index + 1].startsWith('"externalReadOnly"')), to = lines.indexOf('}', lines.indexOf(']', from));
    return { lines: lines.slice(from, to + 1), text: (await pageOf(siteId)).restore.steps.find(item => item.wrap).text };
  };
  const long = ['/srv/docker/volumes/family-photos/library/originals-2019-to-2026/raw', '/srv/docker/volumes/family-photos/library/thumbnails'], whole = await mapping(long);
  assert.deepEqual(JSON.parse(whole.lines.join('\n')), { externalReadOnly: long.map((capturedPath, index) => ({ capturedPath, source: place(siteId).replace(/1$/, index + 1) })) }, 'the text of the PDF can be pasted');
  assert.doesNotMatch(whole.text, /join/);
  const joined = async path => JSON.parse((await mapping([path])).lines.join('')).externalReadOnly[0].capturedPath;
  for (const path of ['/srv/תמונות/משפחה', '/srv/עסק 2026/קבצים (חדש)/media', '/srv/фото/été', '/srv/תמונות של המשפחה/כל הקבצים מהשנים האחרונות/מקור', '/srv/two words/' + 'long folder name/'.repeat(12) + 'media']) assert.equal(await joined(path), path, 'the path comes back whole from the text of the PDF');
  const wider = await mapping(['/srv/' + 'long-folder-name/'.repeat(12) + 'media']);
  assert.match(wider.text, /If the PDF shows a path on more than one line, join it again without spaces\.$/);
  save({ excludedPaths: [required, cache] });
  assert.match(await readFile(new URL('../remote/helper/restore.py', import.meta.url), 'utf8'), /^EXTERNAL_RESTORE_ROOT=pathlib\.Path\('\/var\/lib\/docker-backup-manager\/external-restore'\)$/m);
  assert.ok((await pageOf(siteId, { include: { commands: false } })).restore.steps.every(item => !item.command));
  assert.ok(readText((await pdf({ apps: [siteId] })).bytes).includes('Do not start the app before they are there.'));
  save({ backupPlan: { coverage: { excludedPaths: [cache] } } });
  page = await pageOf(siteId); texts = page.restore.independent.map(item => item.text);
  assert.ok(!texts.some(text => text.startsWith('Put these folders back')) && texts.some(text => text.includes('/srv/outside/cache')));
  assert.ok(!page.restore.steps.some(item => JSON.stringify(item).includes('/srv/outside')));
  save({ excludedPaths: [{ ...required, path: '/srv/' + 'long-folder-name/'.repeat(12) + 'media' }] });
  assert.equal((await pdf({ apps: [siteId] })).response.status, 200, 'a long path does not take the PDF away');
  for (const excludedPaths of ['/srv/outside/media', { path: '/srv/outside/media' }, [null], ['/srv/outside/media'], [{ requiredForRestore: true }], [{ path: '/srv/outside/media', requiredForRestore: 'yes' }]]) {
    save({ excludedPaths });
    page = await pageOf(siteId); texts = page.restore.independent.map(item => item.text);
    assert.equal(texts.at(-2), 'DockNest cannot read which folders this backup leaves out. Look for excludedPaths in package/manifest.json and put back what the app needs. Do not start the app before that.', JSON.stringify(excludedPaths));
    assert.ok(page.restore.steps.includes('DockNest cannot read which storage this backup leaves out, so it may refuse the restore. If it does, use the steps without DockNest below.'));
  }
  assert.equal((await request('/runbook')).status, 200);
  retire(siteId);
});

test('folders left out by choice reach the guide with their mode and their volume', async () => {
  const siteId = site('Player', { kind: 'docker', containers: ['player'], domains: [] }), made = backup(siteId, [{ name: '/player', image: 'player:1', mounts: [{ type: 'bind', destination: '/media', leftOut: 'external' }, { type: 'volume', destination: '/scratch', leftOut: 'temporary' }, { type: 'bind', destination: '/config', leftOut: 'unknown' }] }], '2026-11-18T03:00:00.000Z');
  const manifest = JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(made.backupId).manifest), scratch = '/var/lib/docker/volumes/scratch/_data', confirmed = { filesystem: 'ext4', destinations: [] };
  db.prepare('UPDATE backups SET manifest=? WHERE id=?').run(JSON.stringify({ ...manifest, excludedPaths: [{ source: '/mnt/media', path: '/mnt/media', mode: 'external', reason: 'Media', requiredForRestore: true, confirmed, mountType: 'bind' }, { source: scratch, path: scratch, mode: 'temporary', reason: 'Scratch', requiredForRestore: false, confirmed, mountType: 'volume', name: 'scratch', folder: { type: 'folder', uid: 33, gid: 33, mode: 0o770 } }] }), made.backupId);
  const page = await pageOf(siteId), text = byHand(page), texts = page.restore.independent.map(item => item.text);
  assert.doesNotMatch(text, /mount-0-[01]\.tar/); assert.match(text, /mount-0-2\.tar/);
  assert.ok(texts.some(item => item.startsWith('Put these folders back yourself.') && item.includes('/mnt/media') && !item.includes(scratch)));
  assert.ok(texts.some(item => item.startsWith('Make the folders for temporary data.') && item.includes(scratch))); assert.match(text, /install -d -o 33 -g 33 -m 0770/);
  assert.ok(!texts.some(item => item.startsWith('For your information: this backup also leaves out')));
  assert.equal(JSON.parse(page.restore.steps[4].command).externalReadOnly[0].capturedPath, '/mnt/media');
  retire(siteId);
});

test('a backup DockNest refuses to restore by itself says why and leads to the steps without DockNest', async () => {
  const siteId = site('Refused', { kind: 'docker', containers: ['refused'], domains: [] }), made = backup(siteId, [{ name: '/refused', image: 'app:1', mounts: [] }], '2026-11-18T03:00:00.000Z');
  const manifest = JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(made.backupId).manifest), save = value => db.prepare('UPDATE backups SET manifest=? WHERE id=?').run(JSON.stringify({ ...manifest, ...value }), made.backupId);
  const podman = { engine: 'podman', rootless: false }, pair = [...manifest.containers, ...manifest.containers];
  for (const [value, why] of [[{ automaticRestore: 'fixed_ip' }, 'This app uses a fixed IP address, so DockNest cannot restore it automatically.'], [{ runtime: podman, containers: pair }, 'DockNest cannot restore this kind of Podman or rootless backup yet.']]) {
    save(value);
    assert.deepEqual((await pageOf(siteId)).restore.steps, [why, 'Use the steps without DockNest below.']);
  }
  db.prepare('UPDATE backups SET path=? WHERE id=?').run('/var/lib/docknest/backups/refused.tar.gz.enc', made.backupId);
  const page = await pageOf(siteId);
  assert.match(page.restore.steps[1], /^Under Backups, download this backup from its menu, then follow the expert guide: https:\/\/github\.com\/.+\/independent-recovery\.md$/);
  assert.match(page.restore.note, /so this guide has no commands for it\.$/);
  save({ automaticRestore: 'accepted', runtime: podman });
  assert.ok((await pageOf(siteId)).restore.steps.some(text => text.startsWith('Choose Restore')));
  retire(siteId);
});

test('a locked app: the steps with DockNest start with the review it needs', async () => {
  const siteId = site('Locked', { kind: 'docker', containers: ['locked'], domains: [] }), lock = () => db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','recovery_required','capture',?)").run(id(), siteId, now());
  lock();
  assert.deepEqual((await pageOf(siteId)).restore.steps, ['Open DockNest and sign in.', 'Open Apps and choose Locked.', 'Choose Review recovery and finish it. DockNest refuses to restore or back up this app until then. The review needs the server to answer.', 'Make a backup first: there is none yet.']);
  backup(siteId, [{ name: '/locked', image: 'app:1', mounts: [] }], '2026-11-18T03:00:00.000Z');
  const steps = (await pageOf(siteId)).restore.steps;
  assert.equal(steps[2], 'Choose Review recovery and finish it. DockNest refuses to restore or back up this app until then. The review needs the server to answer. If the server is gone for good, skip the review: an administrator opens the menu of the backup named below and chooses Restore to another server. If DockNest refuses that too, use the steps without DockNest below.');
  assert.ok(steps.findIndex(text => text.startsWith('Choose Restore')) > 2);
  assert.equal((await pageOf(siteId)).down.at(-1), 'This app needs recovery. If its server is gone for good, an administrator opens the menu of a backup under Backups and chooses Restore to another server.');
  assert.match((await pageOf(siteId, { include: { commands: false } })).restore.steps[2], /If DockNest refuses that too, use the expert guide below\.$/);
  db.prepare("UPDATE jobs SET type='restore' WHERE site_id=? AND status='recovery_required'").run(siteId);
  assert.match((await pageOf(siteId)).restore.steps[2], /The review needs the server to answer\. If it does not, use the steps without DockNest below\.$/, 'an interrupted restore cannot be restored elsewhere');
  const offered = async () => (await pageOf(siteId)).down.some(text => text.includes('another server'));
  assert.equal(await offered(), false, 'DockNest does not offer it for a restore that stopped');
  db.prepare("UPDATE jobs SET type='backup',details=? WHERE site_id=? AND status='recovery_required'").run(JSON.stringify({ moveId: id() }), siteId);
  assert.equal(await offered(), false, 'nor for a backup that belongs to a move');
  db.prepare("UPDATE jobs SET status='failed' WHERE site_id=? AND status='recovery_required'").run(siteId);
  assert.ok(!(await pageOf(siteId)).restore.steps.some(text => text.includes('Review recovery')));
  assert.equal(await offered(), false, 'nor for an app that is not locked');
  assert.equal((await pageOf(siteId)).down.at(-1), 'If the server is lost, restore the app on a new server with the steps below.');
  db.prepare('UPDATE backups SET verified=0 WHERE site_id=?').run(siteId);
  assert.equal((await pageOf(siteId)).down.at(-1), 'None of its backups can be used now. If the server is lost, this guide cannot bring the app back.');
  db.prepare('DELETE FROM backups WHERE site_id=?').run(siteId);
  assert.equal((await pageOf(siteId)).down.at(-1), 'There is no backup of it yet. If the server is lost, this guide cannot bring the app back.');
  retire(siteId);
});

test('only a change to the inventory routes compares the digest; other changes leave it alone', async () => {
  await pdf({ apps: allApps });
  const check = () => JSON.parse(db.prepare("SELECT value FROM settings WHERE key='runbook_check'").get().value);
  db.prepare('UPDATE servers SET note=? WHERE id=?').run('Changed outside the API', server);
  db.prepare('UPDATE servers SET name=? WHERE id=?').run('web-renamed', server);
  assert.equal((await request(`/runbook/apps/${shop}/login-note`, { body: { note: '' } })).status, 200);
  await settle();
  assert.equal(check().outdated, false, 'a login note is not an inventory change');
  assert.equal((await request('/runbook/notes', { body: { notes: 'Ask Dana at dana@example.com.' } })).status, 200);
  await settle();
  assert.equal(check().outdated, true, 'the note route compares');
  db.prepare('UPDATE servers SET name=? WHERE id=?').run('web-1', server);
});

test('the restore order puts the app that owns a shared database first', () => {
  const apps = [{ id: 'a', name: 'Shop', containers: ['shop-web'] }, { id: 'b', name: 'Database', containers: ['main-db'] }, { id: 'c', name: 'Docs', containers: [] }];
  assert.deepEqual(restoreOrder(apps, [{ appIds: ['a', 'b'], kind: 'database', via: 'main-db' }]).map(item => [item.name, item.reason]), [
    ['Database', 'Restore it first: Shop uses its database.'],
    ['Shop', 'Restore it after Database: it uses that database.'],
    ['Docs', 'It does not depend on another app.'],
  ]);
  assert.deepEqual(restoreOrder(apps, [{ appIds: ['a', 'b'], kind: 'network', via: 'proxy' }]).map(item => item.name), ['Shop', 'Database', 'Docs'], 'a network-only link does not order');
});

for (const [name, kind, via] of [['a shared folder', 'volume', '/srv/shared'], ['depends_on', 'link', 'main-db']]) test(`${name} between two apps does not hide the database from the restore order`, () => {
  const apps = [{ id: 'a', name: 'Shop', containers: ['shop-web'] }, { id: 'b', name: 'Database', containers: ['main-db'] }];
  const link = { appIds: ['a', 'b'], kind, via, details: [{ kind, via }, { kind: 'database', via: 'main-db' }] };
  assert.deepEqual(restoreOrder(apps, [link]).map(item => item.reason), ['Restore it first: Shop uses its database.', 'Restore it after Database: it uses that database.']);
  assert.deepEqual(restoreOrder(apps, [{ ...link, details: [{ kind, via }] }]).map(item => item.name), ['Shop', 'Database'], 'no database: no order');
});

test('the emergency kit section says K of N and the labels only when the split is on', async () => {
  const split = splitEmergencyKit({ k: 2, n: 3, labels: ['Sister', 'Brother', 'Lawyer'] }, administrator);
  const guide = buildGuide(await loadInventory(), { version: '3.0.0' });
  assert.equal(guide.fleet.kit.summary, 'Split between trusted people: any 2 of these 3 people together can open it.');
  assert.deepEqual(guide.fleet.kit.holders, ['Sister', 'Brother', 'Lawyer']);
  assert.ok(guide.fleet.kit.details[0].includes(split.digest.slice(0, 4)));
  const text = readText((await pdf({ apps: [shop] })).bytes);
  assert.ok(text.includes('any 2 of these 3 people') && text.includes('Lawyer'));
  for (const part of split.parts) assert.ok(!text.includes(part.words.split(' ').slice(0, 3).join(' ')), 'never a part');
  db.prepare('UPDATE emergency_keys SET retired_at=? WHERE retired_at IS NULL').run(now());
  assert.equal(buildGuide(await loadInventory(), { version: '3.0.0' }).fleet.kit.summary, 'One kit, opened with your recovery passphrase.');
});

test('after each Self Backup a redacted copy is written next to the kit and replaces the older one', async () => {
  assert.deepEqual(COPY_OPTIONS, { addresses: false, logins: false, commands: true, tests: true, schedules: true, notes: true, appNotes: true });
  saveSelfBackupSettings({ enabled: false, schedule: '0 3 * * *', timezone: 'UTC', passphrase: randomBytes(32).toString('base64url'), recoverySecretSaved: true }, administrator);
  const copies = () => [...fixture.files.keys()].filter(name => /^\/backups\/BACKUP\/docknest-recovery\/recovery-guide_[0-9TZ_-]+--[0-9a-f-]{36}\.pdf$/.test(name));
  await pdf({ apps: [shop], include: { logins: true, addresses: true } });
  enqueueSelfBackup(administrator); assert.equal(await executeSelfBackup(claimSelfBackup()), true);
  assert.equal(copies().length, 1);
  const first = copies()[0], text = readText(fixture.files.get(first));
  for (const secret of [SECRET, LOGIN_NOTE, '198.51.100.9', `${STORAGE_ADDRESS}:${fixture.options.port}`, fixture.options.username, 'Contains secrets']) assert.ok(!text.includes(secret), 'the copy has no address or login');
  for (const expected of ['Shop', 'בלוג', 'Docs', 'Wiki', '<storage-password>']) assert.ok(text.includes(expected), expected);
  assert.deepEqual(guideCopies().map(item => item.path), [`sftp:${target}:${first}`]);
  await new Promise(resolve => setTimeout(resolve, 1100));
  enqueueSelfBackup(administrator); assert.equal(await executeSelfBackup(claimSelfBackup()), true);
  assert.equal(copies().length, 1, 'the newer copy replaced the older one');
  assert.notEqual(copies()[0], first);
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE action='runbook.copy_written'").get());
});

test('a newest backup on a local folder, a cloud drive or across both still gives a guide with honest steps and no login', async () => {
  const destination = (name, authType, kind, settings, credential) => {
    const targetId = id();
    db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, `${kind}.invalid`, 1, '', 'not-sftp', authType, seal(credential), '/docknest', 0, 'connected', now(), now());
    db.prepare('INSERT INTO storage_target_settings VALUES(?,?,?)').run(targetId, kind, JSON.stringify(settings));
    return targetId;
  };
  const DRIVE_TOKEN = 'ya29.fixture-drive-token', SMB_PASSWORD = 'fixture-smb-obscured';
  const disk = destination('USB disk', 'local', 'folder', { path: '/backups/usb', sameDisk: false }, '{}');
  const drive = destination('Team drive', 'rclone', 'rclone', { backend: 'drive', account: 'owner@example.invalid' }, JSON.stringify({ token: { access_token: DRIVE_TOKEN } }));
  const share = destination('Office share', 'rclone', 'rclone', { backend: 'smb', host: 'nas.example.invalid', port: 1445, domain: 'FIXTUREHOME', share: 'family-backups' }, JSON.stringify({ username: 'fixture-user', passwordObscured: SMB_PASSWORD }));
  const container = name => [{ name: '/' + name, image: name + ':1', mounts: [{ type: 'bind', destination: '/data' }] }];
  const placed = (name, targetId, scheme, at = '2026-11-20T03:00:00.000Z') => {
    const siteId = site(name, { kind: 'docker', containers: [name.toLowerCase()], domains: [] }), made = backup(siteId, container(name.toLowerCase()), at);
    db.prepare('UPDATE backups SET path=? WHERE id=?').run(`${scheme}:${targetId}:/docknest/BACKUP/web-1--${server}/${siteId}/backup_2026-11-20_03-00-00Z--${made.backupId}.tar.gz.enc`, made.backupId);
    db.prepare('INSERT INTO site_storage VALUES(?,?,?)').run(siteId, targetId, now());
    return { siteId, ...made };
  };
  const onDisk = placed('Photos', disk, 'folder'), onDrive = placed('Recipes', drive, 'rclone'), onShare = placed('Ledger', share, 'rclone');
  const mixedSite = site('Mixed', { kind: 'docker', containers: ['mixed'], domains: [] });
  const full = backup(mixedSite, container('mixed'), '2026-11-19T03:00:00.000Z'), increment = backup(mixedSite, container('mixed'), '2026-11-20T03:00:00.000Z');
  db.prepare('UPDATE backups SET path=? WHERE id=?').run(`folder:${disk}:/docknest/BACKUP/web-1--${server}/${mixedSite}/backup_2026-11-19_03-00-00Z--${full.backupId}.tar.gz.enc`, full.backupId);
  db.prepare('UPDATE backups SET path=? WHERE id=?').run(`rclone:${drive}:/docknest/BACKUP/web-1--${server}/${mixedSite}/backup_2026-11-20_03-00-00Z--${increment.backupId}.tar.gz.enc`, increment.backupId);
  chained(full, increment, 'chain-mixed');
  db.prepare('INSERT INTO site_storage_copies VALUES(?,?,NULL,?)').run(onDisk.siteId, drive, now());
  db.prepare('INSERT INTO app_notes(site_id,body,review_by,updated_at,updated_by) VALUES(?,?,NULL,?,?)').run(onDisk.siteId, 'The photo disk is the grey one on the shelf.', now(), administrator);

  const response = await request('/runbook');
  assert.equal(response.status, 200);
  const page = await response.json(), text = JSON.stringify(page), app = name => page.guide.apps.find(item => item.name === name), commands = name => unfold(app(name).restore.independent.map(item => item.command).join('\n'));
  for (const secret of [DRIVE_TOKEN, SMB_PASSWORD, 'fixture-user', 'nas.example.invalid', 'owner@example.invalid', 'family-backups', 'FIXTUREHOME']) assert.ok(!text.includes(secret), 'no login or address of a cloud drive');
  const mount = `/mnt/docknest-${disk.slice(0, 8)}`, driveRemote = `docknest-${drive.slice(0, 8)}`, shareRemote = `docknest-${share.slice(0, 8)}`;
  assert.ok(app('Photos').restore.independent.some(item => item.text.includes(mount) && item.text.includes('USB disk')), 'the folder is mounted on the new server first');
  assert.match(commands('Photos'), new RegExp(`^cp '?${mount}/docknest/BACKUP/web-1--${server}/${onDisk.siteId}/backup_\\S+--${onDisk.backupId}\\.tar\\.gz\\.enc'? '?/root/docknest-restore/`, 'm'));
  assert.ok(!commands('Photos').includes('sftp://') && !commands('Photos').includes('--hostpubsha256'), 'a folder is never fetched as SFTP');
  assert.match(commands('Recipes'), /sha256sum -c -/, 'rclone is checked against its published checksum');
  assert.ok(app('Recipes').restore.independent.some(item => item.text.includes(driveRemote) && item.text.includes('Team drive')), 'rclone is connected under the named remote');
  assert.match(commands('Recipes'), new RegExp(`^rclone copyto '?${driveRemote}:docknest/BACKUP/web-1--${server}/${onDrive.siteId}/backup_\\S+ '?/root/docknest-restore/`, 'm'));
  assert.match(commands('Ledger'), new RegExp(`^rclone copyto '${shareRemote}:<storage-share>/docknest/BACKUP/web-1--${server}/${onShare.siteId}/`, 'm'), 'the share name is a placeholder without addresses');
  assert.match(commands('Mixed'), new RegExp(`^cp '?${mount}/docknest/BACKUP/\\S+--${full.backupId}\\.tar\\.gz\\.enc`, 'm'));
  assert.match(commands('Mixed'), new RegExp(`^rclone copyto '?${driveRemote}:docknest/BACKUP/\\S+--${increment.backupId}\\.tar\\.gz\\.enc`, 'm'));
  assert.match(commands('Mixed'), /decrypt-backup\.js --chain/);
  assert.equal(commands('Mixed').match(/sha256sum -c -/g).length, 1, 'rclone is installed once per app page');
  assert.deepEqual(['USB disk', 'Team drive'].map(name => page.guide.fleet.storage.find(item => item.name === name)).map(item => [item.name, item.kind, item.holds]), [['USB disk', 'Local folder', ['the main backup of Photos', 'a part of the main backup of Mixed']], ['Team drive', 'Cloud drive or network share', ['the main backup of Recipes', 'a part of the main backup of Mixed']]]);
  assert.equal(page.guide.fleet.storage.find(item => item.name === 'Team drive').next, 'Copies of new backups of Photos go here.', 'a planned copy is not said to be there');
  assert.ok(page.guide.startHere.storage.some(item => item.text.includes('USB disk') && item.text.includes('/backups/usb')), 'DockNest gets the same folder again');
  const withAddresses = buildGuide(await loadInventory(), { version: '3.0.0', appIds: [onShare.siteId], include: { addresses: true } });
  assert.match(unfold(withAddresses.apps[0].restore.independent.map(item => item.command).join('\n')), new RegExp(`rclone copyto '?${shareRemote}:family-backups/docknest/`));
  assert.ok(withAddresses.apps[0].restore.independent.some(item => item.text.includes('the server nas.example.invalid, port 1445, domain FIXTUREHOME')));
  const pdfText = readText((await pdf({ apps: [onDisk.siteId, onDrive.siteId, onShare.siteId, mixedSite], include: { logins: true, addresses: true } })).bytes);
  for (const secret of [DRIVE_TOKEN, SMB_PASSWORD]) assert.ok(!pdfText.includes(secret), 'the PDF never prints a cloud drive login');
  assert.ok(pdfText.includes(mount) && pdfText.includes(driveRemote));
  assert.ok(pdfText.includes('Notes from your team') && pdfText.includes('The photo disk is the grey one on the shelf.'), 'app notes still print');
  for (const siteId of [onDisk.siteId, onDrive.siteId, onShare.siteId, mixedSite]) db.prepare('INSERT INTO site_archives VALUES(?,?)').run(siteId, now());
});

test('the guide says where the backups it uses are, whatever the default storage is', async () => {
  const cloud = id(), vault = secondTarget(), kind = [{ name: '/one', image: 'app:1', mounts: [] }], add = name => site(name, { kind: 'docker', containers: [name.toLowerCase()], domains: [] });
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(cloud, 'Cloud S3', 's3.example.invalid', 443, '', 'not-sftp', 's3-access-key', seal('{}'), 'docknest', 0, 'connected', now(), now());
  db.prepare('INSERT INTO storage_target_settings VALUES(?,?,?)').run(cloud, 's3', JSON.stringify({ endpoint: 'https://s3.example.invalid', region: 'eu-west-1', bucket: 'fixture-bucket', pathStyle: true }));
  const main = (siteId, targetId) => db.prepare('INSERT INTO site_storage VALUES(?,?,?)').run(siteId, targetId, now()), move = (made, scheme, targetId) => db.prepare('UPDATE backups SET path=? WHERE id=?').run(`${scheme}:${targetId}:/docknest/BACKUP/x/backup--${made.backupId}.tar.gz.enc`, made.backupId);
  const tell = appIds => { const guide = buildGuide(loadInventory(), { version: '3.0.0', appIds }); return { guide, holds: Object.fromEntries(guide.fleet.storage.map(item => [item.name, item.holds.filter(text => !text.includes('recovery kit'))])), next: Object.fromEntries(guide.fleet.storage.filter(item => item.next).map(item => [item.name, item.next])), fetch: guide.apps.map(page => page.restore.independent?.map(item => item.text).find(text => text.startsWith('Make a private folder'))) }; };
  const atlas = add('Atlas'), one = backup(atlas, kind, '2026-11-20T03:00:00.000Z');
  main(atlas, cloud); move(one, 's3', cloud);
  let told = tell([atlas]);
  assert.deepEqual([told.holds['Cloud S3'], told.holds['Home storage'], told.next], [['the main backups'], [], {}]);
  assert.deepEqual(told.fetch, ['Make a private folder for this app and download its backup from Cloud S3 into it.']);
  assert.ok(told.guide.startHere.storage.some(item => item.text.startsWith('Check from the server that Cloud S3 answers.')) && !JSON.stringify(told.guide.startHere.storage).includes('Home storage answers'));
  const text = readText(guidePdf(loadInventory(), { appIds: [atlas] })).replace(/\s+/g, ' ');
  assert.match(text, /Cloud S3 S3 bucket the main backups/);
  assert.match(text, /download its backup from Cloud S3 into it\./);
  const beta = add('Beta'), two = backup(beta, kind, '2026-11-20T03:00:00.000Z');
  told = tell([atlas, beta]);
  assert.deepEqual([told.holds['Cloud S3'], told.holds['Home storage']], [['the main backup of Atlas'], ['the main backup of Beta']]);
  db.prepare('INSERT INTO site_storage_copies VALUES(?,?,NULL,?)').run(atlas, vault, now());
  told = tell([atlas, beta]);
  assert.deepEqual([told.holds['Second storage'], told.next['Second storage']], [[], 'Copies of new backups of Atlas go here.']);
  copyOf(one.backupId, vault);
  told = tell([atlas, beta]);
  assert.deepEqual([told.holds['Second storage'], told.next], [['the off-site copy of Atlas'], {}]);
  db.prepare("UPDATE backup_copies SET status='failed' WHERE backup_id=?").run(one.backupId);
  assert.deepEqual(tell([atlas, beta]).holds['Second storage'], [], 'a copy that is not verified is not promised');
  db.prepare("UPDATE backup_copies SET status='verified' WHERE backup_id=?").run(one.backupId);
  db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(one.backupId);
  told = tell([atlas, beta]);
  assert.deepEqual([told.holds['Cloud S3'], told.next['Cloud S3'], told.holds['Second storage'], told.fetch[0]], [[], 'New backups of Atlas go here.', ['the off-site copy of Atlas'], 'Make a private folder for this app and download its backup from Second storage into it.'], 'only the copy can be used');
  const spare = secondTarget(), leaving = targetId => db.prepare("UPDATE backup_copies SET delete_state='pending' WHERE backup_id=? AND target_id=?").run(one.backupId, targetId), place = targetId => buildGuide(loadInventory(), { version: '3.0.0', appIds: [atlas] }).fleet.storage[loadInventory().storage.findIndex(item => item.id === targetId)].holds;
  copyOf(one.backupId, spare); leaving(spare);
  assert.deepEqual([place(vault), place(spare)], [['the off-site copies'], []], 'a spare copy that is being deleted is not promised');
  db.prepare('DELETE FROM backup_copies WHERE target_id=?').run(spare); db.prepare('DELETE FROM storage_targets WHERE id=?').run(spare); leaving(vault);
  told = tell([atlas]);
  assert.deepEqual([told.fetch[0], told.holds['Second storage']], ['Make a private folder for this app and download its backup from Second storage into it.', ['the off-site copies']], 'the file the guide uses is always counted');
  const keys = () => buildGuide(loadInventory(), { version: '3.0.0', appIds: [atlas] }).apps[0].restore.independent[0].text;
  assert.equal(keys(), 'Check the key of the storage server for Second storage against the one DockNest pinned. Nothing is sent before it matches.', 'two SFTP storages');
  assert.equal(buildGuide({ ...loadInventory(), storage: loadInventory().storage.filter(item => item.id === vault) }, { version: '3.0.0', appIds: [atlas] }).apps[0].restore.independent[0].text, "Check the storage server's key against the one DockNest pinned. Nothing is sent before it matches.");
  const three = backup(beta, kind, '2026-11-21T03:00:00.000Z');
  chained(two, three, 'chain-beta'); move(three, 's3', cloud); main(beta, cloud); copyOf(two.backupId, vault);
  told = tell([beta]);
  assert.deepEqual([told.holds['Home storage'], told.holds['Cloud S3'], told.holds['Second storage']], [['a part of the main backup of Beta'], ['a part of the main backup of Beta'], ['a part of the off-site copy of Beta']]);
  assert.match(told.fetch[0], new RegExp(`^Make a private folder for this app and download its backup into it\\. Its files are on more than one storage: Home storage holds \\S+--${two.backupId}\\.tar\\.gz\\.enc; Cloud S3 holds backup--${three.backupId}\\.tar\\.gz\\.enc\\.$`));
  const fresh = add('Fresh'); main(fresh, vault);
  assert.deepEqual([tell([fresh]).holds['Second storage'], tell([fresh]).next], [[], { 'Second storage': 'New backups of Fresh go here.' }]);
  retire(atlas); retire(beta); retire(fresh, vault); db.prepare('DELETE FROM storage_targets WHERE id=?').run(cloud);
});

test('the page never shows a raw program error when the guide cannot be made', async () => {
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('broken-target', 'Broken', 's3.invalid', 443, '', 'not-sftp', 's3-access-key', seal('{}'), 'x', 0, 'connected', now(), now());
  const broken = site('Broken', { kind: 'docker', containers: ['broken'], domains: [] }), made = backup(broken, [], '2026-11-21T03:00:00.000Z');
  db.prepare('UPDATE backups SET path=? WHERE id=?').run(`s3:broken-target:x/BACKUP/b/${made.backupId}.tar.gz.enc`, made.backupId);
  const response = await request('/runbook'), body = await response.json();
  assert.equal(response.status, 500);
  assert.equal(body.error, 'DockNest could not put the Recovery Guide together. Nothing was changed. Try again, and if it keeps failing, check the DockNest log.');
  assert.ok(printed.includes('Recovery Guide could not be built (ERR_INVALID_URL)'), 'the log says what failed');
  const failedPdf = await pdf({ apps: [broken] });
  assert.equal(failedPdf.response.status, 500);
  assert.equal(JSON.parse(failedPdf.bytes.toString()).error, 'The PDF could not be created. Nothing was saved. Try again.');
  assert.ok(printed.includes('Recovery Guide PDF could not be built (ERR_INVALID_URL)'));
  assert.ok(!printed.some(line => line.includes('Invalid URL')), 'never the error message, which may hold a path or a host');
  db.prepare('INSERT INTO site_archives VALUES(?,?)').run(broken, now());
  db.prepare("DELETE FROM storage_targets WHERE id='broken-target'").run();
});

test('no secret reaches the logs, the audit trail, job details or settings', async () => {
  await settle();
  const stored = JSON.stringify([db.prepare('SELECT * FROM audit_events').all(), db.prepare('SELECT * FROM jobs').all(), db.prepare('SELECT * FROM settings').all(), db.prepare('SELECT * FROM runbook_state').all()]);
  for (const secret of [SECRET, LOGIN_NOTE, 'fixture-private-key']) {
    assert.ok(!stored.includes(secret), 'not in the database');
    assert.ok(!printed.some(line => line.includes(secret)), 'not printed');
  }
  listener.close(); await fixture.close();
});
