import { CronExpressionParser } from 'cron-parser';
import { db } from '../db.js';
import { PACKAGE_CHECK_METHOD } from '../migrations.js';
import { targetIdOfPath, effectiveMainTargetId, siteCopyTargets } from '../site-storage.js';
import { isRemoteFile } from '../storage.js';
import { linkOf, verifyChainLinks } from '../incremental.js';
import { keysView } from '../keys-safe/padlock.js';
import { loadSteps } from '../moves/engine.js';
import { isMoving, wentLive } from '../moves/state.js';

const WEEK_MS = 7 * 86400_000;
const RANK = Object.freeze({ none: 0, gone: 1, unchecked: 2, unknown: 3, safe: 4 });
const rows = (sql, ...params) => { const statement = db.prepare(sql); statement.setReturnArrays(true); return statement.all(...params); };
const json = value => { try { return JSON.parse(value) ?? {}; } catch { return {}; } };

function backupsBySite(destinations) {
  const sites = new Map(rows('SELECT rowid,site_id FROM backups ORDER BY site_id,created_at')), paths = new Map(rows('SELECT rowid,path FROM backups ORDER BY path'));
  const leaving = new Set(rows('SELECT backup_id FROM retention_operations').flat());
  const withoutMain = new Set(rows('SELECT backup_id FROM backup_main_removed UNION SELECT backup_id FROM storage_limit_operations').flat());
  const copies = new Map();
  for (const [backupId, targetId] of rows("SELECT backup_id,target_id FROM backup_copies WHERE status='verified' AND delete_state IS NULL")) {
    if (!destinations.has(targetId)) continue;
    if (copies.has(backupId)) copies.get(backupId).push(targetId); else copies.set(backupId, [targetId]);
  }
  const mainOf = (backupId, file) => {
    const targetId = targetIdOfPath(file), destination = destinations.get(targetId);
    return !destination || withoutMain.has(backupId) || (targetId === 'env' && isRemoteFile(file) === destination.local) ? null : targetId;
  };
  const byId = new Map(), bySite = new Map();
  for (const [rowid, backupId, capturedAt] of rows('SELECT rowid,id,captured_at FROM backups ORDER BY captured_at DESC,id DESC')) {
    const siteId = sites.get(rowid), left = leaving.has(backupId), backup = { id: backupId, siteId, capturedAt, main: left ? null : mainOf(backupId, paths.get(rowid)), copies: left ? [] : copies.get(backupId) ?? [] };
    byId.set(backupId, backup);
    if (bySite.has(siteId)) bySite.get(siteId).push(backup); else bySite.set(siteId, [backup]);
  }
  return { byId, bySite };
}

export function readBackups(destinations) {
  const { byId, bySite } = backupsBySite(destinations), parents = new Map(rows('SELECT backup_id,parent_id FROM backup_chain_links WHERE parent_id IS NOT NULL'));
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

export function newestSurvivor(backups, siteId, placeOf) {
  let found = { place: 'none', targets: [] };
  for (const backup of backups.bySite.get(siteId) ?? []) {
    const members = backups.chainOf(backup);
    if (!members || RANK[worst(members.map(member => possible(member, placeOf)))] <= RANK[found.place]) continue;
    const files = members.map(member => filesOf(member, placeOf, backups.mainState)), places = files.map(list => best(list.map(file => file.place))), place = worst(places);
    if (RANK[place] <= RANK[found.place] || !backups.intact(members)) continue;
    found = { place, backup, targets: files.filter((_, index) => places[index] === place).map(list => list.filter(file => file.place === place).map(file => file.targetId)) };
    if (place === 'safe') break;
  }
  return found;
}

export function keepsFileIn(backups, siteId, targetIds) {
  return (backups.bySite.get(siteId) ?? []).some(backup => backup.copies.some(targetId => targetIds.has(targetId)) || (targetIds.has(backup.main) && backups.mainState(backup) !== 'failed'));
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

export function keyMissing(backups, siteId) {
  const newest = (backups.bySite.get(siteId) ?? []).find(backup => backups.mainState(backup) === 'verified');
  if (!db.prepare('SELECT 1 FROM app_keys WHERE site_id=? AND in_backup IS NOT ? LIMIT 1').get(siteId, newest?.id ?? null)) return false;
  return keysView(siteId, newest ? db.prepare('SELECT id,captured_at,manifest FROM backups WHERE id=?').get(newest.id) : null).state === 'red';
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
