import test from 'node:test';
import assert from 'node:assert/strict';
import { folderRow, folderRows, buildExclusions, needsPartsConfirmed, orphanedChoices, reviewList, notInBackup, reattachFolders, emptyFolders, attachMappings, attachPending } from '../web/mounts/model.js';

const confirm = (filesystem, destination) => ({ filesystem, destinations: [{ container: 'web', destination }] });
const folder = (source, extra = {}) => ({ source, type: 'bind', destinations: [{ container: 'web', destination: '/data' }], filesystem: 'ext4', network: false, choice: 'include', suggestedChoice: 'include', canInclude: true, canExclude: true, reason: null, excludedInside: [], changed: null, confirm: confirm('ext4', '/data'), ...extra });
const media = folder('/mnt/media', { filesystem: 'nfs4', network: true, choice: null, suggestedChoice: 'external', canInclude: false, confirm: confirm('nfs4', '/media') });
const saved = { source: '/mnt/media', path: '/mnt/media', reason: 'Kept on the media server', mode: 'external', confirmed: confirm('nfs4', '/media') };
const child = { source: '/srv/app', path: '/srv/app/thumbs', reason: 'Made again by the app' };
const build = (stored, folders, picks = {}, removed = []) => buildExclusions(stored, folderRows(folders, stored, picks), removed);
const pick = (item, choice) => ({ [item.source]: { choice, confirm: item.confirm } });

test('an undecided folder never shows Include, and a suggestion is not applied by itself', () => {
  const row = folderRow(media, [], undefined);
  assert.deepEqual([row.value, row.state, row.options], ['', 'undecided', ['external', 'temporary']]);
  assert.deepEqual(build([], [media, folder('/srv/cache', { suggestedChoice: 'temporary' })]), { list: [], changed: false });
});

test('a choice is saved with the confirmation of the server and a plain reason', () => {
  const result = build([], [media], pick(media, 'external'));
  assert.equal(result.changed, true);
  assert.deepEqual(result.list, [{ source: '/mnt/media', path: '/mnt/media', reason: 'Kept on its own storage', mode: 'external', confirmed: media.confirm }]);
});

test('saved exclusions stay identical without a change, child paths included', () => {
  const stored = [saved, child];
  const result = build(stored, [media, folder('/srv/app', { excludedInside: [child.path] })]);
  assert.equal(result.changed, false);
  assert.deepEqual(result.list, stored);
  assert.equal(build(stored, [media], pick(media, 'external')).changed, false);
  assert.equal(build(stored, [], {}).list.length, 2);
});

test('leaving a whole folder out replaces only the parts left out inside it, and only after the person picks it', () => {
  const app = folder('/srv/app', { excludedInside: [child.path] }), other = { source: '/srv/other', path: '/srv/other/raw', reason: 'Kept elsewhere', requiredForRestore: true }, stored = [saved, child, other];
  const row = folderRow(app, stored, undefined);
  assert.deepEqual([row.value, row.options, row.locked, row.note], ['include', ['include', 'external', 'temporary'], false, 'Parts inside are left out']);
  assert.deepEqual(build(stored, [app]), { list: stored, changed: false });
  for (const mode of ['external', 'temporary']) {
    assert.equal(folderRow(app, stored, { choice: mode, confirm: app.confirm }).note, 'Replaces the parts left out inside');
    const result = build(stored, [app], pick(app, mode));
    assert.deepEqual([result.changed, result.list.slice(0, 2), result.list.length], [true, [saved, other], 3]);
    assert.deepEqual([result.list[2].source, result.list[2].path, result.list[2].mode], ['/srv/app', '/srv/app', mode]);
  }
  assert.deepEqual(build(stored, [app], pick(app, 'include')), { list: stored, changed: false }, 'going back to Include keeps the parts');
  const share = { ...media, source: '/mnt/media', excludedInside: ['/mnt/media/raw'] }, part = { source: '/mnt/media', path: '/mnt/media/raw', reason: 'x' };
  assert.deepEqual([folderRow(share, [part]).state, folderRow(share, [part]).options], ['undecided', ['external', 'temporary']], 'a network folder with parts left out has a way forward');
  assert.deepEqual(build([part], [share], pick(share, 'external')).list.map(item => item.path), ['/mnt/media']);
});

test('Temporary data is offered only when nothing inside the folder is included', () => {
  const outer = folder('/srv/work', { foldersInside: ['/srv/work/keep'] }), inner = folder('/srv/work/keep');
  const first = picks => folderRows([outer, inner], [], picks)[0];
  assert.deepEqual(first({}).options, ['include', 'external']);
  assert.deepEqual(first(pick(inner, 'temporary')).options, ['include', 'external', 'temporary']);
  assert.equal(first({ ...pick(outer, 'temporary') }).note, 'Holds /srv/work/keep, which is included');
  assert.equal(first({ ...pick(outer, 'temporary'), ...pick(inner, 'external') }).note, null);
});

