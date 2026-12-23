import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMove, cpuFit, planPorts, maskValue, estimateDowntime, describeDuration, preflightHash, PORT_SEARCH_RANGE } from '../src/moves/preflight.js';

const GiB = 1024 ** 3;
function facts(change = f => f) {
  const base = {
    site: { id: 'site', name: 'Shop', kind: 'compose', domains: ['shop.example.com'], containerCount: 2, architecture: 'x86_64', packageBytes: 2 * GiB,
      ports: [{ hostIp: '127.0.0.1', hostPort: 8082, containerPort: 80 }], bindPaths: ['/srv/shop/data'], names: { containers: ['shop-web'] },
      nginxDirectives: [], maintenanceReady: true, env: [], timings: { backupSeconds: 20, restoreSeconds: 15 } },
    source: { id: 'old', name: 'old-srv', addresses: ['203.0.113.7'], ownership: { engine: { mode: 'none' }, modes: { checked: true, scanned: 3, truncated: false, unreadable: 0, xattrChecked: true, findings: [] } } },
    target: { id: 'new', name: 'new-srv', reachable: true, hostKeyOk: true, uid: 0, architecture: 'x86_64', dockerVersion: '28.1.1', composeVersion: '2.29.1',
      freeBytes: 100 * GiB, totalBytes: 200 * GiB, usedPorts: [22, 80, 443], reservedPorts: [], existingPaths: [], conflicts: {},
      nginx: { installed: true, configOk: true, serverNames: ['other.example.com'] }, webPortOwner: 'nginx', certbot: { installed: true, account: true }, stagingWritable: true, addresses: ['198.51.100.9'],
      ownership: { engine: { mode: 'none' }, filesystem: { mounts: [{ mount: '/', filesystem: 'ext4', readOnly: false, noexec: false, nosuid: false, rootSquash: false, sample: '/srv/shop/data' }], features: { setid: true, xattr: true } } } },
    state: {}, backupStorage: { freeBytes: 50 * GiB },
    dns: { mode: 'cloudflare', records: [{ type: 'A', name: 'shop.example.com', value: '203.0.113.7' }] },
  };
  const copy = structuredClone(base); change(copy); return copy;
}
const only = (result, id) => result.details.checks.filter(item => item.id === id);
const statuses = result => Object.fromEntries(result.details.checks.map(item => [item.id, item.status]));

test('a healthy site gets one plain ready sentence with the honest downtime', () => {
  const result = evaluateMove(facts());
  assert.equal(result.verdict, 'ready'); assert.equal(result.canStart, true);
  assert.equal(result.sentence, 'Shop is ready to move to new-srv. It stays online while the copy is tested; expected downtime is about 40 seconds.');
  assert.deepEqual(result.details.portMap, [{ hostIp: '127.0.0.1', protocol: 'tcp', containerPort: 80, from: 8082, to: 8082 }]);
  assert.equal(result.details.blockers, 0); assert.equal(result.details.warnings, 0);
});

test('manual DNS says the downtime lasts until the DNS change is live', () => {
  const result = evaluateMove(facts(f => { f.dns.mode = 'manual'; }));
  assert.match(result.sentence, /about 40 seconds, then until your DNS change is live\.$/);
});

