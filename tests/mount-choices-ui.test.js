import test from 'node:test';
import assert from 'node:assert/strict';
import { folderRow, folderRows, buildExclusions, orphanedChoices, reviewList, notInBackup, reattachFolders, emptyFolders, attachMappings, attachPending } from '../web/mounts/model.js';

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

test('a folder with parts left out cannot also be left out whole', () => {
  const app = folder('/srv/app', { excludedInside: [child.path] });
  const row = folderRow(app, [child], undefined);
  assert.deepEqual([row.options, row.locked, row.note], [['include'], true, 'Parts inside are left out']);
  assert.deepEqual(build([child], [app], pick(app, 'temporary')), { list: [child], changed: false });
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
    { path: '/mnt/media', label: 'External storage', effect: 'reattach after restore' },
    { path: child.path, label: child.reason, effect: 'reattach after restore' }]);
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
