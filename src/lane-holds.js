import { randomUUID } from 'node:crypto';
import { db } from './db.js';
import { LEASE_NAME } from './worker-lease.js';

const FIRST = 'lane_hold:', AFTER = 'lane_hold;';
export const LANE_HELD = serverExprs => `EXISTS(SELECT 1 FROM settings h JOIN worker_lease hw ON hw.name='${LEASE_NAME}' AND hw.holder=json_extract(h.value,'$.holder') AND hw.expires_at>CAST(strftime('%s','now') AS INTEGER)*1000 WHERE h.key>='${FIRST}' AND h.key<'${AFTER}' AND json_extract(h.value,'$.serverId') IN (${serverExprs}))`;
export const laneHeld = serverId => Boolean(db.prepare(`SELECT ${LANE_HELD('?')} AS held`).get(String(serverId)).held);
export const clearLaneHolds = () => db.prepare('DELETE FROM settings WHERE key>=? AND key<?').run(FIRST, AFTER).changes;

export function jobServers(job) {
  let details = {};
  try { details = JSON.parse(job.details || '{}') ?? {}; } catch { }
  const siteServer = db.prepare('SELECT server_id FROM sites WHERE id=?').get(job.site_id)?.server_id;
  return [details.targetServerId ?? siteServer, details.sourceServerId];
}
export async function holdServers(holder, serverIds, work) {
  const lane = FIRST + randomUUID() + ':';
  for (const serverId of new Set(serverIds.filter(Boolean).map(String))) db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(lane + serverId, JSON.stringify({ holder, serverId }));
  try { return await work(); }
  finally { db.prepare('DELETE FROM settings WHERE key>=? AND key<?').run(lane, lane.slice(0, -1) + ';'); }
}
export const holdingJob = (execute, holder) => job => job.status === 'heal_queued' ? execute(job) : holdServers(holder, jobServers(job), () => execute(job));
export const holdingServer = (execute, serverOf, holder) => item => holdServers(holder, [serverOf(item)], () => execute(item));
