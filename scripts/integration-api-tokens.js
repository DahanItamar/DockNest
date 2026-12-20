import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const curl = (...args) => new Promise((resolve, reject) => execFile('curl', ['-sS', '--max-time', '20', '-w', '\n%{http_code}', ...args], { maxBuffer: 1024 * 1024 }, (error, stdout) => {
  if (error) return reject(new Error('curl could not reach the in-process DockNest server'));
  const at = stdout.lastIndexOf('\n'), text = stdout.slice(0, at);
  let body = null; try { body = text ? JSON.parse(text) : null; } catch { body = { unreadable: true }; }
  resolve({ status: Number(stdout.slice(at + 1)), body, text });
}));

export async function runApiTokensScenario({ run, until, hosts, servers, db, record }) {
  const { app } = await import('../src/server.js');
  const { createToken, revokeToken } = await import('../src/api-tokens/tokens.js');
  const { claimJob, executeJob } = await import('../src/engine.js');
  const { saveSettings } = await import('../src/restore-tests/settings.js');
  const rt = await import('../src/restore-tests/engine.js');
  const [source, target] = hosts;
  rt.testTiming.scale = 0.25; rt.testTiming.cancelPollMs = 200;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const listener = app.listen(0, '127.0.0.1'); await new Promise((resolve, reject) => { listener.once('listening', resolve); listener.once('error', reject); });
  const base = `http://127.0.0.1:${listener.address().port}`;
  try {
    await run('exec', source, 'sh', '-c', 'docker image inspect docknest-at:local >/dev/null 2>&1 || docker build -q -t docknest-at:local --label docknest.qa=api-tokens /fixture-site');
    await run('exec', source, 'docker', 'run', '-d', '--name', 'at-shop', '-v', 'at-shop-data:/site', 'docknest-at:local');
    await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'at-shop')) === 'healthy', 'at-shop is not healthy');
    const siteId = randomUUID(), otherId = randomUUID(), cfg = containers => ({ containers, stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, externalReferencesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false, maintenance: { required: false } });
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, 'at-shop', JSON.stringify(cfg(['at-shop'])), new Date().toISOString());
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(otherId, servers[0].id, 'at-other', JSON.stringify(cfg(['at-other'])), new Date().toISOString());
    const owner = db.prepare("SELECT id FROM users WHERE role='admin' AND disabled=0 LIMIT 1").get()?.id ?? (() => {
      const id = randomUUID();
      db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,'fixture','fixture','[]',1,?,'QA administrator','admin')").run(id, id + '@example.invalid', new Date().toISOString());
      return id;
    })();
    saveSettings(db.prepare('SELECT * FROM sites WHERE id=?').get(siteId), { enabled: false, cadence: 'weekly', serverId: servers[1].id, allowLiveServer: false, allowInternet: false, timeLimitMinutes: 30, memoryMb: 1024, cpus: 1, probe: { service: 'at-shop', port: 8080, path: '/' } }, { actor: owner, recentlyVerified: true });
    const { token } = createToken({ name: 'qa-script', apps: [siteId], actions: ['backup', 'restore-test'], expiresInDays: 1 }, owner);
    const { token: backupOnly, item: backupOnlyItem } = createToken({ name: 'qa-backup-only', apps: [siteId], actions: ['backup'], expiresInDays: 1 }, owner);
    const header = value => ['-H', 'Authorization: Bearer ' + value];

    const started = await curl('-X', 'POST', ...header(token), `${base}/api/automation/apps/${siteId}/backup`);
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.match(started.body.statusUrl, /^\/api\/automation\/jobs\/[0-9a-f-]{36}$/);
    const job = claimJob(); assert.equal(job.id, started.body.jobId); await executeJob(job);
    const backupStatus = await curl(...header(token), base + started.body.statusUrl);
    assert.equal(backupStatus.status, 200);
    assert.deepEqual([backupStatus.body.kind, backupStatus.body.done, backupStatus.body.result], ['backup', true, 'passed'], JSON.stringify(backupStatus.body));
    assert.ok(db.prepare("SELECT 1 FROM backups WHERE job_id=?").get(job.id), 'the token-started backup produced a real backup');
    record('API token: curl with only an Authorization header starts a real backup of the chosen app and reads its finished status');

    const testStarted = await curl('-X', 'POST', ...header(token), `${base}/api/automation/apps/${siteId}/restore-test`);
    assert.equal(testStarted.status, 202, JSON.stringify(testStarted.body));
    const testId = testStarted.body.testId, deadline = Date.now() + 20 * 60 * 1000;
    let view, polled = 0;
    while (Date.now() < deadline) {
      if (Date.now() - polled >= 3000) { polled = Date.now(); view = (await curl(...header(token), base + testStarted.body.statusUrl)).body; if (view?.done) break; }
      rt.tickRestoreTests();
      const next = claimJob();
      if (next) await executeJob(next); else await wait(500);
    }
    assert.deepEqual([view?.kind, view?.testId, view?.done, view?.result], ['restore-test', testId, true, 'passed'], JSON.stringify(view));
    await until(async () => { rt.tickRestoreTests(); const next = claimJob(); if (next) await executeJob(next); return ['done', 'acknowledged'].includes(rt.loadTest(testId).cleanup); }, 'The token-started restore test did not clean up', 300);
    assert.equal(await run('exec', target, 'docker', 'ps', '-aq', '--filter', 'label=docknest.restore-test'), '', 'no restore-test container is left on the test server');
    record('API token: curl starts a real restore test of the newest backup on the test server, polls it to a passed result, and the test server is clean afterwards');

    const docs = (await readFile(new URL('../docs/api-tokens.md', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    const documented = /```sh\n(#!\/bin\/sh\n[^]*?)```/.exec(docs)?.[1] ?? '';
    const script = documented.replace('base=https://docknest.example.com', 'base=' + base).replace('app=5e0f3b1c-6a2d-4c8e-9f10-2b3c4d5e6f70', 'app=' + siteId).replace('sleep 15', 'sleep 3');
    assert.ok(script.includes('base=' + base) && script.includes('app=' + siteId) && script.includes('sleep 3'), 'the documented script has the expected placeholders');
    const before = db.prepare('SELECT COUNT(*) AS n FROM backups WHERE site_id=?').get(siteId).n;
    const exited = new Promise(resolve => execFile('sh', ['-c', script], { env: { ...process.env, DOCKNEST_TOKEN: token }, timeout: 15 * 60 * 1000 }, error => resolve(error ? error.code ?? 1 : 0)));
    let ran = false;
    for (const end = Date.now() + 60_000; !ran && Date.now() < end;) { const next = claimJob(); if (next) { await executeJob(next); ran = true; } else await wait(500); }
    assert.ok(ran, 'the documented script queued a backup');
    assert.equal(await exited, 0, 'the documented script waits for the backup and exits 0 when it passed');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups WHERE site_id=?').get(siteId).n, before + 1);
    record('API token: the shell script in docs/api-tokens.md runs unchanged apart from the address and app id, starts a backup and exits 0 once it passed');

    const denied = [
      ['POST', `/api/automation/apps/${siteId}/restore-test`, backupOnly, 403],
      ['POST', `/api/automation/apps/${otherId}/backup`, token, 403],
      ['GET', `/api/automation/jobs/${started.body.jobId}`, backupOnly, 403],
      ['GET', '/api/backups', token, 403],
      ['GET', '/api/storage', token, 403],
      ['DELETE', `/api/sites/${siteId}`, token, 403],
      ['POST', `/api/automation/apps/${siteId}/backup`, token.slice(0, -2) + 'xx', 401],
    ];
    const backupsBefore = db.prepare('SELECT COUNT(*) AS n FROM backups').get().n, sitesBefore = db.prepare('SELECT COUNT(*) AS n FROM sites').get().n;
    for (const [method, path, value, status] of denied) assert.equal((await curl('-X', method, ...header(value), base + path)).status, status, `${method} ${path}`);
    assert.equal((await curl('-X', 'POST', `${base}/api/automation/apps/${siteId}/backup?token=${encodeURIComponent(token)}`)).status, 401, 'a token in the query string is never accepted');
    assert.equal((await curl('-X', 'POST', ...header(token), '-H', 'Origin: https://evil.example.com', `${base}/api/automation/apps/${siteId}/backup`)).status, 401, 'a browser-origin request is refused');
    revokeToken(backupOnlyItem.id, owner);
    assert.equal((await curl('-X', 'POST', ...header(backupOnly), `${base}/api/automation/apps/${siteId}/backup`)).status, 401, 'a revoked token stops at once');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backups').get().n, backupsBefore);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, sitesBefore);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')").get().n, 0, 'refused calls queue nothing');
    const leaked = db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE detail LIKE '%dnt\\_%' ESCAPE '\\'").get().n;
    assert.equal(leaked, 0, 'no token text in the audit trail');
    record('API token: other apps, other actions, sensitive routes, a query-string token, a browser Origin and a revoked token are all refused with nothing queued or changed');
  } finally {
    await new Promise(resolve => listener.close(resolve));
    await run('exec', source, 'docker', 'rm', '-f', '-v', 'at-shop').catch(() => {});
  }
}
