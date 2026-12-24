import { formatBytes } from '../../shared/format-bytes.js';
import { config } from '../config.js';
import { isIP } from 'node:net';
import { classify } from './addresses.js';
import { reasonFor } from './reasons.js';
export const EVENTS = Object.freeze(['backup.failed', 'backup.succeeded', 'move.finished', 'move.needs_you', 'server.unreachable', 'server.disk_low', 'update.available', 'restore_test.failed', 'restore_test.couldnt_run', 'restore_test.recovered', 'restore_test.needs_you', 'backup.copy_failed', 'backup.copy_recovered', 'backup.copy_gave_up', 'certificate.expiring', 'certificate.renewal_failed', 'edit.rolled_back', 'edit.needs_you', 'self_heal.restarted', 'self_heal.gave_up', 'launch.needs_you', 'selfbackup.kit_check_failed', 'config.changed', 'runbook.outdated', 'storage.reconnect_needed', 'storage.protection_lost', 'report.failed', 'backup.damaged', 'storage.check_couldnt_run', 'storage.limit_unmet', 'maintenance.needs_you', 'maintenance.recovered']);
export const EVERY_CHANNEL_EVENTS = Object.freeze(['emergency.key_changed']);
export const SOURCE_KINDS = Object.freeze(['docknest', 'server', 'site']);
export const PAUSED_CODES = Object.freeze(['zone_unknown', 'invalid_schedule']);
export const DISK_USED_PERCENT = 90;
export const DISK_FREE_BYTES = 5 * 1024 ** 3;
export const DEDUPE_MS = 10 * 60_000;
export const STATE_DEDUPE_MS = Object.freeze({ 'server.unreachable': 6 * 3600_000, 'server.disk_low': 24 * 3600_000 });

export const cleanName = (value, fallback = 'an app') => String(value ?? '').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || fallback;
const timeOf = (iso, timeZone = 'UTC') => {
  const date = new Date(iso); if (Number.isNaN(date.getTime())) return '';
  const format = zone => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(date);
  try { return format(timeZone).replace(',', ''); } catch { return format('UTC'); }
};
const clock = (iso, timeZone) => { const time = timeOf(iso, timeZone); return time ? ` at ${time}` : ''; };
const gb = formatBytes;
const daysText = value => { const days = Math.max(0, Math.floor(Number(value) || 0)); return days === 0 ? 'less than a day' : days === 1 ? '1 day' : `${days} days`; };

