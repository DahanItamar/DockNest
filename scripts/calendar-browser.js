import './require-dist.js';
import { allowedPort } from '../tests/listen-allowed.js';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { labelViolations } from './label-in-name.js';
import { addDays } from '../web/calendar/calendar-model.js';

const shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
const port = await allowedPort();
const directory = await mkdtemp(join(tmpdir(), 'docknest-calendar-browser-'));
Object.assign(process.env, { DATA_DIR: directory, MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: `http://127.0.0.1:${port}` });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js'), { db, id } = await import('../src/db.js'), { digest, seal } = await import('../src/crypto.js');
const base = `http://127.0.0.1:${port}`, iso = ms => new Date(ms).toISOString(), now = Date.now();
const midnight = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
const at = (offset, hours, minutes = 0) => iso(midnight + offset * 86400_000 + hours * 3600_000 + minutes * 60_000);
const dateOf = offset => at(offset, 0).slice(0, 10);

const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'admin@example.invalid', 'fixture', seal('JBSWY3DPEHPK3PXP'), '[]', iso(now), 'Admin', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now());
db.prepare("INSERT INTO settings VALUES('worker_heartbeat',?)").run(JSON.stringify({ running: true, lastSeen: iso(now) }));
const servers = {};
for (const name of ['server-a', 'server-b']) { servers[name] = id(); db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(servers[name], name, 'localhost', 22, 'root', 'synthetic', '0'.repeat(64), iso(now - 400 * 86400_000)); }
const sites = {};
for (const [name, server] of [['wiki', 'server-a'], ['photos', 'server-a'], ['shop-db', 'server-a'], ['blog', 'server-b'], ['old-app', 'server-b']]) {
  sites[name] = id();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites[name], servers[server], name, JSON.stringify({ containers: [name] }), iso(now - 400 * 86400_000));
}
db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(sites['old-app'], iso(now - 86400_000));
sites['legacy-app'] = id();
db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites['legacy-app'], servers['server-b'], 'legacy-app', JSON.stringify({ containers: ['legacy-app'] }), iso(now - 500 * 86400_000));
db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,1,'0 4 * * *','Mars/Olympus_Mons',7)").run(sites['legacy-app']);
const LONG_REASON = 'The storage server refused the upload because the bucket policy denies writes from this address range; check the bucket policy and the access key permissions, then run the backup again so the next copy is saved';
for (const [name, schedule] of [['wiki', '0 2 * * *'], ['photos', '10 2 * * *'], ['shop-db', '30 2 * * *'], ['blog', '0 3 * * *']]) db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,1,?,?,7)").run(sites[name], schedule, name === 'blog' ? 'America/New_York' : 'UTC');
const job = (name, status, finished, error = null, type = 'backup') => {
  const jobId = id(), end = Date.parse(finished);
  db.prepare('INSERT INTO jobs(id,site_id,type,status,stage,created_at,started_at,finished_at,error) VALUES(?,?,?,?,?,?,?,?,?)').run(jobId, sites[name], type, status, status === 'completed' ? 'completed' : 'failed', iso(end - 120_000), iso(end - 60_000), finished, error);
  return jobId;
};
for (const [offset, shop] of [[-1, 'failed'], [-5, 'completed'], [-6, 'completed']]) {
  job('wiki', 'completed', at(offset, 2, 1)); job('photos', 'completed', at(offset, 2, 11));
  job('shop-db', shop, at(offset, 2, 31), shop === 'failed' ? 'Target is full: no space left on device' : null); job('blog', 'completed', at(offset, 3, 1));
}
job('blog', 'recovery_required', at(-3, 3, 1), 'Remote recovery needs review');
job('wiki', 'completed', at(-3, 2, 1));
job('old-app', 'completed', at(-4, 2, 1));
job('wiki', 'failed', at(-9, 2, 1), LONG_REASON);
const testJob = job('blog', 'completed', at(-2, 5, 0), null, 'restore-test');
const testId = randomUUID();
db.prepare('UPDATE jobs SET details=? WHERE id=?').run(JSON.stringify({ testId }), testJob);
db.prepare("INSERT INTO restore_tests(id,site_id,backup_captured_at,server_id,job_id,trigger,result,total_seconds,limits,created_by,created_at,started_at,finished_at) VALUES(?,?,?,?,?,'schedule','passed',75,'{}','system',?,?,?)").run(testId, sites.blog, at(-2, 3), servers['server-b'], testJob, at(-2, 4, 50), at(-2, 4, 58), at(-2, 5, 0));
const server = app.listen(port, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
await fetch(base + '/api/updates/consent', { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'dbm_session=' + token, Origin: base, 'x-csrf-token': 'fixture-csrf' }, body: JSON.stringify({ checkEnabled: false }) });

