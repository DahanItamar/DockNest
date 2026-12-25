import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { pinText, imageIdFromTar, layersFromTar, manifestDigestFromTar } from '../scripts/pin-helper-runtime.js';
import { ensureRuntimeImage, verifiedTar, removeOldRuntimes, RuntimeImageRefused } from '../src/nas/runtime-image.js';
import { computeRuntimeMounts, hostFolders, hostSeconds, listedSources, prepareRuntime, requestPaths } from '../src/nas/runtime-prepare.js';
import { nothingSent } from '../src/lost-connection.js';
import { prepareHelper } from '../src/nas/run.js';
import { helperArgv } from '../src/nas/command.js';
import { MountRefused } from '../src/nas/mounts.js';
import { HELPER_RUNTIME_IMAGE_ID, HELPER_RUNTIME_TAR_SHA256, HELPER_RUNTIME_LAYERS, HELPER_RUNTIME_TAG, HELPER_RUNTIME_MANIFEST_DIGEST } from '../shared/helper-runtime.js';

const hex = seed => createHash('sha256').update(seed).digest('hex');
const sha = seed => 'sha256:' + hex(seed);
const imageId = sha('image'), runId = sha('manifest'), otherId = sha('other'), oldId = sha('old');
const layers = [sha('layer-1'), sha('layer-2')];
const directory = await mkdtemp(join(tmpdir(), 'docknest-runtime-'));

test('the repository pins nothing: a source build refuses the container runtime', () => {
  assert.equal(HELPER_RUNTIME_IMAGE_ID, null); assert.equal(HELPER_RUNTIME_TAR_SHA256, null); assert.equal(HELPER_RUNTIME_LAYERS, null); assert.equal(HELPER_RUNTIME_MANIFEST_DIGEST, null);
});

test('the pin script writes only valid values and only into the expected lines', async () => {
  const source = await readFile(new URL('../shared/helper-runtime.js', import.meta.url), 'utf8');
  const pinned = pinText(source, imageId, hex('tar'), layers, runId);
  assert.ok(pinned.includes(`export const HELPER_RUNTIME_IMAGE_ID = '${imageId}';`) && pinned.includes(`export const HELPER_RUNTIME_TAR_SHA256 = '${hex('tar')}';`));
  assert.ok(pinned.includes(`['${layers[0]}','${layers[1]}']`));
  assert.equal(pinText(pinned, otherId, hex('tar2'), [sha('x')], otherId).includes(imageId), false, 'pinning again replaces, never appends');
  for (const bad of ['docknest-helper-runtime:latest', 'sha256:' + 'A'.repeat(64), imageId + '\nexport const x = 1;', 'sha256:abc']) assert.throws(() => pinText(source, bad, hex('tar'), layers, runId), /image ID/);
  for (const bad of ['xyz', hex('tar').toUpperCase(), hex('tar') + '; rm']) assert.throws(() => pinText(source, imageId, bad, layers, runId), /checksum/);
  for (const bad of [null, [], ['x'], [sha('a') + "'];process.exit(1);['"]]) assert.throws(() => pinText(source, imageId, hex('tar'), bad, runId), /layers/);
  assert.throws(() => pinText('export const HELPER_RUNTIME_IMAGE_ID = 5;', imageId, hex('tar'), layers, runId), /not found/);
});

async function makeTar(name, manifest, blobs = {}) {
  const root = await mkdtemp(join(directory, name + '-'));
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
  const files = ['manifest.json'];
  for (const [file, content] of Object.entries(blobs)) { await writeFile(join(root, file), JSON.stringify(content)); files.push(file); }
  assert.equal(spawnSync('tar', ['-cf', 'image.tar', ...files], { cwd: root }).status, 0);
  return join(root, 'image.tar');
}
test('the image ID and layers come from the saved tar and exactly one image is accepted', async () => {
  assert.equal(imageIdFromTar(await makeTar('a', [{ Config: `blobs/sha256/${hex('image')}`, Layers: [] }])), imageId);
  assert.equal(imageIdFromTar(await makeTar('b', [{ Config: `${hex('image')}.json`, Layers: [] }])), imageId);
  const two = await makeTar('c', [{ Config: `blobs/sha256/${hex('a')}` }, { Config: `blobs/sha256/${hex('b')}` }]), named = await makeTar('d', [{ Config: 'latest' }]);
  assert.throws(() => imageIdFromTar(two), /exactly one/); assert.throws(() => imageIdFromTar(named), /SHA-256/);
  const config = `${hex('config')}.json`;
  assert.deepEqual(layersFromTar(await makeTar('e', [{ Config: config }], { [config]: { rootfs: { type: 'layers', diff_ids: layers } } })), layers);
  const bad = await makeTar('f', [{ Config: config }], { [config]: { rootfs: { diff_ids: ['bad'] } } });
  assert.throws(() => layersFromTar(bad), /layers/);
});

