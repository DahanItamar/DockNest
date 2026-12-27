import { z } from 'zod';
import { db } from '../db.js';
import { loadTest, loadSteps, testState, LABELS } from './engine.js';
import { settingsRow, settingsView } from './settings.js';
import { recoveryTime } from '../../shared/recovery-time.js';
import { siteCopyTargets, targetSummary } from '../site-storage.js';
import { ownershipOf } from './ownership.js';

const PAGE = 20;
const serverName = serverId => db.prepare('SELECT name FROM servers WHERE id=?').get(serverId)?.name ?? null;
const parse = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
const cursorSchema = z.string().max(512).transform((value, context) => {
  try { return z.tuple([z.string().min(1).max(64), z.string().min(1).max(64)]).parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))); }
  catch { context.addIssue({ code: 'custom', message: 'Invalid pagination cursor.' }); return z.NEVER; }
});
export const cardQuery = z.object({ cursor: cursorSchema.optional(), backupId: z.uuid().optional() });

const destinationName = targetId => targetSummary(targetId)?.name ?? 'Removed destination';
export function sourceOf(limits, progress) {
  const chosen = typeof limits?.sourceTargetId === 'string' ? limits.sourceTargetId : null, used = progress?.source;
  if (used && ['main', 'copy'].includes(used.role)) return { role: used.role, name: used.name || destinationName(used.targetId), chosen: !!chosen };
  return chosen ? { role: 'copy', name: destinationName(chosen), chosen: true } : null;
}
function copyChoices(siteId, saved) {
  const ids = siteCopyTargets(siteId).map(row => row.target_id);
  if (saved && !ids.includes(saved)) ids.push(saved);
  return ids.map(targetId => { const target = targetSummary(targetId); return { targetId, name: target?.name ?? 'Removed destination', mode: target?.mode ?? null }; });
}

const waitingText = test => test.result === null && !test.started_at ? db.prepare("SELECT detail FROM restore_test_steps WHERE test_id=? AND step='check_space'").get(test.id)?.detail ?? null : null;
const activeView = test => test ? { id: test.id, state: testState(test), step: test.step ?? 'check_space', waiting: waitingText(test) } : null;

export function cardFor(siteId, { cursor, backupId } = {}) {
  const last = db.prepare('SELECT * FROM restore_tests WHERE site_id=? AND result IS NOT NULL ORDER BY finished_at DESC,id DESC LIMIT 1').get(siteId);
  const active = db.prepare("SELECT * FROM restore_tests WHERE site_id=? AND (result IS NULL OR cleanup='pending') ORDER BY created_at DESC,id DESC LIMIT 1").get(siteId);
  const where = ['site_id=?'], params = [siteId];
  if (backupId) { where.push('backup_id=?'); params.push(backupId); }
  if (cursor) { where.push('(created_at,id)<(?,?)'); params.push(...cursor); }
  const rows = db.prepare(`SELECT id,backup_id,backup_captured_at,trigger,result,finished_at,restore_seconds,created_at FROM restore_tests WHERE ${where.join(' AND ')} ORDER BY created_at DESC,id DESC LIMIT ?`).all(...params, PAGE + 1);
  const page = rows.slice(0, PAGE), end = page.at(-1), settings = settingsView(settingsRow(siteId));
  const recovery = recoverySecondsOf(page);
  return {
    settings,
    copyTargets: copyChoices(siteId, settings.sourceTargetId),
    last: last ? { id: last.id, result: last.result, finishedAt: last.finished_at, restoreSeconds: last.restore_seconds, recovery: recoveryBySite(siteId).get(siteId) ?? null, internet: !!parse(last.limits, {}).internet, failedStep: last.failed_step, reason: last.reason, serverName: serverName(last.server_id), source: sourceOf(parse(last.limits, {}), parse(last.progress, {})) } : null,
    active: activeView(active),
    items: page.map(row => ({ recoverySeconds: recovery.get(row.id) ?? null, id: row.id, backupId: row.backup_id, backupCapturedAt: row.backup_captured_at, trigger: row.trigger, result: row.result, finishedAt: row.finished_at, restoreSeconds: row.restore_seconds })),
    next: rows.length > PAGE ? Buffer.from(JSON.stringify([end.created_at, end.id])).toString('base64url') : null,
  };
}

