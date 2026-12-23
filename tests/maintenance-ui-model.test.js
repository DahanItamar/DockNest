import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, alertCovered, checksDue, designReach, failedIds, firstCheck, inheritedDesign, publishCounts, publishResults, publishRun, publishSummary, rowOf } from '../web/maintenance/model.js';

const now = Date.parse('2026-12-23T12:00:00.000Z'), ago = minutes => new Date(now - minutes * 60_000).toISOString(), ahead = minutes => new Date(now + minutes * 60_000).toISOString();
const app = (status, extra = {}) => ({ siteId: 'a', name: 'Shop', status, oldDesign: false, lastKnown: null, onSince: ago(10), holder: null, checkedAt: ago(1), triedAt: ago(1), checkError: null, endsAt: null, nextTryAt: null, endError: null, request: null, publishedAt: null, publishError: null, setupError: null, canSetUp: true, job: null, waiting: null, ...extra });
const row = (value, options) => rowOf(value, { now, ...options });
const notes = view => view.notes.map(note => note.text);
const button = view => view.button && [view.button.text, view.button.disabled];

test('each status has one main action and only the actions that apply', () => {
  const cases = [
    [app('on', { holder: 'manual' }), ['Turn off', false], ['Change time limit', 'Publish design', 'Edit design', 'Check now']],
    [app('on_job'), null, ['Edit design', 'Check now']],
    [app('unknown', { lastKnown: 'on' }), ['Check now', false], ['Turn off', 'Publish design', 'Edit design']],
    [app('unknown', { lastKnown: 'not_set_up' }), ['Check now', false], ['Edit design']],
    [app('not_set_up'), ['Set up', false], ['Edit design', 'Check now']],
    [app('old_design', { oldDesign: true }), ['Publish', false], ['Turn on', 'Edit design', 'Check now']],
    [app('ready'), ['Turn on', false], ['Publish design', 'Edit design', 'Check now']],
    [app('not_needed'), null, []],
  ];
  for (const [value, main, more] of cases) {
    const view = row(value);
    assert.deepEqual([button(view), view.more], [main, more], value.status);
  }
});

test('a viewer gets no actions and only an administrator gets Set up', () => {
  for (const status of ['on', 'unknown', 'not_set_up', 'old_design', 'ready']) {
    const view = row(app(status), { canAct: false });
    assert.deepEqual([view.button, view.more], [null, []], status);
  }
  const operator = row(app('not_set_up', { canSetUp: false, setupError: 'no_host_nginx' }));
  assert.equal(operator.button, null);
  assert.deepEqual(notes(operator), ['Automatic setup needs nginx installed on the server itself. For another proxy, follow the setup guide.', 'An administrator can set it up.']);
  assert.equal(operator.notes[0].guide, true);
});

test('a page that is on explains its time limit and every failed end', () => {
  const on = extra => row(app('on', { holder: 'manual', ...extra }));
  assert.equal(on({}).label.text.startsWith('On since '), true);
  assert.deepEqual(notes(on({})), ['No time limit']);
  assert.match(notes(on({ endsAt: ahead(30) }))[0], /^Ends at /);
  const failed = on({ endsAt: ago(1), endError: 'unhealthy', nextTryAt: ahead(5) });
  assert.equal(failed.label.state, 'failed');
  assert.match(notes(failed)[0], /^The app did not pass its health check\. Next try at .+\.$/);
  assert.deepEqual(notes(on({ endsAt: ago(60), endError: 'unreachable' })), ['Not ended automatically. Check the app, then turn it off.']);
  const waiting = on({ endsAt: ago(1), waiting: 'job', job: { id: 'j', action: 'end', status: 'maintenance_queued' } });
  assert.deepEqual([button(waiting), notes(waiting)], [['Turn off', true], ['Time limit reached. Waiting for a job of this app to end.']]);
  const attention = on({ endsAt: ago(1), waiting: 'attention' });
  assert.deepEqual([button(attention), notes(attention)], [['Turn off', false], ['Time limit reached. A job of this app needs attention.']]);
});

test('work in progress disables the button and never claims the result', () => {
  const job = action => ({ id: 'j', action, status: 'maintenance_queued' });
  assert.deepEqual(button(row(app('ready', { job: job('on') }))), ['Turning on', true]);
  assert.deepEqual(button(row(app('on', { job: job('off') }))), ['Turning off', true]);
  assert.deepEqual(notes(row(app('ready', { job: job('on'), waiting: 'job' }))), ['Waiting for a job of this app to end.']);
  assert.deepEqual(button(row(app('old_design', { request: 'publish' }))), ['Publishing', true]);
  assert.deepEqual(button(row(app('not_set_up'), { settingUp: true })), ['Setting up', true]);
  assert.deepEqual(button(row(app('unknown', { request: 'check', checkedAt: null, triedAt: null }))), ['Checking', true]);
  assert.deepEqual(button(row(app('ready', { request: 'check' }))), ['Turn on', false]);
  assert.deepEqual(button(row(app('ready', { request: 'check' }), { asked: true })), ['Checking', true]);
});

