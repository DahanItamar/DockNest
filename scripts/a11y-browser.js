// Automated accessibility checks (WCAG 2.1 A and AA, axe-core) on the main pages: sign-in, Overview, Apps & Schedules,
// an app's details, Jobs, Storage and its Add storage form, Settings and the Backup defaults dialog, Map, Update Center
// and Notifications, in light and dark at a desktop and a phone width. Runs the real server in-process on a throwaway
// DATA_DIR with fictional data only (no real hosts or secrets). Fails on any violation not listed in ALLOWED below.
// Needs Chrome (TEST_BROWSER_CHANNEL to change it, e.g. msedge or chromium). Always headless.
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
// Known violations that cannot be fixed safely yet: rule id + a selector pattern + why. Keep this list short; anything
// else fails the run, and an entry that no longer matches is reported so it can be removed. Entry shape:
// { rule: 'color-contrast', selector: /^\.some-element/, reason: 'why it cannot be fixed yet, and the follow-up' }
// Empty today: every violation found when this check was added was fixed instead.
const ALLOWED = [];

const reservation = createServer(); reservation.listen(0, '127.0.0.1'); await new Promise(resolve => reservation.once('listening', resolve));
const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
const directory = await mkdtemp(join(tmpdir(), 'docknest-a11y-'));
Object.assign(process.env, { DATA_DIR: directory, MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: `http://127.0.0.1:${port}` });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js'), { db, id } = await import('../src/db.js'), { digest, seal } = await import('../src/crypto.js');
const { notify } = await import('../src/notifications/store.js');
const base = `http://127.0.0.1:${port}`, MIN = 60_000, now = Date.now(), iso = ms => new Date(ms).toISOString();

const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'admin@example.invalid', 'fixture', seal('JBSWY3DPEHPK3PXP'), '[]', iso(now), 'Admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
db.prepare("INSERT INTO settings VALUES('worker_heartbeat',?)").run(JSON.stringify({ running: true, lastSeen: iso(now) }));
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run('server-1', 'Server 1', 'localhost', 22, 'root', 'synthetic', '0'.repeat(64), iso(now - 90 * 86400_000));
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run('site-1', 'server-1', 'Shop', JSON.stringify({ containers: ['web', 'db'], services: [{ container: 'db', engine: 'postgres', version: '16.2', database: 'shop' }, { container: 'web', engine: 'generic' }], domains: ['shop.example.com'] }), iso(now - 90 * 86400_000));
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run('site-2', 'server-1', 'Wiki', JSON.stringify({ containers: ['wiki'] }), iso(now - 60 * 86400_000));
db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES('site-1',1,'0 2 * * *','UTC',7)").run();
db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at) VALUES('job-ok-0001','site-1','backup','succeeded','done',?,?,?)").run(iso(now - 30 * MIN), iso(now - 30 * MIN), iso(now - 28 * MIN));
db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at,error) VALUES('job-fail-0001','site-2','backup','failed','dump',?,?,?,'Fixture failure')").run(iso(now - 20 * MIN), iso(now - 20 * MIN), iso(now - 19 * MIN));
notify({ type: 'backup.failed', key: 'site:wiki', siteName: 'Wiki', serverName: 'Server 1', jobId: 'job-fail-0001' }, { at: now - 19 * MIN });
notify({ type: 'backup.succeeded', key: 'site:shop', siteName: 'Shop', serverName: 'Server 1', jobId: 'job-ok-0001' }, { at: now - 28 * MIN });
const server = app.listen(port, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
// Answer the first-sign-in update question up front so it does not cover the pages.
await fetch(base + '/api/updates/consent', { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: base, 'x-csrf-token': 'fixture-csrf' }, body: JSON.stringify({ checkEnabled: false }) });

