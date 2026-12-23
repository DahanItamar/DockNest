import { listenAllowed } from './listen-allowed.js';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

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
const { serverImpact, storageImpact } = await import('../src/impact/report.js');
const { restoreOrder } = await import('../src/impact/order.js');
const { recordDiscoveredLinks } = await import('../src/server-links.js');
const { recordDockLocation, dockServerId } = await import('../src/dock-location.js');
const { discover, transport } = await import('../src/engine.js');
const listener = await listenAllowed(app), base = `http://127.0.0.1:${listener.address().port}/api`;
after(async () => { listener.close(); db.close(); await rm(root, { recursive: true, force: true }); });

const HOUR = 3600_000, DISK = 0xef53, NFS = 0x6969, DOCK = 'abcdef012345';
const ago = hours => new Date(Date.now() - hours * HOUR).toISOString();
let names = {}, folderTypes = {};
hostResolver.lookup = async host => { if (names[host] === undefined) throw new Error('not found'); return names[host]; };
folderReads.statfs = async folder => { const [, type] = Object.entries(folderTypes).find(([key]) => folder.includes(key)) ?? [folder, DISK]; if (type === null) throw new Error('unreadable'); return { type }; };
os.hostname = () => DOCK;

const TABLES = ['restore_test_steps', 'restore_tests', 'app_keys', 'site_move_steps', 'site_moves', 'backup_copies', 'backup_main_removed', 'storage_limit_operations', 'retention_operations', 'backup_verification_history', 'backup_verifications', 'backup_chain_links', 'backups', 'jobs', 'policies', 'site_storage', 'site_storage_copies', 'site_archives', 'sites', 'server_app_links', 'kit_checks', 'manager_backup_copies', 'manager_backups', 'storage_target_settings', 'storage_targets', 'servers', 'settings', 'rate_limits'];
for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all()) db.exec(`DROP TRIGGER "${name}"`);
beforeEach(() => { db.exec('PRAGMA foreign_keys=OFF'); for (const table of TABLES) db.exec(`DELETE FROM ${table}`); db.exec('PRAGMA foreign_keys=ON'); names = {}; folderTypes = {}; });

