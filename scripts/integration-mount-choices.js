import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { exportBackupZip } from './integration-zip.js';

const MEDIA = '/mnt/docknest-media', CACHE = '/srv/mcapp/cache', DATA = '/srv/mcapp/data', ATTACHED = '/var/lib/docker-backup-manager/external-restore/mcapp';

const EXTERNAL_ROOT = '/var/lib/docker-backup-manager/external-restore', IMAGE = 'docknest-fixture:local', SILENT_SECONDS = 90, SILENT = /does not answer|cannot be opened/;
const exec = promisify(execFile);
const config = (app, siteId, extra) => ({ containers: [app], domains: [], healthUrl: '', stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, externalReferencesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: true, maintenance: { required: true, directory: `/var/lib/docknest/maintenance/${siteId}`, publicUrl: '', healthUrl: '' }, ...extra });
const zipNames = file => JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()))', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));

async function choicesFor({ run, until, hosts, servers, db, app }) {
  const { enqueueBackup, claimJob, executeJob, listFolders, planRestore, enqueueRestore } = await import('../src/engine.js');
  const [host, target] = hosts, siteId = randomUUID();
  const sh = (where, command) => run('exec', where, 'sh', '-c', command);
  const save = extra => db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify(config(app, siteId, extra)), siteId);
  const running = async () => (await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Running}}', app)) === 'true';
  const start = async mounts => {
    await run('exec', host, 'docker', 'run', '-d', '--name', app, ...mounts.flatMap(([source, destination]) => ['-v', source + ':' + destination]), IMAGE);
    await until(async () => (await run('exec', host, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', app)) === 'healthy', app + ' is not healthy');
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, app, JSON.stringify(config(app, siteId)), new Date().toISOString());
    db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,0,'0 2 * * *','UTC',10)").run(siteId);
  };
  const list = async () => new Map((await listFolders(servers[0], [app], config(app, siteId))).folders.map(folder => [folder.source, folder]));
  const backup = async () => {
    const queued = enqueueBackup(siteId, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    return { ...db.prepare('SELECT status,error,details FROM jobs WHERE id=?').get(job.id), backup: db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id) };
  };
  const completed = async why => { const result = await backup(); assert.equal(result.status, 'completed', `${why}: ${result.error}`); assert.equal(await running(), true, why); return result; };
  const plan = (item, mappings) => planRestore(item.id, { serverId: servers[1].id, ...(mappings ? { mappings } : {}) });
  const restore = async (item, reviewed) => {
    const queued = await enqueueRestore(item.id, reviewed, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    const finished = db.prepare('SELECT status,error,details FROM jobs WHERE id=?').get(job.id); assert.equal(finished.status, 'completed', finished.error);
    const id = JSON.parse(finished.details).result.containerIds[0];
    return { id, inside: command => run('exec', target, 'docker', 'exec', id, 'sh', '-c', command), mounts: new Map(JSON.parse(await run('exec', target, 'docker', 'inspect', id))[0].Mounts.map(mount => [mount.Destination, mount])) };
  };
  return { siteId, host, target, sh, save, running, start, list, backup, completed, plan, restore };
}
const chosen = folders => (...items) => ({ mountExclusionsConfirmed: true, mountExclusions: items.map(([source, mode]) => ({ source, path: source, reason: 'QA', mode, confirmed: folders.get(source).confirm })) });

async function directAndIncremental(context) {
  const { run, record, directory } = context, { updateIncrementalSettings, linkOf } = await import('../src/incremental.js');
  const app = 'mcinc', root = '/srv/' + app, data = root + '/data', cache = data + '/cache', zipFile = join(directory, app + '.zip');
  const site = await choicesFor({ ...context, app }), { sh, host, target } = site; let restored;
  try {
    await sh(host, `mkdir -p ${cache} && printf cached > ${cache}/inc-cache-marker.txt`);
    await site.start([[data, '/site'], [cache, '/site/cache']]);
    const choose = chosen(await site.list());
    assert.equal(updateIncrementalSettings(site.siteId, { enabled: true, interval: 6 }, 'qa').settings.enabled, true);
    site.save({ deliveryMode: 'direct', ...choose([cache, 'temporary']) });
    const first = await site.completed('the first direct backup'); assert.equal(JSON.parse(first.backup.manifest).deliveryMode, 'direct'); assert.equal(linkOf(first.backup.id).backup_kind, 'full');
    await exportBackupZip(first.backup, zipFile); const names = zipNames(zipFile);
    assert.ok(names.some(name => name.endsWith('/database.sqlite'))); assert.ok(!names.some(name => name.includes('inc-cache-marker')), 'nothing from the left-out folder is in a direct backup');
    await sh(host, `printf second > ${data}/second.txt; printf more > ${cache}/inc-more.txt`);
    const second = await site.completed('the increment'); assert.equal(linkOf(second.backup.id).backup_kind, 'incremental', second.details);
    record('Folder choices (#487): a direct backup leaves out a folder inside an included folder (checked in the ZIP), and the next backup with the same choice is an increment');

    restored = await site.restore(second.backup, await site.plan(second.backup));
    assert.equal(await restored.inside('cat /site/second.txt'), 'second'); assert.equal(await restored.inside('ls -A /site/cache | wc -l'), '0');
    record('Folder choices (#487): the restored increment holds the changed data and starts the left-out folder empty');

    site.save({ deliveryMode: 'direct' });
    const third = await site.completed('the backup after a changed choice'); assert.equal(linkOf(third.backup.id).backup_kind, 'full'); assert.equal(JSON.parse(third.details).incremental.fullReason, 'plan-changed');
    await rm(zipFile, { force: true }); await exportBackupZip(third.backup, zipFile); assert.ok(zipNames(zipFile).some(name => name.endsWith('/inc-cache-marker.txt')), 'the folder is in the backup after it is included again');
    record('Folder choices (#487): a changed choice starts a new full backup, and a folder that is included again is in it');
  } finally {
    await rm(zipFile, { force: true });
    if (restored) await run('exec', target, 'docker', 'rm', '-f', restored.id).catch(() => {});
    await run('exec', host, 'docker', 'rm', '-f', app).catch(() => {});
    await sh(host, `rm -rf ${root}`).catch(() => {});
  }
}

async function nestedFolders(context) {
  const { run, record, directory } = context, app = 'mcnest', root = '/srv/' + app, data = root + '/data', work = root + '/work', scratch = root + '/scratch', zipFile = join(directory, app + '.zip');
  const site = await choicesFor({ ...context, app }), { sh, host, target } = site; let restored;
  try {
    await sh(host, `mkdir -p ${data} ${work}/deep ${scratch}/deep && for d in ${work} ${work}/deep ${scratch} ${scratch}/deep; do printf work > $d/nest-work-marker.txt; done && chmod 2770 ${work}/deep && chmod 0711 ${scratch}/deep`);
    await site.start([[data, '/site'], [work, '/z-work'], [work + '/deep', '/a-deep'], [scratch, '/a-scratch'], [scratch + '/deep', '/z-deep']]);
    site.save(chosen(await site.list())(...[work, work + '/deep', scratch, scratch + '/deep'].map(source => [source, 'temporary'])));
    const done = await site.completed('a backup with nested Temporary folders');
    await exportBackupZip(done.backup, zipFile); assert.ok(!zipNames(zipFile).some(name => name.includes('nest-work-marker')), 'nothing from the nested folders is in the backup');
    restored = await site.restore(done.backup, await site.plan(done.backup));
    for (const [parent, child, mode] of [['/z-work', '/a-deep', '2770'], ['/a-scratch', '/z-deep', '711']]) {
      assert.equal(await restored.inside(`ls -A ${parent}`), 'deep', `${parent} starts with only its nested folder`); assert.equal(await restored.inside(`ls -A ${child} | wc -l`), '0');
      assert.equal(await restored.inside(`stat -c %a ${child}`), mode); assert.equal(await restored.inside(`printf same > ${child}/probe.txt && cat ${parent}/deep/probe.txt`), 'same', `${child} is the folder inside ${parent}`);
    }
    record('Folder choices (#487): two pairs of nested Temporary folders are left out and come back empty, inside each other and with their permissions');
  } finally {
    await rm(zipFile, { force: true });
    if (restored) await run('exec', target, 'docker', 'rm', '-f', restored.id).catch(() => {});
    await run('exec', host, 'docker', 'rm', '-f', app).catch(() => {});
    await sh(host, `rm -rf ${root}`).catch(() => {});
  }
}

const SHARES = {
  nfs: {
    label: 'NFS', filesystem: 'nfs4', modules: ['nfsd', 'nfs', 'nfsv4'], needs: { nfsd: 'nfsd', nfs4: 'nfsv4' },
    server: "echo '/share *(rw,fsid=0,insecure,no_subtree_check,no_root_squash)' > /etc/exports && mkdir -p /run/rpcbind && { rpcbind -w || true; } && { mountpoint -q /proc/fs/nfsd || mount -t nfsd nfsd /proc/fs/nfsd; } && exportfs -ra && rpc.nfsd -N 3 -G 10 -L 10 4 && rpc.mountd -N 3",
    ready: 'test "$(cat /proc/fs/nfsd/threads)" -gt 0', stop: 'rpc.nfsd 0; exportfs -ua',
    mount: (address, place, options) => `mount -t nfs4 -o ${options} ${address}:/ ${place}`
  },
  smb: {
    label: 'SMB', filesystem: 'cifs', modules: ['cifs'], needs: { cifs: 'cifs' },
    server: `mkdir -p /run/samba /var/log/samba /var/cache/samba && adduser -D -H qamedia && printf '[global]\nserver min protocol = SMB3\nload printers = no\ndisable spoolss = yes\nsmb ports = 445\n[media]\npath = /share\nread only = no\nvalid users = qamedia\nforce user = root\n' > /etc/samba/smb.conf && printf '%s\n%s\n' "$SHARE_KEY" "$SHARE_KEY" | smbpasswd -a -s qamedia && smbd -D`,
    ready: "smbclient -L 127.0.0.1 -U \"qamedia%$SHARE_KEY\" | grep -q media", stop: 'true',
    mount: (address, place, options) => `mount -t cifs //${address}/media ${place} -o ${options},vers=3.1.1,username=qamedia,password="$SHARE_KEY"`
  }
};

export async function kernelLacks(run, host, share) {
  const missing = async () => { const known = (await run('exec', host, 'cat', '/proc/filesystems')).split('\n').map(line => line.trim().split(/\s+/).at(-1)); return Object.keys(share.needs).filter(name => !known.includes(name)); };
  const attempts = [];
  if (process.env.GITHUB_ACTIONS === 'true') {
    const sudo = async (...args) => { try { await exec('sudo', ['-n', ...args], { timeout: 180000, maxBuffer: 4 * 1024 * 1024 }); attempts.push(args.join(' ') + ': ok'); } catch (error) { attempts.push(args.join(' ') + ': ' + String(error.stderr || error.message).trim().slice(-300)); } };
    await sudo('modprobe', '-a', ...share.modules);
    if ((await missing()).length) { await sudo('apt-get', 'install', '-y', '--no-install-recommends', 'linux-modules-extra-' + (await exec('uname', ['-r'])).stdout.trim()); await sudo('modprobe', '-a', ...share.modules); }
  }
  const absent = await missing();
  return absent.length ? `the kernel module ${absent.map(name => share.needs[name]).join(', ')} is missing on this machine (${attempts.join('; ') || 'the test loads modules only on GitHub'}), so ${share.what ?? `a real ${share.label} share`} cannot be tested` : null;
}

async function networkShare(context, kind) {
  const { run, until, record, directory } = context, share = SHARES[kind], app = 'mc' + kind, server = `${context.hosts[0]}-${kind}`;
  const root = '/srv/' + app, data = root + '/data', media = '/mnt/docknest-' + kind, attached = `${EXTERNAL_ROOT}/${app}`, key = randomBytes(12).toString('hex'), zipFile = join(directory, app + '.zip');
  const reason = await kernelLacks(run, context.hosts[0], share);
  if (reason) throw new Error(reason);
  const { checkReadiness } = await import('../src/engine.js');
  const site = await choicesFor({ ...context, app }), { sh, host, target } = site, withKey = (where, command) => run('exec', '-e', 'SHARE_KEY=' + key, where, 'sh', '-c', command);
  const timed = async action => { const at = Date.now(), result = await action(); const seconds = Math.round((Date.now() - at) / 1000); assert.ok(seconds < SILENT_SECONDS, `it took ${seconds} seconds with a share that does not answer`); return { result, seconds }; };
  let address, restored;
  const firewall = (change, where, peer) => sh(where, `iptables ${change} OUTPUT -d ${peer} -j DROP && iptables ${change} INPUT -s ${peer} -j DROP`);
  const addressOf = where => run('inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', where);
  const hidden = text => String(text).replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, 'ADDRESS').replaceAll(key, 'KEY');
  const dropped = async (where, peer) => (await sh(where, 'iptables -nvxL OUTPUT; iptables -nvxL INPUT')).split('\n').filter(line => line.includes('DROP') && line.includes(peer)).map(line => Number(line.trim().split(/\s+/)[0]));
  const question = async (where, command) => { const at = Date.now(), answer = await sh(where, `timeout -s KILL 10 ${command} 2>&1; echo "exit $?"`); return `${command} -> ${hidden(answer).split('\n').join(' ')} after ${((Date.now() - at) / 1000).toFixed(1)} s`; };
  const cut = async (where, place, fresh) => {
    const peer = await addressOf(where); await firewall('-I', where, address); await firewall('-I', server, peer);
    const proof = await question(where, `cat ${place}/${fresh}`); console.log(`Cut-off proof for the ${share.label} share: ${proof}`);
    const counts = [await dropped(where, address), await dropped(server, peer)]; console.log(`Dropped packets on the client (out, in) ${counts[0].join(', ')}, on the share server ${counts[1].join(', ')}`);
    console.log(`What Linux still remembers of the ${share.label} share: ${await question(where, `stat --cached=never -c '%F|%u|%g|%a' ${place}`)}`);
    assert.doesNotMatch(proof, /exit 0 /, 'a file that was never read before is out of reach'); assert.ok(counts[0].reduce((sum, count) => sum + count, 0) > 0, 'the rule sees the traffic of the mount');
  };
  const reconnect = async where => { const peer = await addressOf(where); for (const [from, to] of [[where, address], [server, peer]]) await sh(from, `while iptables -D OUTPUT -d ${to} -j DROP 2>/dev/null; do :; done; while iptables -D INPUT -s ${to} -j DROP 2>/dev/null; do :; done`); };
  const back = (where, place, fresh) => until(async () => (await sh(where, `timeout -s KILL 5 cat ${place}/${fresh}`)) === fresh, `The ${share.label} share did not come back`, 240);
  const evidenceOf = async (where, place) => {
    const lines = [await question(where, `stat --cached=never -c %F ${place}`), await question(where, `stat --cached=never -c '%F|%u|%g|%a' ${place}`), await question(where, `stat -f -c %T ${place}`), await question(where, `cat ${place}/fresh-unread`), await question(where, `grep ' ${place} ' /proc/self/mountinfo`), await question(where, 'stat --version'),
      await question(where, 'iptables --version'), await question(where, 'iptables -nvxL OUTPUT'), await question(where, 'iptables -nvxL INPUT'), await question(server, 'iptables -nvxL INPUT'), await question(server, 'iptables -nvxL OUTPUT'), await question(where, 'netstat -tn')];
    for (const line of lines) console.error('  ' + line);
  };
  const serves = async () => { const ip = await run('exec', host, 'docker', 'inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', app); return (await sh(host, `curl -fsS --max-time 5 http://${ip}:8080/`)) === 'fixture healthy'; };
  try {
    await run('run', '-d', '--privileged', '--name', server, '--entrypoint', 'sleep', '-v', '/share', 'docknest-qa-host:local', '7200');
    await withKey(server, share.server); await until(async () => { await withKey(server, share.ready); return true; }, `The ${share.label} server did not start`, 60);
    await sh(server, 'printf film > /share/share-marker.txt; for name in fresh-host-cut fresh-host-back fresh-target-cut fresh-target-back fresh-unread; do printf $name > /share/$name; done');
    address = await addressOf(server); assert.match(address, /^[0-9.]+$/);
    await withKey(host, `mkdir -p ${media} ${data} && timeout 90 ${share.mount(address, media, 'rw')}`);
    assert.equal(await sh(host, `cat ${media}/share-marker.txt`), 'film');
    await site.start([[data, '/site'], [media, '/media']]);

    const folder = (await site.list()).get(media);
    assert.deepEqual([folder.filesystem, folder.choice, folder.canInclude, folder.canExclude], [share.filesystem, null, false, true]);
    const undecided = await site.backup(); assert.equal(undecided.status, 'failed'); assert.match(undecided.error, /needs a choice/); assert.equal(await site.running(), true);
    site.save(chosen(new Map([[media, folder]]))([media, 'external']));
    const done = await site.completed(`a backup with a real ${share.label} share left out`);
    await exportBackupZip(done.backup, zipFile); const names = zipNames(zipFile);
    assert.ok(names.some(name => name.endsWith('/database.sqlite'))); assert.ok(!names.some(name => name.includes('share-marker')), 'no file of the share is in the package');
    record(`Folder choices (#487): a real ${share.label} share (${share.filesystem}, mounted by the kernel) is listed without a choice and refuses the backup; as External storage the backup completes without any file of the share`);

    await cut(host, media, 'fresh-host-cut');
    const stopped = await timed(site.backup); assert.equal(stopped.result.status, 'failed'); assert.match(stopped.result.error, SILENT); assert.equal(stopped.result.backup, undefined);
    assert.equal(await site.running(), true, 'the app still runs'); assert.equal(await serves(), true, 'the app still answers');
    const ready = await timed(() => checkReadiness(site.siteId)); assert.ok(ready.result.checks.some(check => !check.ok && SILENT.test(check.message)), JSON.stringify(ready.result.checks.filter(check => !check.ok)));
    const listed = await timed(site.list); assert.equal(listed.result.get(media).filesystem, share.filesystem);
    await reconnect(host); await back(host, media, 'fresh-host-back'); await site.completed('the backup after the share is back');
    record(`Folder choices (#487): when the ${share.label} share stops answering the backup fails after ${stopped.seconds} seconds with the app still running and answering, readiness says so after ${ready.seconds} seconds, and the next backup completes when the share is back`);

    await withKey(target, `mkdir -p ${attached} && timeout 90 ${share.mount(address, attached, 'ro')}`);
    const mappings = { externalReadOnly: [{ capturedPath: media, source: attached }] };
    await cut(target, attached, 'fresh-target-cut');
    const blocked = await timed(() => site.plan(done.backup, mappings)); assert.equal(blocked.result.executable, false); assert.ok(blocked.result.blockers.some(text => SILENT.test(text) || /Prepare external storage/.test(text)), JSON.stringify(blocked.result.blockers));
    await reconnect(target); await back(target, attached, 'fresh-target-back');
    const plan = await site.plan(done.backup, mappings); assert.equal(plan.executable, true, JSON.stringify(plan.blockers)); assert.equal(plan.externalFolders[0].empty, false);
    restored = await site.restore(done.backup, plan);
    assert.deepEqual([restored.mounts.get('/media').Source, restored.mounts.get('/media').RW], [attached, false]); assert.equal(await restored.inside('cat /media/share-marker.txt'), 'film');
    assert.equal(await restored.inside('touch /media/written 2>/dev/null && echo written || echo refused'), 'refused');
    record(`Folder choices (#487): an isolated restore attaches the real ${share.label} share read-only and reads it, and a share that does not answer blocks the restore plan after ${blocked.seconds} seconds`);
  } catch (error) {
    if (address) for (const [where, place] of [[host, media], [target, attached]]) { console.error(`${share.label} share as ${place === media ? 'the app server' : 'the restore server'} sees it:`); await evidenceOf(where, place).catch(problem => console.error('  not readable: ' + hidden(problem.message).slice(0, 300))); }
    throw error;
  } finally {
    await rm(zipFile, { force: true });
    if (address) for (const where of [host, target]) await reconnect(where).catch(() => {});
    if (restored) await run('exec', target, 'docker', 'rm', '-f', restored.id).catch(() => {});
    await run('exec', host, 'docker', 'rm', '-f', app).catch(() => {});
    await sh(target, `timeout 30 umount -f ${attached} || umount -l ${attached}; rmdir ${attached}`).catch(() => {});
    await sh(host, `timeout 30 umount -f ${media} || umount -l ${media}; rm -rf ${root}; rmdir ${media}`).catch(() => {});
    await sh(server, share.stop).catch(() => {});
    await run('rm', '-f', '-v', server).catch(() => {});
  }
}

