import { CronExpressionParser } from 'cron-parser';
import { db } from '../db.js';
import { PACKAGE_CHECK_METHOD } from '../migrations.js';
import { targetIdOfPath, effectiveMainTargetId, siteCopyTargets } from '../site-storage.js';
import { isRemoteFile } from '../storage.js';
import { linkOf, verifyChainLinks } from '../incremental.js';
import { editingSite, needsExternalStorage, recoveryJobs, restorableLocks } from '../engine.js';
import { siteJobLocked } from '../job-claim.js';
import { RESTORE_REFUSALS, restoreOutcome } from '../restore-outcome.js';
import { neverRestores } from '../runtime.js';
import { loadSteps } from '../moves/engine.js';
import { isMoving, wentLive } from '../moves/state.js';

const WEEK_MS = 7 * 86400_000;
const RANK = Object.freeze({ none: 0, gone: 1, unchecked: 2, unknown: 3, safe: 4 });
const rows = (sql, ...params) => { const statement = db.prepare(sql); statement.setReturnArrays(true); return statement.all(...params); };
const json = value => { try { return JSON.parse(value) ?? {}; } catch { return {}; } };

export const HIDDEN = '#hidden';
export const plainId = targetId => targetId.replace(HIDDEN, '');
export function pacer(sliceMs = 12) {
  let started = performance.now();
  return async () => { if (performance.now() - started > sliceMs) { await new Promise(resolve => setImmediate(resolve)); started = performance.now(); } };
}

async function backupsBySite(destinations, pause) {
  const sites = new Map(rows('SELECT rowid,site_id FROM backups ORDER BY site_id,created_at')); await pause();
  const created = new Map([...destinations.values()].some(destination => destination.changedAt) ? rows('SELECT rowid,created_at FROM backups ORDER BY site_id,created_at') : []); await pause();
  const paths = new Map(rows('SELECT rowid,path FROM backups ORDER BY path')); await pause();
  const leaving = new Set(rows('SELECT backup_id FROM retention_operations').flat());
  const withoutMain = new Set(rows('SELECT backup_id FROM backup_main_removed UNION SELECT backup_id FROM storage_limit_operations').flat());
  const copies = new Map();
  for (const [backupId, targetId] of rows("SELECT backup_id,target_id FROM backup_copies WHERE status='verified' AND delete_state IS NULL")) {
    if (!destinations.has(targetId)) continue;
    if (copies.has(backupId)) copies.get(backupId).push(targetId); else copies.set(backupId, [targetId]);
  }
  await pause();
  const seen = (targetId, rowid) => { const changedAt = destinations.get(targetId).changedAt; return changedAt && String(created.get(rowid)) < changedAt ? targetId + HIDDEN : targetId; };
  const mainOf = (backupId, file) => {
    const targetId = targetIdOfPath(file), destination = destinations.get(targetId);
    return !destination || withoutMain.has(backupId) || (targetId === 'env' && isRemoteFile(file) === destination.local) ? null : targetId;
  };
  const byId = new Map(), bySite = new Map(), newest = rows('SELECT rowid,id,captured_at FROM backups ORDER BY captured_at DESC,id DESC');
  await pause();
  for (const [index, [rowid, backupId, capturedAt]] of newest.entries()) {
    const siteId = sites.get(rowid);
    if (siteId === undefined || !paths.has(rowid)) continue;
    const left = leaving.has(backupId), main = left ? null : mainOf(backupId, paths.get(rowid));
    const backup = { id: backupId, siteId, capturedAt, main: main && seen(main, rowid), copies: left ? [] : (copies.get(backupId) ?? []).map(targetId => seen(targetId, rowid)) };
    byId.set(backupId, backup);
    if (bySite.has(siteId)) bySite.get(siteId).push(backup); else bySite.set(siteId, [backup]);
    if (index % 1000 === 0) await pause();
  }
  return { byId, bySite };
}

