import { db } from './db.js';
import { targetIdOfPath } from './site-storage.js';

const HIDDEN_TYPES = "('self-heal','domain-check','restore-test')";
const later = (left, right) => (!right || (left && left.key > right.key) ? left : right);

const newestBackups = () => new Map(db.prepare(`SELECT s.id AS siteId,b.id,b.captured_at AS capturedAt,b.size,COALESCE(m.original_path,b.path) AS path,j.created_at||j.id AS jobKey,json_extract(j.details,'$.downtimeSeconds') AS downtimeSeconds
  FROM sites s JOIN backups b ON b.id=(SELECT n.id FROM backups n WHERE n.site_id=s.id ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)
  JOIN jobs j ON j.id=b.job_id LEFT JOIN backup_main_removed m ON m.backup_id=b.id`).all().map(row => [row.siteId, row]));

const checkedSites = () => new Set(db.prepare(`SELECT s.id FROM sites s WHERE EXISTS(SELECT 1 FROM backups b LEFT JOIN backup_verifications v ON v.backup_id=b.id AND v.kind='integrity'
  WHERE b.site_id=s.id AND (v.status='passed' OR (COALESCE(v.status,'not-tested')='not-tested' AND b.verified=1)))`).all().map(row => row.id));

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
    if (any.key > doneKey) open.set(siteId, { backup: backup?.key > doneKey ? backup : null, any });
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
  const backups = newestBackups(), checked = checkedSites(), failures = openFailures(backups), job = db.prepare('SELECT * FROM jobs WHERE id=?');
  return db.prepare('SELECT id FROM sites WHERE id NOT IN (SELECT site_id FROM site_archives)').all().map(({ id: siteId }) => {
    const last = backups.get(siteId), { backup, any } = failures.get(siteId) ?? {};
    return {
      siteId,
      lastBackup: last ? { id: last.id, capturedAt: last.capturedAt, size: last.size, targetId: targetIdOfPath(last.path), downtimeSeconds: last.downtimeSeconds } : null,
      hasCheckedBackup: checked.has(siteId),
      failedBackupJob: backup ? { id: backup.id, status: backup.status, createdAt: backup.at } : null,
      attentionJob: any ? job.get(any.id) : null,
    };
  });
}
