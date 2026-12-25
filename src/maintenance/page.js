import { readFile } from 'node:fs/promises';
import { HTML_LIMITS } from '../../shared/maintenance-html.js';
import { renderMaintenancePage } from '../../shared/maintenance-page.js';
import { customPage } from './custom.js';
import { designFor, storedLogo } from './designs.js';

export const PAGE_BYTES = HTML_LIMITS.finishedBytes;
const fontFile = folder => readFile(new URL(`../../${folder}/fonts/Roboto-Latin.woff2`, import.meta.url));
const dataUrl = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const pictureUrl = sha256 => { const stored = sha256 ? storedLogo(sha256) : null; return stored && dataUrl(stored.type, stored.bytes); };
export function pageParts(siteId) {
  const { design } = designFor(siteId);
  return { design, custom: customPage(design.custom) };
}
export async function pageOf({ design, custom }) {
  const font = dataUrl('font/woff2', await fontFile('dist').catch(error => { if (error.code !== 'ENOENT') throw error; return fontFile('public'); }));
  const logo = pictureUrl(design.logo), pictureData = pictureUrl(custom?.picture);
  const page = Buffer.from(renderMaintenancePage({ ...design, logo: logo && design.logo }, { font, logo, look: custom?.look, html: custom?.html, picture: pictureData && custom.picture, pictureData }));
  if (page.length > PAGE_BYTES) throw new Error('The maintenance page is too large. Use a smaller logo or a shorter message.');
  return page;
}
export const maintenancePage = async siteId => pageOf(pageParts(siteId));
