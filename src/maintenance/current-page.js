import { createHash } from 'node:crypto';
import { maintenanceHtml } from '../engine.js';

const withHash = html => ({ html, sha256: createHash('sha256').update(html).digest('hex') });
export async function currentPages(siteIds) {
  const page = withHash(Buffer.from(await maintenanceHtml(), 'base64'));
  return new Map(siteIds.map(siteId => [siteId, page]));
}
export const currentPage = async siteId => (await currentPages([siteId])).get(siteId);
