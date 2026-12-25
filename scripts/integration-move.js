import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { HARDENED_FLAGS, buildHardenedImage, hardeningOf, assertReadOnlyRoot } from './integration-copies.js';
import { exportBackupZip } from './integration-zip.js';
import { writeHelperBundle } from '../src/helper-bundle.js';

const PLAIN_SETTINGS = '{{.Config.Hostname}} {{.Config.Tty}} {{.HostConfig.Memory}} {{.HostConfig.MemoryReservation}} {{.HostConfig.NanoCpus}} {{json .HostConfig.Ulimits}} {{.HostConfig.LogConfig.Type}} {{json .HostConfig.LogConfig.Config}} {{json .HostConfig.DnsSearch}} {{.HostConfig.ShmSize}} {{json .HostConfig.Sysctls}} {{.Config.StopTimeout}} {{.Config.OpenStdin}} {{.HostConfig.PidsLimit}}';
const PLAIN_EXPOSURE = '{{.HostConfig.PublishAllPorts}} {{json (index .HostConfig.PortBindings "9000/tcp")}}';
const FIT_HOST_CHECK = ["import sys,subprocess;sys.path.insert(0,'/plain-helper');import helper",
  "n=helper.cpu_count();image=sys.argv[1]",
  "spec,notes=helper.fit_host({'cpus':str(n+1),'cpusetCpus':'0-%d'%n,'sysctls':{'net.core.somaxconn':'512','kernel.docknest_missing':'1'}},n)",
  "assert notes==['its CPU limit, capped to %d'%n,'its CPU set','the sysctl kernel.docknest_missing'],notes",
  "assert subprocess.run(['docker','create','--cpus',str(n+1),image],capture_output=True).returncode!=0,'docker refuses the original limit'",
  "cid=subprocess.check_output(['docker','create','--cpus',spec['cpus'],*[a for k,v in spec['sysctls'].items() for a in ['--sysctl',k+'='+v]],image]).decode().strip()",
  "subprocess.check_call(['docker','rm',cid],stdout=subprocess.DEVNULL);print('fitted')"].join('\n');
const NESTED_CLEANUP_CHECK = ["import sys,json,pathlib,subprocess,uuid,io;sys.path.insert(0,'/plain-helper');import helper",
  "sh=lambda *args:subprocess.check_output(args).decode().strip();tidy=lambda *args:subprocess.run(args,capture_output=True);image=sys.argv[1]",
  "base=pathlib.Path('/srv/nested-check');share=pathlib.Path('/srv/nested-share'+chr(0x3000)+'2024');move=str(uuid.uuid4());record=helper.MOVES_ROOT/move;mounts=[]",
  "def mount(at,*args):sh('mount',*args,str(at));mounts.append(at)",
  "try:",
  " for folder in [base/'data'/'media',base/'plain',share]:folder.mkdir(parents=True)",
  " (share/'photo.jpg').write_text('only copy');(base/'data'/'app.db').write_text('old');(base/'plain'/'app.db').write_text('old')",
  " cid=sh('docker','create','--name','nested-old','-v',str(base/'data')+':/a','-v',str(base/'plain')+':/b','-v','nested-kept:/c','-v','nested-plain:/d',image)",
  " extra=pathlib.Path(sh('docker','volume','inspect','--format','{{.Mountpoint}}','nested-kept'))/'extra';extra.mkdir()",
  " mount(base/'data'/'media','--bind',str(share));mount(extra,'-t','tmpfs','tmpfs');(extra/'photo.jpg').write_text('only copy')",
  " record.mkdir(parents=True);(record/'retired.json').write_text(json.dumps({'containers':[{'id':cid,'name':'nested-old','restartPolicy':'no'}]}))",
  " helper.EVENT_STREAM=io.StringIO();helper.move_remove_old({'moveId':move,'config':{},'deleteData':True,'leftOut':[]})",
  " result=json.loads(helper.EVENT_STREAM.getvalue().splitlines()[-1])['result']",
  " assert (share/'photo.jpg').read_text()==(extra/'photo.jpg').read_text()=='only copy',result",
  " assert (result['paths'],result['kept'],result['volumes'],result['keptVolumes'])==([str(base/'plain')],[str(base/'data')],['nested-plain'],['nested-kept']),result",
  " assert not (base/'plain').exists() and sh('docker','ps','-aq','--no-trunc','--filter','id='+cid)==''",
  "finally:",
  " for at in reversed(mounts):tidy('umount',str(at))",
  " tidy('docker','rm','-f','nested-old');tidy('docker','volume','rm','-f','nested-kept','nested-plain');tidy('rm','-rf','--one-file-system',str(base),str(share),str(record))",
  "assert not any(path.exists() for path in [base,share,record]) and sh('docker','volume','ls','-q','--filter','name=nested-')=='';print('kept')"].join('\n');
