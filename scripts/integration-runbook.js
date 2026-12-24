import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

const exec = promisify(execFile);
const script = args => exec(process.execPath, ['--no-addons', ...args], { maxBuffer: 1024 * 1024 });

export async function runRunbookScenario({ run, until, hosts, servers, db, record, directory, storagePassword }) {
  const { enqueueBackup, claimJob, executeJob } = await import('../src/engine.js');
  const { saveSelfBackupSettings, enqueueSelfBackup, claimSelfBackup, executeSelfBackup, readLatestSelfBackup } = await import('../src/self-backup.js');
  const { loadInventory } = await import('../src/runbook/inventory.js');
  const { buildGuide } = await import('../src/runbook/guide.js');
  const { guidePdf, VERSION } = await import('../src/runbook/render.js');
  const { guideCopies } = await import('../src/runbook/copy.js');
  const { openRead } = await import('../src/storage.js');
  const { PLACEHOLDERS } = await import('../src/runbook/commands.js');
  const work = join(directory, 'runbook'), source = hosts[0], clean = hosts[0].replace('-source-', '-clean-');
  const sh = (host, text) => run('exec', host, 'sh', '-c', text);
  await mkdir(work, { recursive: true, mode: 0o700 });

  await sh(source, "printf 'FROM docknest-fixture:local\\nRUN mkdir -p /site && chown -R 1234:2345 /site /app\\nUSER 1234:2345\\n' | docker build -q -t docknest-fixture:nonroot -");
  const demos = [{ name: 'recoverydemo', label: 'הדגמה Demo', port: 8311, image: 'docknest-fixture:local', mount: './site:/site', volumes: '' }, { name: 'recoveryvolume', label: 'Volume demo', port: 8312, image: 'docknest-fixture:nonroot', mount: 'data:/site', volumes: 'volumes:\n  data: {}\n' }];
  for (const demo of demos) {
    const folder = demo.folder = `/srv/${demo.name}`, container = `${demo.name}-web-1`;
    await sh(source, `mkdir -p ${folder} && printf 'services:\n  web:\n    image: ${demo.image}\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:${demo.port}:8080"\n    volumes:\n      - ${demo.mount}\n${demo.volumes}' > ${folder}/compose.yaml && cd ${folder} && docker compose -f ${folder}/compose.yaml up -d`);
    await until(async () => (await sh(source, `docker exec ${container} python -c "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:8080/record').read().decode())"`)) === 'snapshot-record', `The demo app ${demo.name} did not start`);
    await sh(source, `docker exec ${container} python -c "import sqlite3;d=sqlite3.connect('/site/database.sqlite');d.execute(\\"UPDATE records SET value='runbook-${demo.name}'\\");d.commit()"`);
    demo.siteId = randomUUID();
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(demo.siteId, servers[0].id, demo.label, JSON.stringify({ containers: [container], composeFiles: [`${folder}/compose.yaml`], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', externalReferencesConfirmed: true, maintenanceRequired: false, healthUrl: '', domains: [] }), new Date().toISOString());
    enqueueBackup(demo.siteId, 'qa'); const job = claimJob(); await executeJob(job);
    assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'completed', `the demo app ${demo.name} is backed up`);
  }

  const inventory = await loadInventory(), file = join(work, 'recovery-guide.pdf');
  await writeFile(file, guidePdf(inventory, { appIds: inventory.apps.map(app => app.id), include: {}, madeAt: new Date().toISOString() }));
  await exec('qpdf', ['--check', file]);
  const text = (await exec('pdftotext', ['-enc', 'UTF-8', file, '-'], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  for (const expected of ['Recovery Guide', 'Start here', 'Restore everything in this order', 'Fleet overview', 'Demo', PLACEHOLDERS.storagePassword]) assert.ok(text.includes(expected), `pdftotext finds "${expected}"`);
  assert.ok(text.includes('הדגמה') || text.includes('המגדה'), 'pdftotext reads the Hebrew app name');
  assert.ok(!text.includes(storagePassword), 'no storage password without login details');
  record('A Recovery Guide PDF passes qpdf --check; pdftotext reads its sections, a Hebrew app name and the placeholders, and no storage password');

  const passphrase = randomBytes(32).toString('base64url'), passphraseFile = join(work, 'recovery.passphrase');
  saveSelfBackupSettings({ enabled: false, schedule: '0 3 * * *', timezone: 'UTC', passphrase, recoverySecretSaved: true }, 'qa-admin');
  enqueueSelfBackup('qa-admin'); assert.equal(await executeSelfBackup(claimSelfBackup()), true);
  const [copy] = guideCopies();
  assert.match(copy.path, /\/BACKUP\/docknest-recovery\/recovery-guide_[0-9_-]+Z--[0-9a-f-]{36}\.pdf$/);
  const chunks = []; for await (const chunk of await openRead(copy.path)) chunks.push(chunk);
  const copyFile = join(work, 'copy.pdf'); await writeFile(copyFile, Buffer.concat(chunks));
  await exec('qpdf', ['--check', copyFile]);
  const copyText = (await exec('pdftotext', ['-enc', 'UTF-8', copyFile, '-'], { maxBuffer: 64 * 1024 * 1024 })).stdout;
  assert.ok(copyText.includes('Demo') && !copyText.includes(storagePassword) && !copyText.includes('Contains secrets'));
  record('A Self Backup writes the Recovery Guide copy next to the kit on SFTP storage; it passes qpdf and holds no login');

  const kit = join(work, 'kit.dkit'), opened = join(work, 'docknest-kit');
  await writeFile(kit, (await readLatestSelfBackup()).bytes); await writeFile(passphraseFile, passphrase, { mode: 0o600 });
  await script(['scripts/recovery-kit.js', 'restore', kit, opened, passphraseFile]);
  try {
    await run('run', '-d', '--privileged', '--name', clean, '-e', 'DOCKER_TLS_CERTDIR=', 'docknest-qa-host:local');
    await until(async () => (await run('exec', clean, 'docker', 'info', '--format', '{{.OSType}}')) === 'linux', 'The clean host Docker engine failed to start');
    await run('exec', clean, 'apk', 'add', '--no-cache', 'nodejs');
    await run('cp', opened, `${clean}:/root/docknest-kit`);
    const storageHost = await run('inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', hosts[2]);
    assert.match(storageHost, /^\d+\.\d+\.\d+\.\d+$/, 'the storage host has one address on the test network');
    const inventory = await loadInventory({ logins: true }), guide = buildGuide(inventory, { appIds: demos.map(demo => demo.siteId), include: { logins: true }, version: VERSION });
    const runStep = async (step, folder) => {
      const text = step.command.replaceAll(PLACEHOLDERS.storageAddress, storageHost).replaceAll(PLACEHOLDERS.storagePort, '22');
      try { await run('exec', clean, 'sh', '-ec', `${folder ? `mkdir -p ${folder} && cd ${folder}\n` : ''}${text}`); }
      catch (error) { throw new Error(`Recovery Guide step failed: ${step.text} ${String(error.stderr ?? '').replaceAll(storagePassword, '[storage password]').slice(-800)}`); }
    };
    await runStep(guide.startHere.install.find(item => item.text.startsWith('Get the download tool')));
    for (const demo of demos) {
      const page = guide.apps.find(item => item.id === demo.siteId), steps = page.restore.independent, folder = `/root/docknest-restore/${inventory.apps.find(app => app.id === demo.siteId).folder}`;
      const storageName = inventory.storage.find(item => item.id === inventory.apps.find(app => app.id === demo.siteId).backup.location.targetId).name;
      assert.deepEqual(steps.map(item => item.text.split('.')[0]), [`Check ${inventory.storage.filter(item => item.mode === 'sftp').length > 1 ? `the key of the storage server for ${storageName}` : "the storage server's key"} against the one DockNest pinned`, `Make a private folder for this app and download its backup from ${storageName} into it`, 'Decrypt the backup with the recovery kit and unpack it', 'Load the saved container images', 'Put each data folder and Docker volume back', 'Put the Compose files back', 'Start the app with its Compose file']);
      const commands = steps.map(item => item.command).join('\n').replaceAll(PLACEHOLDERS.storageAddress, storageHost).replaceAll(PLACEHOLDERS.storagePort, '22');
      assert.ok(!commands.includes('<'), 'no placeholder is left');
      assert.ok(!commands.includes('/var/lib/docker'), 'no Docker data folder is assumed');
      for (const step of steps) await runStep(step, folder);
      await until(async () => (await sh(clean, `wget -qO- http://127.0.0.1:${demo.port}/record || true`)) === `runbook-${demo.name}`, `The restored demo app ${demo.name} did not answer with its data`);
      assert.match(await sh(clean, page.works.command), new RegExp(`${demo.name}-web-1.*Up`, 's'), "the guide's own check shows the container up");
    }
    assert.equal(await sh(clean, `stat -c %u:%g "$(docker volume inspect -f '{{.Mountpoint}}' recoveryvolume_data)"`), '1234:2345', "the volume's own folder keeps the non-root owner from the backup");
    record("On a clean Linux Docker host, the Recovery Guide's printed restore commands (download over SFTP with the pinned key, decrypt with the kit, images, data back into a bind folder and into a Docker named volume created there for a non-root app, Compose file, start) bring both demo apps back with their data");
  } finally {
    await run('rm', '-f', '-v', clean).catch(() => {});
    for (const demo of demos) {
      await sh(source, `cd ${demo.folder} && docker compose -f ${demo.folder}/compose.yaml down -v`).catch(() => {});
      db.prepare('INSERT OR IGNORE INTO site_archives VALUES(?,?)').run(demo.siteId, new Date().toISOString());
    }
    await sh(source, 'docker image rm docknest-fixture:nonroot').catch(() => {});
  }
}
