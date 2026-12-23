import { emergencyKits } from '../emergency/kits.js';
import { kitCheckStatus } from '../kit-check.js';
import { db } from '../db.js';
import { isRemoteFile } from '../storage.js';
import { defaultTargetId, effectiveMainTargetId } from '../site-storage.js';
import { recoveryBySite, recoverySummary } from '../restore-tests/views.js';
import { readPlaces, dockPlace, placeOnMachine, placeBesideStorage } from './places.js';
import { readApps, readBackups, newestSurvivor, keepsFileIn, usesStorage, agingRule, lastTest, keyMissing } from './survivors.js';
import { linkFacts, restoreOrder } from './order.js';

const RESULTS = ['lost', 'atRisk', 'unknown', 'recoverable'];
const tally = apps => Object.fromEntries(RESULTS.map(result => [result, apps.filter(app => app.result === result).length]));
const worstFirst = apps => apps.sort((a, b) => RESULTS.indexOf(a.result) - RESULTS.indexOf(b.result) || Number(b.reason === 'none_left') - Number(a.reason === 'none_left'));

function kitState(destinations, placeOf, dock) {
  const kits = [
    ...db.prepare("SELECT target_id AS targetId,path,created_at AS createdAt FROM manager_backups WHERE status='completed'").all(),
    ...db.prepare("SELECT c.target_id AS targetId,c.path,c.created_at AS createdAt FROM manager_backup_copies c JOIN manager_backups m ON m.id=c.backup_id AND m.status='completed'").all(),
    ...emergencyKits(),
  ].map(kit => ({ createdAt: kit.createdAt ?? null, place: kit.path && isRemoteFile(kit.path) ? (destinations.has(kit.targetId) ? placeOf(kit.targetId) : 'none') : dock === 'here' ? 'gone' : 'unknown' }));
  const state = ['safe', 'unknown', 'gone'].find(place => kits.some(kit => kit.place === place)) ?? 'none';
  return { state, createdAt: kits.filter(kit => kit.place === state).map(kit => kit.createdAt).sort().at(-1) ?? null, lastCheck: kitCheckStatus().last?.result ?? null };
}

function assess(app, { backups, destinations, placeOf, near, kit, isOld, recovery, unowned, lostServer }) {
  const survivor = newestSurvivor(backups, app.id, placeOf), { place, backup } = survivor, test = lastTest(app.id), named = targetIds => targetIds.map(targetId => ({ targetId, name: destinations.get(targetId).name }));
  const row = { siteId: app.id, risks: [], backup: null, test, recovery: recoverySummary(recovery) };
  if (['none', 'gone'].includes(place)) {
    if (!lostServer) return { ...row, result: 'atRisk', reason: 'none_left' };
    return { ...row, result: 'lost', reason: place === 'gone' ? 'all_gone' : backups.bySite.has(app.id) ? 'none_usable' : 'never' };
  }
  const troubles = targetId => [...(destinations.get(targetId).trouble ? [destinations.get(targetId).trouble] : []), ...(near(targetId) ? ['same_machine'] : [])];
  const lists = survivor.targets.map(targetIds => { const clean = targetIds.filter(targetId => !troubles(targetId).length); return clean.length ? clean : targetIds; });
  const whole = lists[0].filter(targetId => lists.every(targetIds => targetIds.includes(targetId))), shown = whole.length ? whole : [...new Set(lists.map(([first]) => first))];
  const kept = { ...row, backup: { id: backup.id, capturedAt: backup.capturedAt, places: named(shown) } };
  if (place !== 'safe') return { ...kept, result: 'unknown', reason: place === 'unknown' ? 'place' : 'unchecked' };
  if (kit && kit.state !== 'safe') return { ...kept, result: 'unknown', reason: 'kit' };
  const troubled = new Map(lists.filter(targetIds => targetIds.every(targetId => troubles(targetId).length)).flatMap(([targetId]) => troubles(targetId).map(code => [code + targetId, code === 'same_machine' ? { code } : { code, name: destinations.get(targetId).name }])));
  const risks = [
    test.state === 'never' && { code: 'never_tested' }, test.state === 'failed' && { code: 'test_failed' },
    isOld(app.id, backup.capturedAt) && { code: 'old' }, keyMissing(backups, app.id) && { code: 'key_missing' },
    ...(unowned?.get(app.id) ?? []).map(name => ({ code: 'unowned', name })), ...troubled.values(),
    app.moving && { code: 'moving' }, kit && kit.lastCheck !== 'passed' && { code: 'kit_unchecked' },
  ].filter(Boolean);
  return { ...kept, result: risks.length ? 'atRisk' : 'recoverable', reason: 'kept', risks };
}

