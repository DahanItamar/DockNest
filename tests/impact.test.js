import { listenAllowed } from './listen-allowed.js';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CronExpressionParser } from 'cron-parser';

const root = await mkdtemp(join(tmpdir(), 'docknest-impact-'));
Object.assign(process.env, { DATA_DIR: root, BACKUP_DIR: join(root, 'backups'), MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'local', SECURE_COOKIES: 'false', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { app } = await import('../src/server.js');
const { db, id } = await import('../src/db.js');
const { digest } = await import('../src/crypto.js');
const { PACKAGE_CHECK_METHOD } = await import('../src/migrations.js');
const { recordVerification } = await import('../src/recovery-evidence.js');
const { hostResolver } = await import('../src/domains/check.js');
const { folderReads } = await import('../src/storage/folder.js');
const { impactLimits } = await import('../src/impact/places.js');
impactLimits.keepMs = 0;
const { serverImpact, storageImpact } = await import('../src/impact/report.js');
const { restoreOrder } = await import('../src/impact/order.js');
const { RESTORE_REFUSALS } = await import('../src/restore-outcome.js');
const { setProxyRanges } = await import('../src/moves/dns.js');
const { recordTest, startTest } = await import('../src/storage/test-result.js');
const { recordDiscoveredLinks } = await import('../src/server-links.js');
const { recordDockLocation, dockLocation, forgetDockLocation } = await import('../src/dock-location.js');
const { discover, transport, enqueueBackup, claimJob, executeJob } = await import('../src/engine.js');
const { jobClaimable } = await import('../src/job-claim.js');
const listener = await listenAllowed(app), base = `http://127.0.0.1:${listener.address().port}/api`;
after(async () => { listener.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const HOUR = 3600_000, DISK = 0xef53, NFS = 0x6969, DOCK = 'abcdef012345';
const ago = hours => new Date(Date.now() - hours * HOUR).toISOString();
let names = {}, folderTypes = {};
hostResolver.lookup = async host => { if (names[host] === undefined) throw new Error('not found'); return names[host]; };
folderReads.statfs = async folder => { const [, type] = Object.entries(folderTypes).find(([key]) => folder.includes(key)) ?? [folder, DISK]; if (type === null) throw new Error('unreadable'); return { type }; };
os.hostname = () => DOCK;

const TABLES = ['site_launches', 'site_edit_steps', 'site_edits', 'restore_test_steps', 'restore_tests', 'app_keys', 'emergency_keys', 'site_move_steps', 'site_moves', 'backup_copies', 'backup_main_removed', 'storage_limit_operations', 'retention_operations', 'backup_verification_history', 'backup_verifications', 'backup_chain_links', 'backups', 'jobs', 'policies', 'site_storage', 'site_storage_copies', 'site_archives', 'sites', 'server_app_links', 'kit_checks', 'manager_backup_copies', 'manager_backups', 'storage_target_settings', 'storage_targets', 'servers', 'settings', 'rate_limits'];
for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()) db.exec(`DROP TRIGGER "${name}"`);
beforeEach(() => { db.exec('PRAGMA foreign_keys=OFF'); for (const table of TABLES) db.exec(`DELETE FROM ${table}`); db.exec('PRAGMA foreign_keys=ON'); names = {}; folderTypes = {}; });

let keys = 0;
const hostKey = () => String(++keys).padStart(64, '0');
function addServer(name, host, { addresses = [host], scan = {}, key = hostKey() } = {}) {
  const serverId = id();
  db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at,status) VALUES(?,?,?,22,'root','synthetic',?,?,'connected')").run(serverId, name, host, key, ago(900));
  if (addresses) db.prepare('INSERT INTO settings VALUES(?,?)').run('domain_routes:' + serverId, JSON.stringify({ format: 1, addresses, routes: [], notUnderstood: [], proxies: [], containers: [], incomplete: false, ...scan }));
  return serverId;
}
function addTarget(name, { host = 'x', type = 'password', settings = null, key = hostKey(), status = 'connected', path = '/' + name.replaceAll(' ', '') } = {}) {
  const targetId = id();
  db.prepare("INSERT INTO storage_targets(id,name,host,port,username,host_key,auth_type,credential,root,capacity_bytes,status,created_at) VALUES(?,?,?,22,'u',?,?,'synthetic',?,0,?,?)").run(targetId, name, host, key, type, path, status, ago(900));
  if (settings) db.prepare('INSERT INTO storage_target_settings VALUES(?,?,?)').run(targetId, type, JSON.stringify(settings));
  return targetId;
}
const addS3 = (name, endpoint, extra) => addTarget(name, { type: 's3-access-key', settings: { endpoint, bucket: name.toLowerCase() }, ...extra });
const addDrive = (name, settings, extra) => addTarget(name, { type: 'rclone', settings, ...extra });
const addFolder = (name, path) => addTarget(name, { type: 'local', settings: { path } });
const aws = 'https://s3.eu-central-1.amazonaws.com';
function addSite(name, serverId, { config = {}, tested = 'passed', schedule = null } = {}) {
  const siteId = id();
  db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ containers: [name], ...config }), ago(900));
  if (tested) addTest(siteId, serverId, tested, 48);
  if (schedule) db.prepare('INSERT INTO policies(site_id,enabled,schedule,timezone,retention) VALUES(?,?,?,?,7)').run(siteId, schedule.enabled ?? 1, schedule.cron, schedule.zone ?? 'UTC');
  return siteId;
}
function addTest(siteId, serverId, result, hours) {
  db.prepare("INSERT INTO restore_tests(id,site_id,backup_captured_at,server_id,trigger,result,limits,created_by,created_at,finished_at) VALUES(?,?,?,?,'manual',?,'{}','fixture',?,?)").run(id(), siteId, ago(hours), serverId, result, ago(hours), ago(hours));
}
function addBackup(siteId, target, hours, { verified = 1, copies = [], chain = null, manifest } = {}) {
  const jobId = id(), backupId = id(), checksum = randomBytes(32).toString('hex'), path = target === 'env' ? join(root, 'backups', backupId + '.enc') : `sftp:${target}:/b/${backupId}.enc`;
  const link = chain && { id: chain.id, position: chain.parent ? chain.parent.position + 1 : 0, parentBackupId: chain.parent?.id ?? null, parentSha256: chain.parent?.checksum ?? null };
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','done',?)").run(jobId, siteId, ago(hours));
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,?,?)').run(backupId, siteId, jobId, ago(hours), path, checksum, JSON.stringify({ automaticRestore: 'accepted', ...(manifest ?? (link ? { backupKind: chain.parent ? 'incremental' : 'full', chain: link } : {})) }), verified, ago(hours));
  if (link) db.prepare('INSERT INTO backup_chain_links VALUES(?,?,?,?,?)').run(backupId, chain.parent ? 'incremental' : 'full', chain.id, link.parentBackupId, link.position);
  for (const copy of copies) addCopy(backupId, copy);
  return { id: backupId, checksum, position: link?.position ?? 0 };
}
function addCopy(backupId, targetId, { status = 'verified', deleting = null } = {}) {
  db.prepare('INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,delete_state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(backupId, targetId, `sftp:${targetId}:/b/${backupId}.enc`, status, ago(1), deleting, ago(1), ago(1));
}
const provenOn = serverId => recordDockLocation(serverId, [{ id: DOCK + '0'.repeat(52) }]);
const rowOf = (view, siteId) => view.apps.find(row => row.siteId === siteId) ?? view.others.find(row => row.siteId === siteId);
const brief = row => row && [row.result, row.reason, ...row.risks.map(risk => risk.code)];
const targetsIn = row => row.backup.places.map(place => place.targetId);

function world() {
  const lost = addServer('server-a', '10.1.0.1'), home = addServer('server-h', '10.1.0.9');
  provenOn(home); addServer('server-n', '10.2.0.5');
  return { lost, home, here: addTarget('On A', { host: '10.1.0.1' }), nas: addTarget('NAS', { host: '10.2.0.5' }) };
}

test('losing a server gives the first result that fits, from never backed up to recoverable', async () => {
  const { lost, here, nas } = world(), unscanned = addTarget('By name', { host: 'missing.example.invalid' });
  const cases = {
    safe: [siteId => addBackup(siteId, nas, 5), ['recoverable', 'kept']],
    safeCopy: [siteId => addBackup(siteId, here, 5, { copies: [nas] }), ['recoverable', 'kept']],
    olderSafe: [siteId => { addBackup(siteId, nas, 30); addBackup(siteId, here, 5); }, ['recoverable', 'kept']],
    unknown: [siteId => { addBackup(siteId, unscanned, 5); addBackup(siteId, here, 3); }, ['unknown', 'place']],
    gone: [siteId => addBackup(siteId, here, 5), ['lost', 'all_gone']],
    unusable: [siteId => addBackup(siteId, nas, 5, { verified: 0 }), ['lost', 'none_usable']],
    never: [() => {}, ['lost', 'never']],
  };
  const sites = Object.fromEntries(Object.entries(cases).map(([name, [prepare]]) => { const siteId = addSite(name, lost); prepare(siteId); return [name, siteId]; }));
  const view = await serverImpact(lost);
  for (const [name, [, expected]] of Object.entries(cases)) assert.deepEqual(brief(rowOf(view, sites[name])), expected, name);
  assert.deepEqual(view.counts, { lost: 3, atRisk: 0, unknown: 1, recoverable: 3 });
  assert.equal(view.dockNest, 'elsewhere');
  assert.equal(view.kit, null);
  assert.deepEqual(view.apps.map(row => row.result), ['lost', 'lost', 'lost', 'unknown', 'recoverable', 'recoverable', 'recoverable']);
  assert.deepEqual(targetsIn(rowOf(view, sites.safeCopy)), [nas]);
  assert.equal(await serverImpact(id()), null);
});

test('a file that is leaving, removed, unfinished or on a removed destination does not count', async () => {
  const { lost, nas } = world(), gone = id();
  const cases = {
    retention: siteId => { const { id: backupId } = addBackup(siteId, nas, 5); db.prepare("INSERT INTO retention_operations VALUES(?,'pending',?)").run(backupId, ago(1)); },
    mainRemoved: siteId => { const { id: backupId } = addBackup(siteId, nas, 5); db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(backupId, 'x', ago(1)); },
    limit: siteId => { const { id: backupId } = addBackup(siteId, nas, 5); db.prepare('INSERT INTO storage_limit_operations VALUES(?,?,?,?)').run(backupId, nas, gone, ago(1)); },
    copyDeleting: siteId => { const { id: backupId } = addBackup(siteId, gone, 5); addCopy(backupId, nas, { deleting: 'pending' }); },
    copyDeferred: siteId => { const { id: backupId } = addBackup(siteId, gone, 5); addCopy(backupId, nas, { deleting: 'deferred' }); },
    copyFailed: siteId => { const { id: backupId } = addBackup(siteId, gone, 5); addCopy(backupId, nas, { status: 'failed' }); },
    removedDestination: siteId => addBackup(siteId, gone, 5),
    oldMainStorage: siteId => { const { id: backupId } = addBackup(siteId, 'env', 5); db.prepare('UPDATE backups SET path=? WHERE id=?').run('sftp:env:/b/old.enc', backupId); },
  };
  const sites = Object.entries(cases).map(([name, prepare]) => { const siteId = addSite(name, lost); prepare(siteId); return [name, siteId]; });
  const survivor = addSite('kept copy', lost), { id: kept } = addBackup(survivor, nas, 5);
  db.prepare('INSERT INTO backup_main_removed VALUES(?,?,?)').run(kept, 'x', ago(1)); addCopy(kept, addS3('Cloud', aws));
  const view = await serverImpact(lost);
  for (const [name, siteId] of sites) assert.deepEqual(brief(rowOf(view, siteId)), ['lost', 'none_usable'], name);
  assert.deepEqual(brief(rowOf(view, survivor)), ['recoverable', 'kept']);
});

test('an incremental backup survives only with its whole chain', async () => {
  const { lost, here, nas } = world(), cloud = addS3('Cloud', aws);
  const chain = (siteId, places) => { const chainId = randomBytes(16).toString('hex'), out = []; for (const [index, place] of places.entries()) out.push(addBackup(siteId, place.main ?? nas, 40 - index, { verified: place.verified ?? 1, copies: place.copies ?? [], chain: { id: chainId, parent: out.at(-1) } })); return out; };
  const whole = addSite('whole', lost); chain(whole, [{}, {}, {}]);
  const noBase = addSite('missing base', lost); chain(noBase, [{ main: here }, {}, {}]);
  const middle = addSite('damaged middle', lost), middleChain = chain(middle, [{}, { verified: 0 }, {}]);
  const mixed = addSite('mixed', lost); chain(mixed, [{ main: here, copies: [cloud] }, {}, { main: here, copies: [cloud] }]);
  const altered = addSite('altered', lost), alteredChain = chain(altered, [{}, {}]);
  db.prepare("UPDATE backups SET checksum=? WHERE id=?").run('f'.repeat(64), alteredChain[0].id);
  const orphan = addSite('orphan', lost); addBackup(orphan, nas, 5, { manifest: { backupKind: 'incremental', chain: { id: 'x', position: 2 } } });
  const looped = addSite('looped', lost), loop = chain(looped, [{}, {}, {}]);
  db.prepare('UPDATE backup_chain_links SET parent_id=? WHERE backup_id=?').run(loop[2].id, loop[1].id);
  const view = await serverImpact(lost);
  assert.deepEqual(brief(rowOf(view, whole)), ['recoverable', 'kept']);
  assert.deepEqual(brief(rowOf(view, noBase)), ['lost', 'part_gone']);
  assert.equal(rowOf(view, middle).backup.id, middleChain[0].id);
  assert.deepEqual(brief(rowOf(view, mixed)), ['recoverable', 'kept']);
  assert.deepEqual(new Set(targetsIn(rowOf(view, mixed))), new Set([cloud, nas]));
  assert.equal(rowOf(view, altered).backup.id, alteredChain[0].id);
  assert.deepEqual(brief(rowOf(view, orphan)), ['lost', 'none_usable']);
  assert.equal(rowOf(view, looped).backup.id, loop[0].id);
});

test('a backup that only needs a check is Unknown, never lost or damaged', async () => {
  const { lost, nas, here } = world(), siteId = addSite('unclear', lost), { id: backupId } = addBackup(siteId, nas, 5, { verified: 0 });
  recordVerification(backupId, 'integrity', { status: 'failed', method: PACKAGE_CHECK_METHOD });
  const onLost = addSite('unclear here', lost), { id: hereId } = addBackup(onLost, here, 5, { verified: 0 });
  recordVerification(hereId, 'integrity', { status: 'failed', method: PACKAGE_CHECK_METHOD });
  const damaged = addSite('damaged', lost), { id: damagedId } = addBackup(damaged, nas, 5, { verified: 0 });
  recordVerification(damagedId, 'integrity', { status: 'failed', method: 'full package read' });
  const view = await serverImpact(lost);
  assert.deepEqual(brief(rowOf(view, siteId)), ['unknown', 'unchecked']);
  assert.deepEqual(brief(rowOf(view, onLost)), ['lost', 'all_gone']);
  assert.deepEqual(brief(rowOf(view, damaged)), ['lost', 'none_usable']);
});

test('each risk turns a recoverable app into At risk', async () => {
  const { lost, home, nas } = world(), signIn = addDrive('Office drive', { backend: 'drive' }, { status: 'needs_reconnect' }), away = addTarget('Away', { host: '10.2.0.5', path: '/away' });
  db.prepare('INSERT INTO settings VALUES(?,?)').run('storage_test_failed:' + away, ago(1));
  const at = (name, target, options) => { const siteId = addSite(name, lost, options); addBackup(siteId, target, 5); return siteId; };
  const never = at('never', nas, { tested: null }), failed = at('failed', nas, { tested: 'failed' }), later = at('later', nas, { tested: 'failed' });
  addTest(later, lost, 'passed', 2);
  const couldNot = at('could not run', nas, { tested: 'couldnt_run' });
  const signed = at('sign in', signIn), gone = at('away', away), both = addSite('clean copy', lost); addBackup(both, signIn, 5, { copies: [nas] });
  const keyed = at('key', nas);
  db.prepare("INSERT INTO app_keys(site_id,rule_id,location,fingerprint,first_seen_at) VALUES(?,'rule','env:KEY',?,?)").run(keyed, 'a'.repeat(32), ago(900));
  const old = addSite('old', lost); addBackup(old, nas, 8 * 24);
  const week = addSite('six days', lost); addBackup(week, nas, 6 * 24);
  const daily = addSite('daily', lost, { schedule: { cron: '0 2 * * *' } }); addBackup(daily, nas, 50);
  const monthly = addSite('monthly', lost, { schedule: { cron: '0 2 1 * *' } }); addBackup(monthly, nas, 20 * 24);
  const invalid = addSite('invalid', lost, { schedule: { cron: 'nonsense' } }); addBackup(invalid, nas, 8 * 24);
  const paused = addSite('paused', lost, { schedule: { cron: '0 2 * * *', enabled: 0 } }); addBackup(paused, nas, 50);
  const lastRun = CronExpressionParser.parse('0 2 * * *', { tz: 'UTC', currentDate: new Date() }).prev().getTime(), justOne = addSite('one run missed', lost, { schedule: { cron: '0 2 * * *' } }); addBackup(justOne, nas, (Date.now() - lastRun) / HOUR + 1);
  const moving = at('moving', nas);
  db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at) VALUES(?,?,?,?,'running','{}','{}','x','a',?,?)").run(id(), moving, lost, home, ago(1), ago(1));
  const view = await serverImpact(lost), risks = siteId => rowOf(view, siteId).risks;
  assert.deepEqual(risks(never), [{ code: 'never_tested' }]);
  assert.equal(rowOf(view, never).result, 'atRisk');
  assert.deepEqual(risks(failed), [{ code: 'test_failed' }]);
  assert.deepEqual(risks(later), []);
  assert.deepEqual([risks(paused), risks(justOne)], [[], []], 'a paused schedule uses a week, and one missed run is not old');
  assert.deepEqual(risks(couldNot), [{ code: 'never_tested' }]);
  assert.deepEqual(risks(signed), [{ code: 'sign_in', name: 'Office drive' }]);
  assert.deepEqual(risks(gone), [{ code: 'away', name: 'Away' }]);
  assert.deepEqual(risks(both), []);
  assert.deepEqual(targetsIn(rowOf(view, both)), [nas]);
  assert.deepEqual(risks(keyed), [{ code: 'key_missing' }]);
  assert.deepEqual([old, week, daily, monthly, invalid].map(siteId => risks(siteId).map(risk => risk.code)), [['old'], [], ['old'], [], ['old']]);
  assert.deepEqual(risks(moving), [{ code: 'moving' }]);
});