function fakeServer({ held = null, loadsAs = { id: runId, layers }, loadCode = 0, labelled = [] } = {}) {
  const tags = new Map(held ? [[HELPER_RUNTIME_TAG, held]] : []), removed = [], calls = [];
  const run = async argv => {
    calls.push(argv);
    const a = argv[0] === 'sudo' ? argv.slice(3) : argv;
    if (a[1] === 'image' && a[2] === 'inspect') { const image = tags.get(a.at(-1)); return image ? { code: 0, stdout: `${image.id}|${JSON.stringify(image.layers)}\n` } : { code: 1, stdout: '' }; }
    if (a[1] === 'image' && a[2] === 'ls') return { code: 0, stdout: [...labelled, 'not-an-id', '$(rm)'].join('\n') + '\n' };
    if (a[1] === 'image' && a[2] === 'rm') { removed.push(a[3]); return { code: 0, stdout: '' }; }
    return { code: 127, stdout: '' };
  };
  const client = { exec(command, _options, callback) {
    calls.push(['exec', command]);
    const stream = new PassThrough({ autoDestroy: false, emitClose: false }); stream.stderr = new PassThrough();
    stream.on('data', () => {});
    stream.on('finish', () => setImmediate(() => { if (loadCode === 0) tags.set(HELPER_RUNTIME_TAG, loadsAs); stream.emit('close', loadCode); }));
    callback(null, stream);
  } };
  return { run, client, calls, tags, removed };
}
const tarFile = join(directory, 'helper-runtime.tar');
await writeFile(tarFile, 'fake image tar bytes');
const tarSha256 = hex('fake image tar bytes');
const pinnedArgs = { layers, ids: [imageId, runId], tarPath: tarFile, tarSha256 };

test('an image already held with the pinned layers is used by the ID the server reports, with nothing sent', async () => {
  const server = fakeServer({ held: { id: runId, layers } });
  assert.deepEqual(await ensureRuntimeImage({ ...server, ...pinnedArgs }), { runId, loaded: false });
  assert.ok(!server.calls.some(call => call[0] === 'exec'));
});

test('a missing or different image is loaded from the checked tar, verified by layers, and old runtimes are removed', async () => {
  const server = fakeServer({ held: { id: otherId, layers: [sha('older')] }, labelled: [oldId, runId, otherId] });
  const result = await ensureRuntimeImage({ ...server, identity: 'sudo', ...pinnedArgs });
  assert.deepEqual(result, { runId, loaded: true });
  assert.equal(server.calls.find(call => call[0] === 'exec')[1], "'sudo' '-n' '--' 'docker' 'load'", 'one fixed argv, no shell string');
  assert.deepEqual(server.removed.sort(), [oldId, otherId].sort(), 'never the loaded image, never a non-ID line');
  assert.deepEqual(await ensureRuntimeImage({ ...fakeServer(), ...pinnedArgs }), { runId, loaded: true });
});

test('fail closed: wrong layers after load, failed load, unpinned build, damaged or missing tar', async () => {
  await assert.rejects(ensureRuntimeImage({ ...fakeServer({ loadsAs: { id: runId, layers: [sha('evil')] } }), ...pinnedArgs }), /pinned ID and layers/);
  await assert.rejects(ensureRuntimeImage({ ...fakeServer({ loadCode: 1 }), ...pinnedArgs }), /could not load/);
  await assert.rejects(ensureRuntimeImage({ ...fakeServer(), ...pinnedArgs, layers: null }), RuntimeImageRefused);
  await assert.rejects(ensureRuntimeImage({ ...fakeServer(), ...pinnedArgs, layers: [] }), RuntimeImageRefused);
  const server = fakeServer();
  await assert.rejects(ensureRuntimeImage({ ...server, ...pinnedArgs, tarSha256: hex('different') }), /pinned checksum/);
  assert.ok(!server.calls.some(call => call[0] === 'exec'), 'a tar that fails the checksum is never sent');
  await assert.rejects(verifiedTar({ tarPath: join(directory, 'missing.tar'), tarSha256 }), /missing/);
  await assert.rejects(verifiedTar({ tarPath: tarFile, tarSha256: null }), /no pinned/);
});

