import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CheckCircle2, CircleX, AlertTriangle, Clock, X, CalendarOff as IconCalendarOff } from '../icons.jsx';
import { EmptyState, IconButton } from '../system.jsx';
import { describeSchedule } from '../schedule.js';
import { duration, byteSize } from '../job-details.jsx';
import { WEEKDAYS, WEEKDAY_INITIALS, WORDS, STATE_NAMES, todayIn, shiftMonth, monthGrid, monthTitle, dateTitle, dayState, dayAnnouncement, monthIsEmpty } from './calendar-model.js';
import './calendar.css';

const ICONS = { succeeded: CheckCircle2, failed: CircleX, review: AlertTriangle, scheduled: Clock };
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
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

function Cell({ cell, day, today, selected, onSelect }) {
  const info = dayState(day, today), Icon = ICONS[info.state];
  const classes = ['cal-cell', 'is-' + info.state, cell.inMonth ? '' : 'is-outside', cell.date === today ? 'is-today' : '', selected ? 'is-selected' : ''].filter(Boolean).join(' ');
  return <button type="button" className={classes} aria-pressed={selected} data-date={cell.date} onClick={() => onSelect(cell.date)}>
    <span className="cal-sr">{day ? dayAnnouncement(day, today) : cell.date}</span>
    <span className="cal-num" aria-hidden="true">{Number(cell.date.slice(8))}</span>
    {Icon && <span className="cal-result" aria-hidden="true"><Icon size={16} stroke={1.75} /><span className="cal-count">{info.count}</span><span className="cal-word">{WORDS[info.state]}</span></span>}
  </button>;
}

function Item({ item, tz, onOpenJob }) {
  const Icon = ICONS[item.state], test = item.kind === 'restore-test';
  const facts = [item.serverName, test && 'Restore test', item.state === 'scheduled' && (test ? item.cadence : describeSchedule(item.schedule)), item.sizeBytes != null && byteSize(item.sizeBytes), item.durationSeconds != null && duration(item.durationSeconds), item.reason].filter(Boolean);
  const body = <>
    <span className="cal-time">{clock(item.at, tz)}</span>
    <span className="cal-what"><b>{item.siteName}</b><small>{facts.join(' · ')}</small></span>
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
  const failed = data?.items.filter(item => item.state === 'failed').length || 0;
  const history = data?.items.filter(item => item.state !== 'scheduled').length || 0, planned = (data?.items.length || 0) - history;
  const summary = !data ? '' : !data.items.length ? 'No backups' : failed ? `${failed} of ${data.total} failed` : history ? `${data.total} ${data.total === 1 ? 'item' : 'items'}` : `${data.total} scheduled`;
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
  const [month, setMonth] = useState(today.slice(0, 7)), [selected, setSelected] = useState(today), [reveal, setReveal] = useState(false), [data, setData] = useState(null), [error, setError] = useState(''), expired = useLatest(onSessionExpired), latest = useRef(0);
  const grid = monthGrid(month);
  const load = useCallback(() => {
    const mine = ++latest.current;
    setData(null); setError('');
    const { from, to } = monthGrid(month);
    return api('/calendar?' + query({ from, to, tz })).then(body => { if (latest.current === mine) setData(body); }).catch(failure => { if (latest.current !== mine) return; if (failure.status === 401) expired.current(); else setError(failure.message || 'The calendar could not be loaded.'); });
  }, [api, month, tz, expired, latest]);
  useEffect(() => { load(); }, [load]);
  const days = new Map((data?.days || []).map(day => [day.date, day]));
  const choose = date => { setSelected(date); setReveal(true); };
  const move = count => { const next = shiftMonth(month, count); setMonth(next); setReveal(false); setSelected(next === today.slice(0, 7) ? today : null); };
  const goToday = () => { setMonth(today.slice(0, 7)); setReveal(false); setSelected(today); };
  const empty = data && monthIsEmpty(data.days, today);
  return <div className="cal-layout">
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
        <div className="cal-grid" role="group" aria-label={monthTitle(month)} aria-busy={!data}>
          {grid.cells.map(cell => <Cell key={cell.date} cell={cell} day={days.get(cell.date)} today={today} selected={selected === cell.date} onSelect={choose} />)}
        </div>
        <ul className="cal-legend" aria-label="Legend">
          {['succeeded', 'failed', 'review', 'scheduled'].map(state => { const Icon = ICONS[state]; return <li key={state}><span className={'cal-key is-' + state}><Icon size={16} stroke={1.75} aria-hidden="true" /></span>{{ succeeded: 'All succeeded', failed: 'Failed', review: 'Needs review', scheduled: 'Scheduled' }[state]}</li>; })}
          <li><span className="cal-key is-none" aria-hidden="true" />Nothing</li>
        </ul>
        {data?.truncated && <p className="cal-note">Some planned runs are not shown because an app runs very often.</p>}
        {empty && (hasJobs
          ? <EmptyState icon={IconCalendarOff} title="Nothing in this month">No backup ran and none is scheduled.</EmptyState>
          : <EmptyState icon={IconCalendarOff} title="No backups yet" action={<button type="button" className="primary" onClick={onSchedule}>Schedule a backup</button>}>The calendar fills in after the first backup runs, and shows what is scheduled next.</EmptyState>)}
      </>}
    </section>
    {selected && <DayPanel key={selected} date={selected} tz={tz} today={today} reveal={reveal} api={api} onClose={() => setSelected(null)} onOpenJob={onOpenJob} onOpenJobs={onOpenJobs} onEditSchedules={onEditSchedules} onSessionExpired={onSessionExpired} />}
  </div>;
}