test('the place of each kind of storage is gone, safe or unknown', async () => {
  const sharedKey = hostKey(), lost = addServer('server-a', 'a.example.invalid', { addresses: ['10.1.0.11'], key: sharedKey }), home = addServer('server-h', '10.1.0.9'), known = addServer('server-n', 'n.example.invalid', { addresses: ['10.2.0.4', '172.18.0.4', '10.88.0.1', '192.168.16.1', '2a01:4f8:1:2::5'] });
  addServer('server-l', '10.2.0.20'); addServer('server-u', '10.2.0.30', { addresses: null }); assert.ok(known);
  names = { 'n.example.invalid': ['2a01:4f8:1:2::6'], 'proxied.example.invalid': ['2606:4700::1'], 'routed.example.invalid': ['2606:4700::1'], 'v6.example.invalid': ['2a00:1450::5'], 'two.example.invalid': ['1.1.1.1', '2a00:1450::5'], minio: ['1.1.1.1'], 'host.docker.internal': ['172.17.0.1'],
     'a.example.invalid': ['8.8.8.8'], 'files.example.invalid': ['8.8.8.8'], 'far.example.invalid': ['1.1.1.1'], 'both.example.invalid': ['10.2.0.7', '1.1.1.1'], 'mix.example.invalid': ['1.1.1.1', '10.1.0.11'] };
  db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify({ format: 1, addresses: ['10.1.0.11', '10.1.0.7'], routes: [{ proxy: 'nginx', domains: ['routed.example.invalid'] }] }), 'domain_routes:' + lost);
  provenOn(home);
  const targets = {
    sameHost: [addTarget('Same host', { host: 'A.example.invalid.' }), 'lost'],
    sameAddress: [addTarget('Same address', { host: 'files.example.invalid' }), 'lost'],
    oneOfTwo: [addDrive('One of two', { backend: 'webdav', endpoint: 'https://mix.example.invalid/dav' }), 'lost'],
    sameKey: [addTarget('Same key', { host: '10.2.0.4', key: sharedKey.toUpperCase() }), 'unknown', 'copies'],
    mapped: [addTarget('Mapped', { host: '::ffff:10.1.0.7' }), 'lost'],
    drive: [addDrive('Drive', { backend: 'onedrive' }), 'recoverable'],
    aws: [addS3('Bucket', aws), 'recoverable'],
    r2: [addS3('R2', 'https://account.r2.cloudflarestorage.com'), 'recoverable'],
    spaces: [addS3('Spaces', 'https://bucket.fra1.digitaloceanspaces.com'), 'recoverable'],
    storageBox: [addTarget('Storage Box', { host: 'u1.your-storagebox.de' }), 'recoverable'],
    machineAtAmazon: [addS3('MinIO', 'https://ec2-host.compute-1.amazonaws.com'), 'unknown', 'lookup'],
    machineAtScaleway: [addS3('MinIO two', 'https://s3.pub.instances.scw.cloud'), 'unknown', 'lookup'],
    lookalike: [addS3('Lookalike', 'https://notwasabisys.com'), 'unknown', 'lookup'],
    publicHost: [addDrive('Far', { backend: 'webdav', endpoint: 'https://far.example.invalid/dav' }), 'unknown', 'network'],
    privateHost: [addDrive('Share', { backend: 'smb', host: '10.2.0.20', share: 's' }), 'recoverable'],
    knownPublic: [addTarget('Known public', { host: '2a01:4f8:1:2:0::6' }), 'unknown', 'compare'],
    knownSix: [addTarget('Known six', { host: '2a01:4f8:1:2:0:0:0:5' }), 'recoverable'],
    unscanned: [addTarget('Not scanned', { host: '10.2.0.30' }), 'unknown', 'scan'],
    otherPrivate: [addTarget('NAS on the network', { host: '10.2.0.60' }), 'unknown', 'network'],
    both: [addTarget('Both', { host: 'both.example.invalid' }), 'unknown', 'network'],
    otherFamily: [addTarget('Six', { host: 'v6.example.invalid' }), 'unknown', 'network'],
    oneFamilyKnown: [addTarget('Two families', { host: 'two.example.invalid' }), 'unknown', 'network'],
    proxied: [addS3('Proxied', 'https://proxied.example.invalid'), 'unknown', 'proxy'],
    routed: [addS3('Routed', 'https://routed.example.invalid'), 'lost'],
    singleLabel: [addS3('Container name', 'http://minio:9000'), 'unknown', 'compare'],
    dockerHost: [addS3('Docker host', 'http://host.docker.internal:9000'), 'unknown', 'compare'],
    loopback: [addS3('Loopback', 'http://127.0.0.1:9000'), 'unknown', 'compare'],
    lookupFailed: [addTarget('Nameless', { host: 'missing.example.invalid' }), 'unknown', 'lookup'],
    bridge: [addTarget('Bridge', { host: '172.18.0.4' }), 'unknown', 'compare'],
    podman: [addTarget('Podman', { host: '10.88.0.1' }), 'unknown', 'compare'],
    composeBridge: [addTarget('Compose bridge', { host: '192.168.16.1' }), 'unknown', 'network'],
    disk: [addFolder('Disk', '/srv/disk'), 'recoverable'],
    network: [addFolder('Mounted', '/srv/nfs'), 'unknown', 'mount'],
    unreadable: [addFolder('Unreadable', '/srv/broken'), 'unknown', 'mount'],
    env: ['env', 'recoverable'],
  };
  folderTypes = { nfs: NFS, broken: null };
  const sites = Object.fromEntries(Object.entries(targets).map(([name, [targetId]]) => { const siteId = addSite(name, lost); addBackup(siteId, targetId, 5); return [name, siteId]; }));
  const results = async () => { const view = await serverImpact(lost); return Object.fromEntries(Object.keys(targets).map(name => { const { result, why } = rowOf(view, sites[name]); return [name, [result, why]]; })); };
  assert.deepEqual(await results(), Object.fromEntries(Object.entries(targets).map(([name, [, expected, why = null]]) => [name, [expected, why]])));
  db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify({ format: 1, addresses: [] }), 'domain_routes:' + lost);
  const unscanned = await results();
  assert.deepEqual([unscanned.privateHost, unscanned.publicHost, unscanned.sameAddress, unscanned.aws, unscanned.disk], [['unknown', 'scan'], ['unknown', 'scan'], ['lost', null], ['unknown', null], ['unknown', 'scan']]);
  assert.equal(rowOf(await serverImpact(lost), sites.aws).reason, 'kit');
});