test('a lost connection is reported as it is, never as a missing image, folder or container', async () => {
  const lost = new Error('the connection is gone'), dead = async () => { throw lost; }, same = error => error === lost;
  const server = fakeServer();
  await assert.rejects(ensureRuntimeImage({ ...server, run: dead, ...pinnedArgs }), same);
  assert.ok(!server.calls.some(call => call[0] === 'exec'), 'nothing is loaded over a lost connection');
  await assert.rejects(removeOldRuntimes(dead, [], runId), same);
  const paths = { stagingRoot: '/mnt/tank/.docknest', composeFiles: [], configFiles: [] };
  for (const request of [{ operation: 'discover' }, { operation: 'capture', config: { ...paths, containers: ['app-web-1'] } }, { operation: 'capture', config: { ...paths, containers: [] } }])
    await assert.rejects(computeRuntimeMounts({ server: nasServer, request, run: dead, identity: 'sudo', nasKind: 'truenas' }), same);
  const later = async argv => { if (argv.includes('realpath')) throw lost; return { code: 0, stdout: '' }; };
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request: { operation: 'discover' }, run: later, identity: 'sudo', nasKind: 'truenas' }), same);
});

test('preparing the runtime: a failure means the command itself was not sent, and a stopped step ends as stopped', async () => {
  const closed = [], client = { destroy: () => closed.push('destroy'), end: () => closed.push('end') }, timedOut = Object.assign(new Error('no start'), { remoteReported: false, exitCode: null });
  const failed = await prepareRuntime(nasServer, { operation: 'test' }, {}, { connect: async () => client, makeRunner: () => { throw timedOut; } }).catch(error => error);
  assert.equal(failed, timedOut); assert.equal(nothingSent(failed), true); assert.deepEqual(closed, ['end']);
  closed.length = 0;
  const stop = new AbortController();
  const stopped = await prepareRuntime(nasServer, { operation: 'test' }, { signal: stop.signal }, { connect: async () => client, makeRunner: () => { stop.abort(); throw timedOut; } }).catch(error => error);
  assert.equal(stopped.aborted, true); assert.deepEqual(closed, ['destroy', 'end']);
  let prepared = 0;
  const early = new AbortController(), during = { connect: async () => { early.abort(); return client; }, makeRunner: () => { prepared++; throw timedOut; } };
  for (let round = 0; round < 2; round++) assert.equal((await prepareRuntime(nasServer, { operation: 'test' }, { signal: early.signal }, during).catch(error => error)).aborted, true, 'stopped during or before the sign-in');
  assert.equal(prepared, 0, 'nothing runs on the server for a step that was already stopped');
});

test('old runtime removal only touches labelled image IDs other than the current one', async () => {
  const server = fakeServer({ labelled: [oldId, runId] });
  assert.equal(await removeOldRuntimes(server.run, [], runId), 1);
  assert.deepEqual(server.removed, [oldId]);
});

test('the helper is run by the server-reported ID; a source build or an unpinned ID is refused', () => {
  const server = { id: 's1', username: 'admin', capabilities: JSON.stringify({ nas: { kind: 'truenas' }, helperRuntime: 'container' }) };
  assert.throws(() => prepareHelper(server, { operation: 'test' }, { runtimeMounts: ['/mnt/tank/.docknest'], runtimeImageId: runId }), /not pinned/);
  assert.throws(() => prepareHelper(server, { operation: 'test' }, { runtimeMounts: [], runtimeImageId: 'docknest-helper-runtime:release' }), /not pinned/);
  assert.throws(() => prepareHelper(server, { operation: 'test' }, { runtimeMounts: [], runtimeImageId: runId, allowedIds: [runId] }), /not pinned/, 'an allowedIds option is ignored');
  assert.ok(helperArgv({ runtime: 'container', operation: 'test', mounts: ['/mnt/tank/.docknest'], imageId: runId, allowedIds: [runId] }).includes(runId));
  assert.throws(() => helperArgv({ runtime: 'container', operation: 'test', mounts: [], imageId: sha('swapped-config'), allowedIds: [imageId, runId] }), /not pinned/);
});

