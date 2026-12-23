import { emergencyKits, activeEmergencyKey } from '../emergency/kits.js';
import { kitCheckStatus } from '../kit-check.js';
import { db } from '../db.js';
import { isRemoteFile } from '../storage.js';
import { defaultTargetId, effectiveMainTargetId } from '../site-storage.js';
import { recoveryBySite, recoverySummary } from '../restore-tests/views.js';
import { readPlaces, dockPlace, placeOnMachine, placeBesideStorage } from './places.js';
import { keyMissing } from '../keys-safe/padlock.js';
import { readApps, readBackups, newestSurvivor, allGone, keepsFileIn, usesStorage, agingRule, lastTest, refusals, REFUSED, DOUBTFUL, pacer, plainId, HIDDEN } from './survivors.js';
import { linkFacts, restoreOrder, rootCauses } from './order.js';

const RESULTS = ['lost', 'atRisk', 'unknown', 'recoverable'];
const tally = apps => Object.fromEntries(RESULTS.map(result => [result, apps.filter(app => app.result === result).length]));
const worstFirst = apps => apps.sort((a, b) => RESULTS.indexOf(a.result) - RESULTS.indexOf(b.result) || Number(b.reason === 'none_left') - Number(a.reason === 'none_left'));

function placesOf(destinations, read) {
  const known = new Map();
  for (const [targetId, destination] of destinations) {
    const found = read(destination);
    known.set(targetId, found);
    if (destination.changedAt) known.set(targetId + HIDDEN, found.place === 'safe' ? { place: 'unknown', why: 'hidden' } : found);
  }
  return known;
}

const LAST_CHECK = "SELECT result FROM kit_checks WHERE backup_id=? AND result IN ('passed','failed') ORDER BY checked_at DESC,rowid DESC LIMIT 1";
function kitState(destinations, placeOf, dock) {
  const lastCheck = kitCheckStatus().last?.result ?? null, active = activeEmergencyKey(), passed = new Map(), check = db.prepare(LAST_CHECK);
  const checked = kitId => { if (!passed.has(kitId)) passed.set(kitId, lastCheck === 'passed' && check.get(kitId)?.result === 'passed'); return passed.get(kitId); };
  const kits = [
    ...db.prepare("SELECT id,target_id AS targetId,path,created_at AS createdAt FROM manager_backups WHERE status='completed'").all(),
    ...db.prepare("SELECT c.target_id AS targetId,c.path,c.created_at AS createdAt FROM manager_backup_copies c JOIN manager_backups m ON m.id=c.backup_id AND m.status='completed'").all(),
    ...emergencyKits().filter(kit => active && kit.keyId === active.id),
  ].map(kit => {
    const destination = kit.path && isRemoteFile(kit.path) ? destinations.get(kit.targetId) : null, place = destination ? placeOf(kit.targetId + (destination.changedAt && String(kit.createdAt) < destination.changedAt ? HIDDEN : '')) : kit.path && isRemoteFile(kit.path) ? 'none' : dock === 'here' ? 'gone' : 'unknown';
    const risks = place === 'safe' ? [...(destination.trouble ? [{ code: 'kit_' + destination.trouble, name: destination.name }] : []), ...(kit.id && checked(kit.id) ? [] : [{ code: 'kit_unchecked' }])] : [];
    return { createdAt: kit.createdAt ?? null, place, risks };
  });
  const state = ['safe', 'unknown', 'gone'].find(place => kits.some(kit => kit.place === place)) ?? 'none';
  const [best] = kits.filter(kit => kit.place === state).sort((a, b) => a.risks.length - b.risks.length || String(b.createdAt).localeCompare(String(a.createdAt)));
  return { view: { state, createdAt: best?.createdAt ?? null, lastCheck }, risks: best?.risks ?? [] };
}

