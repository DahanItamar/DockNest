// SFTP folder layouts users report (#306, src/storage/sftp.js makeRemoteDirectory) on the real OpenSSH storage host
// (hosts[2]). Called by scripts/integration-linux.js. A non-root account in a ChrootDirectory whose share root is owned
// by root and which can write only in its own subfolder (a NAS share, or a hosted storage-box account): the connection
// test passes for /share/docknest, a real site backup publishes there and restores on the second host. A folder the
// account cannot create and a folder it cannot write to fail the test with the fixed messages, which hold no path.
// Real OpenSSH answers mkdir of an existing folder with SSH_FX_FAILURE, so the branch for servers that answer
// PERMISSION_DENIED for an existing share root (UGOS Pro, #306) stays covered by the in-process fixture in
// tests/append-only-sftp.test.js. The password is a throwaway value and is never printed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';

const USER = 'nasqa', CHROOT = '/srv/nasqa';

export async function runSftpLayoutsScenario({ run, until, hosts, servers, db, record }) {
  const { testStorageTarget } = await import('../src/storage.js');
  const { recordWriteMode } = await import('../src/storage/write-mode.js');
  const { updateSiteStorage } = await import('../src/site-storage.js');
  const { enqueueBackup, claimJob, executeJob, planRestore, enqueueRestore, verifyEncrypted } = await import('../src/engine.js');
  const { seal } = await import('../src/crypto.js');
  const storageHost = hosts[2], storage = servers[2], password = randomBytes(24).toString('base64url');
  const sh = command => run('exec', storageHost, 'sh', '-c', command);
  await run('exec', storageHost, 'adduser', '-D', '-s', '/bin/sh', USER);
  await new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', storageHost, 'chpasswd'], { stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error('Fixture password provisioning failed')));
    child.stdin.end(USER + ':' + password + '\n');
  });
  // The chroot and the share root belong to root (OpenSSH requires it for the chroot); the account owns only docknest/.
  // readonly/ and its probe folder exist but belong to root, so the account can enter them and write nothing.
  await sh(`mkdir -p ${CHROOT}/share/docknest ${CHROOT}/share/readonly/.docknest-probe && chown root:root ${CHROOT} ${CHROOT}/share && chmod 755 ${CHROOT} ${CHROOT}/share ${CHROOT}/share/readonly ${CHROOT}/share/readonly/.docknest-probe && chown ${USER}:${USER} ${CHROOT}/share/docknest && chmod 700 ${CHROOT}/share/docknest`);
  await sh(`printf '\\nMatch User ${USER}\\n  ChrootDirectory ${CHROOT}\\n  ForceCommand internal-sftp\\n  AllowTcpForwarding no\\n' >> /etc/ssh/sshd_config`);
  await run('kill', '--signal', 'HUP', storageHost);
  const base = { host: storage.host, port: storage.port, hostKey: storage.host_key, username: USER, password };
  let detected;
  await until(async () => { detected = await testStorageTarget({ ...base, root: '/share/docknest' }); return true; }, 'The chrooted SFTP account did not pass the connection test', 60);
  assert.equal(detected.writeMode, 'normal');
  assert.equal(await sh(`stat -c '%U %a' ${CHROOT}/share`), 'root 755', 'the share root is unchanged');
  const missing = await testStorageTarget({ ...base, root: '/share/other' }).then(() => null, error => error);
  assert.ok(missing, 'a folder the account cannot create fails the connection test');
  assert.match(missing.message, /^The storage refused to create the backup folder\./);
  assert.doesNotMatch(missing.message, /\/|\bshare\b|\bother\b/, 'the message holds no path');
  assert.equal(await sh(`test -e ${CHROOT}/share/other && echo made || echo absent`), 'absent');
  const readOnly = await testStorageTarget({ ...base, root: '/share/readonly' }).then(() => null, error => error);
  assert.ok(readOnly, 'a folder the account cannot write to fails the connection test');
  assert.match(readOnly.message, /^The storage refused to write a file in the backup folder\./);
  assert.doesNotMatch(readOnly.message, /\/|\bshare\b|\breadonly\b/, 'the message holds no path');
  assert.equal(await sh(`ls -A ${CHROOT}/share/readonly/.docknest-probe | wc -l`), '0', 'nothing was written in the read-only folder');
  record('SFTP layouts (#306): a chrooted non-root OpenSSH account with a root-owned share root passes the connection test for its writable /share/docknest subfolder and leaves the share root unchanged; a folder it cannot create and a folder it cannot write to fail with "refused to create the backup folder" and "refused to write a file in the backup folder", with no path in either message');

  const targetId = randomUUID(), siteId = randomUUID(), at = new Date().toISOString();
  db.prepare('INSERT INTO storage_targets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(targetId, 'Chrooted share QA Storage', base.host, base.port, USER, base.hostKey, 'password', seal(password), '/share/docknest', 1e12, 'connected', at, at);
  recordWriteMode(targetId, detected.writeMode, 'qa');
  const cfg = { containers: ['nas-site'], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, externalReferencesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false, maintenance: { required: false } };
  let copyId = null;
  try {
    await run('exec', hosts[0], 'docker', 'run', '-d', '--name', 'nas-site', '-v', 'nas-site-data:/site', 'docknest-fixture:local');
    await until(async () => (await run('exec', hosts[0], 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'nas-site')) === 'healthy', 'The share fixture site is not healthy');
    await run('exec', hosts[0], 'docker', 'exec', 'nas-site', 'python', '-c', "import sqlite3;db=sqlite3.connect('/site/database.sqlite');db.execute(\"UPDATE records SET value='share-record'\");db.commit()");
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, 'share-site', JSON.stringify(cfg), at);
    db.prepare("INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,0,'0 2 * * *','UTC',10)").run(siteId);
    updateSiteStorage(siteId, { mainTargetId: targetId, copies: [] }, 'qa');
    const queued = enqueueBackup(siteId, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    const done = db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id); assert.equal(done.status, 'completed', done.error);
    const backup = db.prepare('SELECT * FROM backups WHERE job_id=?').get(job.id), prefix = 'sftp:' + targetId + ':';
    assert.ok(backup.path.startsWith(prefix + '/share/docknest/'), 'the backup is published in the share subfolder');
    assert.equal(await verifyEncrypted(backup.path), backup.checksum);
    assert.equal(await sh(`stat -c '%U' '${CHROOT}${backup.path.slice(prefix.length)}'`), USER, 'the package is on the share, owned by the account');
    const plan = await planRestore(backup.id, { serverId: servers[1].id }); assert.equal(plan.executable, true, JSON.stringify(plan.blockers));
    const restoreQueued = await enqueueRestore(backup.id, plan, 'qa'), restoreJob = claimJob(); assert.equal(restoreJob.id, restoreQueued.id); await executeJob(restoreJob);
    const restored = db.prepare('SELECT * FROM jobs WHERE id=?').get(restoreJob.id); assert.equal(restored.status, 'completed', restored.error);
    copyId = JSON.parse(restored.details).result.containerId;
    assert.equal(await run('exec', hosts[1], 'docker', 'exec', copyId, 'python', '-c', "import sqlite3;print(sqlite3.connect('/site/database.sqlite').execute('SELECT value FROM records').fetchone()[0])"), 'share-record');
    record('SFTP layouts (#306): a real site backup publishes to the chrooted account\'s /share/docknest folder, authenticates, and restores on the second host with its database row');
  } finally {
    if (copyId) await run('exec', hosts[1], 'docker', 'rm', '-f', copyId).catch(() => {});
    await run('exec', hosts[0], 'docker', 'rm', '-f', 'nas-site').catch(() => {});
    // Later scenarios must not pick this destination up (recovery kits go to every main destination).
    db.prepare('DELETE FROM site_storage WHERE site_id=?').run(siteId);
  }
}