function mountRunner(binds, containers = []) {
  return async argv => {
    const a = argv[0] === 'sudo' ? argv.slice(3) : argv;
    if (a[0] === 'realpath') return { code: 0, stdout: a.at(-1) + '\n' };
    if (a[0] === 'mkdir') return { code: 0, stdout: '' };
    if (a[1] === 'inspect') return { code: 0, stdout: binds.join('\n') + '\n' };
    if (a[1] === 'ps') return { code: 0, stdout: containers.join('\n') + '\n' };
    return { code: 127, stdout: '' };
  };
}
const nasServer = { id: 's1', username: 'admin', capabilities: JSON.stringify({ nas: { kind: 'truenas' }, helperRuntime: 'container', stagingBase: '/mnt/tank/.docknest' }) };

test('a folder that is left out of backups is never mounted into the helper, and the server describes it instead', async () => {
  const left = (source, mode) => ({ source, path: source, reason: 'x', mode, confirmed: { filesystem: 'nfs4', destinations: [{ container: 'app-web-1', destination: '/x' }] } });
  const config = { containers: ['app-web-1'], stagingRoot: '/mnt/tank/.docknest', composeFiles: [], configFiles: [], mountExclusions: [left('/mnt/remote/films', 'external'), left('/mnt/remote/dead', 'temporary'), { source: '/mnt/tank/apps/app/data', path: '/mnt/tank/apps/app/data/cache', reason: 'x' }] };
  const calls = [], answers = mountRunner(['/mnt/tank/apps/app/data', '/mnt/remote/films', '/mnt/remote/dead']);
  const run = async argv => {
    calls.push(argv); const a = argv.slice(3), path = a.at(-1);
    if (a[0] === 'cat') return { code: 0, stdout: 'TABLE' };
    if (a[0] !== 'timeout') return answers(argv);
    assert.deepEqual(a.slice(0, 4), ['timeout', '-s', 'KILL', '5'], 'a question about other storage always ends');
    if (path === '/mnt/remote/dead') return { code: 137, stdout: '' };
    if (path === '/') return { code: 1, stdout: '' };
    return { code: 0, stdout: a[4] === 'realpath' ? '/mnt/remote/films\n' : 'directory|1000|100|2775\n' };
  };
  for (const operation of ['capture', 'readiness']) {
    const absent = [];
    assert.deepEqual(await computeRuntimeMounts({ server: nasServer, request: { operation, config }, run, identity: 'sudo', nasKind: 'truenas', absent }), ['/mnt/tank/.docknest', '/mnt/tank/apps/app/data']);
    assert.deepEqual(absent, ['/mnt/remote/films', '/mnt/remote/dead']);
  }
  assert.ok(!calls.some(argv => argv.some(part => part.startsWith('/mnt/remote'))), 'preparing the helper never touches a left-out folder');
  assert.deepEqual(await hostFolders({ run, identity: 'sudo', sources: ['/mnt/remote/films', '/mnt/remote/dead'] }), { mountinfo: 'TABLE', folders: [{ source: '/mnt/remote/films', real: '/mnt/remote/films', stat: 'directory|1000|100|2775' }, { source: '/mnt/remote/dead', silent: true }] });
  assert.equal(await hostFolders({ run: async () => ({ code: 1, stdout: '' }), identity: 'root', sources: ['/x'] }), null);
});

