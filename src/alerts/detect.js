import net from 'node:net';
import { db } from '../db.js';
import { checksEnabled, compareSemver, packageVersion, finalTag } from '../updates/check.js';
import { emit, deliverDue } from './delivery.js';
import { notify } from '../notifications/store.js';
import { recoveryBySite } from '../restore-tests/views.js';
import { DISK_USED_PERCENT, DISK_FREE_BYTES } from './events.js';
import { enabledRules } from './store.js';
import { detectCertificates } from './certificates.js';
import { backupKindText, incrementalSettings } from '../incremental.js';
import { targetSummary } from '../site-storage.js';

const CURSOR = 'alerts_cursor', UPDATE_NOTIFIED = 'alerts_update_notified';
const read = key => { try { return JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value ?? 'null'); } catch { return null; } };
const selfBackupZone = () => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='manager_backup_config'").get()?.value ?? 'null')?.timezone ?? null; } catch { return null; } };
const zoneFor = siteId => { try { return db.prepare('SELECT timezone FROM policies WHERE site_id=?').get(siteId)?.timezone || selfBackupZone() || 'UTC'; } catch { return 'UTC'; } };
const write = (key, value) => db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));

export function detectJobsAndMoves(at = new Date().toISOString()) {
  const cursor = read(CURSOR);
  if (!cursor) { write(CURSOR, { jobs: at, moves: at, tests: at, testCleanups: at, copies: at, edits: at, launches: at, missed: at, reconnects: at, restores: at, storage: at, protection: at, maintenance: at }); return 0; }
  let count = 0, jobs = cursor.jobs, moves = cursor.moves;
  const tests = cursor.tests ? detectRestoreTests(cursor.tests, cursor.testCleanups ?? cursor.tests) : { count: 0, tests: at, cleanups: at };
  count += tests.count;
  const copies = cursor.copies ? detectCopies(cursor.copies) : { count: 0, at };
  count += copies.count;
  const edits = cursor.edits ? detectEdits(cursor.edits) : { count: 0, at };
  count += edits.count;
  const launches = cursor.launches ? detectLaunches(cursor.launches) : { count: 0, at };
  count += launches.count;
  const missed = cursor.missed ? detectMissed(cursor.missed) : { count: 0, at };
  count += missed.count;
  const reconnects = cursor.reconnects ? detectReconnects(cursor.reconnects) : { count: 0, at };
  count += reconnects.count;
  const restores = cursor.restores ? detectRestores(cursor.restores) : { count: 0, at };
  count += restores.count;
  const protection = cursor.protection ? detectProtectionLost(cursor.protection) : { count: 0, at };
  count += protection.count;
  const storage = cursor.storage ? detectStorage(cursor.storage) : { count: 0, at };
  count += storage.count;
  const maintenance = cursor.maintenance ? detectMaintenance(cursor.maintenance) : { count: 0, at };
  count += maintenance.count;
  const finished = db.prepare(`SELECT j.id,j.status,j.finished_at,j.details,s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM jobs j JOIN sites s ON s.id=j.site_id JOIN servers v ON v.id=s.server_id
    WHERE (j.type='backup' AND j.status IN ('completed','failed','recovery_required') OR j.type='scrub' AND j.status='failed' AND json_extract(j.details,'$.chainBroken')=1) AND j.finished_at>? ORDER BY j.finished_at LIMIT 100`).all(cursor.jobs);
  for (const job of finished) {
    jobs = job.finished_at;
    let details = {}; try { details = JSON.parse(job.details); } catch {  }
    if (details.moveId) continue;
    const chainBroken = details.chainBroken === true, code = chainBroken ? 'chain_broken' : details.failure?.code === 'chain_inconsistent' ? 'chain_inconsistent' : job.status;
    const made = job.status === 'completed' && details.incremental, kind = made ? backupKindText(made.backupKind, made.chainPosition, incrementalSettings(job.site_id).interval) : undefined;
    count += emit({ type: job.status === 'completed' ? 'backup.succeeded' : 'backup.failed', ...(kind ? { kind } : {}), key: chainBroken ? `site:${job.site_id}:chain` : `site:${job.site_id}`, at: job.finished_at, jobId: job.id, code, siteId: job.site_id, timeZone: zoneFor(job.site_id), serverId: job.server_id, siteName: job.site, serverName: job.server });
  }
  const changed = db.prepare(`SELECT m.id,m.state,m.waiting_for,m.updated_at,m.preflight,m.site_id,m.source_server_id,m.target_server_id,s.name AS site,a.name AS source,b.name AS target FROM site_moves m JOIN sites s ON s.id=m.site_id JOIN servers a ON a.id=m.source_server_id JOIN servers b ON b.id=m.target_server_id
    WHERE m.updated_at>? AND (m.state IN ('completed','rolled_back','failed','waiting','recovery_required') OR m.state IN ('cancelled','switched_back') AND (json_extract(m.preflight,'$.copyLeft')=1 OR json_extract(m.preflight,'$.appStopped')=1)) ORDER BY m.updated_at LIMIT 100`).all(cursor.moves);
  for (const move of changed) {
    moves = move.updated_at;
    const needs = move.state === 'waiting' || move.state === 'recovery_required';
    count += emit({ type: needs ? 'move.needs_you' : 'move.finished', detail: needs ? (move.state === 'waiting' ? move.waiting_for : 'decision') : endedDetail(move), key: `occ:move:${move.id}:${move.state}:${move.waiting_for ?? ''}`, at: move.updated_at, siteId: move.site_id, serverId: move.source_server_id, targetServerId: move.target_server_id, siteName: move.site, serverName: move.source, targetName: move.target });
  }
  if (jobs !== cursor.jobs || moves !== cursor.moves || tests.tests !== cursor.tests || tests.cleanups !== cursor.testCleanups || copies.at !== cursor.copies || edits.at !== cursor.edits || launches.at !== cursor.launches || missed.at !== cursor.missed || reconnects.at !== cursor.reconnects || restores.at !== cursor.restores || storage.at !== cursor.storage || protection.at !== cursor.protection || maintenance.at !== cursor.maintenance) write(CURSOR, { maintenance: maintenance.at, storage: storage.at, protection: protection.at, restores: restores.at, jobs, moves, tests: tests.tests, testCleanups: tests.cleanups, copies: copies.at, edits: edits.at, launches: launches.at, missed: missed.at, reconnects: reconnects.at });
  return count;
}

