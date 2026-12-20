import express from 'express';
import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import { db } from './db.js';
import { rateLimit } from './auth.js';
import { nextClockChange, resumeAfter } from './next-run.js';
import { CADENCE_DAYS, followingDueAt } from './restore-tests/settings.js';

export const MAX_DAYS = 42;
const DAY_MS = 86_400_000;
const CREATED_MARGIN_MS = 3 * DAY_MS;
const PLANNED_PER_APP = 1500;
const NEXT_BUDGET = 6000;
const MAX_FAILED_PARSES = 6;
const MEMO_MS = 60_000;
const MEMO_ENTRIES = 5;
const memo = new Map();
const DAY_ITEMS = 500;
const REASON_LENGTH = 160;

const validZone = zone => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } };
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-20.').refine(value => { const ms = Date.parse(value + 'T00:00:00Z'); return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value) && value >= '2000-01-01' && value <= '2100-12-31'; }, 'Enter a real date.');
const zoneText = z.string().trim().min(1).max(100).refine(validZone, 'Choose a valid time zone.').transform(zone => new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone);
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
const short = text => (text ? String(text).slice(0, REASON_LENGTH) : null);
const seconds = (from, to) => { const span = (Date.parse(to) - Date.parse(from)) / 1000; return Number.isFinite(span) && span >= 0 ? Math.round(span) : null; };

function history(fromMs, endMs) {
  const created = new Date(fromMs - CREATED_MARGIN_MS).toISOString(), from = new Date(fromMs).toISOString(), end = new Date(endMs).toISOString();
  const sizes = new Map(db.prepare('SELECT job_id,size FROM backups WHERE captured_at>=? AND captured_at<?').all(created, end).map(row => [row.job_id, row.size]));
  const jobs = db.prepare(`SELECT j.id,j.site_id,j.status,j.started_at,j.finished_at,j.error,s.name AS site_name,v.name AS server_name
    FROM jobs j JOIN sites s ON s.id=j.site_id JOIN servers v ON v.id=s.server_id
    WHERE j.created_at>=? AND j.created_at<? AND j.type='backup' AND j.status IN ('completed','failed','recovery_required') AND j.finished_at>=? AND j.finished_at<?`).all(created, end, from, end)
    .map(row => ({ kind: 'backup', state: STATE_OF_JOB[row.status], at: row.finished_at, jobId: row.id, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, sizeBytes: sizes.get(row.id) ?? null, durationSeconds: seconds(row.started_at, row.finished_at), reason: row.status === 'completed' ? null : short(row.error) }));
  const tests = db.prepare(`SELECT t.id,t.site_id,t.job_id,t.result,t.reason,t.total_seconds,t.finished_at,s.name AS site_name,v.name AS server_name
    FROM restore_tests t JOIN sites s ON s.id=t.site_id JOIN servers v ON v.id=s.server_id
    WHERE t.created_at>=? AND t.created_at<? AND t.result IN ('passed','failed','couldnt_run') AND t.finished_at>=? AND t.finished_at<?`).all(created, end, from, end)
    .map(row => ({ kind: 'restore-test', state: STATE_OF_TEST[row.result], at: row.finished_at, jobId: row.job_id, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, sizeBytes: null, durationSeconds: row.total_seconds ?? null, reason: row.result === 'passed' ? null : short(row.reason) }));
  return [...jobs, ...tests];
}

