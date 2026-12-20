import { db } from '../db.js';
import { statFile, targetMode, targetPrefix } from '../storage.js';
import { newestStored, recordObjectLock, settleProtection } from './protection.js';

export async function recheckProtection(targetIds) {
  for (const targetId of new Set(targetIds)) {
    const row = db.prepare('SELECT id,auth_type FROM storage_targets WHERE id=?').get(targetId);
    if (!row || targetMode(row) !== 's3') continue;
    const newest = newestStored(targetId, targetPrefix({ mode: 's3', id: targetId }));
    const attributes = newest ? await statFile(newest).catch(() => null) : null;
    if (attributes) recordObjectLock(targetId, attributes);
    settleProtection(targetId);
  }
}
