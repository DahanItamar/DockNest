import { db, id, transaction } from '../db.js';
import { deploymentHeld } from '../deployment-hold.js';
import { transport, jobRunners, claimHooks, claimJob, siteInfo, movingSite } from '../engine.js';
import { emit } from '../alerts/delivery.js';
import { hasForeignRuntime } from '../runtime.js';
import { nothingSent } from '../lost-connection.js';
import { CONTAINER, CONTAINER_ID, STATUSES, KEEP_DAYS, TRANSIENT, RETRYABLE, UNKNOWN, REASONS, reasonText, timing } from './limits.js';

export const healClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: timer => clearTimeout(timer) };
export const healTransport = { remote: (server, request) => transport.remote(server, request) };
const iso = ms => new Date(ms).toISOString();
const ACTOR = 'self-heal';
const audit = (actor, action, target, detail) => db.prepare('INSERT INTO audit_events VALUES (?,?,?,?,?,?)').run(id(), actor, action, target, JSON.stringify(detail), iso(healClock.now()));

export function settingsOf(siteId) {
  const row = db.prepare('SELECT * FROM self_heal_settings WHERE site_id=?').get(siteId);
  if (!row) return null;
  let watched = []; try { watched = JSON.parse(row.watched); } catch { watched = []; }
  return { ...row, watched: Array.isArray(watched) ? watched : [] };
}
const latestOf = (siteId, container) => db.prepare('SELECT *,rowid FROM self_heal_events WHERE site_id=? AND container=? ORDER BY at DESC,rowid DESC LIMIT 1').get(siteId, container) ?? null;
export const wantsRestart = row => Boolean(row) && (row.kind === 'unhealthy' || (row.kind === 'restart_failed' && row.reason !== 'interrupted') || row.kind === 'limit_reached' || (row.kind === 'skipped' && (TRANSIENT.has(row.reason) || RETRYABLE.has(row.reason))));
function record(event) {
  const row = { id: id(), at: iso(healClock.now()), reason: null, jobId: null, containerId: null, ...event };
  db.prepare('INSERT INTO self_heal_events(id,site_id,server_id,container,container_id,kind,reason,job_id,at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.siteId, row.serverId, row.container, row.containerId, row.kind, row.reason ? String(row.reason).slice(0, 300) : null, row.jobId, row.at);
  if (row.kind === 'unhealthy' || row.kind === 'recovered') db.prepare('UPDATE self_heal_settings SET last_event_at=? WHERE site_id=?').run(row.at, row.siteId);
  return row;
}
const restartsSince = (siteId, container, sinceMs) => db.prepare(`SELECT COUNT(*) AS n,MAX(at) AS last,MIN(at) AS first FROM self_heal_events WHERE site_id=? AND container=? AND at>? AND (kind IN ('restarted','restart_failed') OR (kind='skipped' AND reason IN (${[...RETRYABLE].map(() => '?').join(',')})))`).get(siteId, container, iso(sinceMs), ...RETRYABLE);
const knownRestart = (siteId, container, sinceMs) => Boolean(db.prepare(`SELECT 1 FROM self_heal_events WHERE site_id=? AND container=? AND at>? AND (kind='restarted' OR (kind='restart_failed' AND reason NOT IN (${UNKNOWN.map(() => '?').join(',')})))`).get(siteId, container, iso(sinceMs), ...UNKNOWN));
const auditUnknown = (siteId, container, job, reason) => audit(ACTOR, 'self_heal.unconfirmed', siteId, { container, job, reason });
const settleEnds = (siteId, nowMs) => { const last = db.prepare("SELECT MAX(finished_at) AS at FROM jobs WHERE site_id=? AND type NOT IN ('self-heal','restore-test','domain-check') AND finished_at IS NOT NULL").get(siteId)?.at; return last ? Date.parse(last) + timing.settleMs - nowMs : 0; };
const activeHealJob = (siteId, container) => db.prepare("SELECT id FROM jobs WHERE site_id=? AND type='self-heal' AND status IN ('heal_queued','heal_running') AND json_extract(details,'$.container')=?").get(siteId, container);
const siteNames = siteId => db.prepare('SELECT s.name AS site,s.server_id,v.name AS server FROM sites s JOIN servers v ON v.id=s.server_id WHERE s.id=?').get(siteId);
const zoneFor = siteId => { try { return db.prepare('SELECT timezone FROM policies WHERE site_id=?').get(siteId)?.timezone || 'UTC'; } catch { return 'UTC'; } };

function inMaintenance(siteId) {
  const row = db.prepare("SELECT detail FROM audit_events WHERE action='maintenance.set' AND target=? ORDER BY created_at DESC,rowid DESC LIMIT 1").get(siteId);
  try { return JSON.parse(row?.detail ?? '{}').enabled === true; } catch { return false; }
}
export function blockReason(siteId, nowMs = healClock.now(), ownJobId = null) {
  if (db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(siteId)) return 'removed';
  if (hasForeignRuntime(db.prepare('SELECT config FROM sites WHERE id=?').get(siteId)?.config)) return 'removed';
  if (deploymentHeld(db)) return 'deployment_hold';
  if (db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND id IS NOT ? AND status IN ('running','recovery_required','move_running','edit_running','edit_waiting','heal_running')").get(siteId, ownJobId)) return 'site_busy';
  if (db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND status IN ('queued','move_queued','edit_queued')").get(siteId)) return 'work_queued';
  if (db.prepare('SELECT 1 FROM site_edits WHERE site_id=? AND result IS NULL').get(siteId)) return 'site_busy';
  if (movingSite(siteId)) return 'moving';
  if (inMaintenance(siteId)) return 'maintenance';
  if (db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND type NOT IN ('self-heal','restore-test','domain-check') AND finished_at IS NOT NULL AND finished_at>?").get(siteId, iso(nowMs - timing.settleMs))) return 'settling';
  return null;
}

function alert(type, siteId, { at, jobId = null, code } = {}, key) {
  const names = siteNames(siteId);
  if (!names) return;
  try { emit({ type, key, at, jobId, code, siteId, serverId: names.server_id, siteName: names.site, serverName: names.server, timeZone: zoneFor(siteId) }); }
  catch (error) { console.error(`Self-heal alert could not be queued: ${error.code ?? error.name}`); }
}
export function gaveUp(siteId, container, reason, nowMs = healClock.now()) {
  const settings = settingsOf(siteId), since = iso(nowMs - (settings?.window_minutes ?? 60) * 60_000);
  if (db.prepare("SELECT 1 FROM audit_events WHERE action='self_heal.gave_up' AND target=? AND json_extract(detail,'$.container')=? AND created_at>?").get(siteId, container, since)) return false;
  audit(ACTOR, 'self_heal.gave_up', siteId, { container, reason });
  alert('self_heal.gave_up', siteId, { at: iso(nowMs), code: reason }, `occ:self-heal:${siteId}:${container}:gave-up:${nowMs}`);
  return true;
}

export function recordHealth({ siteId, serverId, container, status, id: containerId }) {
  if (healRunner.halted) return null;
  if (!CONTAINER.test(container) || !STATUSES.includes(status) || !CONTAINER_ID.test(containerId)) return null;
  const settings = settingsOf(siteId);
  if (!settings?.enabled || !settings.watched.some(entry => entry.name === container)) return null;
  const latest = latestOf(siteId, container);
  if (status === 'unhealthy') {
    if (wantsRestart(latest)) return null;
    const row = record({ siteId, serverId, container, containerId, kind: 'unhealthy' });
    tickSite(siteId);
    return row;
  }
  if (status === 'healthy' && latest && latest.kind !== 'recovered') return record({ siteId, serverId, container, containerId, kind: 'recovered' });
  return null;
}

export const healRunner = { active: () => false, running: null, halted: false, serverConnected: () => true };
export function haltSelfHeal() { healRunner.halted = true; cancelRechecks(); }
export const armedRechecks = () => rechecks.size;
export function healNow() {
  if (healRunner.running || !healRunner.active()) return healRunner.running;
  healRunner.running = (async () => {
    try {
      for (let count = 0; count < 50 && healRunner.active(); count++) {
        const job = claimJob({ healOnly: true });
        if (!job) break;
        await executeHealJob(job);
      }
    } catch (error) { console.error(`Self-heal restart step failed: ${error.code ?? error.name}`); }
    finally { healRunner.running = null; }
  })();
  return healRunner.running;
}
const rechecks = new Map();
function recheckAt(siteId, ms) {
  if (rechecks.has(siteId) || !healRunner.active() || healRunner.halted) return;
  rechecks.set(siteId, healClock.setTimeout(() => { rechecks.delete(siteId); if (!healRunner.active() || healRunner.halted) return; try { tickSite(siteId); } catch (error) { console.error(`Self-heal re-check failed: ${error.code ?? error.name}`); } }, Math.max(1000, ms)));
}
export function cancelRechecks() { for (const timer of rechecks.values()) healClock.clearTimeout(timer); rechecks.clear(); }

export function tickSelfHeal(nowMs = healClock.now()) {
  for (const { site_id: siteId } of db.prepare('SELECT site_id FROM self_heal_settings WHERE enabled=1 AND site_id NOT IN (SELECT site_id FROM site_archives)').all()) {
    try { tickSite(siteId, nowMs); } catch (error) { console.error(`Self-heal tick failed for an app: ${error.code ?? error.name}`); }
  }
}
function tickSite(siteId, nowMs = healClock.now()) {
  if (healRunner.halted) return;
  const settings = settingsOf(siteId);
  if (!settings?.enabled) return;
  const serverId = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId)?.server_id;
  if (!serverId) return;
  const open = db.prepare("SELECT * FROM (SELECT e.*,ROW_NUMBER() OVER (PARTITION BY container ORDER BY at DESC,rowid DESC) AS n FROM self_heal_events e WHERE site_id=?) WHERE n=1 AND kind IN ('unhealthy','skipped','restart_failed','limit_reached')").all(siteId).filter(wantsRestart);
  let queued = false;
  for (const row of open) {
    const entry = settings.watched.find(item => item.name === row.container);
    if (!entry || activeHealJob(siteId, row.container)) continue;
    if (['unreachable', 'unconfirmed'].includes(row.reason) && !healRunner.serverConnected(serverId)) continue;
    transaction(() => {
      const latest = latestOf(siteId, row.container);
      if (!wantsRestart(latest) || latest.id !== row.id) return;
      const block = blockReason(siteId, nowMs);
      if (block) {
        if (latest.kind === 'unhealthy') record({ siteId, serverId, container: row.container, containerId: row.container_id, kind: 'skipped', reason: block });
        if (block === 'settling') recheckAt(siteId, settleEnds(siteId, nowMs) + 50);
        return;
      }
      const windowMs = settings.window_minutes * 60_000, restarts = restartsSince(siteId, row.container, nowMs - windowMs);
      if (restarts.n >= settings.max_restarts) {
        if (latest.kind !== 'limit_reached') { record({ siteId, serverId, container: row.container, containerId: row.container_id, kind: 'limit_reached', reason: 'limit' }); gaveUp(siteId, row.container, 'limit', nowMs); }
        recheckAt(siteId, Date.parse(restarts.first) + windowMs - nowMs + 50);
        return;
      }
      if (restarts.last && nowMs - Date.parse(restarts.last) < timing.minGapMs) { recheckAt(siteId, Date.parse(restarts.last) + timing.minGapMs - nowMs + 50); return; }
      if (!row.container_id) return;
      const jobId = id();
      db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'self-heal','heal_queued','queued',?,?)")
        .run(jobId, siteId, iso(nowMs), JSON.stringify({ container: row.container, containerId: row.container_id, project: entry.project ?? null, service: entry.service ?? null, eventId: row.id }));
      queued = true;
    });
  }
  if (queued) healNow();
}

export function healClaimCheck(job, nowMs = healClock.now()) {
  let details = {}; try { details = JSON.parse(job.details || '{}'); } catch { return 'unavailable'; }
  const settings = settingsOf(job.site_id);
  if (!settings?.enabled || !settings.watched.some(entry => entry.name === details.container)) return 'disabled';
  const block = blockReason(job.site_id, nowMs, job.id);
  if (block) return block;
  const latest = latestOf(job.site_id, details.container);
  if (latest && latest.kind === 'recovered') return 'not_unhealthy';
  return null;
}
export function skipHealJob(job, reason) {
  let details = {}; try { details = JSON.parse(job.details || '{}'); } catch { details = {}; }
  if (db.prepare("UPDATE jobs SET status='completed',stage='skipped',finished_at=?,details=? WHERE id=? AND status='heal_queued'").run(iso(healClock.now()), JSON.stringify({ ...details, outcome: 'skipped', reason }), job.id).changes !== 1) return;
  const serverId = db.prepare('SELECT server_id FROM sites WHERE id=?').get(job.site_id)?.server_id ?? '';
  if (typeof details.container === 'string' && CONTAINER.test(details.container)) record({ siteId: job.site_id, serverId, container: details.container, containerId: CONTAINER_ID.test(details.containerId ?? '') ? details.containerId : null, kind: 'skipped', reason, jobId: job.id });
}
claimHooks.heal = { check: job => healClaimCheck(job), skip: skipHealJob };

function finishHeal(jobId, status, stage, details, error = null) {
  return db.prepare('UPDATE jobs SET status=?,stage=?,finished_at=?,details=?,error=? WHERE id=? AND status=\'heal_running\'').run(status, stage, iso(healClock.now()), JSON.stringify(details), error, jobId).changes === 1;
}
const RESULT_CODES = new Set(['busy', 'maintenance', 'cleanup', 'missing', 'labels', 'recreated', 'not_running', 'not_unhealthy', 'timeout', 'exit_1', 'exit_125', 'exit_126', 'exit_127', 'exit_137', 'exit_other']);
jobRunners['self-heal'] = executeHealJob;
export async function executeHealJob(job) {
  let details = {}; try { details = JSON.parse(job.details || '{}'); } catch { details = {}; }
  const { container, containerId } = details;
  let site, server;
  try { ({ site, server } = siteInfo(job.site_id)); } catch { finishHeal(job.id, 'failed', 'failed', { ...details, outcome: 'skipped', reason: 'removed' }, REASONS.removed); return; }
  if (hasForeignRuntime(site.config)) { finishHeal(job.id, 'failed', 'failed', { ...details, outcome: 'skipped', reason: 'removed' }, REASONS.removed); return; }
  const base = { siteId: site.id, serverId: server.id, container, containerId, jobId: job.id };
  let result = null;
  try {
    if (!CONTAINER.test(container ?? '') || !CONTAINER_ID.test(containerId ?? '')) throw Object.assign(new Error('invalid'), { invalid: true });
    result = await healTransport.remote(server, { operation: 'self-heal-restart', siteKey: site.id, name: container, project: details.project ?? null, service: details.service ?? null, containerId, maintenanceDirectory: site.config.maintenance?.directory ?? null });
  } catch (error) {
    const reason = error.invalid ? 'unavailable' : nothingSent(error) ? 'unreachable' : error.remoteReported ? 'not_started' : 'unconfirmed', unconfirmed = reason === 'unconfirmed';
    transaction(() => {
      if (!finishHeal(job.id, 'failed', 'failed', { ...details, outcome: unconfirmed ? 'failed' : 'skipped', reason }, REASONS[reason])) return;
      record({ ...base, kind: unconfirmed ? 'restart_failed' : 'skipped', reason });
      if (unconfirmed) auditUnknown(site.id, container, job.id, reason);
    });
    return;
  }
  const nowMs = healClock.now(), outcome = result?.outcome, code = RESULT_CODES.has(result?.code) ? result.code : 'exit_other';
  transaction(() => {
    if (outcome === 'restarted' || outcome === 'failed') {
      const settings = settingsOf(site.id), first = !knownRestart(site.id, container, nowMs - (settings?.window_minutes ?? 60) * 60_000);
      const failed = outcome === 'failed';
      if (!finishHeal(job.id, failed ? 'failed' : 'completed', failed ? 'failed' : 'completed', { ...details, outcome, ...(failed ? { reason: code } : {}) }, failed ? reasonText(code) : null)) return;
      const row = record({ ...base, kind: failed ? 'restart_failed' : 'restarted', reason: failed ? code : null });
      audit(ACTOR, 'self_heal.restarted', site.id, { container, job: job.id, firstInWindow: first, ...(failed ? { failed: true, reason: code } : {}) });
      if (first) alert('self_heal.restarted', site.id, { at: row.at, jobId: job.id, code: failed ? 'failed' : undefined }, `occ:self-heal:${row.id}`);
      return;
    }
    const SERVER_SIDE = { busy: 'locked', maintenance: 'maintenance_flag' };
    const reason = outcome === 'refused' && RESULT_CODES.has(result?.code) ? SERVER_SIDE[result.code] ?? result.code : 'unavailable';
    if (!finishHeal(job.id, 'completed', 'skipped', { ...details, outcome: 'skipped', reason })) return;
    record({ ...base, kind: 'skipped', reason });
    if (reason === 'recreated') gaveUp(site.id, container, 'recreated', nowMs);
  });
}

export function recoverInterruptedHeals() {
  for (const job of db.prepare("SELECT * FROM jobs WHERE status='heal_running'").all()) {
    let details = {}; try { details = JSON.parse(job.details || '{}'); } catch { details = {}; }
    transaction(() => {
      if (db.prepare("UPDATE jobs SET status='failed',stage='failed',finished_at=?,error=? WHERE id=? AND status='heal_running'").run(iso(healClock.now()), REASONS.interrupted, job.id).changes !== 1) return;
      const serverId = db.prepare('SELECT server_id FROM sites WHERE id=?').get(job.site_id)?.server_id ?? '';
      if (CONTAINER.test(details.container ?? '')) record({ siteId: job.site_id, serverId, container: details.container, containerId: CONTAINER_ID.test(details.containerId ?? '') ? details.containerId : null, kind: 'restart_failed', reason: 'interrupted', jobId: job.id });
      auditUnknown(job.site_id, details.container ?? null, job.id, 'interrupted');
    });
  }
}
export function purgeSelfHealEvents(nowMs = healClock.now()) {
  return db.prepare('DELETE FROM self_heal_events WHERE at<?').run(iso(nowMs - KEEP_DAYS * 86_400_000 - 60_000)).changes;
}
