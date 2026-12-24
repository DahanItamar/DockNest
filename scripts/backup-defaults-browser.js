import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { previewRuns } from '../src/backup-defaults.js';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173', shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
const state = { servers: [], sites: [], policies: [], jobs: [], backups: [], audit: [], storage: { used: 0, total: 1e12 } };
const errors = [];
async function pausedPlanIsInert(page, scope) {
  const auto = scope.getByRole('checkbox', { name: 'Automatic backups' }), plan = scope.locator('.choice-plan');
  const checkedType = async () => (await scope.locator('.choice-plan input[type=radio]:checked').first().getAttribute('value'));
  const before = { type: await checkedType(), facts: await scope.locator('.choice-facts').innerText() };
  await auto.uncheck();
  assert.notEqual(await plan.getAttribute('inert'), null, 'the paused plan is inert');
  for (const target of [scope.locator('.choice-plan .bd-segment label:not(.selected)').first(), scope.locator('.choice-disclose')]) {
    const box = await target.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  assert.equal(await checkedType(), before.type, 'a click on the type does nothing while paused');
  assert.equal(await scope.locator('.choice-disclose').getAttribute('aria-expanded'), 'false', 'a click on the chevron does nothing while paused');
  await auto.focus(); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.choice-plan'))), false, 'Tab skips the paused plan');
  await auto.check();
  assert.equal(await plan.getAttribute('inert'), null);
  assert.deepEqual({ type: await checkedType(), facts: await scope.locator('.choice-facts').innerText() }, before, 'checking it again restores the same values');
  await scope.locator('.choice-disclose').click();
  assert.equal(await scope.locator('.choice-disclose').getAttribute('aria-expanded'), 'true', 'the controls work again');
  await scope.locator('.choice-disclose').click();
}
for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) {
  const legacy = { schedule: '0 2 * * *', timezone: 'Asia/Jerusalem', retention: 7 };
  let defaults = { startAs: 'full', enabled: false, full: legacy, incremental: { ...legacy, interval: 6 }, saved: false }, put = null, lanes = { maxJobs: 1 }, lanePuts = [], defaultPuts = 0;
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
      if (method === 'PUT') { put = route.request().postDataJSON(); defaults = { ...put, saved: true }; defaultPuts++; }
      return route.fulfill({ json: defaults });
    }
    if (endpoint === '/api/settings/parallel-jobs') {
      if (method === 'PUT') { lanes = route.request().postDataJSON(); lanePuts.push(lanes); }
      return route.fulfill({ json: lanes });
    }
    if (endpoint === '/api/settings/nas') return route.fulfill({ json: { synology: false, unraid: false } });
    if (endpoint === '/api/storage-targets') return route.fulfill({ json: { targets: [], active: [] } });
    return route.fulfill({ json: {} });
  });
  const shot = async (target, name) => { if (shots) await target.screenshot({ path: path.join(shots, `${name}-${width}-${scheme}.png`) }); };
  await page.goto(base + '/');
  const profile = page.getByRole('button', { name: 'Open account preferences' });
  await profile.waitFor();
  await profile.evaluate(el => { el.style.outline = '3px solid #f59e0b'; el.style.outlineOffset = '3px'; });
  await shot(page, 'path-1-topbar');
  await profile.evaluate(el => { el.style.outline = ''; });
  await profile.click();
  const row = page.locator('.bd-row').first();
  await row.getByText('Full · Every day at 02:00 · Jerusalem · keep 7').waitFor();
  await row.scrollIntoViewIfNeeded();
  await row.getByRole('button', { name: 'Edit' }).evaluate(el => { el.style.outline = '3px solid #f59e0b'; el.style.outlineOffset = '3px'; });
  await shot(page, 'path-2-drawer');
  await row.getByRole('button', { name: 'Edit' }).evaluate(el => { el.style.outline = ''; });
  await row.getByRole('button', { name: 'Edit' }).click();
  const card = page.getByRole('dialog', { name: 'Backup defaults' }), section = card.getByRole('tabpanel');
  assert.equal(await card.getByRole('tab', { name: 'Full' }).getAttribute('aria-selected'), 'true');
  await section.getByText('Every day at 02:00').waitFor();
  await section.getByRole('list', { name: 'Next runs' }).waitFor();
  assert.equal(await card.getByRole('button', { name: 'Save defaults' }).isDisabled(), true, 'Save waits for a change');
  await shot(card, 'section-start');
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
  assert.equal(await card.getByRole('tab', { name: /check the settings/ }).count(), 1, 'a bad cron marks its tab');
  await section.getByLabel('Cron expression').fill('15 1 * * 1-5');
  await section.getByText('Custom: 15 1 * * 1-5').waitFor();
  await shot(card, 'section-cron');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await card.waitFor({ state: 'detached' });
  await row.getByRole('button', { name: 'Edit' }).click();
  await section.getByText('Every day at 02:00').waitFor();
  await section.getByRole('radio', { name: 'Weekly' }).check();
  await section.getByRole('button', { name: 'Mon' }).click();
  await section.getByText('Choose at least one day.').waitFor();
  await section.getByRole('button', { name: 'Sun' }).click();
  await section.getByLabel('Time', { exact: true }).fill('03:30');
  await section.getByRole('button', { name: /^Use Chicago/ }).click();
  await section.getByLabel('Backups to keep').fill('14');
  await section.getByText('Every Sunday at 03:30').waitFor();
  await section.getByRole('list', { name: 'Next runs' }).getByText('Sun 29 Nov, 03:30').waitFor();
  await shot(card, 'section-weekly');
  const tabs = card.getByRole('tablist', { name: 'Backup type' }), panel = card.getByRole('tabpanel');
  await tabs.getByRole('tab', { name: 'Incremental' }).click();
  const every = panel.getByLabel('Full backup every');
  assert.equal(await every.inputValue(), '7');
  await panel.getByRole('radio', { name: 'Hourly' }).check();
  await panel.getByLabel('Every', { exact: true }).selectOption('6');
  await panel.getByLabel('Backups to keep').fill('30');
  await every.fill('3');
  await panel.getByText('1 full backup, then 2 that save only changes.').waitFor();
  await tabs.getByRole('tab', { name: 'Incremental' }).focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await tabs.getByRole('tab', { name: 'Full' }).getAttribute('aria-selected'), 'true');
  await panel.getByText('Every Sunday at 03:30', { exact: true }).waitFor();
  await page.keyboard.press('ArrowRight');
  assert.equal(await every.inputValue(), '3');
  await every.scrollIntoViewIfNeeded();
  await shot(card, 'section-incremental');
  await every.fill('1');
  await panel.getByText('Enter 2 to 31.').waitFor();
  await tabs.getByRole('tab', { name: 'Full' }).click();
  await card.getByRole('button', { name: 'Save defaults' }).click();
  await card.getByRole('alert').getByText('Check the Incremental settings.').waitFor();
  assert.equal(await tabs.getByRole('tab', { name: /^Incremental/ }).getAttribute('aria-selected'), 'true');
  assert.equal(put, null, 'nothing saved');
  await every.fill('3');
  const use = card.getByRole('radiogroup', { name: 'New apps use' });
  assert.equal(await use.getByRole('radio', { name: 'Full' }).isChecked(), true);
  await use.getByRole('radio', { name: 'Incremental' }).check();
  await use.scrollIntoViewIfNeeded();
  await shot(card, 'section-new-apps-use');
  const together = card.getByRole('radiogroup', { name: 'Backups at the same time' });
  await card.getByText('How many servers can back up at once. Each server runs one backup at a time.').waitFor();
  assert.equal(await together.getByRole('radio', { name: '1' }).isChecked(), true, 'one at a time by default');
  assert.equal(await card.getByText('Stopping DockNest waits for every running backup.').count(), 0, 'one at a time needs no stop note');
  await together.getByRole('radio', { name: '2' }).check();
  await card.getByText('How many servers can back up at once. Each server runs one backup at a time. Stopping DockNest waits for every running backup.').waitFor();
  await together.scrollIntoViewIfNeeded();
  await shot(card, 'section-lanes');
  await card.getByRole('button', { name: 'Save defaults' }).click();
  await card.waitFor({ state: 'detached' });
  assert.deepEqual(lanePuts, [{ maxJobs: 2 }]);
  assert.deepEqual(put, { startAs: 'incremental', full: { schedule: '30 3 * * 0', timezone: 'America/Chicago', retention: 14 }, incremental: { schedule: '0 */6 * * *', timezone: 'Asia/Jerusalem', retention: 30, interval: 2 } });
  await row.getByText('Incremental · Every 6 hours, on the hour · Jerusalem · keep 30 · full every 3 backups').waitFor();
  await shot(page.locator('dialog.berry-customizer section').filter({ has: row }), 'row-saved');
  await row.getByRole('button', { name: 'Edit' }).click();
  const again = page.getByRole('dialog', { name: 'Backup defaults' }), sameTime = again.getByRole('radiogroup', { name: 'Backups at the same time' });
  await sameTime.getByRole('radio', { name: '2', checked: true }).waitFor();
  const savedDefaults = defaultPuts;
  await sameTime.getByRole('radio', { name: '4' }).check();
  await again.getByRole('button', { name: 'Save defaults' }).click();
  await again.waitFor({ state: 'detached' });
  assert.deepEqual(lanePuts, [{ maxJobs: 2 }, { maxJobs: 4 }]);
  assert.equal(defaultPuts, savedDefaults, 'changing only the number saves only the number');
  await page.getByRole('button', { name: 'Close preferences' }).click();
  if (width < 900 && await page.getByRole('button', { name: 'Open navigation' }).count()) await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Apps & Schedules', exact: true }).click();
  const link = page.getByRole('button', { name: 'Backup defaults' });
  await link.waitFor();
  await link.evaluate(el => { el.style.outline = '3px solid #f59e0b'; el.style.outlineOffset = '3px'; });
  await shot(page, 'path-3-apps');
  await link.evaluate(el => { el.style.outline = ''; });
  await link.click();
  assert.equal(await card.getByRole('radiogroup', { name: 'New apps use' }).getByRole('radio', { name: 'Incremental' }).isChecked(), true);
  await card.getByRole('tab', { name: 'Full' }).click();
  await card.getByText('Every Sunday at 03:30', { exact: true }).waitFor();
  await card.getByRole('list', { name: 'Next runs' }).getByText('Sun 29 Nov, 03:30').waitFor();
  await shot(page, 'dialog-full');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await context.close();
}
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
    if (endpoint === '/api/settings/backup-defaults') return route.fulfill({ json: { startAs: 'incremental', enabled: true, full: { schedule: '30 3 * * 0', timezone: 'America/Chicago', retention: 14 }, incremental: { schedule: '0 1 * * *', timezone: 'UTC', retention: 3, interval: 2 }, saved: true } });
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
  const schedule = dialog.locator('.schedule-choice');
  const fact = value => schedule.locator('.choice-facts dd', { hasText: value }).first().waitFor();
  await fact(/^Every Sunday at 03:30$/); await fact(/^14 backups$/);
  await schedule.scrollIntoViewIfNeeded();
  await shot('wizard-review');
  await schedule.locator('.choice-disclose').click();
  assert.equal(await schedule.getByRole('radio', { name: 'Full' }).isChecked(), true);
  assert.equal(await schedule.getByRole('radio', { name: 'Incremental' }).count(), 0, 'a static site has no incremental choice');
  await schedule.getByText('Incremental backups are not available for static websites.', { exact: true }).waitFor();
  await schedule.getByRole('radio', { name: 'Hourly' }).check();
  await schedule.getByLabel('Every', { exact: true }).selectOption('6');
  await schedule.getByLabel('Backups to keep').fill('5');
  await schedule.getByRole('list', { name: 'Next runs' }).getByText('Sat 28 Nov, 12:30').waitFor();
  await fact(/^Every 6 hours, at 30 past$/); await fact(/^5 backups$/);
  await schedule.locator('.set-editor').scrollIntoViewIfNeeded();
  await shot('wizard-change');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.locator('.wizard-plan').waitFor();
  for (const box of await dialog.getByRole('checkbox').all()) if (await box.isVisible() && !(await box.isChecked())) await box.check();
  await dialog.getByRole('button', { name: 'Add app', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('App added. Backups run every 6 hours, at 30 past, Chicago time.', { exact: true }).waitFor();
  assert.deepEqual(created.policy, { type: 'full', schedule: '30 */6 * * *', timezone: 'America/Chicago', retention: 5, enabled: true });
  for (const close of await page.getByRole('region', { name: 'Notifications' }).getByRole('button').all()) await close.click();
  await page.getByRole('button', { name: 'More actions for example.org' }).click();
  await page.getByRole('menuitem', { name: 'Schedule' }).click();
  await dialog.locator('.choice-disclose').click();
  await dialog.getByRole('radio', { name: 'Hourly' }).waitFor();
  assert.equal(await dialog.getByRole('radio', { name: 'Incremental' }).count(), 0, 'a static website is Full only');
  assert.equal(await dialog.getByRole('radio', { name: 'Hourly' }).isChecked(), true);
  assert.equal(await dialog.getByLabel('Every', { exact: true }).inputValue(), '6');
  await dialog.getByRole('list', { name: 'Next runs' }).waitFor();
  await shot('app-schedule');
  await dialog.getByRole('radio', { name: 'Weekly' }).check();
  await dialog.getByRole('button', { name: 'Mon', exact: true }).click();
  await dialog.getByRole('button', { name: 'Wed', exact: true }).click();
  await dialog.getByLabel('Time', { exact: true }).fill('01:00');
  await dialog.locator('.bd-preview b', { hasText: 'Every Wednesday at 01:00' }).waitFor();
  await dialog.getByRole('button', { name: 'Save schedule', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(policyPost.schedule, '0 1 * * 3');
  assert.equal(policyPost.timezone, 'America/Chicago');
  await context.close();
}
for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) for (const role of width === 1280 && scheme === 'light' ? ['admin', 'operator'] : ['admin']) {
  const appState = { servers: [{ id: 'host', name: 'Server 1', status: 'connected' }], sites: [], policies: [], jobs: [], backups: [], audit: [], storage: { used: 0, total: 1e12 } };
  const container = name => ({ id: name.padEnd(12, '0'), name, image: 'registry.example.invalid/' + name + ':1', state: 'running', running: true, labels: { 'com.docker.compose.project': 'notes', 'com.docker.compose.service': name }, mounts: [], ports: {}, runtime: { engine: 'docker', rootless: false } });
  let defaults = { startAs: 'incremental', full: { schedule: '0 2 * * *', timezone: 'America/Chicago', retention: 7 }, incremental: { schedule: '0 */6 * * *', timezone: 'Europe/London', retention: 30, interval: 2 }, saved: true };
  let created = null, incremental = null;
  const writes = [];
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 }, reducedMotion: 'reduce', colorScheme: scheme, timezoneId: 'America/Chicago' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname, method = route.request().method();
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: appState });
    if (endpoint === '/api/servers/host/folders') return route.fulfill({ json: { folders: [] } });
    if (endpoint === '/api/servers/host/discover') return route.fulfill({ json: { containers: [container('notes-web'), container('notes-db')], staticSites: [] } });
    if (endpoint === '/api/settings/backup-defaults/preview') { try { return route.fulfill({ json: previewRuns(route.request().postDataJSON(), 3, new Date('2026-11-28T12:00:00Z')) }); } catch { return route.fulfill({ status: 400, json: { error: 'Invalid' } }); } }
    if (endpoint === '/api/settings/backup-defaults') { if (method === 'PUT') defaults = { ...route.request().postDataJSON(), saved: true }; return route.fulfill({ json: defaults }); }
    if (endpoint === '/api/sites' && method === 'POST') {
      created = route.request().postDataJSON(); const { policy, ...site } = created;
      incremental = { enabled: policy.type === 'incremental', interval: policy.interval ?? 2 };
      appState.sites = [{ id: 's1', ...site, incremental }]; appState.policies = [{ siteId: 's1', enabled: policy.enabled ? 1 : 0, schedule: policy.schedule, timezone: policy.timezone, retention: policy.retention, nextRun: '2026-11-29T08:00:00.000Z' }];
      return route.fulfill({ status: 201, json: appState.sites[0] });
    }
    if (endpoint === '/api/sites/s1/incremental') {
      if (method === 'PUT') { writes.push(['incremental', route.request().postDataJSON()]); incremental = { ...incremental, ...route.request().postDataJSON() }; }
      return route.fulfill({ json: { siteId: 's1', ...incremental, fullNext: false, fullNextReason: null, fullNextMessage: null, available: true } });
    }
    if (endpoint === '/api/sites/s1/policy') { writes.push(['policy', route.request().postDataJSON()]); return route.fulfill({ json: {} }); }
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
  const schedule = dialog.locator('.schedule-choice'), summary = async (...values) => { for (const value of values) await schedule.locator('.choice-facts dd', { hasText: new RegExp('^' + value + '$') }).first().waitFor(); };
  await summary('Every 6 hours, on the hour', 'London.*', '30 backups', 'every 3 backups');
  await schedule.getByText('From your Incremental defaults').waitFor();
  await pausedPlanIsInert(page, schedule);
  await schedule.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await shot('wizard-type-review');
  if (role === 'admin') {
    await schedule.getByRole('button', { name: 'Change defaults' }).click();
    const over = page.getByRole('dialog', { name: 'Backup defaults' });
    await over.getByRole('tabpanel').getByLabel('Backups to keep').fill('40');
    await over.getByRole('button', { name: 'Save defaults' }).click();
    await over.waitFor({ state: 'detached' });
    assert.equal(defaults.incremental.retention, 40);
    await summary('Every 6 hours, on the hour', '40 backups', 'every 3 backups');
    assert.equal(await dialog.getByRole('heading', { name: 'Backup plan' }).count(), 1, 'Add app keeps its step');
  } else assert.equal(await schedule.getByRole('button', { name: 'Change defaults' }).count(), 0, 'only an administrator changes the defaults');
  await schedule.locator('.choice-disclose').click();
  const type = schedule.getByRole('radiogroup', { name: 'Backup type' }), every = schedule.getByLabel('Full backup every');
  assert.equal(await type.getByRole('radio', { name: 'Incremental' }).isChecked(), true);
  if (role === 'admin') {
    assert.equal(await every.inputValue(), '3');
    await type.evaluate(element => element.scrollIntoView({ block: 'start' }));
    await shot('wizard-type-incremental');
    await type.getByRole('radio', { name: 'Full' }).check();
    await summary('Every day at 02:00', 'Chicago.*', '7 backups');
    assert.equal(await schedule.locator('.choice-facts dt', { hasText: 'Full backup' }).count(), 0, 'Full has no full-backup length');
    assert.equal(await every.count(), 0, 'Full backup every belongs to Incremental');
    await shot('wizard-type-full');
    await type.getByRole('radio', { name: 'Incremental' }).check();
    await summary('Every 6 hours, on the hour', '40 backups', 'every 3 backups');
    await every.fill('40');
    await schedule.getByText('Enter 2 to 31.').waitFor();
    await every.fill('5');
    await schedule.getByLabel('Backups to keep').fill('12');
    await summary('12 backups', 'every 5 backups');
    await schedule.getByText("This app's settings").waitFor();
  } else assert.equal(await type.getByRole('radio', { name: 'Full' }).isDisabled(), true, 'only an administrator changes the backup type');
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await dialog.locator('.wizard-plan').waitFor();
  for (const box of await dialog.getByRole('checkbox').all()) if (await box.isVisible() && !(await box.isChecked())) await box.check();
  await dialog.getByRole('button', { name: 'Add app', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(created.policy, role === 'admin'
    ? { type: 'incremental', schedule: '0 */6 * * *', timezone: 'Europe/London', retention: 12, enabled: true, interval: 4 }
    : { type: 'incremental', schedule: '0 */6 * * *', timezone: 'Europe/London', retention: 30, enabled: true, interval: 2 });
  await page.getByRole('button', { name: /^Change backup type for / }).click();
  const app = page.getByRole('dialog', { name: 'Backup schedule' }), appType = app.getByRole('radiogroup', { name: 'Backup type' });
  await appType.waitFor();
  assert.equal(await appType.getByRole('radio', { name: 'Incremental' }).isChecked(), true);
  await app.getByText(role === 'admin' ? "This app's settings" : 'From your Incremental defaults').waitFor();
  await pausedPlanIsInert(page, app);
  await app.locator('.choice-disclose').click();
  if (role === 'admin') {
    assert.equal(await app.getByLabel('Full backup every').inputValue(), '5');
    await shot('app-schedule-incremental');
    await appType.getByRole('radio', { name: 'Full' }).check();
    await app.getByText('Existing chains stay').waitFor();
    await app.locator('.bd-preview b', { hasText: 'Every day at 02:00' }).waitFor();
    await shot('app-schedule-full');
    await app.getByRole('button', { name: 'Save schedule' }).click();
    await app.waitFor({ state: 'detached' });
    assert.deepEqual(writes, [['policy', { enabled: true, schedule: '0 2 * * *', timezone: 'America/Chicago', retention: 7 }], ['incremental', { enabled: false, interval: 4 }]]);
  } else {
    assert.equal(await appType.getByRole('radio', { name: 'Full' }).isDisabled(), true);
    await app.getByRole('button', { name: 'Save schedule' }).click();
    await app.waitFor({ state: 'detached' });
    assert.deepEqual(writes.map(([kind]) => kind), ['policy'], 'an operator saves the schedule only');
  }
  await context.close();
}
for (const scheme of ['light', 'dark']) {
  const legacy = { schedule: '0 2 * * *', timezone: 'Asia/Jerusalem', retention: 7 }, puts = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', colorScheme: scheme, timezoneId: 'America/Chicago' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(theme => localStorage.setItem('docknest-theme', theme), scheme);
  await page.route('**/api/**', route => {
    const endpoint = new URL(route.request().url()).pathname, method = route.request().method();
    if (endpoint === '/api/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { name: 'UI Reviewer', role: 'admin' }, serverTime: Date.now(), idleExpiresAt: Date.now() + 1800000, absoluteExpiresAt: Date.now() + 28800000 } });
    if (endpoint === '/api/state') return route.fulfill({ json: state });
    if (endpoint === '/api/settings/backup-defaults/preview') return route.fulfill({ json: previewRuns(route.request().postDataJSON(), 3, new Date('2026-11-28T12:00:00Z')) });
    if (endpoint === '/api/settings/backup-defaults') {
      if (method === 'PUT') { puts.push(route.request().postDataJSON()); return route.fulfill({ json: { ...puts.at(-1), saved: true } }); }
      return route.fulfill({ json: { startAs: 'full', full: legacy, incremental: { ...legacy, interval: 6 }, saved: false, zoneUnknown: true } });
    }
    if (endpoint === '/api/settings/parallel-jobs') return route.fulfill({ json: { maxJobs: 1 } });
    if (endpoint === '/api/settings/nas') return route.fulfill({ json: { synology: false, unraid: false } });
    if (endpoint === '/api/storage-targets') return route.fulfill({ json: { targets: [], active: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto(base + '/');
  await page.getByRole('button', { name: 'Open account preferences' }).click();
  const row = page.locator('.bd-row').first();
  await row.getByRole('button', { name: 'Edit' }).click();
  const card = page.getByRole('dialog', { name: 'Backup defaults' });
  const warning = card.locator('.alert-panel', { hasText: 'Choose a default time zone' });
  await warning.waitFor();
  assert.match(await warning.innerText(), /Your saved default time zone is not known on this server. New apps cannot be added and launches use the server's time zone until you choose one./);
  if (shots) await card.screenshot({ path: path.join(shots, `defaults-zone-unknown-1280-${scheme}.png`) });
  const save = card.getByRole('button', { name: 'Save defaults' });
  assert.equal(await save.isDisabled(), false, 'the defaults can be saved again without another change');
  await save.click();
  await card.waitFor({ state: 'detached' });
  assert.equal(puts.length, 1);
  assert.equal(puts[0].full.timezone, 'Asia/Jerusalem');
  await context.close();
}
await browser.close();
assert.deepEqual(errors, []);
console.log('Backup defaults browser checks passed.');
