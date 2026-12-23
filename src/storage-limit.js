import { createHash } from 'node:crypto';
import { db, audit } from './db.js';
import { targetMode, targetPrefix, targetOptions, managedBytes, managedRootReachable, keptByStorage } from './storage.js';
import { deletionBlocked, claimDeletion, finishDeletion, abandonDeletion, fileExists, removeMainPackage, recoverMainRemovals, deleteCopyFiles, restoreCopyDeletion, settleAfterCopyRemoval } from './artifact-journal.js';

export const MIN_LIMIT_BYTES = 1024 ** 3, NEAR_LIMIT_PERCENT = 85;
export const limitHooks = { beforeStep: () => {} };
const DIRTY = 'storage_limits_dirty';
const now = () => new Date().toISOString();
const targetRow = targetId => db.prepare('SELECT id,name,auth_type FROM storage_targets WHERE id=?').get(String(targetId ?? ''));
export const limitRow = targetId => db.prepare('SELECT * FROM storage_target_limits WHERE target_id=?').get(targetId) ?? null;
export const markLimitsDirty = () => db.prepare("INSERT INTO settings VALUES(?,'1') ON CONFLICT(key) DO UPDATE SET value='1'").run(DIRTY);
export const limitsDirty = () => Boolean(db.prepare('SELECT 1 FROM settings WHERE key=?').get(DIRTY));
export const limitsSet = () => Boolean(db.prepare('SELECT 1 FROM storage_target_limits LIMIT 1').get());
const NEWEST_SQL = `SELECT id FROM (SELECT id,ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY ok DESC,captured_at DESC,id DESC) AS n FROM (
  SELECT b.id,b.site_id,b.captured_at,b.verified AS ok FROM backups b WHERE b.path LIKE ? AND b.id NOT IN (SELECT backup_id FROM backup_main_removed)
  UNION ALL SELECT b.id,b.site_id,b.captured_at,1 AS ok FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.target_id=? AND c.status='verified' AND c.delete_state IS NULL)) WHERE n=1`;
