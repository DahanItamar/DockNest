import { db } from '../db.js';

const key = targetId => 'storage_test_failed:' + targetId;
export const lastTestFailedAt = targetId => db.prepare('SELECT value FROM settings WHERE key=?').get(key(targetId))?.value ?? null;
export const clearTestFailed = targetId => db.prepare('DELETE FROM settings WHERE key=?').run(key(targetId));

const recorded = new Map();
let started = 0;
export const startTest = () => ++started;
export function recordTest(targetId, test, failed) {
  if (test < (recorded.get(targetId) ?? 0)) return;
  recorded.set(targetId, test);
  if (failed) db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key(targetId), new Date().toISOString());
  else clearTestFailed(targetId);
}