const PLAIN_SECRET = 'PLAIN_SECRET=a$b\\c';
const UNPACK_RUN_DEFINITION = ["import zipfile,pathlib,shutil",
  "z=zipfile.ZipFile('/plain.zip');out=pathlib.Path('/plain');out.mkdir();prefix='recovery-originals/run-definition/'",
  "names=sorted(n for n in z.namelist() if n.startswith(prefix))",
  "assert names==[prefix+'compose.yaml',prefix+'move-plain.env'],repr(z.namelist())",
  "for n in names+['recovery-originals/images.tar']:",
  "  with z.open(n) as source,open(out/pathlib.PurePosixPath(n).name,'wb') as target:shutil.copyfileobj(source,target)",
  "print('unpacked')"].join('\n');

export async function runMoveScenario({ run, until, hosts, servers, db, record, directory }) {
  const { enqueueBackup, claimJob, executeJob } = await import('../src/engine.js');
  const moves = await import('../src/moves/engine.js');
  const { dnsResolver } = await import('../src/moves/dns.js');
  const [source, target] = hosts;
  const sql = "import sqlite3,sys;db=sqlite3.connect('/site/database.sqlite');db.execute('UPDATE records SET value=?',(sys.argv[1],));db.commit()";

  await run('exec', source, 'sh', '-c', "mkdir -p /move-bind && printf 'move-config' > /move-bind/runtime.txt");
  for (const name of ['move-app', 'move-cancel']) {
    const port = name === 'move-app' ? '8090' : '8095';
    await run('exec', source, 'docker', 'run', '-d', '--name', name, '--restart', 'unless-stopped', '-p', `127.0.0.1:${port}:8080`, '-v', name + '-data:/site', ...(name === 'move-app' ? ['-v', '/move-bind:/config:ro'] : []), 'docknest-fixture:local');
    await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', name)) === 'healthy', 'Move fixture is not healthy');
  }
  await run('exec', source, 'sh', '-c', "mkdir -p /etc/nginx/conf.d && printf 'server { listen 8096; server_name move.example.invalid; client_max_body_size 20m; location / { proxy_pass http://127.0.0.1:8090; } }\\n' > /etc/nginx/conf.d/move.conf");
  await run('exec', target, 'sh', '-c', "mkdir -p /etc/nginx/conf.d && printf 'events {}\\nhttp {\\n include /etc/nginx/conf.d/*.conf;\\n}\\n' > /etc/nginx/nginx.conf && (pkill nginx || true) && sleep 1 && nginx");
  await run('exec', '-d', target, 'python3', '-m', 'http.server', '8090', '--bind', '127.0.0.1');
  await until(async () => (await run('exec', target, 'sh', '-c', 'cat /proc/net/tcp')).includes(':1F9A'), 'Port 8090 blocker did not start');

  const config = name => ({ containers: [name], domains: [name.replace('-', '.') + '.example.invalid'].map(domain => name === 'move-app' ? 'move.example.invalid' : domain), healthUrl: `http://127.0.0.1:${name === 'move-app' ? 8090 : 8095}/`, stagingRoot: '/var/lib/docknest', exclusiveSourcesConfirmed: true, cleanShutdownConfirmed: true, shutdownProfile: 'generic', maintenanceRequired: false });
  const sites = {};
  for (const name of ['move-app', 'move-cancel']) {
    sites[name] = randomUUID();
    db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites[name], servers[0].id, name, JSON.stringify(config(name)), new Date().toISOString());
    const queued = enqueueBackup(sites[name], 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job);
    assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'completed', db.prepare('SELECT error FROM jobs WHERE id=?').get(job.id).error);
  }
  await run('exec', source, 'docker', 'exec', 'move-app', 'python', '-c', sql, 'test-record');

  async function drive(moveId, until, afterStep = {}) {
    const deadline = Date.now() + 15 * 60 * 1000, seen = new Set();
    while (Date.now() < deadline) {
      moves.tickMoves();
      await new Promise(resolve => setTimeout(resolve, 200));
      for (const row of db.prepare("SELECT step FROM site_move_steps WHERE move_id=? AND state='done'").all(moveId)) {
        if (!seen.has(row.step)) { seen.add(row.step); await afterStep[row.step]?.(); }
      }
      if (until(db.prepare('SELECT state FROM site_moves WHERE id=?').get(moveId).state)) return;
      const job = claimJob();
      if (job) await executeJob(job);
    }
    throw new Error('The move did not finish in time: ' + JSON.stringify(moves.moveView(moveId).steps.map(step => [step.step, step.state, step.result.error])));
  }

  const preview = await moves.previewMove({ siteId: sites['move-app'], targetServerId: servers[1].id, options: {} }, 'qa');
  assert.equal(preview.ok, true, preview.sentence);
  assert.deepEqual(preview.advanced.ports.map(port => [port.from, port.to]), [[8090, 8091]]);
  assert.deepEqual(preview.advanced.nginx.notCopied, ['client_max_body_size']);
  dnsResolver.resolve = async () => [{ A: [preview.advanced.dns.record.value], AAAA: [] }];
  await moves.startMove(preview.id, { preflightHash: preview.preflightHash }, 'qa');
  await drive(preview.id, state => ['completed', 'rolled_back', 'failed', 'recovery_required', 'cancelled'].includes(state), {
    test: async () => {
      assert.equal(preview.mailBlocked, true, 'the fixture host has the Docker DOCKER-USER chain');
      assert.match(await run('exec', target, 'iptables', '-S', 'DOCKER-USER'), new RegExp('--dports 25,465,587 .*docknest-move-' + preview.id), 'SMTP from the test copy is rejected while it runs');
      assert.equal(await run('exec', target, 'curl', '-s', 'http://127.0.0.1:8091/record'), 'test-record');
      assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.HostConfig.RestartPolicy.Name}}', 'move-app'), 'no', 'the test copy never restarts by itself');
      assert.equal(await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Running}}', 'move-app'), 'true', 'the old site stays online during the test');
      await run('exec', source, 'docker', 'exec', 'move-app', 'python', '-c', sql, 'final-record');
    },
  });
  const view = moves.moveView(preview.id);
  assert.equal(view.engineState, 'completed', view.statusLine);
  assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(sites['move-app']).server_id, servers[1].id);
  assert.equal(await run('exec', target, 'curl', '-s', '-H', 'Host: move.example.invalid', 'http://127.0.0.1/record'), 'final-record');
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{(index (index .HostConfig.PortBindings "8080/tcp") 0).HostPort}} {{.HostConfig.RestartPolicy.Name}}', 'move-app'), '8091 unless-stopped');
  assert.equal(await run('exec', target, 'cat', '/move-bind/runtime.txt'), 'move-config');
  assert.match(await run('exec', target, 'sh', '-c', 'head -1 /etc/nginx/conf.d/docknest-' + sites['move-app'] + '.conf'), /^# Managed by DockNest move /);
  assert.equal(await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}', 'move-app'), 'false no', 'the old copy is kept, stopped, and cannot restart by itself');
  assert.equal(await run('exec', source, 'docker', 'volume', 'inspect', '--format', '{{.Name}}', 'move-app-data'), 'move-app-data', 'the old data is kept');
  assert.doesNotMatch(await run('exec', target, 'iptables', '-S', 'DOCKER-USER'), new RegExp('docknest-move-' + preview.id), 'the mail rule is removed with the test copy');
  record('Site move: fresh backup, loopback test copy on a remapped port, final copy behind a stopped source, nginx route on the new server, DNS wait, finalize; old copy kept stopped with restart=no');
  const after = enqueueBackup(sites['move-app'], 'qa'), afterJob = claimJob(); assert.equal(afterJob.id, after.id); await executeJob(afterJob);
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(afterJob.id).status, 'completed', db.prepare('SELECT error FROM jobs WHERE id=?').get(afterJob.id).error);
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}}', 'move-app'), 'true');
  record('A moved site backs up on its new server and keeps running');

  const copy = (operation, extra = {}) => moves.moveTransport.remote(servers[1], { operation, moveId: preview.id, watchStdin: true, ...extra }, { keepStdinOpen: true });
  for (const withTestCopy of [false, true]) {
    await copy('move-stop-target', { withTestCopy });
    assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}', 'move-app'), 'false no');
    await copy('move-start-target');
    assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}', 'move-app'), 'true unless-stopped');
    assert.equal(await run('exec', target, 'curl', '-s', '-H', 'Host: move.example.invalid', 'http://127.0.0.1/record'), 'final-record', 'the maintenance page is off again');
  }
  record('The stopped new copy starts again with its restart policy when Switch back cannot go on');

  await moves.switchBack(preview.id, 'qa');
  await drive(preview.id, state => ['switched_back', 'recovery_required'].includes(state));
  assert.equal(moves.moveView(preview.id).engineState, 'switched_back', moves.moveView(preview.id).statusLine);
  assert.equal(await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}', 'move-app'), 'true unless-stopped');
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}', 'move-app'), 'false no', 'the new copy is stopped and kept');
  assert.equal(await run('exec', source, 'curl', '-s', 'http://127.0.0.1:8090/record'), 'final-record');
  assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(sites['move-app']).server_id, servers[0].id);
  record('Switch back stops and keeps the new copy, restarts the old copy with its restart policy and returns the site record');

  await run('exec', source, 'sh', '-c', "mkdir -p /srv/move-compose && printf 'services:\\n  web:\\n    image: docknest-fixture:local\\n    restart: unless-stopped\\n    ports: [\"127.0.0.1:8097:8080\"]\\n    volumes: [\"data:/site\"]\\nvolumes:\\n  data: {}\\n' > /srv/move-compose/compose.yaml && docker compose -p movecompose -f /srv/move-compose/compose.yaml up -d");
  await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'movecompose-web-1')) === 'healthy', 'Compose fixture is not healthy');
  await run('exec', target, 'sh', '-c', 'docker compose version --short');
  sites.compose = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites.compose, servers[0].id, 'move-compose', JSON.stringify({ ...config('move-cancel'), containers: ['movecompose-web-1'], domains: ['compose.example.invalid'], healthUrl: 'http://127.0.0.1:8097/', composeFiles: ['/srv/move-compose/compose.yaml'], externalReferencesConfirmed: true }), new Date().toISOString());
  { const queued = enqueueBackup(sites.compose, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job); assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'completed', db.prepare('SELECT error FROM jobs WHERE id=?').get(job.id).error); }
  const inspectCopy = format => run('exec', target, 'docker', 'inspect', '--format', format, 'movecompose-web-1');
  const composeUp = async (...args) => {
    await run('exec', target, 'docker', 'tag', await inspectCopy('{{.Image}}'), 'docknest-fixture:local');
    await run('exec', target, 'docker', 'compose', '-p', 'movecompose', '-f', '/srv/move-compose/compose.yaml', 'up', '-d', ...args);
    await until(async () => (await inspectCopy('{{.State.Health.Status}}')) === 'healthy', 'The recreated copy is not healthy');
    assert.equal(await inspectCopy('{{index .Config.Labels "docknest.move"}}'), '', 'docker compose up -d recreates the container without the label of the move');
  };
  await run('exec', target, 'sh', '-c', `docker tag "$(docker inspect --format '{{.Image}}' move-app)" docknest-fixture:local && mkdir -p /srv/move-compose && printf 'services:\\n  web:\\n    image: docknest-fixture:local\\n    pull_policy: never\\n    volumes: ["./blog-data:/blog"]\\n' > /srv/move-compose/blog.yml && docker compose -p blog -f /srv/move-compose/blog.yml up -d`);
  const recreated = await moves.previewMove({ siteId: sites.compose, targetServerId: servers[1].id, options: {} }, 'qa');
  assert.equal(recreated.ok, true, recreated.sentence);
  dnsResolver.resolve = async () => [{ A: [recreated.advanced.dns.record.value], AAAA: [] }];
  await moves.startMove(recreated.id, { preflightHash: recreated.preflightHash }, 'qa');
  await drive(recreated.id, state => ['completed', 'rolled_back', 'failed', 'recovery_required', 'cancelled'].includes(state), { deploy_final: () => composeUp() });
  assert.equal(moves.moveView(recreated.id).engineState, 'completed', moves.moveView(recreated.id).statusLine);
  await composeUp('--force-recreate');
  await moves.switchBack(recreated.id, 'qa');
  await drive(recreated.id, state => ['switched_back', 'recovery_required'].includes(state));
  assert.equal(moves.moveView(recreated.id).engineState, 'switched_back', moves.moveView(recreated.id).statusLine);
  assert.equal(await inspectCopy('{{.State.Running}} {{.HostConfig.RestartPolicy.Name}}'), 'false no', 'the recreated copy is stopped before the old app starts');
  assert.equal(await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Running}}', 'movecompose-web-1'), 'true');
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}}', 'blog-web-1'), 'true', 'another app in the same Compose folder keeps running');
  record('docker compose up -d on the new server recreates the copy without the move label: the move still finishes, and Switch back stops the recreated copy before it starts the old app, while another app in the same folder neither stops nor blocks the move');
  await run('exec', target, 'sh', '-c', `docker compose -p blog -f /srv/move-compose/blog.yml down && docker compose -p movecompose -f /srv/move-compose/compose.yaml down --volumes && docker image rm docknest-fixture:local; rm -rf /srv/move-compose /etc/nginx/conf.d/docknest-${sites.compose}.conf && nginx -s reload`);
  await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'movecompose-web-1')) === 'healthy', 'The old Compose app is not healthy');

  const composeMove = await moves.previewMove({ siteId: sites.compose, targetServerId: servers[1].id, options: {} }, 'qa');
  assert.equal(composeMove.ok, true, composeMove.sentence);
  assert.equal(composeMove.advanced.deployMethod, 'compose-override');
  dnsResolver.resolve = async () => [{ A: [composeMove.advanced.dns.record.value], AAAA: [] }];
  await moves.startMove(composeMove.id, { preflightHash: composeMove.preflightHash }, 'qa');
  await drive(composeMove.id, state => ['completed', 'rolled_back', 'failed', 'recovery_required', 'cancelled'].includes(state));
  assert.equal(moves.moveView(composeMove.id).engineState, 'completed', moves.moveView(composeMove.id).statusLine);
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}} {{.HostConfig.RestartPolicy.Name}}', 'movecompose-web-1'), 'movecompose unless-stopped');
  assert.equal(await run('exec', target, 'curl', '-s', '-H', 'Host: compose.example.invalid', 'http://127.0.0.1/record'), 'snapshot-record');
  assert.equal(await run('exec', target, 'cat', '/srv/move-compose/compose.yaml'), await run('exec', source, 'cat', '/srv/move-compose/compose.yaml'), 'the Compose file arrives unchanged');
  record('A Compose site moves with its own Compose files plus a generated override and stays part of its Compose project');
  moves.removeOldCopy(composeMove.id, { confirmation: 'move-compose', deleteData: true }, 'qa');
  await drive(composeMove.id, state => state === 'cleaned' || !!moves.moveView(composeMove.id).error);
  assert.equal(moves.moveView(composeMove.id).engineState, 'cleaned', moves.moveView(composeMove.id).error ?? '');
  assert.equal(await run('exec', source, 'sh', '-c', 'docker ps -aq --filter name=movecompose-web-1; docker volume ls -q --filter name=movecompose_data'), '');
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}}', 'movecompose-web-1'), 'true');
  record('Remove old copy (asked, with data) deletes the stopped old containers and their volume only; the moved site keeps running');

  const cancel = await moves.previewMove({ siteId: sites['move-cancel'], targetServerId: servers[1].id, options: { askBeforeSwitch: true } }, 'qa');
  assert.equal(cancel.ok, true, cancel.sentence);
  await moves.startMove(cancel.id, { preflightHash: cancel.preflightHash }, 'qa');
  await drive(cancel.id, state => state === 'waiting');
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}}', 'move-cancel'), 'true');
  moves.cancelMove(cancel.id, 'qa');
  await drive(cancel.id, state => ['cancelled', 'rolled_back', 'recovery_required'].includes(state));
  assert.equal(db.prepare('SELECT state FROM site_moves WHERE id=?').get(cancel.id).state, 'cancelled');
  assert.equal(await run('exec', target, 'sh', '-c', 'docker ps -aq --filter name=move-cancel; docker volume ls -q --filter name=move-cancel-data'), '');
  assert.equal(await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Running}}', 'move-cancel'), 'true');
  assert.equal(db.prepare('SELECT server_id FROM sites WHERE id=?').get(sites['move-cancel']).server_id, servers[0].id);
  record('Cancelling a move before the switch removes the copy, its volume and labels on the new server; the old site never stopped');

  const failing = await moves.previewMove({ siteId: sites['move-cancel'], targetServerId: servers[1].id, options: {} }, 'qa');
  assert.equal(failing.ok, true, failing.sentence);
  const remoteStep = moves.moveTransport.remote, undoSteps = [];
  moves.moveTransport.remote = async (server, request, options) => {
    const result = await remoteStep(server, request, options);
    if (request.moveId === failing.id && ['move-stop-target', 'move-resume-source', 'deploy-teardown'].includes(request.operation)) undoSteps.push(request.operation);
    if (request.moveId === failing.id && request.operation === 'deploy-restore' && request.mode === 'live') {
      assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.State.Running}}', 'move-cancel'), 'true', 'the live copy runs before it is undone');
      undoSteps.length = 0;
      throw Object.assign(new Error('Simulated failure after the start.'), { remoteReported: true });
    }
    return result;
  };
  try {
    await moves.startMove(failing.id, { preflightHash: failing.preflightHash }, 'qa');
    await drive(failing.id, state => ['completed', 'waiting', 'rolled_back', 'failed', 'recovery_required', 'cancelled'].includes(state));
  } finally { moves.moveTransport.remote = remoteStep; }
  assert.equal(moves.moveView(failing.id).engineState, 'rolled_back', moves.moveView(failing.id).statusLine);
  assert.deepEqual(undoSteps.slice(0, 3), ['move-stop-target', 'move-resume-source', 'deploy-teardown']);
  await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'move-cancel')) === 'healthy', 'The old app did not start again');
  assert.equal(await run('exec', source, 'docker', 'inspect', '--format', '{{.HostConfig.RestartPolicy.Name}}', 'move-cancel'), 'unless-stopped');
  assert.equal(await run('exec', target, 'sh', '-c', 'docker ps -aq --filter name=move-cancel; docker volume ls -q --filter name=move-cancel-data'), '');
  record('A move that fails after its live copy started stops that copy, starts the old app again and then removes the copy');

  const hardenedImage = await buildHardenedImage(run, source, 'docknest-fixture:local');
  await run('exec', source, 'docker', 'run', '-d', '--name', 'move-hardened', '--restart', 'unless-stopped', '-p', '127.0.0.1:8098:8080', ...HARDENED_FLAGS, '-v', 'move-hardened-data:/site', hardenedImage);
  await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'move-hardened')) === 'healthy', 'Hardened move fixture is not healthy');
  const hardenedOriginal = await hardeningOf(run, source, 'move-hardened');
  sites.hardened = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites.hardened, servers[0].id, 'move-hardened', JSON.stringify({ ...config('move-cancel'), containers: ['move-hardened'], domains: ['hardened.example.invalid'], healthUrl: 'http://127.0.0.1:8098/' }), new Date().toISOString());
  { const queued = enqueueBackup(sites.hardened, 'qa'), job = claimJob(); assert.equal(job.id, queued.id); await executeJob(job); assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(job.id).status, 'completed', db.prepare('SELECT error FROM jobs WHERE id=?').get(job.id).error); }
  const hardenedMove = await moves.previewMove({ siteId: sites.hardened, targetServerId: servers[1].id, options: { askBeforeSwitch: true } }, 'qa');
  assert.equal(hardenedMove.ok, true, hardenedMove.sentence);
  await moves.startMove(hardenedMove.id, { preflightHash: hardenedMove.preflightHash }, 'qa');
  await drive(hardenedMove.id, state => ['waiting', 'rolled_back', 'failed', 'recovery_required', 'cancelled'].includes(state));
  assert.equal(db.prepare('SELECT state FROM site_moves WHERE id=?').get(hardenedMove.id).state, 'waiting', moves.moveView(hardenedMove.id).statusLine);
  assert.deepEqual(await hardeningOf(run, target, 'move-hardened'), hardenedOriginal, 'the copy on the new server has the same protections as the original');
  await assertReadOnlyRoot(run, target, 'move-hardened');
  moves.cancelMove(hardenedMove.id, 'qa');
  await drive(hardenedMove.id, state => ['cancelled', 'rolled_back', 'recovery_required'].includes(state));
  assert.equal(db.prepare('SELECT state FROM site_moves WHERE id=?').get(hardenedMove.id).state, 'cancelled');
  assert.equal(await run('exec', target, 'sh', '-c', 'docker ps -aq --filter name=move-hardened'), '');
  await run('exec', source, 'docker', 'rm', '-f', 'move-hardened').catch(() => {});
  record('Site move, hardened site: the copy on the new server keeps the read-only root, RAM folder, CapDrop ALL plus default capabilities and no-new-privileges (docker inspect and /proc/1/status match the original)');

  await run('exec', source, 'docker', 'network', 'create', 'plain-net');
  await run('exec', source, 'docker', 'run', '-d', '--name', 'move-plain', '--restart', 'unless-stopped', '-p', '127.0.0.1:8099:8080', '-e', PLAIN_SECRET, '-v', 'move-plain-data:/site',
    '--hostname', 'plain-host', '--network', 'plain-net', '--network-alias', 'plain-alias', '-t', '--memory', '256m', '--memory-reservation', '128m', '--cpus', '0.5', '--ulimit', 'nofile=1024:2048',
    '--log-opt', 'max-size=5m', '--dns-search', 'plain.internal', '--shm-size', '128m', '--sysctl', 'net.core.somaxconn=512', '--stop-timeout', '20',
    '-i', '--pids-limit', '100', '--expose', '9000', '-P', 'docknest-fixture:local');
  await until(async () => (await run('exec', source, 'docker', 'inspect', '--format', '{{.State.Health.Status}}', 'move-plain')) === 'healthy', 'Plain move fixture is not healthy');
  const plainSettings = host => run('exec', host, 'docker', 'inspect', '--format', PLAIN_SETTINGS, 'move-plain');
  const plainExposure = async host => { const [all, bindings] = (await run('exec', host, 'docker', 'inspect', '--format', PLAIN_EXPOSURE, 'move-plain')).split(' '); return { all: all === 'true', bindings: JSON.parse(bindings) ?? [] }; };
  const plainAliases = async host => JSON.parse(await run('exec', host, 'docker', 'inspect', '--format', '{{json (index .NetworkSettings.Networks "plain-net").Aliases}}', 'move-plain')) ?? [];
  const original = await plainSettings(source);
  sites.plain = randomUUID();
  db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(sites.plain, servers[0].id, 'move-plain', JSON.stringify({ ...config('move-cancel'), containers: ['move-plain'], domains: ['plain.example.invalid'], healthUrl: 'http://127.0.0.1:8099/' }), new Date().toISOString());
  const queuedPlain = enqueueBackup(sites.plain, 'qa'), plainJob = claimJob(); assert.equal(plainJob.id, queuedPlain.id); await executeJob(plainJob);
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id=?').get(plainJob.id).status, 'completed', db.prepare('SELECT error FROM jobs WHERE id=?').get(plainJob.id).error);
  const zip = join(directory, 'plain.zip');
  await exportBackupZip(db.prepare('SELECT * FROM backups WHERE job_id=?').get(plainJob.id), zip);
  await run('cp', zip, target + ':/plain.zip'); await rm(zip);
  assert.equal(await run('exec', target, 'python3', '-c', UNPACK_RUN_DEFINITION), 'unpacked');
  await run('exec', target, 'docker', 'load', '-i', '/plain/images.tar');
  const compose = (...args) => run('exec', target, 'docker', 'compose', '-p', 'plain-check', '-f', '/plain/compose.yaml', ...args);
  await compose('config', '--quiet');
  await compose('create');
  assert.equal(await plainSettings(target), original, 'compose.yaml recreates the same settings');
  assert.ok((await plainAliases(target)).includes('plain-alias'), 'compose.yaml keeps the network alias');
  assert.equal(await run('exec', target, 'docker', 'inspect', '--format', '{{.HostConfig.RestartPolicy.Name}} {{index .Config.Labels "docknest.original-image"}}', 'move-plain'), 'unless-stopped docknest-fixture:local');
  assert.ok(JSON.parse(await run('exec', target, 'docker', 'inspect', '--format', '{{json .Config.Env}}', 'move-plain')).includes(PLAIN_SECRET), 'the env file holds the value literally');
  assert.equal((await plainExposure(target)).bindings.length, 1, 'compose.yaml publishes the -P port');
  const helperFolder = join(directory, 'plain-helper'); writeHelperBundle(helperFolder);
  await run('cp', helperFolder, target + ':/plain-helper');
  assert.equal(await run('exec', target, 'python3', '-c', FIT_HOST_CHECK, await run('exec', target, 'docker', 'inspect', '--format', '{{.Image}}', 'move-plain')), 'fitted');
  assert.equal(await run('exec', target, 'python3', '-c', NESTED_CLEANUP_CHECK, await run('exec', target, 'docker', 'inspect', '--format', '{{.Image}}', 'move-plain')), 'kept');
  record('Remove old copy with data keeps a folder with a bind mount of the same filesystem inside and a volume with a tmpfs inside, with their files, and deletes the plain folder and volume');
  await run('exec', target, 'rm', '-rf', '/plain-helper'); await rm(helperFolder, { recursive: true });
  await compose('down', '--volumes');
  await run('exec', target, 'rm', '-rf', '/plain', '/plain.zip');
  record('A plain docker run app: its backup holds a Compose file that docker compose config accepts and that recreates hostname, TTY, memory, CPU, ulimits, log options, DNS, shm size, sysctls, stop timeout, network alias, -P, stdin, pids limit, restart policy and env values; fit_host caps CPU limits docker create would refuse and drops a missing sysctl');
  const plainMove = await moves.previewMove({ siteId: sites.plain, targetServerId: servers[1].id, options: { askBeforeSwitch: true } }, 'qa');
  assert.equal(plainMove.ok, true, plainMove.sentence);
  await moves.startMove(plainMove.id, { preflightHash: plainMove.preflightHash }, 'qa');
  await drive(plainMove.id, state => ['waiting', 'rolled_back', 'failed', 'recovery_required', 'cancelled'].includes(state));
  assert.equal(db.prepare('SELECT state FROM site_moves WHERE id=?').get(plainMove.id).state, 'waiting', moves.moveView(plainMove.id).statusLine);
  assert.equal(await plainSettings(target), original, 'the move copy keeps the same settings');
  const testExposure = await plainExposure(target);
  assert.equal(testExposure.all, false, 'a test copy never publishes on every interface');
  assert.deepEqual(testExposure.bindings.map(binding => binding.HostIp), ['127.0.0.1'], 'the -P port of a test copy is on loopback');
  assert.ok((await plainAliases(target)).includes('plain-alias'), 'the move copy keeps the network alias');
  moves.cancelMove(plainMove.id, 'qa');
  await drive(plainMove.id, state => ['cancelled', 'rolled_back', 'recovery_required'].includes(state));
  assert.equal(db.prepare('SELECT state FROM site_moves WHERE id=?').get(plainMove.id).state, 'cancelled');
  await run('exec', source, 'docker', 'rm', '-f', 'move-plain').catch(() => {});
  record('Site move, plain docker run app: the copy on the new server keeps hostname, TTY, memory, CPU, ulimits, log options, DNS, shm size, sysctls, stop timeout, stdin, pids limit and network alias (docker inspect matches the original), and its -P port is loopback-only');
}