const newestOn = (targetId, prefix) => new Set(db.prepare(NEWEST_SQL).all(prefix + '%', targetId).map(row => row.id));
const owned = backupId => Boolean(db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=? UNION ALL SELECT 1 FROM retention_deferrals WHERE backup_id=? UNION ALL SELECT 1 FROM storage_limit_operations WHERE backup_id=?').get(backupId, backupId, backupId));
const copyElsewhere = (backupId, targetId) => db.prepare("SELECT target_id FROM backup_copies WHERE backup_id=? AND target_id<>? AND status='verified' AND delete_state IS NULL ORDER BY verified_at DESC,target_id LIMIT 1").get(backupId, targetId)?.target_id ?? null;
const isMainRemoved = backupId => Boolean(db.prepare('SELECT 1 FROM backup_main_removed WHERE backup_id=?').get(backupId));
const guarded = (backup, newest) => Boolean(backup.pinned || newest.has(backup.id) || deletionBlocked(backup.id, { ignoreDependents: true }));

function actionFor(backup, targetId, prefix) {
  if (backup.path.startsWith(prefix) && !isMainRemoved(backup.id)) {
    const keptOn = copyElsewhere(backup.id, targetId);
    return keptOn ? { kind: 'main', keptOn, keeps: true } : { kind: 'full', keeps: false };
  }
  if (db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND target_id=? AND status='verified' AND delete_state IS NULL").get(backup.id, targetId)) return { kind: 'copy', keeps: backup.verified === 1 && !isMainRemoved(backup.id) || Boolean(copyElsewhere(backup.id, targetId)) };
  return { kind: 'none', keeps: true };
}
function units(targetId, prefix) {
  const busy = new Set(db.prepare('SELECT backup_id FROM retention_operations UNION SELECT backup_id FROM retention_deferrals UNION SELECT backup_id FROM storage_limit_operations').all().map(row => row.backup_id)), newest = newestOn(targetId, prefix);
  const ids = db.prepare("SELECT id FROM backups WHERE path LIKE ? AND id NOT IN (SELECT backup_id FROM backup_main_removed) UNION SELECT backup_id FROM backup_copies WHERE target_id=? AND status='verified' AND delete_state IS NULL").all(prefix + '%', targetId).map(row => row.id);
  const groups = new Map();
  for (const backupId of ids) {
    const chainId = db.prepare('SELECT chain_id FROM backup_chain_links WHERE backup_id=?').get(backupId)?.chain_id, key = chainId ? 'chain:' + chainId : backupId;
    if (groups.has(key)) continue;
    groups.set(key, chainId ? db.prepare('SELECT b.* FROM backups b JOIN backup_chain_links l ON l.backup_id=b.id WHERE l.chain_id=? ORDER BY l.chain_position DESC,b.captured_at DESC').all(chainId) : [db.prepare('SELECT * FROM backups WHERE id=?').get(backupId)]);
  }
  const result = [];
  for (const members of groups.values()) {
    let eligible = true, kept = false, bytes = 0;
    const steps = [];
    for (const backup of members) {
      const action = actionFor(backup, targetId, prefix);
      if (action.kind !== 'none' && (busy.has(backup.id) || guarded(backup, newest))) eligible = false;
      if (kept && !action.keeps) eligible = false;
      if (action.keeps) kept = true;
      if (action.kind === 'none') continue;
      steps.push({ backupId: backup.id, siteId: backup.site_id, capturedAt: backup.captured_at, size: Number(backup.size) || 0, ...action });
      bytes += Number(backup.size) || 0;
    }
    if (steps.length) result.push({ eligible, bytes, newestAt: members[0].captured_at, steps });
  }
  return result.sort((a, b) => a.newestAt.localeCompare(b.newestAt) || a.steps[0].backupId.localeCompare(b.steps[0].backupId));
}
export function planLimit(targetId, limitBytes = limitRow(targetId)?.limit_bytes ?? null) {
  const row = targetRow(targetId);
  if (!row) throw Object.assign(new Error('Storage destination not found.'), { status: 404 });
  const options = { mode: targetMode(row), id: row.id }, prefix = targetPrefix(options), usage = managedBytes(options), all = units(row.id, prefix);
  const eligible = all.filter(unit => unit.eligible), removable = eligible.reduce((sum, unit) => sum + unit.bytes, 0);
  const chosen = [];
  let freed = 0;
  if (limitBytes !== null) for (const unit of eligible) { if (usage - freed <= limitBytes) break; chosen.push(unit); freed += unit.bytes; }
  const ids = [...new Set(chosen.flatMap(unit => unit.steps.map(step => step.backupId)))].sort();
  return { targetId: row.id, targetName: row.name, usageBytes: usage, limitBytes, protectedBytes: usage - removable, canBeMet: limitBytes === null || usage - freed <= limitBytes, units: chosen, wouldDelete: { backups: ids.length, bytes: freed, token: createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 32) } };
}
export function limitView(targetId) {
  const row = limitRow(targetId);
  if (!row) return null;
  const target = targetRow(targetId), usage = target ? managedBytes({ mode: targetMode(target), id: target.id }) : 0;
  return { limitBytes: row.limit_bytes, state: row.state, reason: row.reason, checkedAt: row.checked_at, usageBytes: usage, protectedBytes: row.protected_bytes ?? null, percent: Math.round(usage / row.limit_bytes * 100) };
}

function settle(targetId, state, reason, detail = {}, protectedBytes = null) {
  const previous = limitRow(targetId);
  if (!previous) return;
  db.prepare('UPDATE storage_target_limits SET state=?,reason=?,protected_bytes=COALESCE(?,protected_bytes),checked_at=? WHERE target_id=?').run(state, reason, protectedBytes, now(), targetId);
  if (state === 'unmet' && (previous.state !== 'unmet' || previous.reason !== reason)) audit('worker', 'storage.limit_unmet', targetId, { targetId, targetName: targetRow(targetId)?.name ?? 'Removed destination', reason, ...detail });
}
async function step(action, targetId, prefix) {
  const backup = db.prepare('SELECT * FROM backups WHERE id=?').get(action.backupId);
  if (!backup) return 'gone';
  const current = actionFor(backup, targetId, prefix);
  if (current.kind !== action.kind || owned(backup.id) || guarded(backup, newestOn(targetId, prefix))) return 'changed';
  if (action.kind === 'main') { const result = await removeMainPackage(backup.id, current.keptOn); return result.removed ? 'done' : result.refused ? 'refused' : result.mismatch ? 'mismatch' : 'unreachable'; }
  if (action.kind === 'copy') {
    const copy = db.prepare("SELECT * FROM backup_copies WHERE backup_id=? AND target_id=? AND status='verified' AND delete_state IS NULL").get(backup.id, targetId);
    if ((await deleteCopyFiles(copy)).deferred) { restoreCopyDeletion(copy); return 'refused'; }
    settleAfterCopyRemoval(copy);
    return 'done';
  }
  if (!claimDeletion(backup.id)) return 'changed';
  let result;
  try { result = await finishDeletion(backup.id); }
  catch (error) { if (await fileExists(backup.path).catch(() => true)) abandonDeletion(backup.id); throw error; }
  if (!result?.deferred) return 'done';
  abandonDeletion(backup.id);
  return 'refused';
}
const running = new Map();
export function enforceLimit(targetId) {
  if (!running.has(targetId)) running.set(targetId, enforce(targetId).finally(() => running.delete(targetId)));
  return running.get(targetId);
}
async function enforce(targetId) {
  const limit = limitRow(targetId);
  if (!limit) return { state: 'none' };
  const plan = planLimit(targetId, limit.limit_bytes), detail = { usageBytes: plan.usageBytes, limitBytes: limit.limit_bytes };
  if (plan.usageBytes <= limit.limit_bytes) { settle(targetId, 'ok', null, {}, plan.protectedBytes); return { state: 'ok', removed: 0 }; }
  let options;
  try { options = targetOptions(targetId); } catch { settle(targetId, 'unmet', 'unreachable', detail); return { state: 'unmet', reason: 'unreachable', removed: 0 }; }
  if (options.keepsFiles) { settle(targetId, 'unmet', 'refused', detail, plan.protectedBytes); return { state: 'unmet', reason: 'refused', removed: 0 }; }
  if (!plan.canBeMet) { settle(targetId, 'unmet', 'protected', detail, plan.protectedBytes); return { state: 'unmet', reason: 'protected', removed: 0 }; }
  try { await managedRootReachable(options); } catch { settle(targetId, 'unmet', 'unreachable', detail); return { state: 'unmet', reason: 'unreachable', removed: 0 }; }
  const prefix = targetPrefix(options);
  let removed = 0, bytes = 0, stopped = null;
  for (const unit of plan.units) {
    const current = limitRow(targetId);
    if (!current || managedBytes(options) <= current.limit_bytes) break;
    for (const action of unit.steps) {
      let outcome;
      try { limitHooks.beforeStep(action.backupId); outcome = await step(action, targetId, prefix); } catch (error) { outcome = keptByStorage(error) || error?.code === 'EOBJECTLOCKED' ? 'refused' : 'unreachable'; }
      if (outcome === 'done') { removed++; bytes += action.size; continue; }
      if (outcome === 'gone') continue;
      stopped = outcome;
      break;
    }
    if (stopped) break;
  }
  if (removed) audit('worker', 'storage.limit_pruned', targetId, { targetId, targetName: plan.targetName, count: removed, bytes });
  if (stopped === 'changed') { markLimitsDirty(); return { state: limitRow(targetId)?.state, removed, changed: true }; }
  const latest = limitRow(targetId);
  if (!latest) return { state: 'none', removed };
  const after = planLimit(targetId, latest.limit_bytes);
  if (stopped) { settle(targetId, 'unmet', stopped, { usageBytes: after.usageBytes, limitBytes: latest.limit_bytes }, after.protectedBytes); return { state: 'unmet', reason: stopped, removed }; }
  const met = after.usageBytes <= latest.limit_bytes;
  settle(targetId, met ? 'ok' : 'unmet', met ? null : 'protected', { usageBytes: after.usageBytes, limitBytes: latest.limit_bytes }, after.protectedBytes);
  return { state: met ? 'ok' : 'unmet', removed };
}
export async function enforceLimits() {
  db.prepare('DELETE FROM settings WHERE key=?').run(DIRTY);
  const results = {};
  for (const { target_id: targetId } of db.prepare('SELECT target_id FROM storage_target_limits ORDER BY target_id').all()) {
    try { results[targetId] = await enforceLimit(targetId); } catch { settle(targetId, 'unmet', 'unreachable'); results[targetId] = { state: 'unmet', reason: 'unreachable' }; }
  }
  return results;
}
export const recoverLimitOperations = () => recoverMainRemovals();
