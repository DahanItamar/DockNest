import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { NAS_WIZARD } from '../src/nas/guidance.js';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173', shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
const unraidCaps = { nas: { kind: 'unraid', version: '6.12.10' }, helperRuntime: 'container', stagingBase: '/mnt/cache/system/docknest', sshIdentity: 'root', freeBytes: 1.2e12, dockerVersion: '27.0.3' };
const state = {
  servers: [
    { id: 'nas1', name: 'NAS 1', host: 'nas1.example.invalid', port: 22, username: 'root', status: 'connected', capabilities: unraidCaps, hostKey: 'ab'.repeat(32) },
    { id: 'truenas', name: 'NAS 2', host: 'nas2.example.invalid', port: 22, username: 'admin', status: 'connected', capabilities: { nas: { kind: 'truenas', version: '24.04.2' }, sshIdentity: 'sudo' }, hostKey: 'cd'.repeat(32) },
    { id: 'plain', name: 'Server 1', host: 'srv1.example.invalid', port: 22, username: 'root', status: 'connected', capabilities: { freeBytes: 6.1e10 }, hostKey: 'ef'.repeat(32) },
  ],
  sites: [{ id: 's1', name: 'Wiki', serverId: 'plain', config: { containers: ['wiki-web'] } }], policies: [], jobs: [], backups: [], audit: [], storage: { used: 0, total: 1e12 },
};
const checks = [
  { id: 'nas-version', status: 'ok', message: 'unraid 6.12.10' },
  { id: 'identity', status: 'ok', message: 'Connected as root.' },
  { id: 'runtime', status: 'ok', message: 'The helper runtime image is loaded.' },
  { id: 'staging', status: 'ok', message: '/mnt/cache/system/docknest is on persistent storage.', freeBytes: 1.2e12 },
  { id: 'key-persistence', status: 'warn', message: 'SSH key is lost on reboot', fix: 'save the key in /boot/config/ssh/root so it stays after a reboot.' },
  { id: 'docker', status: 'ok', message: 'Docker 27.0.3' },
];
const containers = [
  { name: 'media', image: 'example/media', state: 'running', running: true, labels: {}, mounts: [], ports: {}, nasApp: { manager: 'unraid-template', displayName: 'Media', webUi: 'http://[IP]:[PORT:8096]/', icon: null }, backupConfiguration: { configFiles: [] } },
  { name: 'plain-box', image: 'example/plain', state: 'running', running: true, labels: {}, mounts: [], ports: {}, backupConfiguration: { configFiles: [] } },
  { name: 'notes', image: 'example/notes', state: 'running', running: true, labels: {}, mounts: [], ports: {}, nasApp: { manager: 'unraid-template', displayName: 'Notes', webUi: '<b>x</b>', icon: null }, backupConfiguration: { configFiles: [] } },
  { name: 'wiki-web', image: 'example/wiki', state: 'running', running: true, labels: { 'com.docker.compose.project': 'wiki' }, mounts: [], ports: {}, nasApp: { manager: 'unraid-compose-manager', displayName: 'wiki', project: 'wiki' }, backupConfiguration: { configFiles: [] } },
];
const guide = {
  made: true, madeAt: '2026-11-20T10:00:00.000Z', madeBy: 'UI Reviewer', outdated: false, changes: [], notes: '',
  guide: {
    apps: [{ id: 'a1', name: 'Wiki', status: 'verified' }, { id: 'a2', name: 'Notes', status: 'verified' }],
    startHere: { server: [], install: [], storage: [] }, order: [],
    fleet: { about: 'DockNest backs up the apps below.', whoToAsk: '', servers: [{ name: 'Server 1', apps: ['Wiki', 'Notes'], note: '' }],
      apps: [{ name: 'Wiki', server: 'Server 1', lastBackup: '20 Nov 2026', recovery: 'About 12 min (proven on 20 Nov 2026).', lastTest: 'Passed on 20 Nov 2026.' }, { name: 'Notes', server: 'Server 1', lastBackup: '20 Nov 2026', recovery: 'Not measured yet. Run a restore test to measure it.', lastTest: 'No restore test yet.' }],
      storage: [], kit: { summary: 'No emergency kit split.', details: [] } },
  },
};
const errors = [];
async function newPage(scheme, width) {
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 800 : 844 }, reducedMotion: 'reduce', colorScheme: scheme });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()), endpoint = url.pathname;
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role: 'admin' }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: state });
    if (endpoint === '/api/servers/nas1/nas') return route.fulfill({ json: { nas: unraidCaps.nas, identity: 'root', helperRuntime: 'container', stagingBase: unraidCaps.stagingBase, ready: true, checks } });
    if (endpoint === '/api/servers/nas1/discover') return route.fulfill({ json: { nas: unraidCaps.nas, containers, staticSites: [], volumes: null } });
    if (endpoint === '/api/servers/truenas/discover') return route.fulfill({ status: 500, json: { error: 'TrueNAS apps before 24.10 run on Kubernetes, which DockNest does not back up. Update TrueNAS to 24.10 or newer.' } });
    if (endpoint === '/api/servers/onboarding') return route.fulfill({ json: { reportCommand: 'echo report', nas: NAS_WIZARD } });
    if (endpoint === '/api/runbook') return route.fulfill({ json: guide });
    if (endpoint === '/api/auth/activity') return route.fulfill({ json: {} });
    if (endpoint === '/api/storage-targets') return route.fulfill({ json: { targets: [], active: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto(base + '/');
  await page.locator('.berry-sidebar, nav').first().waitFor();
  return { context, page };
}
const nav = async (page, name) => { if (page.viewportSize().width < 900 && await page.getByRole('button', { name: 'Open navigation' }).count()) await page.getByRole('button', { name: 'Open navigation' }).click(); await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click(); };
const shot = async (page, name, scheme, width) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}-${width}-${scheme}.png`) }); };

for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) {
  const { context, page } = await newPage(scheme, width);
  try {
    await nav(page, 'Servers');
    const card = page.getByRole('article', { name: 'NAS 1', exact: true });
    await card.waitFor();
    assert.equal(await card.getByText('Unraid NAS', { exact: true }).count(), 1);
    assert.equal(await page.getByRole('article', { name: 'Server 1', exact: true }).getByText(/NAS/).count(), 0, 'a Linux server shows no NAS label');
    assert.equal(await card.getByText(/Helper runtime|Staging folder/).count(), 0, 'Details rows are trimmed');
    await shot(page, 'N0-server-card', scheme, width);
    await card.getByRole('button', { name: 'Discover apps', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Select app media', exact: true }).waitFor();
    assert.equal(await dialog.getByText('Unraid template · the Docker page keeps managing it').count(), 2, 'only the two template apps carry the Unraid caption');
    const seen = [];
    for (let page_ = 0; page_ < 6; page_++) {
      seen.push(...await dialog.locator('h3.nas-group-heading').allTextContents());
      const next = dialog.getByRole('button', { name: 'Discovered apps next page' });
      if (await next.count() === 0 || await next.isDisabled()) break;
      await next.click();
    }
    const merged = seen.filter((heading, at) => heading !== seen[at - 1]);
    assert.deepEqual(merged, ['Unraid templates', 'Compose Manager', 'Other apps'], 'each manager heading appears once even when the discovered order is template, plain, template: ' + seen);
    while (await dialog.getByRole('button', { name: 'Discovered apps previous page' }).count() && !await dialog.getByRole('button', { name: 'Discovered apps previous page' }).isDisabled()) await dialog.getByRole('button', { name: 'Discovered apps previous page' }).click();
    await dialog.getByLabel('Find an app').fill('plain-box');
    await dialog.getByRole('button', { name: 'Select app plain-box', exact: true }).waitFor();
    await shot(page, 'N2b-plain-container', scheme, width);
    assert.equal(await dialog.getByText(/Unraid template|Compose Manager project|Managed by/).count(), 0, 'a plain container has no manager caption');
    assert.equal(await dialog.getByRole('heading', { name: 'Other apps' }).count(), 1, 'plain containers sit under Other apps');
    await dialog.getByLabel('Find an app').fill('');
    await shot(page, 'N2-nas-discover', scheme, width);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('article', { name: 'NAS 2', exact: true }).getByRole('button', { name: 'Discover apps', exact: true }).click();
    await page.getByText('This TrueNAS version is not supported').waitFor();
    assert.ok(await page.getByText('Update TrueNAS to 24.10 or newer.').count() >= 1);
    await shot(page, 'N3-truenas-old', scheme, width);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('button', { name: /Add server/ }).first().click();
    const wizard = page.getByRole('dialog');
    await wizard.getByLabel('System type').selectOption('truenas');
    await wizard.getByText('Before you connect').waitFor();
    assert.ok(await wizard.getByText(/passwordless sudo/).count() >= 1);
    await shot(page, 'N4-wizard', scheme, width);
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await nav(page, 'Map');
    await page.getByRole('heading', { level: 1, name: 'Map' }).waitFor();
    if (width >= 900) await page.locator('[data-node="server:nas1"]').click(); else await page.getByRole('button', { name: 'Details for NAS 1' }).click();
    const panel = page.locator('body');
    await panel.getByText('Helper runtime: Container (no Python on host)').waitFor().catch(async error => { if (shots) await page.screenshot({ path: path.join(shots, 'debug-map.png') }); throw error; });
    assert.ok(await panel.getByText('Unraid NAS').count() >= 1);
    assert.ok(await panel.getByText('SSH key is lost on reboot').count() === 1);
    assert.ok(await panel.getByRole('button', { name: 'Copy fix command' }).count() === 1);
    assert.equal(await panel.locator('dt', { hasText: /^(Helper runtime|Staging folder)$/ }).count(), 0, 'no Helper runtime or Staging folder rows in Details');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow');
    await shot(page, 'N1-nas-readiness', scheme, width);
    await page.keyboard.press('Escape');
    await nav(page, 'Recovery Guide');
    await page.getByText('About 12 min (proven on 20 Nov 2026).').first().waitFor();
    assert.ok(await page.getByText('Not measured yet. Run a restore test to measure it.').count() >= 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the guide table stays inside its card');
    const apps = page.locator('section', { has: page.getByRole('heading', { name: 'Your apps' }) });
    await apps.scrollIntoViewIfNeeded();
    const box = await apps.boundingBox(), paper = await page.locator('.rb-paper').boundingBox();
    assert.ok(box.x >= paper.x - 1 && box.x + box.width <= paper.x + paper.width + 1, 'the apps table stays inside its card');
    if (shots) await apps.screenshot({ path: path.join(shots, `R4-guide-table-${width}-${scheme}.png`) });
    await shot(page, 'R4-guide', scheme, width);
  } finally { await context.close(); }
}
await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log('NAS screens passed');
