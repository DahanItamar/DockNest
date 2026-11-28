import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { previewRuns } from '../src/backup-defaults.js';

// Settings > Backup defaults (issue #304) against a mocked API (fake data only): the way in from the top bar, every
// frequency, the live next-runs preview, Discard and Save. Run against a Vite dev server: TEST_BASE_URL=http://127.0.0.1:5299.
// SHOTS_DIR writes screenshots (light and dark, 1280 and 390).
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173', shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
const state = { servers: [], sites: [], policies: [], jobs: [], backups: [], audit: [], storage: { used: 0, total: 1e12 } };
const errors = [];
for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) {
  let defaults = { schedule: '0 2 * * *', timezone: 'Asia/Jerusalem', retention: 7, enabled: false, saved: false }, put = null;
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, reducedMotion: 'reduce', colorScheme: scheme, timezoneId: 'America/Chicago' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname, method = route.request().method();
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role: 'admin' }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: state });
    if (endpoint === '/api/settings/backup-defaults/preview') { try { return route.fulfill({ json: previewRuns(route.request().postDataJSON(), 3, new Date('2026-11-28T12:00:00Z')) }); } catch { return route.fulfill({ status: 400, json: { error: 'Invalid' } }); } }
    if (endpoint === '/api/settings/backup-defaults') {
      if (method === 'PUT') { put = route.request().postDataJSON(); defaults = { ...put, saved: true }; }
      return route.fulfill({ json: defaults });
    }
    if (endpoint === '/api/settings/nas') return route.fulfill({ json: { synology: false, unraid: false } });
    if (endpoint === '/api/storage-targets') return route.fulfill({ json: { targets: [], active: [] } });
    return route.fulfill({ json: {} });
  });
  const shot = async (target, name) => { if (shots) await target.screenshot({ path: path.join(shots, `${name}-${width}-${scheme}.png`) }); };
  await page.goto(base + '/');
  const profile = page.getByRole('button', { name: 'Open account preferences' });
  await profile.waitFor();
  // Step 1: the profile button in the top bar opens Settings.
  await profile.evaluate(el => { el.style.outline = '3px solid #f59e0b'; el.style.outlineOffset = '3px'; });
  await shot(page, 'path-1-topbar');
  await profile.evaluate(el => { el.style.outline = ''; });
  await profile.click();
  const row = page.locator('.bd-row');
  await row.getByText('Every day at 02:00 · Jerusalem · keep 7 · starts off').waitFor();
  // Step 2: the Settings drawer, a one-line summary under Appearance with Edit.
  await row.scrollIntoViewIfNeeded();
  await row.getByRole('button', { name: 'Edit' }).evaluate(el => { el.style.outline = '3px solid #f59e0b'; el.style.outlineOffset = '3px'; });
  await shot(page, 'path-2-drawer');
  await row.getByRole('button', { name: 'Edit' }).evaluate(el => { el.style.outline = ''; });
  await row.getByRole('button', { name: 'Edit' }).click();
  const card = page.getByRole('dialog', { name: 'Backup defaults' }), section = card.locator('.backup-defaults');
  await section.waitFor();
  await section.getByText('Every day at 02:00').waitFor();
  await section.getByRole('list', { name: 'Next runs' }).waitFor();
  assert.equal(await card.getByRole('button', { name: 'Save defaults' }).isDisabled(), true, 'Save waits for a change');
  await shot(card, 'section-start');
  // Every frequency builds the expected cron and preview text.
  await section.getByRole('radio', { name: 'Hourly' }).check();
  await section.getByLabel('Every').selectOption('6');
  await section.getByText('Every 6 hours, on the hour').waitFor();
  await section.getByRole('list', { name: 'Next runs' }).getByText('Sat 28 Nov, 18:00').waitFor();
  await shot(card, 'section-hourly');
  await section.getByRole('radio', { name: 'Monthly' }).check();
  await section.getByLabel('Day of month').selectOption('15');
  await section.getByText('Monthly on the 15th at 02:00').waitFor();
  await section.getByRole('radio', { name: 'Cron' }).check();
  await section.getByLabel('Cron expression').fill('not cron');
  await section.getByText('Enter a valid five-field cron expression.').waitFor();
  assert.equal(await card.getByRole('button', { name: 'Save defaults' }).isDisabled(), true, 'Save refuses a bad cron');
  await section.getByLabel('Cron expression').fill('15 1 * * 1-5');
  await section.getByText('Custom: 15 1 * * 1-5').waitFor();
  await shot(card, 'section-cron');
  // Cancel drops the changes; Edit opens the saved values again.
  await card.getByRole('button', { name: 'Cancel' }).click();
  await card.waitFor({ state: 'detached' });
  await row.getByRole('button', { name: 'Edit' }).click();
  await section.getByText('Every day at 02:00').waitFor();
  // The issue author's example: weekly on Sunday 03:30 in Chicago, keep 14, schedule on.
  await section.getByRole('radio', { name: 'Weekly' }).check();
  await section.getByRole('button', { name: 'Mon' }).click();
  await section.getByText('Choose at least one day.').waitFor();
  await section.getByRole('button', { name: 'Sun' }).click();
  await section.getByLabel('Time', { exact: true }).fill('03:30');
  await section.getByRole('button', { name: /^Use Chicago/ }).click();
  await section.getByLabel('Keep').fill('14');
  await section.getByRole('switch').click();
  await section.getByText('Every Sunday at 03:30').waitFor();
  await section.getByRole('list', { name: 'Next runs' }).getByText('Sun 29 Nov, 03:30').waitFor(); // 2026-11-28 is a Saturday.
  await shot(card, 'section-weekly');
  await card.getByRole('button', { name: 'Save defaults' }).click();
  await card.waitFor({ state: 'detached' });
  assert.deepEqual(put, { schedule: '30 3 * * 0', timezone: 'America/Chicago', retention: 14, enabled: true });
  await row.getByText('Every Sunday at 03:30 · Chicago · keep 14').waitFor();
  await shot(page.locator('dialog.berry-customizer section').filter({ has: row }), 'row-saved');
  // Apps & Schedules: the same editor from the page header.
  await page.getByRole('button', { name: 'Close preferences' }).click();
  if (width < 900 && await page.getByRole('button', { name: 'Open navigation' }).count()) await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Apps & Schedules', exact: true }).click();
  const link = page.getByRole('button', { name: 'Backup defaults' });
  await link.waitFor();
  await link.evaluate(el => { el.style.outline = '3px solid #f59e0b'; el.style.outlineOffset = '3px'; });
  await shot(page, 'path-3-apps');
  await link.evaluate(el => { el.style.outline = ''; });
  await link.click();
  await card.getByText('Every Sunday at 03:30').waitFor();
  await card.getByRole('list', { name: 'Next runs' }).getByText('Sun 29 Nov, 03:30').waitFor();
  await shot(page, 'dialog-full');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await context.close();
}
// Add app: the last step shows the schedule the app will get, and Change edits it for this app only. Then the app's own
// Schedule dialog uses the same editor.
for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) {
  const appState = { servers: [{ id: 'host', name: 'Server 1', status: 'connected' }], sites: [], policies: [], jobs: [], backups: [], audit: [], storage: { used: 0, total: 1e12 } };
  const staticSite = { name: 'example.org', kind: 'static', domains: ['example.org'], documentRoot: '/var/www/example.org', healthUrl: 'https://example.org', configFiles: ['/etc/nginx/sites-available/example'] };
  let created = null, policyPost = null;
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, reducedMotion: 'reduce', colorScheme: scheme, timezoneId: 'America/Chicago' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname, method = route.request().method();
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role: 'admin' }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: appState });
    if (endpoint === '/api/servers/host/discover') return route.fulfill({ json: { containers: [], staticSites: [staticSite] } });
    if (endpoint === '/api/settings/backup-defaults/preview') { try { return route.fulfill({ json: previewRuns(route.request().postDataJSON(), 3, new Date('2026-11-28T12:00:00Z')) }); } catch { return route.fulfill({ status: 400, json: { error: 'Invalid' } }); } }
    if (endpoint === '/api/settings/backup-defaults') return route.fulfill({ json: { schedule: '30 3 * * 0', timezone: 'America/Chicago', retention: 14, enabled: true, saved: true } });
    if (endpoint === '/api/sites' && method === 'POST') {
      created = route.request().postDataJSON(); const { policy, ...site } = created;
      appState.sites = [{ id: 's1', ...site }]; appState.policies = [{ siteId: 's1', ...policy, enabled: policy.enabled ? 1 : 0, nextRun: '2026-11-28T18:00:00.000Z' }];
      return route.fulfill({ status: 201, json: appState.sites[0] });
    }
    if (endpoint === '/api/sites/s1/policy') { policyPost = route.request().postDataJSON(); appState.policies = [{ siteId: 's1', ...policyPost }]; return route.fulfill({ json: policyPost }); }
    return route.fulfill({ json: {} });
  });
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `${name}-${width}-${scheme}.png`) }); };
  await page.goto(base + '/');
  await page.getByRole('button', { name: 'Open account preferences' }).waitFor();
  if (width < 900 && await page.getByRole('button', { name: 'Open navigation' }).count()) await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Apps & Schedules', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add app', exact: true }).click();
  await dialog.getByRole('button', { name: 'Select app example.org', exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  const schedule = dialog.locator('.wizard-schedule');
  await schedule.getByText('Every Sunday at 03:30 · Chicago · keep 14', { exact: true }).waitFor();
  await schedule.scrollIntoViewIfNeeded();
  await shot('wizard-review');
  await schedule.getByRole('button', { name: 'Change' }).click();
  await schedule.getByRole('radio', { name: 'Hourly' }).check();
  await schedule.getByLabel('Every').selectOption('6');
  await schedule.getByLabel('Keep').fill('5');
  await schedule.getByRole('list', { name: 'Next runs' }).getByText('Sat 28 Nov, 12:30').waitFor(); // 12:00 UTC is 06:00 in Chicago; Hourly keeps the :30 minute.
  await schedule.getByText('Every 6 hours, at 30 past · Chicago · keep 5', { exact: true }).waitFor();
  await schedule.locator('.wizard-schedule-editor').scrollIntoViewIfNeeded();
  await shot('wizard-change');
  await schedule.getByRole('button', { name: 'Done' }).click();
  for (const box of await dialog.getByRole('checkbox').all()) if (await box.isVisible() && !(await box.isChecked())) await box.check();
  await dialog.getByRole('button', { name: 'Add app', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('App added. Backups run every 6 hours, at 30 past, Chicago time.', { exact: true }).waitFor();
  assert.deepEqual(created.policy, { schedule: '30 */6 * * *', timezone: 'America/Chicago', retention: 5, enabled: true });
  // The app's own Schedule dialog opens on what Add app saved, in the same editor.
  await page.getByRole('button', { name: 'More actions for example.org' }).click();
  await page.getByRole('menuitem', { name: 'Schedule' }).click();
  await dialog.getByRole('radio', { name: 'Hourly' }).waitFor();
  assert.equal(await dialog.getByRole('radio', { name: 'Hourly' }).isChecked(), true);
  assert.equal(await dialog.getByLabel('Every').inputValue(), '6');
  await dialog.getByRole('list', { name: 'Next runs' }).waitFor();
  await shot('app-schedule');
  await dialog.getByRole('radio', { name: 'Weekly' }).check();
  await dialog.getByRole('button', { name: 'Mon', exact: true }).click();
  await dialog.getByRole('button', { name: 'Wed', exact: true }).click();
  await dialog.getByLabel('Time', { exact: true }).fill('01:00');
  await dialog.getByText('Every Wednesday at 01:00', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Save schedule', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(policyPost.schedule, '0 1 * * 3');
  assert.equal(policyPost.timezone, 'America/Chicago');
  await context.close();
}
await browser.close();
assert.deepEqual(errors, []);
console.log('Backup defaults browser checks passed.');
