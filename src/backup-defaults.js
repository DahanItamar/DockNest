import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import { DEFAULT_INTERVAL, MIN_INTERVAL, MAX_INTERVAL } from './incremental.js';
import { knownZone } from './next-run.js';

const KEY = 'backup_defaults';
const LEGACY = Object.freeze({ schedule: '0 2 * * *', timezone: 'Asia/Jerusalem', retention: 7 });

const validZone = zone => knownZone(zone) !== null;
export const validCron = (schedule, timezone) => { try { CronExpressionParser.parse(schedule, { tz: validZone(timezone) ? timezone : 'UTC' }).next(); return schedule.trim().split(/\s+/).length === 5; } catch { return false; } };
const zone = z.string().trim().min(1).max(100).refine(validZone, 'Choose a valid time zone.').transform(knownZone);
const cron = { message: 'Enter a valid five-field schedule.', path: ['schedule'] };
const when = { schedule: z.string().trim().min(9).max(100), timezone: zone, retention: z.number().int().min(1).max(1000) };
const interval = z.number().int().min(MIN_INTERVAL).max(MAX_INTERVAL);
const fullSet = z.object(when).strict().refine(value => validCron(value.schedule, value.timezone), cron);
const incrementalSet = z.object({ ...when, interval }).strict().refine(value => validCron(value.schedule, value.timezone), cron);
export const backupDefaultsSchema = z.object({ startAs: z.enum(['full', 'incremental']), enabled: z.boolean().optional(), full: fullSet, incremental: incrementalSet }).strict().transform(({ enabled: _ignored, ...value }) => value);
const legacySchema = z.object({ ...when, enabled: z.boolean().optional() }).strict().refine(value => validCron(value.schedule, value.timezone), cron);
const choiceSchema = z.object({ type: z.enum(['full', 'incremental']), ...when, enabled: z.boolean(), interval: interval.optional() }).strict().refine(value => validCron(value.schedule, value.timezone), cron);

const fromLegacy = ({ schedule, timezone, retention }) => ({ startAs: 'full', full: { schedule, timezone, retention }, incremental: { schedule, timezone, retention, interval: DEFAULT_INTERVAL } });
export const LEGACY_BACKUP_DEFAULTS = Object.freeze(fromLegacy(LEGACY));

export function backupDefaults(database) {
  const row = database.prepare('SELECT value FROM settings WHERE key=?').get(KEY);
  if (!row) return { ...LEGACY_BACKUP_DEFAULTS, saved: false };
  try {
    const value = JSON.parse(row.value);
    return { ...('full' in Object(value) ? backupDefaultsSchema.parse(value) : fromLegacy(legacySchema.parse(value))), saved: true };
  } catch { return { ...LEGACY_BACKUP_DEFAULTS, saved: false, ...(storedZones(row.value).some(stored => !validZone(stored)) ? { zoneUnknown: true } : {}) }; }
}
const storedZones = text => {
  try { const value = Object(JSON.parse(text)); return [value.timezone, value.full?.timezone, value.incremental?.timezone].filter(stored => typeof stored === 'string'); } catch { return []; }
};
export function saveBackupDefaults(database, input) {
  const value = input && typeof input === 'object' && !Array.isArray(input) && !('full' in input)
    ? (({ schedule, timezone, retention }) => { const now = backupDefaults(database); return { startAs: now.startAs, full: { schedule, timezone, retention }, incremental: now.incremental }; })(legacySchema.parse(input))
    : backupDefaultsSchema.parse(input);
  database.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify(value));
  return { ...value, saved: true };
}
export function newAppPolicy(database, at = new Date(), chosen = null, { canIncremental = true, canChooseType = true } = {}) {
  const defaults = backupDefaults(database);
  let pick = chosen ? ('type' in Object(chosen) ? choiceSchema.parse(chosen) : { type: 'full', enabled: true, ...legacySchema.parse(chosen) }) : null;
  if (!pick && defaults.zoneUnknown) throw Object.assign(new Error('The saved backup defaults use a time zone this server does not know. Open Backup defaults, choose a time zone and save, then add the app again.'), { status: 400 });
  if (!pick) { const type = canIncremental ? defaults.startAs : 'full'; pick = { type, ...defaults[type], enabled: true }; }
  if (!canChooseType) pick = { ...pick, type: defaults.startAs, interval: defaults.incremental.interval };
  if (!canIncremental) pick = { ...pick, type: 'full' };
  const { schedule, timezone, retention, enabled } = pick, incremental = pick.type === 'incremental';
  const nextRun = enabled ? CronExpressionParser.parse(schedule, { tz: timezone, currentDate: at }).next().toISOString() : null;
  return { schedule, timezone, retention, enabled, nextRun, incremental: { enabled: incremental, interval: pick.interval ?? defaults.incremental.interval } };
}
export function previewRuns(input, count = 3, at = new Date()) {
  const { schedule, timezone } = z.object({ schedule: z.string().trim().min(9).max(100), timezone: zone }).parse(input);
  if (!validCron(schedule, timezone)) return { valid: false, runs: [] };
  const parsed = CronExpressionParser.parse(schedule, { tz: timezone, currentDate: at }), runs = [];
  for (let index = 0; index < count; index++) runs.push(parsed.next().toISOString());
  return { valid: true, runs };
}
