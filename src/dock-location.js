import os from 'node:os';
import { db } from './db.js';

const KEY = 'docknest_location', CONTAINER_HOSTNAME = /^[0-9a-f]{12}$/;

export function recordDockLocation(serverId, containers, hostname = os.hostname()) {
  if (!CONTAINER_HOSTNAME.test(hostname) || !Array.isArray(containers) || !containers.some(container => typeof container?.id === 'string' && container.id.startsWith(hostname))) return false;
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify({ hostname, serverId, seenAt: new Date().toISOString() }));
  return true;
}

export function dockServerId(hostname = os.hostname()) {
  try {
    const saved = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(KEY)?.value ?? 'null');
    return saved?.hostname === hostname ? db.prepare('SELECT id FROM servers WHERE id=?').get(String(saved.serverId))?.id ?? null : null;
  } catch { return null; }
}

export function forgetDockLocation(serverId) {
  db.prepare("DELETE FROM settings WHERE key=? AND json_valid(value) AND json_extract(value,'$.serverId')=?").run(KEY, serverId);
}
