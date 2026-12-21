import { CronExpressionParser } from 'cron-parser';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CHANGE_STEP_MS = 6 * HOUR_MS;
const GAP_LOOKBACK_MS = 3 * HOUR_MS;
const formats = new Map();
const offsetAt = (ms, zone) => {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const p = Object.fromEntries(formats.get(zone).formatToParts(ms).map(part => [part.type, part.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
};

export function knownZone(zone) {
  if (typeof zone !== 'string' || !zone.trim()) return null;
  try { return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { return null; }
}

const changeBetween = (low, high, before, zone) => {
  let lo = low, hi = high;
  while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (offsetAt(mid, zone) === before) lo = mid; else hi = mid; }
  return hi;
};

export function nextClockChange(ms, zone, horizon = 3 * DAY_MS) {
  const before = offsetAt(ms, zone);
  for (let low = ms, high = ms + HOUR_MS; high <= ms + horizon; low = high, high += HOUR_MS) {
    if (offsetAt(high, zone) !== before) return Math.ceil(changeBetween(low, high, before, zone) / MINUTE_MS) * MINUTE_MS;
  }
  return null;
}

export function clockChanges(zone, fromMs, toMs) {
  const changes = [];
  let low = fromMs, before = offsetAt(low, zone);
  while (low < toMs) {
    const high = Math.min(low + CHANGE_STEP_MS, toMs), after = offsetAt(high, zone);
    if (after !== before) { const at = Math.floor(changeBetween(low, high, before, zone) / MINUTE_MS) * MINUTE_MS; changes.push({ at, wall: at + before, size: after - before }); }
    low = high; before = after;
  }
  return changes;
}

const gapRun = (schedule, gap, afterMs) => {
  const wall = CronExpressionParser.parse(schedule, { tz: 'UTC', currentDate: new Date(Math.max(gap.wall - 1, gap.wall + afterMs - gap.at)) }).next().toDate().getTime();
  return wall < gap.wall + gap.size ? gap.at + wall - gap.wall : null;
};

export function gapRunBetween(schedule, zone, afterMs, beforeMs) {
  for (const change of clockChanges(zone, afterMs - GAP_LOOKBACK_MS, beforeMs)) {
    if (change.size <= 0) continue;
    const run = gapRun(schedule, change, afterMs);
    if (run !== null && run > afterMs && run < beforeMs) return run;
  }
  return null;
}

const attemptAfter = (schedule, zone, ms) => CronExpressionParser.parse(schedule, { tz: zone, currentDate: new Date(ms) }).next().toDate();

export function resumeAfter(schedule, zone, lastMs, onFailure) {
  let change = null;
  try { change = nextClockChange(lastMs, zone); } catch { }
  for (const from of [change, lastMs + MINUTE_MS, lastMs + HOUR_MS, lastMs + 2 * HOUR_MS, lastMs + DAY_MS]) {
    if (from === null) continue;
    try { const next = attemptAfter(schedule, zone, from); if (next.getTime() > lastMs) return next; } catch { if (onFailure && onFailure() === false) return null; }
  }
  return null;
}

export function plannedAfter(schedule, zone, fromMs, onFailure) {
  let next;
  try { next = attemptAfter(schedule, zone, fromMs).getTime(); } catch {
    if (onFailure && onFailure() === false) return null;
    const found = resumeAfter(schedule, zone, fromMs, onFailure);
    if (!found) return null;
    next = found.getTime();
  }
  return gapRunBetween(schedule, zone, fromMs, next) ?? next;
}

export function nextRunAfter(schedule, timezone, from) {
  const zone = knownZone(timezone);
  if (!zone) throw new RangeError('The schedule time zone is not known on this server.');
  const next = plannedAfter(schedule, zone, from.getTime());
  if (next === null) throw new Error('The schedule has no next run.');
  return new Date(next);
}
