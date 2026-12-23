import { db } from '../db.js';

export const HELD = "t.started_at IS NOT NULL AND (t.result IS NULL OR t.cleanup IN ('pending','failed'))";
export const STUCK = "t.started_at IS NOT NULL AND t.cleanup='failed'";
export const heldBy = serverId => db.prepare(`SELECT t.id FROM restore_tests t WHERE t.server_id=? AND ${HELD}`).get(serverId)?.id ?? null;
