import { db, id, audit, transaction } from '../db.js';
import { transport, siteInfo, movingSite, editingSite } from '../engine.js';
import { currentPage } from './current-page.js';
import { requireNoDeploymentHold, deploymentHeld } from '../deployment-hold.js';
import { CLAIMABLE_MAINTENANCE_SQL } from '../job-claim.js';
import { END_TRIES_MINUTES, MAX_END_TRIES, QUIET_BUSY_TRIES, MAINTENANCE_ACTIVE, maintenanceClock, iso, stateOf, ensureState, requestCheck, recordState, recordFailure, setLimit, startTurningOn, undoTurningOn, canOpenAnyway, failureCode } from './state.js';

const CALL_MS = 240_000, JOBS_AT_ONCE = 3, HOUR_MS = 3600_000;
const conflict = message => Object.assign(new Error(message), { status: 409 });
export const REFUSED = Object.freeze({
  static: 'Static backups keep the website online and do not use Docker maintenance controls.',
  removed: 'This app was removed from active apps.',
  setUp: 'Set up the maintenance page first.',
  moving: 'This app is being moved. Try again when the move ends.',
  editing: 'This app is being changed. Try again when the change ends.',
  running: 'A job of this app is running. Try again when it ends.',
  attention: 'A job of this app needs attention first. See Jobs.',
  on: 'Maintenance is already on.',
  off: 'Maintenance is not on.',
  anyway: 'Turn maintenance off first. You can open the app anyway only after that failed on its checks.',
});
const OUTCOMES = Object.freeze({
  on: {
    not_set_up: 'The maintenance page is not set up for this app, so maintenance was not turned on.',
    public_check: 'The maintenance page did not show at the public address, so maintenance was not turned on.',
    health_behind_page: "The app's health address shows the maintenance page itself, so DockNest could never turn it off. Change the health address in the app's settings.",
    probe_policy: "DockNest may not check the public address of this app, so maintenance was not turned on. Change the public maintenance address in the app's settings.",
    publish_failed: 'The page could not be saved on the server, so maintenance was not turned on.',
    disk_full: "The server's disk is full, so maintenance was not turned on.",
    busy: 'Another DockNest task is working on this app. Try again in a minute.',
    unreachable: 'The server did not answer. The status is unknown.',
    interrupted: 'DockNest restarted during this step. The status is being checked.',
    other: 'Maintenance could not be turned on.',
  },
  off: {
    unhealthy: 'The app did not pass its health check. The maintenance page stays up.',
    public_check: 'The app did not answer at its public address. The maintenance page stays up.',
    busy: 'Another DockNest task is working on this app. Try again in a minute.',
    unreachable: 'The server did not answer. The status is unknown.',
    interrupted: 'DockNest restarted during this step. The status is being checked.',
    other: 'Maintenance could not be turned off. The maintenance page stays up.',
  },
});
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
function notRunning(stopped) {
  const names = (Array.isArray(stopped) ? stopped : []).filter(name => typeof name === 'string' && CONTAINER_NAME.test(name)).slice(0, 5);
  return names.length ? `DockNest did not find ${names.length === 1 ? 'container' : 'containers'} ${names.join(', ')} running. The maintenance page stays up.` : null;
}
const outcome = ({ action, openAnyway }, code, stopped) => { const texts = OUTCOMES[action === 'on' ? 'on' : 'off']; return ((code === 'unhealthy' && notRunning(stopped)) || (texts[code] ?? texts.other)) + (openAnyway ? ' You can try to turn maintenance off normally again.' : ''); };
const RUNNING = "('running','move_running','edit_running','edit_waiting','heal_running','maintenance_running')";
const detailsOf = job => { try { return JSON.parse(job.details || '{}') ?? {}; } catch { return {}; } };
const hasJob = (siteId, statuses) => Boolean(db.prepare(`SELECT 1 FROM jobs WHERE site_id=? AND status IN ${statuses}`).get(siteId));