test('the server is asked about its storage itself, wakes storage that mounts on demand, and a backup waits longer than a page', async t => {
  let clock = 0, table = 'ASLEEP'; t.mock.method(Date, 'now', () => clock);
  const asked = [], questions = kind => asked.filter(argv => argv[4] === 'stat' && argv.includes('-f') === (kind === 'filesystem') && argv.at(-1) !== '/');
  const server = (cost, { fresh = true, filesystem = true } = {}) => async argv => {
    asked.push(argv); const path = argv.at(-1), whole = argv.includes('-f');
    if (argv[0] === 'cat') return { code: 0, stdout: table };
    if (path === '/') return { code: (whole ? filesystem : fresh) ? 0 : 1, stdout: 'directory' };
    clock += cost;
    if (path.endsWith('/.')) return { code: 1, stdout: '' };
    if (whole) { if (path === '/mnt/usb') table = 'AWAKE'; return { code: path === '/mnt/broken' ? 1 : path === '/mnt/dead' ? 137 : 0, stdout: 'nfs' }; }
    return { code: 0, stdout: argv[4] === 'realpath' ? path : path === '/srv/film.mkv' ? 'regular file|0|0|644' : 'directory|0|0|700' };
  };
  const found = await hostFolders({ run: server(0), identity: 'root', sources: ['/mnt/usb', '/mnt/broken', '/mnt/dead', '/srv/film.mkv'] });
  assert.equal(found.mountinfo, 'AWAKE', 'the mount table is read after the storage woke up');
  assert.deepEqual(found.folders.map(folder => folder.stat ?? folder.silent), ['directory|0|0|700', undefined, true, 'regular file|0|0|644'], 'a private folder of another user is described, and a remembered answer never stands in for storage that does not answer');
  assert.ok(questions('folder').every(argv => argv.includes('--cached=never')));
  asked.length = 0; const plain = await hostFolders({ run: server(0, { fresh: false, filesystem: false }), identity: 'root', sources: ['/mnt/photos'] });
  assert.equal(plain.folders[0].stat, 'directory|0|0|700'); assert.equal(questions('filesystem').length, 0); assert.ok(questions('folder').every(argv => !argv.includes('--cached=never')), 'an option the server lacks is not used');
  const limits = async seconds => { asked.length = 0; clock = 0; await hostFolders({ run: server(12000), identity: 'root', sources: ['/mnt/usb'], seconds }); return asked.filter(argv => argv[0] === 'timeout' && argv.at(-1) !== '/').map(argv => argv[3]); };
  assert.deepEqual(await limits(30), ['30', '18', '6']); assert.deepEqual(await limits(), ['5', '5', '5']);
});

test('the folder list describes every folder of the chosen containers as the server sees it', async () => {
  const volume = '/var/lib/docker/volumes/films/_data', asked = [], answers = mountRunner(['/mnt/tank/apps/app/data', volume, '/etc/localtime', '/mnt/tank/apps/app/data']);
  const run = async argv => { asked.push(argv); return argv.includes('cat') ? { code: 0, stdout: 'TABLE' } : argv.includes('stat') ? { code: 0, stdout: 'directory|0|0|755' } : argv.includes('timeout') ? { code: 0, stdout: argv.at(-1) } : answers(argv); };
  assert.deepEqual(await listedSources({ run, identity: 'sudo', request: { operation: 'list-folders', containers: ['app-web-1', '--all'] } }), ['/mnt/tank/apps/app/data', volume]);
  const inspected = asked.find(argv => argv.includes('inspect')); assert.equal(inspected.at(-1), 'app-web-1'); assert.ok(!inspected.some(part => part.includes('"bind"')), 'named volumes are asked too');
  assert.deepEqual(await listedSources({ run: async () => ({ code: 1, stdout: '' }), identity: 'root', request: { containers: ['gone'] } }), []);
  assert.deepEqual([hostSeconds('capture'), hostSeconds('capture-stream'), hostSeconds('readiness'), hostSeconds('list-folders')], [30, 30, 5, 5]);
  assert.deepEqual(['edit-load', 'edit-check', 'edit-prepare', 'edit-apply', 'edit-rollback', 'edit-finish', 'edit-poll'].map(hostSeconds), [30, 30, 30, 30, 30, 30, 5]);
});

test('a backup call mounts the app folders and the staging base, and refuses a system folder as a whole', async () => {
  const request = { operation: 'capture', config: { containers: ['app-web-1'], stagingRoot: '/mnt/tank/.docknest', composeFiles: ['/mnt/tank/apps/app/compose.yaml'], configFiles: [] } };
  const mounts = await computeRuntimeMounts({ server: nasServer, request, run: mountRunner(['/mnt/tank/apps/app/data']), identity: 'sudo', nasKind: 'truenas' });
  assert.deepEqual(mounts, ['/mnt/tank/.docknest', '/mnt/tank/apps/app']);
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request, run: mountRunner(['/etc/app']), identity: 'sudo', nasKind: 'truenas' }), MountRefused);
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request: { ...request, config: { ...request.config, configFiles: ['/etc/app/.env'] } }, run: mountRunner([]), identity: 'sudo', nasKind: 'truenas' }), MountRefused);
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request, run: async () => ({ code: 1, stdout: '' }), identity: 'sudo', nasKind: 'truenas' }), MountRefused, 'Docker failing means no guess');
});

