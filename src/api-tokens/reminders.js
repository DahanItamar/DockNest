import { db } from '../db.js';
import { notify } from '../notifications/store.js';

const DAY_MS = 86_400_000;
export const REMINDER_DAYS = 7;
let nextCheckAt = 0;
export function tickApiTokenReminders(now = Date.now(), { force = false } = {}) {
  if (!force && now < nextCheckAt) return 0;
  nextCheckAt = now + 3_600_000;
  const due = db.prepare('SELECT id,name,expires_at FROM api_tokens WHERE revoked_at IS NULL AND reminded_at IS NULL AND expires_at>? AND expires_at<=? AND julianday(expires_at)-julianday(created_at)>? ORDER BY expires_at,id LIMIT 50').all(new Date(now).toISOString(), new Date(now + REMINDER_DAYS * DAY_MS).toISOString(), REMINDER_DAYS);
  for (const token of due) {
    const claimed = db.prepare('UPDATE api_tokens SET reminded_at=? WHERE id=? AND reminded_at IS NULL').run(new Date(now).toISOString(), token.id).changes;
    if (claimed) notify({ type: 'api_token.expiring', key: token.id, siteName: token.name, when: token.expires_at.slice(0, 10) }, { at: now });
  }
  return due.length;
}