test('no single hint makes a place count as elsewhere', async () => {
  names = { 'host.docker.internal': ['1.1.1.1'], 'split.example.invalid': ['10.2.0.5', '10.9.0.9'], 'mapped.example.invalid': ['::ffff:8.8.8.8'] };
  const shared = hostKey(), lost = addServer('server-a', '10.1.0.1', { addresses: ['10.1.0.1', '8.8.8.8'], key: shared });
  addServer('server-n', '10.2.0.5', { addresses: ['10.2.0.5', '127.0.0.1'] }); addServer('twin', '10.2.0.6', { key: shared }); addServer('in a container', '172.18.0.5', { addresses: ['10.2.0.8'] });
  const cases = {
    'a container name with a public address': ['host.docker.internal', 'unknown', 'compare'], 'a name that is only partly on another server': ['split.example.invalid', 'unknown', 'network'], 'a loopback address in a scan': ['127.0.0.1', 'unknown', 'compare'],
    'a second entry with the same key': ['10.2.0.6', 'unknown', 'copies'], 'a server entry on a container network': ['172.18.0.5', 'unknown', 'compare'], 'an address of this server in another form': ['mapped.example.invalid', 'lost', null],
  };
  const sites = Object.entries(cases).map(([name, [host]]) => { const siteId = addSite(name, lost); addBackup(siteId, addTarget(name, { host }), 5); return siteId; }), view = await serverImpact(lost);
  assert.deepEqual(sites.map(siteId => { const { name, result, why } = rowOf(view, siteId); return [name, result, why]; }), Object.entries(cases).map(([name, [, result, why]]) => [name, result, why]));
});

test('two entries with the same name are one machine even when the name cannot be found', async () => {
  const [first, second] = ['one', 'two'].map(name => addServer(name, 'gone.example.invalid', { addresses: null })), siteId = addSite('app', second);
  assert.ok((await serverImpact(first)).apps.some(row => row.siteId === siteId));
});

test('two local folders share a machine even when it is not known which, and a failed test of the main storage shows', async () => {
  const siteId = addSite('app', addServer('server-a', '10.1.0.1')), disk = addFolder('Disk', '/srv/one'); addBackup(siteId, disk, 5, { copies: ['env'] });
  assert.deepEqual(rowOf(await storageImpact(disk), siteId).risks, [{ code: 'same_machine' }]);
  recordTest('env', startTest(), true);
  assert.deepEqual(rowOf(await storageImpact(disk), siteId).risks.map(risk => risk.code), ['away', 'same_machine']);
});

test('a public storage address proves nothing when the server is only known by private addresses', async () => {
  const { lost } = world(), siteId = addSite('behind a router', lost);
  addBackup(siteId, addTarget('Far', { host: '1.1.1.1' }), 5);
  assert.deepEqual(brief(rowOf(await serverImpact(lost), siteId)), ['unknown', 'place']);
});

test('where DockNest runs decides about its own disk, and a stale, removed or doubled proof counts as unknown', async () => {
  const lost = addServer('server-a', '10.1.0.1'), other = addServer('server-b', '10.1.0.2'), siteId = addSite('local', lost);
  addBackup(siteId, 'env', 5);
  const look = async () => { const view = await serverImpact(lost), row = rowOf(view, siteId); return [view.dockNest, view.dockNestWhy, row.result, row.why ?? row.reason]; };
  const scanned = serverId => recordDockLocation(serverId, [{ id: 'f'.repeat(64) }]);
  assert.deepEqual(await look(), ['unknown', 'scan', 'unknown', 'scan']);
  assert.equal(scanned(lost), false); assert.deepEqual(await look(), ['unknown', 'scan', 'unknown', 'scan']);
  assert.equal(scanned(other), false); assert.deepEqual(await look(), ['unknown', 'hand', 'unknown', 'dock']);
  provenOn(lost); assert.deepEqual(await look(), ['here', null, 'lost', 'all_gone']);
  assert.equal(scanned(lost), true, 'one scan that misses it takes nothing back');
  provenOn(other); assert.deepEqual(await look(), ['unknown', 'copies', 'unknown', 'dock'], 'two machines with the same container');
  forgetDockLocation(lost); assert.deepEqual(await look(), ['elsewhere', null, 'recoverable', 'kept']);
  db.prepare('DELETE FROM settings WHERE key=?').run('domain_routes:' + lost); assert.deepEqual(await look(), ['unknown', 'scan', 'unknown', 'scan'], 'a server that was never scanned');
  db.prepare('UPDATE servers SET host_key=? WHERE id=?').run(hostKey(), other); assert.equal(dockLocation().serverId, null);
  provenOn(other); assert.equal(dockLocation().serverId, other);
  db.prepare("UPDATE settings SET value=json_set(value,'$.hostname','000000000000') WHERE key='docknest_location'").run(); assert.deepEqual(dockLocation(), { serverId: null, why: 'scan' });
  assert.equal(provenOn(id()), false); assert.equal(dockLocation().serverId, null);
  assert.deepEqual(dockLocation('my-computer'), { serverId: null, why: 'hand' });
});

test('a second entry with the same SSH host key is not proof that DockNest runs elsewhere', async () => {
  const key = hostKey(), lost = addServer('server-a', '10.1.0.1', { key }), twin = addServer('server-b', '10.1.0.2', { key }), siteId = addSite('local', lost);
  addBackup(siteId, 'env', 5); provenOn(twin);
  const view = await serverImpact(lost);
  assert.equal(view.dockNest, 'unknown');
  assert.deepEqual(brief(rowOf(view, siteId)), ['unknown', 'place']);
});

test('only a scan that finds this container saves where DockNest runs', async () => {
  const serverId = addServer('server-a', '10.1.0.1'), server = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId), remote = transport.remote;
  assert.equal(recordDockLocation(serverId, [{ id: 'f'.repeat(64) }]), false);
  assert.equal(recordDockLocation(serverId, [{ id: DOCK + '0'.repeat(52) }], 'my-computer'), false);
  assert.equal(recordDockLocation(serverId, [{}, null]), false);
  assert.equal(recordDockLocation(serverId, undefined), false);
  assert.equal(dockLocation().serverId, null);
  transport.remote = async () => ({ containers: [{ id: DOCK + '1'.repeat(52), name: 'docknest', runtime: { engine: 'docker', rootless: false } }] });
  try {
    await discover(server);
    assert.equal(dockLocation().serverId, null);
    await discover(server, { record: true });
    assert.equal(dockLocation().serverId, serverId);
    assert.equal(dockLocation('000000000000').serverId, null);
  } finally { transport.remote = remote; }
});

test('the recovery kit counts only where its checked file survives', async () => {
  const lost = addServer('server-a', '10.1.0.1'), here = addTarget('On A', { host: '10.1.0.1' }), cloud = addS3('Cloud', aws), unsure = addTarget('By name', { host: 'missing.example.invalid' }), siteId = addSite('app', lost);
  addBackup(siteId, cloud, 5); provenOn(lost);
  const kit = (kitId, targetId, hours = 5) => db.prepare("INSERT INTO manager_backups(id,status,created_at,target_id,path) VALUES(?,'completed',?,?,?)").run(kitId, ago(hours), targetId, targetId ? `sftp:${targetId}:/kit` : null);
  const check = (kitId, result, hours) => db.prepare('INSERT INTO kit_checks(id,backup_id,requested_by,created_at,checked_at,result) VALUES(?,?,?,?,?,?)').run(id(), kitId, 'a', ago(hours), ago(hours), result);
  const look = async () => { const view = await serverImpact(lost); return [view.kit.state, ...brief(rowOf(view, siteId))]; };
  assert.deepEqual(await look(), ['none', 'unknown', 'kit']);
  kit('local', null); assert.deepEqual(await look(), ['gone', 'unknown', 'kit']);
  kit('here', here); check('here', 'passed', 4); assert.deepEqual(await look(), ['gone', 'unknown', 'kit']);
  kit('unsure', unsure); assert.deepEqual(await look(), ['unknown', 'unknown', 'kit']);
  db.prepare('INSERT INTO manager_backup_copies VALUES(?,?,?,?)').run('here', cloud, `s3:${cloud}:/kit`, ago(4));
  assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked'], 'the copy itself was never checked');
  kit('far', cloud, 900); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked']);
  check('far', 'passed', 3); assert.deepEqual(await look(), ['safe', 'recoverable', 'kept']);
  check('here', 'failed', 2.5); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked'], 'the newest check of any kit must have passed');
  check('far', 'failed', 2); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked']);
  check('here', 'passed', 1); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked']);
  forgetDockLocation(lost); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked'], 'not knowing where DockNest runs asks for the kit too');
});

