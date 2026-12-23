import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildIndex, search, slashOpens, normalize } from '../web/map/find/find-model.js';
import { peekFor, peekedView, peekedLayer, nodeKey, openPeek, movedPeek, detailsPeek, ownChoice, changesView, needsExportView, exportPeek, peekSentences, peekLine, peekReturn } from '../web/map/peek.js';
import { attentionList, appFacts, appProblems, storageReason, serverReason } from '../web/map/attention.js';
import { ALL, NONE } from '../web/map/map-groups.js';

const root = await mkdtemp(join(tmpdir(), 'docknest-map-find-'));
Object.assign(process.env, { DATA_DIR: root, MASTER_KEY_FILE: join(root, 'master.key'), SETUP_TOKEN_FILE: join(root, 'setup.token'), NODE_ENV: 'test', BACKUP_STORAGE: 'unconfigured' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
const { db, id } = await import('../src/db.js');
const { appBackupStates } = await import('../src/app-backup-state.js');
after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });

const index = buildIndex({
  apps: [{ id: '2', name: 'wiki', server: 'server-b' }, { id: '1', name: 'wiki', server: 'server-a' }, { id: '3', name: 'team-wiki', server: 'server-a' }, { id: '4', name: 'oldwiki' }, { id: '5', name: 'מערכת הזמנות', server: 'server-a' }],
  servers: [{ id: 's', name: 'wiki' }],
  storage: [{ id: 't', name: 'Wiki archive' }],
  domains: [{ id: 'wiki.example.invalid', name: 'wiki.example.invalid', app: 'wiki' }],
  groups: [{ id: 'g', name: 'Wikis', apps: 2 }],
});
const found = text => search(index, text).map(item => item.type + ':' + item.id);

test('matches rank exact, then prefix, then word start, then inside; then by type, name and server', () => {
  assert.deepEqual(found('wiki'), ['app:1', 'app:2', 'server:s', 'storage:t', 'domain:wiki.example.invalid', 'group:g', 'app:3', 'app:4']);
});
test('duplicate names are told apart by their server, and a server name helps find an app last', () => {
  assert.deepEqual(search(index, 'wiki').slice(0, 2).map(item => item.line), ['App on server-a', 'App on server-b']);
  assert.deepEqual(found('wiki server-b'), ['app:2']);
  assert.equal(search(index, 'oldwiki')[0].line, 'App, not on a server');
});
test('Hebrew names match, also with direction marks, and nothing matches an unknown text', () => {
  assert.deepEqual(found('הזמנות'), ['app:5']);
  assert.deepEqual(found('\u200fמערכת\u200e'), ['app:5']);
  assert.equal(normalize('ＷＩＫＩ'), 'wiki');
  assert.deepEqual(found('zzz'), []);
  assert.deepEqual(found('   '), []);
});

test('slash opens find only outside fields, dialogs and menus', () => {
  const page = open => ({ querySelector: () => (open ? {} : null) }), plain = { closest: () => null };
  const press = (extra = {}, open = false) => slashOpens({ key: '/', target: plain, ...extra }, page(open));
  assert.equal(press(), true);
  assert.equal(press({ ctrlKey: true }), false);
  assert.equal(press({ metaKey: true }), false);
  assert.equal(press({ altKey: true }), false);
  assert.equal(press({ isComposing: true }), false);
  assert.equal(press({ defaultPrevented: true }), false);
  assert.equal(press({ key: 'a' }), false);
  assert.equal(press({ target: { closest: () => ({}) } }), false);
  const field = (tag, type) => ({ closest: selector => (selector.split(',').some(part => part.startsWith(tag) && !part.includes(':not([type=' + type + '])')) ? {} : null) });
  for (const type of ['radio', 'checkbox', 'button']) assert.equal(press({ target: field('input', type) }), true, type);
  for (const tag of ['button', 'select']) assert.equal(press({ target: field(tag) }), true, tag);
  for (const type of ['text', 'search', 'password', 'number']) assert.equal(press({ target: field('input', type) }), false, type);
  assert.equal(press({ target: field('textarea') }), false);
  assert.equal(press({ target: { isContentEditable: true, closest: () => null } }), false);
  assert.equal(press({}, true), false);
});

