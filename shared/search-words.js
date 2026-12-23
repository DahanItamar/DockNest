export const MOST_SEARCH_WORDS = 8;
export const TOO_MANY_SEARCH_WORDS = `Search with up to ${MOST_SEARCH_WORDS} different words.`;
export const searchWords = text => [...new Set(text.toLowerCase().split(/\s+/).filter(Boolean))];
export const tooManySearchWords = words => words.length > MOST_SEARCH_WORDS;
export function findBackups({ backups, apps }, query) {
  const words = searchWords(query), names = new Map(apps.map(app => [app.id, app.name.toLowerCase()]));
  if (!words.length) return backups;
  if (tooManySearchWords(words)) return [];
  return backups.filter(backup => { const text = JSON.stringify(backup).toLowerCase(), name = names.get(backup.siteId) ?? ''; return words.every(word => text.includes(word) || name.includes(word)); });
}