const allowed = (rule, target) => ALLOWED.find(entry => entry.rule === rule && entry.selector.test(target));
const used = new Set(), failures = [], scanned = [], grouped = new Map();
let browser;
try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
  const settle = page => page.evaluate(async () => { await Promise.race([Promise.allSettled(document.getAnimations().map(a => a.finished)), new Promise(resolve => setTimeout(resolve, 600))]); });
  const scan = async (page, name, include) => {
    await settle(page);
    let builder = new AxeBuilder({ page }).withTags(TAGS);
    if (include) builder = builder.include(include);
    const { violations } = await builder.analyze();
    scanned.push(name);
    for (const violation of violations) for (const node of violation.nodes) {
      const target = node.target.join(' '), entry = allowed(violation.id, target);
      if (entry) { used.add(entry); continue; }
      const key = `${violation.id} (${violation.impact}) ${target}\n    ${violation.help}\n    ${node.html.slice(0, 240)}\n    ${node.failureSummary?.split('\n').slice(0, 3).join(' | ')}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(name);
    }
  };
  const open = async (width, scheme, signedIn = true) => {
    const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, colorScheme: scheme, reducedMotion: 'reduce' });
    if (signedIn) await context.addCookies([{ name: 'dbm_session', value: token, url: base }]);
    await context.addInitScript(value => { try { localStorage.setItem('docknest-theme', value); } catch { /* blocked storage */ } }, scheme);
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    page.on('pageerror', error => failures.push('pageerror: ' + error.message));
    await page.goto(base);
    return { context, page };
  };
  const go = async (page, name) => {
    const menu = page.getByRole('button', { name: 'Open navigation' });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: new RegExp('^' + name.replace(/[&]/g, '\\$&')) }).click();
    await page.getByRole('main').waitFor();
  };

  for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) {
    const pass = `${scheme} ${width}`;
    {
      const { context, page } = await open(width, scheme, false);
      await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
      await scan(page, `Sign in (${pass})`);
      await context.close();
    }
    const { context, page } = await open(width, scheme);
    await page.locator('.dash-metrics').waitFor();
    await scan(page, `Overview (${pass})`);

    await go(page, 'Apps & Schedules');
    await page.getByRole('button', { name: 'Add app', exact: true }).waitFor();
    await scan(page, `Apps & Schedules (${pass})`);

    await go(page, 'Map');
    if (width >= 768) { const site = page.locator('.map-site[data-site="site-1"]'); await site.waitFor(); await scan(page, `Map (${pass})`); await site.focus(); await page.keyboard.press('Enter'); await page.locator('.map-panel').waitFor(); }
    else { await page.locator('.map-list').waitFor(); await scan(page, `Map (${pass})`); await page.getByRole('listitem').filter({ hasText: 'Shop' }).getByRole('button', { name: 'Details' }).first().click(); await page.getByRole('dialog').waitFor(); }
    await scan(page, `App details (${pass})`);
    await page.keyboard.press('Escape');

    await go(page, 'Jobs');
    await page.locator('table').first().waitFor();
    await scan(page, `Jobs (${pass})`);

    await go(page, 'Storage');
    const add = page.getByRole('button', { name: 'Add storage destination', exact: true });
    await add.waitFor();
    await scan(page, `Storage (${pass})`);
    await add.click();
    await page.locator('form.storage-form').waitFor();
    await scan(page, `Add storage (${pass})`);
    await page.keyboard.press('Escape');
    await page.locator('form.storage-form').waitFor({ state: 'detached' });

    await go(page, 'Notifications');
    await page.locator('.nc-page, [class*="nc-"]').first().waitFor();
    await scan(page, `Notifications (${pass})`);

    await go(page, 'Update Center');
    await page.getByRole('heading', { name: /Update Center/ }).first().waitFor();
    await scan(page, `Update Center (${pass})`);

    await page.getByRole('button', { name: 'Open account preferences' }).click();
    const row = page.locator('.bd-row');
    await row.getByRole('button', { name: 'Edit' }).waitFor();
    await scan(page, `Settings (${pass})`);
    await row.getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('dialog', { name: 'Backup defaults' }).locator('.backup-defaults').getByRole('list', { name: 'Next runs' }).waitFor();
    await scan(page, `Backup defaults (${pass})`);
    await context.close();
  }
} finally {
  await browser?.close();
  server.close();
  db.close?.();
}
const unused = ALLOWED.filter(entry => !used.has(entry));
// One line per rule and element, with the scans it showed up in.
for (const [key, names] of grouped) failures.push(`${key}\n    on: ${names.length > 4 ? names.slice(0, 4).join(', ') + ` and ${names.length - 4} more` : names.join(', ')}`);
if (unused.length) console.warn('Allowlist entries that matched nothing (remove them):\n' + unused.map(e => `  ${e.rule} ${e.selector}`).join('\n'));
if (failures.length) { console.error(`Accessibility violations (${failures.length}):\n` + failures.join('\n')); process.exit(1); }
console.log(`Accessibility checks passed: ${scanned.length} scans (WCAG 2.1 A and AA), ${ALLOWED.length} allowlisted rule(s).`);
process.exit(0);