const groups = [{ id: 'g', name: 'Media' }, { id: 'o', name: 'Client' }], siteGroup = { a: { id: 'g' } };
const saved = { collapsed: ['g'], filter: 'o' }, base = { layer: 'apps', view: saved, siteGroup };
const app = { type: 'app', id: 'a', name: 'photos' }, before = { t: { x: 1, y: 2, k: 1 }, mode: 'held', sel: { type: 'node', key: 'site:z' }, held: null };
const show = (item, previous = null, extra = {}) => openPeek(previous, { item, change: peekFor(item, base), before, ...extra });

test('showing a match changes only what hides it, and dropping it gives back the saved view', () => {
  const peek = show(app);
  assert.deepEqual(peekFor(app, base), { layer: null, filter: ALL, expand: ['g'] });
  assert.deepEqual(peekSentences(peek, groups), ['Opened the group Media.', 'Showing all groups.']);
  assert.deepEqual(peekedView(saved, peek), { collapsed: [], filter: ALL });
  assert.equal(peekedView(saved, null), saved);
  assert.deepEqual(saved, { collapsed: ['g'], filter: 'o' });
  assert.equal(peekFor({ type: 'storage', id: 't' }, base).layer, 'backups');
  assert.equal(peekFor({ type: 'domain', id: 'd' }, base).layer, 'domains');
  assert.equal(peekFor({ type: 'alert', id: 'n' }, base).layer, 'alerts');
  assert.equal(peekFor({ type: 'storage', id: 't' }, { ...base, layer: 'backups' }).layer, null);
  assert.equal(changesView(show({ type: 'server', id: 's', name: 'server-a' })), false);
  assert.equal(peekLine(show({ type: 'server', id: 's', name: 'server-a' }), groups), 'Showing server-a.');
  assert.equal(peekFor({ type: 'group', id: 'g', name: 'Media' }, base).filter, 'g');
  assert.equal(nodeKey(app), 'site:a');
  assert.equal(nodeKey({ type: 'group', id: 'g' }), null);
});

test('the temporary view keeps where it started and gives back position and selection', () => {
  const first = show(app), second = show({ type: 'storage', id: 't', name: 'Main' }, first, { before: { t: 'later' } });
  assert.equal(second.before, before);
  assert.deepEqual([first.n, second.n], [1, 2]);
  assert.deepEqual(peekReturn(first), { sel: before.sel, position: { t: before.t, mode: 'held' } });
  assert.equal(peekReturn(first, { panned: true }).position, null);
  assert.equal(peekReturn(movedPeek(first)).position, null);
  assert.equal(show(app, movedPeek(first)).moved, true);
  assert.equal(show(app, first, { panned: true }).moved, true);
  assert.equal(movedPeek(null), null, 'a drag without a temporary view marks nothing');
  assert.equal(detailsPeek(first, true).details, true);
  assert.equal(detailsPeek(null, true), null);
});

test('a choice made by hand ends that part of the temporary view and its sentence', () => {
  const peek = show({ type: 'storage', id: 't', name: 'Main' });
  assert.deepEqual(peekSentences(peek, groups), ['Showing the Backups layer.']);
  assert.deepEqual(peekSentences(ownChoice(peek, 'layer'), groups), []);
  const inside = show(app);
  assert.deepEqual(peekSentences(ownChoice(inside, 'filter'), groups), ['Opened the group Media.']);
  assert.deepEqual(peekSentences(ownChoice(inside, 'group', 'g'), groups), ['Showing all groups.']);
  assert.equal(ownChoice(null, 'layer'), null);
});

test('an export keeps the visible group filter and nothing else of the temporary view', () => {
  const match = show({ type: 'group', id: 'g', name: 'Media' }), exporting = exportPeek(match, 'svg');
  assert.equal(needsExportView(match), true);
  assert.deepEqual(peekedView(saved, exporting), { collapsed: ['g'], filter: 'g' });
  const storage = show({ type: 'storage', id: 't', name: 'Main' });
  assert.equal(peekedLayer('apps', storage), 'backups');
  assert.equal(peekedLayer('apps', exportPeek(storage, 'png')), 'apps');
  assert.deepEqual(peekedView(saved, exportPeek(storage, 'png')), saved);
  assert.equal(needsExportView(null), false);
});

