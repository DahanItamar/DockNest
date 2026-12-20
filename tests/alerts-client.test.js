import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EVENTS,
  EVENTS_FOR,
  EVENT_LABEL,
  lineLabel,
  nodeOf,
  sameSource,
  sourcesOf,
  words,
} from '../web/map/alerts-client.js';

test('words returns known event labels and ignores missing or unknown events', () => {
  assert.equal(words(undefined), '');
  assert.equal(words([]), '');
  assert.equal(words(['backup.failed', 'unknown.event', 'server.unreachable']), 'Backup failed, Server unreachable');
});

test('lineLabel uses words for up to two known events', () => {
  assert.equal(lineLabel([]), words([]));
  assert.equal(lineLabel(['backup.failed']), words(['backup.failed']));
  assert.equal(lineLabel(['backup.failed', 'server.disk_low']), words(['backup.failed', 'server.disk_low']));
});

test('lineLabel abbreviates three or more known events and ignores unknown events before counting', () => {
  const events = ['backup.failed', 'backup.succeeded', 'move.finished', 'server.disk_low', 'update.available'];
  assert.equal(lineLabel(events.slice(0, 3)), 'Backup failed, Backup succeeded and 1 more');
  assert.equal(lineLabel(events), 'Backup failed, Backup succeeded and 3 more');
  assert.equal(lineLabel(['backup.failed', 'unknown.event', 'backup.succeeded', 'move.finished']), 'Backup failed, Backup succeeded and 1 more');
});

test('nodeOf prefers nodeId and falls back to channelId', () => {
  assert.equal(nodeOf({ nodeId: 'node-a', channelId: 'channel-b' }), 'node-a');
  assert.equal(nodeOf({ channelId: 'channel-b' }), 'channel-b');
});

test('sameSource matches missing DockNest source IDs and rejects a different source kind', () => {
  assert.equal(sameSource({ sourceKind: 'docknest' }, { kind: 'docknest' }), true);
  assert.equal(sameSource({ sourceKind: 'server', sourceId: 'server-a' }, { kind: 'docknest', id: 'server-a' }), false);
});

test('sourcesOf counts distinct sources for one node', () => {
  const rules = [
    { nodeId: 'node-a', sourceKind: 'server', sourceId: 'server-a' },
    { nodeId: 'node-a', sourceKind: 'server', sourceId: 'server-a' },
    { nodeId: 'node-a', sourceKind: 'docknest' },
    { channelId: 'node-a', sourceKind: 'site', sourceId: 'site-a' },
    { nodeId: 'node-b', sourceKind: 'server', sourceId: 'server-b' },
  ];
  assert.equal(sourcesOf(rules, 'node-a'), 3);
  assert.equal(sourcesOf(rules, 'node-b'), 1);
});

test('EVENTS_FOR contains site events in server and server events in DockNest', () => {
  assert.ok(EVENTS_FOR.site.every(event => EVENTS_FOR.server.includes(event)));
  assert.ok(EVENTS_FOR.server.every(event => EVENTS_FOR.docknest.includes(event)));
  assert.deepEqual(EVENTS_FOR.server.filter(event => !EVENTS_FOR.site.includes(event)), ['server.unreachable', 'server.disk_low']);
  assert.deepEqual(EVENTS_FOR.docknest.filter(event => !EVENTS_FOR.server.includes(event)), ['update.available', 'storage.check_couldnt_run', 'storage.limit_unmet', 'storage.protection_lost']);
});

test('DEFAULT_EVENTS are allowed and every available event has a label', () => {
  for (const [kind, events] of Object.entries(DEFAULT_EVENTS)) {
    assert.ok(events.every(event => EVENTS_FOR[kind].includes(event)), `${kind} defaults must be available`);
  }
  for (const events of Object.values(EVENTS_FOR)) {
    assert.ok(events.every(event => EVENT_LABEL[event]), 'every available event must have a label');
  }
});
