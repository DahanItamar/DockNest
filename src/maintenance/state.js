import { db } from '../db.js';

export const MAINTENANCE_ACTIVE = "('maintenance_queued','maintenance_running')";
export const END_TRIES_MINUTES = Object.freeze([1, 5, 15, 30, 60]);
export const MAX_END_TRIES = END_TRIES_MINUTES.length + 1;
export const maintenanceClock = { now: () => Date.now() };
export const iso = ms => new Date(ms).toISOString();
const NO_LIMIT = "limit_minutes=NULL,ends_at=NULL,end_tries=0,next_try_at=NULL,end_error=NULL,alerted_at=NULL";

export const stateOf = siteId => db.prepare('SELECT * FROM maintenance_state WHERE site_id=?').get(siteId) ?? null;
export const ensureState = siteId => { db.prepare('INSERT OR IGNORE INTO maintenance_state(site_id) VALUES(?)').run(siteId); return stateOf(siteId); };
export const heldByPerson = siteId => { const row = stateOf(siteId); return Boolean(row && (row.owner_hold === 1 || row.is_on === 1 && row.holder === 'manual')); };
export const blocksChanges = siteId => heldByPerson(siteId) && stateOf(siteId).check_error !== 'unreachable';
export const maintenanceActive = siteId => Boolean(db.prepare(`SELECT 1 FROM jobs WHERE site_id=? AND status IN ${MAINTENANCE_ACTIVE}`).get(siteId));
export const ownerHold = siteId => stateOf(siteId)?.owner_hold === 1;

export function requestCheck(siteId, actor = 'worker') {
  ensureState(siteId);
  db.prepare("UPDATE maintenance_state SET request=COALESCE(request,'check'),requested_at=?,requested_by=?,tried_at=NULL WHERE site_id=?").run(iso(maintenanceClock.now()), actor, siteId);
}
export function checkAfterJob(siteId, failed) {
  const row = stateOf(siteId);
  if (failed ? row : row?.holder === 'job') requestCheck(siteId);
}
export function setLimit(siteId, limitMinutes, fromMs) {
  db.prepare(`UPDATE maintenance_state SET ${NO_LIMIT} WHERE site_id=?`).run(siteId);
  if (limitMinutes) db.prepare('UPDATE maintenance_state SET limit_minutes=?,ends_at=? WHERE site_id=?').run(limitMinutes, fromMs === null ? null : iso(fromMs + limitMinutes * 60_000), siteId);
}
export function recordState(siteId, facts) {
  const nowMs = maintenanceClock.now(), at = iso(nowMs), row = ensureState(siteId), sha = /^[a-f0-9]{64}$/.test(facts.pageSha256 ?? '') ? facts.pageSha256 : null;
  const on = facts.on === true, holder = on ? (facts.holder === 'manual' ? 'manual' : 'job') : null;
  const same = on && row.is_on === 1 && row.holder === 'manual' && holder === 'manual' && row.on_since;
  const since = !on ? null : same ? row.on_since : iso(nowMs - Math.max(0, Number(facts.onForSeconds) || 0) * 1000);
  db.prepare('UPDATE maintenance_state SET ready=?,is_on=?,on_since=?,holder=?,page_sha256=?,checked_at=?,tried_at=?,check_error=NULL WHERE site_id=?').run(Number(facts.ready === true), Number(on), since, holder, sha, at, at, siteId);
  if (!on) db.prepare(`UPDATE maintenance_state SET owner_hold=0,${NO_LIMIT} WHERE site_id=?`).run(siteId);
  else if (holder === 'manual') {
    db.prepare('UPDATE maintenance_state SET owner_hold=1 WHERE site_id=?').run(siteId);
    if (row.limit_minutes && !row.ends_at) {
      const asked = db.prepare("SELECT MAX(started_at) at FROM jobs WHERE site_id=? AND type='maintenance' AND json_extract(details,'$.action')='on'").get(siteId).at;
      db.prepare('UPDATE maintenance_state SET ends_at=? WHERE site_id=?').run(iso(Math.max(Date.parse(since), Date.parse(asked ?? since)) + row.limit_minutes * 60_000), siteId);
    }
  }
  return stateOf(siteId);
}
export function recordFailure(siteId, code) {
  ensureState(siteId);
  db.prepare('UPDATE maintenance_state SET tried_at=?,check_error=? WHERE site_id=?').run(iso(maintenanceClock.now()), code, siteId);
}
export const failureCode = error => (error?.remoteReported || ['MountRefused', 'CommandRefused'].includes(error?.name) ? 'other' : 'unreachable');
export function forgetState(siteId) {
  if (!stateOf(siteId)) return;
  db.prepare('DELETE FROM maintenance_state WHERE site_id=?').run(siteId);
  requestCheck(siteId);
}
