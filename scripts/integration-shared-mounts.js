// Shared mounts with outside containers (#307, remote/helper/backup.py preflight) on the real source host (hosts[0]).
// Called by scripts/integration-linux.js. The layout users report: apps keep their data under /opt/docker/<app>/ and a
// Compose management UI outside every site mounts the parent /opt/docker. Proves on real Docker: a writable outside mount
// of the parent refuses the backup with the docknest.shared-mount=ignore guidance; a read-only mount, the owner's
// container label and a tmpfs-only container do not; the same label coming only from the image's LABEL line does not
// count; and an outside writable mount entirely inside a folder the backup excludes is allowed (the excluded data is not
// in the package), while one under copied data is refused. Every container, image and folder it makes is removed again.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { exportBackupZip } from './integration-zip.js';

const FIXTURE = 'docknest-fixture:local', LABELLED = 'docknest-qa-labelled-ui:local';
const OUTSIDE = ['sm-ui-rw', 'sm-ui-ro', 'sm-ui-label', 'sm-ui-image-label', 'sm-ui-tmpfs', 'sm-excluded-writer', 'sm-sibling-writer'];

export async function runSharedMountsScenario({ run, until, hosts, servers, db, record, directory }) {
  const { enqueueBackup, claimJob, executeJob, verifyEncrypted } = await import('../src/engine.js');
  const host = hosts[0], at = new Date().toISOString();
  const sh = command => run('exec', host, 'sh', '-c', command);
  // A plain outside container (the "management UI"): the fixture image, sleeping, with the given mounts and labels.
  const outside = (name, args, image = FIXTURE) => run('exec', host, 'docker', 'run', '-d', '--name', name, '--no-healthcheck', '--entrypoint', 'sleep', ...args, image, '3600');
  const remove = (...names) => run('exec', host, 'docker', 'rm', '-f', ...names).catch(() => {});
  const healthy = name => until(async () => (await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', name)) === 'healthy', `${name} is not healthy`);
  const addSite = (name, extra = {}) => {
    const id = randomUUID(), cfg = { containers: [name], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, externalReferencesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false, maintenance: { required: false }, ...extra };
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(id, servers[0].id, name, JSON.stringify(cfg), at);
    db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,0,'0 2 * * *','UTC',10)").run(id);
    return id;
  };
  const backup = async siteId => {
    const queued = enqueueBackup(siteId, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    const done = db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id);
    return { ...done, backup: db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id) };
  };
  const refused = async (siteId, app, why) => {
    const result = await backup(siteId);
    assert.equal(result.status, 'failed', why);
    assert.match(result.error || '', /A running container outside the site shares a mount\..*docknest\.shared-mount=ignore/, why);
    assert.equal(result.backup, undefined, 'a refused backup publishes nothing');
    assert.equal(await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Running}}', app), 'true', 'the refusal comes before the app is stopped');
  };
  const passes = async (siteId, why) => {
    const result = await backup(siteId);
    assert.equal(result.status, 'completed', `${why}: ${result.error}`);
    assert.equal(await verifyEncrypted(result.backup.path), result.backup.checksum, why);
    return result.backup;
  };
  const zipFile = join(directory, 'shared-mounts.zip');
  try {
    await sh('mkdir -p /opt/docker/smapp/data /opt/docker/stack/other /opt/docker/stack/shared && printf excluded-data > /opt/docker/stack/other/excluded-marker.txt && printf kept-data > /opt/docker/stack/shared/kept-marker.txt');
    await run('exec', host, 'docker', 'run', '-d', '--name', 'smapp', '-v', '/opt/docker/smapp/data:/site', FIXTURE);
    await healthy('smapp');
    const app = addSite('smapp');

    await outside('sm-ui-rw', ['-v', '/opt/docker:/opt/docker']);
    await refused(app, 'smapp', 'a writable outside mount of the parent folder');
    await remove('sm-ui-rw');
    await outside('sm-ui-ro', ['-v', '/opt/docker:/opt/docker:ro']);
    await passes(app, 'a read-only outside mount of the parent folder');
    await remove('sm-ui-ro');
    await outside('sm-ui-label', ['--label', 'docknest.shared-mount=ignore', '-v', '/opt/docker:/opt/docker']);
    await passes(app, 'a writable outside mount with the owner label on the container');
    await remove('sm-ui-label');
    record('Shared mounts (#307): an outside container with /opt/docker mounted writable refuses the backup of an app under /opt/docker/<app>/data with the docknest.shared-mount=ignore guidance and leaves the app running; mounted read-only, or labelled docknest.shared-mount=ignore on the container, the backup completes and authenticates');

    await sh(`printf 'FROM ${FIXTURE}\\nLABEL docknest.shared-mount=ignore\\n' | docker build -q -t ${LABELLED} -`);
    await outside('sm-ui-image-label', ['-v', '/opt/docker:/opt/docker'], LABELLED);
    assert.equal(await run('exec', host, 'docker', 'inspect', '--format', '{{index .Config.Labels "docknest.shared-mount"}}', 'sm-ui-image-label'), 'ignore', 'the container carries the label from its image');
    await refused(app, 'smapp', 'the label only from the image LABEL line');
    await remove('sm-ui-image-label');
    await outside('sm-ui-tmpfs', ['--mount', 'type=tmpfs,destination=/opt/docker']);
    await passes(app, 'an outside container with only a tmpfs');
    await remove('sm-ui-tmpfs');
    record('Shared mounts (#307): docknest.shared-mount=ignore that comes only from the image\'s LABEL line is not the owner\'s acknowledgement and the backup is refused; an outside container with only a tmpfs mount is no reason to refuse');

    const exclusion = { source: '/opt/docker/stack', path: '/opt/docker/stack/other', reason: 'Another app\'s data, backed up with that app' };
    await run('exec', host, 'docker', 'run', '-d', '--name', 'smparent', '-v', '/opt/docker/stack:/site', FIXTURE);
    await healthy('smparent');
    const parent = addSite('smparent', { mountExclusions: [exclusion], mountExclusionsConfirmed: true });
    await outside('sm-excluded-writer', ['-v', '/opt/docker/stack/other:/data']);
    const kept = await passes(parent, 'an outside writable mount entirely inside the excluded folder');
    await exportBackupZip(kept, zipFile);
    const names = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()))', zipFile], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    const p = 'site-files/smparent/site/';
    assert.ok(names.includes(p + 'database.sqlite') && names.includes(p + 'shared/kept-marker.txt'), 'the copied data is in the package');
    assert.ok(!names.some(name => name.startsWith(p + 'other/') && name !== p + 'other/'), 'nothing from the excluded folder is in the package');
    assert.ok(!names.some(name => name.includes('excluded-marker')), 'the excluded file is not in the package');
    await outside('sm-sibling-writer', ['-v', '/opt/docker/stack/shared:/data']);
    await refused(parent, 'smparent', 'an outside writable mount under copied data');
    record('Shared mounts (#307): an app that mounts a parent folder with another app\'s folder excluded backs up while an outside container writes only inside the excluded folder, and the excluded data is not in the package (checked in the ZIP); an outside writable mount of a copied sibling folder is refused');
  } finally {
    await rm(zipFile, { force: true });
    await remove(...OUTSIDE, 'smapp', 'smparent');
    await run('exec', host, 'docker', 'image', 'rm', '-f', LABELLED).catch(() => {});
    await sh('rm -rf /opt/docker').catch(() => {});
  }
}
