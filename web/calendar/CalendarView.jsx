import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CheckCircle2, CircleX, AlertTriangle, Clock, X, CalendarOff as IconCalendarOff } from '../icons.jsx';
import { AlertPanel, EmptyState, IconButton } from '../system.jsx';
import { describeSchedule } from '../schedule.js';
import { duration, byteSize } from '../job-details.jsx';
import { WEEKDAYS, WEEKDAY_INITIALS, WORDS, STATE_NAMES, todayIn, shiftMonth, addDays, monthGrid, monthTitle, dateTitle, dayState, dayAnnouncement, monthIsEmpty, daySummary } from './calendar-model.js';
import './calendar.css';

const ICONS = { succeeded: CheckCircle2, failed: CircleX, review: AlertTriangle, scheduled: Clock };
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const city = name => name.split('/').pop().replace(/_/g, ' ');
const safeClock = (at, tz) => { try { return clock(at, tz); } catch { return null; } };
const clock = (at, tz) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: tz });
const query = params => new URLSearchParams(params).toString();
const useLatest = value => { const ref = useRef(value); ref.current = value; return ref; };

export function JobsTabs({ tab, onChange }) {
  const refs = useRef({});
  const names = ['Jobs', 'Calendar'];
  const onKey = event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = names[(names.indexOf(tab) + step + names.length) % names.length];
    onChange(next);
    refs.current[next]?.focus();
  };
  return <div className="tabs" role="tablist" aria-label="Jobs views" onKeyDown={onKey}>
    {names.map(name => <button key={name} ref={element => { refs.current[name] = element; }} type="button" role="tab" id={'jobs-tab-' + name} aria-selected={tab === name} aria-controls={'jobs-panel-' + name} tabIndex={tab === name ? 0 : -1} onClick={() => onChange(name)}>{name}</button>)}
  </div>;
}

function Cell({ cell, day, today, selected, roving, onSelect, onFocus }) {
  const info = dayState(day, today), Icon = ICONS[info.state];
  const classes = ['cal-cell', 'is-' + info.state, cell.inMonth ? '' : 'is-outside', cell.date === today ? 'is-today' : '', selected ? 'is-selected' : ''].filter(Boolean).join(' ');
  return <button type="button" className={classes} tabIndex={roving ? 0 : -1} data-date={cell.date} onFocus={() => onFocus(cell.date)} onClick={() => onSelect(cell.date)}>
    <span className="cal-sr">{day ? dayAnnouncement(day, today) : cell.date}</span>
    <span className="cal-num" aria-hidden="true">{Number(cell.date.slice(8))}</span>
    {Icon && <span className="cal-result" aria-hidden="true"><Icon size={16} stroke={1.75} /><span className="cal-count">{info.count}{info.capped ? '+' : ''}</span><span className="cal-word">{WORDS[info.state]}</span></span>}
  </button>;
}

function Item({ item, tz, onOpenJob }) {
  const Icon = ICONS[item.state], test = item.kind === 'restore-test';
  const there = item.timezone ? safeClock(item.at, item.timezone) : null;
  const away = there && there !== clock(item.at, tz) ? `schedule ${there} ${city(item.timezone)}` : null;
  const facts = [item.serverName, test && 'Restore test', item.state === 'scheduled' && (test ? item.cadence : describeSchedule(item.schedule)), away, item.sizeBytes != null && byteSize(item.sizeBytes), item.durationSeconds != null && duration(item.durationSeconds), item.reason].filter(Boolean);
  const body = <>
    <span className="cal-time">{clock(item.at, tz)}</span>
    <span className="cal-what"><b dir="auto">{item.siteName}</b><small dir="auto" title={item.reasonFull || undefined}>{facts.join(' · ')}</small></span>
    <span className={'cal-status is-' + item.state}><Icon size={16} stroke={1.75} aria-hidden="true" />{STATE_NAMES[item.state]}</span>
  </>;
  return <li>{item.jobId ? <button type="button" className="cal-item" onClick={() => onOpenJob(item.jobId)}>{body}</button> : <div className="cal-item">{body}</div>}</li>;
}