let keys = 0;
const hostKey = () => String(++keys).padStart(64, '0');
function addServer(name, host, { addresses = [host], key = hostKey() } = {}) {
  const serverId = id();
  db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at,status) VALUES(?,?,?,22,'root','synthetic',?,?,'connected')").run(serverId, name, host, key, ago(900));
  if (addresses) db.prepare('INSERT INTO settings VALUES(?,?)').run('domain_routes:' + serverId, JSON.stringify({ format: 1, addresses }));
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
  db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,?,?)').run(backupId, siteId, jobId, ago(hours), path, checksum, JSON.stringify(manifest ?? (link ? { backupKind: chain.parent ? 'incremental' : 'full', chain: link } : {})), verified, ago(hours));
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
  provenOn(home);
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
  assert.deepEqual(brief(rowOf(view, noBase)), ['lost', 'all_gone']);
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
  const { lost, home, nas } = world(), signIn = addDrive('Office drive', { backend: 'drive' }, { status: 'needs_reconnect' }), away = addTarget('Away', { host: '10.2.0.6' });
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
  const moving = at('moving', nas);
  db.prepare("INSERT INTO site_moves(id,site_id,source_server_id,target_server_id,state,options,preflight,preflight_hash,actor,created_at,updated_at) VALUES(?,?,?,?,'running','{}','{}','x','a',?,?)").run(id(), moving, lost, home, ago(1), ago(1));
  const view = await serverImpact(lost), risks = siteId => rowOf(view, siteId).risks;
  assert.deepEqual(risks(never), [{ code: 'never_tested' }]);
  assert.equal(rowOf(view, never).result, 'atRisk');
  assert.deepEqual(risks(failed), [{ code: 'test_failed' }]);
  assert.deepEqual(risks(later), []);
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
  const sharedKey = hostKey(), lost = addServer('server-a', 'a.example.invalid', { addresses: ['10.1.0.1'], key: sharedKey }), home = addServer('server-h', '10.1.0.9');
  names = { 'a.example.invalid': ['8.8.8.8'], 'files.example.invalid': ['8.8.8.8'], 'far.example.invalid': ['1.1.1.1'], 'both.example.invalid': ['10.2.0.7', '1.1.1.1'], 'mix.example.invalid': ['1.1.1.1', '10.1.0.1'] };
  provenOn(home);
  const targets = {
    sameHost: [addTarget('Same host', { host: 'A.example.invalid.' }), 'lost'],
    sameAddress: [addTarget('Same address', { host: 'files.example.invalid' }), 'lost'],
    oneOfTwo: [addDrive('One of two', { backend: 'webdav', endpoint: 'https://mix.example.invalid/dav' }), 'lost'],
    sameKey: [addTarget('Same key', { host: '10.2.0.3', key: sharedKey.toUpperCase() }), 'unknown'],
    drive: [addDrive('Drive', { backend: 'onedrive' }), 'recoverable'],
    aws: [addS3('Bucket', aws), 'recoverable'],
    r2: [addS3('R2', 'https://account.r2.cloudflarestorage.com'), 'recoverable'],
    machineAtAmazon: [addS3('MinIO', 'https://ec2-host.compute-1.amazonaws.com'), 'unknown'],
    lookalike: [addS3('Lookalike', 'https://notwasabisys.com'), 'unknown'],
    publicHost: [addDrive('Far', { backend: 'webdav', endpoint: 'https://far.example.invalid/dav' }), 'recoverable'],
    privateHost: [addDrive('Share', { backend: 'smb', host: '10.2.0.4', share: 's' }), 'recoverable'],
    both: [addTarget('Both', { host: 'both.example.invalid' }), 'recoverable'],
    loopback: [addS3('Loopback', 'http://127.0.0.1:9000'), 'unknown'],
    lookupFailed: [addTarget('Nameless', { host: 'missing.example.invalid' }), 'unknown'],
    dockerElsewhere: [addTarget('Bridge', { host: '172.18.0.4' }), 'recoverable'],
    disk: [addFolder('Disk', '/srv/disk'), 'recoverable'],
    network: [addFolder('Mounted', '/srv/nfs'), 'unknown'],
    unreadable: [addFolder('Unreadable', '/srv/broken'), 'unknown'],
    env: ['env', 'recoverable'],
  };
  folderTypes = { nfs: NFS, broken: null };
  const sites = Object.fromEntries(Object.entries(targets).map(([name, [targetId]]) => { const siteId = addSite(name, lost); addBackup(siteId, targetId, 5); return [name, siteId]; }));
  const results = async () => { const view = await serverImpact(lost); return Object.fromEntries(Object.keys(targets).map(name => [name, rowOf(view, sites[name]).result])); };
  assert.deepEqual(await results(), Object.fromEntries(Object.entries(targets).map(([name, [, expected]]) => [name, expected])));
  db.prepare('UPDATE settings SET value=? WHERE key=?').run(JSON.stringify({ format: 1, addresses: [] }), 'domain_routes:' + lost);
  const unscanned = await results();
  assert.deepEqual([unscanned.privateHost, unscanned.publicHost, unscanned.sameAddress, unscanned.aws, unscanned.disk], ['unknown', 'unknown', 'lost', 'recoverable', 'recoverable']);
});

test('a public storage address proves nothing when the server is only known by private addresses', async () => {
  const { lost } = world(), siteId = addSite('behind a router', lost);
  addBackup(siteId, addTarget('Far', { host: '1.1.1.1' }), 5);
  assert.deepEqual(brief(rowOf(await serverImpact(lost), siteId)), ['unknown', 'place']);
});

