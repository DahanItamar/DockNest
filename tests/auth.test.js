import { listenAllowed } from './listen-allowed.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
const temp = await mkdtemp(path.join(tmpdir(), 'dbm-auth-'));
process.env.DATA_DIR = temp;
process.env.BACKUP_DIR = path.join(temp, 'backups');
process.env.MASTER_KEY_FILE = path.join(temp, 'master.key');
process.env.SETUP_TOKEN_FILE = path.join(temp, 'setup.token');
process.env.SECURE_COOKIES = 'false';
process.env.NODE_ENV = 'test';
process.env.APP_ORIGIN = 'http://127.0.0.1:3000';
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await writeFile(process.env.SETUP_TOKEN_FILE, 'integration-test-setup-token');
const { app } = await import('../src/server.js');
const { db } = await import('../src/db.js');
const { totp, passwordVerify, seal, open, verifyTotp } = await import('../src/crypto.js');
const server = await listenAllowed(app);
const base = `http://127.0.0.1:${server.address().port}/api`;
let cookie = '', csrfToken = '';
async function request(route, body, options = {}) {
  const response = await fetch(base + route, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: process.env.APP_ORIGIN, ...(cookie ? { Cookie: cookie } : {}), ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}), ...options.headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, data: await response.json().catch(() => null), cookie: response.headers.get('set-cookie') };
}
test('setup, mandatory 2FA, sessions, CSRF, replay protection and one-use recovery', async () => {
  assert.equal((await request('/state')).status, 401);
  assert.equal((await request('/backups/no-id/download')).status, 401);
  const credentials = { email: 'owner@example.org', password: 'auth-test-1234' };
  assert.equal((await request('/auth/setup', { ...credentials, setupToken: 'wrong-token' })).status, 403);
  assert.equal((await request('/auth/setup', { ...credentials, setupToken: 'integration-test-setup-token' }, { headers: { Origin: 'https://attacker.invalid' } })).status, 403);
  const setup = await request('/auth/setup', { ...credentials, setupToken: ' integration-test-setup-token\n' });
  assert.equal(setup.status, 201, 'the setup token is accepted when it is pasted with surrounding whitespace');
  assert.equal((await request('/auth/status')).data.authenticated, false);
  const stored = db.prepare('SELECT * FROM users').get();
  assert.notEqual(stored.totp_secret, setup.data.secret);
  assert.equal(passwordVerify(credentials.password, stored.password_hash), true);
  const enrollmentLifetime = db.prepare('SELECT expires_at FROM login_challenges WHERE user_id=?').get(stored.id).expires_at - Date.now();
  assert.ok(enrollmentLifetime > 25 * 60_000, 'the enrollment page leaves time to scan the QR code and save the recovery codes');
  assert.equal((await request('/auth/verify', { challenge: setup.data.challenge, code: setup.data.recoveryCodes[0] })).status, 401, 'recovery codes cannot bypass first enrollment');
  const code = totp(setup.data.secret);
  const verified = await request('/auth/verify', { challenge: setup.data.challenge, code });
  assert.equal(verified.status, 200);
  assert.match(verified.cookie, /HttpOnly/);
  assert.match(verified.cookie, /SameSite=Strict/);
  assert.match(verified.cookie, /dbm_device=[^;]+;[^,]*Max-Age=2592000/, 'a full sign-in leaves the known-device cookie for 30 days');
  cookie = verified.cookie.split(';')[0]; csrfToken = verified.data.csrfToken;
  assert.equal((await request('/state')).status, 200);
  const spent = await request('/auth/verify', { challenge: setup.data.challenge, code });
  assert.equal(spent.status, 401);
  assert.equal(spent.data.code, 'CHALLENGE_EXPIRED', 'a spent or expired challenge says so instead of looking like a wrong code');
  assert.equal((await request('/servers', {}, { headers: { 'x-csrf-token': '' } })).status, 403);
  const added = await request('/servers', { name: 'Test Linux host', host: '127.0.0.1', port: 22, username: 'root', privateKey: '-----BEGIN PRIVATE KEY-----\n' + 'x'.repeat(80) + '\n-----END PRIVATE KEY-----', hostKey: 'ab'.repeat(32) });
  assert.equal(added.status, 201);
  const state = await request('/state');
  assert.equal(state.data.servers[0].private_key, undefined);
  assert.equal(state.data.servers[0].privateKey, undefined);
  assert.equal(state.data.servers[0].hostKey, 'ab'.repeat(32));
  assert.equal((await request('/auth/logout', {})).status, 204);
  assert.equal((await request('/state')).status, 401);
  cookie = ''; csrfToken = '';
  const login = await request('/auth/login', credentials);
  assert.equal(login.status, 200);
  assert.equal((await request('/state')).status, 401, 'password alone does not authenticate');
  const reused = await request('/auth/verify', { challenge: login.data.challenge, code });
  assert.equal(reused.status, 401, 'TOTP cannot be reused');
  assert.equal(reused.data.code, 'CODE_REUSED', 'a used code says so instead of looking wrong');
  const recovery = await request('/auth/verify', { challenge: login.data.challenge, code: setup.data.recoveryCodes[0] });
  assert.equal(recovery.status, 200);
  const secondLogin = await request('/auth/login', credentials);
  assert.equal((await request('/auth/verify', { challenge: secondLogin.data.challenge, code: setup.data.recoveryCodes[0] })).status, 401);
});
test('all private API routes reject anonymous and forged sessions before reading data or running operations', async () => {
  const routes = [
    ['GET','/state'], ['GET','/servers/example/discover'], ['GET','/jobs/example'], ['GET','/backups/example/download'],
    ['POST','/servers'], ['PATCH','/servers/example'], ['POST','/servers/example/test'], ['GET','/servers/onboarding'], ['POST','/servers/prepare-key'], ['POST','/servers/connect'],
    ['POST','/sites'], ['PATCH','/sites/example'], ['POST','/sites/example/policy'], ['POST','/sites/example/backup'],
    ['POST','/jobs/example/recovery'], ['POST','/backups/example/pin'], ['POST','/backups/example/restore-plan'], ['POST','/backups/example/restore'],
    ['PATCH','/maintenance'], ['POST','/sites/example/maintenance'], ['POST','/sites/example/maintenance/setup'],
    ['GET','/access'], ['POST','/access/invitations'], ['POST','/access/users/example/invitation'], ['POST','/access/users/example/revoke'],
    ['POST','/access/invitations/example/revoke'], ['POST','/access/password'],
    ['POST','/auth/activity'], ['POST','/auth/reauth'], ['POST','/auth/logout'], ['GET','/unknown-private-route'],
  ];
  for(const cookie of ['', 'dbm_session='+ 'a'.repeat(43)]){
    for(const [method,route] of routes){
      const response=await fetch(base+route,{method,headers:{Origin:process.env.APP_ORIGIN,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(method==='GET'?{}:{body:'{}'})});
      assert.equal(response.status,401,`${method} ${route} must require a valid session`);
      assert.equal((await response.json()).user,undefined);
    }
  }
});

test('local loopback aliases work while foreign, missing and production alias origins remain blocked', async () => {
  const { allowedOrigins } = await import('../src/config.js');
  assert.deepEqual([...allowedOrigins('http://127.0.0.1:3000',true)],['http://127.0.0.1:3000']);
  assert.deepEqual([...allowedOrigins('https://backup.example.org',false)],['https://backup.example.org']);
  for(const Origin of ['http://localhost:3000','http://127.0.0.1:3000']){
    assert.equal((await request('/auth/login',{password:'wrong'},{headers:{Origin}})).status,401);
  }
  for(const Origin of ['http://localhost:3001','http://localhost.attacker.invalid:3000','https://localhost:3000','null','']){
    assert.equal((await request('/auth/login',{password:'wrong'},{headers:{Origin}})).status,403);
  }
});

test('authenticated secret encryption and RFC 6238 counter vector', () => {
  const value = seal('private ssh material'); assert.equal(open(value), 'private ssh material');
  const tampered = Buffer.from(value, 'base64'); tampered[15] ^= 1;
  assert.throws(() => open(tampered.toString('base64')));
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(secret, 1), '287082');
  assert.equal(verifyTotp(secret, '287082', -1, 59000), 1);
  assert.equal(verifyTotp(secret, '287082', 1, 59000), null);
});
test('an unreadable setup token file is reported as a file problem instead of an invalid token', async () => {
  await writeFile(process.env.SETUP_TOKEN_FILE, '\n');
  const blocked = await request('/auth/setup', { email: 'second@example.org', password: 'auth-test-1234', setupToken: 'integration-test-setup-token' });
  assert.equal(blocked.status, 503);
  assert.equal(blocked.data.code, 'SETUP_TOKEN_UNAVAILABLE');
  assert.match(blocked.data.error, /Run setup and upgrades as root or as the user with UID 1000/);
  assert.match(blocked.data.error, /For a root install: sudo chown 1000:1000 data\/master\.key data\/setup\.token$/);
  await writeFile(process.env.SETUP_TOKEN_FILE, 'integration-test-setup-token');
});

test.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); await rm(temp, { recursive: true, force: true }); });