test('blocked moves lead with one plain sentence naming the first reason', () => {
  const cases = [
    [f => { f.target.id = 'old'; }, 'This app is already on new-srv.'],
    [f => { f.target.reachable = false; }, 'DockNest cannot connect to new-srv. Test it on the Servers page.'],
    [f => { f.target.hostKeyOk = false; }, 'DockNest cannot connect to new-srv. Test it on the Servers page.'],
    [f => { f.state.busy = true; }, 'Shop is busy with another job. Try again when it finishes.'],
    [f => { f.state.maintenanceOn = true; }, 'Turn maintenance off before moving this app.'],
    [f => { f.state.busy = true; f.state.recovery = 'Shop needs recovery.'; }, 'Shop needs recovery.'],
    [f => { f.state.deploymentHold = true; }, 'Shop is busy with another job. Try again when it finishes.'],
    [f => { f.target.uid = 1000; }, 'DockNest must sign in to new-srv as root.'],
    [f => { f.target.stagingWritable = false; }, 'DockNest cannot save files on new-srv. Its disk may be full.'],
    [f => { f.target.freeBytes = 5 * GiB; }, 'Not enough space on new-srv: needs about 7.5 GB, has 5.4 GB free.'],
    [f => { f.backupStorage.freeBytes = GiB / 2; }, 'Your backup storage is almost full. Free some space first.'],
    [f => { f.target.architecture = 'aarch64'; }, 'new-srv has a different processor type (aarch64) than Shop (x86_64).'],
    [f => { f.target.dockerVersion = '27.5.1'; }, 'Docker on new-srv is too old. Update it to version 28 or newer.'],
    [f => { f.target.dockerVersion = null; }, 'new-srv needs Docker. Install it, then try again.'],
    [f => { f.target.composeVersion = null; }, 'new-srv needs Docker Compose 2. Install it, then try again.'],
    [f => { f.target.composeVersion = '1.29.2'; }, 'new-srv needs Docker Compose 2. Install it, then try again.'],
    [f => { f.target.existingPaths = [{ path: '/srv/shop/data', empty: false }]; }, 'new-srv already has a folder /srv/shop/data. DockNest never overwrites folders.'],
    [f => { f.target.existingPaths = [{ path: '/srv/shop/data', empty: true }]; f.target.folderUsers = [{ container: 'filebrowser', folder: '/srv/shop/data' }]; }, 'Container filebrowser on new-srv uses the folder /srv/shop/data of Shop. Stop it and move it off that folder, then check again.'],
    [f => { f.target.unreadableContainers = ['odd']; }, 'DockNest could not read container odd on new-srv, so it cannot tell which folders it uses. Check that container there, then check again.'],
    [f => { f.target.conflicts = { volumes: ['shop_db'] }; }, 'new-srv already has a volume called shop_db. DockNest never replaces it.'],
    [f => { f.target.maintenanceFlag = '/var/lib/docknest/maintenance/x/enabled'; }, 'The maintenance page of Shop is still turned on at new-srv. Delete the file /var/lib/docknest/maintenance/x/enabled there, then check again.'],
    [f => { f.target.nginx = { installed: false }; }, 'new-srv needs nginx. Install it, then try again.'],
    [f => { f.target.nginx.configOk = false; }, 'nginx on new-srv has a setup error. Fix it, then try again.'],
    [f => { f.target.nginx.serverNames = ['SHOP.example.com']; }, 'new-srv already serves shop.example.com.'],
    [f => { f.target.webPortOwner = 'other'; }, 'Another program uses port 80 on new-srv.'],
    [f => { f.target.usedPorts = Array.from({ length: PORT_SEARCH_RANGE + 1 }, (_, index) => 8082 + index); }, 'new-srv has no free port for this app (tried 8082 and the next 100).'],
    [f => { f.dns.records = [{ type: 'CNAME', name: 'shop.example.com', value: 'shop.host.example.net' }]; }, 'shop.example.com is a CNAME record, so DockNest cannot switch it for you. Choose "I\'ll change DNS myself".'],
    [f => { f.dns.records.push({ type: 'A', name: 'shop.example.com', value: '203.0.113.8' }); }, 'shop.example.com has 2 A records, so DockNest cannot switch it for you. Choose "I\'ll change DNS myself".'],
  ];
  for (const [change, sentence] of cases) {
    const result = evaluateMove(facts(change));
    assert.equal(result.verdict, 'blocked', sentence); assert.equal(result.canStart, false);
    assert.equal(result.sentence, sentence);
  }
});

test('an unreachable target skips host checks it could not have run', () => {
  const result = evaluateMove(facts(f => { f.target.reachable = false; f.target.uid = undefined; f.target.nginx = undefined; }));
  assert.deepEqual(result.details.checks.filter(item => item.status === 'block').map(item => item.id), ['eligibility']);
});

