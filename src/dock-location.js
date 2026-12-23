import os from 'node:os';
import { db } from './db.js';

const KEY = 'docknest_location', CONTAINER_HOSTNAME = /^[0-9a-f]{12}$/;

function savedScans(hostname) {
  try {
    const saved = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(KEY)?.value ?? 'null');
    return saved?.hostname === hostname && Array.isArray(saved.scans) ? saved.scans.filter(scan => typeof scan?.serverId === 'string') : [];
  } catch { return []; }
}
const save = (hostname, scans) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify({ hostname, scans }));

export function recordDockLocation(serverId, containers, hostname = os.hostname()) {
  if (!CONTAINER_HOSTNAME.test(hostname) || !Array.isArray(containers)) return false;
  const server = db.prepare('SELECT host_key FROM servers WHERE id=?').get(serverId);
  if (!server) return false;
  const scans = savedScans(hostname), before = scans.find(scan => scan.serverId === serverId && scan.hostKey === server.host_key);
  const found = before?.found === true || containers.some(container => typeof container?.id === 'string' && container.id.startsWith(hostname));
  save(hostname, [...scans.filter(scan => scan.serverId !== serverId), { serverId, hostKey: server.host_key, found }]);
  return found;
}

export function dockLocation(hostname = os.hostname()) {
  if (!CONTAINER_HOSTNAME.test(hostname)) return { serverId: null, why: 'hand' };
  const servers = new Map(db.prepare('SELECT id,host_key FROM servers').all().map(server => [server.id, server.host_key]));
  const scans = savedScans(hostname).filter(scan => servers.has(scan.serverId) && servers.get(scan.serverId) === scan.hostKey), found = scans.filter(scan => scan.found === true);
  if (!found.length) return { serverId: null, why: scans.length < servers.size ? 'scan' : 'hand' };
  return new Set(found.map(scan => scan.hostKey)).size === 1 ? { serverId: found[0].serverId, why: null } : { serverId: null, why: 'copies' };
}

export function forgetDockLocation(serverId) {
  const hostname = os.hostname(), scans = savedScans(hostname);
  if (scans.some(scan => scan.serverId === serverId)) save(hostname, scans.filter(scan => scan.serverId !== serverId));
}