const PARTS = [['external and temporary folders', choicesOnOneHost], ['direct and incremental backups', directAndIncremental], ['nested folders', nestedFolders], ['real NFS share', context => networkShare(context, 'nfs')], ['real SMB share', context => networkShare(context, 'smb')]];

export async function runMountChoicesScenario(context) {
  const failed = [], report = text => { failed.push(text); console.error('FAILED ' + text); };
  for (const [name, part] of PARTS) {
    try { await part(context); console.log('Folder choices part finished: ' + name); } catch (error) {
      report(`${name}: ${String(error.message).startsWith('Command failed:') ? 'a command failed: ' + (String(error.stderr || '').trim().slice(-600) || 'no output') : error.message}`);
      for (const frame of String(error.stack || '').split('\n').filter(line => /[\\/](src|scripts)[\\/][\w./-]+:\d+:\d+/.test(line)).slice(0, 6)) console.error('  at ' + frame.match(/(?:src|scripts)[\\/][\w./-]+:\d+:\d+/)[0]);
      if (context.db.prepare("SELECT 1 FROM jobs WHERE status IN ('queued','running')").get()) { report('the parts after it did not run, because a job was still open'); break; }
    }
  }
  if (failed.length) throw new Error('Folder choices (#487) failed. ' + failed.join(' | '));
}

async function choicesOnOneHost({ run, until, hosts, servers, db, record, directory }) {
  const { enqueueBackup, claimJob, executeJob, checkReadiness, listFolders, planRestore, enqueueRestore } = await import('../src/engine.js');
  const [host, target] = hosts, siteId = randomUUID(), at = new Date().toISOString(), zipFile = join(directory, 'mount-choices.zip');
  const sh = (where, command) => run('exec', where, 'sh', '-c', command);
  const save = extra => db.prepare('UPDATE sites SET config=? WHERE id=?').run(JSON.stringify(config('mcapp', siteId, extra)), siteId);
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
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, 'mcapp', JSON.stringify(config('mcapp', siteId)), at);
    db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,0,'0 2 * * *','UTC',10)").run(siteId);

    const list = async () => new Map((await listFolders(servers[0], ['mcapp'], config('mcapp', siteId))).folders.map(folder => [folder.source, folder]));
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
    const names = zipNames(zipFile);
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