async function assess(app, { backups, destinations, known, pause, kit, isOld, recovery, unowned, lostServers, lostServer }) {
  const placeOf = targetId => known.get(targetId).place, destinationOf = targetId => destinations.get(plainId(targetId));
  const survivor = await newestSurvivor(backups, app.id, placeOf, pause), { place, backup } = survivor, test = lastTest(app.id);
  const row = { siteId: app.id, name: app.name, serverId: app.serverId, risks: [], why: null, backup: null, test, recovery: recoverySummary(recovery) };
  if (['none', 'gone'].includes(place)) {
    if (!lostServer) return { ...row, result: 'atRisk', reason: 'none_left' };
    return { ...row, result: 'lost', reason: place === 'gone' ? (allGone(backups, app.id, placeOf) ? 'all_gone' : 'part_gone') : backups.bySite.has(app.id) ? 'none_usable' : 'never' };
  }
  const troubles = targetId => [...(destinationOf(targetId).trouble ? [destinationOf(targetId).trouble] : []), ...(known.get(targetId).near ? ['same_machine'] : [])];
  const lists = survivor.targets.map(targetIds => { const clean = targetIds.filter(targetId => !troubles(targetId).length); return clean.length ? clean : targetIds; });
  const whole = lists[0].filter(targetId => lists.every(targetIds => targetIds.includes(targetId))), shown = whole.length ? whole : [...new Set(lists.map(([first]) => first))];
  const kept = { ...row, backup: { id: backup.id, capturedAt: backup.capturedAt, places: shown.map(targetId => ({ targetId: plainId(targetId), name: destinationOf(targetId).name })) } };
  const { refused, unrecorded } = refusals(app, survivor, lostServers);
  const doubts = [test.state === 'failed' && { code: 'test_failed' }, keyMissing(app.id, survivor.members) && { code: 'key_missing' }].filter(Boolean), open = [...refused, ...doubts];
  if (place !== 'safe') return { ...kept, risks: open, result: 'unknown', reason: place === 'unknown' ? 'place' : 'unchecked', why: known.get(shown[0]).why ?? null };
  if (kit && kit.view.state !== 'safe') return { ...kept, risks: open, result: 'unknown', reason: 'kit' };
  if (unrecorded) return { ...kept, risks: open, result: 'unknown', reason: 'unrecorded' };
  const troubled = new Map(lists.filter(targetIds => targetIds.every(targetId => troubles(targetId).length)).flatMap(([targetId]) => troubles(targetId).map(code => (code === 'same_machine' ? [code, { code }] : [code + targetId, { code, name: destinationOf(targetId).name }]))));
  const risks = [
    ...open, test.state === 'never' && { code: 'never_tested' }, isOld(app.id, backup.capturedAt) && { code: 'old' },
    ...(unowned?.get(app.id) ?? []).map(name => ({ code: 'unowned', name })), ...troubled.values(),
    ...(kit?.risks ?? []),
  ].filter(Boolean);
  return { ...kept, result: risks.length ? 'atRisk' : 'recoverable', reason: 'kept', risks };
}
async function assessAll(apps, facts, options) {
  const found = [];
  for (const app of apps) { await facts.pause(); found.push(await assess(app, { ...facts, ...options, recovery: facts.recoveries.get(app.id) })); }
  return found;
}

const stateOf = app => (app.result === 'lost' ? 'lost' : app.risks.some(risk => REFUSED.has(risk.code)) ? 'refused' : app.risks.some(risk => DOUBTFUL.has(risk.code)) ? 'doubtful' : app.result === 'unknown' ? 'unknown' : null);
function withNeeds(apps, links) {
  const causes = new Map(apps.map(app => [app.siteId, { name: app.name, state: stateOf(app) }]).filter(([, { state }]) => state)), needs = [];
  const found = apps.map(app => {
    const own = app.result === 'lost' ? [] : rootCauses(app.siteId, links, causes).map(needsId => ({ siteId: app.siteId, needsId, state: causes.get(needsId).state })).filter(need => app.reason === 'kept' || need.state !== 'unknown');
    if (!own.length) return app;
    needs.push(...own);
    const known = own.some(need => need.state !== 'unknown') || app.risks.length > 0;
    return { ...app, result: app.reason === 'kept' && known ? 'atRisk' : 'unknown', risks: [...own.map(need => ({ code: 'needs_' + need.state, name: causes.get(need.needsId).name })), ...app.risks] };
  });
  return { needs, apps: found };
}

