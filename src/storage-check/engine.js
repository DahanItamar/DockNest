import { z } from 'zod';
import { db, id, audit, transaction } from '../db.js';
import { statFile, managedRootReachable, targetOptions } from '../storage.js';
import { fileExists, COPY_ERRORS } from '../artifact-journal.js';
import { verifyEncrypted, applyIntegrityOutcome } from '../engine.js';
import { claimableJobExists } from '../job-claim.js';
import { deploymentHeld } from '../deployment-hold.js';
import { targetIdOfPath, targetSummary } from '../site-storage.js';
import { dependentsOf, loadChain, verifyChainLinks } from '../incremental.js';
import { notVisibleOnProvider } from '../storage/rclone-errors.js';
import { hiddenByClientChange } from '../storage/rclone-state.js';

export const CADENCES = Object.freeze(['weekly', 'monthly']);
export const KEEP_ITEM_RUNS = 3, KEEP_RUNS = 50;
export const checkHooks = { pollMs: 2000, maxYields: 3, now: () => Date.now() };
const BAD = new Set(['damaged', 'missing']);
const DAMAGED_ERROR = /unable to authenticate|Unsupported backup format|Truncated backup/;
const iso = ms => new Date(ms).toISOString();
const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });
export const activeRun = () => db.prepare("SELECT * FROM storage_check_runs WHERE state='running'").get() ?? null;
export const settingsRow = () => db.prepare('SELECT * FROM storage_check_settings WHERE id=1').get() ?? null;

