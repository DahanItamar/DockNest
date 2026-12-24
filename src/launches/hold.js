import { db } from '../db.js';

export const LAUNCH_HELD = serverExpr => `EXISTS(SELECT 1 FROM site_launches hl WHERE hl.server_id=(${serverExpr}) AND (hl.state='needs_attention' OR (hl.state='running' AND NOT EXISTS(SELECT 1 FROM site_launch_steps hs WHERE hs.launch_id=hl.id AND hs.step='save' AND hs.state='done')) OR EXISTS(SELECT 1 FROM site_launch_steps hr WHERE hr.launch_id=hl.id AND hr.state='launch_running' AND hr.step<>'first_backup')))`;
export const LAUNCH_STUCK = serverExprs => `EXISTS(SELECT 1 FROM site_launches hl WHERE hl.server_id IN (${serverExprs}) AND hl.state='needs_attention')`;
export const launchHeld = serverId => Boolean(db.prepare(`SELECT ${LAUNCH_HELD('?')} AS held`).get(String(serverId)).held);
export const launchActive = serverId => db.prepare("SELECT id FROM site_launches WHERE server_id=? AND state IN ('queued','running','needs_attention') LIMIT 1").get(String(serverId))?.id ?? null;