function DayPanel({ date, tz, today, reveal, onClose, onOpenJob, onOpenJobs, onEditSchedules, onSessionExpired, api }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), expired = useLatest(onSessionExpired), latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    setData(null); setError('');
    return api('/calendar/day?' + query({ date, tz })).then(body => { if (latest.current === mine) setData(body); }).catch(failure => { if (latest.current !== mine) return; if (failure.status === 401) expired.current(); else setError(failure.message || 'The day could not be loaded.'); });
  }, [api, date, tz, expired, latest]);
  useEffect(() => { load(); }, [load]);
  const panel = useRef(null);
  useEffect(() => {
    if (!reveal || !(data || error) || !window.matchMedia('(max-width: 599px)').matches) return;
    panel.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }, [reveal, data, error]);
  const history = data?.items.filter(item => item.state !== 'scheduled').length || 0, planned = (data?.items.length || 0) - history;
  const summary = data ? daySummary(data.items) : '';
  return <aside ref={panel} className="cal-day panel" aria-label={dateTitle(date, { weekday: 'long', day: 'numeric', month: 'long' })}>
    <header className="cal-day-head">
      <div><h3>{dateTitle(date, { weekday: 'short', day: 'numeric', month: 'long' })}</h3><p>{summary}</p></div>
      <IconButton label="Close day" icon={X} onClick={onClose} />
    </header>
    {error ? <EmptyState tone="error" icon={IconCalendarOff} title="Could not load this day" action={<button type="button" onClick={load}>Try again</button>}>{error}</EmptyState>
      : !data ? <p className="cal-note" role="status">Loading</p>
      : !data.items.length ? <EmptyState icon={IconCalendarOff} title="Nothing on this day" action={<button type="button" onClick={onEditSchedules}>Edit schedules</button>}>No backup ran, and none is scheduled. Backups run on the days set in each app’s schedule.</EmptyState>
      : <>
        <ul className="cal-items">{data.items.map((item, index) => <Item key={(item.jobId || item.siteId + item.kind) + item.at + index} item={item} tz={tz} onOpenJob={onOpenJob} />)}</ul>
        {data.truncated && <p className="cal-note">Showing the first {data.items.length} of the day.</p>}
        {planned > 0 && <p className="cal-note">Planned from your schedules. Times can move if a server is busy.</p>}
        {history > 0 && <div className="cal-foot"><button type="button" className="link-action" onClick={onOpenJobs}>Open in Jobs</button></div>}
      </>}
  </aside>;
}

