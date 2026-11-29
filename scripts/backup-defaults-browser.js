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
  await section.getByLabel('Every', { exact: true }).selectOption('6');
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
  await section.getByRole('switch', { name: 'Start the schedule for new apps' }).click();
  await section.getByText('Every Sunday at 03:30').waitFor();
  await section.getByRole('list', { name: 'Next runs' }).getByText('Sun 29 Nov, 03:30').waitFor(); // 2026-11-28 is a Saturday.
  await shot(card, 'section-weekly');
  // Incremental backups (issue #314): defaults saved before 3.0.5 have none and read as off, full every 7; the field
  // waits until the switch is on, like each app's own setting.
  const incremental = section.getByRole('switch', { name: 'Incremental backups' }), every = section.getByLabel('Full backup every');
  assert.equal(await incremental.getAttribute('aria-checked'), 'false');
  assert.equal(await every.inputValue(), '7');
  assert.equal(await every.isDisabled(), true, 'Full backup every waits for the switch');
  await section.getByText('Every backup is a complete package.').waitFor();
  await every.scrollIntoViewIfNeeded();
  await shot(card, 'section-incremental-off');
  await incremental.click();
  assert.equal(await every.isDisabled(), false);
  await section.getByText('Between full backups, only changed files are saved.').waitFor();
  await every.fill('1');
  await section.getByText('Enter 2 to 31.').waitFor();
  assert.equal(await card.getByRole('button', { name: 'Save defaults' }).isDisabled(), true, 'Save refuses 1');
  await every.fill('3');
  await section.getByText('1 full, then 2 increments').waitFor();
  await shot(card, 'section-incremental-on');
  await card.getByRole('button', { name: 'Save defaults' }).click();
  await card.waitFor({ state: 'detached' });
  assert.deepEqual(put, { schedule: '30 3 * * 0', timezone: 'America/Chicago', retention: 14, enabled: true, incremental: { enabled: true, interval: 2 } });
  await row.getByText('Every Sunday at 03:30 · Chicago · keep 14 · incremental, full every 3 backups').waitFor();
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
  assert.equal(await card.getByRole('switch', { name: 'Incremental backups' }).getAttribute('aria-checked'), 'true');
  assert.equal(await card.getByLabel('Full backup every').inputValue(), '3');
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
    if (endpoint === '/api/settings/backup-defaults') return route.fulfill({ json: { schedule: '30 3 * * 0', timezone: 'America/Chicago', retention: 14, enabled: true, incremental: { enabled: true, interval: 2 }, saved: true } });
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
  await schedule.getByText('Static sites always make full backups.', { exact: true }).waitFor(); // Incremental defaults on (issue #314).
  await schedule.scrollIntoViewIfNeeded();
  await shot('wizard-review');
  await schedule.getByRole('button', { name: 'Change' }).click();
  assert.equal(await schedule.getByRole('switch', { name: 'Incremental backups' }).count(), 0, 'a static site has no incremental choice');
  await schedule.getByRole('radio', { name: 'Hourly' }).check();
  await schedule.getByLabel('Every', { exact: true }).selectOption('6');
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
  assert.equal(await dialog.getByLabel('Every', { exact: true }).inputValue(), '6');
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
// Add app for a Docker app (issue #314): the review shows the incremental backups the app inherits from Backup defaults,
// and Change edits them for this app only. An operator sees what the app gets but cannot change it.
for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) for (const role of width === 1280 && scheme === 'light' ? ['admin', 'operator'] : ['admin']) {
  const appState = { servers: [{ id: 'host', name: 'Server 1', status: 'connected' }], sites: [], policies: [], jobs: [], backups: [], audit: [], storage: { used: 0, total: 1e12 } };
  const container = name => ({ id: name.padEnd(12, '0'), name, image: 'registry.example.invalid/' + name + ':1', state: 'running', running: true, labels: { 'com.docker.compose.project': 'notes', 'com.docker.compose.service': name }, mounts: [], ports: {}, runtime: { engine: 'docker', rootless: false } });
  let created = null;
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, reducedMotion: 'reduce', colorScheme: scheme, timezoneId: 'America/Chicago' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname, method = route.request().method();
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: appState });
    if (endpoint === '/api/servers/host/discover') return route.fulfill({ json: { containers: [container('notes-web'), container('notes-db')], staticSites: [] } });
    if (endpoint === '/api/settings/backup-defaults/preview') { try { return route.fulfill({ json: previewRuns(route.request().postDataJSON(), 3, new Date('2026-11-28T12:00:00Z')) }); } catch { return route.fulfill({ status: 400, json: { error: 'Invalid' } }); } }
    if (endpoint === '/api/settings/backup-defaults') return route.fulfill({ json: { schedule: '0 2 * * *', timezone: 'America/Chicago', retention: 7, enabled: true, incremental: { enabled: true, interval: 2 }, saved: true } });
    if (endpoint === '/api/sites' && method === 'POST') {
      created = route.request().postDataJSON(); const { policy, ...site } = created;
      appState.sites = [{ id: 's1', ...site }]; appState.policies = [{ siteId: 's1', ...policy, enabled: policy.enabled ? 1 : 0, nextRun: '2026-11-29T08:00:00.000Z' }];
      return route.fulfill({ status: 201, json: appState.sites[0] });
    }
    return route.fulfill({ json: {} });
  });
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `${name}-${width}-${scheme}${role === 'admin' ? '' : '-' + role}.png`) }); };
  await page.goto(base + '/');
  await page.getByRole('button', { name: 'Open account preferences' }).waitFor();
  if (width < 900 && await page.getByRole('button', { name: 'Open navigation' }).count()) await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Apps & Schedules', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add app', exact: true }).click();
  await dialog.getByRole('button', { name: 'Select app notes', exact: true }).click();
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  for (const box of await dialog.locator('textarea[required]').all()) if (!await box.inputValue()) await box.fill('/srv/notes/compose.yaml');
  for (const field of await dialog.locator('input[required]').all()) if (await field.isVisible() && await field.getAttribute('type') !== 'checkbox' && !await field.inputValue()) await field.fill('https://notes.example.org/');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  const schedule = dialog.locator('.wizard-schedule');
  await schedule.getByText('Every day at 02:00 · Chicago · keep 7 · incremental, full every 3 backups', { exact: true }).waitFor();
  await schedule.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await shot('wizard-incremental-review');
  await schedule.getByRole('button', { name: 'Change' }).click();
  if (role === 'admin') {
    const incremental = schedule.getByRole('switch', { name: 'Incremental backups' }), every = schedule.getByLabel('Full backup every');
    assert.equal(await incremental.getAttribute('aria-checked'), 'true');
    assert.equal(await every.inputValue(), '3');
    await every.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await shot('wizard-incremental-change');
    await every.fill('40');
    await schedule.getByText('Enter 2 to 31.').waitFor();
    await every.fill('5');
    await schedule.getByText('Every day at 02:00 · Chicago · keep 7 · incremental, full every 5 backups', { exact: true }).waitFor();
    await incremental.click();
    assert.equal(await every.isDisabled(), true, 'Full backup every waits for the switch');
    await schedule.getByText('Every day at 02:00 · Chicago · keep 7', { exact: true }).waitFor();
    await incremental.click();
  } else assert.equal(await schedule.getByRole('switch', { name: 'Incremental backups' }).count(), 0, 'only an administrator changes incremental backups');
  await schedule.getByRole('button', { name: 'Done' }).click();
  for (const box of await dialog.getByRole('checkbox').all()) if (await box.isVisible() && !(await box.isChecked())) await box.check();
  await dialog.getByRole('button', { name: 'Add app', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  if (role === 'admin') assert.deepEqual(created.policy, { schedule: '0 2 * * *', timezone: 'America/Chicago', retention: 7, enabled: true, incremental: { enabled: true, interval: 4 } });
  else assert.deepEqual(created.policy, { schedule: '0 2 * * *', timezone: 'America/Chicago', retention: 7, enabled: true }); // The server applies the saved defaults.
  await context.close();
}
await browser.close();
assert.deepEqual(errors, []);
console.log('Backup defaults browser checks passed.');
