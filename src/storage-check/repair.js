import { db, audit, transaction } from '../db.js';
import { PACKAGE_CHECK_METHOD, mainRemoved } from '../artifact-journal.js';
import { applyIntegrityOutcome } from '../engine.js';
import { claimableJobExists } from '../job-claim.js';
import { CLAIMABLE_LAUNCH_SQL } from '../launches/claim.js';
import { selfBackupDue } from '../self-backup.js';
import { deploymentHeld } from '../deployment-hold.js';
import { dependentsOf } from '../incremental.js';
import { targetIdOfPath, targetSummary } from '../site-storage.js';
import { chainSound, checkHooks, failCopyFile, outcome } from './engine.js';

const FIRST_RETRY_MS = 15 * 60_000, MAX_RETRY_MS = 86_400_000, MAX_READS = 3, KEY = 'verification_repair';
const saved = key => JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || '{}');
const CLEARED = `SELECT b.id,b.site_id,b.path,b.size,b.checksum,b.created_at,l.parent_id,p.verified AS parent_verified FROM backups b JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity' AND v.status='failed' AND json_extract(v.evidence,'$.method')=?
  LEFT JOIN backup_chain_links l ON l.backup_id=b.id LEFT JOIN backups p ON p.id=l.parent_id WHERE b.verified=0 ORDER BY b.captured_at DESC,b.id DESC`;
const cleared = () => db.prepare(CLEARED).all(PACKAGE_CHECK_METHOD);
const clearedOnlyByPackageCheck = backupId => (db.prepare("SELECT status FROM backup_verification_history WHERE backup_id=? AND kind='integrity' AND json_extract(evidence,'$.method') IS NOT ? ORDER BY id DESC LIMIT 1").get(backupId, PACKAGE_CHECK_METHOD)?.status ?? 'passed') === 'passed';
const copiesOf = backupId => db.prepare("SELECT target_id,path,'copy' AS role FROM backup_copies WHERE backup_id=? AND status='verified' AND delete_state IS NULL ORDER BY verified_at DESC,target_id").all(backupId);
const filesOf = backup => mainRemoved(backup.id) ? copiesOf(backup.id) : [{ target_id: targetIdOfPath(backup.path), path: backup.path, role: 'main' }];
const free = file => !/^(s3|rclone):/.test(file.path);

const otherWorkWaits = () => claimableJobExists() || selfBackupDue() || Boolean(db.prepare("SELECT 1 FROM server_installs WHERE status='queued'").get() || db.prepare(CLAIMABLE_LAUNCH_SQL).get());
function remember(backupId, change) {
  const state = saved(KEY), known = new Set(cleared().map(row => row.id));
  const next = Object.fromEntries(Object.entries({ ...state, [backupId]: { ...state[backupId], ...change } }).filter(([id]) => known.has(id)));
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify(next));
}
export function claimVerificationRepair(at = checkHooks.now()) {
  if (deploymentHeld(db) || otherWorkWaits()) return null;
  const state = saved(KEY);
  const backup = cleared().find(row => row.parent_verified !== 0 && (state[row.id]?.next ?? 0) <= at && (state[row.id]?.reads ?? 0) < MAX_READS && filesOf(row).some(free));
  if (!backup) return null;
  const { tries = 0, reads = 0 } = state[backup.id] ?? {};
  remember(backup.id, { tries: tries + 1, reads: reads + 1, next: at + Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** tries) });
  if (clearedOnlyByPackageCheck(backup.id)) return { ...backup, reads };
  remember(backup.id, { reads });
  return null;
}

const report = (backup, file, code, extra = {}) => audit('worker', 'backup.damaged', backup.id, { runId: 'repair-' + backup.id, siteId: backup.site_id, targetId: file.target_id, role: file.role, code, ...extra });
function settle(backup, file, state) {
  transaction(() => {
    if (!db.prepare('SELECT 1 FROM backups WHERE id=? AND verified=0').get(backup.id)) return;
    if (state === 'passed') {
      if (!chainSound(backup.id)) return;
      applyIntegrityOutcome({ passed: [{ id: backup.id, method: 'full AES-256-GCM authentication and SHA256 after the storage was away' }] });
      audit('worker', 'backup.verification_restored', backup.id, {});
      return;
    }
    if (file.role === 'copy') failCopyFile(backup.id, file.target_id, state, checkHooks.now());
    report(backup, file, state);
    const recoverable = copiesOf(backup.id).length > 0, dependents = recoverable ? [] : dependentsOf(backup.id);
    if (file.role === 'copy' && recoverable) return;
    applyIntegrityOutcome({ failed: [{ id: backup.id, method: 'the stored package no longer matches its saved size and SHA256' }], dependents, origin: 'the check after the storage was away' });
    if (dependents.length) report(backup, file, 'chain_broken', { dependents: dependents.length });
  });
}
export async function executeVerificationRepair(backup, { active = () => true } = {}) {
  if (!chainSound(backup.id)) return { state: 'skipped' };
  const controller = new AbortController(), states = [];
  const watch = setInterval(() => { try { if (!active() || otherWorkWaits()) controller.abort(); } catch { } }, checkHooks.pollMs);
  try {
    for (const file of filesOf(backup).filter(free)) {
      controller.signal.throwIfAborted();
      const state = await outcome({ ...file, backup_id: backup.id, size: Number(backup.size), checksum: backup.checksum, backup_created_at: backup.created_at }, controller.signal);
      states.push(state);
      if (state === 'passed' || state === 'damaged') settle(backup, file, state);
      if (state === 'passed') break;
    }
  } catch { return { state: 'pending' }; }
  finally { clearInterval(watch); }
  const state = ['passed', 'damaged', 'unreachable', 'missing', 'root'].find(value => states.includes(value)) ?? 'skipped';
  remember(backup.id, { missing: states.includes('missing'), ...(['missing', 'root', 'skipped'].includes(state) ? { reads: backup.reads } : {}) });
  return { state };
}

export function checksNeeded() {
  const state = saved(KEY), noticed = new Set(), targets = {};
  const entry = targetId => targets[targetId] ??= { name: targetSummary(targetId)?.name ?? 'Removed destination', unverified: 0, gone: 0 };
  for (const [targetId, gone] of Object.entries(saved('artifact_reconciliation').emptied ?? {})) entry(targetId).gone = gone;
  for (const backup of cleared().reverse()) {
    const files = filesOf(backup), { reads = 0, missing = false } = state[backup.id] ?? {};
    const stuck = noticed.has(backup.parent_id) || backup.parent_verified !== 0 && (missing || reads >= MAX_READS || !files.some(free));
    if (!stuck || !files.length || !clearedOnlyByPackageCheck(backup.id)) continue;
    noticed.add(backup.id);
    entry(files[0].target_id).unverified++;
  }
  const costs = Boolean(db.prepare("SELECT 1 FROM backups WHERE (path LIKE 's3:%' OR path LIKE 'rclone:%') AND id NOT IN (SELECT backup_id FROM backup_main_removed) UNION ALL SELECT 1 FROM backup_copies WHERE status='verified' AND (path LIKE 's3:%' OR path LIKE 'rclone:%') LIMIT 1").get());
  return { costs, targets };
}