function endedDetail({ state, preflight }) {
  let left = {}; try { left = JSON.parse(preflight); } catch {  }
  if (state === 'completed') return left.oldCopyRunning ? 'old_copy_left' : state;
  return left.appStopped ? (left.copyLeft ? 'not_running_copy_left' : 'not_running') : left.copyLeft ? 'copy_left' : state;
}
function detectRestores(since) {
  let count = 0, last = since;
  const rows = db.prepare(`SELECT j.id,j.status,j.finished_at,s.id AS site_id,s.name AS site,v.name AS server FROM jobs j JOIN sites s ON s.id=j.site_id JOIN servers v ON v.id=COALESCE(json_extract(j.details,'$.targetServerId'),s.server_id)
    WHERE j.type='restore' AND j.status IN ('completed','failed') AND j.finished_at>? ORDER BY j.finished_at,j.id LIMIT 100`).all(since);
  for (const job of rows) {
    last = job.finished_at;
    count += notify({ type: job.status === 'completed' ? 'restore.succeeded' : 'restore.failed', key: `occ:restore:${job.id}`, at: job.finished_at, jobId: job.id, siteId: job.site_id, timeZone: zoneFor(job.site_id), siteName: job.site, serverName: job.server }, { at: Date.parse(job.finished_at) || Date.now() }) > 0 ? 1 : 0;
  }
  return { count, at: last };
}

