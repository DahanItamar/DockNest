import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import { DEFAULT_INTERVAL, MIN_INTERVAL, MAX_INTERVAL } from './incremental.js';

// Settings > Backup defaults (issues #304, #314): what every new app starts with. Two sets, one per backup type:
// `full` (schedule, time zone, backups to keep) and `incremental` (the same, plus `interval`, the increments between two
// full backups in the per-app unit of src/incremental.js). `startAs` picks the type a new app starts as. A new app's
// schedule starts on; Add app can turn it off for that app. Existing apps never change here.
// Upgrade: nothing saved, or defaults saved by 3.0.3/3.0.4 ({schedule, timezone, retention, enabled}), read as
// startAs 'full' with those values, and incremental as a copy of them with the per-app default interval. Their
// `enabled` (whether a new app's schedule started on) is no longer used: new apps' schedules start on.
const KEY = 'backup_defaults';
const LEGACY = Object.freeze({ schedule: '0 2 * * *', timezone: 'Asia/Jerusalem', retention: 7 });

const validZone = zone => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
export const validCron = (schedule, timezone) => { try { CronExpressionParser.parse(schedule, { tz: validZone(timezone) ? timezone : 'UTC' }).next(); return schedule.trim().split(/\s+/).length === 5; } catch { return false; } };
const zone = z.string().trim().min(1).max(100).refine(validZone, 'Choose a valid time zone.');
const cron = { message: 'Enter a valid five-field schedule.', path: ['schedule'] };
const when = { schedule: z.string().trim().min(9).max(100), timezone: zone, retention: z.number().int().min(1).max(1000) };
const interval = z.number().int().min(MIN_INTERVAL).max(MAX_INTERVAL); // The same limits as each app's own setting.
const fullSet = z.object(when).strict().refine(value => validCron(value.schedule, value.timezone), cron);
const incrementalSet = z.object({ ...when, interval }).strict().refine(value => validCron(value.schedule, value.timezone), cron);
// `enabled` from a page loaded before the update is accepted and ignored.
export const backupDefaultsSchema = z.object({ startAs: z.enum(['full', 'incremental']), enabled: z.boolean().optional(), full: fullSet, incremental: incrementalSet }).strict().transform(({ enabled: _ignored, ...value }) => value);
// The 3.0.3 shape: an older page may still send it, and old rows hold it.
const legacySchema = z.object({ ...when, enabled: z.boolean().optional() }).strict().refine(value => validCron(value.schedule, value.timezone), cron);
// The choice for one new app (Add app): a type and its values.
const choiceSchema = z.object({ type: z.enum(['full', 'incremental']), ...when, enabled: z.boolean(), interval: interval.optional() }).strict().refine(value => validCron(value.schedule, value.timezone), cron);

const fromLegacy = ({ schedule, timezone, retention }) => ({ startAs: 'full', full: { schedule, timezone, retention }, incremental: { schedule, timezone, retention, interval: DEFAULT_INTERVAL } });
export const LEGACY_BACKUP_DEFAULTS = Object.freeze(fromLegacy(LEGACY));

export function backupDefaults(database) {
  const row = database.prepare('SELECT value FROM settings WHERE key=?').get(KEY);
  if (!row) return { ...LEGACY_BACKUP_DEFAULTS, saved: false };
  try {
    const value = JSON.parse(row.value);
    return { ...('full' in Object(value) ? backupDefaultsSchema.parse(value) : fromLegacy(legacySchema.parse(value))), saved: true };
  } catch { return { ...LEGACY_BACKUP_DEFAULTS, saved: false }; } // An unreadable value never blocks adding an app.
}
// A page loaded before the update sends the 3.0.3 shape: it changes the Full set only.
export function saveBackupDefaults(database, input) {
  const value = input && typeof input === 'object' && !Array.isArray(input) && !('full' in input)
    ? (({ schedule, timezone, retention }) => { const now = backupDefaults(database); return { startAs: now.startAs, full: { schedule, timezone, retention }, incremental: now.incremental }; })(legacySchema.parse(input))
    : backupDefaultsSchema.parse(input);
  database.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify(value));
  return { ...value, saved: true };
}
// The policy and incremental setting a new app gets. `chosen` is the Add app choice ({type, schedule, timezone,
// retention, enabled, interval?}; the 3.0.3 shape counts as Full); without it, the defaults of the type new apps start
// as, with its schedule on. `canIncremental` false (a static site) makes it Full; `canChooseType` false (not an administrator) keeps the
// default type and length, so only the schedule is the caller's. next_run is set only when the schedule starts on.
export function newAppPolicy(database, at = new Date(), chosen = null, { canIncremental = true, canChooseType = true } = {}) {
  const defaults = backupDefaults(database);
  let pick = chosen ? ('type' in Object(chosen) ? choiceSchema.parse(chosen) : { type: 'full', enabled: true, ...legacySchema.parse(chosen) }) : null;
  if (!pick) { const type = canIncremental ? defaults.startAs : 'full'; pick = { type, ...defaults[type], enabled: true }; }
  if (!canChooseType) pick = { ...pick, type: defaults.startAs, interval: defaults.incremental.interval };
  if (!canIncremental) pick = { ...pick, type: 'full' };
  const { schedule, timezone, retention, enabled } = pick, incremental = pick.type === 'incremental';
  const nextRun = enabled ? CronExpressionParser.parse(schedule, { tz: timezone, currentDate: at }).next().toISOString() : null;
  return { schedule, timezone, retention, enabled, nextRun, incremental: { enabled: incremental, interval: pick.interval ?? defaults.incremental.interval } };
}
// The next runs of a schedule in a time zone, for the live preview. Pure computation: it reads and writes nothing.
export function previewRuns(input, count = 3, at = new Date()) {
  const { schedule, timezone } = z.object({ schedule: z.string().trim().min(9).max(100), timezone: zone }).parse(input);
  if (!validCron(schedule, timezone)) return { valid: false, runs: [] };
  const parsed = CronExpressionParser.parse(schedule, { tz: timezone, currentDate: at }), runs = [];
  for (let index = 0; index < count; index++) runs.push(parsed.next().toISOString());
  return { valid: true, runs };
}
