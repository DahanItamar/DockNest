import { randomUUID } from 'node:crypto';
import { db } from './db.js';

db.exec('CREATE TEMP TABLE IF NOT EXISTS lane_holds(lane TEXT NOT NULL,server_id TEXT NOT NULL)');
export const LANE_HELD = serverExprs => `EXISTS(SELECT 1 FROM temp.lane_holds h WHERE h.server_id IN (${serverExprs}))`;

export function jobServers(job) {
  let details = {};
  try { details = JSON.parse(job.details || '{}') ?? {}; } catch { }
  const siteServer = db.prepare('SELECT server_id FROM sites WHERE id=?').get(job.site_id)?.server_id;
  return [details.targetServerId ?? siteServer, details.sourceServerId];
}
export async function holdServers(serverIds, work) {
  const lane = randomUUID();
  for (const serverId of new Set(serverIds.filter(Boolean))) db.prepare('INSERT INTO temp.lane_holds(lane,server_id) VALUES(?,?)').run(lane, String(serverId));
  try { return await work(); }
  finally { db.prepare('DELETE FROM temp.lane_holds WHERE lane=?').run(lane); }
}
export const holdingJob = execute => job => job.status === 'heal_queued' ? execute(job) : holdServers(jobServers(job), () => execute(job));
export const holdingServer = (execute, serverOf) => item => holdServers([serverOf(item)], () => execute(item));
