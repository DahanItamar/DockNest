import { createHash } from 'node:crypto';
import { pageOf, pageParts } from './page.js';

const withHash = html => ({ html, sha256: createHash('sha256').update(html).digest('hex') });
const failed = () => { console.error('MAINTENANCE_PAGE_FAILED'); return null; };
export async function currentPages(siteIds) {
  const made = new Map(), pages = new Map();
  for (const siteId of siteIds) {
    const parts = pageParts(siteId), key = JSON.stringify(parts);
    if (!made.has(key)) made.set(key, await pageOf(parts).then(withHash, failed));
    if (made.get(key)) pages.set(siteId, made.get(key));
  }
  return pages;
}
export const currentPage = async siteId => (await currentPages([siteId])).get(siteId);