const LOCK_REMINDER_HOURS = [72, 24, 6];
let nextLockCheck = 0;
export function detectStillLocked(at = Date.now()) {
  if (at < nextLockCheck) return 0;
  nextLockCheck = at + 600_000;
  let count = 0;
  const rows = db.prepare(`SELECT j.id,j.finished_at,j.details,s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM jobs j JOIN sites s ON s.id=j.site_id JOIN servers v ON v.id=s.server_id
    WHERE j.type='backup' AND j.status='recovery_required' AND j.finished_at IS NOT NULL AND s.id NOT IN (SELECT site_id FROM site_archives) ORDER BY j.finished_at LIMIT 100`).all();
  for (const job of rows) {
    const hours = (at - Date.parse(job.finished_at)) / 3600_000, tier = LOCK_REMINDER_HOURS.find(limit => hours >= limit);
    if (!tier) continue;
    let details; try { details = JSON.parse(job.details); } catch { continue; }
    if ((details.lockReminder ?? 0) >= tier) continue;
    db.prepare("UPDATE jobs SET details=json_set(details,'$.lockReminder',?) WHERE id=? AND status='recovery_required'").run(tier, job.id);
    count += emit({ type: 'backup.failed', code: 'still_locked', lockedHours: tier, key: `occ:locked:${job.id}:${tier}`, jobId: job.id, siteId: job.site_id, serverId: job.server_id, timeZone: zoneFor(job.site_id), siteName: job.site, serverName: job.server }, { at });
  }
  return count;
}
export const resetLockCheck = () => { nextLockCheck = 0; };

let nextStaleCheck = 0;
export function detectRecoveryStale(at = Date.now()) {
  if (at < nextStaleCheck) return 0;
  nextStaleCheck = at + 3600_000;
  let count = 0;
  for (const [siteId, time] of recoveryBySite(null, at)) {
    if (!time?.stale) continue;
    const site = db.prepare('SELECT name FROM sites WHERE id=? AND id NOT IN (SELECT site_id FROM site_archives)').get(siteId);
    if (site) count += notify({ type: 'recovery_time.stale', key: `occ:rto:${siteId}:${time.provenAt}`, siteId, siteName: site.name }, { at }) > 0 ? 1 : 0;
  }
  return count;
}
export const resetStaleCheck = () => { nextStaleCheck = 0; };

function detectRestoreTests(since, cleanupsSince) {
  let count = 0, last = since, lastCleanup = cleanupsSince;
  const finished = db.prepare(`SELECT t.id,t.site_id,t.result,t.finished_at,t.server_id,s.name AS site,s.server_id AS live_id,v.name AS server FROM restore_tests t JOIN sites s ON s.id=t.site_id JOIN servers v ON v.id=t.server_id
    WHERE t.finished_at>? AND t.result IN ('passed','failed','couldnt_run') ORDER BY t.finished_at,t.id LIMIT 100`).all(since);
  for (const test of finished) {
    last = test.finished_at;
    let type = test.result === 'failed' ? 'restore_test.failed' : test.result === 'couldnt_run' ? 'restore_test.couldnt_run' : null;
    if (test.result === 'passed') {
      const previous = db.prepare("SELECT result FROM restore_tests WHERE site_id=? AND id<>? AND result IN ('passed','failed') AND finished_at<=? ORDER BY finished_at DESC,id DESC LIMIT 1").get(test.site_id, test.id, test.finished_at);
      if (previous?.result === 'failed') type = 'restore_test.recovered';
    }
    if (!type && test.result === 'passed') notify({ type: 'restore_test.passed', key: `occ:restore-test:${test.id}:passed`, at: test.finished_at, siteId: test.site_id, timeZone: zoneFor(test.site_id), siteName: test.site, serverName: test.server, when: '' }, { at: Date.parse(test.finished_at) || Date.now() });
    if (type) count += emit({ type, key: `occ:restore-test:${test.id}:${type}`, at: test.finished_at, siteId: test.site_id, serverId: test.live_id, targetServerId: test.server_id, timeZone: zoneFor(test.site_id), siteName: test.site, serverName: test.server });
  }
  const failures = db.prepare(`SELECT a.id,a.created_at,a.target AS site_id,a.detail FROM audit_events a WHERE a.action='restore_test.cleanup_failed' AND a.created_at>? ORDER BY a.created_at,a.id LIMIT 100`).all(cleanupsSince);
  for (const row of failures) {
    lastCleanup = row.created_at;
    let details = {}; try { details = JSON.parse(row.detail || '{}'); } catch {  }
    const info = db.prepare('SELECT s.name AS site,s.server_id AS live_id,v.id AS server_id,v.name AS server FROM sites s JOIN servers v ON v.id=? WHERE s.id=?').get(details.server ?? '', row.site_id);
    if (!info) continue;
    count += emit({ type: 'restore_test.needs_you', key: `occ:restore-test-cleanup:${row.id}`, at: row.created_at, siteId: row.site_id, serverId: info.live_id, targetServerId: info.server_id, timeZone: zoneFor(row.site_id), siteName: info.site, serverName: info.server });
  }
  return { count, tests: last, cleanups: lastCleanup };
}

