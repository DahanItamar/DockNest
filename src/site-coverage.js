import { db } from './db.js';
import { coverageIndex, overlaps, overlapMessage } from '../shared/backup-coverage.js';

export const activeApps = serverId => db.prepare('SELECT id,name,server_id AS serverId,config FROM sites WHERE server_id=? AND id NOT IN (SELECT site_id FROM site_archives)').all(serverId).map(row => ({ ...row, config: JSON.parse(row.config) }));
export function coverageConflict(serverId, config, { exceptSiteId, keep } = {}) {
  const overlap = overlaps(config, coverageIndex(activeApps(serverId), serverId, { exceptSiteId, keep }));
  return overlap.items.length ? { error: overlapMessage(overlap), code: 'CONTAINER_ALREADY_BACKED_UP' } : null;
}
