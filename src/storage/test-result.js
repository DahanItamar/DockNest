import { db } from '../db.js';

const key = targetId => 'storage_test_failed:' + targetId;
export const lastTestFailedAt = targetId => db.prepare('SELECT value FROM settings WHERE key=?').get(key(targetId))?.value ?? null;
export const recordTestFailed = (targetId, at = new Date().toISOString()) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key(targetId), at);
export const clearTestFailed = targetId => db.prepare('DELETE FROM settings WHERE key=?').run(key(targetId));