test('a maintenance check mounts the page folder of every app, skips refused folders and asks Docker for nothing', async () => {
  const app = directory => ({ id: directory, config: { stagingRoot: '/mnt/tank/.docknest', maintenance: { directory } } }), inspected = [], run = mountRunner([]);
  const request = { operation: 'maintenance-sync', apps: [app('/mnt/tank/pages/a'), app('/mnt/tank/pages/b'), app('/etc/pages'), null, { id: 'bare' }] };
  const mounts = await computeRuntimeMounts({ server: nasServer, request, run: async argv => { if (argv.includes('docker')) inspected.push(argv); return run(argv); }, identity: 'sudo', nasKind: 'truenas' });
  assert.deepEqual(mounts, ['/mnt/tank/.docknest', '/mnt/tank/pages/a', '/mnt/tank/pages/b', '/var/lib/docknest/incremental']); assert.deepEqual(inspected, []);
});

test('turning maintenance on or off needs only the page folder, so a container that is gone never blocks it', async () => {
  const run = mountRunner([]), request = { operation: 'maintenance', enabled: false, config: { stagingRoot: '/mnt/tank/.docknest', maintenance: { directory: '/mnt/tank/pages/a' }, containers: ['gone'] } };
  const mounts = await computeRuntimeMounts({ server: nasServer, request, run: async argv => argv.includes('docker') ? { code: 1, stdout: '' } : run(argv), identity: 'sudo', nasKind: 'truenas' });
  assert.deepEqual(mounts, ['/mnt/tank/.docknest', '/mnt/tank/pages/a', '/var/lib/docknest/incremental']);
});

test('every step that takes the lock of an app shares its folder, and a server where it cannot be made still works', async t => {
  const warned = t.mock.method(console, 'warn', () => {});
  const lock = '/var/lib/docknest/incremental', made = [], mountsOf = async (request, fails = false) => {
    let there = false;
    return computeRuntimeMounts({ server: nasServer, request, identity: 'sudo', nasKind: 'truenas', run: async argv => {
      if (argv.includes('mkdir')) { made.push(argv.at(-1)); there = !fails; return { code: fails ? 1 : 0, stdout: '' }; }
      return argv.at(-1) === lock && !there ? { code: 1, stdout: '' } : { code: 0, stdout: argv.includes('realpath') ? argv.at(-1) + '\n' : '' };
    } });
  };
  for (const request of [{ operation: 'maintenance' }, { operation: 'maintenance-sync', apps: [] }, { operation: 'self-heal-restart' }, { operation: 'edit-apply' }, { operation: 'incremental-commit' }, { operation: 'incremental-discard' }, { operation: 'capture-stream', incremental: { mode: 'full' } }]) assert.ok((await mountsOf(request)).includes(lock), request.operation);
  assert.deepEqual([...new Set(made)], [lock]); assert.equal(warned.mock.callCount(), 0);
  assert.ok(!(await mountsOf({ operation: 'capture-stream' })).includes(lock)); assert.deepEqual(await mountsOf({ operation: 'maintenance' }, true), ['/mnt/tank/.docknest']);
  assert.deepEqual(warned.mock.calls.map(call => call.arguments), [[`Server ${nasServer.id}: the folder for app locks cannot be made or shared, so steps on this server run without a shared lock.`]]);
  await mountsOf({ operation: 'maintenance' }, true); assert.equal(warned.mock.callCount(), 1, 'said once per server'); await mountsOf({ operation: 'maintenance' }); await mountsOf({ operation: 'maintenance' }, true); assert.equal(warned.mock.callCount(), 2, 'said again after it had worked');
});