test('a background check or publish never blocks Turn off', () => {
  for (const request of ['check', 'publish']) assert.deepEqual(button(row(app('on', { request }), { asked: true })), ['Turn off', false], request);
});

test('unknown keeps the last known state and time', () => {
  const view = row(app('unknown', { checkError: 'unreachable', lastKnown: 'ready', checkedAt: ago(85) }));
  assert.match(notes(view)[0], /^Last checked .+\. The server did not answer\.$/);
  assert.equal(notes(view)[1], 'Last known: ready');
  assert.deepEqual(notes(row(app('unknown', { checkedAt: null, triedAt: null }))), ['Not checked yet.']);
});

test('the page checks apps older than ten minutes and names the first check', () => {
  assert.equal(checksDue([app('ready')], now), false);
  assert.equal(checksDue([app('ready', { checkedAt: ago(11), triedAt: ago(11) })], now), true);
  assert.equal(checksDue([app('unknown', { checkedAt: ago(60), triedAt: ago(2) })], now), false);
  assert.equal(checksDue([app('ready', { checkedAt: null, triedAt: null, request: 'check' }), app('not_needed', { checkedAt: null, triedAt: null })], now), false);
  assert.equal(firstCheck([app('unknown', { checkedAt: null, triedAt: null, request: 'check' })]), true);
  assert.equal(firstCheck([app('ready')]), false);
});

test('publish results follow the server answer for each app', () => {
  const before = [app('old_design'), app('ready', { siteId: 'b', name: 'Wiki', publishedAt: ago(100) }), app('ready', { siteId: 'c', name: 'News' }), app('not_set_up', { siteId: 'd', name: 'Blog' }), app('not_needed', { siteId: 'e', name: 'Site' })];
  const run = publishRun(before);
  assert.deepEqual(publishResults(run, before, false).map(result => result.text), ['Waiting', 'Waiting', 'Waiting', 'Waiting', 'Waiting']);
  const after = [{ ...before[0], publishedAt: ago(0) }, before[1], { ...before[2], publishError: 'disk_full' }, { ...before[3], publishError: 'not_set_up' }, { ...before[4], publishError: 'static' }];
  const results = publishResults(run, after, true);
  assert.deepEqual(results.map(result => [result.name, result.text]), [['News', "The server's disk is full."], ['Shop', 'Published'], ['Wiki', 'Already up to date'], ['Blog', 'Not set up yet.'], ['Site', 'Static sites have no maintenance page.']]);
  assert.deepEqual(failedIds(results), ['c']);
  assert.deepEqual(publishSummary(results), { done: 5, total: 5, waiting: 0, failed: 1, end: '2 published, 1 failed, 2 skipped.' });
  assert.equal(publishSummary(publishResults(run, [{ ...before[0], request: 'publish' }], true)).end, '');
  assert.equal(publishSummary(publishResults(publishRun(before, ['a', 'b']), after, true)).end, 'All 2 apps are up to date.');
  assert.equal(publishCounts(before), '3 apps get their current page. 2 are skipped. Apps that are not in maintenance stay open to visitors.');
});

test('the inherited design and the apps a design reaches follow the server rules', () => {
  const shared = { title: 'Shared' }, blue = { title: 'Blue' }, own = [{ scope: 'client', id: 'c1', design: blue }];
  const clients = [{ id: 'c1', name: 'One', apps: ['a', 'b'] }, { id: 'c2', name: 'Two', apps: ['b'] }];
  assert.equal(inheritedDesign('a', { shared, own, clients }).design, blue);
  assert.deepEqual(inheritedDesign('b', { shared, own, clients }), { design: shared, source: 'shared', client: null, clientsDiffer: true });
  const designs = { apps: [{ id: 'a', source: 'client' }, { id: 'b', source: 'shared' }] };
  const apps = [app('old_design', { oldDesign: true }), app('ready', { siteId: 'b' })];
  assert.deepEqual(designReach('client', 'c1', apps, designs, clients), { used: 1, older: ['a'] });
  assert.deepEqual(designReach('shared', null, apps, designs, clients), { used: 1, older: [] });
});

test('the alert warning follows enabled and connected lines only', () => {
  const rule = extra => ({ nodes: [{ id: 'n', connectionId: 'x' }], rules: [{ nodeId: 'n', enabled: true, events: ['maintenance.needs_you'], sourceKind: 'docknest', sourceId: null, ...extra }] });
  assert.equal(alertCovered(rule(), app('ready'), 's'), true);
  assert.equal(alertCovered(rule({ sourceKind: 'site', sourceId: 'a' }), app('ready'), 's'), true);
  assert.equal(alertCovered(rule({ sourceKind: 'server', sourceId: 'other' }), app('ready'), 's'), false);
  assert.equal(alertCovered(rule({ enabled: false }), app('ready'), 's'), false);
  assert.equal(alertCovered({ ...rule(), nodes: [{ id: 'n', connectionId: null }] }, app('ready'), 's'), false);
  assert.deepEqual(LIMITS[0], ['', 'No time limit']);
});