const LAST_BY_SITE = `SELECT t.id,t.site_id,t.result,t.finished_at,t.restore_seconds,t.failed_step,t.reason,t.server_id FROM sites s JOIN json_each('["passed","failed","couldnt_run","cancelled"]') r JOIN restore_tests t ON t.id=(SELECT p.id FROM restore_tests p WHERE p.site_id=s.id AND p.result=r.value ORDER BY p.finished_at DESC,p.id DESC LIMIT 1)`;
const NEWEST_VERDICT = result => `(SELECT MAX(finished_at) FROM restore_tests WHERE site_id=s.id AND result='${result}')`;
export const failedTestSites = () => new Set(db.prepare(`SELECT id FROM (SELECT s.id,${NEWEST_VERDICT('failed')} AS failed,${NEWEST_VERDICT('passed')} AS passed FROM sites s) WHERE failed IS NOT NULL AND (passed IS NULL OR failed>=passed)`).all().map(row => row.id));
const newer = (row, other) => !other || (row.finished_at ?? '') > (other.finished_at ?? '') || ((row.finished_at ?? '') === (other.finished_at ?? '') && row.id > other.id);
const ACTIVE_BY_SITE = `SELECT * FROM (SELECT t.*,ROW_NUMBER() OVER (PARTITION BY t.site_id ORDER BY t.created_at DESC,t.id DESC) AS n FROM restore_tests t WHERE (t.result IS NULL OR t.cleanup IN ('pending','failed')) AND (t.result IS NULL OR t.cleanup='pending')) WHERE n=1`;
export function summaryFor() {
  const sites = db.prepare('SELECT id FROM sites WHERE id NOT IN (SELECT site_id FROM site_archives) ORDER BY created_at,id').all();
  const last = new Map();
  for (const row of db.prepare(LAST_BY_SITE).all()) if (newer(row, last.get(row.site_id))) last.set(row.site_id, row);
  const active = new Map(db.prepare(ACTIVE_BY_SITE).all().map(row => [row.site_id, row]));
  const names = new Map(db.prepare('SELECT id,name FROM servers').all().map(row => [row.id, row.name]));
  const recovery = recoveryBySite();
  const out = {};
  for (const { id } of sites) {
    const row = last.get(id), running = active.get(id);
    out[id] = {
      last: row ? { id: row.id, result: row.result, finishedAt: row.finished_at, restoreSeconds: row.restore_seconds, recovery: recovery.get(id) ?? null, failedStep: row.failed_step, reason: row.reason, serverName: names.get(row.server_id) ?? null } : null,
      active: activeView(running),
    };
  }
  return { sites: out };
}

export function detailFor(testId) {
  const test = loadTest(testId);
  if (!test) return null;
  return {
    id: test.id, siteId: test.site_id, backupId: test.backup_id, backupCapturedAt: test.backup_captured_at, serverId: test.server_id,
    serverName: serverName(test.server_id), trigger: test.trigger, state: testState(test),
    result: test.result, failedStep: test.failed_step, reason: test.reason, restoreSeconds: test.restore_seconds, totalSeconds: test.total_seconds,
    createdAt: test.created_at, startedAt: test.started_at, finishedAt: test.finished_at, deadlineAt: test.deadline_at, cancelRequested: test.cancel_requested,
    cleanup: test.cleanup,
    limits: { memoryMb: test.limits.memoryMb, cpus: test.limits.cpus, timeLimitMinutes: test.limits.timeLimitMinutes, internet: !!test.limits.internet },
    source: sourceOf(test.limits, test.progress),
    steps: loadSteps(test.id).map(step => ({ step: step.step, label: LABELS[step.step], state: step.state, startedAt: step.started_at, finishedAt: step.finished_at, detail: step.detail })),
    checks: (Array.isArray(test.checks) ? test.checks : []).map(check => ({ name: check.name, kind: check.kind, target: check.target ?? null, status: check.status, detail: check.detail ?? null })),
    ownership: ownershipOf(test.id),
  };
}