test('warnings proceed and stay under Advanced details', () => {
  const result = evaluateMove(facts(f => {
    f.target.usedPorts.push(8082);
    f.target.composeVersion = '2.20.0';
    f.target.freeBytes = 35 * GiB; f.target.totalBytes = 200 * GiB;
    f.target.certbot = { installed: false };
    f.site.maintenanceReady = false;
    f.site.nginxDirectives = ['client_max_body_size', 'location', 'client_max_body_size'];
    f.dns.records.push({ type: 'AAAA', name: 'shop.example.com', value: '2001:db8::7' });
  }));
  assert.equal(result.verdict, 'ready-with-notes'); assert.equal(result.canStart, true);
  assert.match(result.sentence, /^Shop is ready to move to new-srv\./);
  const text = id => only(result, id).map(item => item.text);
  assert.deepEqual(text('port'), ['Port 8082 is already used on new-srv. The app will listen on 8083 instead. Its own settings stay the same.']);
  assert.equal(only(result, 'port')[0].automatic, true);
  assert.deepEqual(result.details.portMap, [{ hostIp: '127.0.0.1', protocol: 'tcp', containerPort: 80, from: 8082, to: 8083 }]);
  assert.match(text('compose')[0], /older than 2\.24/);
  assert.deepEqual(text('disk'), ['new-srv will be more than 85% full after the move.']);
  assert.deepEqual(text('tls'), ['No certificate tool is set up on new-srv. The site will use HTTP until you issue a certificate for shop.example.com.']);
  assert.deepEqual(text('maintenance'), ['No maintenance page is set up for Shop; visitors will see an error during the final sync.']);
  assert.ok(text('nginx').includes('These nginx settings will not be copied: client_max_body_size, location.'));
  assert.ok(text('dns').some(line => /DockNest changes only the IPv4 record/.test(line)));
});

test('DNS that does not point at the source, or does not resolve, is a warning', () => {
  assert.match(only(evaluateMove(facts(f => { f.dns.records[0].value = '192.0.2.1'; })), 'dns')[0].text, /does not currently point to old-srv/);
  const none = evaluateMove(facts(f => { f.dns = { mode: 'manual', records: [] }; }));
  assert.equal(statuses(none).dns, 'warn'); assert.match(only(none, 'dns')[0].text, /does not resolve yet/);
  const proxied = evaluateMove(facts(f => { f.dns.records[0].proxied = true; f.target.certbot = { installed: false }; }));
  assert.equal(only(proxied, 'tls').length, 0, 'Cloudflare-proxied records get TLS at Cloudflare');
  assert.equal(evaluateMove(facts(f => { f.dns.mode = 'manual'; f.dns.records = [{ type: 'CNAME', name: 'shop.example.com', value: 'x.example.net' }]; })).canStart, true, 'manual DNS works with a CNAME');
});

test('env findings are warnings with masked values only, and rewrite is opt-in per key', () => {
  const env = [
    { key: 'DATABASE_URL', where: '.env', kind: 'host', masked: 'postgres://shop:hunter2@203.0.113.7:5432/shop?sslmode=require' },
    { key: 'REDIS_HOST', where: 'compose.yaml', kind: 'ip', masked: '203.0.113.7' },
  ];
  const result = evaluateMove(facts(f => { f.site.env = env; }), { envRewrite: ['REDIS_HOST'] });
  assert.equal(result.canStart, true);
  assert.deepEqual(result.details.env, [
    { key: 'DATABASE_URL', where: '.env', kind: 'host', masked: 'postgres://203.0.113.7:5432', rewrite: false },
    { key: 'REDIS_HOST', where: 'compose.yaml', kind: 'ip', masked: '203.0.113.7', rewrite: true },
  ]);
  const text = only(result, 'env').map(item => item.text);
  assert.match(text[0], /Turn on rewrite under Advanced settings/); assert.match(text[1], /on the new copy only/);
  const serialized = JSON.stringify(result);
  for (const secret of ['hunter2', 'shop:', 'sslmode']) assert.ok(!serialized.includes(secret), secret + ' must never reach preflight output');
});