function upcoming(fromMs, endMs, nowMs) {
  const start = Math.max(fromMs, nowMs), items = [];
  let truncated = false;
  if (endMs <= start) return { items, truncated };
  const policies = db.prepare(`SELECT p.site_id,p.schedule,p.timezone,s.name AS site_name,v.name AS server_name FROM policies p JOIN sites s ON s.id=p.site_id JOIN servers v ON v.id=s.server_id
    WHERE p.enabled=1 AND p.site_id NOT IN (SELECT site_id FROM site_archives) ORDER BY s.name,p.site_id`).all();
  const settings = db.prepare(`SELECT r.site_id,r.cadence,r.next_due_at,s.name AS site_name,v.name AS server_name FROM restore_test_settings r JOIN sites s ON s.id=r.site_id JOIN servers v ON v.id=s.server_id
    WHERE r.enabled=1 AND r.next_due_at IS NOT NULL AND r.site_id NOT IN (SELECT site_id FROM site_archives) ORDER BY s.name,r.site_id`).all();
  const key = JSON.stringify([fromMs, endMs, Math.floor(nowMs / 60_000), policies, settings]), cached = memo.get(key);
  if (cached && Date.now() - cached.at < MEMO_MS) return cached.result;
  const failures = { count: 0 }, shifting = new Map(), resolved = new Map();
  let spent = 0;
  for (const [index, policy] of policies.entries()) {
    const zone = validZone(policy.timezone) ? new Intl.DateTimeFormat('en', { timeZone: policy.timezone }).resolvedOptions().timeZone : 'UTC';
    let limit = Infinity;
    if (failures.count >= MAX_FAILED_PARSES) {
      if (!shifting.has(zone)) { let change = null; try { change = nextClockChange(start, zone, endMs - start); } catch { } shifting.set(zone, change !== null && change < endMs ? change : null); }
      if (shifting.get(zone) !== null) { limit = shifting.get(zone) - DAY_MS; truncated = true; }
    }
    const share = Math.min(PLANNED_PER_APP, Math.floor((NEXT_BUDGET - spent) / (policies.length - index)));
    const parseFrom = at => CronExpressionParser.parse(policy.schedule, { tz: zone, currentDate: new Date(at) });
    let parsed, last = start - 1;
    try { parsed = parseFrom(last); } catch { continue; }
    for (let count = 0; ; count++) {
      let next;
      spent++;
      const step = `${policy.schedule}|${zone}|${last}`;
      if (resolved.has(step)) {
        next = resolved.get(step);
        if (next === null) { if (count > 0) truncated = true; break; }
        parsed = parseFrom(next);
      } else if (last >= limit) break;
      else {
        try { next = parsed.next().toDate().getTime(); } catch {
          failures.count++;
          const found = failures.count >= MAX_FAILED_PARSES ? null : resumeAfter(policy.schedule, zone, last, () => ++failures.count < MAX_FAILED_PARSES);
          resolved.set(step, found ? found.getTime() : null);
          if (!found) { if (count > 0 || failures.count >= MAX_FAILED_PARSES) truncated = true; break; }
          next = found.getTime();
          parsed = parseFrom(next);
        }
      }
      if (next >= limit) break;
      if (next >= endMs) break;
      if (count >= share) { truncated = true; break; }
      last = next;
      items.push({ kind: 'backup', state: 'scheduled', at: new Date(next).toISOString(), jobId: null, siteId: policy.site_id, siteName: policy.site_name, serverName: policy.server_name, sizeBytes: null, durationSeconds: null, reason: null, schedule: policy.schedule, timezone: zone });
    }
  }
  for (const row of settings) {
    const step = CADENCE_DAYS[row.cadence] * DAY_MS;
    let due = Date.parse(row.next_due_at);
    if (!Number.isFinite(due)) continue;
    if (due <= nowMs) due = Date.parse(followingDueAt(row.next_due_at, row.cadence, nowMs));
    for (let count = 0; due < endMs; due += step, count++) {
      if (due < start) continue;
      if (count >= PLANNED_PER_APP) { truncated = true; break; }
      items.push({ kind: 'restore-test', state: 'scheduled', at: new Date(due).toISOString(), jobId: null, siteId: row.site_id, siteName: row.site_name, serverName: row.server_name, sizeBytes: null, durationSeconds: null, reason: null, cadence: row.cadence });
    }
  }
  const result = { items, truncated };
  if (failures.count) {
    if (memo.size >= MEMO_ENTRIES) memo.clear();
    memo.set(key, { at: Date.now(), result });
  }
  return result;
}

export function calendarRange({ from, to, tz }, nowMs = Date.now()) {
  const fromMs = startOfDay(from, tz), endMs = startOfDay(addDays(to, 1), tz);
  const planned = upcoming(fromMs, endMs, nowMs);
  const days = Array.from({ length: spanDays(from, to) }, (_, index) => ({ date: addDays(from, index), succeeded: 0, failed: 0, review: 0, planned: 0 }));
  const slot = new Map(days.map(day => [day.date, day]));
  for (const item of history(fromMs, endMs)) { const day = slot.get(dayKey(Date.parse(item.at), tz)); if (day) day[item.state]++; }
  for (const item of planned.items) { const day = slot.get(dayKey(Date.parse(item.at), tz)); if (day) day.planned++; }
  return { from, to, tz, today: dayKey(nowMs, tz), days, truncated: planned.truncated };
}

export function calendarDay({ date, tz }, nowMs = Date.now()) {
  const fromMs = startOfDay(date, tz), endMs = startOfDay(addDays(date, 1), tz);
  const planned = upcoming(fromMs, endMs, nowMs);
  const all = [...history(fromMs, endMs), ...planned.items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.siteName.localeCompare(b.siteName));
  return { date, tz, today: dayKey(nowMs, tz), items: all.slice(0, DAY_ITEMS), total: all.length, truncated: planned.truncated || all.length > DAY_ITEMS };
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
