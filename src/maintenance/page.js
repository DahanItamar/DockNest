import { readFile } from 'node:fs/promises';
import { renderMaintenancePage } from '../../shared/maintenance-page.js';
import { designFor, storedLogo } from './designs.js';

export const PAGE_BYTES = 245_760;
const dataUrl = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
export async function pageOf(design) {
  const font = dataUrl('font/woff2', await readFile(new URL('../../dist/fonts/Roboto-Latin.woff2', import.meta.url)));
  const stored = design.logo ? storedLogo(design.logo) : null;
  const page = Buffer.from(renderMaintenancePage({ ...design, logo: stored ? design.logo : null }, { font, logo: stored && dataUrl(stored.type, stored.bytes) }));
  if (page.length > PAGE_BYTES) throw new Error('The maintenance page is too large. Use a smaller logo or a shorter message.');
  return page;
}
export const maintenancePage = async siteId => pageOf(designFor(siteId).design);