test('a retired emergency kit, or a kit on storage in trouble, is not taken for a good one', async () => {
  const lost = addServer('server-a', '10.1.0.1'), cloud = addS3('Cloud', aws), drive = addDrive('Office drive', { backend: 'drive' }, { status: 'needs_reconnect' }), siteId = addSite('app', lost);
  addBackup(siteId, cloud, 5); provenOn(lost);
  const look = async () => { const view = await serverImpact(lost); return [view.kit.state, ...brief(rowOf(view, siteId))]; };
  const kits = list => db.prepare("INSERT INTO settings VALUES('emergency_kits',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(list.map(([keyId, targetId]) => ({ keyId, targetId, path: `s3:${targetId}:/e`, createdAt: ago(9) }))));
  kits([['retired', cloud]]); assert.deepEqual(await look(), ['none', 'unknown', 'kit']);
  db.prepare("INSERT INTO emergency_keys(id,public_key,digest,identifier,k,n,labels,created_by,created_at) VALUES('active',?,?,1,2,3,'[]','a',?)").run('p'.repeat(43), 'd'.repeat(64), ago(20));
  assert.deepEqual(await look(), ['none', 'unknown', 'kit']);
  kits([['retired', cloud], ['active', drive]]); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_sign_in', 'kit_unchecked']);
  db.prepare("INSERT INTO manager_backups(id,status,created_at,target_id,path) VALUES('k','completed',?,?,?)").run(ago(5), drive, `rclone:${drive}:/kit`);
  db.prepare("INSERT INTO kit_checks(id,backup_id,requested_by,created_at,checked_at,result) VALUES('c','k','a',?,?,'passed')").run(ago(4), ago(4));
  assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_sign_in']);
  db.prepare("UPDATE storage_targets SET status='connected' WHERE id=?").run(drive); db.prepare('INSERT INTO settings VALUES(?,?)').run('storage_test_failed:' + drive, ago(1));
  assert.deepEqual(rowOf(await serverImpact(lost), siteId).risks, [{ code: 'kit_away', name: 'Office drive' }]);
  db.prepare('DELETE FROM settings WHERE key=?').run('storage_test_failed:' + drive); assert.deepEqual(await look(), ['safe', 'recoverable', 'kept']);
  db.prepare('UPDATE storage_target_settings SET settings=? WHERE target_id=?').run(JSON.stringify({ backend: 'drive', clientChangedAt: ago(1) }), drive); assert.deepEqual(await look(), ['unknown', 'unknown', 'kit']);
  db.prepare('DELETE FROM storage_targets WHERE id=?').run(cloud);
});

test('a key is looked for in the backup that survives, not in the newest one', async () => {
  const { lost, here, nas } = world(), print = 'a'.repeat(32), key = (siteId, inBackup, extra = {}) => db.prepare("INSERT INTO app_keys(site_id,rule_id,location,fingerprint,first_seen_at,changed_at,in_backup) VALUES(?,'rule','env:KEY',?,?,?,?)").run(siteId, print, ago(900), extra.changed ?? null, inBackup);
  const proof = extra => ({ keys: [{ rule: 'rule', location: 'env:KEY', fingerprint: print, ...extra }] });
  const cases = {
    'only in the lost newest backup': [{ keys: [] }, {}, true], 'in the survivor too': [proof({ inBackup: true }), {}, false], 'left out of the survivor': [proof({ inBackup: false, reason: 'excluded' }), {}, true],
    'changed after the survivor': [proof({ inBackup: true, fingerprint: 'b'.repeat(32) }), { changed: ago(20) }, false], 'other key before a change': [proof({ inBackup: true, fingerprint: 'b'.repeat(32) }), { changed: ago(60) }, true], 'no record of keys': [{}, {}, true],
  };
  const sites = Object.entries(cases).map(([name, [manifest, extra, missing]]) => { const siteId = addSite(name, lost); addBackup(siteId, nas, 40, { manifest }); key(siteId, addBackup(siteId, here, 5).id, extra); return [name, siteId, missing]; });
  const chained = addSite('in the full backup of the chain', lost), chain = { id: 'c', position: 0, parentBackupId: null, parentSha256: null };
  const base = addBackup(chained, nas, 41, { chain: { id: 'c' }, manifest: { backupKind: 'full', chain, ...proof({ inBackup: true }) } });
  addBackup(chained, nas, 40, { chain: { id: 'c', parent: base }, manifest: { backupKind: 'incremental', chain: { id: 'c', position: 1, parentBackupId: base.id, parentSha256: base.checksum }, ...proof({ inBackup: false, reason: 'not-in-package' }) } });
  key(chained, addBackup(chained, here, 5).id);
  const view = await serverImpact(lost);
  for (const [name, siteId, missing] of [...sites, ['chain', chained, false]]) assert.deepEqual(brief(rowOf(view, siteId)), missing ? ['atRisk', 'kept', 'key_missing'] : ['recoverable', 'kept'], name);
});

test('a backup made before the sign-in app of a drive changed is Unknown', async () => {
  const { lost } = world(), changedAt = ago(20), drive = addDrive('Drive', { backend: 'drive', clientChangedAt: changedAt }), at = (name, hours, target = drive, copies = []) => { const siteId = addSite(name, lost); addBackup(siteId, target, hours, { copies }); return siteId; };
  const before = at('before', 30), after = at('after', 5), copied = at('copied', 30, id(), [drive]), view = await serverImpact(lost);
  assert.deepEqual([before, after, copied].map(siteId => [...brief(rowOf(view, siteId)), rowOf(view, siteId).why]), [['unknown', 'place', 'hidden'], ['recoverable', 'kept', null], ['unknown', 'place', 'hidden']]);
  assert.deepEqual(rowOf(view, before).backup.places, [{ targetId: drive, name: 'Drive' }]);
  const lose = await storageImpact(drive);
  assert.deepEqual([before, after, copied].map(siteId => brief(rowOf(lose, siteId))), [['atRisk', 'none_left'], ['atRisk', 'none_left'], ['atRisk', 'none_left']]);
});

test('apps are counted on the machine they run on, through two entries, moves and archives', async () => {
  const lost = addServer('server-a', 'a.example.invalid', { addresses: ['10.1.0.11'] }), again = addServer('server-a again', '10.1.0.11', { addresses: null }), other = addServer('server-b', '10.1.0.2'), nas = addTarget('NAS', { host: '10.2.0.5' });
  provenOn(other); addServer('server-n', '10.2.0.5');
  const move = (siteId, state, { source = lost, target = other, switched = null } = {}) => db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at,switched_at) VALUES(?,?,?,?,?,'{}','{}','x','a',?,?,?)").run(id(), siteId, source, target, state, ago(1), ago(1), switched);
  const site = (name, serverId) => { const siteId = addSite(name, serverId); addBackup(siteId, nas, 5); return siteId; };
  const plain = site('plain', lost), twin = site('twin', again), draft = site('draft', lost), running = site('running', lost), switched = site('switched', lost), kept = site('kept copy', other), incoming = site('incoming', other), unclear = site('unclear', other), archived = site('archived', lost);
  move(draft, 'draft'); move(running, 'running'); move(switched, 'running', { switched: ago(1) }); move(kept, 'completed'); move(incoming, 'waiting', { source: other, target: lost, switched: ago(1) }); move(unclear, 'recovery_required', { source: other, target: lost });
  db.prepare('INSERT INTO site_archives(site_id,archived_at) VALUES(?,?)').run(archived, ago(1));
  const view = await serverImpact(lost), sideB = await serverImpact(other);
  assert.deepEqual(new Set(view.apps.map(row => row.siteId)), new Set([plain, twin, draft, running, incoming, unclear]));
  assert.deepEqual(new Set(sideB.apps.map(row => row.siteId)), new Set([switched, kept, unclear]));
  assert.equal(view.removedApps, 1);
  assert.deepEqual(rowOf(view, draft).risks, []);
  assert.deepEqual((await serverImpact(again)).apps.length, 6);
});

test('apps on other servers with backups on the lost machine are listed apart and never lost', async () => {
  const { lost, home, here, nas } = world(), cloud = addS3('Cloud', aws), unsure = addTarget('By name', { host: 'missing.example.invalid' });
  const only = addSite('only here', home), copied = addSite('copied', home), away = addSite('elsewhere', home), maybe = addSite('maybe', home);
  addBackup(only, here, 5); addBackup(copied, here, 5, { copies: [cloud] }); addBackup(away, nas, 5); addBackup(maybe, unsure, 5);
  const view = await serverImpact(lost);
  assert.deepEqual(view.others.map(row => [row.siteId, row.result, row.reason]), [[only, 'atRisk', 'none_left'], [copied, 'recoverable', 'kept']]);
  assert.deepEqual(view.counts, { lost: 0, atRisk: 0, unknown: 0, recoverable: 0 });
  assert.equal(view.unsureOthers, 1);
  assert.equal(view.order, null);
});

test('losing a storage destination never says lost and names what is left', async () => {
  const { lost, home } = world(), shelf = addServer('server-s', '10.3.0.1'), target = addTarget('Shelf', { host: '10.3.0.1' }), nas = addTarget('Vault', { host: '10.3.0.2' }), twin = addTarget('Shelf two', { host: '10.3.0.1', path: '/other' }), inside = addTarget('Inside', { host: '10.3.0.1', path: '/Shelf/inner' });
  const nameless = addTarget('Nameless', { host: 'missing.example.invalid' }), net = addFolder('Mounted', '/srv/nfs'); folderTypes = { nfs: NFS }; addServer('server-v', '10.3.0.2');
  const site = (name, copies, options) => { const siteId = addSite(name, lost, options); addBackup(siteId, target, 5, { copies }); return siteId; };
  const safe = site('safe', [nas]), risky = site('risky', [nas], { tested: null }), none = site('none', []), near = site('near', [twin]), nested = site('nested', [inside]), unknown = site('unknown', [nameless]), mounted = site('mounted', [net]);
  const planned = addSite('planned', lost), unrelated = addSite('unrelated', lost); addBackup(planned, nas, 5); addBackup(unrelated, nas, 5);
  db.prepare('INSERT INTO site_storage_copies(site_id,target_id,retention,created_at) VALUES(?,?,NULL,?)').run(planned, target, ago(1));
  const view = await storageImpact(target);
  const expected = { [safe]: ['recoverable', 'kept'], [risky]: ['atRisk', 'kept', 'never_tested'], [none]: ['atRisk', 'none_left'], [near]: ['atRisk', 'kept', 'same_machine'], [nested]: ['atRisk', 'none_left'], [unknown]: ['unknown', 'place'], [mounted]: ['unknown', 'place'], [planned]: ['recoverable', 'kept'] };
  assert.deepEqual(Object.fromEntries(view.apps.map(row => [row.siteId, brief(row)])), expected);
  assert.deepEqual(view.apps.slice(0, 2).map(row => row.reason), ['none_left', 'none_left']);
  assert.equal(view.counts.lost, 0);
  assert.deepEqual([view.kit, view.dockNest, view.order, view.main, view.onServerId], [null, null, null, null, shelf]);
  db.prepare('INSERT INTO site_storage(site_id,main_target_id,updated_at) VALUES(?,?,?)').run(safe, target, ago(1));
  assert.equal((await storageImpact(target)).main, 'chosen');
  db.prepare("INSERT INTO settings VALUES('backup_storage_target',?)").run(target);
  const all = await storageImpact(target);
  assert.equal(all.main, 'default');
  assert.equal(all.apps.some(row => row.siteId === unrelated), true);
  assert.equal(await storageImpact(id()), null);
  assert.equal((await storageImpact(db.prepare("SELECT id FROM storage_targets WHERE name='On A'").get().id)).onServerId, lost);
  assert.ok(home);
});

test('two folders, or a folder and storage on DockNest’s own server, share a machine', async () => {
  const { lost, home } = world(), disk = addFolder('Disk', '/srv/one'), second = addFolder('Second disk', '/srv/two'), onHome = addTarget('On home', { host: '10.1.0.9' }), far = addTarget('Far', { host: '10.4.0.1' }); addServer('server-f', '10.4.0.1');
  const site = (name, copy) => { const siteId = addSite(name, lost); addBackup(siteId, disk, 5, { copies: [copy] }); return siteId; };
  const folders = site('folders', second), own = site('own', onHome), apart = site('apart', far), view = await storageImpact(disk);
  assert.deepEqual([folders, own, apart].map(siteId => rowOf(view, siteId).risks), [[{ code: 'same_machine' }], [{ code: 'same_machine' }], []]);
  assert.equal(view.onServerId, home);
  addBackup(apart, 'env', 4);
  assert.ok(rowOf(await storageImpact('env'), apart));
});

test('another copy counts as separate only with proof, whichever of the two is lost', async () => {
  const pairs = async (setup, expected) => {
    db.exec('PRAGMA foreign_keys=OFF'); for (const table of TABLES) db.exec(`DELETE FROM ${table}`); db.exec('PRAGMA foreign_keys=ON');
    const [first, second] = setup(), siteId = addSite('app', db.prepare('SELECT id FROM servers LIMIT 1').get().id); addBackup(siteId, first, 5, { copies: [second] });
    const seen = async lost => { const row = rowOf(await storageImpact(lost), siteId); return row.why ?? (row.risks.map(risk => risk.code).join() || row.result); };
    assert.deepEqual([await seen(first), await seen(second)], expected, setup.toString());
  };
  names = { 'one.example.invalid': ['1.1.1.1'], 'two.example.invalid': ['8.8.8.8'], 'six.example.invalid': ['2a00:1450::5'], 'cf.example.invalid': ['2606:4700::1'], 'cf-two.example.invalid': ['2606:4700::1'], 'pair.example.invalid': ['8.8.8.8', '1.1.1.1'] }; folderTypes = { nfs: NFS };
  const scan = { containers: [{ name: 'minio', published: [9000] }] }, server = (proven = true) => { const serverId = addServer('server-a', '10.1.0.1', { scan }); if (proven) provenOn(serverId); return serverId; }, minio = host => addS3('MinIO', `https://${host}`), key = hostKey();
  await pairs(() => { server(); return [addFolder('Disk', '/srv/d'), minio('10.1.0.1:9000')]; }, ['same_machine', 'same_machine']);
  await pairs(() => { server(); return [addFolder('Disk', '/srv/d'), minio('127.0.0.1:9000')]; }, ['compare', 'origin']);
  await pairs(() => { server(); return [addFolder('Disk', '/srv/d'), minio('172.18.0.3:9000')]; }, ['compare', 'origin']);
  await pairs(() => { server(false); return [addFolder('Disk', '/srv/d'), minio('10.1.0.1:9000')]; }, ['scan', 'scan']);
  await pairs(() => { server(false); recordDockLocation(db.prepare('SELECT id FROM servers').get().id, []); return [addFolder('Disk', '/srv/d'), minio('10.1.0.1:9000')]; }, ['origin', 'dock']);
  await pairs(() => { server(); addServer('server-b', '10.1.0.2', { scan }); return [addFolder('Disk', '/srv/d'), minio('10.1.0.2:9000')]; }, ['recoverable', 'recoverable']);
  await pairs(() => { server(); return [addFolder('Disk', '/srv/d'), addFolder('Mounted', '/srv/nfs')]; }, ['mount', 'origin']);
  await pairs(() => { server(); return [addFolder('Mounted', '/srv/nfs'), addS3('Cloud', aws)]; }, ['recoverable', 'recoverable']);
  await pairs(() => { server(); return [addTarget('Box one', { host: 'u1.your-storagebox.de' }), addTarget('Box two', { host: 'u1.your-storagebox.de', path: '/two' })]; }, ['same_machine', 'same_machine']);
  await pairs(() => { server(); return [addS3('One', aws), addS3('Two', aws)]; }, ['recoverable', 'recoverable']);
  await pairs(() => { server(); return [minio('one.example.invalid'), minio('two.example.invalid')]; }, ['network', 'network']);
  await pairs(() => { server(); return [minio('one.example.invalid'), minio('pair.example.invalid')]; }, ['same_machine', 'same_machine']);
  await pairs(() => { server(); return [minio('one.example.invalid'), minio('six.example.invalid')]; }, ['network', 'network']);
  await pairs(() => { server(); return [minio('one.example.invalid'), minio('cf.example.invalid')]; }, ['proxy', 'network']);
  await pairs(() => { server(); return [minio('cf.example.invalid'), minio('cf-two.example.invalid')]; }, ['proxy', 'proxy']);
  await pairs(() => { server(); return [minio('one.example.invalid'), minio('missing.example.invalid')]; }, ['lookup', 'network']);
  await pairs(() => { server(); return [addTarget('Key one', { host: 'one.example.invalid', key }), addTarget('Key two', { host: 'two.example.invalid', key })]; }, ['copies', 'copies']);
  await pairs(() => { server(); return [addTarget('Name', { host: 'missing.example.invalid' }), addTarget('Name two', { host: 'missing.example.invalid', path: '/two' })]; }, ['same_machine', 'same_machine']);
});

