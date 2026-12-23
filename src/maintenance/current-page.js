import { createHash } from 'node:crypto';
import { pageOf, pageParts } from './page.js';
import { storedLogo } from './designs.js';

const KEPT = 5000, hashes = new Map(), hashOf = bytes => createHash('sha256').update(bytes).digest('hex');
const withHash = html => ({ html, sha256: hashOf(html) });
const failed = () => { console.error('MAINTENANCE_PAGE_FAILED'); return null; };
export async function currentHashes(siteIds) {
  const made = new Map(), found = new Map();
  for (const siteId of siteIds) {
    const parts = pageParts(siteId), pictures = [parts.design.logo, parts.custom?.picture].map(sha256 => Boolean(sha256 && storedLogo(sha256))), key = hashOf(JSON.stringify([parts, pictures]));
    if (!made.has(key)) {
      made.set(key, hashes.get(key) ?? await pageOf(parts).then(hashOf, failed));
      if (hashes.size >= KEPT && !hashes.has(key)) hashes.delete(hashes.keys().next().value);
      if (made.get(key)) hashes.set(key, made.get(key));
    }
    if (made.get(key)) found.set(siteId, made.get(key));
  }
  return found;
}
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
