import test from 'node:test';
import assert from 'node:assert/strict';
import { monthGrid, shiftMonth, dayState, dayAnnouncement, monthIsEmpty, daySummary, todayIn, addDays, WORDS } from '../web/calendar/calendar-model.js';

const day = (date, counts = {}) => ({ date, succeeded: 0, failed: 0, review: 0, planned: 0, ...counts });

test('a month grid starts on Sunday, ends on Saturday and never passes 42 days', () => {
  for (const month of ['2026-02', '2026-03', '2026-08', '2026-11', '2026-12', '2027-01', '2028-02', '2027-05']) {
    const { from, to, cells } = monthGrid(month);
    assert.equal(new Date(from + 'T00:00:00Z').getUTCDay(), 0, month);
    assert.equal(new Date(to + 'T00:00:00Z').getUTCDay(), 6, month);
    assert.equal(cells.length % 7, 0, month);
    assert.ok(cells.length >= 28 && cells.length <= 42, month);
    assert.equal(cells.filter(cell => cell.inMonth).length, new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate(), month);
  }
  const december = monthGrid('2026-12');
  assert.equal(december.from, '2026-11-29');
  assert.equal(december.to, '2027-01-02');
  assert.equal(monthGrid('2026-02').cells.length, 28);
  assert.equal(monthGrid('2027-05').cells.length, 42);
});

test('months step across year edges', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(shiftMonth('2026-03', -14), '2025-01');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('today follows the time zone', () => {
  const instant = Date.parse('2026-12-19T22:30:00Z');
  assert.equal(todayIn('UTC', instant), '2026-12-19');
  assert.equal(todayIn('Asia/Jerusalem', instant), '2026-12-20');
});

test('a past day takes its worst result and a future day shows what is planned', () => {
  const today = '2026-12-20';
  assert.deepEqual(dayState(day('2026-12-14', { succeeded: 3, failed: 1 }), today), { state: 'failed', count: 1, total: 4 });
  assert.deepEqual(dayState(day('2026-12-14', { succeeded: 3, review: 2 }), today), { state: 'review', count: 2, total: 5 });
  assert.deepEqual(dayState(day('2026-12-14', { succeeded: 4 }), today), { state: 'succeeded', count: 4, total: 4 });
  assert.deepEqual(dayState(day('2026-12-14', { failed: 1, review: 1, succeeded: 1 }), today), { state: 'failed', count: 1, total: 3 });
  assert.deepEqual(dayState(day('2026-12-21', { planned: 4 }), today), { state: 'scheduled', count: 4, total: 4, capped: false });
  assert.deepEqual(dayState(day('2026-12-21', { planned: 900, capped: true }), today), { state: 'scheduled', count: 900, total: 900, capped: true });
  assert.deepEqual(dayState(day('2026-12-20', { succeeded: 2, planned: 2 }), today), { state: 'succeeded', count: 2, total: 2 });
  assert.equal(dayState(day('2026-12-10'), today).state, 'none');
  assert.equal(dayState(day('2026-12-10', { planned: 1 }), today).state, 'none');
  assert.equal(dayState(undefined, today).state, 'none');
});

test('every state has a short word', () => {
  assert.deepEqual(Object.keys(WORDS).sort(), ['failed', 'review', 'scheduled', 'succeeded']);
  for (const word of Object.values(WORDS)) assert.ok(word.length <= 7);
});

test('the spoken description names every result', () => {
  assert.match(dayAnnouncement(day('2026-12-14', { succeeded: 3, failed: 1 }), '2026-12-20'), /December.*2026, 1 failed, 3 succeeded$/);
  assert.match(dayAnnouncement(day('2026-12-14'), '2026-12-20'), /nothing$/);
  assert.match(dayAnnouncement(day('2026-12-22', { planned: 4 }), '2026-12-20'), /, 4 planned$/);
  assert.match(dayAnnouncement(day('2026-12-22', { planned: 900, capped: true }), '2026-12-20'), /, at least 900 planned$/);
});

test('an empty month is recognised', () => {
  assert.equal(monthIsEmpty([day('2026-12-01'), day('2026-12-02')], '2026-12-20'), true);
  assert.equal(monthIsEmpty([day('2026-12-01'), day('2026-12-02', { review: 1 })], '2026-12-20'), false);
  assert.equal(monthIsEmpty([day('2026-12-21', { planned: 1 })], '2026-12-20'), false);
});

test('the day summary counts finished runs only', () => {
  const run = state => ({ state });
  assert.equal(daySummary([]), 'No backups');
  assert.equal(daySummary([run('succeeded'), run('failed'), run('scheduled'), run('scheduled')]), '1 of 2 failed');
  assert.equal(daySummary([run('succeeded'), run('succeeded'), run('scheduled'), run('scheduled'), run('scheduled')]), '2 finished');
  assert.equal(daySummary([run('review')]), '1 finished');
  assert.equal(daySummary([run('scheduled'), run('scheduled')]), '2 scheduled');
});