test('servers are one machine by a real address, never by the bridge of a container engine', async () => {
  const pods = [['10.1.0.5', '10.88.0.1'], ['10.1.0.2', '10.88.0.1'], ['10.1.0.3', '172.18.0.1', '192.168.16.1'], ['10.1.0.4', '172.18.0.1', '192.168.16.1']].map((addresses, index) => addServer('pod-' + index, addresses[0], { addresses })), sites = pods.map((serverId, index) => { const siteId = addSite('app-' + index, serverId); addBackup(siteId, 'env', 5); return siteId; });
  provenOn(pods[1]);
  for (const index of [0, 2, 3]) { const view = await serverImpact(pods[index]); assert.deepEqual([view.dockNest, view.apps.map(row => row.siteId), view.apps[0].result], ['elsewhere', [sites[index]], 'recoverable']); }
  const twin = addServer('pod-0 again', 'again.example.invalid', { addresses: ['::ffff:10.1.0.5', '10.1.0.40'] }), joined = addServer('pod-0 once more', '10.1.0.40', { addresses: null }), more = addSite('app-more', joined);
  const view = await serverImpact(twin);
  assert.deepEqual(new Set(view.apps.map(row => [row.name, row.serverId].join())), new Set([['app-0', pods[0]].join(), ['app-more', joined].join()]), 'each row names its own server');
  assert.ok(more);
});

test('a storage name behind Cloudflare is said to be hidden', async () => {
  const lost = addServer('server-a', '10.1.0.1', { addresses: ['8.8.8.8'] }), siteId = addSite('app', lost), look = async () => { const { result, why } = rowOf(await serverImpact(lost), siteId); return [result, why]; };
  provenOn(addServer('server-h', '10.1.0.9')); addBackup(siteId, addTarget('Far', { host: '1.1.1.1' }), 5);
  assert.deepEqual(await look(), ['unknown', 'network']);
  setProxyRanges(['1.1.1.1/32']);
  try { assert.deepEqual(await look(), ['unknown', 'proxy']); } finally { setProxyRanges(); }
});

test('an address proves another server only when that server lists it and is reached by it, or it is public', async () => {
  names = { 'b.example.invalid': ['1.1.1.1'], 'storage.example.invalid': ['1.1.1.1'] };
  const outcome = async (host, { own = ['10.1.0.1'], other, scan, web } = {}) => {
    db.exec('PRAGMA foreign_keys=OFF'); for (const table of TABLES) db.exec(`DELETE FROM ${table}`); db.exec('PRAGMA foreign_keys=ON');
    const lost = addServer('server-a', '10.1.0.1', { addresses: own }), siteId = addSite('app', lost);
    if (other) addServer('server-b', other[0], { addresses: other[1], scan });
    provenOn(addServer('server-h', '10.1.0.9')); addBackup(siteId, web ? addS3('Store', web) : addTarget('Store', { host }), 5);
    const { result, why } = rowOf(await serverImpact(lost), siteId); return why ?? result;
  };
  const route = (containers, upstreams = ['http://127.0.0.1:9000']) => ({ proxy: 'nginx', domains: ['storage.example.invalid'], containers, upstreams, understood: true, static: false }), front = ['1.1.1.1', ['1.1.1.1']];
  const web = (scan, port = '') => [null, { web: 'https://storage.example.invalid' + port, other: front, scan }], own = route(['minio']), published = (name, port) => ({ name, running: true, health: null, published: [port] });
  const cases = {
    'two networks with the same private address': [['10.2.0.4', { other: ['b.example.invalid', ['10.2.0.4']] }], 'network'],
    'a router that forwards the port': [['storage.example.invalid', { other: ['b.example.invalid', ['10.2.0.4']] }], 'compare'],
    'two translated public addresses': [['1.1.1.1', { own: ['8.8.8.8'] }], 'network'],
    'a changed home prefix': [['2a01:4f8:9:9::5', { own: ['2a01:4f8:1:2::5'] }], 'network'],
    'a tunnel server in front': [['storage.example.invalid', { other: front, scan: { routes: [route([])] } }], 'relay'],
    'a load balancer at Amazon': [['s3-mine.eu-west-1.elb.amazonaws.com'], 'lookup'],
    'a container on the other server': [['storage.example.invalid', { other: front, scan: { routes: [own] } }], 'recoverable'],
    'MinIO behind the proxy of its own server': [web({ routes: [own] }), 'recoverable'],
    'MinIO with its port published': [web({ containers: [published('minio', 9000)] }, ':9000'), 'recoverable'],
    'two containers that share one name': [web({ routes: [route(['minio-1', 'minio-2'], ['http://minio-1:9000', 'http://minio-2:9000'])] }), 'recoverable'],
    'web storage in an incomplete scan': [web({ routes: [own], incomplete: true }), 'relay'],
    'web storage with a router that was not understood': [web({ routes: [own], notUnderstood: [{ proxy: 'traefik', container: 'minio', router: 'files' }] }), 'relay'],
    'a route that was not understood': [web({ routes: [{ ...own, understood: false }] }), 'relay'],
    'web storage that is also routed to the lost server': [web({ routes: [route(['minio'], ['http://minio:9000', 'http://10.1.0.1:9000'])] }), 'relay'],
    'a second route to the lost server': [web({ routes: [own, route([], ['http://10.1.0.1:9000'])] }), 'relay'],
    'a proxy without a route for the name': [web({ proxies: [{ proxy: 'nginx', container: null, running: true }] }), 'relay'],
    'a proxy container that publishes the port': [web({ proxies: [{ proxy: 'caddy', container: 'caddy', running: true }], containers: [published('caddy', 9000)] }, ':9000'), 'relay'],
    'an unknown container on the web port': [web({ containers: [published('front', 443)] }), 'relay'],
    'another port than the published one': [web({ containers: [published('minio', 9001)] }, ':9000'), 'relay'],
    'a public address in the scan': [['storage.example.invalid', { other: front }], 'recoverable'],
    'a NAS added by its own address': [['10.2.0.4', { other: ['10.2.0.4', ['10.2.0.4']] }], 'recoverable'],
  };
  const seen = {}; for (const [name, [args]] of Object.entries(cases)) seen[name] = await outcome(...args);
  assert.deepEqual(seen, Object.fromEntries(Object.entries(cases).map(([name, [, expected]]) => [name, expected])));
});

test('only names of a provider itself count as a cloud', async () => {
  const lost = addServer('server-a', '10.1.0.1'), cloud = ['s3.amazonaws.com', 'bucket.s3.eu-central-1.amazonaws.com', 's3-us-west-2.amazonaws.com', 's3-external-1.amazonaws.com', 's3.dualstack.us-east-1.amazonaws.com', 's3-fips.us-gov-west-1.amazonaws.com', 's3express-use1-az4.us-east-1.amazonaws.com', 'bucket.vpce-1a2b.s3.us-east-1.vpce.amazonaws.com', 's3.fr-par.scw.cloud', 'fsn1.your-objectstorage.com'];
  const chosen = ['s3.eu-west-1.elb.amazonaws.com', 's3-mine.elb.eu-west-1.amazonaws.com', 's3.compute-1.amazonaws.com', 's3.lb.fr-par.scw.cloud', 's3.mine.scw.cloud'];
  const sites = [...cloud, ...chosen].map(host => { const siteId = addSite(host, lost); addBackup(siteId, addS3(host, 'https://' + host), 5); return siteId; });
  provenOn(addServer('server-h', '10.1.0.9')); const view = await serverImpact(lost);
  assert.deepEqual(sites.map(siteId => rowOf(view, siteId)).filter(row => row.result === 'recoverable').map(row => row.name), cloud);
});

test('a risk of two files is said once', async () => {
  const { lost } = world(), shelf = addTarget('Shelf', { host: '10.2.0.5', path: '/one' }), twin = addTarget('Twin', { host: '10.2.0.5', path: '/two' }), third = addTarget('Third', { host: '10.2.0.5', path: '/three' }), siteId = addSite('app', lost), base = addBackup(siteId, shelf, 9, { copies: [twin], chain: { id: 'c' } });
  addBackup(siteId, shelf, 5, { copies: [third], chain: { id: 'c', parent: base } });
  assert.deepEqual(rowOf(await storageImpact(shelf), siteId).risks, [{ code: 'same_machine' }]);
});

test('the restore order starts with what others need, keeps cycles together and leaves lost apps out', () => {
  const apps = [['db', 'recoverable'], ['shop', 'recoverable'], ['blog', 'atRisk'], ['loop-a', 'recoverable'], ['loop-b', 'unknown'], ['gone', 'lost'], ['web', 'recoverable'], ['data', 'atRisk']].map(([name, result]) => ({ id: name, name, result }));
  const needs = new Map([['shop', new Set(['db'])], ['blog', new Set(['db', 'shop'])], ['loop-a', new Set(['loop-b'])], ['loop-b', new Set(['loop-a'])], ['web', new Set(['gone'])]]);
  const order = restoreOrder(apps, { needs, databases: new Set(['db', 'data']), links: 'ok' });
  assert.deepEqual(order, { steps: [['db'], ['loop-a', 'loop-b'], ['shop'], ['data'], ['web'], ['blog']], blocked: ['gone'], links: 'ok' });
  const unscanned = restoreOrder(apps, { needs: new Map(), databases: new Set(['db']), links: 'never' });
  assert.deepEqual(unscanned.steps.flat(), ['db', 'blog', 'data', 'loop-a', 'loop-b', 'shop', 'web']);
});

test('a scan gives the order its direction and names what no app backs up', async () => {
  const { lost, nas } = world(), site = name => { const siteId = addSite(name, lost); addBackup(siteId, nas, 5); return siteId; };
  const web = site('web'), store = site('store');
  assert.equal((await serverImpact(lost)).order.links, 'never');
  const container = (name, image, links) => ({ name, image, links: { format: 1, project: null, service: null, networks: [], volumes: [], binds: [], links: [], dependsOn: [], ...links } });
  recordDiscoveredLinks(lost, { containers: [container('web', 'web:1', { links: ['store'], networks: ['net'] }), container('store', 'postgres:16', {}), container('cache', 'redis:7', { networks: ['net'] })] });
  const view = await serverImpact(lost);
  assert.equal(view.order.links, 'ok');
  assert.deepEqual(view.order.steps, [[store], [web]]);
  assert.deepEqual(rowOf(view, web).risks, [{ code: 'unowned', name: 'cache' }]);
});

