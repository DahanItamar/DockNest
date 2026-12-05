import { db } from './db.js';

export const HOLD_MS = 45 * 60_000;
const PREFIX = 'cleanup_hold:';
export const CLEANUP_HELD = serverExpr => `EXISTS(SELECT 1 FROM settings h WHERE h.key='${PREFIX}'||(${serverExpr}) AND CAST(json_extract(h.value,'$.expiresAt') AS INTEGER)>CAST(strftime('%s','now') AS INTEGER)*1000)`;
export const cleanupHeld = serverId => Boolean(db.prepare(`SELECT ${CLEANUP_HELD('?')} AS held`).get(String(serverId)).held);

export function takeCleanupHold(serverId, actor, check) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const reason = check();
    if (reason) { db.exec('ROLLBACK'); return reason; }
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(PREFIX + serverId, JSON.stringify({ actor, at: new Date().toISOString(), expiresAt: Date.now() + HOLD_MS }));
    db.exec('COMMIT');
    return null;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export const releaseCleanupHold = serverId => { db.prepare('DELETE FROM settings WHERE key=?').run(PREFIX + serverId); };
