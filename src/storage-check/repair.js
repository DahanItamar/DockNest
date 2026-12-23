import { db, audit, transaction } from '../db.js';
import { PACKAGE_CHECK_METHOD, mainRemoved, packagePath } from '../artifact-journal.js';
import { applyIntegrityOutcome } from '../engine.js';
import { claimableJobExists } from '../job-claim.js';
import { deploymentHeld } from '../deployment-hold.js';
import { dependentsOf } from '../incremental.js';
import { targetIdOfPath } from '../site-storage.js';
import { chainSound, checkHooks, outcome } from './engine.js';

const FIRST_RETRY_MS = 15 * 60_000, MAX_RETRY_MS = 86_400_000;
const attempts = new Map();
const CLEARED = `SELECT b.id,b.path,b.size,b.checksum,b.created_at FROM backups b JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity' AND v.status='failed' AND json_extract(v.evidence,'$.method')=?
  WHERE b.verified=0 AND NOT EXISTS(SELECT 1 FROM backup_chain_links l JOIN backups p ON p.id=l.parent_id WHERE l.backup_id=b.id AND p.verified=0) ORDER BY b.captured_at DESC,b.id DESC`;
const clearedOnlyByPackageCheck = backupId => (db.prepare("SELECT status FROM backup_verification_history WHERE backup_id=? AND kind='integrity' AND json_extract(evidence,'$.method') IS NOT ? ORDER BY id DESC LIMIT 1").get(backupId, PACKAGE_CHECK_METHOD)?.status ?? 'passed') === 'passed';

export function claimVerificationRepair(at = checkHooks.now()) {
  if (deploymentHeld(db)) return null;
  const backup = db.prepare(CLEARED).all(PACKAGE_CHECK_METHOD).find(row => (attempts.get(row.id)?.next ?? 0) <= at);
  if (!backup) return null;
  const count = (attempts.get(backup.id)?.count ?? 0) + 1;
  attempts.set(backup.id, { count, next: at + Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** (count - 1)) });
  return clearedOnlyByPackageCheck(backup.id) ? backup : null;
}

function settle(backup, state) {
  return transaction(() => {
    if (!db.prepare('SELECT 1 FROM backups WHERE id=? AND verified=0').get(backup.id)) return;
    if (state === 'passed') {
      if (!chainSound(backup.id)) return;
      applyIntegrityOutcome({ passed: [{ id: backup.id, method: 'full AES-256-GCM authentication and SHA256 after the storage was away' }] });
      audit('worker', 'backup.verification_restored', backup.id, {});
    } else {
      applyIntegrityOutcome({ failed: [{ id: backup.id, method: 'the stored package no longer matches its saved size and SHA256' }], dependents: dependentsOf(backup.id), origin: 'the check after the storage was away' });
      audit('worker', 'backup.integrity_failed', backup.id, {});
    }
    attempts.delete(backup.id);
  });
}
export async function executeVerificationRepair(backup, { active = () => true } = {}) {
  if (!chainSound(backup.id)) return { state: 'skipped' };
  const path = packagePath(backup), controller = new AbortController();
  const item = { backup_id: backup.id, target_id: targetIdOfPath(path), role: mainRemoved(backup.id) ? 'copy' : 'main', path, size: Number(backup.size), checksum: backup.checksum, backup_created_at: backup.created_at };
  const watch = setInterval(() => { try { if (!active() || claimableJobExists()) controller.abort(); } catch { } }, checkHooks.pollMs);
  try {
    const state = await outcome(item, controller.signal);
    if (state === 'passed' || state === 'damaged') settle(backup, state);
    return { state };
  } catch { return { state: 'pending' }; }
  finally { clearInterval(watch); }
}