test('maskValue keeps scheme, host and port only', () => {
  assert.equal(maskValue('https://user:pa@ss@api.example.com:8443/v1?token=x#frag'), 'https://api.example.com:8443');
  assert.equal(maskValue('mysql://root:secret@10.0.0.5/app'), 'mysql://10.0.0.5');
  assert.equal(maskValue('user:secret@db.internal:5432'), 'db.internal:5432');
  assert.equal(maskValue('203.0.113.7:6379'), '203.0.113.7:6379');
  assert.equal(maskValue(''), '');
  assert.equal(maskValue(undefined), '');
});

test('planPorts remaps only conflicts, keeps host IPs, honours reservations and never reuses a port', () => {
  const bindings = [{ hostIp: '127.0.0.1', hostPort: 8080, containerPort: 80 }, { hostPort: 8081, containerPort: 81 }, { hostIp: '0.0.0.0', hostPort: 9000, containerPort: 9000, protocol: 'udp' }];
  const { map, exhausted } = planPorts(bindings, [8080, 8082, 9000]);
  assert.deepEqual(exhausted, []);
  assert.deepEqual(map, [
    { hostIp: '127.0.0.1', protocol: 'tcp', containerPort: 80, from: 8080, to: 8081 },
    { hostIp: '0.0.0.0', protocol: 'tcp', containerPort: 81, from: 8081, to: 8083 },
    { hostIp: '0.0.0.0', protocol: 'udp', containerPort: 9000, from: 9000, to: 9001 },
  ]);
  assert.equal(new Set(map.map(item => item.to)).size, map.length);
  assert.deepEqual(planPorts([...bindings].reverse(), [8080, 8082, 9000]).map, map);
  assert.deepEqual(planPorts([{ hostPort: 65535, containerPort: 1 }], [65535]).exhausted.length, 1, 'never past 65535');
  assert.deepEqual(planPorts([], [1, 2]), { map: [], exhausted: [] });
});

test('nginx without a conf.d include, a stopped nginx and non-bridge networks are refused with a reason', () => {
  assert.match(evaluateMove(facts(f => { f.target.nginx.confDir = null; })).sentence, /does not include a conf\.d folder/);
  assert.match(evaluateMove(facts(f => { f.target.nginx.running = false; })).sentence, /is stopped. Start it/);
  assert.match(evaluateMove(facts(f => { f.site.networks = [{ name: 'mesh', driver: 'overlay' }]; })).sentence, /overlay driver/);
  assert.equal(evaluateMove(facts(f => { f.site.networks = [{ name: 'shop_default', driver: 'bridge' }]; })).canStart, true);
});

test('static sites skip Docker and Compose checks', () => {
  const result = evaluateMove(facts(f => { f.site.kind = 'static'; f.site.ports = []; f.target.dockerVersion = null; f.target.composeVersion = null; f.target.architecture = 'aarch64'; }));
  assert.equal(result.canStart, true);
  assert.equal(only(result, 'docker').length, 0); assert.equal(only(result, 'compose').length, 0);
});

test('downtime estimate is honest and explained', () => {
  assert.equal(estimateDowntime(facts()), 35);
  assert.equal(estimateDowntime(facts(f => { f.target.transferBytesPerSecond = 100 * 1024 * 1024; })), 56);
  assert.equal(estimateDowntime(facts(f => { f.site.timings = {}; })), null);
  const unknown = evaluateMove(facts(f => { f.site.timings = undefined; }));
  assert.equal(unknown.canStart, true); assert.match(only(unknown, 'downtime')[0].text, /cannot estimate the downtime yet/);
  assert.equal(unknown.sentence, 'Shop is ready to move to new-srv. It stays online while the copy is tested.');
  const long = evaluateMove(facts(f => { f.site.timings = { backupSeconds: 1500, restoreSeconds: 900 }; }));
  assert.equal(long.canStart, true); assert.equal(long.needsMoveAnyway, true);
  assert.equal(only(long, 'downtime')[0].status, 'warn'); assert.match(only(long, 'downtime')[0].text, /Move anyway/);
  assert.equal(evaluateMove(facts()).needsMoveAnyway, false);
  assert.equal(describeDuration(12), 'about 10 seconds'); assert.equal(describeDuration(240), 'about 4 minutes'); assert.equal(describeDuration(7200), 'about 2 hours');
});