function detectLaunches(since) {
  let count = 0, last = since;
  const rows = db.prepare("SELECT a.id,a.created_at,a.target FROM audit_events a WHERE a.action='launch.needs_attention' AND a.created_at>? ORDER BY a.created_at,a.id LIMIT 100").all(since);
  for (const row of rows) {
    last = row.created_at;
    const info = db.prepare('SELECT v.id AS server_id,v.name AS server FROM site_launches l JOIN servers v ON v.id=l.server_id WHERE l.id=?').get(row.target);
    if (!info) continue;
    count += emit({ type: 'launch.needs_you', key: `occ:launch:${row.id}`, at: row.created_at, serverId: info.server_id, serverName: info.server });
  }
  return { count, at: last };
}

function detectCopies(since) {
  let count = 0, last = since;
  const rows = db.prepare("SELECT id,action,target,detail,created_at FROM audit_events WHERE action IN ('backup.copy_failed','backup.copy_recovered','backup.copy_gave_up') AND created_at>? ORDER BY created_at,id LIMIT 100").all(since);
  for (const row of rows) {
    last = row.created_at;
    let detail = {}; try { detail = JSON.parse(row.detail || '{}'); } catch {  }
    const info = db.prepare('SELECT s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(detail.siteId ?? '');
    if (!info) continue;
    const jobId = db.prepare('SELECT job_id FROM backups WHERE id=?').get(row.target)?.job_id;
    count += emit({ type: row.action, key: `occ:copy:${row.id}`, at: row.created_at, jobId, code: detail.reason, siteId: info.site_id, serverId: info.server_id, timeZone: zoneFor(info.site_id), siteName: info.site, serverName: info.server, destinationName: detail.targetName });
  }
  return { count, at: last };
}

const EDIT_EVENTS = Object.freeze({ 'site.edit.rolled_back': 'edit.rolled_back', 'site.edit.needs_attention': 'edit.needs_you' });
function detectEdits(since) {
  let count = 0, last = since;
  const rows = db.prepare("SELECT id,action,target,detail,created_at FROM audit_events WHERE action IN ('site.edit.rolled_back','site.edit.needs_attention') AND created_at>? ORDER BY created_at,id LIMIT 100").all(since);
  for (const row of rows) {
    last = row.created_at;
    let detail = {}; try { detail = JSON.parse(row.detail || '{}'); } catch {  }
    const info = db.prepare('SELECT s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(row.target ?? '');
    if (!info) continue;
    if (detail.code === 'restored' && db.prepare("SELECT 1 FROM audit_events WHERE action='site.edit.needs_attention' AND target=? AND json_extract(detail,'$.edit')=? AND json_extract(detail,'$.code')='restored' AND rowid<(SELECT rowid FROM audit_events WHERE id=?)").get(row.target, detail.edit, row.id)) continue;
    const jobId = typeof detail.edit === 'string' ? db.prepare('SELECT job_id FROM site_edits WHERE id=?').get(detail.edit)?.job_id : undefined;
    count += emit({ type: EDIT_EVENTS[row.action], key: `occ:edit:${row.id}`, at: row.created_at, jobId, code: detail.code, siteId: info.site_id, serverId: info.server_id, timeZone: zoneFor(info.site_id), siteName: info.site, serverName: info.server });
  }
  return { count, at: last };
}

function detectMaintenance(since) {
  let count = 0, last = since;
  const rows = db.prepare(`SELECT id,action,target,detail,created_at FROM audit_events WHERE (action='maintenance.end_failed' AND json_extract(detail,'$.first')=1 OR action='maintenance.ended' AND json_extract(detail,'$.afterProblem')=1) AND created_at>? ORDER BY created_at,id LIMIT 100`).all(since);
  for (const row of rows) {
    last = row.created_at;
    const failed = row.action === 'maintenance.end_failed', info = db.prepare('SELECT s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(row.target ?? '');
    if (!info) continue;
    count += emit({ type: failed ? 'maintenance.needs_you' : 'maintenance.recovered', ...(failed ? { code: JSON.parse(row.detail).code } : {}), key: `occ:maintenance:${row.id}`, at: row.created_at, siteId: info.site_id, serverId: info.server_id, timeZone: zoneFor(info.site_id), siteName: info.site, serverName: info.server });
  }
  return { count, at: last };
}

function detectReconnects(since) {
  let count = 0, last = since;
  const rows = db.prepare("SELECT a.id,a.target,a.created_at,t.name FROM audit_events a LEFT JOIN storage_targets t ON t.id=a.target WHERE a.action='storage.reconnect_needed' AND a.created_at>? ORDER BY a.created_at,a.id LIMIT 100").all(since);
  for (const row of rows) {
    last = row.created_at;
    if (!row.name) continue;
    count += emit({ type: 'storage.reconnect_needed', key: `occ:reconnect:${row.id}`, at: row.created_at, destinationName: row.name });
  }
  return { count, at: last };
}

function detectProtectionLost(since) {
  let count = 0, last = since;
  const rows = db.prepare("SELECT a.id,a.detail,a.created_at,t.name FROM audit_events a LEFT JOIN storage_targets t ON t.id=a.target WHERE a.action='storage.protection_lost' AND a.created_at>? ORDER BY a.created_at,a.id LIMIT 100").all(since);
  for (const row of rows) {
    last = row.created_at;
    if (!row.name) continue;
    let detail = {}; try { detail = JSON.parse(row.detail || '{}'); } catch {  }
    count += emit({ type: 'storage.protection_lost', code: detail.to === 'not-protected' ? 'not-protected' : 'unknown', key: `occ:protection:${row.id}`, at: row.created_at, destinationName: row.name });
  }
  return { count, at: last };
}
const STORAGE_ACTIONS = "'backup.damaged','storage_check.couldnt_run','storage.limit_unmet','storage.limit_pruned'";
function detectStorage(since) {
  let count = 0, last = since;
  const rows = db.prepare(`SELECT id,action,target,detail,created_at FROM audit_events WHERE action IN (${STORAGE_ACTIONS}) AND created_at>? ORDER BY created_at,id LIMIT 100`).all(since);
  for (const row of rows) {
    last = row.created_at;
    let detail = {}; try { detail = JSON.parse(row.detail || '{}'); } catch {  }
    if (row.action === 'storage.limit_pruned') { count += notify({ type: 'storage.limit_pruned', key: `occ:pruned:${row.id}`, at: row.created_at, destinationName: detail.targetName, count: detail.count }, { at: Date.parse(row.created_at) || Date.now() }) > 0 ? 1 : 0; continue; }
    if (row.action === 'storage.limit_unmet') { count += emit({ type: 'storage.limit_unmet', key: `occ:limit:${row.id}`, at: row.created_at, code: detail.reason, destinationName: detail.targetName }); continue; }
    if (row.action === 'storage_check.couldnt_run') { count += emit({ type: 'storage.check_couldnt_run', key: `occ:check:${detail.runId}:${detail.targetId}`, at: row.created_at, timeZone: selfBackupZone() || 'UTC', destinationName: detail.targetName }); continue; }
    const info = db.prepare('SELECT s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(detail.siteId ?? '');
    if (!info) continue;
    const chain = detail.code === 'chain_broken';
    if (!chain && db.prepare("SELECT 1 FROM audit_events WHERE action='backup.damaged' AND json_extract(detail,'$.runId')=? AND json_extract(detail,'$.siteId')=? AND json_extract(detail,'$.code')='chain_broken'").get(detail.runId ?? '', info.site_id)) continue;
    count += emit({ type: 'backup.damaged', key: `occ:${chain ? 'damaged-chain' : 'damaged'}:${detail.runId}:${info.site_id}`, at: row.created_at, code: detail.code, siteId: info.site_id, serverId: info.server_id, timeZone: zoneFor(info.site_id), siteName: info.site, serverName: info.server, destinationName: targetSummary(detail.targetId)?.name });
  }
  return { count, at: last };
}

function detectMissed(since) {
  let count = 0, last = since;
  const rows = db.prepare("SELECT id,action,target,detail,created_at FROM audit_events WHERE (action='backup.missed' OR (action='schedule.invalid' AND json_extract(detail,'$.reason') IN ('unknown_zone','invalid_schedule'))) AND created_at>? ORDER BY created_at,id LIMIT 100").all(since);
  const paused = new Set();
  for (const row of rows) {
    last = row.created_at;
    let detail = {}; try { detail = JSON.parse(row.detail || '{}'); } catch {  }
    const info = db.prepare('SELECT s.id AS site_id,s.name AS site,v.id AS server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(row.target ?? '');
    if (!info) continue;
    if (row.action === 'schedule.invalid') {
      if (paused.has(info.site_id)) continue;
      paused.add(info.site_id);
      count += emit({ type: 'backup.failed', code: detail.reason === 'unknown_zone' ? 'zone_unknown' : 'invalid_schedule', key: `occ:paused:${row.id}`, at: row.created_at, siteId: info.site_id, serverId: info.server_id, siteName: info.site, serverName: info.server });
      continue;
    }
    const due = typeof detail.scheduledFor === 'string' && !Number.isNaN(Date.parse(detail.scheduledFor)) ? detail.scheduledFor : row.created_at;
    count += emit({ type: 'backup.failed', code: 'missed', key: `occ:missed:${row.id}`, at: due, siteId: info.site_id, serverId: info.server_id, timeZone: zoneFor(info.site_id), siteName: info.site, serverName: info.server });
  }
  return { count, at: last };
}

export function detectUpdate() {
  if (!checksEnabled(db)) return 0;
  const row = db.prepare('SELECT latest_version FROM update_checks WHERE id=?').get(1);
  if (!row?.latest_version || !finalTag(row.latest_version)) return 0;
  const version = row.latest_version.replace(/^v/, '');
  try { if (compareSemver(version, packageVersion) <= 0) return 0; } catch { return 0; }
  if (read(UPDATE_NOTIFIED) === version) return 0;
  write(UPDATE_NOTIFIED, version);
  return emit({ type: 'update.available', key: `occ:update:${version}`, version });
}

export function detectDisk() {
  let count = 0;
  for (const server of db.prepare('SELECT id,name,capabilities FROM servers').all()) {
    let facts; try { facts = JSON.parse(server.capabilities ?? 'null'); } catch { facts = null; }
    const free = Number(facts?.freeBytes), total = Number(facts?.totalBytes);
    if (!Number.isFinite(free) || free < 0) continue;
    const usedPercent = total > 0 ? Math.min(100, (1 - free / total) * 100) : 0;
    if (free < DISK_FREE_BYTES || usedPercent > DISK_USED_PERCENT) count += emit({ type: 'server.disk_low', key: `server:${server.id}`, serverId: server.id, serverName: server.name, freeBytes: free, usedPercent });
  }
  return count;
}

export const probe = { connect: (host, port) => new Promise(resolve => { const socket = net.connect({ host, port, timeout: 5000 }); const done = ok => { socket.destroy(); resolve(ok); }; socket.once('connect', () => done(true)); socket.once('timeout', () => done(false)); socket.once('error', () => done(false)); }) };
const misses = new Map();
export async function detectUnreachable() {
  if (!enabledRules().some(rule => rule.events.includes('server.unreachable'))) return 0;
  let count = 0;
  for (const server of db.prepare('SELECT id,name,host,port FROM servers').all()) {
    if (await probe.connect(server.host, server.port)) { misses.delete(server.id); continue; }
    const seen = (misses.get(server.id) ?? 0) + 1; misses.set(server.id, seen);
    if (seen >= 2) count += emit({ type: 'server.unreachable', key: `server:${server.id}`, timeZone: selfBackupZone() || 'UTC', serverId: server.id, serverName: server.name });
  }
  return count;
}
export const resetProbeState = () => misses.clear();

const guard = (label, fn) => { try { return fn(); } catch (error) { console.error(`Alerts: ${label} skipped (${error.code ?? error.name})`); return 0; } };
export function tickAlerts() {
  guard('detect', detectJobsAndMoves); guard('update', detectUpdate); guard('disk', detectDisk); guard('certificates', () => detectCertificates()); guard('recovery time', () => detectRecoveryStale()); guard('locked apps', () => detectStillLocked());
  deliverDue().catch(error => console.error(`Alerts: delivery skipped (${error.code ?? error.name})`));
}
let nextProbe = 0, probing = false;
export function tickReachability(at = Date.now()) {
  if (probing || at < nextProbe) return;
  probing = true; nextProbe = at + 5 * 60_000;
  detectUnreachable().catch(error => console.error(`Alerts: reachability check skipped (${error.code ?? error.name})`)).finally(() => { probing = false; });
}
