import { CronExpressionParser } from 'cron-parser';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const formats = new Map();
const offsetAt = (ms, zone) => {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const p = Object.fromEntries(formats.get(zone).formatToParts(ms).map(part => [part.type, part.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
};

function nextClockChange(ms, zone) {
  const before = offsetAt(ms, zone);
  for (let low = ms, high = ms + HOUR_MS; high <= ms + 3 * DAY_MS; low = high, high += HOUR_MS) {
    if (offsetAt(high, zone) === before) continue;
    let lo = low, hi = high;
    while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (offsetAt(mid, zone) === before) lo = mid; else hi = mid; }
    return Math.ceil(hi / 60_000) * 60_000;
  }
  return null;
}

export function nextRunAfter(schedule, timezone, from) {
  const zone = timezone || 'UTC', start = from.getTime();
  const attempt = ms => CronExpressionParser.parse(schedule, { tz: zone, currentDate: new Date(ms) }).next().toDate();
  try { return attempt(start); } catch (error) {
    let change = null;
    try { change = nextClockChange(start, zone); } catch { throw error; }
    for (const candidate of [change, start + HOUR_MS, start + 2 * HOUR_MS, start + DAY_MS]) {
      if (candidate === null) continue;
      try { const next = attempt(candidate); if (next.getTime() > start) return next; } catch { }
    }
    throw error;
  }
}
