import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';

// Settings > Backup defaults (issue #304): the schedule, time zone and retention every new app starts with, and whether
// that schedule starts on. Nothing saved keeps the behaviour of earlier releases, so an upgrade changes nothing.
// Existing apps never change here; each app keeps its own schedule.
const KEY = 'backup_defaults';
export const LEGACY_BACKUP_DEFAULTS = Object.freeze({ schedule: '0 2 * * *', timezone: 'Asia/Jerusalem', retention: 7, enabled: false });

const validZone = zone => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
export const validCron = (schedule, timezone) => { try { CronExpressionParser.parse(schedule, { tz: validZone(timezone) ? timezone : 'UTC' }).next(); return schedule.trim().split(/\s+/).length === 5; } catch { return false; } };
export const backupDefaultsSchema = z.object({
  schedule: z.string().trim().min(9).max(100),
  timezone: z.string().trim().min(1).max(100).refine(validZone, 'Choose a valid time zone.'),
  retention: z.number().int().min(1).max(1000),
  enabled: z.boolean(),
}).strict().refine(value => validCron(value.schedule, value.timezone), { message: 'Enter a valid five-field schedule.', path: ['schedule'] });

export function backupDefaults(database) {
  const row = database.prepare('SELECT value FROM settings WHERE key=?').get(KEY);
  if (!row) return { ...LEGACY_BACKUP_DEFAULTS, saved: false };
  try { return { ...backupDefaultsSchema.parse(JSON.parse(row.value)), saved: true }; }
  catch { return { ...LEGACY_BACKUP_DEFAULTS, saved: false }; } // An unreadable value never blocks adding an app.
}
export function saveBackupDefaults(database, input) {
  const value = backupDefaultsSchema.parse(input);
  database.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify(value));
  return { ...value, saved: true };
}
// The policy row a new app gets: the schedule chosen in the Add app wizard, else the saved defaults. next_run is set
// only when the schedule starts on.
export function newAppPolicy(database, at = new Date(), chosen = null) {
  const { schedule, timezone, retention, enabled } = chosen ? backupDefaultsSchema.parse(chosen) : backupDefaults(database);
  const nextRun = enabled ? CronExpressionParser.parse(schedule, { tz: timezone, currentDate: at }).next().toISOString() : null;
  return { schedule, timezone, retention, enabled, nextRun };
}
// The next runs of a schedule in a time zone, for the live preview. Pure computation: it reads and writes nothing.
export function previewRuns(input, count = 3, at = new Date()) {
  const { schedule, timezone } = z.object({ schedule: z.string().trim().min(9).max(100), timezone: z.string().trim().min(1).max(100).refine(validZone, 'Choose a valid time zone.') }).parse(input);
  if (!validCron(schedule, timezone)) return { valid: false, runs: [] };
  const cron = CronExpressionParser.parse(schedule, { tz: timezone, currentDate: at }), runs = [];
  for (let index = 0; index < count; index++) runs.push(cron.next().toISOString());
  return { valid: true, runs };
}