test('where DockNest runs decides about its own disk, and a stale or removed proof counts as unknown', async () => {
  const lost = addServer('server-a', '10.1.0.1'), other = addServer('server-b', '10.1.0.2'), siteId = addSite('local', lost), cloud = addS3('Cloud', aws);
  addBackup(siteId, 'env', 5);
  const bridge = addSite('bridge', lost); addBackup(bridge, addTarget('Bridge', { host: '172.18.0.4' }), 5);
  db.prepare("INSERT INTO manager_backups(id,status,created_at,target_id,path) VALUES('kit','completed',?,?,?)").run(ago(5), cloud, `s3:${cloud}:/kit`);
  db.prepare("INSERT INTO kit_checks(id,backup_id,requested_by,created_at,checked_at,result) VALUES('check','kit','a',?,?,'passed')").run(ago(4), ago(4));
  const look = async () => { const view = await serverImpact(lost); return [view.dockNest, brief(rowOf(view, siteId)).slice(0, 2).join(), brief(rowOf(view, bridge)).slice(0, 2).join()]; };
  assert.deepEqual(await look(), ['unknown', 'unknown,place', 'unknown,place']);
  provenOn(lost);
  assert.deepEqual(await look(), ['here', 'lost,all_gone', 'unknown,place']);
  provenOn(other);
  assert.deepEqual(await look(), ['elsewhere', 'recoverable,kept', 'recoverable,kept']);
  db.prepare("UPDATE settings SET value=json_set(value,'$.hostname','000000000000') WHERE key='docknest_location'").run();
  assert.deepEqual(await look(), ['unknown', 'unknown,place', 'unknown,place']);
  provenOn(id());
  assert.equal(dockServerId(), null);
  assert.deepEqual(await look(), ['unknown', 'unknown,place', 'unknown,place']);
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
  assert.equal(dockServerId(), null);
  transport.remote = async () => ({ containers: [{ id: DOCK + '1'.repeat(52), name: 'docknest', runtime: { engine: 'docker', rootless: false } }] });
  try {
    await discover(server);
    assert.equal(dockServerId(), null);
    await discover(server, { record: true });
    assert.equal(dockServerId(), serverId);
    assert.equal(dockServerId('000000000000'), null);
  } finally { transport.remote = remote; }
});

test('the recovery kit decides when DockNest is on the lost machine or not proven elsewhere', async () => {
  const lost = addServer('server-a', '10.1.0.1'), here = addTarget('On A', { host: '10.1.0.1' }), nas = addTarget('NAS', { host: '10.2.0.5' }), unsure = addTarget('By name', { host: 'missing.example.invalid' }), siteId = addSite('app', lost);
  addBackup(siteId, nas, 5); provenOn(lost);
  const kit = (kitId, targetId) => db.prepare("INSERT INTO manager_backups(id,status,created_at,target_id,path) VALUES(?,'completed',?,?,?)").run(kitId, ago(5), targetId, targetId ? `sftp:${targetId}:/kit` : null);
  const look = async () => { const view = await serverImpact(lost); return [view.kit.state, ...brief(rowOf(view, siteId))]; };
  assert.deepEqual(await look(), ['none', 'unknown', 'kit']);
  kit('local', null); assert.deepEqual(await look(), ['gone', 'unknown', 'kit']);
  kit('here', here); assert.deepEqual(await look(), ['gone', 'unknown', 'kit']);
  kit('unsure', unsure); assert.deepEqual(await look(), ['unknown', 'unknown', 'kit']);
  db.prepare('INSERT INTO manager_backup_copies VALUES(?,?,?,?)').run('here', nas, `sftp:${nas}:/kit`, ago(4));
  assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked']);
  const check = (result, hours) => db.prepare('INSERT INTO kit_checks(id,backup_id,requested_by,created_at,checked_at,result) VALUES(?,?,?,?,?,?)').run(id(), 'here', 'a', ago(hours), ago(hours), result);
  check('passed', 3); assert.deepEqual(await look(), ['safe', 'recoverable', 'kept']);
  check('failed', 2); assert.deepEqual(await look(), ['safe', 'atRisk', 'kept', 'kit_unchecked']);
  db.exec('DELETE FROM manager_backup_copies'); assert.equal((await look())[0], 'unknown');
  db.prepare("INSERT INTO settings VALUES('emergency_kits',?)").run(JSON.stringify([{ keyId: 'k', targetId: nas, path: `sftp:${nas}:/e`, createdAt: ago(1) }]));
  assert.equal((await look())[0], 'safe');
});

