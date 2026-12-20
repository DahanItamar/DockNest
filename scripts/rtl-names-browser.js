import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await new Promise(resolve => reservation.once('listening', resolve));
const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
const directory = await mkdtemp(join(tmpdir(), 'docknest-rtl-names-'));
Object.assign(process.env, { DATA_DIR: directory, MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: `http://127.0.0.1:${port}` });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js'), { db, id } = await import('../src/db.js'), { digest, seal } = await import('../src/crypto.js');
const base = `http://127.0.0.1:${port}`, iso = ms => new Date(ms).toISOString(), now = Date.now();
const hebrew = 'אפליקציית-ניהול-המלאי-של-החנות-המרכזית-עם-שם-ארוך-מאוד-שממשיך-וממשיך-ועוד-קצת-כדי-לחתוך';

const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'admin@example.invalid', 'fixture', seal('JBSWY3DPEHPK3PXP'), '[]', iso(now), 'Admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
db.prepare("INSERT INTO settings VALUES('worker_heartbeat',?)").run(JSON.stringify({ running: true, lastSeen: iso(now) }));
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run('server-1', 'server-a', 'localhost', 22, 'root', 'synthetic', '0'.repeat(64), iso(now - 90 * 86400_000));
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run('site-1', 'server-1', hebrew, JSON.stringify({ containers: ['web'] }), iso(now - 60 * 86400_000));
db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES('job-1','site-1','backup','completed','completed',?,?,?)").run(iso(now - 30 * 60_000), iso(now - 30 * 60_000), iso(now - 28 * 60_000));
const server = app.listen(port, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
await fetch(base + '/api/updates/consent', { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: base, 'x-csrf-token': 'fixture-csrf' }, body: JSON.stringify({ checkEnabled: false }) });

const probe = element => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), text = walker.nextNode(), box = element.getBoundingClientRect();
  const at = index => { const range = document.createRange(); range.setStart(text, index); range.setEnd(text, index + 1); return range.getBoundingClientRect(); };
  const inside = rect => rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5;
  return { truncated: element.scrollWidth > element.clientWidth, startShown: inside(at(0)), endShown: inside(at(text.length - 1)) };
};
const expected = { truncated: true, startShown: true, endShown: false };
let browser;
try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await context.addCookies([{ name: 'dbm_session', value: token, url: base }]);
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  await page.goto(base);
  const go = name => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: new RegExp('^' + name) }).click();
  await go('Jobs');
  const jobName = page.locator('.job-site').first(); await jobName.waitFor();
  assert.deepEqual(await jobName.evaluate(probe), expected, 'Jobs list: a long right-to-left name keeps its start');
  await go('Map');
  const mapName = page.locator('.map-site .map-name').first(); await mapName.waitFor();
  assert.deepEqual(await mapName.evaluate(probe), expected, 'Map: a long right-to-left name keeps its start');
  await context.close();
} finally {
  await browser?.close();
  server.close();
  db.close?.();
}
console.log('Right-to-left app names keep their start when shortened in the Jobs list and on the Map.');
process.exit(0);
