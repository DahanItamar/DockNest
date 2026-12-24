import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { exportBackupZip } from './integration-zip.js';

const MEDIA = '/mnt/docknest-media', CACHE = '/srv/mcapp/cache', DATA = '/srv/mcapp/data', ATTACHED = '/var/lib/docker-backup-manager/external-restore/mcapp';

export async function runMountChoicesScenario({ run, until, hosts, servers, db, record, directory }) {
  const { enqueueBackup, claimJob, executeJob, checkReadiness, listFolders, planRestore, enqueueRestore } = await import('../src/engine.js');
  const [host, target] = hosts, siteId = randomUUID(), at = new Date().toISOString(), zipFile = join(directory, 'mount-choices.zip');
  const sh = (where, command) => run('exec', where, 'sh', '-c', command);
  const config = extra => ({ containers: ['mcapp'], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, externalReferencesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false, maintenance: { required: false }, ...extra });
  const save = extra => db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify(config(extra)), siteId);
  const backup = async () => {
    const queued = enqueueBackup(siteId, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    return { ...db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id), backup: db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id) };
  };
  const refused = async (pattern, why) => {
    const result = await backup();
    assert.equal(result.status, 'failed', why); assert.match(result.error || '', pattern, why); assert.equal(result.backup, undefined, 'a refused backup publishes nothing');
    assert.equal(await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Running}}', 'mcapp'), 'true', 'the refusal comes before the app is stopped');
  };
  let restored = [];
  try {
    await sh(host, `mkdir -p ${MEDIA} ${CACHE} ${DATA} && mount -t tmpfs tmpfs ${MEDIA} && printf film > ${MEDIA}/media-marker.txt && printf cached > ${CACHE}/cache-marker.txt && chmod 0750 ${CACHE}`);
    await run('exec', host, 'docker', 'run', '-d', '--name', 'mcapp', '-v', DATA + ':/site', '-v', MEDIA + ':/media', '-v', CACHE + ':/cache', 'docknest-fixture:local');
    await until(async () => (await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'mcapp')) === 'healthy', 'mcapp is not healthy');
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, 'mcapp', JSON.stringify(config()), at);
    db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,0,'0 2 * * *','UTC',10)").run(siteId);

    const list = async () => new Map((await listFolders(servers[0], ['mcapp'], config())).folders.map(folder => [folder.source, folder]));
    let folders = await list();
    assert.deepEqual([folders.get(MEDIA).choice, folders.get(MEDIA).canInclude, folders.get(MEDIA).canExclude], [null, false, true]);
    assert.deepEqual([folders.get(DATA).choice, folders.get(CACHE).choice, folders.get(CACHE).suggestedChoice], ['include', 'include', 'temporary']);
    const waiting = (await checkReadiness(siteId)).checks.filter(check => !check.ok && check.required !== false && check.name !== 'Backup storage connection');
    assert.deepEqual(waiting.map(check => [check.name, check.folders]), [['Folders that need a choice', [MEDIA]]], JSON.stringify(waiting));
    await refused(/needs a choice/, 'a folder DockNest cannot copy waits for a choice');
    record('Folder choices (#487): a folder on a real filesystem that DockNest cannot copy is listed without a choice, fails one readiness check with its name, and refuses the backup before the app is stopped');

    const choice = (source, mode) => ({ source, path: source, reason: 'QA', mode, confirmed: folders.get(source).confirm });
    const chosen = { mountExclusions: [choice(MEDIA, 'external'), choice(CACHE, 'temporary')], mountExclusionsConfirmed: true };
    save(chosen);
    const done = await backup(); assert.equal(done.status, 'completed', done.error);
    await exportBackupZip(done.backup, zipFile);
    const names = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()))', zipFile], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    assert.ok(names.some(name => name.endsWith('/database.sqlite')), 'the included folder is in the package');
    assert.ok(!names.some(name => /media-marker|cache-marker/.test(name)), 'nothing from a left-out folder is in the package');
    assert.equal(await sh(host, `cat ${MEDIA}/media-marker.txt ${CACHE}/cache-marker.txt`), 'filmcached', 'left-out folders stay as they are');
    record('Folder choices (#487): with External storage and Temporary data chosen the backup completes, the included folder is in the package and no file of a left-out folder is (checked in the ZIP)');

    await sh(host, `umount ${MEDIA}`);
    await refused(/changed/, 'the confirmed storage is not mounted any more');
    record('Folder choices (#487): when the confirmed storage is no longer mounted the next backup is refused until the choice is confirmed again');

    const missing = await planRestore(done.backup.id, { serverId: servers[1].id });
    assert.equal(missing.executable, false); assert.ok(missing.blockers.some(text => text.includes(MEDIA)), JSON.stringify(missing.blockers));
    assert.deepEqual(missing.externalFolders.map(folder => [folder.path, folder.attachedFrom]), [[MEDIA, null]]); assert.deepEqual(missing.temporaryFolders.map(folder => folder.path), [CACHE]);
    await sh(target, `mkdir -p ${ATTACHED} && mount -t tmpfs tmpfs ${ATTACHED}`);
    const mappings = { externalReadOnly: [{ capturedPath: MEDIA, source: ATTACHED }] };
    assert.equal((await planRestore(done.backup.id, { serverId: servers[1].id, mappings })).executable, false, 'writable storage is refused');
    await sh(target, `mount -o remount,ro ${ATTACHED}`);
    const empty = await planRestore(done.backup.id, { serverId: servers[1].id, mappings });
    assert.equal(empty.executable, true, JSON.stringify(empty.blockers)); assert.equal(empty.externalFolders[0].empty, true); assert.ok(empty.warnings.some(text => text.includes('is empty')));
    await sh(target, `mount -o remount,rw ${ATTACHED} && printf film > ${ATTACHED}/media-marker.txt && mount -o remount,ro ${ATTACHED}`);
    const plan = await planRestore(done.backup.id, { serverId: servers[1].id, mappings }); assert.equal(plan.externalFolders[0].empty, false);
    const queued = await enqueueRestore(done.backup.id, plan, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    const finished = db.prepare('SELECT status,error,details FROM jobs WHERE id=?').get(job.id); assert.equal(finished.status, 'completed', finished.error);
    restored = JSON.parse(finished.details).result.containerIds;
    const mounts = new Map(JSON.parse(await run('exec', target, 'docker', 'inspect', restored[0]))[0].Mounts.map(mount => [mount.Destination, mount]));
    assert.deepEqual([mounts.get('/media').Source, mounts.get('/media').RW], [ATTACHED, false]);
    assert.equal(await sh(target, `ls -A '${mounts.get('/cache').Source}' | wc -l`), '0'); assert.equal(await sh(target, `stat -c %a '${mounts.get('/cache').Source}'`), '750');
    assert.equal(await run('exec', target, 'docker', 'exec', restored[0], 'cat', '/media/media-marker.txt'), 'film');
    record('Folder choices (#487): an isolated restore is refused without the external storage and while it is writable, warns when it is empty, attaches it read-only, and starts the temporary folder empty with its recorded permissions');
  } finally {
    await rm(zipFile, { force: true });
    if (restored.length) await run('exec', target, 'docker', 'rm', '-f', ...restored).catch(() => {});
    await run('exec', host, 'docker', 'rm', '-f', 'mcapp').catch(() => {});
    await sh(target, `umount ${ATTACHED}; rmdir ${ATTACHED}`).catch(() => {});
    await sh(host, `umount ${MEDIA}; rm -rf /srv/mcapp && rmdir ${MEDIA}`).catch(() => {});
  }
}