test('a network that has the name of a container gives no direction', async () => {
  const { lost, nas } = world(), [first, last] = ['a-app', 'z-app'].map(name => { const siteId = addSite(name, lost); addBackup(siteId, nas, 5); return siteId; });
  recordDiscoveredLinks(lost, { containers: ['a-app', 'z-app'].map(name => ({ name, image: 'web:1', links: { format: 1, project: null, service: null, networks: ['z-app'], volumes: [], binds: [], links: [], dependsOn: [] } })) });
  assert.deepEqual((await serverImpact(lost)).order.steps, [[first], [last]]);
});

test('a slow address lookup or disk ends in Unknown instead of waiting', async () => {
  const { lost } = world(), siteId = addSite('slow', lost), folder = addSite('stuck', lost), lookup = hostResolver.lookup, statfs = folderReads.statfs;
  addBackup(siteId, addTarget('Slow', { host: 'slow.example.invalid' }), 5); addBackup(folder, addFolder('Stuck', '/srv/stuck'), 5);
  let calls = 0; const waiting = [];
  hostResolver.lookup = () => { calls++; return new Promise(resolve => waiting.push(() => resolve(['10.2.0.8']))); };
  folderReads.statfs = path => (path.includes('stuck') ? new Promise(resolve => waiting.push(() => resolve({ type: DISK }))) : statfs(path));
  impactLimits.readMs = 30;
  try {
    const view = await serverImpact(lost); await serverImpact(lost);
    assert.deepEqual([siteId, folder].map(value => brief(rowOf(view, value))), [['unknown', 'place'], ['unknown', 'place']]);
    assert.equal(calls, 1);
  } finally { for (const done of waiting) done(); hostResolver.lookup = lookup; folderReads.statfs = statfs; impactLimits.readMs = 3000; }
});

test('finished lookups are kept for a short time, so many slow names do not stay Unknown', async () => {
  const lost = addServer('server-0', '10.1.0.1', { addresses: ['8.8.8.8'] }), siteId = addSite('app', lost), lookup = hostResolver.lookup, calls = new Map(), queue = []; let running = 0;
  provenOn(addServer('server-h', '10.1.0.9'));
  for (let index = 1; index < 24; index++) addServer('server-' + index, `s${index}.example.invalid`, { addresses: [index === 2 ? '1.1.1.1' : '10.1.1.' + (index + 1)] });
  addBackup(siteId, addTarget('Far', { host: 'far.example.invalid' }), 5);
  const run = () => { while (running < 4 && queue.length) { const answer = queue.shift(); running++; setTimeout(() => { running--; answer(); run(); }, 20); } };
  hostResolver.lookup = host => { calls.set(host, (calls.get(host) ?? 0) + 1); return new Promise((resolve, reject) => { queue.push(() => (host === 's1.example.invalid' ? reject(new Error('not found')) : resolve(['1.1.1.1']))); run(); }); };
  Object.assign(impactLimits, { readMs: 60, keepMs: 60_000 });
  try {
    const results = []; for (let index = 0; index < 4; index++) results.push(rowOf(await serverImpact(lost), siteId).result);
    assert.deepEqual([results[0], results[3]], ['unknown', 'recoverable']);
    assert.equal(calls.get('far.example.invalid'), 1);
    assert.ok(calls.get('s1.example.invalid') > 1, 'a failed lookup is not kept');
    impactLimits.keepMs = -1; hostResolver.lookup = async () => ['8.8.8.8'];
    const now = Date.now; Date.now = () => now() + 61_000;
    try { assert.equal(rowOf(await serverImpact(lost), siteId).result, 'lost'); } finally { Date.now = now; }
  } finally { hostResolver.lookup = lookup; Object.assign(impactLimits, { readMs: 3000, keepMs: 0 }); }
});

function session(role) {
  const user = id(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, user + '@example.invalid', 'fixture', 'fixture', '[]', ago(1), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'csrf', Date.now() + HOUR, Date.now(), Date.now(), Date.now());
  return async (route, headers = {}, options = {}) => { const response = await fetch(base + route, { ...options, headers: { Cookie: 'dbm_session=' + token, ...headers } }), text = await response.text(); return { status: response.status, text, body: JSON.parse(text) }; };
}
const everything = () => JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('rate_limits','sessions') ORDER BY name").all().map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));

test('the API answers administrators and operators, hides places and writes nothing', async () => {
  const lost = addServer('server-a', 'secret-host.example.invalid', { addresses: ['10.1.0.1'] }), nas = addTarget('NAS', { host: '10.2.0.5', path: '/secret-folder' }), siteId = addSite('app', lost), busy = addSite('busy', lost);
  addBackup(siteId, nas, 5); provenOn(lost); addServer('server-n', '10.2.0.5');
  db.exec('BEGIN'); for (let index = 0; index < 1100; index++) addBackup(busy, nas, 1 + index / 1000); db.exec('COMMIT');
  db.prepare("INSERT INTO manager_backups(id,status,created_at,target_id,path) VALUES('kit','completed',?,?,?)").run(ago(5), nas, `sftp:${nas}:/secret-folder/kit`);
  const admin = session('admin'), operator = session('operator'), viewer = session('viewer'), url = `/impact?kind=server&id=${lost}`, before = everything();
  const seen = await admin(url), limited = await operator(url);
  assert.equal(seen.status, 200);
  assert.deepEqual(brief(rowOf(seen.body, siteId)), ['atRisk', 'kept', 'kit_unchecked']);
  assert.deepEqual([seen.body.dockNest, seen.body.kit.state], ['here', 'safe']);
  assert.equal(limited.status, 200);
  assert.deepEqual(brief(rowOf(limited.body, siteId)), ['atRisk', 'kept', 'kit_admin']);
  assert.deepEqual([limited.body.dockNest, limited.body.kit, limited.body.onServerId, limited.body.counts], [null, null, null, seen.body.counts]);
  for (const { text } of [seen, limited]) for (const secret of ['secret-host', 'secret-folder', '10.1.0.1', '10.2.0.5', '.enc', DOCK, 'synthetic']) assert.equal(text.includes(secret), false, secret);
  assert.equal(/kit"?:\{|unchecked/.test(limited.text), false);
  assert.equal((await admin(`/impact?kind=storage&id=${nas}`)).status, 200);
  assert.equal((await admin('/impact?kind=storage&id=env')).status, 200);
  const refused = await operator(`/impact?kind=storage&id=${nas}`);
  assert.deepEqual([refused.status, refused.body.code], [403, 'ADMIN_REQUIRED']);
  assert.equal((await operator(`/impact?kind=storage&id=${id()}`)).status, 403);
  assert.equal((await viewer(url)).status, 403);
  assert.equal((await fetch(base + url)).status, 401);
  assert.ok([401, 403].includes((await fetch(base + url, { headers: { Authorization: 'Bearer dn_' + 'x'.repeat(40) } })).status));
  for (const bad of ['', '?kind=server', '?kind=server&id=env', '?kind=server&id=1%27%20OR%201=1', `?kind=group&id=${lost}`, `?kind=server&id=${lost}&id=${lost}`, `?kind=server&id=${lost}&extra=1`]) { const answer = await admin('/impact' + bad); assert.deepEqual([answer.status, answer.body.code], [400, 'INVALID'], bad); }
  const missing = await admin(`/impact?kind=server&id=${id()}`);
  assert.deepEqual([missing.status, missing.body.error], [404, 'This was removed.']);
  assert.equal(everything(), before);
  db.exec('DELETE FROM manager_backups');
  assert.deepEqual(brief(rowOf((await operator(url)).body, siteId)), ['unknown', 'kit_admin']);
});

const lockApp = (siteId, { type = 'backup', details = {} } = {}) => db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,?,'recovery_required','stopped',?,?)").run(id(), siteId, type, ago(1), JSON.stringify(details));
const riskAt = async (ask, url, siteId) => { const answer = await ask(url); assert.equal(answer.status, 200); return [...brief(rowOf(answer.body, siteId)), answer.body.counts.recoverable]; };

test('the API never calls an app recoverable while it needs recovery', async () => {
  const { lost, home, nas } = world(), second = addTarget('Second', { host: '10.1.0.9' }), app = (name, serverId = lost) => { const siteId = addSite(name, serverId); addBackup(siteId, nas, 5, { copies: [second] }); return siteId; };
  const locked = app('locked'), restored = app('restored'), moved = app('test lock'), admin = session('admin'), operator = session('operator'), url = `/impact?kind=server&id=${lost}`;
  lockApp(locked); lockApp(restored, { type: 'restore', details: { targetServerId: home } }); lockApp(moved, { type: 'restore-test' });
  for (const ask of [admin, operator]) assert.deepEqual([await riskAt(ask, url, locked), await riskAt(ask, url, restored), await riskAt(ask, url, moved)], [['atRisk', 'kept', 'locked_lost', 1], ['atRisk', 'kept', 'locked', 1], ['recoverable', 'kept', 1]]);
  const moving = app('move lock'), both = app('two locks'); lockApp(moving, { details: { moveId: 'm' } }); lockApp(both); lockApp(both, { type: 'restore', details: { targetServerId: lost } });
  for (const siteId of [moving, both]) assert.equal((await riskAt(admin, url, siteId))[2], 'stuck_lost', 'only the lock of a backup can be restored elsewhere');
  assert.deepEqual(await riskAt(admin, `/impact?kind=storage&id=${nas}`, locked), ['atRisk', 'kept', 'locked', 1]);
});

test('the API puts an app at risk while its own job waits behind something on the server that does not end by itself', async () => {
  const { lost, home, nas } = world(), app = (name, serverId) => { const siteId = addSite(name, serverId); addBackup(siteId, nas, 5); return siteId; }, waiting = app('waiting', lost), other = app('other', home), jobId = id();
  const url = `/impact?kind=server&id=${lost}`;
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','queued','queued',?)").run(jobId, waiting, ago(1));
  assert.equal(jobClaimable(jobId), true);
  assert.deepEqual(await riskAt(session('admin'), url, waiting), ['recoverable', 'kept', 1]);
  const testId = id(), testJob = id();
  db.prepare("INSERT INTO restore_tests(id,site_id,backup_captured_at,server_id,trigger,limits,created_by,created_at,started_at) VALUES(?,?,?,?,'manual','{}','fixture',?,?)").run(testId, other, ago(5), lost, ago(1), ago(1));
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'restore-test','test_running','testing',?,?)").run(testJob, other, ago(1), JSON.stringify({ testId, targetServerId: lost }));
  assert.equal(jobClaimable(jobId), false);
  assert.deepEqual(await riskAt(session('admin'), url, waiting), ['recoverable', 'kept', 1]);
  db.prepare("UPDATE jobs SET status='completed' WHERE id=?").run(testJob); db.prepare("UPDATE restore_tests SET result='passed',cleanup='done',finished_at=? WHERE id=?").run(ago(0), testId);
  assert.equal(jobClaimable(jobId), true);
  const held = async (hold, free) => { hold(); assert.equal(jobClaimable(jobId), false); for (const role of ['admin', 'operator']) assert.deepEqual(await riskAt(session(role), url, waiting), ['atRisk', 'kept', 'waiting', 0]); free(); assert.equal(jobClaimable(jobId), true); assert.deepEqual(await riskAt(session('admin'), url, waiting), ['recoverable', 'kept', 1]); };
  const cleanup = state => () => db.prepare('UPDATE restore_tests SET cleanup=? WHERE id=?').run(state, testId), launchId = id(), launch = state => () => db.prepare('UPDATE site_launches SET state=? WHERE id=?').run(state, launchId);
  await held(cleanup('failed'), cleanup('acknowledged'));
  cleanup('pending')(); assert.equal(jobClaimable(jobId), false); assert.deepEqual(await riskAt(session('admin'), url, waiting), ['recoverable', 'kept', 1]); cleanup('done')();
  db.prepare("INSERT INTO site_launches(id,server_id,slug,source,domain,state,created_by,created_at,updated_at) VALUES(?,?,'app','git','app.example.invalid','running','fixture',?,?)").run(launchId, lost, ago(1), ago(1));
  assert.equal(jobClaimable(jobId), false); assert.deepEqual(await riskAt(session('admin'), url, waiting), ['recoverable', 'kept', 1]);
  await held(launch('needs_attention'), launch('removed'));
  lockApp(other, { type: 'restore', details: { targetServerId: lost } });
  assert.equal(jobClaimable(jobId), false);
  for (const role of ['admin', 'operator']) assert.deepEqual(await riskAt(session(role), url, waiting), ['atRisk', 'kept', 'waiting', 0]);
});