test('preflightHash ignores volatile facts but changes with the port plan, blockers, Move anyway and rewrites', () => {
  const hash = preflightHash(evaluateMove(facts()), { dnsMode: 'manual' });
  const volatile = evaluateMove(facts(f => {
    f.target.freeBytes = 99 * GiB; f.target.usedPorts = [443, 80, 22, 9999]; f.dns.records = []; f.target.certbot = { installed: false };
    f.site.timings = { backupSeconds: 31, restoreSeconds: 12 }; f.site.nginxDirectives = ['gzip'];
  }));
  assert.equal(preflightHash(volatile, { dnsMode: 'manual' }), hash, 'free space, DNS answers, notes and downtime wording are not decisions');
  assert.notEqual(preflightHash(evaluateMove(facts(f => { f.target.usedPorts.push(8082); })), { dnsMode: 'manual' }), hash, 'a port now in use changes the plan');
  assert.notEqual(preflightHash(evaluateMove(facts(f => { f.target.freeBytes = GiB; })), { dnsMode: 'manual' }), hash, 'a disk now too small blocks');
  assert.notEqual(preflightHash(evaluateMove(facts(f => { f.site.timings = { backupSeconds: 2000 }; })), { dnsMode: 'manual' }), hash, 'Move anyway becomes necessary');
  const env = f => { f.site.env = [{ key: 'API_URL', where: 'container web', kind: 'ip', masked: 'http://203.0.113.7' }]; };
  assert.notEqual(preflightHash(evaluateMove(facts(env), { envRewrite: ['API_URL'] }), { dnsMode: 'manual' }), preflightHash(evaluateMove(facts(env)), { dnsMode: 'manual' }));
});

test('preflightHash binds the reviewed checks, port map and options', () => {
  const base = evaluateMove(facts()), hash = preflightHash(base, { dnsMode: 'cloudflare' });
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(preflightHash(evaluateMove(facts()), { dnsMode: 'cloudflare' }), hash, 'deterministic');
  assert.notEqual(preflightHash(base, { dnsMode: 'manual' }), hash);
  assert.notEqual(preflightHash(evaluateMove(facts(f => { f.target.usedPorts.push(8082); })), { dnsMode: 'cloudflare' }), hash);
});