export function backupTestStates(backupIds) {
  const states = new Map();
  for (let index = 0; index < backupIds.length; index += 500) {
    const chunk = backupIds.slice(index, index + 500);
    if (!chunk.length) continue;
    const rows = db.prepare(`SELECT backup_id,id,result,finished_at FROM restore_tests WHERE backup_id IN (${chunk.map(() => '?').join(',')}) AND result IN ('passed','failed') ORDER BY finished_at DESC,id DESC`).all(...chunk);
    for (const row of rows) if (!states.has(row.backup_id)) states.set(row.backup_id, { status: row.result, testId: row.id, testedAt: row.finished_at });
  }
  return states;
}
export const notTested = Object.freeze({ status: 'not-tested', testId: null, testedAt: null });

const NEWEST_PASSED = `SELECT t.* FROM sites s JOIN restore_tests t ON t.id=(SELECT p.id FROM restore_tests p WHERE p.site_id=s.id AND p.result='passed' ORDER BY p.finished_at DESC,p.id DESC LIMIT 1)`;
const NEWEST_BACKUP = `SELECT s.id AS site_id,b.size FROM sites s JOIN backups b ON b.id=(SELECT n.id FROM backups n WHERE n.site_id=s.id ORDER BY n.captured_at DESC,n.id DESC LIMIT 1)`;
const newestOf = backupIds => db.prepare('SELECT site_id,size FROM backups WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(backupIds));
export function recoveryBySite(siteId = null, now = Date.now(), newest = null) {
  const scope = siteId ? ' WHERE s.id=?' : '', args = siteId ? [siteId] : [];
  const tests = db.prepare(NEWEST_PASSED + scope).all(...args);
  if (!tests.length) return new Map();
  const steps = new Map();
  for (const row of db.prepare('SELECT * FROM restore_test_steps WHERE test_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(tests.map(test => test.id)))) {
    if (!steps.has(row.test_id)) steps.set(row.test_id, []);
    steps.get(row.test_id).push(row);
  }
  const latest = new Map((newest ? newestOf(newest) : db.prepare(NEWEST_BACKUP + scope).all(...args)).map(row => [row.site_id, row]));
  const sizes = new Map(db.prepare('SELECT id,size FROM backups WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(tests.map(test => test.backup_id).filter(Boolean))).map(row => [row.id, row]));
  const cadences = new Map(db.prepare('SELECT site_id,cadence FROM restore_test_settings').all().map(row => [row.site_id, row.cadence]));
  const out = new Map();
  for (const test of tests) {
    const value = recoveryTime(steps.get(test.id) ?? [], test, latest.get(test.site_id), cadences.get(test.site_id) ?? null, now, sizes.get(test.backup_id));
    if (value) out.set(test.site_id, value);
  }
  return out;
}
export const recoverySummary = value => value ? { seconds: value.seconds, phases: value.phases, provenAt: value.provenAt, stale: value.stale, mayBeLow: value.mayBeLow } : null;

function recoverySecondsOf(rows) {
  const ids = rows.filter(row => row.result === 'passed').map(row => row.id), out = new Map();
  if (!ids.length) return out;
  const steps = new Map();
  for (const row of db.prepare(`SELECT * FROM restore_test_steps WHERE test_id IN (${ids.map(() => '?').join(',')})`).all(...ids)) {
    if (!steps.has(row.test_id)) steps.set(row.test_id, []);
    steps.get(row.test_id).push(row);
  }
  for (const row of rows) { const value = recoveryTime(steps.get(row.id) ?? [], row); if (value) out.set(row.id, value.seconds); }
  return out;
}
