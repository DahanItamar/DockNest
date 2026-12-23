import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isActiveJob, jobPhase, laneCounts, waitingReason } from '../web/jobs-lanes-model.js';

const servers = [{ id: 'server-a', name: 'server-a' }, { id: 'server-b', name: 'server-b' }, { id: 'server-c', name: 'server-c' }];
const sites = [['wiki', 'server-a'], ['photos', 'server-a'], ['shop-db', 'server-b'], ['reports', 'server-b'], ['mail', 'server-a'], ['blog', 'server-c']].map(([id, serverId]) => ({ id, serverId }));
const at = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const job = (id, siteId, status, minute, details = {}, type = 'backup') => ({ id, siteId, status, type, createdAt: at(minute), details });
const move = (id, siteId, minute, status = 'move_queued') => job(id, siteId, status, minute, { sourceServerId: 'server-a', targetServerId: 'server-b' }, 'move');
const reason = (target, jobs) => waitingReason(target, jobs, sites, servers);

test('a waiting job names the running job on its server', () => {
  const photos = job('j2', 'photos', 'queued', 5);
  assert.deepEqual(reason(photos, [job('j1', 'wiki', 'running', 1), photos]), { kind: 'running', siteId: 'wiki', serverName: 'server-a' });
});

test('a job held back by an older waiting move names the move', () => {
  const reports = job('j2', 'reports', 'queued', 5), photos = job('j3', 'photos', 'queued', 6), mail = move('m1', 'mail', 1);
  assert.deepEqual(reason(reports, [mail, reports, photos]), { kind: 'move', siteId: 'mail' });
  assert.deepEqual(reason(photos, [mail, reports, photos]), { kind: 'move', siteId: 'mail' });
});

test('a running job on the server is named before a waiting move', () => {
  const photos = job('j2', 'photos', 'queued', 5);
  assert.equal(reason(photos, [move('m1', 'mail', 1), job('j1', 'wiki', 'running', 0), photos]).kind, 'running');
});

test('a newer move holds nothing back', () => {
  const reports = job('j2', 'reports', 'queued', 5);
  assert.equal(reason(reports, [move('m1', 'mail', 9), reports]), null);
});

test('equal start times are settled by id like the server does', () => {
  const early = job('a1', 'reports', 'queued', 5), late = job('z9', 'reports', 'queued', 5);
  assert.equal(reason(early, [move('m1', 'mail', 5), early]), null);
  assert.deepEqual(reason(late, [move('m1', 'mail', 5), late]), { kind: 'move', siteId: 'mail' });
});

test('a move that cannot start reserves nothing', () => {
  const reports = job('j2', 'reports', 'queued', 5), mail = move('m1', 'mail', 1);
  assert.equal(reason(reports, [mail, job('r1', 'mail', 'recovery_required', 0), reports]), null);
  assert.equal(reason(reports, [mail, job('r2', 'wiki', 'recovery_required', 0, {}, 'restore'), reports]), null);
  assert.deepEqual(reason(reports, [mail, job('r3', 'wiki', 'recovery_required', 0), reports]), { kind: 'move', siteId: 'mail' });
});

test('only a waiting move reserves servers', () => {
  const reports = job('j2', 'reports', 'queued', 5);
  assert.equal(reason(reports, [move('m1', 'mail', 1, 'completed'), reports]), null);
  assert.equal(reason(reports, [job('e1', 'shop-db', 'edit_queued', 1), reports]), null);
});

test('jobs on other servers, repairs and finished jobs show no reason', () => {
  const blog = job('j2', 'blog', 'queued', 5), heal = job('h1', 'reports', 'heal_queued', 5), done = job('d1', 'reports', 'completed', 5), mail = move('m1', 'mail', 1);
  assert.equal(reason(blog, [mail, blog]), null);
  assert.equal(reason(heal, [mail, heal]), null);
  assert.equal(reason(done, [mail, job('j1', 'shop-db', 'running', 0), done]), null);
});

test('a job on the second server of a move names the move while the move waits for its first server', () => {
  const mail = move('m1', 'mail', 1), reports = job('j2', 'reports', 'queued', 5), wiki = job('j1', 'wiki', 'running', 0);
  assert.deepEqual(reason(mail, [wiki, mail, reports]), { kind: 'running', siteId: 'wiki', serverName: 'server-a' });
  assert.deepEqual(reason(reports, [wiki, mail, reports]), { kind: 'move', siteId: 'mail' });
});

test('a move waits for running jobs on either of its servers', () => {
  const mail = move('m1', 'mail', 5);
  assert.deepEqual(reason(mail, [job('j1', 'shop-db', 'running', 0), mail]), { kind: 'running', siteId: 'shop-db', serverName: 'server-b' });
});

test('a maintenance step waits for work of its own app only, and no other app waits for it', () => {
  const step = job('m', 'wiki', 'maintenance_queued', 5, {}, 'maintenance'), running = job('m2', 'wiki', 'maintenance_running', 0, {}, 'maintenance');
  assert.equal(reason(step, [job('j', 'reports', 'running', 0), step]), null); assert.equal(reason(step, [job('j', 'wiki', 'running', 0), step]).siteId, 'wiki');
  assert.equal(reason(job('j', 'reports', 'queued', 1), [running]), null); assert.equal(reason(job('j', 'wiki', 'queued', 1), [running]).siteId, 'wiki');
  assert.equal(isActiveJob(step), true); assert.equal(jobPhase(running), 'running');
});

test('lane counts count running and waiting jobs', () => {
  assert.deepEqual(laneCounts([job('j1', 'wiki', 'running', 0), move('m1', 'mail', 1), job('j2', 'reports', 'queued', 2), job('d1', 'blog', 'completed', 3)]), { running: 1, waiting: 2 });
});

test('jobs waiting between phases count as active and waiting, but never get an After reason', () => {
  const edit = job('e', 'wiki', 'edit_waiting', 1, {}, 'site-edit'), check = job('t', 'photos', 'test_waiting', 2, {}, 'restore-test'), running = job('r', 'shop-db', 'running', 3);
  for (const waiting of [edit, check]) { assert.equal(isActiveJob(waiting), true); assert.equal(jobPhase(waiting), 'waiting'); assert.equal(reason(waiting, [running, waiting]), null); }
  assert.equal(isActiveJob(job('c', 'wiki', 'completed', 1)), false);
  assert.equal(isActiveJob(job('f', 'wiki', 'failed', 1)), false);
  assert.deepEqual(laneCounts([edit, check, running]), { running: 1, waiting: 2 });
});
