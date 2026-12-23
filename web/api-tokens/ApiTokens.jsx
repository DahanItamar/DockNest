import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Key, Plus, X, Copy, Ban, ClockX, TriangleAlert, Calendar } from '../icons.jsx';
import { AlertPanel, EmptyState } from '../system.jsx';
import { DataTable } from '../data-table.jsx';
import { useReauth } from '../connections/ConnectionDialog.jsx';
import { formatDate } from '../date-format.js';
import { age } from '../age.js';
import { PRESETS, DEFAULT_DAYS, ACTION_LABELS, dateLimits, expiryDays, problems, daysLeft, countLabel, exampleCommand } from './model.js';
import '../connections/connections.css';
import './api-tokens.css';

const day = value => formatDate(value, { dateOnly: true });
const used = value => value ? age(value) : 'Never';

function Dialog({ title, labelId, onClose, children, className = '', stay }) {
  const ref = useRef(null), stayRef = useRef(stay), closeRef = useRef(onClose);
  stayRef.current = stay; closeRef.current = onClose;
  useEffect(() => {
    const dialog = ref.current, reopen = () => { if (!dialog.isConnected) return; if (stayRef.current?.()) dialog.showModal(); else closeRef.current(); };
    if (dialog && !dialog.open) dialog.showModal();
    dialog?.addEventListener('close', reopen);
    return () => { dialog?.removeEventListener('close', reopen); if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} className={'site-wizard rt-dialog cx-dialog at-dialog ' + className} aria-labelledby={labelId} onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="modal-head"><h2 id={labelId}>{title}</h2><button type="button" className="icon" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div>
    {children}
  </dialog>;
}

function Expiry({ token, now }) {
  if (token.status === 'revoked') return <span className="at-state at-muted"><Ban size={16} stroke={1.75} aria-hidden="true" />Revoked {day(token.revokedAt)}</span>;
  if (token.status === 'expired') return <span className="at-state at-muted"><ClockX size={16} stroke={1.75} aria-hidden="true" />Expired {day(token.expiresAt)}</span>;
  const left = daysLeft(token.expiresAt, now), text = left <= 1 ? 'Expires within a day' : `Expires in ${left} days`;
  if (token.status === 'expiring') return <span className="at-expiry"><span className="at-state at-warning"><TriangleAlert size={16} stroke={1.75} aria-hidden="true" />{text}</span><small>{day(token.expiresAt)}</small></span>;
  return <span className="at-expiry"><span>{day(token.expiresAt)}</span><small>in {left} days</small></span>;
}
const appLabel = app => app.removed ? 'Removed: ' + app.name : app.name;
const Chips = ({ items }) => <span className="at-chips">{items.map(item => <span key={item.key} className={'at-chip' + (item.muted ? ' at-muted' : '')} dir="auto" title={item.title || item.label}>{item.label}</span>)}</span>;

function CreateDialog({ api, sites, limits, onClose, onCreated }) {
  const guard = useReauth({ reauth: (password, code) => api('/auth/reauth', { password, code }) }), nameRef = useRef(null);
  const [name, setName] = useState(''), [apps, setApps] = useState(() => new Set()), [actions, setActions] = useState(() => new Set());
  const [preset, setPreset] = useState(DEFAULT_DAYS), [date, setDate] = useState(''), [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { nameRef.current?.focus(); }, []);
  const issues = problems({ name, apps, actions, preset: date ? null : preset, date });
  const first = Object.values(issues).find(Boolean) || '', bounds = dateLimits();
  const toggle = (setter, value) => setter(previous => { const next = new Set(previous); if (next.has(value)) next.delete(value); else next.add(value); return next; });
  const show = field => tried && issues[field] ? <span className="field-error" id={'at-err-' + field}><TriangleAlert size={16} stroke={2} aria-hidden="true" />{issues[field]}</span> : null;
  async function submit() {
    setTried(true);
    if (first || busy) return;
    setBusy(true); setError('');
    await guard.run(async () => {
      const result = await api('/api-tokens', { name: name.trim(), apps: sites.filter(site => apps.has(site.id)).map(site => site.id), actions: ['backup', 'restore-test'].filter(action => actions.has(action)), expiresInDays: expiryDays({ preset: date ? null : preset, date }) });
      onCreated(result);
    }, e => setError(e.message || 'The token could not be created. Try again.'));
    setBusy(false);
  }
  return <Dialog title="Create API token" labelId="at-create-title" onClose={onClose}>
    <form className="modal-body cx-form" noValidate onSubmit={e => { e.preventDefault(); submit(); }}>
      <label className="field"><span>Name</span><input ref={nameRef} value={name} maxLength={limits.nameMax} autoComplete="off" dir="auto" aria-invalid={tried && issues.name ? 'true' : undefined} aria-describedby={tried && issues.name ? 'at-err-name' : 'at-name-help'} onChange={e => setName(e.target.value)} /><small id="at-name-help">So you can recognise it later, for example the script that uses it.</small>{show('name')}</label>
      <fieldset className="at-group"><legend>Apps</legend>
        {sites.length ? <ul className={'at-apps' + (tried && issues.apps ? ' at-invalid' : '')} aria-describedby="at-apps-help">{sites.map(site => <li key={site.id}><label className="check"><input type="checkbox" checked={apps.has(site.id)} onChange={() => toggle(setApps, site.id)} /> <span dir="auto">{site.name}</span></label></li>)}</ul> : <p className="t-caption">Add an app first, then make a token for it.</p>}
        <small id="at-apps-help" className="t-caption">The token works only on the apps you tick.</small>{show('apps')}
      </fieldset>
      <fieldset className="at-group"><legend>Allowed actions</legend>
        <div className="at-actions">{[['backup', 'Start a backup of the apps above.'], ['restore-test', 'Restore the newest backup on your test server and check it.']].map(([value, help]) => <label key={value} className={'at-action' + (actions.has(value) ? ' is-on' : '') + (tried && issues.actions ? ' at-invalid' : '')}><input type="checkbox" checked={actions.has(value)} onChange={() => toggle(setActions, value)} /><span><b>{ACTION_LABELS[value]}</b><small>{help}</small></span></label>)}</div>
        {show('actions')}
      </fieldset>
      <fieldset className="at-group"><legend>Expires</legend>
        <div className="at-expires">
          <div className="bd-segment at-presets" role="radiogroup" aria-label="Expires after">{PRESETS.map(value => <label key={value} className={!date && preset === value ? 'selected' : ''}><input type="radio" name="at-preset" checked={!date && preset === value} onChange={() => { setPreset(value); setDate(''); }} />{value} days</label>)}</div>
          <span className="t-caption" aria-hidden="true">or</span>
          <label className="at-date"><span className="sr-only">Expiry date</span><Calendar size={18} stroke={1.75} aria-hidden="true" /><input type="date" value={date} min={bounds.min} max={bounds.max} aria-invalid={tried && issues.expiry ? 'true' : undefined} onChange={e => setDate(e.target.value)} /></label>
        </div>
        <small className="t-caption">Tokens cannot be made permanent. Make a new one before this date.</small>{show('expiry')}
      </fieldset>
      {error && <AlertPanel variant="error">{error}</AlertPanel>}
      {guard.box}
      <div className="modal-foot">
        <span className="t-caption rt-why" role="status">{tried ? first : ''}</span>
        <button className="link-action" type="button" onClick={onClose}>Cancel</button>
        <button className="primary" type="submit" aria-disabled={busy || guard.waiting || (tried && first) ? 'true' : undefined}>{busy ? 'Creating…' : 'Create token'}</button>
      </div>
    </form>
  </Dialog>;
}

function ShownOnce({ created, onClose }) {
  const [copied, setCopied] = useState(''), [stored, setStored] = useState(false), [held, setHeld] = useState(false), item = created.item, storedRef = useRef(null);
  const command = exampleCommand(location.origin, item.apps[0]?.id);
  async function copy(value, what) { try { await navigator.clipboard.writeText(value); setCopied(what); } catch { setCopied('failed'); } }
  const hold = () => { if (stored) return false; setHeld(true); storedRef.current?.focus(); return true; };
  return <Dialog title="Copy your token now" labelId="at-once-title" onClose={() => { if (!hold()) onClose(); }} stay={hold}>
    <div className="modal-body cx-form">
      <AlertPanel variant="warning" title="This is the only time you will see it">DockNest keeps only a fingerprint. If you lose this token, revoke it and make a new one.</AlertPanel>
      <div className="field" role="group" aria-labelledby="at-once-token"><span id="at-once-token">Token for <bdi>{item.name}</bdi></span>
        <div className="at-secret"><pre className="command-preview cx-wrap" tabIndex={0} aria-labelledby="at-once-token" data-testid="api-token-value">{created.token}</pre><button type="button" onClick={() => copy(created.token, 'token')}><Copy size={18} stroke={1.75} aria-hidden="true" />{copied === 'token' ? 'Copied' : 'Copy'}</button></div>
        {copied === 'failed' && <small className="field-error">Copying did not work. Select the token and copy it by hand.</small>}
      </div>
      <dl className="at-facts">
        <div className="def-row"><dt>Apps</dt><dd dir="auto">{item.apps.map(app => app.name).join(', ')}</dd></div>
        <div className="def-row"><dt>Allowed</dt><dd>{item.actions.map(action => ACTION_LABELS[action]).join(', ')}</dd></div>
        <div className="def-row"><dt>Expires</dt><dd>{day(item.expiresAt)}</dd></div>
      </dl>
      <div className="field" role="group" aria-labelledby="at-once-example"><span id="at-once-example">Start a backup of <bdi>{item.apps[0]?.name}</bdi></span><small className="t-caption">Keep the token in the DOCKNEST_TOKEN environment variable or your tool’s secret store; the command reads it from there.</small><pre className="command-preview cx-wrap" tabIndex={0} aria-labelledby="at-once-example">{command}</pre>
        <div><button type="button" onClick={() => copy(command, 'command')}><Copy size={18} stroke={1.75} aria-hidden="true" />{copied === 'command' ? 'Copied' : 'Copy command'}</button></div></div>
      <label className="check"><input ref={storedRef} type="checkbox" checked={stored} aria-describedby={held && !stored ? 'at-once-held' : undefined} onChange={e => setStored(e.target.checked)} /> I copied the token and stored it safely</label>
      {held && !stored && <span className="field-error" id="at-once-held" role="alert"><TriangleAlert size={16} stroke={2} aria-hidden="true" />The token cannot be shown again. Copy it, then tick the box to close.</span>}
      <div className="modal-foot"><button type="button" className="primary" disabled={!stored} onClick={onClose}>Done</button></div>
    </div>
  </Dialog>;
}

function RevokeDialog({ token, busy, error, onCancel, onConfirm }) {
  return <Dialog title={'Revoke ' + token.name + '?'} labelId="at-revoke-title" onClose={onCancel}>
    <div className="modal-body cx-form">
      <p>Scripts that use this token stop working at once. This cannot be undone.</p>
      <dl className="at-facts">
        <div className="def-row"><dt>Apps</dt><dd dir="auto">{token.apps.map(appLabel).join(', ')}</dd></div>
        <div className="def-row"><dt>Last used</dt><dd>{used(token.lastUsedAt)}</dd></div>
      </dl>
      {error && <AlertPanel variant="error">{error}</AlertPanel>}
      <div className="modal-foot"><button type="button" className="link-action" onClick={onCancel}>Cancel</button><button type="button" className="danger" disabled={busy} onClick={onConfirm}>Revoke token</button></div>
    </div>
  </Dialog>;
}

export function ApiTokens({ api, sites = [], onSessionExpired }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [dialog, setDialog] = useState(null), [busy, setBusy] = useState(false), [now, setNow] = useState(Date.now());
  const opener = useRef(null);
  const load = useCallback(async () => {
    try { setData(await api('/api-tokens')); setError(''); setNow(Date.now()); }
    catch (e) { if (e.status === 401) onSessionExpired?.(); else setError(e.message || 'API tokens could not be loaded.'); }
  }, [api]);
  useEffect(() => { load(); }, [load]);
  const close = () => { setDialog(null); setError(''); setTimeout(() => opener.current?.focus?.(), 0); };
  const [refocus, setRefocus] = useState(null);
  useEffect(() => {
    if (!refocus || dialog || busy || !data) return;
    (Array.from(document.querySelectorAll('.at-panel .row-actions button')).find(button => button.dataset.token === refocus) || document.getElementById('at-title'))?.focus();
    setRefocus(null);
  }, [refocus, dialog, busy, data]);
  async function revoke(token) {
    setBusy(true);
    try { await api(`/api-tokens/${token.id}/revoke`, {}); setNotice(`${token.name} was revoked. Scripts that use it are refused from now on: the app answers that the token is missing, wrong, expired or revoked.`); setDialog(null); await load(); setRefocus(token.id); }
    catch (e) { if (e.status === 401) onSessionExpired?.(); else setError(e.message || 'The token could not be revoked.'); }
    setBusy(false);
  }
  async function remove(token) {
    setBusy(true);
    try { await api(`/api-tokens/${token.id}`, undefined, 'DELETE'); setNotice(`${token.name} was removed from the list.`); await load(); }
    catch (e) { if (e.status === 401) onSessionExpired?.(); else setError(e.message || 'The token could not be removed.'); }
    setBusy(false);
  }
  const tokens = data?.tokens || [], working = tokens.filter(token => ['active', 'expiring'].includes(token.status)).length;
  const failed = !data && Boolean(error);
  const retry = async () => { setError(''); await load(); document.getElementById('at-title')?.focus(); };
  const create = <button type="button" className="primary" ref={opener} disabled={!data} onClick={() => { setNotice(''); setDialog({ type: 'create' }); }}><Plus size={16} aria-hidden="true" /> Create token</button>;
  return <section className="panel at-panel" aria-labelledby="at-title">
    <div className="panel-head"><h2 id="at-title" tabIndex={-1}><Key size={24} stroke={1.5} aria-hidden="true" />API tokens</h2>{!failed && <div className="at-head-actions">{data && <span className="access-count">{countLabel(tokens.length, 'token')}</span>}{create}</div>}</div>
    {error && !dialog && data && <div className="at-messages"><AlertPanel variant="error">{error}</AlertPanel></div>}
    {notice && <div className="at-messages"><AlertPanel variant="success" onDismiss={() => setNotice('')}>{notice}</AlertPanel></div>}
    {failed ? <EmptyState tone="error" icon={TriangleAlert} title="Could not load API tokens" action={<button type="button" onClick={retry}>Try again</button>}>{error}</EmptyState>
      : !data ? <p className="loading" role="status">Loading API tokens…</p> : !tokens.length
      ? <EmptyState icon={Key} title="No API tokens yet" action={<div className="at-empty-action"><pre className="command-preview cx-wrap at-example" tabIndex={0} aria-label="Example command">{exampleCommand(location.origin, sites[0]?.id)}</pre></div>}>Let a script or another tool start a backup or a restore test, without sharing your login. Each token works only for the apps and actions you pick, and it always expires.</EmptyState>
      : <>
        <div className="at-table"><DataTable headers={['Name', 'Apps', 'Allowed actions', 'Expires', 'Last used', 'Actions']} columns={['18%', '20%', '18%', '18%', '13%', '13%']} numeric={[5]}>{tokens.map(token => {
          const live = ['active', 'expiring'].includes(token.status);
          return <tr key={token.id} className={live ? undefined : 'at-dead'}>
            <td><b dir="auto">{token.name}</b></td>
            <td><Chips items={token.apps.map(app => ({ key: app.id, label: app.removed ? <>Removed: <bdi>{app.name}</bdi></> : app.name, title: appLabel(app), muted: app.removed }))} />{live && token.apps.every(app => app.removed) && <span className="at-state at-warning at-gone"><TriangleAlert size={16} stroke={1.75} aria-hidden="true" />No app left. This token cannot start anything.</span>}</td>
            <td><Chips items={token.actions.map(action => ({ key: action, label: ACTION_LABELS[action] }))} /></td>
            <td><Expiry token={token} now={now} /></td>
            <td>{used(token.lastUsedAt)}</td>
            <td><div className="row-actions">{live ? <button type="button" disabled={busy} onClick={() => setDialog({ type: 'revoke', token })} aria-label={'Revoke ' + token.name}>Revoke</button> : <button type="button" className="link-action" disabled={busy} onClick={() => remove(token)} aria-label={'Remove ' + token.name} data-token={token.id}>Remove</button>}</div></td>
          </tr>;
        })}</DataTable></div>
        <p className="at-foot t-caption">A token can only start a backup or a restore test on the apps you choose. It cannot read backups, change settings or restore over a live app. {working >= (data.limits?.maxActive ?? 25) ? `You have ${working} working tokens, the most allowed.` : ''}</p>
      </>}
    {dialog?.type === 'create' && <CreateDialog api={api} sites={sites} limits={data.limits} onClose={close} onCreated={async result => { setDialog({ type: 'shown', created: result }); await load(); }} />}
    {dialog?.type === 'shown' && <ShownOnce created={dialog.created} onClose={() => { setNotice(`${dialog.created.item.name} is ready. DockNest does not keep the token itself.`); close(); }} />}
    {dialog?.type === 'revoke' && <RevokeDialog token={dialog.token} busy={busy} error={error} onCancel={close} onConfirm={() => revoke(dialog.token)} />}
  </section>;
}
