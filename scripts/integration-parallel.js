import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export async function runParallelScenario({ run, until, hosts, servers, db, record }) {
  const { enqueueBackup } = await import('../src/engine.js');
  const { runWorkerLoop } = await import('../src/worker-loop.js');
  const { parallelJobs, saveParallelJobs } = await import('../src/parallel-jobs.js');
  const { laneWork } = await import('../src/worker-lanes.js');
  const { acquireLease, releaseLease } = await import('../src/worker-lease.js');
  const iso = () => new Date().toISOString();
  const placed = [['par-a', 0, 8110], ['par-b', 1, 8111], ['par-c', 0, 8112]];
  await run('cp', 'tests/integration/site', hosts[1] + ':/parallel-fixture');
  await run('exec', hosts[1], 'docker', 'build', '-q', '-t', 'docknest-fixture:local', '/parallel-fixture');
  const sites = {};
  for (const [name, index, port] of placed) {
    await run('exec', hosts[index], 'docker', 'run', '-d', '--name', name, '-p', `127.0.0.1:${port}:8080`, '-v', name + '-data:/site', 'docknest-fixture:local');
    await until(async () => (await run('exec', hosts[index], 'docker', 'inspect', '--format', '{{.State.Health.Status}}', name)) === 'healthy', 'Parallel fixture is not healthy');
    await run('exec', hosts[index], 'docker', 'exec', name, 'python', '-c', "import os;open('/site/blob.bin','wb').write(os.urandom(48<<20))");
    sites[name] = randomUUID();
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites[name], servers[index].id, name, JSON.stringify({ containers: [name], healthUrl: `http://127.0.0.1:${port}/`, stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false }), iso());
  }
  const holder = randomUUID(), lateSite = randomUUID(), lease = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(holder, servers[0].id, 'par-move', JSON.stringify({ containers: ['par-move'] }), iso());
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(lateSite, servers[1].id, 'par-late', JSON.stringify({ containers: ['par-late'] }), iso());
  const serverOf = siteId => db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId).server_id;
  const statusOf = jobId => db.prepare('SELECT status,error FROM jobs WHERE id=?').get(jobId);
  try {
    assert.equal(parallelJobs(db), 1, 'one at a time until the owner changes it');
    saveParallelJobs(db, { maxJobs: 2 });
    const jobs = Object.fromEntries(['par-a', 'par-b', 'par-c'].map(name => [name, enqueueBackup(sites[name], 'qa').id]));
    const moveJob = randomUUID();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'site-move','move_queued','queued',?,?)").run(moveJob, holder, new Date(Date.now() + 1000).toISOString(), JSON.stringify({ moveId: randomUUID(), sourceServerId: servers[0].id, targetServerId: servers[1].id }));
    const lateJob = randomUUID();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'backup','queued','queued',?,'{}')").run(lateJob, lateSite, new Date(Date.now() + 2000).toISOString());
    assert.ok(acquireLease(db, lease, { ttl: 3600000 }).acquired, 'the scenario holds the worker lease');
    const spans = {}, running = new Map(), lanes = laneWork(lease);
    let moveClaimedAt = null, overlap = false, lateClaimed = false;
    const deadline = Date.now() + 900000;
    await runWorkerLoop({
      active: () => moveClaimedAt === null && Date.now() < deadline,
      maxJobs: () => parallelJobs(db), maintenanceOverdue: () => false, maintain: async () => {}, tick: () => {}, claimSelfBackup: () => null, executeSelfBackup: async () => {},
      claimJob: () => {
        const job = lanes.claimJob();
        if (job?.id === lateJob) { lateClaimed = true; db.prepare("UPDATE jobs SET status='failed',stage='failed',finished_at=? WHERE id=?").run(iso(), lateJob); return null; }
        if (job?.id !== moveJob) return job;
        moveClaimedAt = Date.now();
        db.prepare("UPDATE jobs SET status='completed',stage='completed',finished_at=? WHERE id=?").run(iso(), moveJob);
        return null;
      },
      executeJob: async job => {
        const serverId = serverOf(job.site_id);
        if (running.has(serverId)) overlap = true;
        running.set(serverId, job.id); spans[job.id] = { start: Date.now() };
        try { await lanes.executeJob(job); } finally { spans[job.id].end = Date.now(); running.delete(serverId); }
      },
      idle: () => new Promise(resolve => setTimeout(resolve, 200)),
    });
    for (const jobId of Object.values(jobs)) { const row = statusOf(jobId); assert.equal(row.status, 'completed', row.error); }
    const [a, b, c] = ['par-a', 'par-b', 'par-c'].map(name => spans[jobs[name]]);
    assert.equal(overlap, false, 'two jobs never ran on one server');
    assert.ok(a.start < b.end && b.start < a.end, 'the backups on the two servers overlapped');
    assert.ok(c.start >= a.end, 'the second backup on the first server waited for the first');
    assert.ok(moveClaimedAt !== null && moveClaimedAt >= Math.max(a.end, b.end, c.end), 'the move holding both servers started only after every backup on them');
    assert.equal(lateClaimed, false, 'a backup queued after the move did not overtake it');
    db.prepare("UPDATE jobs SET status='failed',stage='failed',finished_at=? WHERE id=? AND status='queued'").run(iso(), lateJob);
    assert.ok(releaseLease(db, lease), 'the scenario hands the lease back before the real worker starts');
    record('Parallel backups: with 2 at the same time, real backups on two servers overlap, a second backup on the same server waits, a backup queued after a waiting move does not overtake it, and the move that needs both servers starts only after every backup on them finished');

    const drained = ['par-a', 'par-b'].map(name => enqueueBackup(sites[name], 'qa').id);
    let output = '';
    const worker = spawn(process.execPath, ['--no-addons', 'src/worker.js'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    worker.stdout.on('data', chunk => { output += chunk; });
    const exited = new Promise(resolve => worker.once('exit', code => resolve(code)));
    try {
      const end = Date.now() + 300000;
      while (!drained.every(jobId => statusOf(jobId).status === 'running')) {
        assert.ok(drained.every(jobId => ['queued', 'running'].includes(statusOf(jobId).status)), 'both backups were still running when the stop signal was sent');
        assert.ok(Date.now() < end, 'the worker did not start both backups');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      worker.kill('SIGTERM');
      assert.equal(await exited, 0, 'the worker exits cleanly after draining');
    } finally { if (worker.exitCode === null) { worker.kill('SIGKILL'); await exited; } }
    for (const jobId of drained) { const row = statusOf(jobId); assert.equal(row.status, 'completed', row.error); assert.ok(db.prepare('SELECT 1 FROM backups WHERE job_id=? AND verified=1').get(jobId), 'the drained backup is verified'); }
    assert.match(output, /draining/); assert.match(output, /Worker drained; lease released\./);
    record('Parallel backups: a stop signal while two backups run on two servers lets both finish and verify before the worker exits');
  } finally {
    releaseLease(db, lease);
    db.prepare("DELETE FROM settings WHERE key='parallel_jobs'").run();
    for (const [name, index] of placed) await run('exec', hosts[index], 'docker', 'rm', '-f', '-v', name).catch(() => {});
  }
}
