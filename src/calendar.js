import express from 'express';
import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import { db } from './db.js';
import { rateLimit } from './auth.js';
import { knownZone, clockChanges, plannedAfter } from './next-run.js';
import { CADENCE_DAYS, followingDueAt } from './restore-tests/settings.js';
import { shortText } from '../shared/plain-text.js';

export const MAX_DAYS = 42;
const DAY_MS = 86_400_000;
const CREATED_MARGIN_MS = 3 * DAY_MS;
const DAY_BUDGET = 1000;
const MAX_FAILED_PARSES = 6;
const MEMO_MS = 60_000;
const MEMO_ENTRIES = 5;
const memo = new Map();
const DAY_ITEMS = 500;
const REASON_LENGTH = 160;

const validZone = zone => knownZone(zone) !== null;
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-20.').refine(value => { const ms = Date.parse(value + 'T00:00:00Z'); return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value) && value >= '2000-01-01' && value <= '2100-12-31'; }, 'Enter a real date.');
const zoneText = z.string().trim().min(1).max(100).refine(validZone, 'Choose a valid time zone.').transform(knownZone);
export const rangeQuery = z.object({ from: dateText, to: dateText, tz: zoneText }).strict().refine(value => value.to >= value.from, { message: 'The end date comes before the start date.', path: ['to'] }).refine(value => spanDays(value.from, value.to) <= MAX_DAYS, { message: `Ask for at most ${MAX_DAYS} days at a time.`, path: ['to'] });
export const dayQuery = z.object({ date: dateText, tz: zoneText }).strict();

const dayNumber = date => Date.parse(date + 'T00:00:00Z') / DAY_MS;
const spanDays = (from, to) => dayNumber(to) - dayNumber(from) + 1;
export const addDays = (date, count) => new Date((dayNumber(date) + count) * DAY_MS).toISOString().slice(0, 10);