test('the API names an app that a Safe Edit still holds', async () => {
  const { lost, home, nas } = world(), siteId = addSite('edited', lost), done = addSite('done', lost), away = addSite('edited elsewhere', lost), admin = session('admin');
  for (const [site, result, serverId] of [[siteId, null, lost], [done, 'applied', lost], [away, null, home]]) { addBackup(site, nas, 5); const row = db.prepare('PRAGMA table_info(site_edits)').all().filter(column => column.notnull && column.dflt_value === null && column.name !== 'id').map(column => column.name), known = { site_id: site, server_id: serverId, state: result ? 'done' : 'needs_attention', created_at: ago(1) }; db.prepare(`INSERT INTO site_edits(id,result,${row.join()}) VALUES(?,?,${row.map(() => '?').join()})`).run(id(), result, ...row.map(name => known[name] ?? '{}')); }
  const url = `/impact?kind=server&id=${lost}`;
  assert.deepEqual([await riskAt(admin, url, siteId), await riskAt(admin, url, done), await riskAt(admin, url, away)], [['atRisk', 'kept', 'editing_lost', 1], ['recoverable', 'kept', 1], ['atRisk', 'kept', 'editing', 1]]);
});

test('the API judges what the surviving backup leaves out or cannot restore', async () => {
  const { lost, here, nas } = world(), admin = session('admin'), url = `/impact?kind=server&id=${lost}`, needed = [{ path: '/data', reason: 'external', requiredForRestore: true }], optional = [{ path: '/cache', reason: 'cache' }];
  const app = (name, ...manifests) => { const siteId = addSite(name, lost); for (const [index, [target, manifest]] of manifests.entries()) addBackup(siteId, target, 5 + index, { manifest }); return siteId; }, podman = { engine: 'podman', rootless: false };
  const cases = [
    [app('external', [nas, { excludedPaths: needed }]), ['atRisk', 'kept', 'external_storage']], [app('planned', [nas, { backupPlan: { coverage: { excludedPaths: needed } } }]), ['atRisk', 'kept', 'external_storage']],
    [app('optional', [nas, { excludedPaths: optional }]), ['recoverable', 'kept']], [app('newest is gone', [here, { excludedPaths: needed }], [nas, {}]), ['recoverable', 'kept']], [app('older leaves out', [here, {}], [nas, { excludedPaths: needed }]), ['atRisk', 'kept', 'external_storage']],
    [app('podman group', [nas, { runtime: podman, containers: [{}, {}] }]), ['atRisk', 'kept', 'unsupported']], [app('podman app', [nas, { runtime: podman, containers: [{}] }]), ['recoverable', 'kept']], [app('docker group', [nas, { containers: [{}, {}] }]), ['recoverable', 'kept']],
    [app('unreadable text', [nas, { excludedPaths: '/data' }]), ['atRisk', 'kept', 'external_storage']], [app('unreadable entry', [nas, { excludedPaths: [null] }]), ['atRisk', 'kept', 'external_storage']],
  ];
  const { body } = await admin(url);
  assert.deepEqual(cases.map(([siteId]) => brief(rowOf(body, siteId))), cases.map(([, expected]) => expected));
  assert.deepEqual(body.counts, { lost: 0, atRisk: 6, unknown: 0, recoverable: 4 });
});

test('the API judges a backup by what the server recorded about restoring it', async () => {
  const { lost, here, nas } = world(), url = `/impact?kind=server&id=${lost}`, app = (name, ...backups) => { const siteId = addSite(name, lost); for (const [index, [target, automaticRestore]] of backups.entries()) addBackup(siteId, target, 5 + index, { manifest: { automaticRestore } }); return siteId; };
  const cases = [
    ...[...RESTORE_REFUSALS].map(code => [app(code, [nas, code]), ['atRisk', 'kept', code]]),
    [app('accepted', [nas, 'accepted']), ['recoverable', 'kept']], [app('older', [nas]), ['unknown', 'unrecorded']], [app('not a code', [nas, 'anything']), ['unknown', 'unrecorded']], [app('not text', [nas, { fixed_ip: 1 }]), ['unknown', 'unrecorded']],
    [app('newest is gone', [here, 'accepted'], [nas]), ['unknown', 'unrecorded']], [app('newest was refused', [here, 'host_access'], [nas, 'accepted']), ['recoverable', 'kept']],
  ];
  const chained = addSite('chained', lost), base = addBackup(chained, nas, 9, { chain: { id: 'c' } }), link = { id: 'c', position: 1, parentBackupId: base.id, parentSha256: base.checksum };
  addBackup(chained, nas, 5, { chain: { id: 'c', parent: base }, manifest: { backupKind: 'incremental', chain: link, automaticRestore: 'fixed_ip' } }); cases.push([chained, ['atRisk', 'kept', 'fixed_ip']]);
  const locked = app('locked', [nas]); lockApp(locked); cases.push([locked, ['atRisk', 'kept', 'locked_lost']]);
  for (const role of ['admin', 'operator']) { const { body } = await session(role)(url); assert.deepEqual(cases.map(([siteId]) => brief(rowOf(body, siteId))), cases.map(([, expected]) => expected)); }
});

test('a finished backup keeps only a known answer about restoring it, and the API uses it', async t => {
  const { lost } = world(), url = `/impact?kind=server&id=${lost}`, admin = session('admin'), siteId = addSite('app', lost), original = { ...transport }; let recorded, kind;
  t.after(() => Object.assign(transport, original));
  transport.remote = async (_server, { operation }) => (operation === 'plan' ? { fingerprint: 'plan' } : operation === 'cleanup' ? { removed: true } : operation === 'list-staging' ? { root: '/var/lib/docknest', jobs: [] }
    : { remotePath: '/var/lib/docknest/job/payload.tar.gz', root: '/var/lib/docknest/job', manifest: { kind, complete: true, capturedAt: Date.now() / 1000, downtimeSeconds: 1, originalImages: [], architecture: 'amd64', containers: [], consistency: { status: 'passed' }, ...recorded } });
  transport.download = async (_server, _path, output) => { output.end(Buffer.from('authenticated fixture payload')); };
  const saved = async (outcome, type = 'docker') => {
    [recorded, kind] = [outcome, type]; enqueueBackup(siteId, 'test'); const job = claimJob(); await executeJob(job);
    const { status, details } = db.prepare('SELECT status,details FROM jobs WHERE id=?').get(job.id); assert.equal(status, 'completed', details);
    return JSON.parse(db.prepare('SELECT manifest FROM backups WHERE id=?').get(JSON.parse(details).backupId).manifest).automaticRestore;
  };
  assert.equal(await saved({ automaticRestore: 'fixed_ip' }), 'fixed_ip');
  assert.deepEqual((await riskAt(admin, url, siteId)).slice(0, 3), ['atRisk', 'kept', 'fixed_ip']);
  assert.equal(await saved({ automaticRestore: 'accepted' }, 'static'), 'accepted');
  assert.deepEqual((await riskAt(admin, url, siteId)).slice(0, 2), ['recoverable', 'kept']);
  for (const outcome of [{}, { automaticRestore: 'Static IP 192.0.2.7' }, { automaticRestore: ['fixed_ip'] }]) { assert.equal(await saved(outcome), undefined); assert.deepEqual((await riskAt(admin, url, siteId)).slice(0, 2), ['unknown', 'unrecorded']); }
});

test('the API puts an app at risk when an app it needs would be lost, as the restore order says', async () => {
  const { lost, here, nas } = world(), app = (name, target) => { const siteId = addSite(name, lost); if (target) addBackup(siteId, target, 5); return siteId; }, unsure = addTarget('Shelf', { host: '10.2.0.60' });
  const store = app('store', here), web = app('web', nas), front = app('front', nas), first = app('ring-a', nas), last = app('ring-b', nas), cloud = app('cloud', unsure), reader = app('reader', nas), pairA = app('pair-a', nas), pairB = app('pair-b', here);
  const container = (name, links) => ({ name, image: name + ':1', links: { format: 1, project: null, service: null, networks: [], volumes: [], binds: [], links, dependsOn: [] } });
  recordDiscoveredLinks(lost, { containers: [container('store', []), container('web', ['store']), container('front', ['web']), container('ring-a', ['ring-b']), container('ring-b', ['ring-a']), container('cloud', []), container('reader', ['cloud']), container('pair-a', ['pair-b']), container('pair-b', ['pair-a'])] });
  for (const role of ['admin', 'operator']) {
    const { body } = await session(role)(`/impact?kind=server&id=${lost}`);
    assert.deepEqual([web, pairA].map(siteId => rowOf(body, siteId).risks), [[{ code: 'needs_lost', name: 'store' }], [{ code: 'needs_lost', name: 'pair-b' }]]);
    assert.deepEqual(rowOf(body, front).risks, [{ code: 'needs_lost', name: 'store' }]);
    assert.deepEqual([store, web, front, first, last, cloud, reader, pairA, pairB].map(siteId => rowOf(body, siteId).result), ['lost', 'atRisk', 'atRisk', 'recoverable', 'recoverable', 'unknown', 'unknown', 'atRisk', 'lost']);
    assert.deepEqual(rowOf(body, reader).risks, [{ code: 'needs_unknown', name: 'cloud' }]);
    assert.deepEqual(new Set(body.order.needs.map(need => [need.siteId, need.needsId, need.state].join())), new Set([[web, store, 'lost'].join(), [front, store, 'lost'].join(), [reader, cloud, 'unknown'].join(), [pairA, pairB, 'lost'].join()]));
    assert.deepEqual([body.counts, body.apps.map(row => row.result)], [{ lost: 2, atRisk: 3, unknown: 2, recoverable: 2 }, ['lost', 'lost', 'atRisk', 'atRisk', 'atRisk', 'unknown', 'unknown', 'recoverable', 'recoverable']]);
  }
});

test('the API follows what an app needs to the app that is the real cause', async () => {
  const { lost, home, here, nas } = world(), names = new Map(), app = (name, manifest, options) => { const siteId = addSite(name, lost, options); addBackup(siteId, name === 'gone' ? here : nas, 5, { manifest }); names.set(name, siteId); return siteId; };
  const causes = { gone: 'needs_lost', stuck: 'needs_refused', outside: 'needs_refused', podman: 'needs_refused', fixed: 'needs_refused' }, manifests = { outside: { excludedPaths: [{ path: '/data', reason: 'external', requiredForRestore: true }] }, podman: { runtime: { engine: 'podman', rootless: false }, containers: [{}, {}] }, fixed: { automaticRestore: 'fixed_ip' } }, links = {};
  for (const cause of Object.keys(causes)) { app(cause, manifests[cause]); links[cause] = []; for (const [level, target] of [['near', cause], ['middle', 'near-' + cause], ['far', 'middle-' + cause]]) { app(`${level}-${cause}`); links[`${level}-${cause}`] = [target]; } }
  lockApp(names.get('stuck'));
  const unsure = addSite('unsure', lost); names.set('unsure', unsure); addBackup(unsure, addTarget('Shelf', { host: '10.2.0.60' }), 5); lockApp(unsure); app('near-unsure'); Object.assign(links, { unsure: [], 'near-unsure': ['unsure'] });
  app('ring-a'); app('ring-b'); app('ring-c'); Object.assign(links, { 'ring-a': ['ring-b'], 'ring-b': ['ring-c'], 'ring-c': ['ring-a', 'gone'] });
  app('untested', undefined, { tested: null }); app('reader'); app('far-reader'); Object.assign(links, { untested: [], reader: ['untested'], 'far-reader': ['reader'] });
  recordDiscoveredLinks(lost, { containers: Object.entries(links).map(([name, targets]) => ({ name, image: name + ':1', links: { format: 1, project: null, service: null, networks: [], volumes: [], binds: [], links: targets, dependsOn: [] } })) });
  const { body } = await session('operator')(`/impact?kind=server&id=${lost}`), risks = name => rowOf(body, names.get(name)).risks, order = name => body.order.needs.filter(need => need.siteId === names.get(name)).map(need => [need.needsId, need.state]);
  const expected = [...Object.keys(causes).flatMap(cause => ['near', 'middle', 'far'].map(level => [`${level}-${cause}`, cause])), ...['ring-a', 'ring-b', 'ring-c'].map(name => [name, 'gone'])];
  for (const [name, cause] of expected) { assert.deepEqual(risks(name), [{ code: causes[cause], name: cause }], name); assert.deepEqual(order(name), [[names.get(cause), cause === 'gone' ? 'lost' : 'refused']], name); }
  assert.deepEqual([brief(rowOf(body, unsure)), risks('near-unsure')], [['unknown', 'place', 'locked_lost'], [{ code: 'needs_refused', name: 'unsure' }]]);
  assert.deepEqual(['untested', 'reader', 'far-reader'].map(risks), [[{ code: 'never_tested' }], [], []]);
  assert.equal(body.order.needs.length, expected.length + 1);
  assert.deepEqual(body.counts, { lost: 1, atRisk: 24, unknown: 1, recoverable: 2 });
});

