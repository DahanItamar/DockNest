import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const TAR_WRAPPER = '#!/bin/sh\nif [ "$1" = "--xattrs" ] && [ -f /tmp/docknest-paused-fail ]; then rm /tmp/docknest-paused-fail; exit 42; fi\nif [ "$1" = "--xattrs" ] && [ -f /tmp/docknest-paused-hang ]; then rm /tmp/docknest-paused-hang; sleep 180; fi\nexec /bin/tar "$@"\n';

export async function runMaintenanceScenario({ run, until, hosts, servers, db, record, directory }) {
  const { enqueueBackup, claimJob, executeJob, setupMaintenance, verifyRecovery, transport } = await import('../src/engine.js');
  const control = await import('../src/maintenance/control.js'), checks = await import('../src/maintenance/checks.js'), { stateOf } = await import('../src/maintenance/state.js');
  const { currentPage } = await import('../src/maintenance/current-page.js');
  const { detectJobsAndMoves } = await import('../src/alerts/detect.js');
  const { seal } = await import('../src/crypto.js');
  const se = await import('../src/site-edits/engine.js');
  const host = hosts[0], server = servers[0];
  const sh = script => run('exec', host, 'sh', '-c', script), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const write = async (path, text) => { const file = join(directory, 'paused-' + randomUUID()); await writeFile(file, text); await sh(`mkdir -p "$(dirname '${path}')"`); await run('cp', file, `${host}:${path}`); };
  const userId = randomUUID(), who = { userId, sessionHash: 'e'.repeat(64) };
  db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,'admin')").run(userId, 'maintenance@example.invalid', 'x', seal('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'), '[]', new Date().toISOString(), 'Maintenance QA');
  control.maintenanceRunner.active = checks.maintenanceChecks.active = () => true;

  if (!(await sh('docker image inspect docknest-fixture:local >/dev/null 2>&1 && echo yes || echo no')).includes('yes')) {
    await run('cp', 'tests/integration/site', `${host}:/fixture-site`); await run('exec', host, 'docker', 'build', '-q', '-t', 'docknest-fixture:local', '/fixture-site');
  }
  const compose = (extra = '') => `services:\n  web:\n    image: docknest-fixture:local\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:8391:8080"\n    volumes:\n      - data:/site\n${extra}volumes:\n  data: {}\n`;
  await write('/srv/paused/compose.yaml', compose());
  await sh('cd /srv/paused && docker compose -p paused -f /srv/paused/compose.yaml --project-directory /srv/paused up -d');
  const healthy = () => until(async () => (await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'paused-web-1')) === 'healthy', 'The maintenance fixture is not healthy');
  await healthy();
  await write('/etc/nginx/conf.d/paused.conf', ['8392 paused', '8393 live', '8394 boxed', '8395 task'].map(item => item.split(' ')).map(([port, name]) => `server {\n  listen ${port};\n  server_name ${name}.example.invalid;\n  location / { proxy_pass http://127.0.0.1:8391; }\n}\n`).join(''));
  const nginxRuns = (await sh('pidof nginx >/dev/null && echo yes || echo no')) === 'yes';
  if (!nginxRuns) await write('/etc/nginx/nginx.conf', 'events {}\nhttp {\ninclude /etc/nginx/conf.d/*.conf;\n}\n');
  await run('exec', host, 'nginx', '-t'); await run('exec', host, 'nginx', ...(nginxRuns ? ['-s', 'reload'] : []));
  const addSite = (name, port, config = {}) => {
    const siteId = randomUUID();
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, server.id, 'Paused ' + name, JSON.stringify({ containers: ['paused-web-1'], composeFiles: ['/srv/paused/compose.yaml'], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, externalReferencesConfirmed: true, shutdownProfile: 'generic', stopTimeout: 20, maintenanceRequired: true, healthUrl: 'http://127.0.0.1:8391/', domains: [`${name}.example.invalid`],
      maintenance: { required: true, directory: `/var/lib/docknest/maintenance/${siteId}`, healthUrl: 'http://127.0.0.1:8391/', publicUrl: `http://${name}.example.invalid:${port}/`, probeOrigin: true }, ...config }), new Date().toISOString());
    return { siteId, name, port, flag: `/var/lib/docknest/maintenance/${siteId}/enabled` };
  };
  const web = addSite('paused', 8392);

  const visit = ({ name, port }) => sh(`curl -s -o /tmp/paused-page -w '%{http_code}' -H 'Host: ${name}.example.invalid' http://127.0.0.1:${port}/; grep -q dbm-maintenance-v1 /tmp/paused-page && echo ' page' || echo ' app'`);
  const closed = async (app, label) => { assert.match(await visit(app), /^503 page$/, label + ': visitors get the page'); assert.equal(await sh(`head -n 1 ${app.flag}`), 'manual', label + ": the flag is still the person's"); };
  const opened = async (app, label) => { assert.match(await visit(app), /^200 app$/, label + ': visitors get the app'); assert.equal(await sh(`test -e ${app.flag} && echo there || echo gone`), 'gone', label); };
  const jobsOf = app => db.prepare("SELECT * FROM jobs WHERE site_id=? AND type='maintenance' ORDER BY created_at,rowid").all(app.siteId);
  const audits = (app, action) => db.prepare('SELECT detail FROM audit_events WHERE target=? AND action=? ORDER BY created_at,rowid').all(app.siteId, action).map(row => JSON.parse(row.detail));
  async function settle() {
    for (let round = 0; round < 20; round++) {
      control.queueDueEnds(); control.runMaintenanceJobs(); checks.tickChecks();
      const running = [...control.maintenanceRunner.running.values(), checks.maintenanceChecks.running].filter(Boolean);
      if (!running.length) return;
      await Promise.all(running);
    }
    throw new Error('Maintenance work did not settle');
  }
  async function turn(app, enabled, options = {}) {
    control.enqueueMaintenance(app.siteId, { enabled, ...options }, 'qa'); await settle();
    const job = jobsOf(app).at(-1); assert.equal(job.status, 'completed', job.error);
    await (enabled ? closed : opened)(app, enabled ? 'on' : 'off'); assert.equal(stateOf(app.siteId).is_on, Number(enabled));
  }
  async function work(jobId) {
    for (let round = 0; round < 50; round++) {
      const job = claimJob(); if (!job) { await sleep(1000); continue; }
      await executeJob(job); if (job.id === jobId) return db.prepare('SELECT * FROM jobs WHERE id=?').get(jobId);
    }
    throw new Error('The backup was never claimed');
  }
  const backup = app => work(enqueueBackup(app.siteId, 'qa').id);
  const reach = async (app, minutes = 40) => { await sh(`touch -d '${minutes} minutes ago' ${app.flag}`); pass(app, minutes); };
  const pass = (app, minutes = 40) => { const since = Date.now() - minutes * 60_000, limit = stateOf(app.siteId).limit_minutes; db.prepare('UPDATE maintenance_state SET on_since=?,ends_at=? WHERE site_id=?').run(new Date(since).toISOString(), new Date(since + limit * 60_000).toISOString(), app.siteId); };
  const alerts = type => db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE event_key=? AND user_id=?').get(type, userId).n;
  detectJobsAndMoves();

  control.enqueueMaintenance(web.siteId, { enabled: true }, 'qa'); await settle();
  assert.deepEqual([jobsOf(web).at(-1).status, JSON.parse(jobsOf(web).at(-1).details).code], ['failed', 'not_set_up']); await opened(web, 'not set up'); assert.equal(audits(web, 'maintenance.set').length, 0);
  const boxed = addSite('boxed', 8394);
  await sh("docker run -d --name paused-boxed-nginx docknest-fixture:local sh -c 'cp $(readlink -f $(which python3)) /tmp/nginx; LD_LIBRARY_PATH=/usr/local/lib PYTHONHOME=/usr/local exec /tmp/nginx -c \"import time;time.sleep(900)\"'");
  const binary = (await sh('command -v nginx')).trim();
  await sh(`mv ${binary} ${binary}.docknest-qa`);
  try { await assert.rejects(setupMaintenance(boxed.siteId, 'qa'), /nginx is not running on this server/); } finally { await sh(`mv ${binary}.docknest-qa ${binary}`); }
  assert.equal(stateOf(boxed.siteId).setup_error, 'no_host_nginx'); assert.deepEqual(audits(boxed, 'maintenance.setup_failed'), [{ code: 'no_host_nginx' }]);
  assert.throws(() => control.enqueueMaintenance(web.siteId, { enabled: true }, 'qa'), { message: 'Set up the maintenance page first.' });
  record('Maintenance: an app whose page is not set up is refused with that reason and stays open; an nginx that runs only in a container gives a clear setup reason');

  await setupMaintenance(web.siteId, 'qa'); await opened(web, 'after setup');
  await sh(`printf old > /var/lib/docknest/maintenance/${web.siteId}/maintenance.html`);
  await settle(); checks.requestPublish([web.siteId, boxed.siteId], 'qa'); await settle();
  const page = await currentPage(web.siteId);
  assert.equal((await sh(`sha256sum /var/lib/docknest/maintenance/${web.siteId}/maintenance.html`)).slice(0, 64), page.sha256); assert.equal(stateOf(web.siteId).page_sha256, page.sha256);
  assert.deepEqual([stateOf(web.siteId).publish_error, stateOf(boxed.siteId).publish_error], [null, 'not_set_up']);
  record('Maintenance: the page is set up in a real nginx by DockNest itself, and publishing to several apps replaces an old page and names the app that is not set up');

  await turn(web, true);
  const since = await sh(`stat -c %Y ${web.flag}`);
  let done = await backup(web); assert.equal(done.status, 'completed', done.error); await closed(web, 'after a full backup'); assert.equal(await sh(`stat -c %Y ${web.flag}`), since, 'the time it went on is kept');
  assert.equal(await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Running}}', 'paused-web-1'), 'true');
  await turn(web, false);
  done = await backup(web); assert.equal(done.status, 'completed', done.error); await opened(web, 'after a backup of an open app');
  record('Maintenance: a page a person turned on is still up after a full backup, off opens the app, and a backup of an open app still opens it again');

  await write('/usr/local/bin/tar', TAR_WRAPPER); await sh('chmod 755 /usr/local/bin/tar');
  await turn(web, true); await sh('touch /tmp/docknest-paused-fail');
  done = await backup(web); assert.equal(done.status, 'failed'); await closed(web, 'after a failed backup'); await healthy();
  const saved = db.prepare('SELECT config FROM sites WHERE id=?').get(web.siteId).config;
  db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(saved), stopTimeout: 5, captureTimeout: 1 }), web.siteId);
  await sh('touch /tmp/docknest-paused-hang'); console.log('Testing the backup watchdog with a page a person turned on (about two minutes).');
  done = await backup(web); assert.equal(done.status, 'recovery_required');
  await until(async () => Boolean((await verifyRecovery(done)).healthVerified), 'The watchdog did not bring the app back while a person held the page', 60); await closed(web, 'after the watchdog');
  assert.throws(() => control.enqueueMaintenance(web.siteId, { enabled: true }, 'qa'), { message: 'A job of this app needs attention first. See Jobs.' });
  await turn(web, false);
  db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(done.id); db.prepare('UPDATE sites SET config=? WHERE id=?').run(saved, web.siteId);
  record('Maintenance: a failed backup and the detached watchdog restart the app and leave the page a person turned on; recovery accepts it, and off works while the backup still needs attention');

  const password = randomBytes(24).toString('base64url');
  await run('exec', host, 'docker', 'run', '-d', '--name', 'paused-db', '--restart', 'no', '--tmpfs', '/tmp:size=32m,mode=1777', '-v', 'paused-db-data:/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=' + password, '-e', 'POSTGRES_DB=fixture', 'postgres:16');
  await until(async () => (await run('exec', host, 'docker', 'exec', '--user', 'postgres', 'paused-db', 'psql', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'fixture', '-At', '-c', 'SELECT 1')) === '1', 'The database fixture did not start', 240);
  await sleep(3000);
  const live = addSite('live', 8393, { containers: ['paused-db'], composeFiles: [], onlineDumps: true, temporaryMemoryFolders: [{ container: 'paused-db', destination: '/tmp' }], services: [{ container: 'paused-db', engine: 'postgres', dependsOn: [] }] });
  await setupMaintenance(live.siteId, 'qa'); await turn(live, true);
  const started = await run('exec', host, 'docker', 'inspect', '--format', '{{.State.StartedAt}}', 'paused-db');
  done = await backup(live); assert.equal(done.status, 'completed', done.error);
  assert.equal(await run('exec', host, 'docker', 'inspect', '--format', '{{.State.StartedAt}}', 'paused-db'), started, 'only a live dump was made'); await closed(live, 'after a backup with live dumps only'); await turn(live, false);
  record('Maintenance: a backup that makes only live database dumps leaves the page a person turned on');

  await turn(web, true);
  const edit = async text => {
    const loaded = await se.editView(web.siteId), file = loaded.files.find(item => item.path.endsWith('compose.yaml'));
    const review = await se.reviewSiteEdit(web.siteId, { files: [{ path: file.path, sha256: file.sha256, text }] }, who), editId = se.applySiteEdit(web.siteId, { token: review.token, timeLimitSeconds: 60 }, who).edit.id;
    for (const end = Date.now() + 15 * 60_000; Date.now() < end;) { se.tickSiteEdits(); const row = se.loadEdit(editId); if (row.result !== null || row.state === 'needs_attention') return row; const job = claimJob(); if (job) await executeJob(job); else await sleep(1000); }
    throw new Error('The Safe Edit did not settle');
  };
  let row = await edit(compose('    environment:\n      NOTE: changed\n')); assert.equal(row.result, 'applied', row.reason ?? ''); await closed(web, 'after a Safe Edit with its backup');
  row = await edit(compose('    environment:\n      NOTE: broken\n    healthcheck:\n      test: ["CMD", "false"]\n      interval: 1s\n      retries: 1\n')); assert.equal(row.result, 'rolled_back', row.reason ?? ''); await closed(web, 'after a Safe Edit that was undone');
  await healthy(); await turn(web, false);
  record('Maintenance: a Safe Edit with its backup, applied or undone, leaves the page a person turned on');

  await turn(web, true, { limitMinutes: 30 }); pass(web); await settle();
  assert.equal(JSON.parse(jobsOf(web).at(-1).details).code, 'not_due'); await closed(web, 'a clock that jumped forward'); assert.ok(Date.parse(stateOf(web.siteId).ends_at) > Date.now() + 25 * 60_000);
  await reach(web); await settle(); await opened(web, 'after the time limit'); assert.equal(audits(web, 'maintenance.ended').length, 1);
  await turn(web, true, { limitMinutes: 30 }); await run('exec', host, 'docker', 'stop', 'paused-web-1'); await reach(web); await settle(); detectJobsAndMoves();
  assert.equal(stateOf(web.siteId).end_error, 'unhealthy'); assert.equal(await sh(`head -n 1 ${web.flag}`), 'manual'); assert.match(await visit(web), /^503 page$/); assert.equal(alerts('maintenance.needs_you'), 1);
  const again = () => db.prepare('UPDATE maintenance_state SET next_try_at=? WHERE site_id=?').run(new Date(Date.now() - 1000).toISOString(), web.siteId);
  again(); await settle(); detectJobsAndMoves(); assert.equal(stateOf(web.siteId).end_tries, 2); assert.equal(alerts('maintenance.needs_you'), 1, 'one alert only');
  await run('exec', host, 'docker', 'start', 'paused-web-1'); await healthy(); again(); await settle(); detectJobsAndMoves();
  await opened(web, 'after the app is healthy again'); assert.equal(alerts('maintenance.recovered'), 1);
  record('Maintenance: the time limit opens a healthy app, never early after a clock jump; an unhealthy app keeps the page, alerts once, and opens by itself when it is healthy again');

  await run('exec', host, 'docker', 'run', '--name', 'paused-task', 'docknest-fixture:local', 'true');
  const task = addSite('task', 8395, { containers: ['paused-web-1', 'paused-task'] }), webId = () => run('exec', host, 'docker', 'inspect', '--format', '{{.Id}}', 'paused-web-1');
  await setupMaintenance(task.siteId, 'qa'); await turn(task, true, { limitMinutes: 30 });
  assert.deepEqual(JSON.parse(await sh(`tail -n +2 ${task.flag}`)), { 'paused-web-1': 'paused-web-1', 'paused-task': null }, 'the finished container is remembered as not running');
  await run('exec', host, 'docker', 'stop', 'paused-web-1'); control.enqueueMaintenance(task.siteId, { enabled: false }, 'qa'); await settle();
  assert.equal(JSON.parse(jobsOf(task).at(-1).details).code, 'unhealthy'); await closed(task, 'off while the container that ran is stopped');
  const oldId = await webId(); await sh('cd /srv/paused && docker compose -p paused -f /srv/paused/compose.yaml --project-directory /srv/paused up -d --force-recreate'); await healthy(); assert.notEqual(await webId(), oldId);
  await reach(task); await settle(); await opened(task, 'the time limit of an app with a finished one-time container'); assert.equal(audits(task, 'maintenance.ended').length, 1);
  record('Maintenance: the time limit opens an app whose one-time container had finished before and whose other container was created again; it stays closed while a container that ran before is stopped');

  await turn(web, true); await run('exec', host, 'docker', 'rename', 'paused-web-1', 'paused-web-gone');
  assert.throws(() => control.enqueueMaintenance(web.siteId, { enabled: false, openAnyway: true }, 'qa'), /only after that failed on its checks/);
  control.enqueueMaintenance(web.siteId, { enabled: false }, 'qa'); await settle(); assert.equal(JSON.parse(jobsOf(web).at(-1).details).code, 'unhealthy'); await closed(web, 'off with a container that is gone');
  control.enqueueMaintenance(web.siteId, { enabled: false, openAnyway: true }, 'qa'); await settle(); assert.equal(jobsOf(web).at(-1).status, 'completed', jobsOf(web).at(-1).error);
  assert.equal(await sh(`test -e ${web.flag} && echo there || echo gone`), 'gone'); assert.equal(audits(web, 'maintenance.opened_anyway').length, 1);
  await run('exec', host, 'docker', 'rename', 'paused-web-gone', 'paused-web-1'); await healthy(); await opened(web, 'opened anyway');
  record('Maintenance: with a listed container gone, off keeps the page; after that failure a person can open the app anyway');

  const send = transport.remote; let answers = 0;
  transport.remote = async (...call) => { const result = await send(...call); if (call[1].operation === 'maintenance' && !answers++) throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }); return result; };
  try { control.enqueueMaintenance(web.siteId, { enabled: true, limitMinutes: 30 }, 'qa'); await settle(); } finally { transport.remote = send; }
  assert.equal(jobsOf(web).at(-1).status, 'failed'); await closed(web, 'on whose answer was lost'); assert.deepEqual([stateOf(web.siteId).is_on, stateOf(web.siteId).holder], [1, 'manual']); assert.ok(stateOf(web.siteId).ends_at);
  await write('/srv/paused/hold-lock.py', `import fcntl,time\nhandle=open('/var/lib/docknest/incremental/.lock-${web.siteId}','a')\nfcntl.flock(handle,fcntl.LOCK_EX)\nopen('/tmp/lock-held','w').close()\ntime.sleep(20)\n`);
  await sh('rm -f /tmp/lock-held'); await run('exec', '-d', host, 'python3', '/srv/paused/hold-lock.py'); await until(async () => (await sh('test -e /tmp/lock-held && echo yes || echo no')) === 'yes', 'The lock was not taken');
  await sh(`mv ${web.flag} ${web.flag}.away`); checks.requestChecks([web.siteId], 'qa'); await settle(); await sh(`mv ${web.flag}.away ${web.flag}`);
  assert.deepEqual([stateOf(web.siteId).is_on, stateOf(web.siteId).limit_minutes, stateOf(web.siteId).request, stateOf(web.siteId).check_tries], [1, 30, 'check', 1], 'a check during work of the helper changes nothing');
  await sleep(31_000); await settle(); assert.deepEqual([stateOf(web.siteId).is_on, stateOf(web.siteId).request], [1, null]);
  await reach(web); await settle(); await opened(web, 'the limit of an on whose answer was lost');
  record('Maintenance: an on whose answer was lost is found again with its time limit and ends; a check while the app is locked on the server changes nothing and is tried again');

  await turn(web, true, { limitMinutes: 30 });
  for (let job = claimJob(); job; job = claimJob()) await executeJob(job);
  const first = enqueueBackup(web.siteId, 'qa').id, claimed = claimJob(); assert.equal(claimed.id, first);
  const running = executeJob(claimed); await reach(web); control.queueDueEnds(); control.runMaintenanceJobs();
  assert.equal(jobsOf(web).at(-1).status, 'maintenance_queued', 'the end waits for the backup'); await running;
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(first).status, 'completed'); await closed(web, 'the backup is over and the end has not run');
  const second = enqueueBackup(web.siteId, 'qa').id, early = claimJob(); assert.notEqual(early?.id, second, 'the next backup waits for the end'); if (early) await executeJob(early);
  await settle(); await opened(web, 'the end ran after the backup'); assert.equal((await work(second)).status, 'completed');
  record('Maintenance: a limit reached during a backup ends right after it and before the next backup of the app');

  await turn(web, true, { limitMinutes: 30 }); await run('exec', host, 'docker', 'stop', 'paused-web-1'); await reach(web);
  const worker = () => spawn(process.execPath, ['--no-addons', 'src/worker.js'], { env: process.env, stdio: 'ignore' }), killed = worker();
  await until(async () => jobsOf(web).at(-1).status === 'maintenance_running', 'The worker did not start the end', 180);
  const interrupted = jobsOf(web).at(-1).id; killed.kill('SIGKILL'); await new Promise(resolve => killed.once('exit', resolve));
  assert.equal(await sh(`head -n 1 ${web.flag}`), 'manual'); assert.match(await visit(web), /^503 page$/);
  const next = worker();
  try {
    await until(async () => JSON.parse(db.prepare('SELECT details FROM jobs WHERE id=?').get(interrupted).details).code === 'interrupted', 'The next worker did not close the interrupted end', 180);
    await run('exec', host, 'docker', 'start', 'paused-web-1');
    await until(async () => stateOf(web.siteId).is_on === 0, 'The next worker did not end maintenance', 420);
  } finally { next.kill('SIGTERM'); await new Promise(resolve => next.once('exit', resolve)); }
  await opened(web, 'after the next worker'); await healthy();
  record('Maintenance: a worker killed while it ends maintenance leaves the page up; the next worker finds the real state and finishes');

  const marked = async () => { await sh(`: > ${web.flag} && touch -d '2 hours ago' ${web.flag}`); db.prepare('DELETE FROM maintenance_state WHERE site_id=?').run(web.siteId); db.prepare("INSERT INTO maintenance_state(site_id,owner_hold,adopt_from,request,requested_at,requested_by,until_answered) VALUES(?1,1,?2,'check',?2,'upgrade',1)").run(web.siteId, new Date().toISOString()); return sh(`stat -c %Y ${web.flag}`); };
  let before = await marked(); done = await backup(web); assert.equal(done.status, 'completed', done.error); await closed(web, 'the first backup after the upgrade'); assert.equal(await sh(`stat -c %Y ${web.flag}`), before);
  await settle(); assert.deepEqual([stateOf(web.siteId).is_on, stateOf(web.siteId).holder], [1, 'manual']); assert.ok(Date.now() - Date.parse(stateOf(web.siteId).on_since) > 100 * 60_000);
  before = await marked(); await settle(); await closed(web, 'the first check after the upgrade'); assert.equal(await sh(`stat -c %Y ${web.flag}`), before); await turn(web, false);
  record('Maintenance: a page that an earlier version turned on is taken over with its time, by the first check or by a backup that comes first');

  db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(saved), healthUrl: 'http://127.0.0.1:8392/', maintenance: { ...JSON.parse(saved).maintenance, healthUrl: 'http://127.0.0.1:8392/' } }), web.siteId);
  control.enqueueMaintenance(web.siteId, { enabled: true }, 'qa'); await settle();
  assert.equal(JSON.parse(jobsOf(web).at(-1).details).code, 'health_behind_page'); await opened(web, 'a health address behind the page');
  record('Maintenance: a health address that shows the maintenance page itself is noticed while turning on, and the app is opened again');

  for (const app of [web, live, boxed]) db.prepare('INSERT OR IGNORE INTO site_archives(site_id,archived_at) VALUES(?,?)').run(app.siteId, new Date().toISOString());
  await sh('rm -f /usr/local/bin/tar /etc/nginx/conf.d/paused.conf; nginx -s reload; docker rm -f paused-db paused-boxed-nginx paused-web-1 >/dev/null; docker volume rm paused-db-data paused_data >/dev/null');
}