export default function CalendarView({ api, hasJobs, onOpenJob, onOpenJobs, onSchedule, onEditSchedules, onSessionExpired }) {
  const tz = useRef(zone()).current, today = todayIn(tz);
  const [month, setMonth] = useState(today.slice(0, 7)), [selected, setSelected] = useState(today), [reveal, setReveal] = useState(false), [loaded, setLoaded] = useState(null), [failed, setFailed] = useState(null), expired = useLatest(onSessionExpired), latest = useRef(0);
  const data = loaded?.month === month ? loaded.body : null, error = failed?.month === month ? failed.message : '';
  const grid = monthGrid(month), layout = useRef(null), pending = useRef(null), [focused, setFocused] = useState(today);
  const load = useCallback(() => {
    const mine = ++latest.current;
    setLoaded(null); setFailed(null);
    const { from, to } = monthGrid(month);
    return api('/calendar?' + query({ from, to, tz })).then(body => { if (latest.current === mine) setLoaded({ month, body }); }).catch(failure => { if (latest.current !== mine) return; if (failure.status === 401) expired.current(); else setFailed({ month, message: failure.message || 'The calendar could not be loaded.' }); });
  }, [api, month, tz, expired, latest]);
  useEffect(() => { load(); }, [load]);
  const days = new Map((data?.days || []).map(day => [day.date, day]));
  const choose = date => { setSelected(date); setReveal(true); };
  const cellFor = date => layout.current?.querySelector(`.cal-cell[data-date="${date}"]`);
  const closeDay = () => { const date = selected; setSelected(null); setFocused(date); cellFor(date)?.focus(); };
  const dates = grid.cells.map(cell => cell.date);
  const roving = dates.includes(focused) ? focused : dates.includes(selected) ? selected : dates.includes(today) ? today : grid.cells.find(cell => cell.inMonth).date;
  useEffect(() => { if (pending.current && cellFor(pending.current)) { cellFor(pending.current).focus(); pending.current = null; } }, [month]);
  const onGridKey = event => {
    const from = event.target.closest?.('[data-date]')?.dataset.date;
    if (!from) return;
    const weekday = dates.indexOf(from) % 7;
    const target = { ArrowLeft: addDays(from, -1), ArrowRight: addDays(from, 1), ArrowUp: addDays(from, -7), ArrowDown: addDays(from, 7), Home: addDays(from, -weekday), End: addDays(from, 6 - weekday) }[event.key];
    if (!target) return;
    event.preventDefault();
    setFocused(target);
    if (cellFor(target)) { cellFor(target).focus(); return; }
    pending.current = target;
    setMonth(target.slice(0, 7)); setReveal(false); setSelected(null);
  };
  const onLayoutKey = event => { if (event.key === 'Escape' && selected && !event.defaultPrevented) { event.preventDefault(); closeDay(); } };
  const move = count => { const next = shiftMonth(month, count); setMonth(next); setReveal(false); setSelected(next === today.slice(0, 7) ? today : null); };
  const goToday = () => { setMonth(today.slice(0, 7)); setReveal(false); setSelected(today); };
  const empty = data && monthIsEmpty(data.days, today);
  return <div className="cal-layout" ref={layout} onKeyDown={onLayoutKey}>
    <section className="cal panel" aria-label="Backup calendar">
      <div className="cal-bar">
        <div className="cal-nav">
          <IconButton label="Previous month" icon={ChevronLeft} onClick={() => move(-1)} />
          <h2 aria-live="polite">{monthTitle(month)}</h2>
          <IconButton label="Next month" icon={ChevronRight} onClick={() => move(1)} />
        </div>
        <button type="button" onClick={goToday}>Today</button>
      </div>
      {error ? <EmptyState tone="error" icon={IconCalendarOff} title="Could not load the calendar" action={<button type="button" onClick={load}>Try again</button>}>{error}</EmptyState> : <>
        <div className="cal-week" aria-hidden="true">{WEEKDAYS.map((name, index) => <span key={name}><span className="cal-long">{name}</span><span className="cal-short">{WEEKDAY_INITIALS[index]}</span></span>)}</div>
        <div className="cal-grid" role="grid" aria-label={monthTitle(month)} aria-busy={!data} onKeyDown={onGridKey}>
          {Array.from({ length: grid.cells.length / 7 }, (_, week) => <div key={week} role="row" className="cal-row">
            {grid.cells.slice(week * 7, week * 7 + 7).map(cell => <div key={cell.date} role="gridcell" className="cal-gridcell" aria-selected={selected === cell.date}><Cell cell={cell} day={days.get(cell.date)} today={today} selected={selected === cell.date} roving={roving === cell.date} onSelect={choose} onFocus={setFocused} /></div>)}
          </div>)}
        </div>
        <ul className="cal-legend" aria-label="Legend">
          {['succeeded', 'failed', 'review', 'scheduled'].map(state => { const Icon = ICONS[state]; return <li key={state}><span className={'cal-key is-' + state}><Icon size={16} stroke={1.75} aria-hidden="true" /></span>{{ succeeded: 'All succeeded', failed: 'Failed', review: 'Needs review', scheduled: 'Scheduled' }[state]}</li>; })}
          <li><span className="cal-key is-none" aria-hidden="true" />Nothing</li>
        </ul>
        {data?.truncated && <p className="cal-note">Some planned runs are not shown. Days marked + have more.</p>}
        {data?.unplanned?.length > 0 && <AlertPanel variant="warning" title={data.unplanned.length === 1 ? '1 app is not planned' : `${data.unplanned.length} apps are not planned`} action={<button type="button" onClick={onEditSchedules}>Edit schedules</button>}>
          <span className="cal-unplanned">{data.unplanned.map(entry => <span key={entry.siteId}><b dir="auto">{entry.siteName}</b> {entry.reason === 'unknown_zone' ? 'uses a time zone this server does not know. Choose a time zone to plan its backups.' : 'has a schedule DockNest cannot read. Save its schedule again.'}</span>)}</span>
        </AlertPanel>}
        {empty && (hasJobs
          ? <EmptyState icon={IconCalendarOff} title="Nothing in this month">No backup ran and none is scheduled.</EmptyState>
          : <EmptyState icon={IconCalendarOff} title="No backups yet" action={<button type="button" className="primary" onClick={onSchedule}>Schedule a backup</button>}>The calendar fills in after the first backup runs, and shows what is scheduled next.</EmptyState>)}
      </>}
    </section>
    {selected && <DayPanel key={selected} date={selected} tz={tz} today={today} reveal={reveal} api={api} onClose={closeDay} onOpenJob={onOpenJob} onOpenJobs={onOpenJobs} onEditSchedules={onEditSchedules} onSessionExpired={onSessionExpired} />}
  </div>;
}
