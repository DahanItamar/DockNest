import { db } from '../db.js';
import { targetSummary } from '../site-storage.js';
import { activeRun, settingsView, estimate, CURRENT_PROBLEM } from './engine.js';
import { checksNeeded } from './repair.js';
import { storageCheckChangeTriggers } from '../migrations.js';

const PROBLEM_LIMIT = 50, STATES = ['passed', 'damaged', 'missing', 'unreachable', 'skipped'];
const STORED = "EXISTS(SELECT 1 FROM backups x WHERE x.id=i.backup_id) AND CASE i.role WHEN 'main' THEN NOT EXISTS(SELECT 1 FROM backup_main_removed m WHERE m.backup_id=i.backup_id) ELSE EXISTS(SELECT 1 FROM backup_copies c WHERE c.backup_id=i.backup_id AND c.target_id=i.target_id AND c.status<>'deleted') END";
const RUN_SQL = `SELECT i.target_id,i.state,${STORED} AS stored,COUNT(*) AS n,COUNT(i.checked_at) AS checked,MAX(i.checked_at) AS checked_at FROM storage_check_items i WHERE i.run_id=? AND i.target_id NOT IN (SELECT value FROM json_each(?)) GROUP BY i.target_id,i.state,stored`;
const settled = { key: null, targets: {}, last: null };
const MARK_SQL = "SELECT n,(SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name IN (SELECT value FROM json_each(?))) AS guards FROM storage_check_changes WHERE id=1", GUARDS = JSON.stringify(storageCheckChangeTriggers);
const nameOf = targetId => targetSummary(targetId)?.name ?? 'Removed destination';
function runView(row, current = null) {
  const live = row.state === 'running', done = live ? db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(size),0) AS bytes FROM storage_check_items WHERE run_id=? AND state NOT IN ('pending','checking')").get(row.id) : null;
  const tally = live ? Object.fromEntries(db.prepare('SELECT state,COUNT(*) AS n FROM storage_check_items WHERE run_id=? GROUP BY state').all(row.id).map(item => [item.state, item.n])) : current ?? row;
  return { id: row.id, trigger: row.trigger, state: row.state, startedAt: row.started_at, finishedAt: row.finished_at, total: row.total, bytes: row.bytes, done: live ? done.n : row.total, bytesDone: live ? done.bytes : row.bytes, passed: tally.passed ?? 0, damaged: tally.damaged ?? 0, missing: tally.missing ?? 0, unreachable: tally.unreachable ?? 0, skipped: tally.skipped ?? 0 };
}
function readSettled(latestId) {
  const targets = {}, emptied = {}, read = db.prepare(RUN_SQL);
  let last = latestId && db.prepare('SELECT 1 FROM storage_check_items WHERE run_id=? LIMIT 1').get(latestId) ? {} : null;
  for (const { id } of db.prepare("SELECT id FROM storage_check_runs WHERE state<>'running' ORDER BY started_at DESC,id DESC").all()) {
    const found = {}, latest = id === latestId;
    for (const row of read.all(id, JSON.stringify(latest ? [] : Object.keys(targets)))) {
      if (latest && row.stored) last[row.state] = (last[row.state] ?? 0) + row.n;
      if (!row.checked || targets[row.target_id]) continue;
      if (!row.stored) { if (!(row.target_id in emptied) || emptied[row.target_id].run === id && row.checked_at > emptied[row.target_id].checkedAt) emptied[row.target_id] = { run: id, checkedAt: row.checked_at }; continue; }
      const view = found[row.target_id] ??= { checkedAt: row.checked_at, passed: 0, damaged: 0, missing: 0, unreachable: 0, skipped: 0 };
      if (row.checked_at > view.checkedAt) view.checkedAt = row.checked_at;
      if (STATES.includes(row.state)) view[row.state] = row.checked;
    }
    Object.assign(targets, found);
  }
  for (const [targetId, { checkedAt }] of Object.entries(emptied)) targets[targetId] ??= { checkedAt, passed: 0, damaged: 0, missing: 0, unreachable: 0, skipped: 0 };
  return { targets, last };
}
function settledView(latest) {
  const mark = db.prepare(MARK_SQL).get(GUARDS), key = mark?.guards === storageCheckChangeTriggers.length ? `${mark.n}|${latest?.id}` : null;
  if (key === null || settled.key !== key) Object.assign(settled, { key, ...readSettled(latest?.id) });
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
export function storageCheckView({ admin = false } = {}) {
  const active = activeRun(), recent = db.prepare("SELECT * FROM storage_check_runs WHERE state<>'running' ORDER BY finished_at DESC,id DESC LIMIT 5").all();
  const { targets, last } = settledView(recent[0]), views = recent.map((row, index) => runView(row, index === 0 ? last : null));
  return { settings: settingsView(), estimate: estimate(), active: active ? runView(active) : null, last: views[0] ?? null, runs: views, targets, problems: problems(), attention: admin ? checksNeeded() : null };
}
