import './require-dist.js';
import { allowedPort } from '../tests/listen-allowed.js';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { labelViolations } from './label-in-name.js';
import { randomBytes, randomUUID } from 'node:crypto';

const port = await allowedPort();
const directory = await mkdtemp(join(tmpdir(), 'docknest-storage-check-ui-'));
const shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });
Object.assign(process.env, { DATA_DIR: directory, MASTER_KEY_FILE: join(directory, 'master.key'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: `http://127.0.0.1:${port}` });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js'), { db, id } = await import('../src/db.js'), { digest, seal } = await import('../src/crypto.js');
const GB = 1e9, HOUR = 3600_000, now = Date.now(), iso = value => new Date(value).toISOString();
const user = id(), token = randomBytes(32).toString('base64url');
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'fixture@example.invalid', 'fixture', seal('JBSWY3DPEHPK3PXP'), '[]', iso(now), 'Fixture administrator', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'fixture-csrf', now + HOUR, now, now, now);
db.prepare("INSERT INTO settings VALUES('worker_heartbeat',?)").run(JSON.stringify({ running: true, lastSeen: iso(now) }));
db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run('server-a', 'server-a', 'server.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), iso(now));
for (const name of ['shop-db', 'wiki', 'crm', 'docs', 'chat', 'media']) db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(name, 'server-a', name, '{}', iso(now));
const target = name => {
  const targetId = randomUUID();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, name, 's3.example.invalid', 443, name, '', 's3-access-key', seal(JSON.stringify({ accessKeyId: 'fixture', secretAccessKey: 'fixture' })), '/docknest', 0, 'connected', iso(now), iso(now));
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'s3',?)").run(targetId, JSON.stringify({ endpoint: 'https://s3.example.invalid', region: 'us-east-1', bucket: name, pathStyle: true, objectLock: null }));
  return targetId;
};
const backups = [];
const seed = (targetId, siteId, count, size, { verified = 1 } = {}) => {
  for (let index = 0; index < count; index++) {
    const backupId = randomUUID(), capturedAt = iso(now - (count - index) * 24 * HOUR);
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,finished_at) VALUES(?,?,'backup','completed','completed',?,?)").run(backupId, siteId, capturedAt, capturedAt);
    db.prepare("INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,?,?,'{}',0,?,?)").run(backupId, siteId, backupId, capturedAt, `s3:${targetId}:/docknest/server-a/${siteId}/${backupId}.enc`, size, 'a'.repeat(64), verified, capturedAt);
    backups.push({ backupId, targetId, siteId, size });
  }
};
const offsite = target('offsite-bucket'), archive = target('archive-bucket'), nas = target('nas-bucket'), emptied = target('emptied-bucket');
seed(offsite, 'shop-db', 10, 12 * GB); seed(offsite, 'wiki', 23, 4 * GB);
seed(archive, 'crm', 20, 20 * GB); seed(archive, 'docs', 13, 4 * GB);
seed(nas, 'chat', 1, 260 * GB); seed(nas, 'media', 1, 260 * GB); seed(emptied, 'docs', 1, GB);
const limit = (targetId, bytes, kept, state = 'ok', reason = null) => db.prepare('INSERT INTO storage_target_limits(target_id,limit_bytes,state,reason,protected_bytes,checked_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(targetId, bytes, state, reason, kept, iso(now), iso(now));
limit(offsite, 500 * GB, 16 * GB); limit(archive, 500 * GB, 24 * GB); limit(nas, 500 * GB, 520 * GB, 'unmet', 'protected');
const damaged = backups.find(item => item.targetId === archive && item.siteId === 'crm');
db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(damaged.backupId);
const runId = randomUUID(), checked = backups.filter(item => item.targetId !== nas), finished = iso(now - 2 * HOUR);
db.prepare("INSERT INTO storage_check_runs(id,trigger,state,total,bytes,passed,damaged,missing,unreachable,skipped,requested_by,started_at,finished_at) VALUES(?,'manual','completed',?,?,?,1,0,0,0,?,?,?)").run(runId, checked.length, checked.reduce((sum, item) => sum + item.size, 0), checked.length - 1, user, iso(now - 3 * HOUR), finished);
for (const item of checked) db.prepare("INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size,state,checked_at) VALUES(?,?,?,'main',?,?,?,?)").run(runId, item.backupId, item.targetId, 'fixture', item.size, item === damaged ? 'damaged' : 'passed', finished);
for (const item of backups.filter(entry => entry.targetId === emptied)) db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(item.backupId, 'fixture', iso(now - HOUR));

const server = app.listen(port, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${port}`;
let browser; const errors = [];
try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
  const open = async scheme => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme });
    await context.addCookies([{ name: 'dbm_session', value: token, url: base }]);
    await context.addInitScript(value => { try { localStorage.setItem('docknest-theme', value); } catch { } }, scheme);
    const page = await context.newPage(); page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
    await page.goto(base);
    const ask = page.getByRole('dialog', { name: 'Check GitHub daily for new versions?' });
    if (await ask.waitFor({ timeout: 2500 }).then(() => true, () => false)) { await ask.getByRole('button', { name: 'No, keep checks off' }).click(); await page.getByRole('dialog').waitFor({ state: 'detached' }); }
    await page.getByRole('button', { name: 'Storage', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Storage check' }).waitFor();
    await page.locator('.storage-card', { hasText: 'nas-bucket' }).waitFor();
    assert.deepEqual(await labelViolations(page), [], 'every button name starts with or contains its visible text');
    return { context, page };
  };
  const shot = async (page, name, width, scheme, full = true) => { if (!shots) return; await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(300); await page.screenshot({ path: join(shots, `${name}-${width}-${scheme}.png`), fullPage: full }); };
  const card = (page, name) => page.locator('.storage-card', { hasText: name });

  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open(scheme);
    assert.equal(await page.getByRole('table', { name: 'Space by destination' }).locator('tbody tr').count(), 3, 'the destination table renders without a kept-by-storage column');
    const banner = page.getByRole('alert').filter({ hasText: '1 backup is damaged' });
    await banner.waitFor();
    await banner.getByRole('button', { name: 'Show damaged backup' }).click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'sc-damaged');
    const row = page.locator('#sc-damaged tbody tr');
    assert.equal(await row.count(), 1);
    assert.match(await row.innerText(), /crm[\s\S]*server-a[\s\S]*archive-bucket[\s\S]*Damaged[\s\S]*It stays until a new backup replaces it and retention removes it\.[\s\S]*20 GB[\s\S]*Back up again/);
    assert.equal(await row.locator('td').evaluateAll(cells => cells.every(cell => cell.scrollHeight <= cell.clientHeight + 1 && [...cell.querySelectorAll('small')].every(note => note.scrollWidth <= note.clientWidth + 1))), true, 'no text in the damaged list is cut off');
    assert.match(await card(page, 'archive-bucket').locator('.sc-last').innerText(), /Last checked 2 hours ago\s+1 damaged, 32 OK/);
    assert.match(await card(page, 'offsite-bucket').locator('.sc-last').innerText(), /33 backups OK/);
    assert.match(await card(page, 'nas-bucket').locator('.sc-last').innerText(), /Never checked/);
    assert.match(await card(page, 'emptied-bucket').locator('.sc-last').innerText(), /Last checked 2 hours ago\s+No backups stored here now/);
    assert.match(await card(page, 'offsite-bucket').locator('.sl-usage').innerText(), /42% of the limit/);
    assert.equal(await card(page, 'offsite-bucket').locator('progress.sl-bar.is-ok').count(), 1);
    assert.match(await card(page, 'archive-bucket').locator('.sl-usage').innerText(), /Close to the limit[\s\S]*90% of the limit|90% of the limit[\s\S]*Close to the limit/);
    assert.equal(await card(page, 'archive-bucket').locator('progress.sl-bar.is-near').count(), 1);
    const unmet = card(page, 'nas-bucket').locator('.sl-usage');
    assert.match(await unmet.innerText(), /104% of the limit[\s\S]*Can't stay under the limit safely[\s\S]*520 GB/);
    assert.equal(await card(page, 'nas-bucket').locator('progress.sl-bar.is-over').count(), 1);
    assert.equal(await page.getByText('Schedule', { exact: true }).count() > 0, true);
    await shot(page, 'storage-check-page', 1280, scheme);
    await shot(page, 'storage-check-page', 390, scheme);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll at 390');
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.getByRole('button', { name: 'Schedule check' }).click();
    const dialog = page.getByRole('dialog', { name: 'Scheduled storage check' });
    await dialog.waitFor();
    assert.equal(await dialog.getByLabel('How often').isDisabled(), true, 'off by default');
    await shot(page, 'storage-check-dialog-off', 1280, scheme, false);
    await dialog.getByRole('switch', { name: 'Check automatically' }).click();
    await dialog.getByLabel('How often').selectOption('weekly');
    assert.equal(await dialog.getByLabel('Day').inputValue(), '0');
    await dialog.getByLabel('How often').selectOption('monthly');
    assert.equal(await dialog.getByLabel('Day').inputValue(), '1');
    await dialog.getByLabel('Day').selectOption('15');
    await dialog.getByLabel('Time').fill('04:15');
    await shot(page, 'storage-check-dialog-on', 1280, scheme, false);
    await shot(page, 'storage-check-dialog-on', 390, scheme, false);
    await page.setViewportSize({ width: 1280, height: 900 });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('.sc-facts').getByText('Monthly, the 15th 04:15 UTC').waitFor();
    const settings = db.prepare('SELECT enabled,cadence,next_due_at FROM storage_check_settings WHERE id=1').get();
    assert.deepEqual([settings.enabled, settings.cadence, new Date(settings.next_due_at).getUTCDate(), settings.next_due_at.slice(11, 16)], [1, 'monthly', 15, '04:15']);
    await page.getByRole('button', { name: 'Schedule check' }).click();
    await dialog.getByRole('switch', { name: 'Check automatically' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await page.locator('.sc-facts').getByText('Off', { exact: true }).waitFor();

    await page.getByRole('button', { name: 'Check now' }).click();
    await page.getByRole('group', { name: 'Storage check progress' }).waitFor();
    assert.match(await page.getByRole('group', { name: 'Storage check progress' }).innerText(), /Checking 0 of 68/);
    await shot(page, 'storage-check-running', 1280, scheme, false);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('button', { name: 'Stop check' }).click();
    await page.getByRole('button', { name: 'Check now' }).waitFor();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM storage_check_runs WHERE state='running'").get().n, 0);
    await page.locator('.sc-facts').getByText(/^Stopped .* before any backup was read$/).waitFor();
    assert.equal(await page.getByRole('alert').filter({ hasText: '1 backup is damaged' }).count(), 1, 'a stopped check keeps known damage visible');

    await card(page, 'offsite-bucket').getByRole('button', { name: 'More actions for offsite-bucket' }).click();
    await page.getByRole('menuitem', { name: 'Space limit for offsite-bucket' }).click();
    const limitDialog = page.getByRole('dialog', { name: 'Space limit' });
    await limitDialog.waitFor();
    const input = limitDialog.getByLabel('Space limit in GB (optional)');
    assert.equal(await input.inputValue(), '500');
    await input.fill('0.5');
    await limitDialog.getByText('Enter a plain number of GB, at least 1.1 GB, or leave this empty.').waitFor();
    assert.equal(await limitDialog.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled'), 'true');
    for (const text of ['1e3', '0x20', '1,5e3', '12abc', '-5', '1 000']) {
      await input.fill(text);
      await limitDialog.getByText('Enter a plain number of GB, at least 1.1 GB, or leave this empty.').waitFor();
      assert.equal(await limitDialog.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled'), 'true', text);
    }
    await input.fill('99999999999999');
    await limitDialog.getByText('That limit is larger than DockNest can store. Enter a smaller number of GB.').waitFor();
    await input.fill('10');
    await limitDialog.getByText('The newest backups of your apps already need 16 GB. Choose 16 GB or more, or leave this empty.').waitFor();
    await shot(page, 'storage-limit-too-low', 1280, scheme, false);
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.equal(await limitDialog.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled'), 'true');
    await input.fill('100');
    await limitDialog.locator('.def-list').getByText(/backups, /).waitFor();
    const save = limitDialog.getByRole('button', { name: 'Save' });
    await save.click();
    await limitDialog.getByRole('alert').filter({ hasText: 'This cannot be undone.' }).waitFor();
    await shot(page, 'storage-limit-confirm', 1280, scheme, false);
    await shot(page, 'storage-limit-confirm', 390, scheme, false);
    await page.setViewportSize({ width: 1280, height: 900 });
    if (scheme === 'dark') {
      await limitDialog.getByRole('button', { name: 'Cancel' }).click();
      await limitDialog.waitFor({ state: 'detached' });
      assert.equal(db.prepare('SELECT limit_bytes FROM storage_target_limits WHERE target_id=?').get(offsite).limit_bytes, 500 * GB, 'cancel changes nothing');
    } else {
      await limitDialog.getByRole('button', { name: 'Remove and save' }).click();
      await limitDialog.waitFor({ state: 'detached' });
      await card(page, 'offsite-bucket').getByText(/Space limit saved\. DockNest removes \d+ backups from offsite-bucket shortly\./).waitFor();
      assert.equal(db.prepare('SELECT limit_bytes FROM storage_target_limits WHERE target_id=?').get(offsite).limit_bytes, 100 * GB);
      await card(page, 'offsite-bucket').getByRole('button', { name: 'More actions for offsite-bucket' }).click();
      await page.getByRole('menuitem', { name: 'Space limit for offsite-bucket' }).click();
      await limitDialog.waitFor();
      await input.fill('');
      const refreshed = { report: 0, check: 0 };
      page.on('response', response => { const url = new URL(response.url()); if (response.request().method() === 'GET' && url.pathname === '/api/storage-report') refreshed.report++; if (response.request().method() === 'GET' && url.pathname === '/api/storage-checks') refreshed.check++; });
      await limitDialog.getByRole('button', { name: 'Remove limit' }).click();
      await limitDialog.waitFor({ state: 'detached' });
      await card(page, 'offsite-bucket').getByText('Space limit removed from offsite-bucket.').waitFor();
      assert.equal(await card(page, 'offsite-bucket').locator('.sl-usage').count(), 0);
      for (let wait = 0; wait < 50 && (!refreshed.report || !refreshed.check); wait++) await page.waitForTimeout(100);
      assert.ok(refreshed.report >= 1, 'a storage action reloads the space report without a page reload');
      assert.ok(refreshed.check >= 1, 'a storage action reloads the storage check without a page reload');
      limit(offsite, 500 * GB, 16 * GB);
    }
    await context.close();
  }
  const copied = backups.filter(item => item.siteId === 'shop-db').at(-1);
  db.prepare("INSERT INTO backup_copies(backup_id,target_id,path,status,attempts,last_error,alerted,created_at,updated_at) VALUES(?,?,?,'gave_up',1,?,1,?,?)").run(copied.backupId, archive, `s3:${archive}:/docknest/server-a/shop-db/${copied.backupId}.enc`, 'The copy no longer matches its fingerprint.', iso(now), iso(now));
  db.prepare("INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size,state,checked_at) VALUES(?,?,?,'copy',?,?,'damaged',?)").run(runId, copied.backupId, archive, 'fixture', copied.size, finished);
  {
    const { context, page } = await open('light');
    await page.getByRole('alert').filter({ hasText: '2 backups are damaged' }).waitFor();
    const copyRow = page.locator('#sc-damaged tbody tr', { hasText: 'shop-db' });
    assert.match(await copyRow.innerText(), /archive-bucket[\s\S]*Copy[\s\S]*Damaged[\s\S]*Retry copy/);
    assert.doesNotMatch(await copyRow.innerText(), /It stays until/);
    await shot(page, 'storage-check-retry-copy', 1280, 'light');
    await page.setViewportSize({ width: 1280, height: 900 });
    await copyRow.getByRole('button', { name: 'Retry copy: shop-db to archive-bucket' }).click();
    await page.getByText('Copy of shop-db to archive-bucket queued again.').waitFor();
    assert.equal(db.prepare('SELECT status FROM backup_copies WHERE backup_id=? AND target_id=?').get(copied.backupId, archive).status, 'pending');
    await page.getByRole('alert').filter({ hasText: '1 backup is damaged' }).waitFor();
    await context.close();
  }
  for (const item of backups.filter(entry => entry.siteId === 'wiki').slice(0, 3)) {
    db.prepare('UPDATE backups SET verified=0 WHERE id=?').run(item.backupId);
    db.prepare("INSERT INTO backup_verifications(backup_id,kind,status,evidence,checked_at) VALUES(?,'integrity','failed',?,?)").run(item.backupId, JSON.stringify({ status: 'failed', method: 'startup published package existence and size check unavailable or failed' }), finished);
  }
  db.prepare("INSERT INTO settings VALUES('artifact_reconciliation',?)").run(JSON.stringify({ pending: 2, emptied: { [nas]: 2 }, oddSizes: { [backups.find(item => item.targetId === archive && item.siteId !== 'crm').backupId]: 2 }, checkedAt: new Date().toISOString() }));
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open(scheme);
    const notice = card(page, 'offsite-bucket').getByRole('alert').filter({ hasText: '3 backups need a check' });
    await notice.waitFor();
    assert.match(await notice.innerText(), /Their storage was away for a while, so they are not counted as verified\. Check now reads every backup and copy on all your storage and verifies them again\. Your cloud provider may charge for downloads\./);
    assert.match(await card(page, 'nas-bucket').getByRole('alert').filter({ hasText: 'No backups found' }).innerText(), /No backups found[\s\S]*DockNest expects 2 backups here but finds none\./);
    const odd = card(page, 'archive-bucket').getByRole('alert').filter({ hasText: '1 backup needs a check' });
    assert.match(await odd.innerText(), /DockNest cannot tell whether it is good: its storage was away or reports a different file size each time\. Check now reads every backup and copy on all your storage and verifies it again\./);
    await odd.scrollIntoViewIfNeeded(); await shot(page, 'storage-check-notice-size', 1280, scheme, false);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await notice.scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll with the notice at ' + width);
      await shot(page, 'storage-check-notice', width, scheme, false);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    assert.deepEqual(await labelViolations(page), []);
    if (scheme === 'dark') {
      await notice.getByRole('button', { name: 'Check now' }).click();
      await page.getByRole('group', { name: 'Storage check progress' }).waitFor();
      await notice.getByText('A storage check is running now.').waitFor();
      assert.equal(await notice.getByRole('button').count(), 0);
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log('Synthetic storage check and space limit UI passed: damaged banner and table, retry of a damaged copy, card results, notices for backups that need a check and for a destination without backups, schedule dialog, check now and stop, limit bar tones, unmet panel, limit validation, confirm step and removal, light and dark at 1280 and 390. Fake data only.');
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); db.close(); await rm(directory, { recursive: true, force: true }); }
