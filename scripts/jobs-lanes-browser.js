import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {labelViolations} from './label-in-name.js';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173', shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
const iso = minutesAgo => new Date(Date.now() - minutesAgo * 60000).toISOString();
const servers = ['server-a', 'server-b', 'server-c', 'server-d'].map(id => ({ id, name: id }));
const sites = [['wiki', 'server-a'], ['shop-db', 'server-b'], ['photos', 'server-a'], ['reports', 'server-b'], ['blog', 'server-b'], ['mail', 'server-c'], ['notes', 'server-d'], ['docs', 'server-c']].map(([name, serverId]) => ({ id: name, serverId, name, config: { kind: 'docker', containers: [name] } }));
const job = (siteId, status, stage, age, type = 'backup', details = {}) => ({ id: 'job-' + siteId, siteId, type, status, stage, createdAt: iso(age), details });
const jobs = [job('wiki', 'running', 'copying', 20), job('shop-db', 'running', 'transferring', 20), job('photos', 'queued', 'queued', 10), job('reports', 'queued', 'queued', 10), job('blog', 'completed', 'completed', 50), job('mail', 'move_queued', 'queued', 15, 'site-move', { sourceServerId: 'server-a', targetServerId: 'server-d' }), job('notes', 'queued', 'queued', 5), job('docs', 'edit_waiting', 'backup', 4, 'site-edit')];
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
  assert.deepEqual(await labelViolations(page),[],'every button name contains its visible text');
  const notice = page.getByRole('status').filter({ hasText: 'running' });
  if (maxJobs === 2) {
    await notice.getByText('2 running, 5 waiting').waitFor();
    await notice.getByText('Backups at the same time is set to 2. Each server runs one job at a time. Change it in Backup defaults.').waitFor();
    await page.getByText('After wiki on server-a', { exact: true }).first().waitFor();
    assert.equal(await page.getByText('After wiki on server-a', { exact: true }).count(), 2, 'the move waits for the job on its first server');
    await page.getByText('After shop-db on server-b', { exact: true }).waitFor();
    const moveWait = page.locator('.job-wait').filter({ hasText: 'Waiting for the move of mail to start' });
    await moveWait.waitFor();
    assert.equal(await moveWait.locator('span[dir="auto"]').textContent(), 'mail');
    assert.equal(await page.getByText(/^After /).count(), 3, 'only waiting jobs name what they wait for');
    assert.equal(await page.getByText(/^Waiting for the move of /).count(), 1, 'a job on the second server names the move that waits for the first');
    if (shots) await page.screenshot({ path: path.join(shots, `jobs-notice-${width}-${scheme}.png`) });
    const table = page.locator('table').first();
    for (const raw of ['site-move', 'copying', 'transferring', 'edit_waiting']) assert.equal(await table.getByText(raw, { exact: true }).count(), 0, raw + ' is never shown raw');
    await table.getByText('Copying files', { exact: true }).waitFor();
    await table.getByText('Transferring', { exact: true }).waitFor();
    assert.equal(await table.locator('.job-name b', { hasText: /^Move$/ }).count(), 1, 'a move job is labelled Move');
    const badge = await page.getByRole('navigation').getByRole('button', { name: 'Jobs', exact: true }).locator('.count').textContent();
    assert.equal(Number(badge), 7, 'the Jobs badge counts the running and waiting jobs the notice counts: ' + badge);
    const wait = page.locator('.job-wait').first(), cell = table.locator('tbody td').nth(1);
    assert.equal(await wait.evaluate(element => getComputedStyle(element).fontSize), await cell.evaluate(element => getComputedStyle(element).fontSize), 'the waiting reason uses the row text size');
  } else {
    await page.waitForTimeout(200);
    assert.equal(await notice.count(), 0, 'with one at a time the Jobs page looks as before');
    assert.equal(await page.getByText(/^After /).count(), 0);
    assert.equal(await page.getByText(/^Waiting for the move of /).count(), 0);
  }
  await context.close();
}
await browser.close();
assert.deepEqual(errors, []);
console.log('Jobs lanes browser checks passed.');