test('security settings: a copy keeps them, so unreproducible settings and missing AppArmor profiles block', () => {
  const kept = evaluateMove(facts(f => { f.site.hardening = { hardened: true, problems: [], apparmor: [] }; }));
  assert.equal(kept.canStart, true); assert.deepEqual(only(kept, 'security').map(item => item.status), ['ok']);
  assert.deepEqual(only(evaluateMove(facts()), 'security'), [], 'a site without hardening gets no line');
  const refused = evaluateMove(facts(f => { f.site.hardening = { hardened: true, problems: ['Container web uses the security option systempaths, which DockNest cannot copy safely. Remove it, or restore this app by hand.'], apparmor: [] }; }));
  assert.equal(refused.canStart, false); assert.match(refused.sentence, /security option systempaths/);
  const profile = change => evaluateMove(facts(f => { f.site.hardening = { hardened: true, problems: [], apparmor: ['site-profile'] }; change(f); }));
  assert.equal(profile(f => { f.target.apparmorLoaded = ['site-profile']; }).canStart, true);
  assert.equal(profile(f => { f.target.apparmorLoaded = []; }).sentence, 'Shop uses the AppArmor profile site-profile, which is not loaded on new-srv. Load it there, then check again.');
  assert.match(profile(() => {}).sentence, /could not check AppArmor on new-srv/, 'an older target helper is never assumed to have it');
  const seccomp = change => evaluateMove(facts(f => { f.site.hardening = { hardened: true, problems: [], apparmor: [], seccomp: ['/etc/docker/web.json'] }; change(f); }));
  assert.equal(seccomp(f => { f.target.seccompPresent = ['/etc/docker/web.json']; }).canStart, true);
  assert.equal(seccomp(f => { f.target.seccompPresent = []; }).sentence, 'Shop uses the seccomp profile /etc/docker/web.json, which is not on new-srv. Copy the file to the same path there, then check again.');
  assert.match(seccomp(() => {}).sentence, /could not check seccomp profiles on new-srv/, 'an older target helper is never assumed to have it');
  const host = change => only(evaluateMove(facts(f => { f.site.hardening = { hardened: false, problems: [], apparmor: [], hostAppArmor: ['docker-default'] }; change(f); })), 'security');
  assert.deepEqual(host(f => { f.target.apparmorEnabled = false; }).map(item => [item.status, item.text]), [['info', 'Shop runs under the docker-default AppArmor profile on old-srv by default. new-srv has no AppArmor, so the copy runs without it.']]);
  assert.deepEqual(host(f => { f.target.apparmorEnabled = true; }), []); assert.deepEqual(host(() => {}), [], 'unknown is not claimed');
  assert.equal(evaluateMove(facts(f => { f.site.hardening = { hardened: false, problems: [], apparmor: [], hostAppArmor: ['docker-default'] }; f.target.apparmorEnabled = false; })).verdict, 'ready', 'a note, not a warning');
  assert.deepEqual(only(evaluateMove(facts(f => { f.site.kind = 'static'; f.site.hardening = { hardened: true, problems: ['x'], apparmor: [] }; })), 'security'), []);
});

test('configuration files outside the folders a move may create are a note to put back by hand, never a blocker', () => {
  const result = evaluateMove(facts(f => { f.site.handPlaced = ['/etc/cron.d/shop']; }));
  assert.equal(result.verdict, 'ready-with-notes'); assert.equal(result.canStart, true);
  assert.deepEqual(only(result, 'paths').map(item => [item.status, item.title, item.text]), [['warn', 'Put back by hand', 'Put back by hand: /etc/cron.d/shop. DockNest does not write there during a move; copy it from the backup to the same path on new-srv.']]);
  assert.equal(evaluateMove(facts()).verdict, 'ready', 'a site without such files is unchanged');
});

test('settings a plain container copy cannot recreate are named warnings, never a refusal, and do not change what was reviewed', () => {
  const unsupported = [{ container: 'shop-gpu', settings: ['GPUs and other device requests', 'the gelf log driver'] }];
  const result = evaluateMove(facts(f => { f.site.kind = 'container'; f.site.unsupported = unsupported; }));
  assert.equal(result.canStart, true); assert.equal(result.verdict, 'ready-with-notes');
  assert.deepEqual(only(result, 'settings').map(item => [item.status, item.text]), [['warn', 'shop-gpu uses GPUs and other device requests, the gelf log driver, which DockNest does not recreate on new-srv.']]);
  assert.equal(preflightHash(result), preflightHash(evaluateMove(facts(f => { f.site.kind = 'container'; }))));
  assert.deepEqual(only(evaluateMove(facts(f => { f.site.kind = 'static'; f.site.unsupported = unsupported; })), 'settings'), []);
});

test('a mount a copy cannot read blocks the move; CPU limits the new server must fit are named without changing what was reviewed', () => {
  const blocked = evaluateMove(facts(f => { f.site.kind = 'container'; f.site.unreadableMounts = ['shop-db']; }));
  assert.equal(blocked.canStart, false);
  assert.equal(blocked.sentence, 'shop-db has a mount without a source or target, which DockNest cannot recreate. Move this app by hand.');
  const cpu = f => { f.site.kind = 'container'; f.site.cpuLimits = [{ container: 'shop-web', cpus: '8', cpuset: '0-7' }, { container: 'shop-db', cpus: '1.5', cpuset: null }]; f.target.cpuCount = 4; };
  const result = evaluateMove(facts(cpu));
  assert.equal(result.canStart, true);
  assert.deepEqual(only(result, 'settings').map(item => [item.status, item.text]), [
    ['warn', 'shop-web may use 8 CPUs, but new-srv has 4. The copy may use 4.'],
    ['warn', 'shop-web runs on CPUs 0-7, which new-srv does not have. The copy may run on any CPU.']]);
  assert.equal(preflightHash(result), preflightHash(evaluateMove(facts(f => { cpu(f); f.target.cpuCount = 16; }))));
  assert.deepEqual(cpuFit('2', '0-2', 2), { cpus: '2', cpuset: null }); assert.deepEqual(cpuFit('2', '0-1', 2), { cpus: '2', cpuset: '0-1' });
  assert.deepEqual(cpuFit(null, null, 1), { cpus: null, cpuset: null });
});