function insertJob(siteId, action, details) {
  db.prepare(`UPDATE jobs SET status='completed',stage='skipped',finished_at=? WHERE site_id=? AND status='maintenance_queued'`).run(iso(maintenanceClock.now()), siteId);
  const jobId = id();
  db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'maintenance','maintenance_queued','queued',?,?)").run(jobId, siteId, iso(maintenanceClock.now()), JSON.stringify({ action, ...details }));
  return jobId;
}
export function refuseBusyApp(siteId) {
  if (db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(siteId)) throw conflict(REFUSED.removed);
  if (movingSite(siteId)) throw conflict(REFUSED.moving);
  if (editingSite(siteId)) throw conflict(REFUSED.editing);
}
export function enqueueMaintenance(siteId, { enabled, limitMinutes = null, publishFirst = false, openAnyway = false }, actor) {
  if (siteInfo(siteId).site.config.kind === 'static') throw Object.assign(new Error(REFUSED.static), { status: 400 });
  let stale = false;
  try {
    return transaction(() => {
      requireNoDeploymentHold(db);
      refuseBusyApp(siteId);
      if (hasJob(siteId, RUNNING)) throw conflict(REFUSED.running);
      const row = ensureState(siteId);
      if (enabled) {
        if (hasJob(siteId, "('recovery_required')")) throw conflict(REFUSED.attention);
        if (!row.check_error && row.is_on === 1 && row.holder === 'manual') { stale = true; throw conflict(REFUSED.on); }
        if (!row.check_error && row.ready === 0) { stale = true; throw conflict(REFUSED.setUp); }
      }
      if (openAnyway && !canOpenAnyway(siteId)) throw conflict(REFUSED.anyway);
      return { id: insertJob(siteId, enabled ? 'on' : 'off', enabled ? { limitMinutes, publishFirst, actor } : { ...(openAnyway ? { openAnyway } : {}), actor }) };
    });
  } catch (error) { if (stale) requestCheck(siteId, actor); throw error; }
}
export function changeLimit(siteId, limitMinutes, actor) {
  transaction(() => {
    refuseBusyApp(siteId);
    if (hasJob(siteId, "('maintenance_running')")) throw conflict(REFUSED.running);
    const row = stateOf(siteId);
    if (row?.is_on !== 1 || row.holder !== 'manual') throw conflict(REFUSED.off);
    db.prepare("UPDATE jobs SET status='completed',stage='skipped',finished_at=? WHERE site_id=? AND status='maintenance_queued' AND json_extract(details,'$.action')='end'").run(iso(maintenanceClock.now()), siteId);
    setLimit(siteId, limitMinutes);
    audit(actor, 'maintenance.limit', siteId, { limitMinutes });
  });
  return stateOf(siteId);
}

function alertUnconfirmedLimits(nowMs) {
  for (const row of db.prepare("SELECT * FROM maintenance_state WHERE limit_minutes IS NOT NULL AND limit_from IS NOT NULL AND ends_at IS NULL AND alerted_at IS NULL AND check_tries>=3").all()) {
    const dueMs = Date.parse(row.limit_from) + row.limit_minutes * 60_000;
    if (nowMs < dueMs || Date.parse(row.tried_at) < dueMs || db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(row.site_id)) continue;
    transaction(() => {
      db.prepare('UPDATE maintenance_state SET alerted_at=? WHERE site_id=?').run(iso(nowMs), row.site_id);
      audit('worker', 'maintenance.end_failed', row.site_id, { code: 'unconfirmed', first: true });
    });
  }
}
function keepClocksHonest(nowMs) {
  for (const row of db.prepare('SELECT * FROM maintenance_state WHERE ends_at IS NOT NULL AND limit_minutes IS NOT NULL').all()) {
    const limitMs = row.limit_minutes * 60_000;
    if (Date.parse(row.ends_at) > nowMs + limitMs) db.prepare('UPDATE maintenance_state SET ends_at=?,on_since=MIN(on_since,?) WHERE site_id=?').run(iso(nowMs + limitMs), iso(nowMs), row.site_id);
    if (row.next_try_at && Date.parse(row.next_try_at) > nowMs + HOUR_MS) db.prepare('UPDATE maintenance_state SET next_try_at=NULL WHERE site_id=?').run(row.site_id);
  }
}
export function queueDueEnds(nowMs = maintenanceClock.now()) {
  if (deploymentHeld(db)) return 0;
  keepClocksHonest(nowMs);
  alertUnconfirmedLimits(nowMs);
  let queued = 0;
  const due = db.prepare(`SELECT m.site_id FROM maintenance_state m WHERE m.ends_at<=? AND m.is_on=1 AND m.holder='manual' AND m.end_tries<${MAX_END_TRIES} AND (m.next_try_at IS NULL OR m.next_try_at<=?)
    AND m.site_id NOT IN (SELECT site_id FROM site_archives) AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.site_id=m.site_id AND (j.status IN ${MAINTENANCE_ACTIVE} OR j.status='recovery_required')) ORDER BY m.ends_at`).all(iso(nowMs), iso(nowMs));
  for (const { site_id: siteId } of due) {
    if (movingSite(siteId) || editingSite(siteId)) continue;
    transaction(() => { if (!hasJob(siteId, MAINTENANCE_ACTIVE)) { insertJob(siteId, 'end', { actor: 'worker' }); queued++; } });
  }
  return queued;
}

