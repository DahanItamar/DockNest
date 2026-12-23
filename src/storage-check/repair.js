import { db, audit, transaction } from '../db.js';
import { PACKAGE_CHECK_METHOD, REAL_INTEGRITY_CHECK } from '../migrations.js';
import { applyIntegrityOutcome, mainRemoved, notYetFailed, recordDamage, verifiedCopies } from '../artifact-journal.js';
import { claimableInstallExists } from '../installs.js';
import { claimableJobExists } from '../job-claim.js';
import { CLAIMABLE_LAUNCH_SQL } from '../launches/claim.js';
import { selfBackupDue } from '../self-backup.js';
import { deploymentHeld } from '../deployment-hold.js';
import { targetIdOfPath, targetSummary } from '../site-storage.js';
import { chainSound, checkHooks, outcome } from './engine.js';

const FIRST_RETRY_MS = 15 * 60_000, MAX_RETRY_MS = 86_400_000, MAX_READS = 3, KEY = 'verification_repair';
const saved = key => JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || '{}');
const CLEARED = `SELECT b.id,b.site_id,b.path,b.size,b.checksum,b.created_at,l.parent_id FROM backups b JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity' AND v.status='failed' AND json_extract(v.evidence,'$.method')=?
  LEFT JOIN backup_chain_links l ON l.backup_id=b.id WHERE b.verified=0 ORDER BY b.captured_at DESC,b.id DESC`;
const cleared = () => db.prepare(CLEARED).all(PACKAGE_CHECK_METHOD);
const clearedOnlyByPackageCheck = backupId => (db.prepare(`SELECT status FROM backup_verification_history INDEXED BY backup_verification_real_checks WHERE backup_id=? AND ${REAL_INTEGRITY_CHECK} ORDER BY id DESC LIMIT 1`).get(backupId)?.status ?? 'passed') === 'passed';
const filesOf = backup => mainRemoved(backup.id) ? verifiedCopies(backup.id).filter(copy => !copy.delete_state).map(({ target_id, path }) => ({ target_id, path, role: 'copy' })) : [{ target_id: targetIdOfPath(backup.path), path: backup.path, role: 'main' }];
const free = file => !/^(s3|rclone):/.test(file.path);

const otherWorkWaits = () => claimableJobExists() || selfBackupDue() || claimableInstallExists() || Boolean(db.prepare(CLAIMABLE_LAUNCH_SQL).get());
function remember(backupId, change) {
  const state = saved(KEY), known = new Set(cleared().map(row => row.id));
  const next = Object.fromEntries(Object.entries({ ...state, [backupId]: { ...state[backupId], ...change } }).filter(([id]) => known.has(id)));
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify(next));
}
export function claimVerificationRepair(at = checkHooks.now()) {
  if (deploymentHeld(db) || otherWorkWaits()) return null;
  const state = saved(KEY);
  const backup = cleared().find(row => (state[row.id]?.next ?? 0) <= at && (state[row.id]?.reads ?? 0) < MAX_READS && filesOf(row).some(free) && chainSound(row.id));
  if (!backup) return null;
  const { tries = 0, reads = 0 } = state[backup.id] ?? {};
  remember(backup.id, { tries: tries + 1, reads: reads + 1, next: at + Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** tries) });
  if (clearedOnlyByPackageCheck(backup.id)) return { ...backup, reads };
  remember(backup.id, { reads });
  return null;
}

function settle(backup, file, state) {
  transaction(() => {
    if (!db.prepare('SELECT 1 FROM backups WHERE id=? AND verified=0').get(backup.id)) return;
    if (state === 'damaged') { recordDamage(backup, { targetId: file.target_id, role: file.role, method: 'the stored package no longer matches its saved size and SHA256', runId: 'repair-' + backup.id, origin: 'the check after the storage was away' }); return; }
    if (!chainSound(backup.id)) return;
    applyIntegrityOutcome({ passed: [{ id: backup.id, method: 'full AES-256-GCM authentication and SHA256 after the storage was away' }] });
    audit('worker', 'backup.verification_restored', backup.id, {});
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

const checkedSince = (backupId, at) => Boolean(db.prepare("SELECT 1 FROM backup_verifications WHERE backup_id=? AND kind='integrity' AND status='passed' AND checked_at>?").get(backupId, at));
export function checksNeeded() {
  const state = saved(KEY), noticed = new Set(), targets = {}, { emptied = {}, oddSizes = {}, checkedAt = '' } = saved('artifact_reconciliation');
  const entry = targetId => targets[targetId] ??= { name: targetSummary(targetId)?.name ?? 'Removed destination', unverified: 0, gone: 0 };
  for (const [targetId, gone] of Object.entries(emptied)) entry(targetId).gone = gone;
  for (const backup of cleared().reverse()) {
    const files = filesOf(backup), { reads = 0, missing = false } = state[backup.id] ?? {};
    const stuck = noticed.has(backup.parent_id) || (missing || reads >= MAX_READS || !files.some(free)) && chainSound(backup.id);
    if (!stuck || !files.length || !clearedOnlyByPackageCheck(backup.id)) continue;
    noticed.add(backup.id);
    entry(files[0].target_id).unverified++;
  }
  for (const [backupId, cycles] of Object.entries(oddSizes)) {
    const backup = db.prepare('SELECT id,path FROM backups WHERE id=?').get(backupId), file = backup && filesOf(backup)[0];
    if (cycles < 2 || !file || noticed.has(backupId) || !notYetFailed(backupId) || checkedSince(backupId, checkedAt)) continue;
    const needed = entry(file.target_id);
    needed.unverified++; needed.odd = (needed.odd ?? 0) + 1;
  }
  const costs = Boolean(db.prepare("SELECT 1 FROM backups WHERE (path LIKE 's3:%' OR path LIKE 'rclone:%') AND id NOT IN (SELECT backup_id FROM backup_main_removed) UNION ALL SELECT 1 FROM backup_copies WHERE status='verified' AND (path LIKE 's3:%' OR path LIKE 'rclone:%') LIMIT 1").get());
  return { costs, targets };
}