const own = result => result.details.checks.filter(item => ['owner-map', 'file-mode', 'target-filesystem'].includes(item.id));
test('a normal pair of servers shows no ownership notes and stays ready', () => {
  const result = evaluateMove(facts());
  assert.deepEqual(own(result), []); assert.equal(result.verdict, 'ready');
});
test('owner-map warns when either Docker remaps user IDs, and never blocks', () => {
  for (const [from, to] of [['none', 'userns'], ['rootless', 'none'], ['userns', 'userns']]) {
    const result = evaluateMove(facts(f => { f.source.ownership.engine.mode = from; f.target.ownership.engine.mode = to; }));
    assert.deepEqual(own(result).map(item => [item.id, item.status]), [['owner-map', 'warn']]); assert.equal(result.canStart, true);
  }
});
test('file-mode names the path when the target file system drops special permissions', () => {
  const result = evaluateMove(facts(f => { f.source.ownership.modes.findings = [{ path: '/srv/shop/data/bin/tool', modes: ['setid'] }, { path: '/srv/shop/data/a', modes: ['xattr'] }]; f.target.ownership.filesystem.features = { setid: false, xattr: true }; }));
  assert.deepEqual(own(result).map(item => [item.id, item.status]), [['file-mode', 'warn']]);
  assert.match(own(result)[0].text, /^\/srv\/shop\/data\/bin\/tool use special permissions/); assert.equal(result.canStart, true);
  const kept = evaluateMove(facts(f => { f.source.ownership.modes.findings = [{ path: '/srv/shop/data/bin/tool', modes: ['setid'] }]; }));
  assert.deepEqual(own(kept), [], 'a file system that keeps them has nothing to say');
});
test('target-filesystem blocks read-only, noexec, nosuid and root squash mounts', () => {
  for (const [key, value, words] of [['readOnly', true, /read-only/], ['noexec', true, /noexec/], ['nosuid', true, /nosuid/], ['rootSquash', true, /root squash/]]) {
    const result = evaluateMove(facts(f => { f.target.ownership.filesystem.mounts[0][key] = value; }));
    assert.deepEqual(own(result).map(item => [item.id, item.status]), [['target-filesystem', 'block']]); assert.match(own(result)[0].text, words); assert.equal(result.canStart, false);
  }
});
test('a probe that could not run blocks as "could not be checked", never passes', () => {
  const cases = [
    [f => { delete f.source.ownership; }, ['owner-map', 'file-mode']],
    [f => { delete f.target.ownership; }, ['owner-map', 'target-filesystem']],
    [f => { f.source.ownership.modes = { checked: false, error: 'scan' }; }, ['file-mode']],
    [f => { f.target.ownership.engine.mode = null; }, ['owner-map']],
    [f => { f.target.ownership.filesystem = { error: 'probe' }; }, ['target-filesystem']],
    [f => { f.target.ownership.filesystem.mounts[0].rootSquash = null; }, ['target-filesystem']],
    [f => { f.source.ownership.modes.findings = [{ path: '/x', modes: ['setid'] }]; f.target.ownership.filesystem.features = null; }, ['file-mode']],
  ];
  for (const [change, ids] of cases) {
    const result = evaluateMove(facts(change));
    assert.deepEqual(own(result).map(item => item.id).sort(), ids.sort()); assert.ok(own(result).every(item => item.status === 'block' && /could not check/.test(item.text)));
    assert.equal(result.canStart, false);
  }
});
test('owner decision: findings are warnings that need "I checked these"; a failed or missing probe blocks and is not an acknowledgement case', () => {
  assert.equal(evaluateMove(facts()).needsOwnershipCheck, false, 'nothing found, nothing to tick');
  const remapped = evaluateMove(facts(f => { f.target.ownership.engine.mode = 'userns'; }));
  assert.equal(remapped.canStart, true); assert.equal(remapped.needsOwnershipCheck, true);
  assert.ok(own(remapped).every(item => item.status === 'warn' && item.requiresAcknowledgement === true));
  const lost = evaluateMove(facts(f => { f.source.ownership.modes.findings = [{ path: '/srv/shop/data/bin/tool', modes: ['setid'] }]; f.target.ownership.filesystem.features = { setid: false, xattr: true }; }));
  assert.equal(lost.canStart, true); assert.equal(lost.needsOwnershipCheck, true);
  const partial = evaluateMove(facts(f => { f.source.ownership.modes.truncated = true; f.source.ownership.modes.scanned = 20000; }));
  assert.equal(partial.needsOwnershipCheck, true);
  const failed = evaluateMove(facts(f => { delete f.source.ownership; }));
  assert.equal(failed.canStart, false); assert.equal(failed.needsOwnershipCheck, false, 'a missing probe blocks; a tick cannot override it');
  assert.notEqual(preflightHash(remapped), preflightHash(evaluateMove(facts())), 'the acknowledgement need is part of what was reviewed');
  const both = evaluateMove(facts(f => { f.target.ownership.engine.mode = 'userns'; f.source.ownership.modes.truncated = true; f.source.ownership.modes.scanned = 20000; }));
  assert.equal(both.needsOwnershipCheck, true);
  assert.notEqual(preflightHash(both), preflightHash(remapped), 'an extra note needs a fresh review');
  const otherPath = evaluateMove(facts(f => { f.source.ownership.modes.findings = [{ path: '/srv/shop/data/bin/other', modes: ['setid'] }]; f.target.ownership.filesystem.features = { setid: false, xattr: true }; }));
  assert.notEqual(preflightHash(otherPath), preflightHash(lost), 'a note about another path needs a fresh review');
});
test('a partly scanned folder is a warning that says so', () => {
  const result = evaluateMove(facts(f => { f.source.ownership.modes.truncated = true; f.source.ownership.modes.scanned = 20000; }));
  assert.deepEqual(own(result).map(item => [item.id, item.status]), [['file-mode', 'warn']]); assert.match(own(result)[0].text, /first 20000 files/);
});