function stepDue(ms, cadence) {
  const date = new Date(ms);
  if (cadence === 'monthly') date.setUTCMonth(date.getUTCMonth() + 1); else date.setUTCDate(date.getUTCDate() + 7);
  return date.getTime();
}
export function firstDue({ cadence, day, time }, at) {
  const [hours, minutes] = time.split(':').map(Number), base = new Date(at);
  let due = cadence === 'monthly' ? Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), day, hours, minutes) : Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + ((day - base.getUTCDay() + 7) % 7), hours, minutes);
  while (due <= at) due = stepDue(due, cadence);
  return due;
}
export function settingsView(row = settingsRow()) {
  const cadence = row?.cadence ?? 'weekly', due = row?.next_due_at ? new Date(row.next_due_at) : null;
  return { enabled: row?.enabled === 1, cadence, day: due ? (cadence === 'monthly' ? due.getUTCDate() : due.getUTCDay()) : (cadence === 'monthly' ? 1 : 0), time: due ? due.toISOString().slice(11, 16) : '03:30', timeZone: 'UTC', nextDueAt: row?.enabled === 1 ? row.next_due_at : null };
}
export const settingsInput = z.object({ enabled: z.boolean(), cadence: z.enum(CADENCES), day: z.number().int().min(0).max(28), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter the time as HH:MM.') }).strict()
  .superRefine((value, ctx) => { if (value.cadence === 'weekly' ? value.day > 6 : value.day < 1) ctx.addIssue({ code: 'custom', path: ['day'], message: value.cadence === 'weekly' ? 'Choose a day of the week.' : 'Choose a day from 1 to 28.' }); });
export function saveSettings(body, actor, at = checkHooks.now()) {
  const data = settingsInput.parse(body);
  db.prepare('INSERT INTO storage_check_settings(id,enabled,cadence,next_due_at,updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,cadence=excluded.cadence,next_due_at=excluded.next_due_at,updated_at=excluded.updated_at').run(data.enabled ? 1 : 0, data.cadence, iso(firstDue(data, at)), iso(at));
  audit(actor, 'storage_check.settings', null, { enabled: data.enabled, cadence: data.cadence });
  return settingsView();
}

const MAIN_SQL = 'SELECT id AS backup_id,path,size FROM backups WHERE id NOT IN (SELECT backup_id FROM retention_operations) AND id NOT IN (SELECT backup_id FROM backup_main_removed) AND id NOT IN (SELECT backup_id FROM storage_limit_operations)';
const COPY_SQL = "SELECT c.backup_id,c.target_id,c.path,b.size FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.status='verified' AND c.delete_state IS NULL AND c.backup_id NOT IN (SELECT backup_id FROM retention_operations)";
const snapshot = () => [...db.prepare(MAIN_SQL).all().map(row => ({ ...row, target_id: targetIdOfPath(row.path), role: 'main' })), ...db.prepare(COPY_SQL).all().map(row => ({ ...row, role: 'copy' }))];
export function estimate() {
  const items = snapshot();
  return { items: items.length, backups: new Set(items.map(item => item.backup_id)).size, bytes: items.reduce((sum, item) => sum + (Number(item.size) || 0), 0) };
}
function beginRun(trigger, actor, at) {
  if (activeRun()) throw httpError(409, 'already_running', 'A storage check is already running. Wait for it to finish or stop it.');
  const runId = id(), items = snapshot();
  db.prepare("INSERT INTO storage_check_runs(id,trigger,state,total,bytes,requested_by,started_at) VALUES(?,?,'running',?,?,?,?)").run(runId, trigger, items.length, items.reduce((sum, item) => sum + (Number(item.size) || 0), 0), actor, iso(at));
  const insert = db.prepare('INSERT INTO storage_check_items(run_id,backup_id,target_id,role,path,size) VALUES(?,?,?,?,?,?)');
  for (const item of items) insert.run(runId, item.backup_id, item.target_id, item.role, item.path, Number(item.size) || 0);
  audit(actor, 'storage_check.started', runId, { trigger, items: items.length });
  return { id: runId, trigger, total: items.length };
}
export const startRun = (trigger, actor, at = checkHooks.now()) => transaction(() => beginRun(trigger, actor, at));

function counts(runId) {
  const result = { passed: 0, damaged: 0, missing: 0, unreachable: 0, skipped: 0, pending: 0, checking: 0 };
  for (const row of db.prepare('SELECT state,COUNT(*) AS n FROM storage_check_items WHERE run_id=? GROUP BY state').all(runId)) result[row.state] = row.n;
  return result;
}
function prune() {
  db.prepare("DELETE FROM storage_check_items WHERE run_id IN (SELECT id FROM storage_check_runs WHERE state<>'running' AND id NOT IN (SELECT id FROM storage_check_runs ORDER BY started_at DESC,id DESC LIMIT ?))").run(KEEP_ITEM_RUNS);
  db.prepare("DELETE FROM storage_check_runs WHERE state<>'running' AND id NOT IN (SELECT id FROM storage_check_runs ORDER BY started_at DESC,id DESC LIMIT ?)").run(KEEP_RUNS);
}
function finishRun(runId, state, actor, at) {
  return transaction(() => {
    const { passed, damaged, missing, unreachable, skipped } = counts(runId);
    if (!db.prepare("UPDATE storage_check_runs SET state=?,passed=?,damaged=?,missing=?,unreachable=?,skipped=?,finished_at=? WHERE id=? AND state='running'").run(state, passed, damaged, missing, unreachable, skipped, iso(at), runId).changes) return false;
    audit(actor, 'storage_check.' + state, runId, { passed, damaged, missing, unreachable, skipped });
    prune();
    return true;
  });
}
export function stopRun(runId, actor, at = checkHooks.now()) {
  if (!finishRun(String(runId), 'stopped', actor, at)) throw httpError(409, 'not_running', 'This storage check is not running.');
  return { id: runId, state: 'stopped' };
}

export function tickStorageCheck(at = checkHooks.now()) {
  const active = activeRun();
  if (active) {
    if (!db.prepare("SELECT 1 FROM storage_check_items WHERE run_id=? AND state IN ('pending','checking') LIMIT 1").get(active.id)) finishRun(active.id, 'completed', 'worker', at);
    return;
  }
  const row = settingsRow();
  if (row?.enabled !== 1 || !row.next_due_at || Date.parse(row.next_due_at) > at) return;
  let next = Date.parse(row.next_due_at);
  while (next <= at) next = stepDue(next, row.cadence);
  transaction(() => { if (db.prepare('UPDATE storage_check_settings SET next_due_at=? WHERE id=1 AND next_due_at=?').run(iso(next), row.next_due_at).changes) beginRun('schedule', 'scheduler', at); });
}
export const recoverInterruptedStorageChecks = () => db.prepare("UPDATE storage_check_items SET state='pending' WHERE state='checking'").run().changes;

export function claimStorageCheckItem(at = checkHooks.now()) {
  return transaction(() => {
    if (deploymentHeld(db)) return null;
    const active = activeRun(); if (!active) return null;
    db.prepare("UPDATE storage_check_items SET state='skipped',checked_at=? WHERE run_id=? AND state='pending' AND backup_id NOT IN (SELECT id FROM backups)").run(iso(at), active.id);
    const item = db.prepare("SELECT i.*,b.checksum,b.site_id,b.created_at AS backup_created_at FROM storage_check_items i JOIN backups b ON b.id=i.backup_id WHERE i.run_id=? AND i.state='pending' ORDER BY b.captured_at,b.id,i.role<>'main',i.target_id LIMIT 1").get(active.id);
    if (!item) return null;
    db.prepare("UPDATE storage_check_items SET state='checking' WHERE run_id=? AND backup_id=? AND target_id=? AND state='pending'").run(item.run_id, item.backup_id, item.target_id);
    return { ...item, state: 'checking' };
  });
}

function eligible(item) {
  if (db.prepare('SELECT 1 FROM retention_operations WHERE backup_id=? UNION ALL SELECT 1 FROM storage_limit_operations WHERE backup_id=?').get(item.backup_id, item.backup_id)) return false;
  if (item.role === 'main') return !db.prepare('SELECT 1 FROM backup_main_removed WHERE backup_id=?').get(item.backup_id);
  return Boolean(db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND target_id=? AND status='verified' AND delete_state IS NULL").get(item.backup_id, item.target_id));
}
const hidden = (item, error) => notVisibleOnProvider(error) && hiddenByClientChange(item.path, item.backup_created_at);
async function outcome(item, signal) {
  if (!eligible(item)) return 'skipped';
  try { await managedRootReachable(targetOptions(item.target_id)); } catch { return 'root'; }
  let attrs;
  try { if (!await fileExists(item.path)) return 'missing'; attrs = await statFile(item.path); }
  catch (error) { return hidden(item, error) ? 'skipped' : 'unreachable'; }
  if (Number(attrs.size) !== item.size) return 'damaged';
  try { return await verifyEncrypted(item.path, undefined, { signal }) === item.checksum ? 'passed' : 'damaged'; }
  catch (error) {
    if (signal.aborted) throw error;
    if (hidden(item, error)) return 'skipped';
    return DAMAGED_ERROR.test(String(error?.message)) ? 'damaged' : 'unreachable';
  }
}
function chainSound(backupId) {
  try { return verifyChainLinks(loadChain(backupId)).every(member => member.id === backupId || member.verified === 1); } catch { return false; }
}
const itemKey = item => [item.run_id, item.backup_id, item.target_id];
function unrecoverable(item) {
  const states = db.prepare('SELECT target_id,state FROM storage_check_items WHERE run_id=? AND backup_id=?').all(item.run_id, item.backup_id);
  if (!states.every(row => BAD.has(row.state))) return;
  const checked = states.map(row => row.target_id);
  if (db.prepare("SELECT 1 FROM backup_copies WHERE backup_id=? AND status='verified' AND delete_state IS NULL AND target_id NOT IN (SELECT value FROM json_each(?))").get(item.backup_id, JSON.stringify(checked))) return;
  const removed = Boolean(db.prepare('SELECT 1 FROM backup_main_removed WHERE backup_id=?').get(item.backup_id)), dependents = dependentsOf(item.backup_id);
  applyIntegrityOutcome({ failed: removed ? [{ id: item.backup_id, method: 'every stored copy is damaged or missing, found during the storage check' }] : [], dependents, origin: 'the storage check' });
  if (dependents.length) audit('worker', 'backup.damaged', item.backup_id, { runId: item.run_id, siteId: item.site_id, targetId: item.target_id, code: 'chain_broken', dependents: dependents.length });
}
function settle(item, state, at) {
  transaction(() => {
    if (!db.prepare("UPDATE storage_check_items SET state=?,checked_at=? WHERE run_id=? AND backup_id=? AND target_id=? AND state='checking'").run(state, iso(at), ...itemKey(item)).changes) return;
    if (item.role === 'main' && state === 'passed' && chainSound(item.backup_id)) applyIntegrityOutcome({ passed: [{ id: item.backup_id, method: 'full AES-256-GCM authentication and SHA256 during the storage check' }] });
    if (!BAD.has(state)) return;
    if (item.role === 'main') applyIntegrityOutcome({ failed: [{ id: item.backup_id, method: state === 'missing' ? 'the package was missing from storage during the storage check' : 'full package authentication failed during the storage check' }] });
    else db.prepare("UPDATE backup_copies SET status='gave_up',last_error=?,next_attempt_at=NULL,alerted=1,updated_at=? WHERE backup_id=? AND target_id=? AND status='verified' AND delete_state IS NULL").run(COPY_ERRORS[state], iso(at), item.backup_id, item.target_id);
    audit('worker', 'backup.damaged', item.backup_id, { runId: item.run_id, siteId: item.site_id, targetId: item.target_id, role: item.role, code: state });
    unrecoverable(item);
  });
}
function markUnreachable(item, at) {
  transaction(() => {
    db.prepare("UPDATE storage_check_items SET state='unreachable',checked_at=? WHERE run_id=? AND target_id=? AND (state='pending' OR (state='checking' AND backup_id=?))").run(iso(at), item.run_id, item.target_id, item.backup_id);
    audit('worker', 'storage_check.couldnt_run', item.target_id, { runId: item.run_id, targetId: item.target_id, targetName: targetSummary(item.target_id)?.name ?? 'Removed destination', reason: 'unreachable' });
  });
}
export async function executeStorageCheckItem(item) {
  const controller = new AbortController();
  let reason = null;
  const watch = setInterval(() => {
    try {
      if (!db.prepare("SELECT 1 FROM storage_check_runs WHERE id=? AND state='running'").get(item.run_id)) reason = 'stopped';
      else if (item.yields < checkHooks.maxYields && claimableJobExists()) reason = 'yield';
      if (reason) controller.abort();
    } catch { }
  }, checkHooks.pollMs);
  try {
    const state = await outcome(item, controller.signal);
    if (state === 'root') { markUnreachable(item, checkHooks.now()); return { state: 'unreachable' }; }
    settle(item, state, checkHooks.now());
    return { state };
  } catch {
    if (!reason) { settle(item, 'unreachable', checkHooks.now()); return { state: 'unreachable' }; }
    db.prepare("UPDATE storage_check_items SET state='pending',yields=yields+? WHERE run_id=? AND backup_id=? AND target_id=? AND state='checking'").run(reason === 'yield' ? 1 : 0, ...itemKey(item));
    return { state: 'pending', yielded: reason === 'yield' };
  } finally { clearInterval(watch); }
}
