import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HTML_LIMITS, HtmlRefused, cleanHtmlPage } from '../../shared/maintenance-html.js';
import { cleanPicture, LogoRefused } from './logo.js';

const KEPT = 50, cleaned = new Map();
function pictureAgain(type, data) {
  if (data.length > HTML_LIMITS.pageBytes) return null;
  try { const { type: found, bytes } = cleanPicture(Buffer.from(data, 'base64')); return `data:${found};base64,${bytes.toString('base64')}`; }
  catch (error) { if (error instanceof LogoRefused) return null; throw error; }
}
export const cleanPage = input => cleanHtmlPage(input, pictureAgain);
export function storedPage(text) {
  const key = createHash('sha256').update(text).digest('hex');
  if (!cleaned.has(key)) {
    let page = null;
    try { page = cleanPage(JSON.parse(text)).page; } catch { page = null; }
    if (cleaned.size >= KEPT) cleaned.delete(cleaned.keys().next().value);
    cleaned.set(key, page && JSON.stringify(page) === text ? page : null);
  }
  return cleaned.get(key);
}
export const pageField = z.unknown().transform((value, context) => {
  try { return cleanPage(value); } catch (error) {
    if (!(error instanceof HtmlRefused)) throw error;
    context.addIssue({ code: 'custom', message: error.message });
    return z.NEVER;
  }
});