test('apps are counted on the machine they run on, through two entries, moves and archives', async () => {
  const lost = addServer('server-a', 'a.example.invalid', { addresses: ['10.1.0.1'] }), again = addServer('server-a again', '10.1.0.1', { addresses: null }), other = addServer('server-b', '10.1.0.2'), nas = addTarget('NAS', { host: '10.2.0.5' });
  provenOn(other);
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
  const { lost, home } = world(), target = addTarget('Shelf', { host: '10.3.0.1' }), nas = addTarget('Vault', { host: '10.3.0.2' }), twin = addTarget('Shelf two', { host: '10.3.0.1', path: '/other' }), inside = addTarget('Inside', { host: '10.3.0.1', path: '/Shelf/inner' });
  const nameless = addTarget('Nameless', { host: 'missing.example.invalid' }), net = addFolder('Mounted', '/srv/nfs'); folderTypes = { nfs: NFS };
  const site = (name, copies, options) => { const siteId = addSite(name, lost, options); addBackup(siteId, target, 5, { copies }); return siteId; };
  const safe = site('safe', [nas]), risky = site('risky', [nas], { tested: null }), none = site('none', []), near = site('near', [twin]), nested = site('nested', [inside]), unknown = site('unknown', [nameless]), mounted = site('mounted', [net]);
  const planned = addSite('planned', lost), unrelated = addSite('unrelated', lost); addBackup(planned, nas, 5); addBackup(unrelated, nas, 5);
  db.prepare('INSERT INTO site_storage_copies(site_id,target_id,retention,created_at) VALUES(?,?,NULL,?)').run(planned, target, ago(1));
  const view = await storageImpact(target);
  const expected = { [safe]: ['recoverable', 'kept'], [risky]: ['atRisk', 'kept', 'never_tested'], [none]: ['atRisk', 'none_left'], [near]: ['atRisk', 'kept', 'same_machine'], [nested]: ['atRisk', 'none_left'], [unknown]: ['unknown', 'place'], [mounted]: ['unknown', 'place'], [planned]: ['recoverable', 'kept'] };
  assert.deepEqual(Object.fromEntries(view.apps.map(row => [row.siteId, brief(row)])), expected);
  assert.deepEqual(view.apps.slice(0, 2).map(row => row.reason), ['none_left', 'none_left']);
  assert.equal(view.counts.lost, 0);
  assert.deepEqual([view.kit, view.dockNest, view.order, view.main, view.onServerId], [null, null, null, null, null]);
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
  const { lost, home } = world(), disk = addFolder('Disk', '/srv/one'), second = addFolder('Second disk', '/srv/two'), onHome = addTarget('On home', { host: '10.1.0.9' }), far = addTarget('Far', { host: '10.4.0.1' });
  const site = (name, copy) => { const siteId = addSite(name, lost); addBackup(siteId, disk, 5, { copies: [copy] }); return siteId; };
  const folders = site('folders', second), own = site('own', onHome), apart = site('apart', far), view = await storageImpact(disk);
  assert.deepEqual([folders, own, apart].map(siteId => rowOf(view, siteId).risks), [[{ code: 'same_machine' }], [{ code: 'same_machine' }], []]);
  assert.equal(view.onServerId, home);
  addBackup(apart, 'env', 4);
  assert.ok(rowOf(await storageImpact('env'), apart));
});