export async function readBackups(destinations, pause) {
  const { byId, bySite } = await backupsBySite(destinations, pause), parents = new Map(rows('SELECT backup_id,parent_id FROM backup_chain_links WHERE parent_id IS NOT NULL'));
  const verified = db.prepare('SELECT verified FROM backups WHERE id=?'), unclear = db.prepare("SELECT 1 FROM backup_verifications WHERE backup_id=? AND kind='integrity' AND status='failed' AND json_valid(evidence) AND json_extract(evidence,'$.method')=?");
  const record = db.prepare("SELECT id,checksum,json_object('chain',json_extract(manifest,'$.chain')) AS manifest,json_extract(manifest,'$.backupKind') AS kind FROM backups WHERE id=?");
  const mains = new Map(), records = new Map();
  const remembered = (known, key, read) => { if (!known.has(key)) known.set(key, read()); return known.get(key); };
  const mainState = backup => remembered(mains, backup.id, () => (verified.get(backup.id)?.verified === 1 ? 'verified' : unclear.get(backup.id, PACKAGE_CHECK_METHOD) ? 'unclear' : 'failed'));
  const recordOf = backupId => remembered(records, backupId, () => { try { return record.get(backupId); } catch { return null; } });
  const chainOf = backup => {
    const members = [];
    for (let current = backup; current; current = byId.get(parents.get(current.id))) {
      if (members.includes(current)) return null;
      members.unshift(current);
      if (!parents.has(current.id)) return members;
    }
    return null;
  };
  const intact = members => {
    try {
      const found = members.map(member => ({ ...recordOf(member.id), link: linkOf(member.id) }));
      verifyChainLinks(found);
      return found.every(member => member.id && (member.link || member.kind !== 'incremental'));
    } catch { return false; }
  };
  return { bySite, chainOf, intact, mainState };
}

const best = places => places.reduce((found, place) => (RANK[place] > RANK[found] ? place : found), 'none');
const worst = places => places.reduce((found, place) => (RANK[place] < RANK[found] ? place : found), 'safe');
const possible = (member, placeOf) => best([...member.copies, ...(member.main ? [member.main] : [])].map(placeOf));
function filesOf(member, placeOf, mainState) {
  const files = member.copies.map(targetId => ({ targetId, place: placeOf(targetId) })), place = member.main ? placeOf(member.main) : 'none';
  if (RANK[place] < RANK[best(files.map(file => file.place))]) return files;
  const state = member.main ? mainState(member) : 'failed';
  return state === 'failed' ? files : [{ targetId: member.main, place: state === 'unclear' && place !== 'gone' ? 'unchecked' : place }, ...files];
}

export const allGone = (backups, siteId, placeOf) => backups.bySite.get(siteId).every(backup => RANK[possible(backup, placeOf)] <= RANK.gone);

export async function newestSurvivor(backups, siteId, placeOf, pause) {
  let found = { place: 'none', targets: [] };
  for (const backup of backups.bySite.get(siteId) ?? []) {
    await pause();
    const members = backups.chainOf(backup);
    if (!members || RANK[worst(members.map(member => possible(member, placeOf)))] <= RANK[found.place]) continue;
    const files = members.map(member => filesOf(member, placeOf, backups.mainState)), places = files.map(list => best(list.map(file => file.place))), place = worst(places);
    if (RANK[place] <= RANK[found.place] || !backups.intact(members)) continue;
    found = { place, backup, members, targets: files.filter((_, index) => places[index] === place).map(list => list.filter(file => file.place === place).map(file => file.targetId)) };
    if (place === 'safe') break;
  }
  return found;
}

export async function keepsFileIn(backups, siteId, targetIds, pause) {
  for (const backup of backups.bySite.get(siteId) ?? []) {
    await pause();
    if (backup.copies.some(targetId => targetIds.has(targetId)) || (targetIds.has(backup.main) && backups.mainState(backup) !== 'failed')) return true;
  }
  return false;
}

export function agingRule(now = Date.now()) {
  const policies = new Map(db.prepare('SELECT site_id,enabled,schedule,timezone FROM policies').all().map(row => [row.site_id, row])), limits = new Map();
  const limitOf = ({ schedule, timezone }) => {
    const key = `${schedule}|${timezone}`;
    if (!limits.has(key)) {
      let limit = now - WEEK_MS;
      try { const runs = CronExpressionParser.parse(schedule, { tz: timezone, currentDate: new Date(now) }); runs.prev(); limit = runs.prev().getTime(); } catch { limit = now - WEEK_MS; }
      limits.set(key, limit);
    }
    return limits.get(key);
  };
  return (siteId, capturedAt) => { const policy = policies.get(siteId); return !(Date.parse(capturedAt) >= (policy?.enabled ? limitOf(policy) : now - WEEK_MS)); };
}

