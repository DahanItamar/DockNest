import { CronExpressionParser } from 'cron-parser';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const formats = new Map();
const offsetAt = (ms, zone) => {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const p = Object.fromEntries(formats.get(zone).formatToParts(ms).map(part => [part.type, part.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
};

export function nextClockChange(ms, zone, horizon = 3 * DAY_MS) {
  const before = offsetAt(ms, zone);
  for (let low = ms, high = ms + HOUR_MS; high <= ms + horizon; low = high, high += HOUR_MS) {
    if (offsetAt(high, zone) === before) continue;
    let lo = low, hi = high;
    while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (offsetAt(mid, zone) === before) lo = mid; else hi = mid; }
    return Math.ceil(hi / 60_000) * 60_000;
  }
  return null;
}

const attemptAfter = (schedule, zone, ms) => CronExpressionParser.parse(schedule, { tz: zone, currentDate: new Date(ms) }).next().toDate();

export function resumeAfter(schedule, zone, lastMs, onFailure) {
  let change = null;
  try { change = nextClockChange(lastMs, zone); } catch { }
  for (const from of [change, lastMs + 60_000, lastMs + HOUR_MS, lastMs + 2 * HOUR_MS, lastMs + DAY_MS]) {
    if (from === null) continue;
    try { const next = attemptAfter(schedule, zone, from); if (next.getTime() > lastMs) return next; } catch { if (onFailure && onFailure() === false) return null; }
  }
  return null;
}

export function nextRunAfter(schedule, timezone, from) {
  const zone = timezone || 'UTC';
  try { return attemptAfter(schedule, zone, from.getTime()); } catch (error) {
    const next = resumeAfter(schedule, zone, from.getTime());
    if (!next) throw error;
    return next;
  }
}
