import { db, audit, transaction } from '../db.js';
import { writeMode } from './write-mode.js';

const BUCKET_LOCK = Object.freeze(['enabled', 'disabled', 'unreadable']);
const LOCK_MODES = Object.freeze(['GOVERNANCE', 'COMPLIANCE']);
const atomic = fn => db.isTransaction ? fn() : transaction(fn);
const kindOf = row => row.auth_type === 'local' ? 'folder' : row.auth_type === 'rclone' ? 'rclone' : row.auth_type === 's3-access-key' ? 's3' : 'sftp';
const evidenceOf = targetId => db.prepare('SELECT * FROM storage_lock_evidence WHERE target_id=?').get(targetId) ?? null;
const exists = targetId => Boolean(db.prepare('SELECT 1 FROM storage_targets WHERE id=?').get(targetId));
const latest = (...values) => values.filter(Boolean).sort().at(-1) ?? null;
const view = (state, reason, checkedAt = null, mode = null, days = null) => ({ state, reason, checkedAt, mode, days });
function lockSetting(targetId) {
  try { const lock = JSON.parse(db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(targetId)?.settings || '{}')?.objectLock; return lock && LOCK_MODES.includes(lock.mode) && Number.isInteger(lock.days) ? lock : null; } catch { return null; }
}

function s3Protection(row, now) {
  const lock = lockSetting(row.id), found = evidenceOf(row.id), checkedAt = latest(found?.bucket_checked_at, found?.object_checked_at);
  if (!lock) return view('not-protected', 'lock-off', checkedAt);
  if (!found?.bucket_lock) return view('unknown', 'not-checked', checkedAt);
  if (found.bucket_lock === 'unreadable') return view('unknown', 'bucket-unreadable', checkedAt);
  if (found.bucket_lock === 'disabled') return view('not-protected', 'bucket-lock-off', checkedAt);
  if (!found.object_checked_at) return view('unknown', 'no-backup', checkedAt);
  if (!found.object_mode || !found.object_retain_until) return view('unknown', 'object-unreadable', checkedAt);
  if (!(Date.parse(found.object_retain_until) > now)) return view('not-protected', 'lock-ended', checkedAt, found.object_mode);
  return view('protected', found.object_mode === 'GOVERNANCE' ? 'governance' : 'compliance', checkedAt, found.object_mode, lock.days);
}
function sftpProtection(row) {
  const mode = writeMode(row.id);
  if (mode.unverifiedAt) return view('unknown', 'append-only-unverified', mode.unverifiedAt);
  if (mode.writeMode === 'append-only' && mode.checkedAt) return view('protected', 'append-only', mode.checkedAt);
  if (mode.deletesRefusedAt) return view('unknown', 'deletes-refused', mode.deletesRefusedAt);
  if (mode.checkedAt) return view('not-protected', 'deletes-allowed', mode.checkedAt);
  return view('unknown', 'not-checked');
}
export function protectionOf(row, now = Date.now()) {
  const kind = kindOf(row);
  if (kind === 'folder') return view('not-applicable', 'folder');
  if (kind === 'rclone') return view('not-protected', 'cloud-drive');
  return kind === 's3' ? s3Protection(row, now) : sftpProtection(row);
}

export function recordBucketLock(targetId, value, at = new Date().toISOString()) {
  if (!exists(targetId)) return;
  db.prepare('INSERT INTO storage_lock_evidence(target_id,bucket_lock,bucket_checked_at) VALUES(?,?,?) ON CONFLICT(target_id) DO UPDATE SET bucket_lock=excluded.bucket_lock,bucket_checked_at=excluded.bucket_checked_at')
    .run(targetId, BUCKET_LOCK.includes(value) ? value : 'unreadable', at);
}
export function recordObjectLock(targetId, attributes, at = new Date().toISOString()) {
  if (!exists(targetId)) return;
  const mode = LOCK_MODES.includes(attributes?.lockMode) ? attributes.lockMode : null;
  const until = mode && typeof attributes.retainUntil === 'string' && Number.isFinite(Date.parse(attributes.retainUntil)) ? new Date(Date.parse(attributes.retainUntil)).toISOString() : null;
  db.prepare('INSERT INTO storage_lock_evidence(target_id,object_mode,object_retain_until,object_checked_at) VALUES(?,?,?,?) ON CONFLICT(target_id) DO UPDATE SET object_mode=excluded.object_mode,object_retain_until=excluded.object_retain_until,object_checked_at=excluded.object_checked_at')
    .run(targetId, until ? mode : null, until, at);
}
export function newestStored(targetId, prefix) {
  return db.prepare(`SELECT path FROM (SELECT b.path,b.captured_at,b.id FROM backups b WHERE b.path LIKE ? AND b.id NOT IN (SELECT backup_id FROM backup_main_removed)
    UNION ALL SELECT c.path,b.captured_at,b.id FROM backup_copies c JOIN backups b ON b.id=c.backup_id WHERE c.target_id=? AND c.status='verified' AND c.delete_state IS NULL) ORDER BY captured_at DESC,id DESC LIMIT 1`).get(prefix + '%', targetId)?.path ?? null;
}
export function settleProtection(targetId, now = Date.now()) {
  return atomic(() => {
    const row = db.prepare('SELECT id,auth_type FROM storage_targets WHERE id=?').get(targetId);
    if (!row) return null;
    const current = protectionOf(row, now), previous = evidenceOf(targetId)?.last_state ?? null;
    if (previous === current.state) return current;
    db.prepare('INSERT INTO storage_lock_evidence(target_id,last_state) VALUES(?,?) ON CONFLICT(target_id) DO UPDATE SET last_state=excluded.last_state').run(targetId, current.state);
    if (previous === 'protected') audit('system', 'storage.protection_lost', targetId, { to: current.state, reason: current.reason });
    return current;
  });
}
export function settleAllProtection(now = Date.now()) {
  for (const { id } of db.prepare('SELECT id FROM storage_targets ORDER BY id').all()) settleProtection(id, now);
}