const formats = new Map();
const formatter = tz => { if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })); return formats.get(tz); };
const partsOf = (ms, tz) => Object.fromEntries(formatter(tz).formatToParts(ms).map(part => [part.type, part.value]));
export const dayKey = (ms, tz) => { const p = partsOf(ms, tz); return `${p.year}-${p.month}-${p.day}`; };
const offsetAt = (ms, tz) => { const p = partsOf(ms, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000; };
export function startOfDay(date, tz) {
  const guess = Date.parse(date + 'T00:00:00Z');
  const first = guess - offsetAt(guess, tz);
  const second = guess - offsetAt(first, tz);
  return dayKey(second, tz) === date ? second : guess - offsetAt(second, tz);
}

const STATE_OF_JOB = { completed: 'succeeded', failed: 'failed', recovery_required: 'review' };
const STATE_OF_TEST = { passed: 'succeeded', failed: 'failed', couldnt_run: 'review' };
const reasonOf = text => { if (!text) return { reason: null, reasonFull: null }; const reason = shortText(text, REASON_LENGTH); return { reason, reasonFull: reason === String(text) ? null : String(text) }; };
const seconds = (from, to) => { const span = (Date.parse(to) - Date.parse(from)) / 1000; return Number.isFinite(span) && span >= 0 ? Math.round(span) : null; };

function history(fromMs, endMs) {
  const created = new Date(fromMs - CREATED_MARGIN_MS).toISOString(), from = new Date(fromMs).toISOString(), end = new Date(endMs).toISOString();
  const sizes = new Map(db.prepare('SELECT job_id,size FROM backups WHERE captured_at>=? AND captured_at<?').all(created, end).map(row => [row.job_id, row.size]));
  const jobs = db.prepare(`SELECT j.id,j.site_id,j.status,j.started_at,j.finished_at,j.error,s.name AS site_name,v.name AS server_name
    FROM jobs j JOIN sites s ON s.id=j.site_id JOIN servers v ON v.id=s.server_id
    WHERE j.created_at>=? AND j.created_at<? AND j.type='backup' AND j.status IN ('completed','failed','recovery_required') AND j.finished_at>=? AND j.finished_at<?`).all(created, end, from, end)
    .map(row => ({ kind: 'backup', state: STATE_OF_JOB[row.status], at: row.finished_at, jobId: row.id, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, sizeBytes: sizes.get(row.id) ?? null, durationSeconds: seconds(row.started_at, row.finished_at), ...reasonOf(row.status === 'completed' ? null : row.error) }));
  const tests = db.prepare(`SELECT t.id,t.site_id,t.job_id,t.result,t.reason,t.total_seconds,t.finished_at,s.name AS site_name,v.name AS server_name
    FROM restore_tests t JOIN sites s ON s.id=t.site_id JOIN servers v ON v.id=s.server_id
    WHERE t.created_at>=? AND t.created_at<? AND t.result IN ('passed','failed','couldnt_run') AND t.finished_at>=? AND t.finished_at<?`).all(created, end, from, end)
    .map(row => ({ kind: 'restore-test', state: STATE_OF_TEST[row.result], at: row.finished_at, jobId: row.job_id, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, sizeBytes: null, durationSeconds: row.total_seconds ?? null, ...reasonOf(row.result === 'passed' ? null : row.reason) }));
  return [...jobs, ...tests];
}

function runsOf(group, from, end, perApp, changes, failures, carry) {
  const times = [];
  if (!changes.some(at => at >= from && at < end)) {
    const offset = offsetAt(from, group.zone), kept = carry?.offset === offset && carry.end === from;
    const parsed = kept ? carry.parsed : CronExpressionParser.parse(group.schedule, { tz: 'UTC', currentDate: new Date(from + offset - 1) });
    let pending = kept ? carry.pending : null;
    for (;;) {
      let at = pending;
      pending = null;
      if (at === null) { try { at = parsed.next().toDate().getTime() - offset; } catch { return { times, capped: true, carry: null }; } }
      if (at >= end) return { times, capped: false, carry: { offset, end, parsed, pending: at } };
      if (times.length === perApp) return { times, capped: true, carry: null };
      times.push(at);
    }
  }
  if (failures.count >= MAX_FAILED_PARSES) return { times, capped: true };
  for (let last = from - 1; ;) {
    const at = plannedAfter(group.schedule, group.zone, last, () => ++failures.count < MAX_FAILED_PARSES);
    if (at === null) return { times, capped: true };
    if (at >= end) return { times, capped: false };
    if (times.length === perApp) return { times, capped: true };
    times.push(at); last = at;
  }
}

const readable = schedule => { try { CronExpressionParser.parse(schedule, { tz: 'UTC' }); return true; } catch { return false; } };

function upcoming(bounds, nowMs) {
  const start = Math.max(bounds[0].start, nowMs), endMs = bounds.at(-1).end, items = [], capped = new Set(), unplanned = [], counts = bounds.map(() => 0);
  const policies = db.prepare(`SELECT p.site_id,p.schedule,p.timezone,s.name AS site_name,v.name AS server_name FROM policies p JOIN sites s ON s.id=p.site_id JOIN servers v ON v.id=s.server_id
    WHERE p.enabled=1 AND p.site_id NOT IN (SELECT site_id FROM site_archives) ORDER BY s.name,p.site_id`).all();
  const settings = db.prepare(`SELECT r.site_id,r.cadence,r.next_due_at,s.name AS site_name,v.name AS server_name FROM restore_test_settings r JOIN sites s ON s.id=r.site_id JOIN servers v ON v.id=s.server_id
    WHERE r.enabled=1 AND r.next_due_at IS NOT NULL AND r.site_id NOT IN (SELECT site_id FROM site_archives) ORDER BY s.name,r.site_id`).all();
  const key = JSON.stringify([bounds, Math.floor(nowMs / 60_000), policies, settings]), cached = memo.get(key);
  if (cached && Date.now() - cached.at < MEMO_MS) return cached.result;
  const groups = new Map(), perApp = Math.max(1, Math.floor(DAY_BUDGET / Math.max(1, policies.length)));
  for (const policy of policies) {
    const zone = knownZone(policy.timezone), reason = !zone ? 'unknown_zone' : readable(policy.schedule) ? null : 'invalid_schedule';
    if (reason) { unplanned.push({ siteId: policy.site_id, siteName: policy.site_name, serverName: policy.server_name, reason }); continue; }
    const id = policy.schedule + '\n' + zone;
    if (!groups.has(id)) groups.set(id, { schedule: policy.schedule, zone, policies: [] });
    groups.get(id).policies.push(policy);
  }
  const failures = { count: 0 }, changes = new Map();
  if (endMs > start) for (const group of groups.values()) {
    if (!changes.has(group.zone)) changes.set(group.zone, clockChanges(group.zone, start - DAY_MS, endMs + DAY_MS).map(change => change.at));
    let carry = null;
    for (const [index, day] of bounds.entries()) {
      const from = Math.max(day.start, nowMs);
      if (from >= day.end) continue;
      const runs = runsOf(group, from, day.end, perApp, changes.get(group.zone), failures, carry);
      carry = runs.carry ?? null;
      if (runs.capped) capped.add(index);
      counts[index] += runs.times.length * group.policies.length;
      for (const at of runs.times) for (const policy of group.policies) items.push({ kind: 'backup', state: 'scheduled', at: new Date(at).toISOString(), jobId: null, siteId: policy.site_id, siteName: policy.site_name, serverName: policy.server_name, sizeBytes: null, durationSeconds: null, reason: null, reasonFull: null, schedule: group.schedule, timezone: group.zone });
    }
  }
  for (const row of settings) {
    const step = CADENCE_DAYS[row.cadence] * DAY_MS;
    let due = Date.parse(row.next_due_at);
    if (!Number.isFinite(due)) continue;
    if (due <= nowMs) due = Date.parse(followingDueAt(row.next_due_at, row.cadence, nowMs));
    for (; due < endMs; due += step) {
      if (due < start) continue;
      counts[bounds.findIndex(day => due >= day.start && due < day.end)]++;
      items.push({ kind: 'restore-test', state: 'scheduled', at: new Date(due).toISOString(), jobId: null, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, sizeBytes: null, durationSeconds: null, reason: null, reasonFull: null, cadence: row.cadence });
    }
  }
  const result = { items, counts, capped, unplanned };
  if (failures.count) {
    if (memo.size >= MEMO_ENTRIES) memo.clear();
    memo.set(key, { at: Date.now(), result });
  }
  return result;
}

const boundsOf = (from, count, tz) => Array.from({ length: count }, (_, index) => ({ start: startOfDay(addDays(from, index), tz), end: startOfDay(addDays(from, index + 1), tz) }));

export function calendarRange({ from, to, tz }, nowMs = Date.now()) {
  const bounds = boundsOf(from, spanDays(from, to), tz), fromMs = bounds[0].start, endMs = bounds.at(-1).end;
  const planned = upcoming(bounds, nowMs);
  const days = bounds.map((_, index) => ({ date: addDays(from, index), succeeded: 0, failed: 0, review: 0, planned: planned.counts[index], capped: planned.capped.has(index) }));
  const slot = new Map(days.map(day => [day.date, day]));
  for (const item of history(fromMs, endMs)) { const day = slot.get(dayKey(Date.parse(item.at), tz)); if (day) day[item.state]++; }
  return { from, to, tz, today: dayKey(nowMs, tz), days, truncated: planned.capped.size > 0, unplanned: planned.unplanned };
}

export function calendarDay({ date, tz }, nowMs = Date.now()) {
  const bounds = boundsOf(date, 1, tz);
  const planned = upcoming(bounds, nowMs);
  const all = [...history(bounds[0].start, bounds[0].end), ...planned.items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.siteName.localeCompare(b.siteName));
  return { date, tz, today: dayKey(nowMs, tz), items: all.slice(0, DAY_ITEMS), total: all.length, truncated: planned.capped.size > 0 || all.length > DAY_ITEMS, unplanned: planned.unplanned };
}

export const calendarRoutes = express.Router();
const answer = (schema, build) => (req, res) => {
  const parsed = schema.safeParse(req.query);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return res.status(400).json({ error: issue.code === 'unrecognized_keys' ? `Unknown option: ${issue.keys.join(', ')}.` : issue.message });
  }
  res.json(build(parsed.data));
};
const limited = rateLimit('calendar', 120, 60_000);
calendarRoutes.get('/calendar', limited, answer(rangeQuery, calendarRange));
calendarRoutes.get('/calendar/day', limited, answer(dayQuery, calendarDay));