test('a looking call skips what the deny-list refuses; names that are not container names are dropped', async () => {
  const mounts = await computeRuntimeMounts({ server: nasServer, request: { operation: 'discover' }, run: mountRunner(['/etc/nginx', '/mnt/tank/apps/a'], ['a'.repeat(64)]), identity: 'sudo', nasKind: 'truenas' });
  assert.deepEqual(mounts, ['/mnt/tank/.docknest', '/mnt/tank/apps/a']);
  const calls = [];
  await computeRuntimeMounts({ server: nasServer, request: { operation: 'capture', config: { containers: ['ok-1', '--all', 'a b', '$(x)'] } }, run: async argv => { calls.push(argv); const a = argv[0] === 'sudo' ? argv.slice(3) : argv; return { code: 0, stdout: a[0] === 'realpath' ? a.at(-1) + '\n' : '' }; }, identity: 'root', nasKind: 'truenas' });
  assert.deepEqual(calls.find(call => call[1] === 'inspect').slice(-1), ['ok-1']);
  assert.deepEqual(requestPaths(nasServer, { stagingBase: '/mnt/tank/x', config: { composeFiles: ['/a/b/c.yml', 5] } }, { stagingBase: '/mnt/tank/.docknest' }).sort(), ['/a/b', '/mnt/tank/.docknest', '/mnt/tank/x'].sort());
  const unraid = await computeRuntimeMounts({ server: { id: 'u', capabilities: '{}' }, request: { operation: 'discover' }, run: mountRunner([]), identity: 'root', nasKind: 'unraid' });
  assert.deepEqual(unraid, ['/boot/config/plugins/dockerMan/templates-user']);
});

test('the manifest digest comes from the tar index and exactly one manifest is accepted', async () => {
  const make = async (name, index) => {
    const root = await mkdtemp(join(directory, name + '-'));
    await writeFile(join(root, 'index.json'), JSON.stringify(index));
    assert.equal(spawnSync('tar', ['-cf', 'image.tar', 'index.json'], { cwd: root }).status, 0);
    return join(root, 'image.tar');
  };
  assert.equal(manifestDigestFromTar(await make('m1', { manifests: [{ digest: runId }] })), runId);
  const two = await make('m2', { manifests: [{ digest: runId }, { digest: otherId }] }), bad = await make('m3', { manifests: [{ digest: 'x' }] });
  assert.throws(() => manifestDigestFromTar(two), /exactly one/); assert.throws(() => manifestDigestFromTar(bad), /exactly one/);
  const source = await readFile(new URL('../shared/helper-runtime.js', import.meta.url), 'utf8');
  assert.throws(() => pinText(source, imageId, hex('tar'), layers, 'nope'), /manifest digest/);
  assert.ok(pinText(source, imageId, hex('tar'), layers, runId).includes(`export const HELPER_RUNTIME_MANIFEST_DIGEST = '${runId}';`));
});

test('both image stores are accepted when the ID is pinned, and a swapped-config image with the same layers is refused', async () => {
  for (const id of [imageId, runId]) assert.deepEqual(await ensureRuntimeImage({ ...fakeServer({ held: { id, layers } }), ...pinnedArgs }), { runId: id, loaded: false });
  const swappedHeld = fakeServer({ held: { id: sha('swapped-config'), layers }, loadsAs: { id: sha('swapped-config'), layers } });
  await assert.rejects(ensureRuntimeImage({ ...swappedHeld, ...pinnedArgs }), /pinned ID and layers/);
  assert.ok(swappedHeld.calls.some(call => call[0] === 'exec'), 'a held image that is not genuine is replaced by loading the checked tar');
  await assert.rejects(ensureRuntimeImage({ ...fakeServer({ loadsAs: { id: sha('swapped-config'), layers } }), ...pinnedArgs }), /pinned ID and layers/);
  await assert.rejects(ensureRuntimeImage({ ...fakeServer(), ...pinnedArgs, ids: [] }), RuntimeImageRefused);
});


function pathRunner(links, binds = [], missing = []) {
  const calls = [];
  const run = async argv => {
    calls.push(argv);
    const a = argv[0] === 'sudo' ? argv.slice(3) : argv;
    if (a[0] === 'realpath') { const path = a.at(-1); return missing.includes(path) ? { code: 1, stdout: '' } : { code: 0, stdout: (links[path] ?? path) + '\n' }; }
    if (a[0] === 'mkdir') { const index = missing.indexOf(a.at(-1)); if (index >= 0) missing.splice(index, 1); return { code: 0, stdout: '' }; }
    if (a[1] === 'inspect') return { code: 0, stdout: binds.join('\n') + '\n' };
    return { code: 127, stdout: '' };
  };
  return { run, calls };
}
test('a link from an app folder to a system folder is refused where it points; looking calls skip it', async () => {
  const request = { operation: 'capture', config: { containers: ['app-1'], stagingRoot: '/mnt/tank/.docknest' } };
  const evil = pathRunner({ '/mnt/tank/apps/app': '/etc/ssh' }, ['/mnt/tank/apps/app']);
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request, run: evil.run, identity: 'sudo', nasKind: 'truenas' }), MountRefused);
  assert.ok(evil.calls.some(call => call.includes('realpath') && call.includes('-e') && call.includes('--')), 'fixed argv: realpath -e --');
  const looking = await computeRuntimeMounts({ server: nasServer, request: { operation: 'discover' }, run: pathRunner({ '/mnt/tank/apps/app': '/etc/ssh' }, ['/mnt/tank/apps/app']).run, identity: 'sudo', nasKind: 'truenas' });
  assert.deepEqual(looking, ['/mnt/tank/.docknest']);
});

