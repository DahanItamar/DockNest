import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function runRestoreTestOwnersScenario({ run, until, hosts, servers, db, record }) {
  const { enqueueBackup, claimJob, executeJob } = await import('../src/engine.js');
  const rt = await import('../src/restore-tests/engine.js');
  const { ownershipOf } = await import('../src/restore-tests/ownership.js');
  const [source, target] = hosts;
  rt.testTiming.scale = 0.25; rt.testTiming.cancelPollMs = 200;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const finished = test => test.result !== null && ['done', 'failed', 'acknowledged'].includes(test.cleanup);

  await run('exec', source, 'docker', 'build', '-q', '-t', 'docknest-rt:local', '--label', 'docknest.qa=restore-test', '/fixture-site');
  await run('exec', source, 'docker', 'volume', 'create', 'rt-owners-data');
  const tree = [
    'set -e',
    'mkdir -p /data/owned /data/shared',
    'printf "fixture=1\\n" > /data/owned/config.ini',
    'chown 1234:5678 /data/owned/config.ini && chmod 0640 /data/owned/config.ini',
    'printf "#!/bin/sh\\nexit 0\\n" > /data/owned/tool && chown 0:0 /data/owned/tool && chmod 4755 /data/owned/tool',
    'ln -s config.ini /data/owned/current',
    'ln /data/owned/config.ini /data/owned/config.hard',
    'chown 1234:5678 /data/shared && chmod 2775 /data/shared',
    'printf "shared\\n" > /data/shared/note.txt && chown 1234:5678 /data/shared/note.txt && chmod 0664 /data/shared/note.txt',
  ].join('\n');
  await run('exec', source, 'docker', 'run', '--rm', '--user', '0', '-v', 'rt-owners-data:/data', '--entrypoint', 'sh', 'docknest-rt:local', '-c', tree);
  await run('exec', source, 'docker', 'run', '-d', '--name', 'rt-owners', '-v', 'rt-owners-data:/site', 'docknest-rt:local');
  await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'rt-owners')) === 'healthy', 'rt-owners is not healthy');

  const siteId = randomUUID();
  const config = { containers: ['rt-owners'], stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, externalReferencesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false, maintenance: { required: false } };
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, servers[0].id, 'rt-owners', JSON.stringify(config), new Date().toISOString());
  const queued = enqueueBackup(siteId, 'qa'), job = claimJob();
  assert.equal(job.id, queued.id); await executeJob(job);
  const done = db.prepare('SELECT status,error FROM jobs WHERE id=?').get(job.id);
  assert.equal(done.status, 'completed', done.error);

  const testId = rt.createRestoreTest({ siteId, serverId: servers[1].id, actor: 'qa' }).id;
  const deadline = Date.now() + 20 * 60 * 1000;
  let test;
  while (Date.now() < deadline) {
    test = rt.loadTest(testId);
    if (finished(test)) break;
    rt.tickRestoreTests();
    const next = claimJob();
    if (next) await executeJob(next); else await wait(500);
  }
  assert.ok(test && finished(test), 'The owners restore test did not finish in time');
  assert.equal(test.result, 'passed', test.reason ?? '');
  const check = test.checks.find(item => item.kind === 'ownership');
  assert.ok(check, 'the files and permissions check ran: ' + JSON.stringify(test.checks));
  assert.equal(check.status, 'passed', JSON.stringify(check));
  assert.match(check.detail, /setuid removed 1/);
  const facts = ownershipOf(testId);
  assert.equal(facts.differences, 0, JSON.stringify(facts));
  assert.equal(facts.partial, false);
  assert.equal(facts.stripped.setuid, 1);
  assert.ok(facts.compared >= 8, 'every file, folder and link was compared: ' + facts.compared);
  assert.deepEqual(facts.findings, []);
  await run('exec', target, 'test', '!', '-e', '/var/lib/docknest/restore-tests/' + testId);

  await run('exec', source, 'docker', 'rm', '-f', 'rt-owners');
  await run('exec', source, 'docker', 'volume', 'rm', 'rt-owners-data');
  record(`Restore test owners and permissions: files owned 1234:5678 with mode 0640, a setuid file, a symlink, a hard link and a setgid folder restore with the same owners, modes and links; the check passes and reports "setuid removed 1" as expected (${facts.compared} entries compared)`);
}
