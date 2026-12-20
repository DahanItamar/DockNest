import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173', shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
const iso = minutesAgo => new Date(Date.now() - minutesAgo * 60000).toISOString();
const servers = [{ id: 'server-a', name: 'server-a' }, { id: 'server-b', name: 'server-b' }];
const sites = [['wiki', 'server-a'], ['shop-db', 'server-b'], ['photos', 'server-a'], ['reports', 'server-b'], ['blog', 'server-b']].map(([name, serverId]) => ({ id: name, serverId, name, config: { kind: 'docker', containers: [name] } }));
const job = (siteId, status, stage, age) => ({ id: 'job-' + siteId, siteId, type: 'backup', status, stage, createdAt: iso(age), details: {} });
const jobs = [job('wiki', 'running', 'copying', 20), job('shop-db', 'running', 'copying', 20), job('photos', 'queued', 'queued', 10), job('reports', 'queued', 'queued', 10), job('blog', 'completed', 'completed', 50)];
const state = { servers, sites, policies: [], jobs, backups: [], audit: [], storage: { used: 0, total: 1e12 } };
const errors = [];
for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) for (const maxJobs of [2, 1]) {
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, reducedMotion: 'reduce', colorScheme: scheme });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname;
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role: 'admin' }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: state });
    if (endpoint === '/api/settings/parallel-jobs') return route.fulfill({ json: { maxJobs } });
    if (endpoint === '/api/storage-targets') return route.fulfill({ json: { targets: [], active: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto(base + '/');
  await page.getByRole('button', { name: 'Open account preferences' }).waitFor();
  if (width < 900) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Jobs', exact: true }).click();
  await page.getByText('wiki').first().waitFor();
  const notice = page.getByRole('status').filter({ hasText: 'running' });
  if (maxJobs === 2) {
    await notice.getByText('2 running, 2 waiting').waitFor();
    await notice.getByText('Backups at the same time is set to 2. Each server runs one job at a time. Change it in Backup defaults.').waitFor();
    await page.getByText('After wiki on server-a', { exact: true }).waitFor();
    await page.getByText('After shop-db on server-b', { exact: true }).waitFor();
    assert.equal(await page.getByText(/^After /).count(), 2, 'only waiting jobs name what they wait for');
    if (shots) await page.screenshot({ path: path.join(shots, `jobs-notice-${width}-${scheme}.png`) });
  } else {
    await page.waitForTimeout(200);
    assert.equal(await notice.count(), 0, 'with one at a time the Jobs page looks as before');
    assert.equal(await page.getByText(/^After /).count(), 0);
  }
  await context.close();
}
await browser.close();
assert.deepEqual(errors, []);
console.log('Jobs lanes browser checks passed.');