const lockedText = hours => { const value = Math.max(1, Math.floor(Number(hours) || 0)); return value < 24 ? `${value} hours` : value < 48 ? '1 day' : `${Math.floor(value / 24)} days`; };
const clean = cleanName;
export function messageFor(event, { withTime = true } = {}) {
  const site = clean(event.siteName), server = clean(event.serverName, 'your server'), target = clean(event.targetName, 'the new server'), when = withTime ? clock(event.at, event.timeZone) : '';
  switch (event.type) {
    case 'backup.failed':
      if (event.code === 'still_locked') return `App still locked: ${site} on ${server} has waited for Review recovery for ${lockedText(event.lockedHours)}, so its backups are not running. Open DockNest to check it.`;
      if (event.code === 'zone_unknown') return `Backups paused: ${site} on ${server} uses a schedule time zone this server does not know, so its backups do not run until you choose a time zone. Open DockNest to choose one.`;
      if (event.code === 'invalid_schedule') return `Backups paused: ${site} on ${server} has a schedule DockNest cannot read, so its backups do not run until you save the schedule again. Open DockNest to fix it.`;
      if (event.code === 'missed') return `Backup missed: ${site} on ${server} did not run when it was due${when}. Open DockNest to check it.`;
      return `Backup failed: ${site} on ${server}${when}. Open DockNest to see why.`;
    case 'backup.succeeded': return `${clean(event.kind, 'Backup')} finished: ${site} on ${server}${when}.`;
    case 'move.finished':
      if (event.detail === 'rolled_back') return `Move undone: ${site} is back on ${server}. Open DockNest for details.`;
      if (event.detail === 'old_copy_left') return `Move finished: ${site} now runs on ${target}. The old copy on ${server} was not stopped and may start again.`;
      if (event.detail === 'copy_left') return `Move ended: ${site} runs on ${server}. The copy on ${target} was not removed and may still run there.`;
      if (event.detail === 'not_running') return `Move ended: ${site} does not run. DockNest could not start it on ${server}. Open DockNest for details.`;
      if (event.detail === 'not_running_copy_left') return `Move ended: ${site} does not run. DockNest could not start it on ${server}. The copy on ${target} was not removed. Open DockNest for details.`;
      if (event.detail === 'failed') return `Move stopped: ${site} did not move to ${target}. Open DockNest to see why.`;
      return `Move finished: ${site} now runs on ${target}.`;
    case 'move.needs_you':
      if (event.detail === 'dns') return `Move waiting for you: change the DNS record for ${site} to ${target}. Open DockNest for the record.`;
      if (event.detail === 'owner-switch') return `Move waiting for you: ${site} is ready on ${target}. Open DockNest to switch when you are ready.`;
      return `Move needs your decision: ${site}. Open DockNest to continue.`;
    case 'server.unreachable': return `Server unreachable: ${server} has not answered${when}. Open DockNest to check it.`;
    case 'server.disk_low': return `Low disk space on ${server}: ${gb(event.freeBytes)} free (${Math.round(event.usedPercent)}% used). Open DockNest to review.`;
    case 'restore_test.failed': return `Restore test failed: ${site} on ${server}${when}. Open DockNest to see why.`;
    case 'restore_test.couldnt_run': return `Restore test couldn't run: ${site} on ${server}${when}. Open DockNest to see why.`;
    case 'restore_test.recovered': return `Restore test passed again: ${site} on ${server}${when}.`;
    case 'restore_test.needs_you': return `Restore test could not clean up on ${server}. Open DockNest to check it.`;
    case 'update.available': return `DockNest ${clean(event.version, 'update')} is available. Open DockNest to update.`;
    case 'backup.copy_failed': return `Backup copy failed: ${site} to ${clean(event.destinationName, 'the copy destination')}${when}. DockNest retries automatically.`;
    case 'backup.copy_recovered': return `Backup copy saved: ${site} to ${clean(event.destinationName, 'the copy destination')}${when}.`;
    case 'backup.copy_gave_up': return `Backup copy stopped: ${site} to ${clean(event.destinationName, 'the copy destination')} failed for 7 days${when}. Open DockNest to retry it.`;
    case 'certificate.expiring':
      if (event.code === 'expired') return `Certificate expired: ${site}. Visitors see a security warning. Renew it now.`;
      return `Certificate expires soon: ${site} in ${daysText(event.daysLeft)}. Renew it before visitors see a warning.`;
    case 'certificate.renewal_failed': return `Certificate renewal failed: ${site} on ${server}. Check certbot on the server.`;
    case 'edit.rolled_back': if (event.code === 'interrupted') return `Change undone: DockNest could not confirm the change to ${site} on ${server}${when}, so the previous version is back. Open DockNest to see why.`;
      return `Change undone: ${site} on ${server}${when} did not come up, so the previous version is back. Open DockNest to see why.`;
    case 'edit.needs_you': return `Change needs you: ${site} on ${server}${when}. ${reasonFor(event.type, event.code)}`;
    case 'self_heal.restarted': return event.code === 'failed' ? `Self-heal could not restart a container of ${site} on ${server}${when}. Open DockNest to see why.` : `Self-heal restarted an unhealthy container of ${site} on ${server}${when}.`;
    case 'self_heal.gave_up': return event.code === 'recreated' ? `Self-heal stopped: a watched container of ${site} on ${server} was recreated${when}. Open DockNest to check it.` : `Self-heal stopped restarting a container of ${site} on ${server}${when}: it stayed unhealthy. Open DockNest to check it.`;
    case 'maintenance.needs_you': return `Maintenance did not end: ${site} on ${server}${when}. ${reasonFor(event.type, event.code)}`;
    case 'maintenance.recovered': return `Maintenance ended: ${site} on ${server} is open to visitors again${when}.`;
    case 'launch.needs_you': return `Launch needs you: DockNest could not remove everything a failed launch made on ${server}. Open DockNest to try again.`;
    case 'config.changed': return `Configuration changed: the Compose or env files of ${site} on ${server} changed outside Safe Edit. Open DockNest to review.`;
    case 'selfbackup.kit_check_failed': return `Self Backup kit check failed${when}: the newest recovery kit did not open with the passphrase DockNest keeps. Open DockNest to see why.`;
    case 'emergency.key_changed': if (event.code === 'retired') return `Emergency kit split turned off${when}: the kit opens with one recovery passphrase again. If you did not do this, open DockNest now.`;
      return `Emergency kit key changed${when}: new emergency kits now open only with the parts of the latest split. If you did not split the kit, open DockNest now.`;
    case 'storage.reconnect_needed': return `Storage needs you to sign in again: ${clean(event.destinationName, 'a cloud drive')}. Backups to it fail until you reconnect. Open DockNest.`;
    case 'storage.protection_lost': return event.code === 'not-protected' ? `Delete protection lost: ${clean(event.destinationName, 'a storage')} no longer protects its backups from deletion. Open DockNest to check it.` : `Delete protection not confirmed: DockNest can no longer prove that backups on ${clean(event.destinationName, 'a storage')} cannot be deleted. Open DockNest to check it.`;
    case 'backup.damaged':
      if (event.code === 'chain_broken') return `Backups damaged: a damaged backup of ${site} on ${server} breaks the backups that build on it${when}. Open DockNest to see which.`;
      if (event.code === 'missing') return `Backup missing: a backup of ${site} on ${server} is gone from ${clean(event.destinationName, 'its storage')}${when}. Open DockNest to see which.`;
      return `Backup damaged: a backup of ${site} on ${server} on ${clean(event.destinationName, 'its storage')} no longer matches its fingerprint${when}. Open DockNest to see which.`;
    case 'storage.check_couldnt_run': return `Storage check couldn't run: DockNest could not reach ${clean(event.destinationName, 'a storage destination')}${when}, so nothing was changed. Open DockNest to check it.`;
    case 'storage.limit_unmet':
      if (event.code === 'unreachable') return `Space limit not met: DockNest could not reach ${clean(event.destinationName, 'a storage destination')}, so it removed nothing. Open DockNest to check it.`;
      if (event.code === 'mismatch') return `Space limit not met: a backup on ${clean(event.destinationName, 'a storage destination')} does not match its copy, so DockNest removed nothing. Open DockNest and run a storage check.`;
      if (event.code === 'refused') return `Space limit not met: ${clean(event.destinationName, 'a storage destination')} refused a delete, so DockNest stopped removing backups. Open DockNest to check it.`;
      return `Space limit not met: the newest backups on ${clean(event.destinationName, 'a storage destination')} already need more than its limit. DockNest deleted nothing. Open DockNest to raise the limit.`;
    case 'runbook.outdated': return 'The Recovery Guide is out of date: apps, servers, storage or the emergency kit changed since it was made. Open DockNest to make a new one.';
    case 'report.failed': return `Client report failed: the report for ${clean(event.clientName, 'a client')}${event.periodLabel ? `, ${clean(event.periodLabel)},` : ''} could not be emailed. Open DockNest to download it instead.`;
    default: return null;
  }
}