test('searching 300 apps and 300 domains stays far below a frame', () => {
  const many = buildIndex({
    apps: Array.from({ length: 300 }, (_, i) => ({ id: String(i), name: 'service-' + i, server: 'server-a' })),
    domains: Array.from({ length: 300 }, (_, i) => ({ id: 'd' + i, name: `s${i}.example.invalid`, app: 'service-' + i })),
  });
  const times = ['s', 'se', 'ser', 'serv', 'service-2'].map(text => { const start = performance.now(); search(many, text); return performance.now() - start; }).sort((a, b) => a - b);
  assert.ok(times[2] < 100, 'median search took ' + times[2] + ' ms');
});

test('the attention list uses the rules of the badges', () => {
  const server = { id: 's', name: 'server-a', status: 'error' }, sites = [
    { id: 'ok', name: 'ok' }, { id: 'lost', name: 'lost' }, { id: 'locked', name: 'locked' }, { id: 'review', name: 'review', reviewDue: true }, { id: 'keys', name: 'keys' },
  ];
  const facts = site => appFacts(site, { connected: site.id !== 'lost', key: site.id === 'keys' ? 'red' : 'amber', state: site.id === 'locked' ? { locked: true, failedBackupJob: { status: 'failed' } } : {} });
  const list = attentionList({
    groups: [{ server, sites }], appFacts: facts,
    storage: [{ id: 'drive', name: 'Drive', needsReconnect: true, lastTestFailedAt: '2026-01-01', status: 'needs_reconnect' }, { id: 'fine', name: 'Fine', status: 'connected' }, { id: 'new', name: 'New', status: 'unchecked' }],
    domains: [{ id: 'bad.example.invalid' }, { id: 'good.example.invalid' }], domainStatus: name => (name.startsWith('bad') ? 'failed' : 'success'),
    alerts: [{ id: 'n', name: 'Chat', needsConnection: true }, { id: 'm', name: 'Mail', lastSend: 'ok' }],
  });
  assert.deepEqual(list.map(item => [item.id, item.reasons]), [['s', ['Needs attention']], ['lost', ['Not connected']], ['locked', ['Needs recovery']], ['review', ['Needs review']], ['keys', ['A key is missing from the last backup']], ['drive', ['Needs sign-in']], ['bad.example.invalid', ['Failed']], ['n', ['Needs a connection']]]);
  assert.deepEqual(list.filter(item => item.type === 'app').map(item => item.id).filter(name => appProblems(facts({ id: name })).length), ['lost', 'locked']);
  assert.equal(serverReason({ status: 'unchecked' }), '');
  assert.equal(storageReason({ lastTestFailedAt: '2026-01-01', status: 'connected' }), 'Last test failed');
});

test('a locked app and a failed app stay listed behind more than 1,000 newer backups', () => {
  const at = minute => new Date(Date.parse('2026-01-01T00:00:00Z') + minute * 60_000).toISOString(), serverId = id();
  db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, 'server-a', 'a.example.invalid', 22, 'root', 'synthetic', '0'.repeat(64), at(0));
  const addSite = name => { const siteId = id(); db.prepare('INSERT INTO sites(id,server_id,name,config,created_at) VALUES(?,?,?,?,?)').run(siteId, serverId, name, '{}', at(0)); return { id: siteId, name }; };
  const addJob = (siteId, minute, status) => { const jobId = id(); db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at) VALUES(?,?,'backup',?,?,?)").run(jobId, siteId, status, status, at(minute)); return jobId; };
  const locked = addSite('locked'), failed = addSite('failed'), busy = addSite('busy');
  addJob(locked.id, 1, 'recovery_required'); addJob(failed.id, 2, 'failed');
  db.exec('BEGIN');
  for (let index = 0; index < 1100; index++) db.prepare('INSERT INTO backups(id,site_id,job_id,captured_at,path,size,checksum,manifest,pinned,verified,created_at) VALUES(?,?,?,?,?,1,?,?,0,1,?)').run(id(), busy.id, addJob(busy.id, 10 + index, 'completed'), at(10 + index), 'folder:main:/x/' + index, 'a'.repeat(64), '{}', at(10 + index));
  db.exec('COMMIT');
  const states = Object.fromEntries(appBackupStates().map(state => [state.siteId, state]));
  const list = attentionList({ groups: [{ server: null, sites: [locked, failed, busy] }], appFacts: site => appFacts(site, { connected: true, state: states[site.id] }), domainStatus: () => '' });
  assert.deepEqual(list.map(item => [item.name, item.reasons]), [['locked', ['Needs recovery']], ['failed', ['Last backup failed']]]);
});