test('a missing folder is refused, except DockNest\'s own staging folder, which is created owner-only', async () => {
  const request = { operation: 'capture', config: { containers: ['app-1'], stagingRoot: '/mnt/tank/.docknest' } };
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request, run: pathRunner({}, ['/mnt/tank/gone'], ['/mnt/tank/gone']).run, identity: 'sudo', nasKind: 'truenas' }), /does not exist/);
  const fresh = pathRunner({}, [], ['/mnt/tank/.docknest']);
  assert.deepEqual(await computeRuntimeMounts({ server: nasServer, request, run: fresh.run, identity: 'sudo', nasKind: 'truenas' }), ['/mnt/tank/.docknest']);
  assert.deepEqual(fresh.calls.find(call => call.includes('mkdir')), ['sudo', '-n', '--', 'mkdir', '-p', '-m', '700', '--', '/mnt/tank/.docknest']);
});

test('the host clock, name files and the Docker socket are left out instead of refusing a backup', async () => {
  const request = { operation: 'capture', config: { containers: ['app-1'], stagingRoot: '/mnt/tank/.docknest' } };
  const binds = ['/etc/localtime', '/etc/timezone', '/etc/hosts', '/var/run/docker.sock', '/run/docker.sock', '/mnt/tank/apps/app/data'];
  assert.deepEqual(await computeRuntimeMounts({ server: nasServer, request, run: pathRunner({}, binds).run, identity: 'sudo', nasKind: 'truenas' }), ['/mnt/tank/.docknest', '/mnt/tank/apps/app/data']);
  await assert.rejects(computeRuntimeMounts({ server: nasServer, request, run: pathRunner({}, ['/etc/ssh']).run, identity: 'sudo', nasKind: 'truenas' }), MountRefused, 'any other system folder still refuses');
});

test('server edits make the next call check the image again', async () => {
  const { forgetRuntime } = await import('../src/nas/runtime-prepare.js');
  assert.equal(forgetRuntime('s1'), false, 'forgetting an unknown server is harmless');
});

test('a folder reached through a link is mounted from where it points, at the path the helper uses', async () => {
  const request = { operation: 'capture', config: { containers: ['app-1'], stagingRoot: '/mnt/tank/.docknest' } };
  const run = pathRunner({ '/mnt/tank/apps/app': '/mnt/tank/real/app' }, ['/mnt/tank/apps/app']).run;
  const mounts = await computeRuntimeMounts({ server: nasServer, request, run, identity: 'sudo', nasKind: 'truenas' });
  assert.deepEqual(mounts, ['/mnt/tank/.docknest', { src: '/mnt/tank/real/app', dst: '/mnt/tank/apps/app' }]);
  const argv = helperArgv({ runtime: 'container', operation: 'capture', mounts, imageId: runId, allowedIds: [runId] });
  assert.ok(argv.includes('type=bind,src=/mnt/tank/real/app,dst=/mnt/tank/apps/app,bind-propagation=rslave'), 'src is the resolved path, dst the original');
  assert.ok(argv.includes('type=bind,src=/mnt/tank/.docknest,dst=/mnt/tank/.docknest,bind-propagation=rslave'));
  const { computeMounts } = await import('../src/nas/mounts.js');
  assert.deepEqual(computeMounts([{ src: '/a/real', dst: '/a/link' }, { src: '/a/real/sub', dst: '/a/link/sub' }]), [{ src: '/a/real', dst: '/a/link' }]);
  assert.equal(computeMounts([{ src: '/a/real', dst: '/a/link' }, { src: '/b/other', dst: '/a/link/sub' }]).length, 2);
  assert.throws(() => computeMounts([{ src: '/etc/ssh', dst: '/mnt/tank/x' }]), MountRefused);
  assert.throws(() => computeMounts([{ src: '/mnt/tank/x', dst: '/etc/ssh' }]), MountRefused);
});
