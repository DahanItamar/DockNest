export const PRESETS = Object.freeze([30, 90, 365]);
export const DEFAULT_DAYS = 90;
export const MAX_DAYS = 365;
export const ACTION_LABELS = Object.freeze({ backup: 'Back up now', 'restore-test': 'Run restore test' });
const DAY_MS = 86_400_000;
const startOfDay = ms => { const date = new Date(ms); date.setHours(0, 0, 0, 0); return date.getTime(); };
export function isoDay(ms) { const date = new Date(ms); return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); }
export function daysUntil(day, now = Date.now()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day ?? ''));
  if (!match) return null;
  const picked = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return Math.round((picked - startOfDay(now)) / DAY_MS);
}
export const dateLimits = (now = Date.now()) => ({ min: isoDay(now + DAY_MS), max: isoDay(now + MAX_DAYS * DAY_MS) });
export function expiryDays({ preset, date }, now = Date.now()) {
  if (date) { const days = daysUntil(date, now); return days !== null && days >= 1 && days <= MAX_DAYS ? days : null; }
  return PRESETS.includes(preset) ? preset : null;
}
export function problems({ name, apps, actions, preset, date }, now = Date.now()) {
  return {
    name: name.trim() ? null : 'Give the token a name.',
    apps: apps.size ? null : 'Choose at least one app.',
    actions: actions.size ? null : 'Choose at least one action.',
    expiry: expiryDays({ preset, date }, now) ? null : date ? `Pick a date within the next ${MAX_DAYS} days.` : 'Choose when this token expires.',
  };
}
export const daysLeft = (expiresAt, now = Date.now()) => Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / DAY_MS));
export const countLabel = (count, word) => `${count === 0 ? 'No' : count} ${word}${count === 1 ? '' : 's'}`;
export const exampleCommand = (origin, appId = '<app id>') => `curl -X POST ${origin}/api/automation/apps/${appId}/backup \\\n  -H "Authorization: Bearer $DOCKNEST_TOKEN"`;