const failures = [];
const shoot = async (page, name) => {
  if (!shots) return;
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: join(shots, name), fullPage: true });
};
let browser;
const open = async (width, scheme) => {
  const context = await browser.newContext({ viewport: { width, height: width > 600 ? 1000 : 844 }, colorScheme: scheme, reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-GB' });
  await context.addCookies([{ name: 'dbm_session', value: token, url: base }]);
  await context.addInitScript(value => { try { localStorage.setItem('docknest-theme', value); } catch { } }, scheme);
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => failures.push('pageerror: ' + error.message));
  page.on('console', message => { if (message.type() === 'error') failures.push('console: ' + message.text() + ' ' + (message.location().url || '')); });
  await page.goto(base);
  const menu = page.getByRole('button', { name: 'Open navigation' });
  await page.getByRole('main').waitFor();
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Jobs/ }).click();
  await page.getByRole('tab', { name: 'Calendar' }).click();
  await page.locator('.cal-grid[aria-busy=false]').waitFor();
  failures.push(...await labelViolations(page));
  return { context, page };
};
const show = async (page, date) => {
  for (let step = 0; step < 3 && !(await page.locator(`.cal-cell[data-date="${date}"]`).count()); step++) {
    const currentMonth = await page.locator('.cal-cell:not(.is-outside)').first().getAttribute('data-date');
    await page.getByRole('button', { name: date < currentMonth ? 'Previous month' : 'Next month' }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
  }
  return page.locator(`.cal-cell[data-date="${date}"]`);
};
const pick = async (page, date) => { const cell = await show(page, date); await cell.click(); await page.locator('.cal-day .cal-items, .cal-day .empty-state').first().waitFor(); return cell; };
const noOverlap = async (page, label) => {
  const bad = await page.evaluate(() => {
    const panel = document.querySelector('.cal-day').getBoundingClientRect();
    return [...document.querySelectorAll('.cal-day .cal-item')].filter(item => {
      const what = item.querySelector('.cal-what').getBoundingClientRect(), status = item.querySelector('.cal-status').getBoundingClientRect(), text = item.querySelector('.cal-what small').getBoundingClientRect();
      const beside = status.top < what.bottom && status.bottom > what.top;
      return (beside && text.right > status.left + 0.5) || text.right > panel.right + 0.5 || status.right > panel.right + 0.5 || item.scrollWidth > item.clientWidth + 1;
    }).map(item => item.innerText.replace(/\s+/g, ' '));
  });
  assert.deepEqual(bad, [], `${label}: day rows overlap or clip`);
};
const focusedDate = page => page.evaluate(() => document.activeElement?.dataset?.date ?? null);
const noClipping = async (page, label) => {
  const bad = await page.evaluate(() => [...document.querySelectorAll('.cal-cell')].filter(cell => { const box = cell.getBoundingClientRect(); return [...cell.querySelectorAll('.cal-result,.cal-count,.cal-word')].some(part => { const rect = part.getBoundingClientRect(); return rect.width && (rect.right > box.right + 0.5 || rect.bottom > box.bottom + 0.5 || part.scrollWidth > part.clientWidth + 1); }); }).map(cell => cell.dataset.date));
  assert.deepEqual(bad, [], `${label}: cell text clips on ${bad.join(', ')}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${label}: the page scrolls sideways`);
};

try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });

  {
    const { context, page } = await open(1280, 'light');
    const tabs = page.getByRole('tablist', { name: 'Jobs views' });
    assert.equal(await tabs.getByRole('tab', { name: 'Calendar' }).getAttribute('aria-selected'), 'true');
    assert.deepEqual(await page.locator('.cal-week > span').allTextContents(), ['SunS', 'MonM', 'TueT', 'WedW', 'ThuT', 'FriF', 'SatS']);
    const first = await page.locator('.cal-cell').first().getAttribute('data-date');
    assert.equal(new Date(first + 'T00:00:00Z').getUTCDay(), 0, 'the week starts on Sunday');
    assert.equal(await page.locator('.cal-cell.is-today').count(), 1);
    assert.equal(await page.locator('.cal-cell.is-today').getAttribute('data-date'), dateOf(0));

    const failed = await show(page, dateOf(-1));
    assert.ok(await failed.evaluate(cell => cell.classList.contains('is-failed')), 'a day with a failure is red');
    assert.match(await failed.locator('.cal-result').innerText(), /1\s*failed/);
    assert.ok(await failed.locator('svg').count(), 'the failed day carries an icon');
    assert.match(await failed.locator('.cal-sr').textContent(), /1 failed, 3 succeeded/);
    const review = await show(page, dateOf(-3));
    assert.ok(await review.evaluate(cell => cell.classList.contains('is-review')));
    assert.match(await review.locator('.cal-result').innerText(), /1\s*review/);
    const good = await show(page, dateOf(-5));
    assert.ok(await good.evaluate(cell => cell.classList.contains('is-succeeded')));
    assert.match(await good.locator('.cal-result').innerText(), /4\s*OK/);
    const planned = await show(page, dateOf(1));
    assert.ok(await planned.evaluate(cell => cell.classList.contains('is-scheduled')));
    assert.match(await planned.locator('.cal-result').innerText(), /4\s*planned/);
    await noClipping(page, 'desktop');

    await pick(page, dateOf(-1));
    const rows = page.locator('.cal-day .cal-item');
    assert.equal(await rows.count(), 4);
    assert.match(await page.locator('.cal-day-head').innerText(), /1 of 4 failed/);
    assert.match(await rows.nth(2).innerText(), /shop-db[\s\S]*server-a[\s\S]*Target is full: no space left on device[\s\S]*Failed/);
    await noOverlap(page, 'desktop failed day');
    assert.match(await rows.nth(0).innerText(), /02:01[\s\S]*wiki[\s\S]*1 min[\s\S]*Succeeded/);

    await rows.nth(2).click();
    const dialog = page.getByRole('dialog', { name: 'Job details' });
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /Target is full/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.match(await page.evaluate(() => document.activeElement?.closest('.cal-item')?.innerText ?? ''), /shop-db/, 'focus returns to the row that opened the job');
    await rows.nth(2).dblclick();
    await dialog.waitFor();
    await page.waitForTimeout(700);
    assert.equal(await page.getByRole('dialog').count(), 1, 'a double click leaves the job open');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await pick(page, dateOf(-3));
    await noOverlap(page, 'desktop review day');

    await pick(page, dateOf(1));
    assert.match(await page.locator('.cal-day').innerText(), /schedule 03:00 New York/, 'a schedule in another zone says so');
    assert.match(await page.locator('.cal-day-head').innerText(), /4 scheduled/);
    await page.route('**/api/calendar/day?*', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, items: body.items.map(item => ({ ...item, timezone: 'Not/AZone' })) } }); });
    await pick(page, dateOf(2));
    await pick(page, dateOf(1));
    assert.equal(await page.locator('.cal-day .cal-item').count(), 4, 'a schedule zone this browser does not know does not break the page');
    assert.doesNotMatch(await page.locator('.cal-day').innerText(), /schedule \d\d:\d\d/);
    await page.unroute('**/api/calendar/day?*');
    assert.equal(await page.locator('.cal-day .cal-item').count(), 4);
    assert.match(await page.locator('.cal-day').innerText(), /Scheduled/);
    assert.equal(await page.locator('button.cal-item').count(), 0, 'planned runs are not clickable');
    assert.match(await page.locator('.cal-day').innerText(), /Planned from your schedules/);

    await pick(page, dateOf(-2));
    assert.match(await page.locator('.cal-day').innerText(), /blog[\s\S]*Restore test[\s\S]*Succeeded/);
    await page.locator('.cal-day button.cal-item').first().click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });

    await pick(page, dateOf(-4));
    assert.match(await page.locator('.cal-day').innerText(), /old-app/);
    await pick(page, dateOf(2));
    assert.doesNotMatch(await page.locator('.cal-day').innerText(), /old-app/);

    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
    const current = await page.locator('.cal-nav h2').innerText();
    await page.getByRole('button', { name: 'Previous month' }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
    assert.notEqual(await page.locator('.cal-nav h2').innerText(), current);
    for (let step = 0; step < 14; step++) await page.getByRole('button', { name: 'Previous month' }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
    await page.getByText('Nothing in this month').waitFor();
    assert.equal(await page.locator('.cal-day').count(), 0, 'no day is open on another month');
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
    assert.equal(await page.locator('.cal-nav h2').innerText(), current);
    assert.equal(await page.locator('.cal-day').count(), 1, 'Today opens today');

    await pick(page, dateOf(-1));
    assert.equal(await page.locator('.cal-cell[tabindex="0"]').count(), 1, 'one day is in the tab order');
    await page.locator(`.cal-cell[data-date="${dateOf(-1)}"]`).focus();
    for (const [key, step] of [['ArrowRight', 1], ['ArrowLeft', -1], ['ArrowUp', -7]]) {
      await page.keyboard.press(key);
      await page.waitForFunction(date => document.activeElement?.dataset?.date === date, addDays(dateOf(-1), step));
      await page.keyboard.press(key === 'ArrowUp' ? 'ArrowDown' : key === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft');
      await page.waitForFunction(date => document.activeElement?.dataset?.date === date, dateOf(-1));
    }
    await page.keyboard.press('Enter');
    await page.locator('.cal-day .cal-items').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.cal-day').count(), 0, 'Escape closes the day');
    assert.equal(await focusedDate(page), dateOf(-1), 'focus returns to the selected day');
    await pick(page, dateOf(-1));
    const link = page.locator('.cal-day').getByRole('button', { name: 'Open in Jobs' });
    const [panelBox, linkBox] = [await page.locator('.cal-day').boundingBox(), await link.boundingBox()];
    assert.ok(linkBox.x - panelBox.x >= 12, 'Open in Jobs is not flush with the panel edge');
    await link.click();
    await page.getByRole('tab', { name: 'Jobs' }).waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Jobs' }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.cal').count(), 0);
    const view = page.getByRole('button', { name: 'View job' }).first();
    await view.evaluate(element => { element.dataset.qa = 'opener'; });
    await view.click();
    await page.getByRole('dialog', { name: 'Job details' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.qa ?? null), 'opener', 'focus returns to the Jobs list button');
    await page.getByRole('tab', { name: 'Calendar' }).click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Dashboard/ }).click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Jobs/ }).click();
    await page.getByRole('tab', { name: 'Jobs' }).waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Jobs' }).getAttribute('aria-selected'), 'true', 'coming back to Jobs starts on the list');
    await page.getByRole('tab', { name: 'Jobs' }).focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('tab', { name: 'Calendar' }).getAttribute('aria-selected'), 'true');
    await context.close();
  }

  {
    const { context, page } = await open(1280, 'light');
    const title = await page.locator('.cal-nav h2').innerText();
    const warning = page.locator('.cal .alert-panel');
    await warning.waitFor();
    assert.match(await warning.innerText(), /1 app is not planned[\s\S]*legacy-app uses a time zone this server does not know/);
    assert.equal(await warning.locator('.cal-unplanned b').getAttribute('dir'), 'auto');
    await pick(page, dateOf(-9));
    const reason = page.locator('.cal-day .cal-item small').first();
    assert.equal(await reason.getAttribute('title'), LONG_REASON, 'the full reason stays available');
    assert.match(await reason.innerText(), /access key permissions…$/, 'the reason is cut at a word with an ellipsis');
    await noOverlap(page, 'long reason');
    await shoot(page, 'calendar-light-1280-not-planned.png');
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await page.locator(`.cal-grid[aria-label="${title}"][aria-busy=false]`).waitFor();
    await page.route('**/api/calendar?*', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, truncated: true, days: body.days.map(day => day.date === dateOf(1) ? { ...day, capped: true } : day) } }); });
    await page.getByRole('button', { name: 'Next month' }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await page.locator(`.cal-grid[aria-label="${title}"][aria-busy=false]`).waitFor();
    const capped = await show(page, dateOf(1));
    assert.match(await capped.locator('.cal-count').innerText(), /^\d+\+$/, 'a capped day says there are more');
    assert.match(await capped.locator('.cal-sr').textContent(), /at least \d+ planned/);
    assert.match(await page.locator('.cal').innerText(), /Days marked \+ have more/);
    await noClipping(page, 'capped day');
    await page.unroute('**/api/calendar?*');
    const menu = page.getByRole('button', { name: 'Open navigation' });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Apps/ }).click();
    const card = page.locator('article.site-card', { hasText: 'legacy-app' });
    await card.waitFor();
    assert.match(await card.innerText(), /Paused[\s\S]*Time zone unknown[\s\S]*Mars\/Olympus_Mons[\s\S]*Choose a time zone to restart them/);
    await shoot(page, 'apps-light-1280-zone-unknown.png');
    await card.getByRole('button', { name: 'Choose a time zone' }).click();
    const dialog = page.getByRole('dialog', { name: 'Backup schedule' });
    await dialog.waitFor();
    await dialog.getByText('does not know the saved time zone').waitFor();
    const zone = dialog.getByLabel('Time zone', { exact: true });
    await zone.waitFor();
    await page.waitForFunction(() => document.activeElement?.closest('.bd-zone') !== null);
    assert.equal(await zone.evaluate(element => element === document.activeElement), true, 'the unknown time zone select has the first focus, not Close');
    assert.equal(await zone.inputValue(), '', 'the unknown zone is not shown as another zone');
    assert.equal(await zone.locator('option:checked').innerText(), 'Choose a time zone');
    assert.equal(await zone.locator('option[value=""]').isDisabled(), true);
    assert.equal(await zone.getAttribute('aria-invalid'), 'true');
    await dialog.getByText('Choose a time zone. This server does not know the saved one.').waitFor();
    const saveSchedule = dialog.getByRole('button', { name: 'Save schedule' });
    assert.equal(await saveSchedule.isDisabled(), true, 'Save waits for a known zone');
    assert.equal(await dialog.getByText('Enter a valid five-field cron expression.').count(), 0);
    await shoot(page, 'schedule-dialog-zone-unknown.png');
    const sent = [];
    await page.route('**/api/sites/*/policy', route => { sent.push('policy'); return route.fulfill({ status: 400, json: { error: 'Choose a valid time zone.' } }); });
    await page.route('**/api/sites/*/incremental', route => { if (route.request().method() === 'PUT') sent.push('incremental'); return route.fallback(); });
    await zone.selectOption('Europe/Berlin');
    assert.equal(await zone.inputValue(), 'Europe/Berlin');
    await dialog.getByRole('radio', { name: 'Incremental' }).check();
    await page.waitForFunction(() => !document.querySelector('form.inc-form button[type=submit]').disabled, null, { timeout: 3000 }).catch(() => assert.fail('Save turns on once a zone is chosen'));
    await saveSchedule.click();
    await dialog.getByText('Choose a valid time zone.').waitFor();
    assert.deepEqual(sent, ['policy'], 'nothing else is saved when the schedule is refused');
    await page.unroute('**/api/sites/*/policy');
    await page.unroute('**/api/sites/*/incremental');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await context.close();
  }

  {
    const { context, page } = await open(1280, 'light');
    await page.evaluate(() => {
      const send = window.fetch;
      window.monthRequests = [];
      window.fetch = (input, init) => {
        if (String(input?.url ?? input).includes('/api/calendar?')) {
          const count = selector => document.querySelectorAll(selector).length;
          window.monthRequests.push({ busy: document.querySelector('.cal-grid')?.getAttribute('aria-busy') ?? 'no grid', results: count('.cal .cal-result'), notes: count('.cal .cal-note'), warnings: count('.cal .alert-panel'), empty: count('.cal .empty-state') });
        }
        return send(input, init);
      };
    });
    const unloaded = { busy: 'true', results: 0, notes: 0, warnings: 0, empty: 0 };
    const changesMonth = async (label, change) => {
      await page.evaluate(() => { window.monthRequests = []; });
      await change();
      await page.waitForFunction(() => window.monthRequests.length > 0);
      assert.deepEqual(await page.evaluate(() => window.monthRequests), [unloaded], `${label}: a new month shows nothing from the month before while it loads`);
    };
    const loaded = () => page.locator('.cal-grid[aria-busy=false]').waitFor();
    const press = name => page.getByRole('button', { name, exact: true }).click();
    await page.route('**/api/calendar?*', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, truncated: true } }); });
    await page.getByRole('button', { name: 'Next month' }).click();
    await loaded();
    await changesMonth('Today', () => press('Today'));
    await loaded();
    await changesMonth('Next month', () => press('Next month'));
    await loaded();
    const last = page.locator('.cal-cell').last();
    const below = addDays(await last.getAttribute('data-date'), 7);
    await last.focus();
    await changesMonth('arrow key', () => page.keyboard.press('ArrowDown'));
    await loaded();
    assert.equal(await focusedDate(page), below, 'keyboard focus moves into the next month');
    await page.unroute('**/api/calendar?*');
    await page.route('**/api/calendar?*', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, days: body.days.map(day => ({ ...day, succeeded: 0, failed: 0, review: 0, planned: 0 })) } }); });
    await press('Previous month');
    await page.getByText('Nothing in this month').waitFor();
    await changesMonth('empty month', () => press('Previous month'));
    await page.unroute('**/api/calendar?*');
    await page.route('**/api/calendar?*', route => route.fulfill({ status: 500, json: { error: 'Calendar is unavailable.' } }));
    await press('Previous month');
    await page.getByRole('heading', { name: 'Could not load the calendar' }).waitFor();
    await changesMonth('after an error', () => press('Previous month'));
    await page.getByRole('heading', { name: 'Could not load the calendar' }).waitFor();
    await context.close();
  }

  for (const scheme of ['light', 'dark']) for (const width of [1280, 390]) {
    const { context, page } = await open(width, scheme);
    await show(page, dateOf(-1));
    await noClipping(page, `${scheme} ${width}`);
    if (width < 600) assert.equal(await page.locator('.cal-count').first().isVisible(), false, 'the phone grid shows icons only');
    await pick(page, dateOf(-1));
    if (width < 600) {
      await page.waitForFunction(() => { const top = document.querySelector('.cal-day').getBoundingClientRect().top; return top >= 0 && top < innerHeight / 2; }, null, { timeout: 3000 }).catch(() => assert.fail('the day panel scrolls into view on a phone'));
    }
    await noClipping(page, `${scheme} ${width} with a day open`);
    await noOverlap(page, `${scheme} ${width}`);
    await pick(page, dateOf(-3));
    await noOverlap(page, `${scheme} ${width} review day`);
    await pick(page, dateOf(-1));
    await shoot(page, `calendar-${scheme}-${width}.png`);
    if (width >= 600) {
      await pick(page, dateOf(1));
      await shoot(page, `calendar-${scheme}-${width}-planned.png`);
    }
    await pick(page, dateOf(-8));
    if (width < 600) await shoot(page, `calendar-${scheme}-${width}-empty-day.png`);
    await context.close();
  }

  {
    const { context, page } = await open(390, 'dark');
    await page.route('**/api/state', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, jobs: [] } }); });
    await page.route('**/api/calendar?*', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, days: body.days.map(day => ({ ...day, succeeded: 0, failed: 0, review: 0, planned: 0 })) } }); });
    await page.reload();
    await page.getByRole('navigation', { name: 'Main navigation' }).waitFor({ state: 'attached' });
    const menu = page.getByRole('button', { name: 'Open navigation' });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: /^Jobs/ }).click();
    await page.getByRole('tab', { name: 'Calendar' }).click();
    await page.getByText('No backups yet').waitFor();
    await page.getByRole('button', { name: 'Schedule a backup' }).waitFor();
    await shoot(page, 'calendar-dark-390-empty.png');
    await context.close();
  }

  {
    const { context, page } = await open(1280, 'light');
    await page.route('**/api/calendar?*', route => route.fulfill({ status: 500, json: { error: 'Calendar is unavailable.' } }));
    await page.getByRole('button', { name: 'Next month' }).click();
    await page.getByRole('heading', { name: 'Could not load the calendar' }).waitFor();
    await page.unroute('**/api/calendar?*');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.locator('.cal-grid[aria-busy=false]').waitFor();
    await context.close();
  }
} finally {
  await browser?.close();
  server.close();
  db.close?.();
}
const real = failures.filter(entry => !/Failed to load resource: the server responded with a status of 500/.test(entry) && !/status of 400 .*\/api\/sites\/[^/]+\/policy$/.test(entry));
if (real.length) { console.error('Calendar browser checks failed:\n' + real.join('\n')); process.exit(1); }
console.log('Calendar browser checks passed.');
process.exit(0);
