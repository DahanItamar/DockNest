import './require-dist.js';
import { allowedPort } from '../tests/listen-allowed.js';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const port = await allowedPort();
const directory = await mkdtemp(join(tmpdir(), 'docknest-api-tokens-ui-')), shots = process.env.SHOTS_DIR || 'test-results/api-tokens', base = `http://127.0.0.1:${port}`;
await mkdir(shots, { recursive: true });
Object.assign(process.env, { DATA_DIR: directory, MASTER_KEY_FILE: join(directory, 'master.key'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured', SECURE_COOKIES: 'false', APP_ORIGIN: base });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js'), { db } = await import('../src/db.js'), { digest } = await import('../src/crypto.js');
const { createToken, revokeToken } = await import('../src/api-tokens/tokens.js');
const DAY = 86400000, iso = (at = Date.now()) => new Date(at).toISOString();
const user = randomUUID(), cookie = randomBytes(32).toString('base64url'), serverId = randomUUID();
db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, 'fixture@example.invalid', 'fixture', 'fixture', '[]', iso(), 'Fixture administrator', 'admin');
db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(cookie), user, 'fixture-csrf', Date.now() + 3600000, Date.now(), Date.now(), Date.now() - 3600000);
db.prepare("INSERT INTO settings VALUES('worker_heartbeat',?)").run(JSON.stringify({ running: true, lastSeen: iso() }));
db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,status,created_at) VALUES(?,?,?,?,?,?,?,'connected',?)").run(serverId, 'Server 1', '192.0.2.10', 22, 'root', 'fixture', '0'.repeat(64), iso());
const site = name => { const siteId = randomUUID(); db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ containers: [name.toLowerCase() + '-web'] }), iso()); return siteId; };
const longName = 'מערכת גיבוי של חנות ההזמנות הראשית ושל כל הסניפים באזור המרכז'; const shop = site('Shop'), wiki = site('Wiki'), ledger = site('Ledger'), long = site(longName);
const server = app.listen(port, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
const call = (token, path, method = 'POST') => fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token } });
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
let browser;
try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addCookies([{ name: 'dbm_session', value: cookie, url: base }]);
  const page = await context.newPage(), errors = [], reauths = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/auth/reauth', async route => {
    reauths.push(route.request().postDataJSON());
    db.prepare('UPDATE sessions SET authenticated_at=? WHERE token_hash=?').run(Date.now(), digest(cookie));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ reauthenticated: true }) });
  });
  await page.goto(base);
  await page.getByRole('dialog', { name: 'Check GitHub daily for new versions?' }).getByRole('button', { name: 'No, keep checks off' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByRole('navigation').getByRole('button', { name: 'Access', exact: true }).click();
  const card = page.locator('section.at-panel');
  await card.getByRole('heading', { name: 'API tokens', exact: true, level: 2 }).waitFor();
  await card.getByText('No API tokens yet', { exact: true }).waitFor();
  const example = await card.getByLabel('Example command').textContent();
  assert.equal(example, `curl -X POST ${base}/api/automation/apps/${shop}/backup \\\n  -H "Authorization: Bearer $DOCKNEST_TOKEN"`);
  assert.doesNotMatch(example, /\?|token=/i);
  await card.screenshot({ path: join(shots, 'empty-light.png'), animations: 'disabled' });

  await card.getByRole('button', { name: 'Create token', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create API token' });
  await create.waitFor();
  assert.equal(await create.getByLabel('Name').evaluate(element => element === document.activeElement), true, 'the name field has focus');
  assert.equal(await create.getByRole('radio', { name: '90 days' }).isChecked(), true, 'the default expiry is 90 days');
  assert.equal(await create.getByText(/never/i).count(), 0, 'there is no never-expires choice');
  await create.getByRole('button', { name: 'Create token', exact: true }).click();
  await create.getByText('Give the token a name.', { exact: false }).first().waitFor();
  assert.equal(await create.locator('.field-error').count() >= 3, true, 'name, apps and actions errors show after the first attempt');
  assert.equal(await create.getByRole('button', { name: 'Create token', exact: true }).getAttribute('aria-disabled'), 'true');
  await create.screenshot({ path: join(shots, 'create-errors-light.png'), animations: 'disabled' });
  await create.getByLabel('Name').fill('Nightly script');
  await create.getByRole('checkbox', { name: 'Shop' }).check();
  await create.getByRole('checkbox', { name: 'Wiki' }).check();
  await create.getByRole('checkbox', { name: /Back up now/ }).check();
  await create.getByRole('radio', { name: '30 days' }).check();
  assert.equal(await create.locator('.field-error').count(), 0);
  await page.waitForTimeout(500);
  const segment = await create.locator('.at-presets label.selected').evaluate(label => {
    const paint = value => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const context = canvas.getContext('2d'); context.fillStyle = value; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const light = rgb => { const [r, g, b] = rgb.map(channel => { const unit = channel / 255; return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const style = getComputedStyle(label), text = paint(style.color), ground = paint(style.backgroundColor), track = paint(getComputedStyle(label.parentElement).backgroundColor);
    const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    return { text: ratio(text, ground), edge: style.borderTopColor !== 'rgba(0, 0, 0, 0)' && style.borderTopWidth === '1px', ground: ratio(ground, track) };
  });
  assert.ok(segment.text >= 4.5, 'the selected expiry text meets AA: ' + segment.text);
  assert.ok(segment.edge, 'the selected expiry segment has a visible outline');
  await create.screenshot({ path: join(shots, 'create-light.png'), animations: 'disabled' });
  await create.getByRole('button', { name: 'Create token', exact: true }).click();
  await create.getByText('Please confirm it is you', { exact: true }).waitFor();
  await create.getByLabel('Password').fill('fixture-password');
  await create.getByLabel('Authenticator code').fill('123456');
  await create.getByRole('button', { name: 'Verify and continue' }).click();
  assert.equal(reauths.length, 1, 'creating a token asks for a fresh check first');

  const once = page.getByRole('dialog', { name: 'Copy your token now' });
  await once.waitFor();
  await once.getByText('This is the only time you will see it', { exact: true }).waitFor();
  const token = (await once.getByTestId('api-token-value').textContent()).trim();
  assert.match(token, /^dnt_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
  const done = once.getByRole('button', { name: 'Done', exact: true });
  assert.equal(await done.isDisabled(), true, 'Done waits for the stored-safely box');
  await once.getByRole('button', { name: 'Copy', exact: true }).click();
  await once.getByRole('button', { name: 'Copied', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), token, 'Copy puts the token on the clipboard');
  const command = await once.locator('pre').nth(1).textContent();
  assert.equal(command, `curl -X POST ${base}/api/automation/apps/${shop}/backup \\\n  -H "Authorization: Bearer $DOCKNEST_TOKEN"`);
  for (const leave of [() => page.keyboard.press('Escape'), () => page.keyboard.press('Escape'), () => once.getByRole('button', { name: 'Close dialog' }).click(), () => page.keyboard.press('Escape')]) {
    await leave();
    await page.waitForTimeout(150);
    assert.equal(await once.isVisible(), true, 'the token dialog stays open until the stored-safely box is ticked');
    assert.equal((await once.getByTestId('api-token-value').textContent()).trim(), token);
  }
  await once.getByText('The token cannot be shown again. Copy it, then tick the box to close.', { exact: true }).waitFor();
  assert.equal(await once.getByRole('checkbox', { name: 'I copied the token and stored it safely' }).evaluate(element => element === document.activeElement), true, 'focus moves to the stored-safely box');
  await once.getByRole('checkbox', { name: 'I copied the token and stored it safely' }).check();
  assert.equal(await once.getByText('The token cannot be shown again.', { exact: false }).count(), 0);
  assert.equal(await done.isEnabled(), true);
  await once.getByTestId('api-token-value').evaluate(element => { element.textContent = 'dnt_0123456789abcdef_EXAMPLExONLYxNOTxAxREALxTOKENx0123456789abc'; });
  await once.screenshot({ path: join(shots, 'shown-once-light.png'), animations: 'disabled' });
  await done.click();
  await once.waitFor({ state: 'detached' });
  await card.getByText('Nightly script is ready. DockNest does not keep the token itself.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(value => document.documentElement.outerHTML.includes(value), token), false, 'the token leaves the page when the dialog closes');

  const started = await call(token, `/api/automation/apps/${shop}/backup`);
  assert.equal(started.status, 202, 'the new token starts a backup of a chosen app');
  assert.equal((await call(token, `/api/automation/apps/${ledger}/backup`)).status, 403, 'the token cannot touch an app it was not given');
  assert.equal((await call(token, `/api/automation/apps/${shop}/restore-test`)).status, 403, 'the token cannot run an action it was not given');

  const other = (name, apps, actions, days, at = Date.now()) => createToken({ name, apps, actions, expiresInDays: days }, user, at).item.id;
  other('Uptime monitor', [wiki], ['restore-test'], 5);
  revokeToken(other('Old deploy hook', [ledger], ['backup'], 90, Date.now() - 20 * DAY), user, Date.now() - 2 * DAY);
  other('CI pipeline', [shop, wiki, ledger, long], ['backup', 'restore-test'], 30, Date.now() - 40 * DAY);
  await page.reload();
  await page.getByRole('navigation').getByRole('button', { name: 'Access', exact: true }).click();
  await card.getByText('4 tokens', { exact: true }).waitFor();
  const row = name => card.locator('tbody tr').filter({ has: page.getByText(name, { exact: true }) });
  await row('Nightly script').getByText('just now', { exact: false }).or(row('Nightly script').getByText(/ago$/)).first().waitFor();
  await row('Uptime monitor').getByText(/Expires in 5 days|Expires within a day/).waitFor();
  await row('Old deploy hook').getByText(/^Revoked /).waitFor();
  await row('CI pipeline').getByText(/^Expired /).waitFor();
  assert.equal(await row('Old deploy hook').getAttribute('class'), 'at-dead');
  assert.equal(await row('CI pipeline').getByRole('button', { name: 'Remove CI pipeline' }).count(), 1);
  assert.equal(await row('Nightly script').getByRole('button', { name: 'Remove Nightly script' }).count(), 0, 'a working token cannot be removed without revoking it first');
  const chip = row('CI pipeline').locator('.at-chip', { hasText: 'מערכת גיבוי' });
  const chipShape = await chip.evaluate(node => { const cell = node.closest('td').getBoundingClientRect(), box = node.getBoundingClientRect(); return { clipped: node.scrollWidth > node.clientWidth, ellipsis: getComputedStyle(node).textOverflow, inside: box.right <= cell.right + 1 && box.left >= cell.left - 1, title: node.title, dir: node.dir }; });
  assert.deepEqual(chipShape, { clipped: true, ellipsis: 'ellipsis', inside: true, title: longName, dir: 'auto' }, 'a long app name is cut with an ellipsis inside its cell and keeps its full name as a title');
  assert.equal(await overflow(page), false);
  await card.screenshot({ path: join(shots, 'table-light.png'), animations: 'disabled' });

  await row('Nightly script').getByRole('button', { name: 'Revoke Nightly script' }).click();
  const revoke = page.getByRole('dialog', { name: 'Revoke Nightly script?' });
  await revoke.waitFor();
  await revoke.getByText('Scripts that use this token stop working at once. This cannot be undone.', { exact: true }).waitFor();
  assert.equal(await revoke.getByRole('button', { name: 'Revoke token' }).getAttribute('class'), 'danger');
  await revoke.screenshot({ path: join(shots, 'revoke-light.png'), animations: 'disabled' });
  await revoke.getByRole('button', { name: 'Revoke token' }).click();
  await revoke.waitFor({ state: 'detached' });
  await card.getByText(/^Nightly script was revoked\./).waitFor();
  await row('Nightly script').getByText(/^Revoked /).waitFor();
  await card.getByText('missing, wrong, expired or revoked', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Remove Nightly script', 'focus lands on the revoked token row');
  const refused = await call(token, `/api/automation/apps/${shop}/backup`);
  assert.equal(refused.status, 401, 'a revoked token stops working at once');
  assert.equal((await refused.json()).code, 'TOKEN_INVALID');

  await row('Old deploy hook').getByRole('button', { name: 'Remove Old deploy hook' }).click();
  await card.getByText('Old deploy hook was removed from the list.', { exact: true }).waitFor();
  await card.getByText('3 tokens', { exact: true }).waitFor();
  assert.equal(await row('Old deploy hook').count(), 0);

  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await card.screenshot({ path: join(shots, 'table-dark.png'), animations: 'disabled' });
  await card.getByRole('button', { name: 'Create token', exact: true }).click();
  await create.waitFor();
  await create.screenshot({ path: join(shots, 'create-dark.png'), animations: 'disabled' });
  await create.getByRole('button', { name: 'Cancel', exact: true }).click();
  await create.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo(0, 0));
  await card.scrollIntoViewIfNeeded();
  assert.equal(await overflow(page), false, 'no sideways scrolling at 390 px');
  for (const cell of await card.locator('tbody td').all()) assert.equal(await cell.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, 'every phone card cell fits');
  await page.evaluate(() => document.activeElement?.blur());
  await page.setViewportSize({ width: 390, height: 3200 });
  await card.screenshot({ path: join(shots, 'table-mobile.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await card.getByRole('button', { name: 'Create token', exact: true }).click();
  await create.waitFor();
  assert.equal(await create.evaluate(element => element.getBoundingClientRect().right <= innerWidth && element.getBoundingClientRect().left >= 0), true, 'the dialog fits a phone');
  assert.equal(await overflow(page), false);
  await create.screenshot({ path: join(shots, 'create-mobile.png'), animations: 'disabled' });
  await create.getByRole('button', { name: 'Close dialog' }).click();
  {
    const open = async (width, height, scheme, prepare) => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
      await context.addCookies([{ name: 'dbm_session', value: cookie, url: base }]);
      await context.addInitScript(s => { try { localStorage.setItem('docknest-theme', s); } catch {} }, scheme);
      const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      await prepare?.(page);
      await page.goto(base);
      if (width < 900) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await page.getByRole('navigation').getByRole('button', { name: 'Access', exact: true }).click();
      return { context, page };
    };
    const gone = site('Gone app'), alsoGone = site('מערכת ישנה עם שם ארוך מאוד שהוסרה מהרשימה');
    const part = createToken({ name: 'Partly removed', apps: [shop, gone], actions: ['backup'], expiresInDays: 90 }, user);
    const none = createToken({ name: 'Nothing left', apps: [gone, alsoGone], actions: ['backup'], expiresInDays: 90 }, user);
    for (const removed of [gone, alsoGone]) db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(removed, iso());
    for (const [width, height, scheme] of [[1280, 900, 'light'], [390, 844, 'dark']]) {
      const { context, page } = await open(width, height, scheme);
      const row = name => page.locator('.at-panel tr', { hasText: name });
      await row('Nothing left').waitFor();
      assert.equal(await row('Nothing left').locator('.at-chip', { hasText: /^Removed: / }).count(), 2);
      assert.equal(await row('Partly removed').locator('.at-chip', { hasText: /^Removed: / }).count(), 1);
      assert.equal(await row('Nothing left').getByText('No app left. This token cannot start anything.').count(), 1);
      assert.equal(await row('Partly removed').getByText(/No app left/).count(), 0);
      assert.equal(await overflow(page), false);
      if (width >= 900) assert.deepEqual(await page.locator('.at-panel td').evaluateAll(list => list.filter(td => td.scrollWidth > td.clientWidth).map(td => td.textContent)), [], 'no cell is cut off');
      assert.equal(await row('Nothing left').getByText(/No app left/).evaluate(e => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= e.closest('td').getBoundingClientRect().right + 1), true, 'the note is shown in full');
      if (width < 900) await page.setViewportSize({ width, height: 2200 });
      await page.locator('.at-panel').screenshot({ path: join(shots, `tokens-removed-${width}-${scheme}.png`), animations: 'disabled' });
      await context.close();
    }
    db.prepare('DELETE FROM api_tokens WHERE id IN (?,?)').run(part.item.id, none.item.id);
  }
  {
    const open = async (width, height, scheme, prepare) => {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
      await context.addCookies([{ name: 'dbm_session', value: cookie, url: base }]);
      await context.addInitScript(s => { try { localStorage.setItem('docknest-theme', s); } catch {} }, scheme);
      const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
      await prepare?.(page);
      await page.goto(base);
      if (width < 900) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await page.getByRole('navigation').getByRole('button', { name: 'Access', exact: true }).click();
      return { context, page };
    };
    for (const [width, height, scheme] of [[1280, 900, 'light'], [390, 844, 'dark']]) {
      let fail = true;
      const { context, page } = await open(width, height, scheme, p => p.route('**/api/api-tokens', async route => { if (fail) return route.fulfill({ status: 500, json: { error: 'The server could not complete the request.' } }); await new Promise(resolve => setTimeout(resolve, 400)); return route.continue(); }));
      const panel = page.locator('.at-panel');
      await panel.getByText('Could not load API tokens').waitFor();
      assert.equal(await panel.getByText('Loading API tokens').count(), 0);
      assert.equal(await panel.getByText(/No tokens/).count(), 0);
      assert.equal(await panel.getByRole('button', { name: 'Create token' }).count(), 0);
      assert.equal(await panel.getByRole('alert').count(), 1);
      await panel.screenshot({ path: join(shots, `tokens-failed-${width}-${scheme}.png`), animations: 'disabled' });
      await panel.getByRole('button', { name: 'Try again' }).focus();
      fail = false;
      await page.keyboard.press('Enter');
      await panel.getByText('Loading API tokens').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'at-title', 'focus stays in the panel while it loads');
      await panel.getByRole('button', { name: 'Create token' }).waitFor();
      assert.equal(await panel.getByText('Could not load API tokens').count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'at-title');
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log('API tokens UI passed: empty state with a working curl example, create with checks and a fresh sign-in check, show once with copy and stored-safely box, scoped use, revoke and remove, light and dark, 390 px phone layout.');
} finally {
  await browser?.close(); await new Promise(resolve => server.close(resolve)); db.close(); await rm(directory, { recursive: true, force: true });
}