async function common() {
  const places = await readPlaces(), pause = pacer(), apps = readApps(), backups = await readBackups(places.destinations, pause);
  await pause();
  const recoveries = recoveryBySite(null, Date.now(), [...backups.bySite.values()].map(([newest]) => newest.id));
  return { ...places, pause, active: apps.filter(app => !app.archived), archived: apps.filter(app => app.archived), backups, isOld: agingRule(), recoveries };
}
const goneIn = known => new Set([...known].filter(([, { place }]) => place === 'gone').map(([targetId]) => targetId));

export async function serverImpact(serverId) {
  const facts = await common(), { machines, destinations, active, backups, pause } = facts, machine = machines.find(entry => entry.ids.includes(serverId));
  if (!machine) return null;
  const dock = dockPlace(facts, machine), known = placesOf(destinations, destination => placeOnMachine(destination, machine, facts)), placeOf = targetId => known.get(targetId).place;
  const kit = dock.place === 'elsewhere' ? null : kitState(destinations, placeOf, dock.place), links = linkFacts(machine.ids, active), gone = goneIn(known);
  const here = app => app.serverIds.some(id => machine.ids.includes(id)), options = { known, kit, unowned: links.unowned, lostServers: machine.ids };
  const own = active.filter(here), { needs, apps } = withNeeds(await assessAll(own, facts, { ...options, lostServer: true }), links.needs), results = new Map(apps.map(app => [app.siteId, app.result]));
  const elsewhere = active.filter(app => !here(app)), kept = new Set();
  let unsure = 0;
  for (const app of elsewhere) {
    if (gone.size && await keepsFileIn(backups, app.id, gone, pause)) kept.add(app.id);
    else if ((await newestSurvivor(backups, app.id, placeOf, pause)).place === 'unknown') unsure++;
  }
  const others = await assessAll(elsewhere.filter(app => kept.has(app.id)), facts, { ...options, lostServer: false });
  return {
    scope: { kind: 'server', id: serverId }, computedAt: new Date().toISOString(), dockNest: dock.place, dockNestWhy: dock.why ?? null, kit: kit?.view ?? null, onServerId: null, main: null, counts: tally(apps),
    apps: worstFirst(apps), others: worstFirst(others), unsureOthers: unsure, removedApps: facts.archived.filter(here).length,
    order: own.length ? { ...restoreOrder(own.map(app => ({ id: app.id, name: app.name, result: results.get(app.id) })), links), needs } : null,
  };
}

export async function storageImpact(targetId) {
  const facts = await common(), { destinations, active, archived, backups, pause } = facts, lost = destinations.get(targetId);
  if (!lost) return null;
  const known = placesOf(destinations, destination => placeBesideStorage(destination, lost, facts)), gone = goneIn(known);
  const listed = [];
  let removedApps = 0;
  for (const app of active) if (usesStorage(app.id, gone) || await keepsFileIn(backups, app.id, gone, pause)) listed.push(app);
  for (const app of archived) if (await keepsFileIn(backups, app.id, gone, pause)) removedApps++;
  const apps = await assessAll(listed, facts, { known, kit: null, lostServers: [], lostServer: false });
  const main = defaultTargetId() === targetId ? 'default' : listed.some(app => effectiveMainTargetId(app.id) === targetId) ? 'chosen' : null;
  return {
    scope: { kind: 'storage', id: targetId }, computedAt: new Date().toISOString(), dockNest: null, dockNestWhy: null, kit: null, onServerId: lost.machine?.ids[0] ?? null, main, counts: tally(apps),
    apps: worstFirst(apps), others: [], unsureOthers: 0, order: null, removedApps,
  };
}
