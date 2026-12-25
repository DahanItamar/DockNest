import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { kernelLacks } from './integration-mount-choices.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function runSafeEditScenario({ run, until, hosts, servers, db, record }) {
  const { claimJob, executeJob, siteInfo } = await import('../src/engine.js');
  const se = await import('../src/site-edits/engine.js');
  const { remote } = await import('../src/ssh.js');
  const host = hosts[0], server = servers[0];
  const sh = script => run('exec', host, 'sh', '-c', script);
  const write = async (path, text) => { await sh(`mkdir -p "$(dirname '${path}')" && cat > '${path}' <<'DOCKNEST_EOF'\n${text}DOCKNEST_EOF`); };
  const cat = path => sh(`cat '${path}'`);
  const fileSha = async path => (await sh(`sha256sum '${path}' | cut -c1-64`)).trim();
  const inspect = (container, format) => run('exec', host, 'docker', 'inspect', '--format', format, container);
  const userId = randomUUID(), sessionHash = 'f'.repeat(64), who = { userId, sessionHash };
  const { seal } = await import('../src/crypto.js');
  db.prepare("INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,'admin')").run(userId, 'safe-edit@example.invalid', 'x', seal('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'), '[]', new Date().toISOString(), 'Safe Edit QA');

  await sh("mkdir -p /edit-images && cd /edit-images && printf 'FROM docknest-fixture:local\\nENV EDIT_VERSION=1.1\\n' > Dockerfile.ok && printf 'FROM docknest-fixture:local\\nHEALTHCHECK --interval=2s --timeout=2s --retries=2 CMD exit 1\\n' > Dockerfile.broken && printf 'FROM docknest-fixture:local\\nHEALTHCHECK --interval=2s --timeout=2s --retries=2 CMD exit 1\\nCMD [\"sh\",\"-c\",\"python -c \\\\\"import sqlite3;d=sqlite3.connect(\\x27/site/database.sqlite\\x27);d.execute(\\x27CREATE TABLE IF NOT EXISTS records(value TEXT)\\x27);d.execute(\\x27UPDATE records SET value=\\x22migrated\\x22\\x27);d.commit()\\\\\" && exec python /app/app.py\"]\\n' > Dockerfile.migrate");
  await run('exec', host, 'docker', 'tag', 'docknest-fixture:local', 'edit-app:1.0');
  for (const [tag, file] of [['1.1', 'ok'], ['broken', 'broken'], ['migrate', 'migrate']]) await run('exec', host, 'docker', 'build', '-q', '-t', `edit-app:${tag}`, '-f', `/edit-images/Dockerfile.${file}`, '/edit-images');

  async function composeSite(name, files, { up = true, health = true } = {}) {
    for (const [path, text] of Object.entries(files)) await write(path, text);
    const composeFiles = Object.keys(files).filter(path => /compose[^/]*\.ya?ml$/.test(path));
    if (up) {
      await sh(`cd /srv/${name} && docker compose -p ${name} ${composeFiles.map(file => `-f ${file}`).join(' ')} --project-directory /srv/${name} up -d`);
      await until(async () => (await inspect(`${name}-web-1`, '{{.State.Running}}')) === 'true', `${name} did not start`);
      if (health) await until(async () => (await inspect(`${name}-web-1`, '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}')).match(/healthy|none/), `${name} is not healthy`);
    }
    const containers = (await sh(`docker ps -a --filter label=com.docker.compose.project=${name} --format '{{.Names}}'`)).split('\n').filter(Boolean).sort();
    const siteId = randomUUID(), port = 8200 + Math.floor(Math.random() * 600);
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, server.id, name, JSON.stringify({ containers, composeFiles, stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', externalReferencesConfirmed: true, maintenanceRequired: true, healthUrl: '', domains: [], port }), new Date().toISOString());
    return siteId;
  }
  async function drive(editId, settled = row => row.result !== null || row.state === 'needs_attention', { minutes = 12, during = null } = {}) {
    const deadline = Date.now() + minutes * 60_000;
    while (Date.now() < deadline) {
      se.tickSiteEdits();
      const row = se.loadEdit(editId);
      if (settled(row)) return row;
      await during?.(row);
      const job = claimJob();
      if (job) await executeJob(job); else await sleep(1000);
    }
    throw new Error('The Safe Edit did not settle in time: ' + JSON.stringify(se.loadSteps(editId).map(step => [step.step, step.state, step.detail])));
  }
  const view = siteId => se.editView(siteId);
  const fileFrom = (loaded, suffix) => loaded.files.find(file => file.path.endsWith(suffix));
  async function reviewed(siteId, change) { return se.reviewSiteEdit(siteId, change, who); }
  async function refusedReview(siteId, change, code) {
    await assert.rejects(reviewed(siteId, change), error => { assert.equal(error.code, code, `${error.code} ${error.message}`); assert.doesNotMatch(error.message, /root:|\/etc\/shadow|\$6\$/); return true; });
  }
  async function applyChange(siteId, change, extra = {}) {
    const review = await reviewed(siteId, change);
    return { review, editId: se.applySiteEdit(siteId, { token: review.token, ...extra }, who).edit.id };
  }
  const editCompose = async (siteId, suffix, edit) => { const loaded = await view(siteId), file = fileFrom(loaded, suffix); return { files: [{ path: file.path, sha256: file.sha256, text: edit(file.text) }] }; };
  const imageId = container => inspect(container, '{{.Image}}');
  const protectiveTags = editId => sh(`docker images --format '{{.Repository}}:{{.Tag}}' | grep -c 'docknest-edit/${editId}' || true`);

  const helperOnHost = async (lines, ...args) => {
    const { writeHelperBundle } = await import('../src/helper-bundle.js');
    const { mkdtemp, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path');
    const folder = await mkdtemp(join(tmpdir(), 'docknest-view-'));
    try {
      await sh('mkdir -p /root/docknest-view');
      await run('cp', writeHelperBundle(folder), `${host}:/root/docknest-view/helper.py`);
      return JSON.parse(await run('exec', host, 'python3', '-I', '-c', ['import sys,json,subprocess', "sys.path.insert(0,'/root/docknest-view')", 'import helper as h', ...lines].join('\n'), ...args));
    } finally { await sh('rm -rf /root/docknest-view'); await rm(folder, { recursive: true, force: true }); }
  };

  const webCompose = (image, extra = '') => `services:\n  web:\n    image: ${image}\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:8301:8080"\n    volumes:\n      - data:/site\n${extra}volumes:\n  data: {}\n`;
  const shop = await composeSite('editshop', { '/srv/editshop/compose.yaml': webCompose('edit-app:1.0') });
  const oldImage = await imageId('editshop-web-1');
  {
    const seen = await helperOnHost([
      "inv={'project':'editshop','files':['/srv/editshop/compose.yaml'],'projectDirectory':'/srv/editshop','envFiles':[]}",
      "argv=h.edit_isolated(h.edit_compose_base(inv)+['config','--format','json'],h.edit_isolation_keep(inv,['/srv/editshop']),inv)",
      "argv[argv.index(h.EDIT_SANDBOX_CODE)]=h.EDIT_SANDBOX_CODE.replace('stderr=null,pass_fds','pass_fds')",
      'r=subprocess.run(argv,capture_output=True,text=True,env=h.edit_env(inv))',
      "print(json.dumps({'code':r.returncode,'stderr':r.stderr[-3000:],'services':sorted(json.loads(r.stdout)['services']) if r.returncode==0 else None}))",
    ]);
    assert.equal(seen.code, 0, `isolated docker compose config failed (exit ${seen.code}): ${seen.stderr}`);
    assert.deepEqual(seen.services, ['web']);
    record('Safe Edit isolated view: real docker compose config resolves a site with no network, no Docker socket, a fresh /proc and only the site folder visible');
  }
  let loaded = await view(shop);
  assert.equal(loaded.kind, 'compose'); assert.deepEqual(loaded.services.map(service => service.name), ['web']);
  let change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.0', 'edit-app:1.1'));
  let { review, editId } = await applyChange(shop, change, { timeLimitSeconds: 120 });
  assert.equal(review.summary.imageChanged, true); assert.equal(review.summary.dataRollback, true);
  let row = await drive(editId);
  assert.equal(row.result, 'applied', row.reason ?? '');
  assert.equal(await inspect('editshop-web-1', '{{.Config.Image}}'), 'edit-app:1.1');
  assert.ok(await run('exec', host, 'docker', 'image', 'inspect', '--format', '{{.Id}}', oldImage), 'the old image ID stays until the next prune');
  assert.equal((await protectiveTags(editId)).trim(), '0', 'finish removes the protective tags');
  assert.doesNotMatch(await sh('ls /var/lib/docknest/edits 2>/dev/null || true'), new RegExp(editId), 'finish removes the journal');
  record('Safe Edit 1: an image tag upgrade takes a backup, pulls before the maintenance page, comes up healthy and keeps the old image ID until a prune');

  const beforeText = await cat('/srv/editshop/compose.yaml'), beforeSha = await fileSha('/srv/editshop/compose.yaml'), beforeImage = await imageId('editshop-web-1');
  await run('exec', host, 'docker', 'exec', 'editshop-web-1', 'python', '-c', "import sqlite3;d=sqlite3.connect('/site/database.sqlite');d.execute('UPDATE records SET value=?',('before-edit',));d.commit()");
  change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:migrate'));
  ({ editId } = await applyChange(shop, change, { timeLimitSeconds: 60 }));
  row = await drive(editId, undefined, { minutes: 15 });
  assert.equal(row.result, 'rolled_back', row.reason ?? ''); assert.equal(row.failed_step, 'check_health'); assert.equal(row.data_rollback, true);
  assert.equal(await fileSha('/srv/editshop/compose.yaml'), beforeSha, 'the Compose file is byte-identical');
  assert.equal(await cat('/srv/editshop/compose.yaml'), beforeText);
  assert.equal(await imageId('editshop-web-1'), beforeImage, 'the previous image ID runs again');
  assert.equal(await inspect('editshop-web-1', '{{.State.Running}}'), 'true');
  assert.equal(await run('exec', host, 'docker', 'exec', 'editshop-web-1', 'python', '-c', "import sqlite3;print(sqlite3.connect('/site/database.sqlite').execute('SELECT value FROM records').fetchone()[0])"), 'before-edit');
  assert.ok(!db.prepare("SELECT 1 FROM jobs WHERE type='restore' AND site_id=?").get(shop), 'no isolated restore is used for the data rollback');
  assert.doesNotMatch(await sh('ls /var/lib/docknest/edits 2>/dev/null || true'), new RegExp(editId), 'finish removed the journal and the safety copy');
  record('Safe Edit 2/9: an image change that migrated its data on start and then failed its health check is rolled back in place: files byte-identical, old image ID running, data back from the safety copy, copy removed');

  const crashCommand = "[\"sh\", \"-c\", \"trap 'kill -TERM $$pid 2>/dev/null; wait $$pid; exit 0' TERM; python /app/app.py & pid=$$!; if [ \\\"$$CRASH\\\" = yes ]; then sleep 20; exit 1; fi; wait $$pid\"]";
  const crashCompose = `services:\n  web:\n    image: edit-app:1.0\n    environment:\n      CRASH: \${CRASH}\n    command: ${crashCommand}\n    ports:\n      - "127.0.0.1:8302:8080"\n`;
  const crash = await composeSite('editcrash', { '/srv/editcrash/compose.yaml': crashCompose, '/srv/editcrash/.env': '# app settings\nCRASH=no\nexport GREETING="hello # not a comment"\n' });
  loaded = await view(crash);
  const appEnv = loaded.env.find(item => item.file.endsWith('/editcrash/.env'));
  assert.ok(appEnv?.keys.some(key => key.key === 'CRASH'));
  assert.doesNotMatch(JSON.stringify(loaded), /CRASH=no|hello # not/, 'values never leave the server');
  const envBefore = await cat('/srv/editcrash/.env');
  ({ editId } = await applyChange(crash, { env: [{ file: appEnv.file, key: 'CRASH', value: 'yes' }] }, { timeLimitSeconds: 120 }));
  row = await drive(editId, undefined, { minutes: 15 });
  assert.equal(row.result, 'rolled_back', row.reason ?? ''); assert.equal(row.data_rollback, false);
  assert.equal(await cat('/srv/editcrash/.env'), envBefore, 'comments, export lines and quoting come back byte for byte');
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM site_edits WHERE id=?').get(editId)) + JSON.stringify(db.prepare('SELECT * FROM site_edit_steps WHERE edit_id=?').all(editId)), /CRASH=yes|"yes"/);
  record('Safe Edit 3: an environment change that makes the app exit after 20 s fails the stability check and is rolled back without a data restore');

  await run('exec', '-d', host, 'python3', '-m', 'http.server', '8399', '--bind', '127.0.0.1');
  await until(async () => (await sh('cat /proc/net/tcp')).includes(':20CF'), 'port blocker did not start');
  const shopSha = await fileSha('/srv/editshop/compose.yaml');
  await refusedReview(shop, await editCompose(shop, 'compose.yaml', text => text.replace('127.0.0.1:8301:8080', '127.0.0.1:8399:8080')), 'PORT_IN_USE');
  assert.equal(await fileSha('/srv/editshop/compose.yaml'), shopSha);
  record('Safe Edit 4: a port already in use on the server is refused at review and nothing is written');

  const add = extra => text => text.replace('    restart: unless-stopped\n', `    restart: unless-stopped\n${extra}`);
  for (const [extra, code] of [['    privileged: true\n', 'PRIVILEGE_ADDED'], ['    network_mode: host\n', 'PRIVILEGE_ADDED'], ['    use_api_socket: true\n', 'PRIVILEGE_ADDED'], ['    cap_add: [SYS_ADMIN]\n', 'PRIVILEGE_ADDED'], ['    labels:\n      docknest.move: spoofed\n', 'PRIVILEGE_ADDED'], ['    labels:\n      com.docker.compose.project: other\n', 'PRIVILEGE_ADDED']]) {
    await refusedReview(shop, await editCompose(shop, 'compose.yaml', add(extra)), code);
  }
  for (const mount of ['/var/run/docker.sock:/var/run/docker.sock', '/etc:/host-etc:ro']) {
    await refusedReview(shop, await editCompose(shop, 'compose.yaml', text => text.replace('      - data:/site\n', `      - data:/site\n      - ${mount}\n`)), 'PATH_REFUSED');
  }
  await refusedReview(shop, await editCompose(shop, 'compose.yaml', add('    env_file: [/etc/shadow]\n')), 'PATH_REFUSED');
  await sh('mkdir -p /srv/editshop/real && ln -sfn /srv/editshop/real /srv/editshop/link');
  await refusedReview(shop, await editCompose(shop, 'compose.yaml', text => text.replace('      - data:/site\n', '      - data:/site\n      - /srv/editshop/link:/linked\n')), 'PATH_REFUSED');
  loaded = await view(crash);
  for (const entry of [{ key: 'COMPOSE_FILE', value: '/etc/x.yaml' }, { key: 'GOOD', value: 'a\nCOMPOSE_FILE=/etc/x.yaml' }, { key: 'DOCKER_HOST', value: 'tcp://192.0.2.1:2375' }]) {
    await refusedReview(crash, { env: [{ file: appEnv.file, ...entry }] }, 'ENV_REFUSED');
  }
  assert.equal(await fileSha('/srv/editshop/compose.yaml'), shopSha, 'no refused candidate ever reached the real files');
  const socketSite = await composeSite('editsock', { '/srv/editsock/compose.yaml': 'services:\n  web:\n    image: edit-app:1.0\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock:ro\n' });
  await refusedReview(socketSite, await editCompose(socketSite, 'compose.yaml', text => text.replace('edit-app:1.0', 'edit-app:1.1')), 'SERVICE_FROZEN');
  record('Safe Edit 5/16: privileged, host network, use_api_socket, added capabilities, docknest.* and Compose labels, docker.sock and /etc binds, env_file /etc/shadow, symlinked binds and COMPOSE_/DOCKER_/newline environment values are refused with fixed reasons; a docker.sock service cannot get a new image');

  change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:1.0'));
  await sh("printf '# edited by hand\\n' >> /srv/editshop/compose.yaml");
  await refusedReview(shop, change, 'FILE_CHANGED');
  change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:1.0'));
  ({ editId } = await applyChange(shop, change));
  let handEdited = false;
  let handEditedSha = null;
  row = await drive(editId, undefined, { during: async current => { if (!handEdited && current.progress.backupJobId) { handEdited = true; await sh("printf '# second hand edit\\n' >> /srv/editshop/compose.yaml"); handEditedSha = await fileSha('/srv/editshop/compose.yaml'); } } });
  assert.equal(row.result, 'failed'); assert.equal(row.reason, 'The files changed during the backup.');
  assert.equal(await fileSha('/srv/editshop/compose.yaml'), handEditedSha, 'the hand edit is kept byte for byte, never rolled over');
  assert.ok((await cat('/srv/editshop/compose.yaml')).endsWith('# second hand edit'), 'the hand edit is the last line');
  record('Safe Edit conflicts: a hand edit between load and review is refused (reload), and one made during the backup step stops the edit before anything is written');

  change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:broken'));
  ({ editId } = await applyChange(shop, change));
  for (;;) {
    se.tickSiteEdits();
    const job = claimJob();
    if (!job) { await sleep(1000); continue; }
    const details = JSON.parse(job.details);
    if (job.type !== 'site-edit' || details.step !== 'apply') { await executeJob(job); continue; }
    const current = se.loadEdit(editId);
    db.prepare('UPDATE site_edits SET progress=? WHERE id=?').run(JSON.stringify({ ...current.progress, applyStarted: true }), editId);
    await remote(server, { operation: 'edit-apply', editId, siteId: shop, invocation: details.invocation, allowedRoots: details.allowedRoots, config: siteInfo(shop).site.config, sshPort: server.port, reviewedModelSha256: current.progress.reviewedModelSha256 }).catch(() => {});
    break;
  }
  se.recoverInterruptedSiteEdits();
  row = await drive(editId, undefined, { minutes: 15 });
  assert.equal(row.result, 'rolled_back', row.reason ?? ''); assert.equal(row.reason, 'DockNest restarted during the change, so it was undone.');
  assert.equal(await inspect('editshop-web-1', '{{.State.Running}}'), 'true');
  record('Safe Edit 6: a worker killed during apply leaves the candidate on disk; the next worker reads edit-status and rolls back');

  await write('/srv/editshop/compose.yaml', webCompose('edit-app:1.1', '    pull_policy: always\n'));
  await sh('cd /srv/editshop && docker compose -p editshop -f /srv/editshop/compose.yaml --project-directory /srv/editshop up -d --pull never');
  db.prepare('DELETE FROM site_compose_invocations WHERE site_id=?').run(shop);
  change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:broken'));
  change.files[0].text = change.files[0].text.replace('volumes:\n  data: {}\n', '  cache:\n    image: edit-app:1.0\nvolumes:\n  data: {}\n');
  ({ editId } = await applyChange(shop, change, { timeLimitSeconds: 60 }));
  let pruned = false, held = '';
  row = await drive(editId, undefined, { minutes: 15, during: async current => { if (!pruned && current.progress.phase === 'check_health') { pruned = true; held = await sh(`docker ps -a --filter label=docknest.edit.hold=${editId} --format '{{.Names}} {{.State}}'`); await sh('docker image prune -af >/dev/null 2>&1 || true'); } } });
  assert.match(held, new RegExp(`docknest-edit-hold-${editId}-[0-9a-f]+ created`), 'a created, never started holder container keeps the old image ID');
  assert.equal(row.result, 'rolled_back', row.reason ?? '');
  assert.equal(await inspect('editshop-web-1', '{{.Config.Image}}'), 'edit-app:1.1', 'rolled back without pulling (the tag exists only locally)');
  assert.equal((await sh("docker ps -a --filter label=com.docker.compose.project=editshop --filter label=com.docker.compose.service=cache -q")).trim(), '', 'the service the candidate added is removed');
  assert.equal((await sh(`docker ps -aq --filter label=docknest.edit.hold=${editId}`)).trim(), '', 'finish removes the holder containers');
  for (const [tag, file] of [['broken', 'broken'], ['migrate', 'migrate']]) await run('exec', host, 'docker', 'build', '-q', '-t', `edit-app:${tag}`, '-f', `/edit-images/Dockerfile.${file}`, '/edit-images');
  record('Safe Edit 16: rollback never pulls (pull_policy: always, local-only tag), survives docker image prune -a between prepare and rollback, and removes the service the candidate added');

  change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:broken'));
  ({ editId } = await applyChange(shop, change, { timeLimitSeconds: 60 }));
  let corrupted = false;
  row = await drive(editId, undefined, { minutes: 15, during: async current => { if (!corrupted && current.progress.phase === 'check_health') { corrupted = true; await sh(`for f in $(find /var/lib/docknest/edits/${editId} -type f ! -name journal.json); do printf 'corrupted' > "$f"; done`); } } });
  assert.equal(row.state, 'needs_attention', JSON.stringify(row));
  assert.equal(row.reason, 'The previous version could not be put back. The app stays behind the maintenance page.');
  assert.equal(JSON.parse(await sh(`cat /var/lib/docknest/edits/${editId}/journal.json`)).maintenanceOn, true, 'the edit still holds the maintenance page');
  assert.equal((await import('../src/site-edits/views.js')).detailOf(editId).maintenance, 'on');
  assert.equal(await sh(`test -d /var/lib/docknest/edits/${editId}/data && echo kept || echo gone`), 'kept', 'a failed rollback keeps the data safety copy');
  const { detailOf } = await import('../src/site-edits/views.js');
  assert.equal(detailOf(editId).dataCopyNote, 'A safety copy of the data is kept on the server.');
  record('Safe Edit 7: a rollback that fails (journal corrupted) leaves the site behind the maintenance page and the edit needs attention; the data safety copy is kept and the edit says so');
  await se.restoreSiteEditBackup(editId, userId);
  row = await drive(editId, current => current.result !== null, { minutes: 15 });
  assert.equal(row.result, 'failed'); assert.match(row.reason, /backup from before the change was restored/);
  await write('/srv/editshop/compose.yaml', webCompose('edit-app:1.1'));
  await sh('cd /srv/editshop && docker compose -p editshop -f /srv/editshop/compose.yaml --project-directory /srv/editshop up -d --pull never --remove-orphans');

  {
    const { enqueueBackup } = await import('../src/engine.js');
    const review = await reviewed(shop, await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:1.0')));
    const queued = enqueueBackup(shop, 'qa');
    assert.throws(() => se.applySiteEdit(shop, { token: review.token }, who), error => error.code === 'SITE_BUSY' && error.status === 409);
    db.prepare("UPDATE jobs SET status='completed',stage='cancelled',finished_at=? WHERE id=? AND status='queued'").run(new Date().toISOString(), queued.id);
    const busyEdit = se.applySiteEdit(shop, { token: review.token }, who).edit.id;
    assert.throws(() => enqueueBackup(shop, 'qa'), error => error.code === 'SITE_EDITING' && error.status === 409);
    se.cancelSiteEdit(busyEdit, userId);
    assert.equal(se.loadEdit(busyEdit).result, 'cancelled');
    record('Safe Edit busy site: a queued backup refuses Apply (409 SITE_BUSY) and an unfinished edit refuses a backup (409 SITE_EDITING)');
  }

  {
    change = await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:broken')
      .replace('    restart: unless-stopped\n', '    restart: unless-stopped\n    depends_on:\n      slowgate:\n        condition: service_healthy\n')
      .replace('volumes:\n  data: {}\n', '  slowgate:\n    image: edit-app:1.0\n    command: ["sh","-c","sleep 25; touch /tmp/ready; exec python /app/app.py"]\n    healthcheck:\n      test: ["CMD","test","-f","/tmp/ready"]\n      interval: 2s\n      retries: 30\nvolumes:\n  data: {}\n'));
    ({ editId } = await applyChange(shop, change, { timeLimitSeconds: 60 }));
    const journalState = async () => { try { return JSON.parse(await sh(`cat /var/lib/docknest/edits/${editId}/journal.json`)).state; } catch { return null; } };
    const limit = se.editTiming.callSeconds['edit-apply'];
    se.editTiming.callSeconds['edit-apply'] = 20;
    let blocked = false, unblocked = false, watching = true;
    const watcher = (async () => {
      while (watching && !blocked) {
        if (await journalState() === 'candidate_written') { await sh('iptables -I INPUT -p tcp --dport 22 -j DROP'); blocked = true; break; }
        await sleep(250);
      }
    })();
    try {
      row = await drive(editId, undefined, { minutes: 20, during: async current => {
        if (blocked && !unblocked && current.progress.phase === 'recover' && (current.progress.attempts ?? 0) >= 1) {
          unblocked = true; await sh('iptables -D INPUT -p tcp --dport 22 -j DROP');
        }
      } });
    } finally {
      watching = false; await watcher.catch(() => {});
      se.editTiming.callSeconds['edit-apply'] = limit;
      await sh('iptables -D INPUT -p tcp --dport 22 -j DROP 2>/dev/null || true');
    }
    assert.ok(blocked, 'SSH was blocked while edit-apply ran, after the candidate was written');
    assert.ok(unblocked, 'SSH opened again after a failed edit-status retry');
    assert.equal(row.result, 'rolled_back', row.reason ?? '');
    assert.equal(row.reason, 'The server could not be reached during the change, so it was undone.');
    assert.equal(await inspect('editshop-web-1', '{{.Config.Image}}'), 'edit-app:1.1');
    assert.equal((await sh("docker ps -a --filter label=com.docker.compose.project=editshop --filter label=com.docker.compose.service=slowgate -q")).trim(), '', 'the added service is removed');
    record('Safe Edit unreachable server: SSH blocked while edit-apply ran after the write; the call ended as unreachable, DockNest retried edit-status and rolled back once the server answered');
  }

  {
    const shim = '#!/bin/sh\nfor p in /usr/local/libexec/docker/cli-plugins /usr/libexec/docker/cli-plugins /usr/local/lib/docker/cli-plugins /usr/lib/docker/cli-plugins; do [ -x "$p/docker-compose" ] && real="$p/docker-compose" && break; done\ncase "$*" in *version*--short*) echo 2.20.3; exit 0 ;; esac\nexec "$real" "$@"\n';
    await write('/root/.docker/cli-plugins/docker-compose', shim);
    await sh('chmod 755 /root/.docker/cli-plugins/docker-compose');
    try {
      assert.equal((await sh('HOME=/root docker compose version --short')).trim(), '2.20.3', 'the shim answers for Compose');
      await refusedReview(shop, await editCompose(shop, 'compose.yaml', text => text.replace('edit-app:1.1', 'edit-app:1.0')), 'COMPOSE_TOO_OLD');
    } finally { await sh('rm -f /root/.docker/cli-plugins/docker-compose'); }
    record('Safe Edit old Compose: Docker Compose 2.20 is refused at review with "Update Docker Compose to 2.24 or newer."');
  }

  await run('exec', host, 'docker', 'run', '-d', '--name', 'editsolo', '-e', 'MODE=one', '-p', '127.0.0.1:8303:8080', 'edit-app:1.0');
  await until(async () => (await inspect('editsolo', '{{.State.Health.Status}}')) === 'healthy', 'single container is not healthy');
  const solo = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(solo, server.id, 'editsolo', JSON.stringify({ containers: ['editsolo'], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: true, healthUrl: '', domains: [] }), new Date().toISOString());
  loaded = await view(solo);
  assert.equal(loaded.kind, 'container'); assert.equal(loaded.usable.compose, false);
  const soloEnv = loaded.env[0];
  ({ editId } = await applyChange(solo, { env: [{ file: soloEnv.file, key: 'MODE', value: 'two-secret-value' }] }));
  row = await drive(editId);
  assert.equal(row.result, 'applied', row.reason ?? '');
  assert.match(await inspect('editsolo', '{{json .Config.Env}}'), /MODE=two-secret-value/);
  assert.doesNotMatch(await sh('ps -eo args'), /two-secret-value/, 'no value in any process argument');
  assert.equal(await sh(`ls /var/lib/docknest/edits 2>/dev/null | grep -c ${editId} || true`), '0', 'the 0600 env file was removed with the journal');
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM jobs').all()) + JSON.stringify(db.prepare('SELECT * FROM audit_events').all()), /two-secret-value/);
  record('Safe Edit 8: a single-container site gets an environment change by recreate from inspect, through a 0600 env file that is removed afterwards; the value is in no argv, job or audit row');

  const multi = await composeSite('editmulti', {
    '/srv/editmulti/compose.yaml': 'services:\n  web:\n    image: ${IMG}\n    env_file: [web.env]\n    healthcheck:\n      disable: true\n',
    '/srv/editmulti/compose.override.yaml': 'services:\n  web:\n    ports:\n      - "127.0.0.1:8304:8080"\n',
    '/srv/editmulti/.env': 'IMG=edit-app:1.0\n',
    '/srv/editmulti/web.env': 'MODE=multi\n',
  }, { health: false });
  loaded = await view(multi);
  assert.equal(loaded.files.length, 2, 'both Compose files are editable');
  assert.equal(loaded.usable.image, false, 'the image comes from .env: the Image tab points to Environment');
  const dotEnv = loaded.env.find(item => item.file.endsWith('/.env'));
  ({ review, editId } = await applyChange(multi, { env: [{ file: dotEnv.file, key: 'IMG', value: 'edit-app:1.1' }], ...(await editCompose(multi, 'compose.override.yaml', text => text.replace('8304', '8305'))) }, { timeLimitSeconds: 90 }));
  assert.equal(review.summary.imageChanged, true, 'changing IMG in .env changes the resolved image');
  assert.ok(review.warnings.some(item => item.code === 'NO_HEALTH_CHECK'));
  row = await drive(editId);
  assert.equal(row.result, 'applied', row.reason ?? '');
  assert.equal(await inspect('editmulti-web-1', '{{.Config.Image}}'), 'edit-app:1.1');
  assert.equal(await inspect('editmulti-web-1', '{{(index (index .HostConfig.PortBindings "8080/tcp") 0).HostPort}}'), '8305');
  record('Safe Edit: a two-file project (port in the override), env_file, the image from .env and no health check: changed together, "running and stable" counted');

  const films = '/srv/editmounts/data/library/films', data = '/srv/editmounts/data', value = "import sqlite3,sys;d=sqlite3.connect('/site/database.sqlite');sys.argv[1:] and d.execute('UPDATE records SET value=?',(sys.argv[1],));d.commit();print(d.execute('SELECT value FROM records').fetchone()[0])";
  const inApp = (...args) => run('exec', host, 'docker', 'exec', 'editmounts-web-1', 'python', '-c', value, ...args);
  try {
    await sh(`mkdir -p ${films} && mount -t tmpfs tmpfs ${films} && printf 'only copy' > ${films}/photo.jpg`);
    const mounts = await composeSite('editmounts', { '/srv/editmounts/compose.yaml': 'services:\n  web:\n    image: edit-app:1.0\n    ports:\n      - "127.0.0.1:8306:8080"\n    volumes:\n      - ./data:/site\n      - ./data/library/films:/films\n' });
    await inApp('before-edit');
    const started = await inspect('editmounts-web-1', '{{.Id}} {{.State.StartedAt}}'), newer = () => editCompose(mounts, 'compose.yaml', text => text.replace('edit-app:1.0', 'edit-app:migrate'));
    await assert.rejects(newer().then(next => reviewed(mounts, next)), error => { assert.equal(error.code, 'STORAGE_UNDECIDED', error.message); assert.ok(error.message.endsWith(`Folder: ${films}.`), error.message); return true; });
    assert.equal(await inspect('editmounts-web-1', '{{.Id}} {{.State.StartedAt}}'), started, 'the app was not stopped');
    const leftOut = { source: films, path: films, reason: 'QA', mode: 'external', confirmed: { filesystem: 'tmpfs', destinations: [{ container: 'editmounts-web-1', destination: '/films' }] } };
    db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(db.prepare('SELECT config FROM sites WHERE id=?').get(mounts).config), mountExclusions: [leftOut], mountExclusionsConfirmed: true }), mounts);
    ({ editId } = await applyChange(mounts, await newer(), { timeLimitSeconds: 60 }));
    let covered = false;
    row = await drive(editId, undefined, { minutes: 15, during: async current => { if (!covered && current.progress.phase === 'check_health') { covered = true; await sh(`printf later > ${films}/later.txt && mount -t tmpfs tmpfs ${data} && printf 'another disk' > ${data}/disk.txt`); } } });
    assert.ok(covered, row.reason ?? ''); assert.equal(row.state, 'needs_attention', row.reason ?? '');
    assert.match(row.reason, /not on the same storage as before/); assert.ok(row.reason.endsWith(`Folder: ${data}.`), row.reason);
    assert.equal(await sh(`cat ${data}/disk.txt && umount ${data}`), 'another disk', 'the disk over the data folder is not cleared');
    se.retrySiteEdit(editId, userId);
    row = await drive(editId, undefined, { minutes: 15 });
    assert.equal(row.result, 'rolled_back', row.reason ?? '');
    assert.equal(await inApp(), 'before-edit', 'the data of the app is back');
    assert.equal(await sh(`cat ${films}/photo.jpg ${films}/later.txt`), 'only copylater', 'the mounted files are untouched');
    record('Safe Edit mounts: storage mounted inside the data is refused before the app stops; left out in Folders the change goes through; a disk mounted over the data stops the undo, and after unmounting it Try again puts the data back and leaves the mounted files alone');
  } finally {
    await sh(`docker rm -f editmounts-web-1 >/dev/null 2>&1; grep -q ' ${data} ' /proc/mounts && umount ${data}; umount ${films} 2>/dev/null || true`).catch(() => {});
  }

  const disks = '/srv/editdisks', target = `${disks}/data`, uuid = randomUUID(), byUuid = `/dev/disk/by-uuid/${uuid}`;
  const place = (...saved) => helperOnHost(['place=h.edit_place(sys.argv[1],h.mount_table())', "print(json.dumps({'place':place,'same':[h.edit_same_place({'path':sys.argv[1],'place':json.loads(p)},h.mount_table()) for p in sys.argv[2:]]}))"], target, ...saved.map(value => JSON.stringify(value)));
  const identityOf = async () => { await sh(`mkdir -p ${target}/library/films`); return helperOnHost(['print(json.dumps(h.edit_identity(sys.argv[1],h.mount_table())))'], `${target}/library/films`); };
  const foundAt = identity => helperOnHost(["found=h.edit_search([{'path':sys.argv[1]+'/library/films','identity':json.loads(sys.argv[2])}],[(0,{'path':sys.argv[1],'exclude':[]})],h.mount_table())", 'print(json.dumps([child for _,child,_ in found]))'], target, JSON.stringify(identity));
  const followed = async identity => {
    assert.ok(Number.isInteger(identity.version), 'the disk gives every folder its own number'); await sh(`cd ${target} && mv library fresh && mkdir -p library/films`);
    assert.deepEqual(await foundAt(identity), [`${target}/fresh/films`], 'the moved folder is found after the disk came back');
    await sh(`cd ${target} && rmdir fresh/films && mkdir fresh/one fresh/two`); assert.deepEqual(await foundAt(identity), [], 'a new folder is not taken for the deleted one');
  };
  const attach = (image, wanted = '') => sh(`set -e; dev='${wanted}'; [ -n "$dev" ] || dev=$(losetup -f); dev=\${dev%% *}; [ -b "$dev" ] || mknod "$dev" b 7 "\${dev#/dev/loop}"; losetup "$dev" ${disks}/${image}; echo "$dev"`).then(value => value.trim());
  const release = () => sh(`while grep -q ' ${target} ' /proc/mounts; do umount ${target} || break; done; losetup -a | grep '${disks}/' | cut -d: -f1 | while read -r dev; do losetup -d "$dev"; for i in 1 2 3 4 5 6 7 8 9 10; do losetup "$dev" >/dev/null 2>&1 || break; sleep 1; done; done; [ ! -L ${byUuid} ] || rm ${byUuid}`);
  const possible = async (what, work) => { try { return await work(); } catch (error) { throw new Error(`This test host cannot ${what}, so Safe Edit was not checked on real disks: ${error.message}`); } };
  try {
    const lacks = await kernelLacks(run, host, { modules: ['loop', 'ext4', 'xfs'], needs: { ext4: 'ext4', xfs: 'xfs' }, what: 'Safe Edit on real disks' });
    if (lacks) throw new Error(lacks);
    await possible('make disk images with ext4 and xfs', () => sh(`set -e; mkdir -p ${target}; cd ${disks}; truncate -s 32M first second; truncate -s 400M third; mkfs.ext4 -q -F first; mkfs.ext4 -q -F second; mkfs.xfs -q -i exchange=0 -n parent=0 -m uuid=${uuid} third; [ -c /dev/loop-control ] || mknod /dev/loop-control c 10 237`));
    const mounted = (image, kind) => possible(`mount a disk image with ${kind}`, async () => { const dev = await attach(image); await sh(`mount -t ${kind} ${dev} ${target}`); return dev; });
    const firstDevice = await mounted('first', 'ext4'), first = (await place()).place, onExt4 = await identityOf();
    await mounted('second', 'ext4');
    const over = await place(first);
    assert.match(first.storage ?? '', /^[0-9a-f]{8}$/); assert.notEqual(over.place.storage, first.storage);
    assert.deepEqual({ ...over.place, storage: null }, { ...first, storage: null }, 'only the identity of the disk tells the two apart'); assert.deepEqual(over.same, [false]);
    await release(); await attach('second', firstDevice);
    assert.notEqual(await mounted('first', 'ext4'), firstDevice, 'the disk comes back under another device name');
    assert.deepEqual(await place(first, over.place), { place: first, same: [true, false] }); await followed(onExt4);
    await release();
    let device = await mounted('third', 'xfs');
    await sh(`mkdir -p /dev/disk/by-uuid && ln -s ${device} ${byUuid}`);
    const xfs = (await place()).place; assert.equal(xfs.filesystem, 'xfs'); assert.equal(xfs.storage, uuid); const onXfs = await identityOf();
    await release(); await attach('first', device); const again = await mounted('third', 'xfs'); assert.notEqual(again, device); device = again;
    await sh(`ln -s ${device} ${byUuid}`);
    assert.deepEqual(await place(xfs, first), { place: xfs, same: [true, false] }); await followed(onXfs);
    record('Safe Edit disks: a second ext4 disk over the data disk is recognised by its identity alone; an ext4 and an xfs disk are the same storage again after an unmount and a mount under another device name, and a left-out folder that was moved on it is found by its own number, also after that');
  } finally {
    await release().catch(() => {}); await sh(`grep -q ' ${target} ' /proc/mounts || rm -rf ${disks}`).catch(() => {});
  }
}
