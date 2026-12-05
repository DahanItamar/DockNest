import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-recovery-urls-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
test.after(() => listener.close());
const base = `http://127.0.0.1:${listener.address().port}/api`;
const at = new Date('2026-12-01T08:00:00.000Z').toISOString();

const userId = randomUUID(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(userId, userId + '@example.invalid', 'fixture', 'fixture', '[]', at, 'operator', 'operator');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), userId, 'csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
const put = async (siteId, body) => { const response = await fetch(`${base}/sites/${siteId}/check-urls`, { method: 'PUT', headers: { Cookie: 'dbm_session=' + token, Origin: process.env.APP_ORIGIN, 'x-csrf-token': 'csrf', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };

const serverId = randomUUID();
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'srv', '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), at);
const config = { kind: 'docker', containers: ['shop'], stagingRoot: '/var/lib/docknest', healthUrl: 'http://127.0.0.1:3000/', domains: ['shop.example.invalid'], maintenance: { required: true, directory: '/var/lib/docknest/maintenance/x', healthUrl: 'http://127.0.0.1:3000/', publicUrl: 'https://shop.example.invalid/dashboard/' } };
const site = (status, extra = {}) => {
  const siteId = randomUUID();
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, 'shop-' + siteId.slice(0, 6), JSON.stringify({ ...config, ...extra }), at);
  if (status) db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'backup',?,?,?,'{}')").run(randomUUID(), siteId, status, status, at);
  return siteId;
};
const saved = siteId => JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(siteId).config);

test('a locked app takes new health and public URLs, used by Review recovery and later backups, and the change is audited', async () => {
  const siteId = site('recovery_required');
  const result = await put(siteId, { healthUrl: 'http://127.0.0.1:3000/ping', publicUrl: 'https://shop.example.invalid/' });
  assert.equal(result.status, 200);
  const next = saved(siteId);
  assert.equal(next.healthUrl, 'http://127.0.0.1:3000/ping');
  assert.equal(next.maintenance.healthUrl, 'http://127.0.0.1:3000/ping');
  assert.equal(next.maintenance.publicUrl, 'https://shop.example.invalid/');
  assert.deepEqual(next.containers, ['shop']);
  assert.equal(next.maintenance.directory, config.maintenance.directory);
  const audit = db.prepare("SELECT detail FROM audit_events WHERE target=? AND action='site.update'").get(siteId);
  assert.deepEqual(JSON.parse(audit.detail).probeTargetsChanged, ['healthUrl', 'maintenanceHealthUrl', 'maintenancePublicUrl']);
});

test('only the health URL may change when the public URL is left out', async () => {
  const siteId = site('recovery_required');
  assert.equal((await put(siteId, { healthUrl: 'http://127.0.0.1:3000/health' })).status, 200);
  assert.equal(saved(siteId).maintenance.publicUrl, config.maintenance.publicUrl);
});

test('the shortcut is refused for an app that is not waiting for Review recovery, for static websites, and for anything but the two URLs', async () => {
  for (const status of [null, 'running', 'queued', 'failed']) assert.equal((await put(site(status), { healthUrl: 'http://127.0.0.1:3000/ping' })).status, 409, String(status));
  assert.equal((await put(site('recovery_required', { kind: 'static', containers: [] }), { healthUrl: 'http://127.0.0.1:3000/ping' })).status, 400);
  const siteId = site('recovery_required');
  assert.equal((await put(siteId, { healthUrl: 'http://127.0.0.1:3000/ping', containers: ['other'] })).status, 400);
  assert.equal((await put(siteId, { healthUrl: '' })).status, 400);
  assert.equal((await put(siteId, { healthUrl: 'http://127.0.0.1:3000/ping', publicUrl: '' })).status, 400);
  assert.equal((await put(siteId, { healthUrl: 'http://user:secret@127.0.0.1:3000/' })).status, 400);
  assert.deepEqual(saved(siteId), config);
});
