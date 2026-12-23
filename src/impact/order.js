import { db } from '../db.js';
import { serverLinksView } from '../server-links.js';
import { coverageIndex } from '../../shared/backup-coverage.js';
import { containerIsDatabase } from '../../shared/database-image.js';

const DIRECTED = new Set(['link', 'database']);
const STATES = ['ok', 'partial', 'never', 'damaged'], RESULTS = ['recoverable', 'atRisk', 'unknown'];
const linkState = view => (view.checkedAt ? (view.partial ? 'partial' : 'ok') : view.partial ? 'damaged' : 'never');
const byText = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);

function scannedImages(serverId) {
  try { return JSON.parse(db.prepare('SELECT facts FROM server_app_links WHERE server_id=?').get(serverId)?.facts ?? '[]').map(container => [container?.name, container?.image]); } catch { return []; }
}
function databaseApps(apps, serverId, owners) {
  const engines = new Map(apps.flatMap(app => (Array.isArray(app.config.services) ? app.config.services : []).map(service => [service?.container, service?.engine])));
  const images = new Map([...[...engines.keys()].map(container => [container, '']), ...scannedImages(serverId)]);
  return [...images].filter(([container, image]) => owners.has(container) && containerIsDatabase(engines.get(container), image)).map(([container]) => owners.get(container).siteId);
}

export function linkFacts(serverIds, apps) {
  const needs = new Map(), unowned = new Map(), databases = new Set(), states = [];
  for (const serverId of serverIds) {
    const view = serverLinksView(serverId), owners = coverageIndex(apps, serverId).containers;
    if (apps.some(app => app.serverId === serverId)) states.push(linkState(view));
    for (const appId of databaseApps(apps, serverId, owners)) databases.add(appId);
    for (const { appIds, details } of view.links) for (const { kind, via } of details) {
      const provider = owners.get(via)?.siteId;
      if (!DIRECTED.has(kind) || !appIds.includes(provider)) continue;
      const dependent = appIds.find(id => id !== provider);
      needs.set(dependent, (needs.get(dependent) ?? new Set()).add(provider));
    }
    for (const { container, appIds } of view.unowned) for (const appId of appIds) unowned.set(appId, [...(unowned.get(appId) ?? []), container]);
  }
  return { needs, unowned, databases, links: states.sort((a, b) => STATES.indexOf(b) - STATES.indexOf(a))[0] ?? 'ok' };
}

export function rootCauses(id, needs, causes) {
  const seen = new Set([id]), queue = [id], found = [];
  for (const current of queue) for (const next of needs.get(current) ?? []) {
    if (seen.has(next)) continue;
    seen.add(next);
    const state = causes.get(next)?.state;
    if (state) found.push(next);
    if (!['lost', 'refused'].includes(state)) queue.push(next);
  }
  return found;
}

function together(ids, needs) {
  const seen = new Map(), stack = [], groups = [];
  const visit = id => {
    const entry = { index: seen.size, low: seen.size, open: true };
    seen.set(id, entry); stack.push(id);
    for (const next of needs(id)) {
      if (!seen.has(next)) entry.low = Math.min(entry.low, visit(next).low);
      else if (seen.get(next).open) entry.low = Math.min(entry.low, seen.get(next).index);
    }
    if (entry.low === entry.index) {
      const group = stack.splice(stack.indexOf(id));
      for (const member of group) seen.get(member).open = false;
      groups.push(group);
    }
    return entry;
  };
  for (const id of ids) if (!seen.has(id)) visit(id);
  return groups;
}

export function restoreOrder(apps, { needs, databases, links }) {
  const kept = new Map(apps.filter(app => app.result !== 'lost').map(app => [app.id, app])), lost = new Map(apps.filter(app => app.result === 'lost').map(app => [app.id, app]));
  const needed = id => [...(needs.get(id) ?? [])], inOrder = id => needed(id).filter(other => kept.has(other)), scanned = ['ok', 'partial'].includes(links);
  const dependents = new Map();
  for (const id of kept.keys()) for (const other of inOrder(id)) dependents.set(other, (dependents.get(other) ?? 0) + 1);
  const compare = (a, b) => (dependents.get(b.id) ?? 0) - (dependents.get(a.id) ?? 0) || Number(databases.has(b.id)) - Number(databases.has(a.id)) || (scanned ? RESULTS.indexOf(a.result) - RESULTS.indexOf(b.result) : 0) || byText(a.name, b.name) || byText(a.id, b.id);
  const steps = together([...kept.keys()], inOrder).map(ids => ids.map(id => kept.get(id)).sort(compare)).sort(([a], [b]) => compare(a, b));
  const ordered = [], placed = new Set();
  while (steps.length) {
    const next = steps.findIndex(step => step.every(app => inOrder(app.id).every(id => placed.has(id) || step.some(other => other.id === id))));
    const [step] = steps.splice(next, 1);
    for (const app of step) placed.add(app.id);
    ordered.push(step.map(app => app.id));
  }
  return {
    steps: ordered, blocked: [...lost.values()].sort((a, b) => byText(a.name, b.name)).map(app => app.id), links,
  };
}