export function claimMaintenance() {
  return transaction(() => {
    const job = db.prepare(CLAIMABLE_MAINTENANCE_SQL).get();
    if (!job) return null;
    const action = detailsOf(job).action;
    db.prepare("UPDATE jobs SET status='maintenance_running',stage=?,started_at=? WHERE id=?").run(action === 'on' ? 'turning_on' : 'turning_off', iso(maintenanceClock.now()), job.id);
    return job;
  });
}
const finish = (job, status, stage, error = null, code = null) => db.prepare("UPDATE jobs SET status=?,stage=?,finished_at=?,error=?,details=? WHERE id=? AND status='maintenance_running'").run(status, stage, iso(maintenanceClock.now()), error, JSON.stringify({ ...detailsOf(job), ...(code ? { code } : {}) }), job.id).changes === 1;
const dueSeconds = row => Math.max(0, Math.round((Date.parse(row.ends_at) - Date.parse(row.on_since ?? row.ends_at)) / 1000));

export async function executeMaintenance(job) {
  const details = detailsOf(job), { action } = details, siteId = job.site_id;
  let result = null, code = null, row = ensureState(siteId), published = null;
  if (action === 'end' && !(row.ends_at && row.ends_at <= iso(maintenanceClock.now()))) { finish(job, 'completed', 'skipped'); return; }
  try {
    const { site, server } = siteInfo(siteId), request = { operation: 'maintenance', siteKey: siteId, config: site.config, enabled: action === 'on' };
    if (action === 'on') {
      if (details.publishFirst) {
        published = await currentPage(siteId);
        if (!published) { finish(job, 'failed', 'failed', outcome(details, 'publish_failed'), 'publish_failed'); return; }
        Object.assign(request, { page: published.html.toString('base64'), pageSha256: published.sha256 });
      }
      startTurningOn(siteId, details.limitMinutes ?? null);
    }
    if (action === 'end') Object.assign(request, { dueSeconds: dueSeconds(row), ...(row.end_error === 'not_due' ? { ignoreAge: true } : {}) });
    if (action === 'off' && details.openAnyway) request.openAnyway = true;
    result = await transport.remote(server, request, () => {}, () => {}, { signal: AbortSignal.timeout(CALL_MS) });
    code = typeof result?.code === 'string' ? result.code : null;
    if (!code && (result?.on === true) !== (action === 'on')) code = 'other';
  } catch (error) { code = failureCode(error); }
  transaction(() => {
    if (!hasOwnJob(job.id)) return;
    const lost = typeof result?.on !== 'boolean', busy = !lost && code === 'busy';
    if (lost) recordFailure(siteId, code);
    if (lost || busy) requestCheck(siteId); else recordState(siteId, result);
    if (action === 'on' && code && (busy || (lost ? !details.limitMinutes && row.is_on === 1 && row.holder === 'manual' : stateOf(siteId).is_on === 1))) undoTurningOn(row);
    if (action === 'end') return finishEnd(job, row, result, code);
    if (code) {
      finish(job, 'failed', 'failed', outcome(details, code, result?.stopped), code);
      return;
    }
    if (published) db.prepare('UPDATE maintenance_state SET published_at=?,publish_error=NULL WHERE site_id=?').run(iso(maintenanceClock.now()), siteId);
    finish(job, 'completed', 'completed');
    audit(details.actor ?? 'worker', 'maintenance.set', siteId, action === 'on' ? { enabled: true, limitMinutes: details.limitMinutes ?? null } : { enabled: false });
    if (details.openAnyway) audit(details.actor ?? 'worker', 'maintenance.opened_anyway', siteId);
  });
}
const hasOwnJob = jobId => Boolean(db.prepare("SELECT 1 FROM jobs WHERE id=? AND status='maintenance_running'").get(jobId));

