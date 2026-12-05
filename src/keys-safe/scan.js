import { siteInfo, transport } from '../engine.js';
import { keysRequest } from './fingerprint.js';
import { recordScan } from './store.js';

const refusal = (code, message) => Object.assign(new Error(message), { status: 409, code });
export async function confirmKnownGood(siteId, { source, actor, only = null, rekey = false, blocked = null, remote = transport.remote }) {
  const { site, server } = siteInfo(siteId);
  if (site.config.kind === 'static') throw refusal('NOT_APPLICABLE', 'A static website has no Compose or env files to mark.');
  const scan = await remote(server, { operation: 'key-scan', config: site.config, keys: keysRequest(server.id) });
  if (!recordScan(siteId, scan, { trust: { source, actor, only, rekey, blocked } })) throw refusal('SCAN_FAILED', 'DockNest could not read the configuration of this app. Nothing was marked.');
}
export function safeEditItems(trust) {
  const written = new Set(Array.isArray(trust?.written) ? trust.written : []), project = typeof trust?.project === 'string' ? trust.project : null;
  const services = new Set(Array.isArray(trust?.recreated) ? trust.recreated : []);
  const recreated = container => services.has(container) || (project !== null && [...services].some(service => new RegExp(`^${literal(project)}[-_]${literal(service)}[-_]\\d+$`).test(container)));
  return item => {
    if (item.startsWith('/')) return written.has(item);
    const location = item.slice(item.indexOf('@') + 1);
    return location.startsWith('file:') ? written.has(location.slice(5)) : location.startsWith('env:') && recreated(location.slice(4));
  };
}
const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