test('a SQLite file in a folder is named when the folder is left out', () => {
  const app = folder('/srv/app', { sqliteFile: '/srv/app/app.db' });
  assert.equal(folderRow(app, [], undefined).note, null);
  assert.equal(folderRow(app, [], { choice: 'temporary', confirm: app.confirm }).note, 'Holds a SQLite database: /srv/app/app.db');
  const unnamed = folder('/srv/app', { sqliteInside: true });
  assert.equal(folderRow(unnamed, [], undefined).note, null);
  assert.equal(folderRow(unnamed, [], { choice: 'temporary', confirm: unnamed.confirm }).note, 'Holds a SQLite database', 'someone who is not an administrator is warned without the file name');
});

test('older parts that were never confirmed are confirmed only by the person', () => {
  const stored = { mountExclusions: [child], mountExclusionsConfirmed: false }, changed = build([child], [media], pick(media, 'external'));
  assert.equal(needsPartsConfirmed(stored, changed), true);
  assert.equal(needsPartsConfirmed({ ...stored, mountExclusionsConfirmed: true }, changed), false);
  assert.equal(needsPartsConfirmed(stored, build([child], [media])), false, 'an edit that changes no folder asks nothing');
  assert.equal(needsPartsConfirmed({ mountExclusions: [], mountExclusionsConfirmed: false }, changed), false);
  const app = folder('/srv/app'); assert.equal(needsPartsConfirmed(stored, build([child], [app], pick(app, 'temporary'))), false, 'the whole-folder choice replaced the only part');
  assert.equal(needsPartsConfirmed(undefined, changed), false);
});

test('a changed folder is confirmed again only by a new choice', () => {
  const moved = { ...media, filesystem: 'cifs', confirm: confirm('cifs', '/media'), changed: 'The storage changed.' };
  assert.deepEqual([folderRow(moved, [saved], undefined).value, folderRow(moved, [saved], undefined).state], ['', 'changed']);
  assert.deepEqual(build([saved], [moved]), { list: [saved], changed: false });
  assert.equal(folderRow(moved, [], pick(media, 'external')[media.source]).state, 'changed');
  assert.deepEqual(build([], [moved], pick(media, 'external')), { list: [], changed: false });
  assert.deepEqual(build([saved], [moved], pick(moved, 'external')).list, [{ ...saved, confirmed: moved.confirm }]);
});

test('Include removes a choice, and a choice for a folder that is gone is removed only on request', () => {
  const cache = folder('/srv/cache'), entry = { source: '/srv/cache', path: '/srv/cache', reason: 'x', mode: 'temporary', confirmed: cache.confirm };
  assert.deepEqual(build([entry, child], [cache], pick(cache, 'include')), { list: [child], changed: true });
  assert.deepEqual(orphanedChoices([cache], [saved, entry, child], []), [saved]);
  assert.deepEqual(build([saved, entry], [cache], {}, [saved.source]), { list: [entry], changed: true });
});

test('the review list names what is left out and what still needs a choice', () => {
  assert.deepEqual(reviewList([saved, child], folderRows([folder('/srv/a', { canInclude: false, choice: null })], [], {})), [
    { path: '/mnt/media', text: 'External storage' }, { path: child.path, text: child.reason }, { path: '/srv/a', text: 'Not chosen yet' }]);
});

test('backup details read old and malformed records', () => {
  assert.deepEqual(notInBackup({ backupPlan: { coverage: { excludedPaths: [saved, { ...child, requiredForRestore: true }, null, 'x', {}] } } }), [
    { path: '/mnt/media', label: 'External storage', effect: 'reattach during restore' },
    { path: child.path, label: child.reason, effect: 'reattach during restore' }]);
  for (const manifest of [null, {}, { excludedPaths: 'x' }, { excludedPaths: [null] }]) assert.deepEqual(notInBackup(manifest), []);
});

test('a restore attaches every external folder and leaves old plans alone', () => {
  const old = { externalFolders: [{ path: child.path, filesystem: null, destinations: [] }], temporaryFolders: [] };
  assert.deepEqual([reattachFolders(old), emptyFolders(old), reattachFolders({})], [[], [], []]);
  assert.equal(attachPending(old, {}), false);
  const plan = { mappings: {}, externalFolders: [{ path: '/mnt/media', filesystem: 'nfs4', destinations: [] }, ...old.externalFolders] };
  const typed = { '/mnt/media': ' /var/lib/docker-backup-manager/external-restore/media ' };
  assert.equal(attachPending(plan, {}), false);
  assert.equal(attachPending(plan, typed), true);
  const mappings = attachMappings(plan, typed, {});
  assert.deepEqual(mappings, { externalReadOnly: [{ capturedPath: '/mnt/media', source: typed['/mnt/media'].trim() }] });
  assert.equal(attachPending({ ...plan, mappings }, {}), false);
  assert.equal(attachPending({ ...plan, mappings }, { '/mnt/media': '' }), true);
});
