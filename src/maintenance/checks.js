import { db, audit, transaction } from '../db.js';
import { transport, siteInfo, movingSite, editingSite } from '../engine.js';
import { currentPages } from './current-page.js';
import { maintenanceClock, iso, stateOf, ensureState, recordState, recordFailure, requestCheck, checkLater, failureCode, adoption, MAX_END_TRIES } from './state.js';

export const SYNC_LIMITS = Object.freeze({ apps: 100, bytes: 3 * 1024 * 1024, servers: 3, callMs: 60_000 });
const WORKING = "('running','recovery_required','move_running','edit_running','edit_waiting','maintenance_queued','maintenance_running')";
const working = siteId => Boolean(db.prepare(`SELECT 1 FROM jobs WHERE site_id=? AND status IN ${WORKING}`).get(siteId));
const kindOf = site => { try { return JSON.parse(site.config).kind ?? 'docker'; } catch { return 'docker'; } };
export const activeApps = () => db.prepare('SELECT * FROM sites WHERE id NOT IN (SELECT site_id FROM site_archives) ORDER BY created_at,id').all();
const chosen = siteIds => { const apps = activeApps(); return siteIds ? apps.filter(site => siteIds.includes(site.id)) : apps; };
const skipReason = site => kindOf(site) === 'static' ? 'static' : movingSite(site.id) ? 'moving' : editingSite(site.id) ? 'editing' : null;

export function requestChecks(siteIds, actor) {
  const apps = chosen(siteIds).filter(site => kindOf(site) !== 'static');
  transaction(() => { for (const { id } of apps) {
    requestCheck(id, actor);
    if (siteIds) db.prepare(`UPDATE maintenance_state SET end_tries=0,next_try_at=NULL WHERE site_id=? AND end_tries>=${MAX_END_TRIES}`).run(id);
  } });
  return { apps: apps.length };
}
export function requestPublish(siteIds, actor) {
  const at = iso(maintenanceClock.now()), counts = { apps: 0, skipped: 0 };
  transaction(() => {
    for (const site of chosen(siteIds)) {
      const reason = skipReason(site);
      ensureState(site.id);
      if (reason) { counts.skipped++; db.prepare('UPDATE maintenance_state SET publish_error=?,requested_at=?,requested_by=? WHERE site_id=?').run(reason, at, actor, site.id); continue; }
      counts.apps++;
      db.prepare("UPDATE maintenance_state SET request='publish',requested_at=?,requested_by=?,check_tries=0,next_check_at=NULL,publish_error=NULL WHERE site_id=?").run(at, actor, site.id);
    }
    audit(actor, 'maintenance.publish', null, counts);
  });
  return counts;
}

function waiting() {
  const nowMs = maintenanceClock.now();
  const rows = db.prepare(`SELECT m.*,s.server_id,(m.next_check_at IS NULL OR m.next_check_at<=? OR m.next_check_at>?) AS due FROM maintenance_state m JOIN sites s ON s.id=m.site_id WHERE m.request IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.site_id=m.site_id AND j.status='maintenance_running') ORDER BY m.requested_at,m.site_id`).all(iso(nowMs), iso(nowMs + 3600_000));
  const due = new Set(rows.filter(row => row.due).map(row => row.server_id));
  return rows.filter(row => {
    if (!due.has(row.server_id)) return false;
    const site = db.prepare('SELECT * FROM sites WHERE id=?').get(row.site_id), removed = db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(row.site_id);
    const reason = removed ? 'removed' : kindOf(site) === 'static' ? 'static' : row.request === 'publish' ? skipReason(site) : null;
    if (['removed', 'static'].includes(reason)) db.prepare('UPDATE maintenance_state SET until_answered=0,owner_hold=0 WHERE site_id=?').run(row.site_id);
    if (reason) db.prepare("UPDATE maintenance_state SET request=CASE until_answered WHEN 1 THEN 'check' END,publish_error=CASE request WHEN 'publish' THEN ? ELSE publish_error END WHERE site_id=?").run(reason, row.site_id);
    return !reason;
  });
}
const appRequest = (row, page) => {
  const { config } = siteInfo(row.site_id).site;
  return { id: row.site_id, config: { stagingRoot: config.stagingRoot, composeFiles: config.composeFiles, documentRoot: config.documentRoot, maintenance: { directory: config.maintenance.directory } }, ...(working(row.site_id) ? {} : adoption(row.site_id)), ...(page ? { page: page.sha256 } : {}) };
};
export function batches(rows, pages) {
  const list = [];
  let current = null;
  for (const row of rows) {
    const page = row.request === 'publish' ? pages.get(row.site_id) : null, app = appRequest(row, page), size = Buffer.byteLength(JSON.stringify(app)) + 1;
    const pageSize = page ? Math.ceil(page.html.length / 3) * 4 + 80 : 0, extra = () => size + (page && !(page.sha256 in current.pages) ? pageSize : 0);
    if (!current || current.apps.length >= SYNC_LIMITS.apps || current.bytes + extra() > SYNC_LIMITS.bytes) { current = { rows: [], apps: [], pages: {}, bytes: 200 }; list.push(current); }
    current.bytes += extra();
    current.rows.push(row); current.apps.push(app);
    if (page) current.pages[page.sha256] ??= page.html.toString('base64');
  }
  return list;
}