const LAST_TEST = "SELECT result,finished_at FROM restore_tests WHERE site_id=? AND result=? ORDER BY finished_at DESC,id DESC LIMIT 1";
export function lastTest(siteId) {
  const [passed, failed] = ['passed', 'failed'].map(result => db.prepare(LAST_TEST).get(siteId, result));
  if (!passed && !failed) return { state: 'never', at: null };
  const latest = !failed || (passed && passed.finished_at > failed.finished_at) ? passed : failed;
  return { state: latest.result, at: latest.finished_at };
}

export function keyMissing(siteId, members) {
  const keys = db.prepare('SELECT rule_id,location,fingerprint,in_backup,COALESCE(changed_at,first_seen_at) AS since FROM app_keys WHERE site_id=?').all(siteId);
  if (!keys.length) return false;
  const newestFirst = [...members].reverse(), read = db.prepare("SELECT json_extract(manifest,'$.keys') AS keys FROM backups WHERE id=?");
  const proofs = newestFirst.map(member => { try { const found = JSON.parse(read.get(member.id)?.keys ?? '[]'); return Array.isArray(found) ? found : []; } catch { return []; } });
  const holdsKey = key => {
    if (members.some(member => member.id === key.in_backup)) return true;
    for (const found of proofs) {
      const proof = found.find(item => item?.rule === key.rule_id && item.location === key.location);
      if (proof?.fingerprint !== key.fingerprint) return key.since > newestFirst[0].capturedAt;
      if (proof.inBackup === true) return true;
      if (proof.reason !== 'not-in-package') return false;
    }
    return false;
  };
  return !keys.every(holdsKey);
}

export const REFUSED = new Set(['locked_lost', 'stuck_lost', 'locked', 'waiting', 'editing_lost', 'editing', 'external_storage', 'unsupported', 'moving', ...RESTORE_REFUSALS]);
export const DOUBTFUL = new Set(['test_failed', 'key_missing']);
const LIMITS = "SELECT json_extract(manifest,'$.excludedPaths','$.backupPlan.coverage.excludedPaths','$.runtime','$.automaticRestore') AS found,json_array_length(manifest,'$.containers') AS containers FROM backups WHERE id=?";
export function refusals(app, { backup, members }, lostServers) {
  const { found, containers } = db.prepare(LIMITS).get(backup.id), [excludedPaths, planned, runtime, recorded] = JSON.parse(found), locks = recoveryJobs(app.id), edit = editingSite(app.id), outcome = restoreOutcome(recorded);
  const refused = [
    locks.length > 0 && (locks.some(lock => lostServers.includes(lock.targetServerId ?? app.serverId)) ? (restorableLocks(locks) ? 'locked_lost' : 'stuck_lost') : 'locked'),
    siteJobLocked(app.id) && 'waiting',
    edit && (lostServers.includes(edit.server_id) ? 'editing_lost' : 'editing'),
    needsExternalStorage({ excludedPaths, backupPlan: { coverage: { excludedPaths: planned } } }) && 'external_storage',
    neverRestores(runtime, { containers: containers ?? 0, chainLength: members.length }) && 'unsupported',
    app.moving && 'moving',
    outcome !== 'accepted' && outcome,
  ].filter(Boolean).map(code => ({ code }));
  return { refused, unrecorded: !outcome && !refused.length };
}

export const usesStorage = (siteId, targetIds) => targetIds.has(effectiveMainTargetId(siteId)) || siteCopyTargets(siteId).some(copy => targetIds.has(copy.target_id));

export function readApps() {
  const moves = new Map(db.prepare("SELECT * FROM site_moves WHERE state NOT IN ('draft','completed','retention_expired')").all().filter(move => isMoving(move.state)).map(move => [move.site_id, { ...move, options: json(move.options) }]));
  return db.prepare('SELECT s.id,s.name,s.server_id,s.config,a.site_id AS archived FROM sites s LEFT JOIN site_archives a ON a.site_id=s.id ORDER BY s.name,s.id').all().map(row => {
    const move = moves.get(row.id), both = move && ['recovery_required', 'switching_back'].includes(move.state);
    const serverIds = !move ? [row.server_id] : both ? [move.source_server_id, move.target_server_id] : [wentLive(move, loadSteps(move)) ? move.target_server_id : move.source_server_id];
    return { id: row.id, name: row.name, config: json(row.config), serverId: row.server_id, serverIds, moving: Boolean(move), archived: Boolean(row.archived) };
  });
}
