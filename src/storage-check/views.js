import { db } from '../db.js';
import { targetSummary } from '../site-storage.js';
import { activeRun, settingsView, estimate, CURRENT_PROBLEM } from './engine.js';

const PROBLEM_LIMIT = 50;
const STORED_JOINS = "JOIN backups x ON x.id=i.backup_id LEFT JOIN backup_main_removed m ON m.backup_id=i.backup_id LEFT JOIN backup_copies c ON c.backup_id=i.backup_id AND c.target_id=i.target_id";
const STORED_ONLY = "((i.role='main' AND m.backup_id IS NULL) OR (i.role='copy' AND c.status<>'deleted'))";
const SUMS = "MAX(i.checked_at) AS checked_at,SUM(i.state='passed') AS passed,SUM(i.state='damaged') AS damaged,SUM(i.state='missing') AS missing,SUM(i.state='unreachable') AS unreachable,SUM(i.state='skipped') AS skipped";
const tallyOf = runId => Object.fromEntries(db.prepare(`SELECT i.state,COUNT(*) AS n FROM storage_check_items i ${STORED_JOINS} WHERE i.run_id=? AND ${STORED_ONLY} GROUP BY i.state`).all(runId).map(item => [item.state, item.n]));
const settled = { key: '', targets: {}, last: null };
const settledKey = () => Object.values(db.prepare("SELECT (SELECT id FROM storage_check_runs WHERE state<>'running' ORDER BY started_at DESC,id DESC LIMIT 1) AS run,(SELECT COUNT(*) FROM backups) AS backups,(SELECT COUNT(*) FROM backup_main_removed) AS removed,(SELECT COUNT(*) FROM backup_copies) AS copies,(SELECT COUNT(*) FROM backup_copies WHERE status='deleted') AS gone,(SELECT COUNT(*) FROM storage_check_items WHERE state IN ('damaged','missing')) AS bad").get()).join('|');
const nameOf = targetId => targetSummary(targetId)?.name ?? 'Removed destination';
function runView(row, current = false) {
  const live = row.state === 'running', done = live ? db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM storage_check_items WHERE run_id=? AND state NOT IN ('pending','checking')").get(row.id) : null;
  const tally = live ? Object.fromEntries(db.prepare('SELECT state,COUNT(*) AS n FROM storage_check_items WHERE run_id=? GROUP BY state').all(row.id).map(item => [item.state, item.n])) : current ? current : row;
  return { id: row.id, trigger: row.trigger, state: row.state, startedAt: row.started_at, finishedAt: row.finished_at, total: row.total, bytes: row.bytes, done: live ? done.n : row.total, bytesDone: live ? done.bytes : row.bytes, passed: tally.passed ?? 0, damaged: tally.damaged ?? 0, missing: tally.missing ?? 0, unreachable: tally.unreachable ?? 0, skipped: tally.skipped ?? 0 };
}
function targetViews() {
  const result = {};
  for (const row of db.prepare(`SELECT i.target_id,i.run_id,${SUMS} FROM storage_check_items i JOIN storage_check_runs r ON r.id=i.run_id ${STORED_JOINS} WHERE r.state<>'running' AND i.checked_at IS NOT NULL AND ${STORED_ONLY} GROUP BY i.target_id,i.run_id ORDER BY r.started_at DESC,r.id DESC`).all()) {
    if (result[row.target_id]) continue;
    result[row.target_id] = { checkedAt: row.checked_at, passed: row.passed, damaged: row.damaged, missing: row.missing, unreachable: row.unreachable, skipped: row.skipped };
  }
  return result;
}
function settledView(latest) {
  const key = settledKey() + '|' + latest?.id;
  if (settled.key !== key) {
    const kept = latest && db.prepare('SELECT 1 FROM storage_check_items WHERE run_id=? LIMIT 1').get(latest.id);
    Object.assign(settled, { key, targets: targetViews(), last: kept ? tallyOf(latest.id) : null });
  }
  return settled;
}
const PROBLEM_SQL = `FROM storage_check_items i JOIN backups b ON b.id=i.backup_id JOIN sites s ON s.id=b.site_id JOIN servers v ON v.id=s.server_id WHERE ${CURRENT_PROBLEM}`;
function problems() {
  const count = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT i.backup_id,i.target_id ${PROBLEM_SQL})`).get().n;
  const seen = new Set(), items = [];
  for (const row of db.prepare(`SELECT i.backup_id,i.target_id,i.role,i.state,i.checked_at,i.size,b.captured_at,b.site_id,s.name AS site_name,v.name AS server_name ${PROBLEM_SQL} ORDER BY b.captured_at DESC,i.checked_at DESC LIMIT ?`).all(PROBLEM_LIMIT * 2)) {
    const key = row.backup_id + '\0' + row.target_id;
    if (seen.has(key) || items.length >= PROBLEM_LIMIT) continue;
    seen.add(key);
    items.push({ backupId: row.backup_id, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, targetId: row.target_id, targetName: nameOf(row.target_id), role: row.role, state: row.state, capturedAt: row.captured_at, checkedAt: row.checked_at, size: row.size });
  }
  return { count, items };
}
export function storageCheckPulse() {
  const row = db.prepare('SELECT id,state,total FROM storage_check_runs ORDER BY started_at DESC,id DESC LIMIT 1').get();
  if (!row) return { activeId: null, runId: null, state: 'none', done: 0, total: 0 };
  const live = row.state === 'running';
  return { activeId: live ? row.id : null, runId: row.id, state: row.state, done: live ? db.prepare("SELECT COUNT(*) AS n FROM storage_check_items WHERE run_id=? AND state NOT IN ('pending','checking')").get(row.id).n : row.total, total: row.total };
}
export function storageCheckView() {
  const active = activeRun(), recent = db.prepare("SELECT * FROM storage_check_runs WHERE state<>'running' ORDER BY finished_at DESC,id DESC LIMIT 5").all();
  const { targets, last } = settledView(recent[0]), views = recent.map((row, index) => runView(row, index === 0 ? last : null));
  return { settings: settingsView(), estimate: estimate(), active: active ? runView(active) : null, last: views[0] ?? null, runs: views, targets, problems: problems() };
}