function finishEnd(job, before, result, code) {
  const siteId = job.site_id, nowMs = maintenanceClock.now();
  if (!code) {
    finish(job, 'completed', 'completed');
    audit('worker', 'maintenance.set', siteId, { enabled: false });
    audit('worker', 'maintenance.ended', siteId, { limitMinutes: before.limit_minutes, ...(before.alerted_at ? { afterProblem: true } : {}) });
    return;
  }
  if (code === 'not_manual') { finish(job, 'completed', 'skipped', null, code); return; }
  if (code === 'not_due') {
    const onForMs = Math.max(0, Number(result.onForSeconds) || 0) * 1000, leftMs = Math.max(0, dueSeconds(before) * 1000 - onForMs);
    db.prepare("UPDATE maintenance_state SET ends_at=?,on_since=?,end_error='not_due' WHERE site_id=?").run(iso(nowMs + leftMs), iso(nowMs - onForMs), siteId);
    finish(job, 'completed', 'skipped', null, code);
    return;
  }
  if (code === 'busy' && before.busy_tries < QUIET_BUSY_TRIES) {
    db.prepare('UPDATE maintenance_state SET busy_tries=busy_tries+1,next_try_at=? WHERE site_id=?').run(iso(nowMs + 60_000), siteId);
    finish(job, 'completed', 'skipped', null, code);
    return;
  }
  const reason = ['unhealthy', 'unreachable', 'public_check'].includes(code) ? code : 'other', tries = before.end_tries + 1, wait = END_TRIES_MINUTES[tries - 1];
  db.prepare('UPDATE maintenance_state SET end_tries=?,busy_tries=0,next_try_at=?,end_error=?,alerted_at=COALESCE(alerted_at,?) WHERE site_id=?').run(tries, wait ? iso(nowMs + wait * 60_000) : null, reason, iso(nowMs), siteId);
  finish(job, 'failed', 'failed', outcome({ action: 'end' }, code, result?.stopped), reason);
  audit('worker', 'maintenance.end_failed', siteId, { code: reason, try: tries, ...(before.alerted_at ? {} : { first: true }) });
}

export function recoverInterruptedMaintenance() {
  for (const job of db.prepare("SELECT * FROM jobs WHERE status='maintenance_running'").all()) if (!maintenanceRunner.running.has(job.id)) transaction(() => {
    if (finish(job, 'failed', 'failed', outcome(detailsOf(job), 'interrupted'), 'interrupted')) requestCheck(job.site_id);
  });
}

export const maintenanceRunner = { active: () => false, running: new Map() };
export function runMaintenanceJobs() {
  if (!maintenanceRunner.active()) return;
  recoverInterruptedMaintenance();
  while (maintenanceRunner.running.size < JOBS_AT_ONCE && maintenanceRunner.active()) {
    const job = claimMaintenance();
    if (!job) break;
    maintenanceRunner.running.set(job.id, executeMaintenance(job).catch(error => console.error(`Maintenance step failed: ${error.code ?? error.name}`)).finally(() => { maintenanceRunner.running.delete(job.id); }));
  }
}