function recordAnswer(row, app, askedToAdopt) {
  transaction(() => {
    const siteId = row.site_id, current = stateOf(siteId);
    const busy = !current || db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId)?.server_id !== row.server_id || current.checked_at !== row.checked_at || db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND status='maintenance_running'").get(siteId);
    if (busy) return;
    if (app.code === 'busy') { if (current.check_error === 'unreachable') recordFailure(siteId, 'other'); checkLater(siteId); return; }
    const publishing = row.request === 'publish', readable = typeof app.on === 'boolean' && app.code !== 'unreadable';
    if (readable) recordState(siteId, app, askedToAdopt); else recordFailure(siteId, app.code ?? 'other');
    if (readable && !app.on && current.alerted_at) audit('worker', 'maintenance.ended', siteId, { limitMinutes: current.limit_minutes, afterProblem: true });
    if (readable && current.end_error === 'unreachable' && current.end_tries >= MAX_END_TRIES) db.prepare('UPDATE maintenance_state SET end_tries=0,next_try_at=NULL WHERE site_id=?').run(siteId);
    if (publishing && app.published === true) {
      db.prepare('UPDATE maintenance_state SET published_at=?,publish_error=NULL WHERE site_id=?').run(iso(maintenanceClock.now()), siteId);
      audit(row.requested_by ?? 'worker', 'maintenance.published', siteId);
    } else if (publishing && app.code) {
      db.prepare('UPDATE maintenance_state SET publish_error=? WHERE site_id=?').run(app.code, siteId);
      if (app.code !== 'not_set_up') audit(row.requested_by ?? 'worker', 'maintenance.publish_failed', siteId, { code: app.code });
    }
    if (current.requested_at !== row.requested_at) return;
    if (current.until_answered && (!readable || stateOf(siteId).adopt_from)) { db.prepare("UPDATE maintenance_state SET request='check' WHERE site_id=?").run(siteId); checkLater(siteId); return; }
    db.prepare('UPDATE maintenance_state SET request=NULL,until_answered=0,check_tries=0,next_check_at=NULL WHERE site_id=?').run(siteId);
  });
}
async function checkServer(serverId, rows, pages, active = maintenanceChecks.active) {
  const server = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);
  let failed = null;
  for (const batch of batches(rows, pages)) {
    if (!active()) return;
    let answer = null;
    if (!failed) {
      try { answer = await transport.remote(server, { operation: 'maintenance-sync', apps: batch.apps, pages: batch.pages }, () => {}, () => {}, { signal: AbortSignal.timeout(SYNC_LIMITS.callMs) }); }
      catch (error) { failed = failureCode(error); }
    }
    const found = new Map((Array.isArray(answer?.apps) ? answer.apps : []).filter(app => app && typeof app === 'object').map(app => [app.id, app]));
    for (const [index, row] of batch.rows.entries()) recordAnswer(row, found.get(row.site_id) ?? { code: failed ?? 'other' }, batch.apps[index].ownerHold === true);
    if (failed === 'other') failed = null;
  }
}

export async function checkNow(siteId) {
  const { server_id } = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId);
  await checkServer(server_id, [{ ...stateOf(siteId), server_id, request: 'check', requested_at: undefined }], new Map(), () => true);
}

export const maintenanceChecks = { active: () => false, servers: new Map(), get running() { return this.servers.size ? Promise.all([...this.servers.values()].map(item => item.done)) : null; } };
async function runChecks(serverId, rows) {
  const publishing = rows.filter(row => row.request === 'publish'), pages = await currentPages(publishing.map(row => row.site_id));
  const without = publishing.filter(row => !pages.has(row.site_id));
  for (const row of without) db.prepare("UPDATE maintenance_state SET request=NULL,publish_error='other' WHERE site_id=? AND requested_at IS ?").run(row.site_id, row.requested_at);
  await checkServer(serverId, rows.filter(row => !without.includes(row)), pages);
}
export function tickChecks() {
  const { active, servers } = maintenanceChecks;
  if (!active()) return null;
  const next = [...Map.groupBy(waiting(), row => row.server_id)].filter(([serverId]) => !servers.has(serverId)).map(([serverId, rows]) => ({ serverId, rows, away: rows.some(row => row.check_error === 'unreachable') }));
  for (const { serverId, rows, away } of next.sort((a, b) => a.away - b.away)) {
    if (servers.size >= SYNC_LIMITS.servers || away && [...servers.values()].filter(item => item.away).length >= SYNC_LIMITS.servers - 1) break;
    servers.set(serverId, { away, done: runChecks(serverId, rows).then(() => { servers.delete(serverId); tickChecks(); }).catch(error => { servers.delete(serverId); console.error(`Maintenance check failed: ${error.code ?? error.name}`); }) });
  }
  return maintenanceChecks.running;
}