export function ruleMatches(rule, event) {
  if (!rule.enabled || !rule.events.includes(event.type)) return false;
  if (rule.source_kind === 'docknest') return true;
  if (rule.source_kind === 'server') return Boolean(event.serverId) && rule.source_id === event.serverId || Boolean(event.targetServerId) && rule.source_id === event.targetServerId;
  return Boolean(event.siteId) && rule.source_id === event.siteId;
}

const TITLES = { 'backup.failed': 'Backup failed', 'backup.succeeded': 'Backup finished', 'move.needs_you': 'Move waiting for you', 'server.unreachable': 'Server unreachable', 'server.disk_low': 'Low disk space', 'restore_test.failed': 'Restore test failed', 'restore_test.couldnt_run': "Restore test couldn't run", 'restore_test.recovered': 'Restore test passed again', 'restore_test.needs_you': 'Restore test needs you', 'backup.copy_failed': 'Backup copy failed', 'backup.copy_recovered': 'Backup copy saved', 'backup.copy_gave_up': 'Backup copy stopped', 'certificate.expiring': 'Certificate expires soon', 'certificate.renewal_failed': 'Certificate renewal failed', 'edit.rolled_back': 'Change undone', 'edit.needs_you': 'Change needs you', 'self_heal.restarted': 'Container restarted', 'self_heal.gave_up': 'Self-heal stopped', 'launch.needs_you': 'Launch needs you', 'selfbackup.kit_check_failed': 'Self Backup kit check failed', 'emergency.key_changed': 'Emergency kit key changed', 'config.changed': 'Configuration changed', 'runbook.outdated': 'Recovery Guide out of date', 'storage.reconnect_needed': 'Storage needs you', 'report.failed': 'Client report failed', 'storage.protection_lost': 'Delete protection lost', 'backup.damaged': 'Backup damaged', 'storage.check_couldnt_run': "Storage check couldn't run", 'storage.limit_unmet': 'Space limit not met', 'maintenance.needs_you': 'Maintenance did not end', 'maintenance.recovered': 'Maintenance ended' };
const timed = new Set(['backup.failed', 'backup.succeeded', 'server.unreachable', 'restore_test.failed', 'restore_test.couldnt_run', 'restore_test.recovered', 'backup.copy_failed', 'backup.copy_recovered', 'backup.copy_gave_up', 'edit.rolled_back', 'edit.needs_you', 'self_heal.restarted', 'self_heal.gave_up', 'selfbackup.kit_check_failed', 'emergency.key_changed', 'backup.damaged', 'storage.check_couldnt_run', 'maintenance.needs_you', 'maintenance.recovered']);
const siteEvents = new Set(['backup.failed', 'backup.succeeded', 'move.finished', 'move.needs_you', 'restore_test.failed', 'restore_test.couldnt_run', 'restore_test.recovered', 'backup.copy_failed', 'backup.copy_recovered', 'backup.copy_gave_up', 'certificate.expiring', 'certificate.renewal_failed', 'edit.rolled_back', 'edit.needs_you', 'self_heal.restarted', 'self_heal.gave_up', 'config.changed', 'backup.damaged', 'maintenance.needs_you', 'maintenance.recovered']);
const serverEvents = new Set([...siteEvents, 'server.unreachable', 'server.disk_low', 'restore_test.needs_you', 'launch.needs_you']);
export const loopbackOrigin = origin => {
  try { const host = new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase(); return host === 'localhost' || host.endsWith('.localhost') || (isIP(host) !== 0 && classify(host) === 'refused'); } catch { return true; }
};
export function jobLink(jobId, origin = config.origin) {
  if (loopbackOrigin(origin)) return null;
  return /^[A-Za-z0-9-]{8,64}$/.test(String(jobId ?? '')) ? `${origin}/?job=${jobId}` : `${origin}/`;
}
export function templateFor(event, { origin = config.origin } = {}) {
  const at = event.at ?? new Date().toISOString();
  if (event.type === 'move.finished' && !event.detail) event = { ...event, detail: 'completed' };
  const title = event.type === 'move.finished' ? ({ rolled_back: 'Move undone', failed: 'Move stopped', copy_left: 'Move ended, copy left behind', old_copy_left: 'Move finished, old copy left behind', not_running: 'Move ended, app not running', not_running_copy_left: 'Move ended, app not running' }[event.detail] ?? 'Move finished') : event.type === 'update.available' ? 'Update available' : event.type === 'test' ? 'DockNest test message' : event.type === 'certificate.expiring' && event.code === 'expired' ? 'Certificate expired' : event.type === 'backup.failed' && event.code === 'missed' ? 'Backup missed' : event.type === 'backup.failed' && PAUSED_CODES.includes(event.code) ? 'Backups paused' : event.type === 'backup.damaged' && event.code === 'missing' ? 'Backup missing' : event.type === 'backup.damaged' && event.code === 'chain_broken' ? 'Backups damaged' : event.type === 'storage.protection_lost' && event.code !== 'not-protected' ? 'Delete protection not confirmed' : event.type === 'backup.failed' && event.code === 'still_locked' ? 'App still locked' : TITLES[event.type];
  if (!title) return null;
  const reason = reasonFor(event.type, event.code ?? event.detail, { target: clean(event.targetName, 'the new server'), server: clean(event.serverName, 'the old server'), version: event.type === 'update.available' ? clean(event.version, 'update') : '', destination: clean(event.destinationName, 'the copy destination'), free: event.freeBytes === undefined ? '' : gb(event.freeBytes), used: Math.round(Number(event.usedPercent) || 0), days: event.type === 'certificate.expiring' ? daysText(event.daysLeft) : '' });
  return {
    title, site: siteEvents.has(event.type) ? clean(event.siteName) : '', server: serverEvents.has(event.type) ? clean(event.serverName, 'your server') : '', reason,
    time: timed.has(event.type) ? timeOf(at, event.timeZone) : '', url: event.type === 'test' ? null : jobLink(event.jobId, origin), event: event.type, at,
  };
}
export const testMessage = () => ({ ...templateFor({ type: 'test' }), url: null });
export function messageOf(item) {
  try {
    const stored = JSON.parse(item.payload ?? 'null');
    if (stored && typeof stored.title === 'string' && typeof stored.event === 'string') return { ...stored, id: item.id };
  } catch {  }
  return { ...plainTemplate(item.message), id: item.id };
}
export function plainTemplate(text) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim(), split = /^([^:.]{1,80})(?::\s*|\.\s+)(.*)$/s.exec(value);
  return { title: split ? split[1].trim() : value.slice(0, 80) || 'DockNest alert', site: '', server: '', reason: split ? split[2].trim() : '', time: '', url: null, event: 'plain', at: '', text: value };
}
