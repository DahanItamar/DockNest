export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
export const WORDS = { succeeded: 'OK', failed: 'failed', review: 'review', scheduled: 'planned' };
export const STATE_NAMES = { succeeded: 'Succeeded', failed: 'Failed', review: 'Needs review', scheduled: 'Scheduled' };

const DAY_MS = 86_400_000;
const dayNumber = date => Date.parse(date + 'T00:00:00Z') / DAY_MS;
const weekday = date => new Date(date + 'T00:00:00Z').getUTCDay();
export const addDays = (date, count) => new Date((dayNumber(date) + count) * DAY_MS).toISOString().slice(0, 10);

export function todayIn(tz, now = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function shiftMonth(month, count) {
  const [year, number] = month.split('-').map(Number), index = year * 12 + number - 1 + count;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

export function monthGrid(month) {
  const first = month + '-01', last = addDays(shiftMonth(month, 1) + '-01', -1);
  const from = addDays(first, -weekday(first)), to = addDays(last, 6 - weekday(last));
  const cells = [];
  for (let date = from; date <= to; date = addDays(date, 1)) cells.push({ date, inMonth: date.startsWith(month) });
  return { from, to, cells };
}

export function monthTitle(month) {
  return new Date(month + '-01T00:00:00Z').toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function dateTitle(date, options = { weekday: 'short', day: 'numeric', month: 'long' }) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
}

export function dayState(day, today) {
  if (!day) return { state: 'none', count: 0, total: 0 };
  const results = day.succeeded + day.failed + day.review;
  if (day.failed) return { state: 'failed', count: day.failed, total: results };
  if (day.review) return { state: 'review', count: day.review, total: results };
  if (day.succeeded) return { state: 'succeeded', count: day.succeeded, total: results };
  if (day.planned && day.date >= today) return { state: 'scheduled', count: day.planned, total: day.planned, capped: Boolean(day.capped) };
  return { state: 'none', count: 0, total: 0 };
}

export function dayAnnouncement(day, today) {
  const title = dateTitle(day.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), info = dayState(day, today);
  if (info.state === 'none') return `${title}, nothing`;
  const parts = [];
  if (day.failed) parts.push(`${day.failed} failed`);
  if (day.review) parts.push(`${day.review} need review`);
  if (day.succeeded) parts.push(`${day.succeeded} succeeded`);
  if (day.planned && day.date >= today) parts.push(day.capped ? `at least ${day.planned} planned` : `${day.planned} planned`);
  return `${title}, ${parts.join(', ')}`;
}

export function monthIsEmpty(days, today) {
  return days.every(day => dayState(day, today).state === 'none');
}

export function daySummary(items) {
  if (!items.length) return 'No backups';
  const finished = items.filter(item => item.state !== 'scheduled'), failed = finished.filter(item => item.state === 'failed').length;
  if (failed) return `${failed} of ${finished.length} failed`;
  return finished.length ? `${finished.length} finished` : `${items.length} scheduled`;
}
