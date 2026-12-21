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

const ZONE_MEMO_ENTRIES = 1000;
const zones = new Map();
export function knownZone(zone) {
  if (typeof zone !== 'string' || !zone.trim()) return null;
  if (zones.has(zone)) return zones.get(zone);
  let known;
  try { known = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { known = null; }
  if (zones.size >= ZONE_MEMO_ENTRIES) zones.clear();
  zones.set(zone, known);
  return known;
}

export const scheduleZone = zone => zone === '' ? 'UTC' : knownZone(zone);

const changeBetween = (low, high, before, zone) => {
  let lo = low, hi = high;
  while (hi - lo > 1000) { const mid = Math.floor((lo + hi) / 2); if (offsetAt(mid, zone) === before) lo = mid; else hi = mid; }
  return hi;
};

function nextClockChange(ms, zone, horizon = 3 * DAY_MS) {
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

const GAP_MEMO_ENTRIES = 2000;
const gapMemo = new Map();
const attemptAfter = (schedule, zone, ms) => CronExpressionParser.parse(schedule, { tz: zone, currentDate: new Date(ms) }).next().toDate();
const wallSlots = (schedule, fromWall, toWall) => {
  const parsed = CronExpressionParser.parse(schedule, { tz: 'UTC', currentDate: new Date(fromWall - 1) }), slots = [];
  for (let wall = parsed.next().toDate().getTime(); wall < toWall; wall = parsed.next().toDate().getTime()) slots.push(wall);
  return slots;
};
const parserRuns = (schedule, zone, fromMs, toMs) => {
  const runs = [];
  try {
    for (let last = fromMs - 1, next = attemptAfter(schedule, zone, last).getTime(); next > last && next < toMs; last = next, next = attemptAfter(schedule, zone, last).getTime()) runs.push(next);
  } catch { return runs; }
  return runs;
};

const shiftedRuns = (schedule, zone, gap) => {
  const key = `${schedule}\n${zone}\n${gap.at}`;
  if (gapMemo.has(key)) return gapMemo.get(key);
  const shift = gap.at - gap.wall, after = gap.wall + gap.size - gap.at;
  const missing = wallSlots(schedule, gap.wall, gap.wall + gap.size).map(wall => wall + shift);
  const parsed = parserRuns(schedule, zone, gap.at, gap.at + gap.size);
  const genuine = new Set(wallSlots(schedule, gap.wall + gap.size, gap.wall + 2 * gap.size).map(wall => wall - after));
  const moved = parsed.filter(at => !genuine.has(at)).length;
  const runs = missing.slice(moved).filter(at => !parsed.includes(at));
  if (gapMemo.size >= GAP_MEMO_ENTRIES) gapMemo.clear();
  gapMemo.set(key, runs);
  return runs;
};

const gapRunBetween = (schedule, zone, afterMs, beforeMs) => {
  for (const change of clockChanges(zone, afterMs - GAP_LOOKBACK_MS, beforeMs)) {
    if (change.size <= 0) continue;
    const run = shiftedRuns(schedule, zone, change).find(at => at > afterMs && at < beforeMs);
    if (run !== undefined) return run;
  }
  return null;
};

const steadyAfter = (schedule, zone, fromMs) => {
  try {
    const offset = offsetAt(fromMs, zone);
    const at = CronExpressionParser.parse(schedule, { tz: 'UTC', currentDate: new Date(fromMs + offset) }).next().toDate().getTime() - offset;
    return at > fromMs && clockChanges(zone, fromMs, at + 1000).length === 0 ? at : null;
  } catch { return null; }
};

function resumeAfter(schedule, zone, lastMs, onFailure) {
  const change = nextClockChange(lastMs, zone);
  for (const from of [change, lastMs + MINUTE_MS, lastMs + HOUR_MS, lastMs + 2 * HOUR_MS, lastMs + DAY_MS]) {
    if (from === null) continue;
    try { const next = attemptAfter(schedule, zone, from); if (next.getTime() > lastMs) return next; } catch { if (onFailure && onFailure() === false) return null; }
  }
  return null;
}

const repeating = schedule => schedule.trim().split(/\s+/).slice(0, 2).some(field => field.startsWith('*'));
const fallBacks = (zone, fromMs, toMs) => clockChanges(zone, fromMs - GAP_LOOKBACK_MS, toMs + 1000).filter(change => change.size < 0);

function repeatedRun(schedule, zone, fromMs, next, onFailure) {
  if (repeating(schedule)) {
    for (const change of fallBacks(zone, fromMs, next)) {
      if (change.at > next) continue;
      const offset = change.wall - change.at + change.size;
      const at = CronExpressionParser.parse(schedule, { tz: 'UTC', currentDate: new Date(Math.max(fromMs + 1, change.at) + offset - 1) }).next().toDate().getTime() - offset;
      if (at > fromMs && at < next) return at;
    }
    return next;
  }
  const repeat = fallBacks(zone, next, next).find(change => next >= change.at && next < change.at - change.size);
  if (!repeat) return next;
  const first = next + repeat.size;
  return first > fromMs ? first : plannedAfter(schedule, zone, next, onFailure);
}

export function plannedAfter(schedule, zone, fromMs, onFailure) {
  let next = null;
  try { next = attemptAfter(schedule, zone, fromMs).getTime(); } catch { if (onFailure && onFailure() === false) return null; }
  if (next === null || next <= fromMs) next = steadyAfter(schedule, zone, fromMs) ?? resumeAfter(schedule, zone, fromMs, onFailure)?.getTime() ?? null;
  if (next === null) return null;
  next = repeatedRun(schedule, zone, fromMs, next, onFailure);
  if (next === null) return null;
  return gapRunBetween(schedule, zone, fromMs, next) ?? next;
}

export function nextRunAfter(schedule, timezone, from) {
  const zone = scheduleZone(timezone);
  if (!zone) throw new RangeError('The schedule time zone is not known on this server.');
  const next = plannedAfter(schedule, zone, from.getTime());
  if (next === null) throw new Error('The schedule has no next run.');
  return new Date(next);
}
