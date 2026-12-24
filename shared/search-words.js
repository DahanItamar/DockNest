export const MOST_SEARCH_WORDS = 8;
export const TOO_MANY_SEARCH_WORDS = `Search with up to ${MOST_SEARCH_WORDS} different words.`;
export const searchWords = text => [...new Set(text.toLowerCase().split(/\s+/).filter(Boolean))];
export const tooManySearchWords = words => words.length > MOST_SEARCH_WORDS;
export function shownDates(timeZone) {
  const shape = { day: '2-digit', month: '2-digit', year: 'numeric' };
  let format;
  try { format = new Intl.DateTimeFormat('en-GB', { ...shape, timeZone }); } catch { format = new Intl.DateTimeFormat('en-GB', { ...shape, timeZone: 'UTC' }); }
  return value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : format.format(date); };
}
export function findBackups({ backups, apps }, query, timeZone) {
  const words = searchWords(query);
  if (!words.length) return backups;
  if (tooManySearchWords(words)) return [];
  const names = new Map(apps.map(app => [app?.id, String(app?.name ?? '').toLowerCase()])), shown = words.some(word => word.includes('/')) ? shownDates(timeZone) : () => '';
  return backups.filter(backup => { const text = JSON.stringify(backup).toLowerCase(), name = names.get(backup.siteId) ?? '', date = shown(backup.capturedAt); return words.every(word => text.includes(word) || name.includes(word) || (word.includes('/') && date.includes(word))); });
}