test('the restore order starts with what others need, keeps cycles together and leaves lost apps out', () => {
  const apps = [['db', 'recoverable'], ['shop', 'recoverable'], ['blog', 'atRisk'], ['loop-a', 'recoverable'], ['loop-b', 'unknown'], ['gone', 'lost'], ['web', 'recoverable'], ['data', 'atRisk']].map(([name, result]) => ({ id: name, name, result }));
  const needs = new Map([['shop', new Set(['db'])], ['blog', new Set(['db', 'shop'])], ['loop-a', new Set(['loop-b'])], ['loop-b', new Set(['loop-a'])], ['web', new Set(['gone'])]]);
  const order = restoreOrder(apps, { needs, databases: new Set(['db', 'data']), links: 'ok' });
  assert.deepEqual(order, { steps: [['db'], ['loop-a', 'loop-b'], ['shop'], ['data'], ['web'], ['blog']], blocked: ['gone'], links: 'ok', needs: [{ siteId: 'web', lostId: 'gone' }] });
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

function session(role) {
  const user = id(), token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO users(id,email,password_hash,totp_secret,recovery_codes,enrolled,created_at,name,role) VALUES(?,?,?,?,?,1,?,?,?)').run(user, user + '@example.invalid', 'fixture', 'fixture', '[]', ago(1), role, role);
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at,last_activity_at,created_at,authenticated_at) VALUES(?,?,?,?,?,?,?)').run(digest(token), user, 'csrf', Date.now() + HOUR, Date.now(), Date.now(), Date.now());
  return async (route, headers = {}) => { const response = await fetch(base + route, { headers: { Cookie: 'dbm_session=' + token, ...headers } }), text = await response.text(); return { status: response.status, text, body: JSON.parse(text) }; };
}
const everything = () => JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('rate_limits','sessions') ORDER BY name").all().map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));

test('the API answers administrators and operators, hides places and writes nothing', async () => {
  const lost = addServer('server-a', 'secret-host.example.invalid', { addresses: ['10.1.0.1'] }), nas = addTarget('NAS', { host: '10.2.0.5', path: '/secret-folder' }), siteId = addSite('app', lost), busy = addSite('busy', lost);
  addBackup(siteId, nas, 5); provenOn(lost);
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

test('the API limits how often it is asked and never repeats an internal error', async () => {
  const admin = session('admin'), url = `/impact?kind=server&id=${id()}`, logged = [], log = console.error;
  console.error = line => logged.push(line);
  db.exec('ALTER TABLE backup_chain_links RENAME TO hidden_links');
  try { const answer = await admin(url); assert.deepEqual([answer.status, answer.body], [500, { error: 'This could not be checked.', code: 'CHECK_FAILED' }]); }
  finally { db.exec('ALTER TABLE hidden_links RENAME TO backup_chain_links'); console.error = log; }
  assert.equal(logged.join().includes('backup_chain_links'), false);
  for (let index = 1; index < 20; index++) assert.equal((await admin(url)).status, 404);
  const last = await admin(url);
  assert.deepEqual([last.status, last.body.error], [429, 'Too many checks. Try again in a minute.']);
});

test('changing where a server is forgets what a scan of the old address proved', async () => {
  const lost = addServer('server-a', '10.1.0.1'); provenOn(lost);
  const { forgetRouting, routingOf } = await import('../src/domains/facts.js'), { forgetDockLocation } = await import('../src/dock-location.js');
  forgetDockLocation(id()); assert.equal(dockServerId(), lost);
  forgetRouting(lost); forgetDockLocation(lost);
  assert.equal(routingOf(lost), null);
  assert.equal(dockServerId(), null);
});

test('300 apps with 50,000 backups are answered within the time budget', async () => {
  const { lost, home, here, nas } = world();
  const apps = Array.from({ length: 300 }, (_, index) => addSite('app-' + index, index % 2 ? home : lost, { config: { services: [] } })), pad = 'x'.repeat(2000);
  const put = { job: db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup','completed','done',?)"), backup: db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,1,?)'), copy: db.prepare("INSERT INTO backup_copies(backup_id,target_id,path,status,verified_at,created_at,updated_at) VALUES(?,?,?,'verified',?,?,?)") };
  const manifest = JSON.stringify({ containers: [{ Name: '/app', Config: { Env: [pad] } }] });
  db.exec('BEGIN');
  for (let index = 0; index < 50_000; index++) {
    const siteId = apps[index % 300], backupId = `b-${index}`, at = ago(2 + Math.floor(index / 300) * 24);
    put.job.run(`j-${index}`, siteId, at);
    put.backup.run(backupId, siteId, `j-${index}`, at, `sftp:${here}:/b/${backupId}.enc`, 'a'.repeat(64), manifest, at);
    put.copy.run(backupId, nas, `sftp:${nas}:/b/${backupId}.enc`, at, at, at);
  }
  db.exec('COMMIT');
  for (const [name, read] of [['server', () => serverImpact(lost)], ['storage', () => storageImpact(here)]]) {
    const started = performance.now(), view = await read(), took = performance.now() - started;
    assert.equal(view.counts.recoverable, name === 'server' ? 150 : 300, name);
    assert.ok(took < 2000, `${name} took ${Math.round(took)} ms`);
  }
});
