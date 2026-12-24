import { db } from './db.js';
import { targetIdOfPath } from './site-storage.js';
import { restoredCopy } from './old-server-gone.js';

const HIDDEN_TYPES = "('self-heal','domain-check','restore-test','maintenance')";
const INTEGRITY = "CASE WHEN COALESCE(v.status,'not-tested')='not-tested' THEN CASE b.verified WHEN 1 THEN 'passed' ELSE 'not-tested' END ELSE v.status END";
const later = (left, right) => (!right || (left && left.key > right.key) ? left : right);

const newestBackups = () => new Map(db.prepare(`SELECT s.id AS siteId,b.id,b.captured_at AS capturedAt,b.size,${INTEGRITY} AS integrity,COALESCE(m.original_path,b.path) AS path,j.created_at||j.id AS jobKey,CASE WHEN json_valid(j.details) THEN json_extract(j.details,'$.downtimeSeconds') END AS downtimeSeconds
  FROM sites s JOIN backups b ON b.id=(SELECT n.id FROM backups n WHERE n.site_id=s.id ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)
  JOIN jobs j ON j.id=b.job_id LEFT JOIN backup_main_removed m ON m.backup_id=b.id LEFT JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity'`).all().map(row => [row.siteId, row]));

const good = new Map();
let seen = [];

function goodBackups(backups) {
  const newest = db.prepare('SELECT id,backup_id AS backupId,checked_at AS checkedAt FROM backup_verification_history ORDER BY id DESC LIMIT 50').all();
  const same = db.prepare('SELECT 1 FROM backup_verification_history WHERE id=? AND backup_id=? AND checked_at=?'), known = seen.find(row => same.get(row.id, row.backupId, row.checkedAt)) ?? (seen.length ? null : { id: 0 });
  if (!known) good.clear();
  if (good.size) for (const { siteId } of db.prepare('SELECT DISTINCT b.site_id AS siteId FROM backup_verification_history h JOIN backups b ON b.id=h.backup_id WHERE h.id>?').all(known.id)) good.delete(siteId);
  seen = newest;
  const kept = new Set(db.prepare('SELECT id FROM backups WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...good.values()].map(entry => entry.backup?.id).filter(Boolean))).map(row => row.id));
  const find = db.prepare(`SELECT b.id,b.captured_at AS capturedAt FROM backups b LEFT JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity' WHERE b.site_id=? AND ${INTEGRITY}='passed' ORDER BY b.created_at DESC,b.rowid DESC LIMIT 1`);
  for (const siteId of good.keys()) if (!backups.has(siteId)) good.delete(siteId);
  for (const [siteId, last] of backups) {
    const entry = good.get(siteId);
    if (!entry || entry.newest !== last.id || (entry.backup && !kept.has(entry.backup.id))) good.set(siteId, { newest: last.id, backup: find.get(siteId) ?? null });
  }
  return good;
}

const openLocks = () => new Map(db.prepare("SELECT site_id AS siteId,id,MAX(created_at||id) AS key FROM jobs WHERE status='recovery_required' AND type NOT IN ('site-move','restore-test') GROUP BY site_id").all().map(row => [row.siteId, row.id]));

function newestFailures() {
  const found = new Map();
  for (const row of db.prepare(`SELECT site_id AS siteId,type='backup' AS backup,id,status,created_at AS at,MAX(created_at||id) AS key FROM jobs WHERE status IN ('failed','recovery_required') AND type NOT IN ${HIDDEN_TYPES} GROUP BY site_id,type='backup'`).all()) {
    const entry = found.get(row.siteId) ?? {};
    found.set(row.siteId, { backup: row.backup ? row : entry.backup, any: later(row, entry.any) });
  }
  return found;
}

function openFailures(backups) {
  const failures = newestFailures(), open = new Map();
  for (const [siteId, { backup, any }] of failures) {
    const doneKey = backups.get(siteId)?.jobKey ?? '';
    if (any.key >= doneKey) open.set(siteId, { backup: backup?.key >= doneKey ? backup : null, any });
  }
  if (!open.size) return open;
  const since = [...open.values()].map(({ backup, any }) => (backup ?? any).at).sort()[0];
  const jobs = new Map(db.prepare(`SELECT site_id AS siteId,MAX(created_at||id) AS newest,MAX(CASE WHEN type='backup' AND status='completed' THEN created_at||id END) AS done
    FROM jobs WHERE created_at>=? AND site_id IN (SELECT value FROM json_each(?)) AND type NOT IN ${HIDDEN_TYPES} GROUP BY site_id`).all(since, JSON.stringify([...open.keys()])).map(row => [row.siteId, row]));
  for (const [siteId, { backup, any }] of open) {
    const { newest, done } = jobs.get(siteId);
    open.set(siteId, { backup: backup && !(done > backup.key) ? backup : null, any: newest > any.key ? null : any });
  }
  return open;
}

export function appBackupStates() {
  const backups = newestBackups(), checked = goodBackups(backups), locks = openLocks(), failures = openFailures(backups), job = db.prepare('SELECT * FROM jobs WHERE id=?');
  return db.prepare('SELECT id FROM sites WHERE id NOT IN (SELECT site_id FROM site_archives)').all().map(({ id: siteId }) => {
    const last = backups.get(siteId), { backup, any } = failures.get(siteId) ?? {}, lastGoodBackup = checked.get(siteId)?.backup ?? null, attention = locks.get(siteId) ?? any?.id, copy = locks.has(siteId) ? restoredCopy(attention) : null;
    return {
      siteId,
      lastBackup: last ? { id: last.id, capturedAt: last.capturedAt, size: last.size, targetId: targetIdOfPath(last.path), integrity: last.integrity, downtimeSeconds: last.downtimeSeconds } : null,
      lastGoodBackup,
      hasCheckedBackup: Boolean(lastGoodBackup),
      locked: locks.has(siteId),
      failedBackupJob: backup ? { id: backup.id, status: backup.status, createdAt: backup.at } : null,
      attentionJob: attention ? job.get(attention) : null,
      ...(copy ? { restoredCopy: { ...copy } } : {}),
    };
  });
}
