import { db, audit } from '../db.js';
import { seal, open } from '../crypto.js';

export const RECONNECT_STATUS = 'needs_reconnect';
const row = targetId => db.prepare("SELECT credential,status FROM storage_targets WHERE id=? AND auth_type='rclone'").get(targetId);
export function loadSecrets(targetId) {
  const found = row(targetId);
  if (!found) return null;
  return JSON.parse(open(found.credential));
}
export function hiddenByClientChange(path, createdAt) {
  const target = /^rclone:([^:]+):/.exec(String(path ?? ''))?.[1];
  const stamp = target ? settingsOf(target)?.clientChangedAt : null;
  return Boolean(stamp && createdAt && String(createdAt) < String(stamp));
}
export function saveSettings(targetId, patch) { writeSettings(targetId, patch); }
export function settingsOf(targetId) {
  try { return JSON.parse(db.prepare('SELECT settings FROM storage_target_settings WHERE target_id=?').get(targetId)?.settings || 'null'); } catch { return null; }
}
function writeSettings(targetId, patch) {
  const settings = { ...(settingsOf(targetId) ?? {}), ...patch };
  db.prepare("INSERT INTO storage_target_settings VALUES(?,'rclone',?) ON CONFLICT(target_id) DO UPDATE SET settings=excluded.settings").run(targetId, JSON.stringify(settings));
}
export function saveToken(targetId, token) {
  const secrets = loadSecrets(targetId);
  if (!secrets) return false;
  db.prepare('UPDATE storage_targets SET credential=? WHERE id=?').run(seal(JSON.stringify({ ...secrets, token })), targetId);
  writeSettings(targetId, { tokenExpiresAt: token.expiry || null });
  return true;
}
export function replaceToken(targetId, token, client, actor) {
  const secrets = loadSecrets(targetId);
  if (!secrets) return false;
  const next = { ...secrets, token, ...(client?.clientId ? { clientId: client.clientId, clientSecret: client.clientSecret } : {}) };
  db.prepare("UPDATE storage_targets SET credential=?,status='connected' WHERE id=?").run(seal(JSON.stringify(next)), targetId);
  writeSettings(targetId, { tokenExpiresAt: token.expiry || null, ...(client?.clientId ? { clientIdSet: true } : {}) });
  audit(actor, 'storage.reconnected', targetId, {});
  return true;
}
export function markReconnect(targetId) {
  const found = row(targetId);
  if (!found || found.status === RECONNECT_STATUS) return false;
  db.prepare('UPDATE storage_targets SET status=? WHERE id=?').run(RECONNECT_STATUS, targetId);
  audit('system', 'storage.reconnect_needed', targetId, {});
  return true;
}