test('the API never calls an app recoverable when an app it needs is Unknown', async () => {
  const { lost, here, nas } = world(), sites = {}, app = (name, { target = nas, manifest, tested } = {}) => { sites[name] = addSite(name, lost, tested === undefined ? {} : { tested }); addBackup(sites[name], target, 5, { manifest }); };
  app('unsure', { manifest: { automaticRestore: undefined } }); app('gone', { target: here }); app('fixed', { manifest: { automaticRestore: 'fixed_ip' } });
  app('near'); app('far'); app('untested', { tested: null }); app('ring-a'); app('ring-b'); app('both-lost'); app('both-refused'); app('free'); app('behind', { manifest: { automaticRestore: undefined } }); app('through');
  const links = { unsure: [], gone: [], fixed: [], near: ['unsure'], far: ['near'], untested: ['unsure'], 'ring-a': ['ring-b'], 'ring-b': ['ring-a', 'unsure'], 'both-lost': ['unsure', 'gone'], 'both-refused': ['unsure', 'fixed'], free: [], behind: ['gone'], through: ['behind'] };
  recordDiscoveredLinks(lost, { containers: Object.entries(links).map(([name, targets]) => ({ name, image: name + ':1', links: { format: 1, project: null, service: null, networks: [], volumes: [], binds: [], links: targets, dependsOn: [] } })) });
  const unsure = { code: 'needs_unknown', name: 'unsure' }, gone = { code: 'needs_lost', name: 'gone' }, fixed = { code: 'needs_refused', name: 'fixed' };
  const expected = { near: ['unknown', [unsure]], far: ['unknown', [unsure]], untested: ['atRisk', [unsure, { code: 'never_tested' }]], 'ring-a': ['unknown', [unsure]], 'ring-b': ['unknown', [unsure]], 'both-lost': ['atRisk', [unsure, gone]], 'both-refused': ['atRisk', [unsure, fixed]], free: ['recoverable', []], behind: ['unknown', [gone]], through: ['atRisk', [{ code: 'needs_unknown', name: 'behind' }, gone]] };
  const byName = risks => [...risks].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.code.localeCompare(b.code));
  for (const role of ['admin', 'operator']) {
    const { body } = await session(role)(`/impact?kind=server&id=${lost}`);
    for (const [name, [result, risks]] of Object.entries(expected)) { const row = rowOf(body, sites[name]); assert.deepEqual([row.result, byName(row.risks)], [result, byName(risks)], name); }
    const { needs } = body.order, stateOf = name => needs.filter(need => need.siteId === sites[name]).map(need => need.state).sort();
    assert.deepEqual([stateOf('near'), stateOf('both-lost'), stateOf('through'), stateOf('behind'), stateOf('free')], [['unknown'], ['lost', 'unknown'], ['lost', 'unknown'], ['lost'], []]);
    assert.deepEqual(body.counts, { lost: 1, atRisk: 5, unknown: 6, recoverable: 1 });
  }
});

test('the API puts an app at risk when an app it needs failed its restore test or misses its key', async () => {
  const { lost, here, nas } = world(), sites = {}, app = (name, { target = nas, manifest, tested = 'passed' } = {}) => { sites[name] = addSite(name, lost, { tested }); addBackup(sites[name], target, 5, { manifest }); };
  app('failed', { tested: 'failed' }); app('keyless'); app('never', { tested: null }); app('gone', { target: here }); app('unsure', { tested: 'failed', manifest: { automaticRestore: undefined } });
  db.prepare("INSERT INTO app_keys(site_id,rule_id,location,fingerprint,first_seen_at) VALUES(?,'rule','env:KEY',?,?)").run(sites.keyless, 'a'.repeat(32), ago(900));
  const old = addSite('old', lost); sites.old = old; addBackup(old, nas, 8 * 24);
  const links = { failed: ['gone'], keyless: [], never: [], gone: [], unsure: [], old: [], near: ['keyless'], far: ['near'], both: ['failed'], calm: ['never', 'old'], 'near-unsure': ['unsure'], 'ring-a': ['ring-b', 'keyless'], 'ring-b': ['ring-a'] };
  for (const name of Object.keys(links)) if (!sites[name]) app(name);
  recordDiscoveredLinks(lost, { containers: Object.entries(links).map(([name, targets]) => ({ name, image: name + ':1', links: { format: 1, project: null, service: null, networks: [], volumes: [], binds: [], links: targets, dependsOn: [] } })) });
  const doubt = name => ({ code: 'needs_doubtful', name }), gone = { code: 'needs_lost', name: 'gone' };
  const expected = { failed: ['atRisk', [gone, { code: 'test_failed' }]], keyless: ['atRisk', [{ code: 'key_missing' }]], near: ['atRisk', [doubt('keyless')]], far: ['atRisk', [doubt('keyless')]], both: ['atRisk', [doubt('failed'), gone]], calm: ['recoverable', []], unsure: ['unknown', [{ code: 'test_failed' }]], 'near-unsure': ['atRisk', [doubt('unsure')]], 'ring-a': ['atRisk', [doubt('keyless')]], 'ring-b': ['atRisk', [doubt('keyless')]] };
  for (const role of ['admin', 'operator']) {
    const { body } = await session(role)(`/impact?kind=server&id=${lost}`);
    for (const [name, [result, risks]] of Object.entries(expected)) assert.deepEqual([rowOf(body, sites[name]).result, rowOf(body, sites[name]).risks], [result, risks], name);
    assert.deepEqual(body.order.needs.filter(need => need.siteId === sites.both).map(need => [need.needsId, need.state]), [[sites.failed, 'doubtful'], [sites.gone, 'lost']]);
    assert.equal(body.order.needs.some(need => need.siteId === sites.calm), false);
  }
});

test('the API limits how often it is asked and never repeats an internal error', async () => {
  const admin = session('admin'), url = `/impact?kind=server&id=${id()}`, logged = [], log = console.error;
  console.error = line => logged.push(line);
  db.exec('ALTER TABLE backup_chain_links RENAME TO hidden_links');
  try { const answer = await admin(url); assert.deepEqual([answer.status, answer.body], [500, { error: 'This could not be checked.', code: 'CHECK_FAILED' }]); }
  finally { db.exec('ALTER TABLE hidden_links RENAME TO backup_chain_links'); console.error = log; }
  assert.deepEqual(logged, ['The "If this goes down" check failed: ERR_SQLITE_ERROR']);
  for (let index = 1; index < 20; index++) assert.equal((await admin(url)).status, 404);
  const last = await admin(url);
  assert.deepEqual([last.status, last.body.error], [429, 'Too many checks. Try again in a minute.']);
});

test('changing where a server is forgets what a scan of the old address proved', async () => {
  const lost = addServer('server-a', '10.1.0.1'); provenOn(lost);
  const { forgetRouting, routingOf } = await import('../src/domains/facts.js');
  forgetDockLocation(id()); assert.equal(dockLocation().serverId, lost);
  forgetRouting(lost); forgetDockLocation(lost);
  assert.equal(routingOf(lost), null);
  assert.equal(dockLocation().serverId, null);
});

test('saving a new address or host key of a server through the API clears both proofs, and nothing else does', async () => {
  const admin = session('admin'), { routingOf } = await import('../src/domains/facts.js');
  const save = async (serverId, change) => {
    const row = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId), body = { name: row.name, host: row.host, port: row.port, username: row.username, hostKey: row.host_key, ...change };
    const { status } = await admin('/servers/' + serverId, { 'content-type': 'application/json', 'x-csrf-token': 'csrf', origin: 'http://127.0.0.1:3000' }, { method: 'PATCH', body: JSON.stringify(body) });
    return [status, Boolean(routingOf(serverId)), dockLocation().serverId === serverId];
  };
  const fresh = () => { db.exec("DELETE FROM servers; DELETE FROM settings"); const serverId = addServer('server-a', '10.1.0.5'); provenOn(serverId); return serverId; };
  assert.deepEqual(await save(fresh(), { name: 'renamed' }), [200, true, true]);
  assert.deepEqual(await save(fresh(), { host: '10.1.0.6' }), [200, false, false]);
  assert.deepEqual(await save(fresh(), { hostKey: hostKey(), hostKeyConfirmation: true }), [200, false, false]);
});

test('operators get neither the reason behind an unknown place nor kit storage names', async () => {
  const lost = addServer('server-a', '10.1.0.1'), cloud = addS3('Cloud', aws), box = addDrive('Kit drive', { backend: 'drive' }, { status: 'needs_reconnect' }), nas = addTarget('Shelf', { host: '10.2.0.60' }), known = addSite('known', lost), hidden = addSite('hidden', lost);
  provenOn(lost); addBackup(known, cloud, 5); addBackup(hidden, nas, 5);
  db.prepare("INSERT INTO manager_backups(id,status,created_at,target_id,path) VALUES('k','completed',?,?,?)").run(ago(5), box, `rclone:${box}:/kit`);
  const url = `/impact?kind=server&id=${lost}`, admin = await session('admin')(url), operator = await session('operator')(url);
  assert.deepEqual(rowOf(admin.body, known).risks, [{ code: 'kit_sign_in', name: 'Kit drive' }, { code: 'kit_unchecked' }]);
  assert.deepEqual(rowOf(operator.body, known).risks, [{ code: 'kit_admin' }]);
  assert.deepEqual([rowOf(admin.body, hidden).why, rowOf(operator.body, hidden).why, operator.body.dockNestWhy], ['network', 'admin', null]);
  assert.equal(operator.text.includes('Kit drive'), false);
});

test('300 apps with 50,000 backups are answered within the time budget', async () => {
  const { lost, home, here, nas } = world();
  const apps = Array.from({ length: 300 }, (_, index) => addSite('app-' + index, index % 2 ? home : lost, { config: { services: [] } })), pad = 'x'.repeat(2000);
  const put = { job: db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','done',?)"), backup: db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,1,?)'), copy: db.prepare("INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,created_at,updated_at) VALUES(?,?,?,'verified',?,?,?)") };
  const manifest = JSON.stringify({ automaticRestore: 'accepted', containers: [{ Name: '/app', Config: { Env: [pad] } }] });
  db.exec('BEGIN');
  for (let index = 0; index < 50_000; index++) {
    const siteId = apps[index % 300], backupId = `b-${index}`, at = ago(2 + Math.floor(index / 300) * 24);
    put.job.run(`j-${index}`, siteId, at);
    put.backup.run(backupId, siteId, `j-${index}`, at, `sftp:${here}:/b/${backupId}.enc`, 'a'.repeat(64), manifest, at);
    put.copy.run(backupId, nas, `sftp:${nas}:/b/${backupId}.enc`, at, at, at);
  }
  db.exec('COMMIT');
  for (const [name, read] of [['server', () => serverImpact(lost)], ['storage', () => storageImpact(here)]]) {
    let last = performance.now(), longest = 0;
    const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 1), started = performance.now(), view = await read(), took = performance.now() - started;
    longest = Math.max(longest, performance.now() - last); clearInterval(beat);
    assert.ok(longest < 1000, `${name} kept other requests waiting ${Math.round(longest)} ms`);
    assert.equal(view.counts.recoverable, name === 'server' ? 150 : 300, name);
    assert.ok(took < 2000, `${name} took ${Math.round(took)} ms`);
  }
});