test('an app that mounts the container engine socket is checked on the new server before the move starts', () => {
  const socket = [{ container: 'shop-web', source: '/var/run/docker.sock', destination: '/var/run/docker.sock', readOnly: false }];
  assert.equal(only(evaluateMove(facts(f => { f.site.runtimeSockets = socket; f.target.socketProblems = []; })), 'runtime-socket').length, 0);
  const missing = evaluateMove(facts(f => { f.site.runtimeSockets = socket; f.target.socketProblems = [{ source: '/var/run/docker.sock', problem: 'This app mounts the container engine socket /var/run/docker.sock, which this server does not have. Start the container engine on this server, or move this app by hand.' }]; }));
  assert.equal(missing.verdict, 'blocked');
  assert.deepEqual(only(missing, 'runtime-socket').map(item => [item.status, item.text]), [['block', 'Shop mounts the container engine socket /var/run/docker.sock, which new-srv cannot provide for it. Start the container engine on new-srv, or move this app by hand.']]);
  const older = evaluateMove(facts(f => { f.site.runtimeSockets = socket; }));
  assert.deepEqual(only(older, 'runtime-socket').map(item => item.status), ['block'], 'a target helper that cannot check the socket blocks the move');
  assert.equal(only(evaluateMove(facts()), 'runtime-socket').length, 0);
});