async function common() {
  const places = await readPlaces(), apps = readApps(), backups = readBackups(places.destinations);
  return { ...places, active: apps.filter(app => !app.archived), archived: apps.filter(app => app.archived), backups, isOld: agingRule(), recoveries: recoveryBySite(null, Date.now(), [...backups.bySite.values()].map(([newest]) => newest.id)) };
}
const targetsWhere = (destinations, test) => new Set([...destinations.keys()].filter(test));

export async function serverImpact(serverId) {
  const facts = await common(), { machines, destinations, active, backups } = facts, machine = machines.find(entry => entry.ids.includes(serverId));
  if (!machine) return null;
  const dock = dockPlace(facts, machine), known = new Map([...destinations].map(([targetId, destination]) => [targetId, placeOnMachine(destination, machine, dock)])), placeOf = targetId => known.get(targetId);
  const kit = dock === 'elsewhere' ? null : kitState(destinations, placeOf, dock), links = linkFacts(machine.ids, active), gone = targetsWhere(destinations, targetId => placeOf(targetId) === 'gone');
  const here = app => app.serverIds.some(id => machine.ids.includes(id));
  const rowOf = lostServer => app => assess(app, { ...facts, placeOf, near: () => false, kit, recovery: facts.recoveries.get(app.id), unowned: links.unowned, lostServer });
  const own = active.filter(here), apps = own.map(rowOf(true)), results = new Map(apps.map(app => [app.siteId, app.result]));
  const elsewhere = active.filter(app => !here(app)), kept = new Set(gone.size ? elsewhere.filter(app => keepsFileIn(backups, app.id, gone)).map(app => app.id) : []);
  const others = elsewhere.filter(app => kept.has(app.id)).map(rowOf(false)), unsure = elsewhere.filter(app => !kept.has(app.id) && newestSurvivor(backups, app.id, placeOf).place === 'unknown').length;
  return {
    scope: { kind: 'server', id: serverId }, computedAt: new Date().toISOString(), dockNest: dock, kit, onServerId: null, main: null, counts: tally(apps),
    apps: worstFirst(apps), others: worstFirst(others), unsureOthers: unsure, removedApps: facts.archived.filter(here).length,
    order: own.length ? restoreOrder(own.map(app => ({ id: app.id, name: app.name, result: results.get(app.id) })), links) : null,
  };
}

export async function storageImpact(targetId) {
  const facts = await common(), { destinations, active, backups } = facts, lost = destinations.get(targetId);
  if (!lost) return null;
  const known = new Map([...destinations].map(([id, destination]) => [id, placeBesideStorage(destination, lost)])), placeOf = id => known.get(id).place;
  const gone = targetsWhere(destinations, id => placeOf(id) === 'gone'), affected = app => usesStorage(app.id, gone) || keepsFileIn(backups, app.id, gone);
  const listed = active.filter(affected), apps = listed.map(app => assess(app, { ...facts, placeOf, near: id => Boolean(known.get(id).near), kit: null, recovery: facts.recoveries.get(app.id), lostServer: false }));
  const main = defaultTargetId() === targetId ? 'default' : listed.some(app => effectiveMainTargetId(app.id) === targetId) ? 'chosen' : null;
  return {
    scope: { kind: 'storage', id: targetId }, computedAt: new Date().toISOString(), dockNest: null, kit: null, onServerId: lost.machine?.ids[0] ?? null, main, counts: tally(apps),
    apps: worstFirst(apps), others: [], unsureOthers: 0, order: null, removedApps: facts.archived.filter(app => keepsFileIn(backups, app.id, gone)).length,
  };
}
