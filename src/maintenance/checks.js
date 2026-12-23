import { db, audit, transaction } from '../db.js';
import { transport, siteInfo, movingSite, editingSite } from '../engine.js';
import { currentPages } from './current-page.js';
import { maintenanceClock, iso, stateOf, ensureState, recordState, recordFailure, requestCheck, failureCode, ownerHold, MAX_END_TRIES } from './state.js';

export const SYNC_LIMITS = Object.freeze({ apps: 100, bytes: 3 * 1024 * 1024, servers: 3, callMs: 60_000, againMs: 30_000 });
const WORKING = "('running','move_running','edit_running','edit_waiting','maintenance_queued','maintenance_running')";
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
      db.prepare("UPDATE maintenance_state SET request='publish',requested_at=?,requested_by=?,tried_at=NULL,publish_error=NULL WHERE site_id=?").run(at, actor, site.id);
    }
    audit(actor, 'maintenance.publish', null, counts);
  });
  return counts;
}

function waiting() {
  const nowMs = maintenanceClock.now(), again = iso(nowMs - SYNC_LIMITS.againMs);
  const rows = db.prepare(`SELECT m.*,s.server_id FROM maintenance_state m JOIN sites s ON s.id=m.site_id WHERE m.request IS NOT NULL AND (m.tried_at IS NULL OR m.tried_at<=? OR m.tried_at>?)
    AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.site_id=m.site_id AND j.status='maintenance_running') ORDER BY m.requested_at,m.site_id`).all(again, iso(nowMs));
  return rows.filter(row => {
    const site = db.prepare('SELECT * FROM sites WHERE id=?').get(row.site_id), removed = db.prepare('SELECT 1 FROM site_archives WHERE site_id=?').get(row.site_id);
    const reason = removed ? 'removed' : kindOf(site) === 'static' ? 'static' : row.request === 'publish' ? skipReason(site) : null;
    if (reason) db.prepare("UPDATE maintenance_state SET request=NULL,publish_error=CASE request WHEN 'publish' THEN ? ELSE publish_error END WHERE site_id=?").run(reason, row.site_id);
    return !reason;
  });
}
const appRequest = (row, page) => {
  const { config } = siteInfo(row.site_id).site;
  return { id: row.site_id, config: { stagingRoot: config.stagingRoot, composeFiles: config.composeFiles, documentRoot: config.documentRoot, maintenance: { directory: config.maintenance.directory } }, ...(ownerHold(row.site_id) && !working(row.site_id) ? { ownerHold: true } : {}), ...(page ? { page: page.sha256 } : {}) };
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

function recordAnswer(row, app) {
  transaction(() => {
    const siteId = row.site_id, current = stateOf(siteId);
    const busy = !current || db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId)?.server_id !== row.server_id || current.checked_at !== row.checked_at || db.prepare("SELECT 1 FROM jobs WHERE site_id=? AND status='maintenance_running'").get(siteId);
    if (busy) return;
    const publishing = row.request === 'publish', readable = typeof app.on === 'boolean' && app.code !== 'unreadable';
    if (readable) recordState(siteId, app); else recordFailure(siteId, app.code ?? 'other');
    if (publishing && app.published === true) {
      db.prepare('UPDATE maintenance_state SET published_at=?,publish_error=NULL WHERE site_id=?').run(iso(maintenanceClock.now()), siteId);
      audit(row.requested_by ?? 'worker', 'maintenance.published', siteId);
    } else if (publishing && app.code) {
      db.prepare('UPDATE maintenance_state SET publish_error=? WHERE site_id=?').run(app.code, siteId);
      if (app.code !== 'not_set_up') audit(row.requested_by ?? 'worker', 'maintenance.publish_failed', siteId, { code: app.code });
    }
    db.prepare('UPDATE maintenance_state SET request=NULL WHERE site_id=? AND requested_at IS ?').run(siteId, row.requested_at);
  });
}
async function checkServer(serverId, rows, pages) {
  const server = db.prepare('SELECT * FROM servers WHERE id=?').get(serverId);
  let failed = null;
  for (const batch of batches(rows, pages)) {
    if (!maintenanceChecks.active()) return;
    let answer = null;
    if (!failed) {
      try { answer = await transport.remote(server, { operation: 'maintenance-sync', apps: batch.apps, pages: batch.pages }, () => {}, () => {}, { signal: AbortSignal.timeout(SYNC_LIMITS.callMs) }); }
      catch (error) { failed = failureCode(error); }
    }
    const found = new Map((Array.isArray(answer?.apps) ? answer.apps : []).filter(app => app && typeof app === 'object').map(app => [app.id, app]));
    for (const row of batch.rows) recordAnswer(row, found.get(row.site_id) ?? { code: failed ?? 'other' });
    if (failed === 'other') failed = null;
  }
}

export const maintenanceChecks = { active: () => false, running: null };
async function runChecks(rows) {
  const publishing = rows.filter(row => row.request === 'publish'), pages = await currentPages(publishing.map(row => row.site_id));
  const without = publishing.filter(row => !pages.has(row.site_id));
  for (const row of without) db.prepare("UPDATE maintenance_state SET request=NULL,publish_error='other' WHERE site_id=? AND requested_at IS ?").run(row.site_id, row.requested_at);
  rows = rows.filter(row => !without.includes(row));
  const servers = [...Map.groupBy(rows, row => row.server_id)];
  await Promise.all(Array.from({ length: Math.min(SYNC_LIMITS.servers, servers.length) }, async () => {
    for (let next = servers.shift(); next; next = servers.shift()) await checkServer(...next, pages);
  }));
}
export function tickChecks() {
  if (maintenanceChecks.running || !maintenanceChecks.active()) return maintenanceChecks.running;
  const rows = waiting();
  if (!rows.length) return null;
  maintenanceChecks.running = runChecks(rows).catch(error => console.error(`Maintenance check failed: ${error.code ?? error.name}`)).finally(() => { maintenanceChecks.running = null; });
  return maintenanceChecks.running;
}
