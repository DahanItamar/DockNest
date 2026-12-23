
export const LINK_KINDS = Object.freeze(['volume', 'link', 'database', 'network']);
export const HUB_APPS = 4, MAX_GROUP = 200, MAX_EVIDENCE = 5000;
const rank = kind => LINK_KINDS.indexOf(kind);
const DEFAULT_NETWORKS = new Set(['bridge', 'host', 'none']);
const SYSTEM_BIND = /^\/(?:proc|sys|dev|run|var\/run|var\/lib\/docker|var\/log|lib\/modules|usr\/share\/zoneinfo)(?:\/|$)|^\/etc\/(?:localtime|timezone|hosts|resolv\.conf|machine-id|passwd|group|os-release|ssl|ca-certificates|pki)(?:\/|$)/;
const trimSlash = path => path.replace(/\/+$/, '') || '/';
const sharedBind = path => path !== '/' && !SYSTEM_BIND.test(path);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const pairs = list => list.flatMap((first, index) => list.slice(index + 1).map(second => [first, second]));
const names = containers => containers.map(container => container.name);

function groupBy(containers, keysOf) {
  const groups = new Map();
  for (const container of containers) for (const key of new Set(keysOf(container))) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(container);
  }
  return [...groups].sort(([a], [b]) => byText(a, b));
}

function collector() {
  const links = new Map(), unowned = new Map();
  let evidence = 0, partial = false;
  const spend = () => { if (evidence >= MAX_EVIDENCE) { partial = true; return false; } evidence += 1; return true; };
  const add = (entries, key, create, kind, via, containers) => {
    if (!entries.has(key)) entries.set(key, create());
    const entry = entries.get(key), detail = kind + '\n' + via;
    if (!entry.details.has(detail)) entry.details.set(detail, { kind, via, containers: new Set() });
    for (const name of containers) entry.details.get(detail).containers.add(name);
    return entry;
  };
  const finish = entry => {
    const details = [...entry.details.values()].map(detail => ({ kind: detail.kind, via: detail.via, containers: [...detail.containers].sort(byText) }))
      .sort((a, b) => rank(a.kind) - rank(b.kind) || byText(a.via, b.via));
    return { kind: details[0].kind, via: details[0].via, details };
  };
  return {
    pair(first, second, kind, via, containers) {
      if (!spend()) return false;
      const appIds = [first, second].sort(byText);
      add(links, appIds.join('\n'), () => ({ appIds, details: new Map() }), kind, via, containers);
      return true;
    },
    free(container, appId, kind, via, containers) {
      if (!spend()) return false;
      add(unowned, container, () => ({ container, appIds: new Set(), details: new Map() }), kind, via, containers).appIds.add(appId);
      return true;
    },
    skip() { partial = true; },
    result(hubs) {
      return {
        links: [...links.values()].map(entry => { const { kind, via, details } = finish(entry); return { appIds: entry.appIds, kind, via, warns: kind !== 'network', details }; })
          .sort((a, b) => byText(a.appIds.join('\n'), b.appIds.join('\n'))),
        unowned: [...unowned.values()].map(entry => ({ container: entry.container, appIds: [...entry.appIds].sort(byText), ...finish(entry) })).sort((a, b) => byText(a.container, b.container)),
        hubs: hubs.sort((a, b) => byText(a.network, b.network)),
        partial,
      };
    },
  };
}

function members(group, ownerOf, collect) {
  const apps = new Map(), free = [];
  for (const container of group) {
    const appId = ownerOf.get(container);
    if (!appId) { free.push(container); continue; }
    if (!apps.has(appId)) apps.set(appId, []);
    apps.get(appId).push(container);
  }
  if (apps.size + free.length > MAX_GROUP) { collect.skip(); return null; }
  return { apps: [...apps].sort(([a], [b]) => byText(a, b)), free };
}

function tieFree(apps, free, via, collect) {
  return apps.every(([appId, owned]) => free.every(container => collect.free(container.name, appId, 'volume', via, names([...owned, container]))));
}

function tieTogether({ apps, free }, via, collect) {
  return pairs(apps).every(([[first, a], [second, b]]) => collect.pair(first, second, 'volume', via, names([...a, ...b]))) && tieFree(apps, free, via, collect);
}

function tieAcross(outer, inner, via, collect) {
  return outer.apps.every(([first, a]) => inner.apps.every(([second, b]) => first === second || collect.pair(first, second, 'volume', via, names([...a, ...b]))))
    && tieFree(outer.apps, inner.free, via, collect) && tieFree(inner.apps, outer.free, via, collect);
}

function volumes(containers, ownerOf, collect) {
  for (const [via, group] of groupBy(containers, container => container.volumes)) {
    const parts = members(group, ownerOf, collect);
    if (parts && !tieTogether(parts, via, collect)) return;
  }
}

function folders(containers, ownerOf, collect) {
  const mounts = new Map();
  for (const container of containers) {
    const writable = new Set(container.binds.filter(path => !container.readOnlyBinds?.includes(path)).map(trimSlash));
    for (const path of new Set(container.binds.map(trimSlash).filter(sharedBind))) {
      if (!mounts.has(path)) mounts.set(path, { path, order: path.replaceAll('/', '\0'), all: [], writable: [] });
      mounts.get(path).all.push(container);
      if (writable.has(path)) mounts.get(path).writable.push(container);
    }
  }
  const above = [];
  for (const { path, all, writable } of [...mounts.values()].sort((a, b) => byText(a.order, b.order))) {
    while (above.length && !path.startsWith(above.at(-1).path + '/')) above.pop();
    const here = members(all, ownerOf, collect), outer = members(writable, ownerOf, collect);
    if (here && !(tieTogether(here, path, collect) && above.every(folder => tieAcross(folder.outer, here, path, collect)))) return;
    if (outer) above.push({ path, outer });
  }
}

function dependencies(containers, ownerOf, collect) {
  const byContainer = new Map(containers.map(container => [container.name, container]));
  const byService = new Map(containers.filter(container => container.project && container.service).map(container => [container.project + '\n' + container.service, container]));
  for (const container of containers) {
    const appId = ownerOf.get(container);
    if (!appId) continue;
    const services = container.project ? container.dependsOn.map(service => byService.get(container.project + '\n' + service)) : [];
    for (const target of new Set([...container.links.map(name => byContainer.get(name)), ...services])) {
      if (!target || target === container) continue;
      const other = ownerOf.get(target), tied = [container.name, target.name];
      if (other === appId) continue;
      if (!(other ? collect.pair(appId, other, 'link', target.name, tied) : collect.free(target.name, appId, 'link', target.name, tied))) return;
    }
  }
}

function networks(containers, ownerOf, isDatabase, collect) {
  const hubs = [];
  const side = owned => ({ databases: owned.filter(isDatabase).map(container => container.name).sort(byText), clients: owned.some(container => !isDatabase(container)) });
  for (const [network, group] of groupBy(containers, container => container.networks.filter(name => !DEFAULT_NETWORKS.has(name)))) {
    const parts = members(group, ownerOf, collect);
    if (!parts) continue;
    if (parts.apps.length > HUB_APPS) { hubs.push({ network, appIds: parts.apps.map(([appId]) => appId) }); continue; }
    for (const [[first, a], [second, b]] of pairs(parts.apps)) {
      const left = side(a), right = side(b), tied = names([...a, ...b]);
      const reached = [...(right.clients ? left.databases : []), ...(left.clients ? right.databases : [])].sort(byText);
      if (!(reached.length ? collect.pair(first, second, 'database', reached[0], tied) : collect.pair(first, second, 'network', network, tied))) return hubs;
    }
    for (const [appId, owned] of parts.apps) {
      if (!side(owned).clients) continue;
      for (const free of parts.free.filter(isDatabase)) if (!collect.free(free.name, appId, 'database', free.name, names([...owned, free]))) return hubs;
    }
  }
  return hubs;
}

export function computeAppLinks(facts, containerOwner, isDatabase) {
  const containers = (Array.isArray(facts) ? facts : []).slice().sort((a, b) => byText(a.name, b.name));
  const ownerOf = new Map(containers.map(container => [container, containerOwner(container.name)?.siteId ?? null]));
  const databases = new Set(containers.filter(container => isDatabase(container)));
  const collect = collector();
  const sharing = containers.filter(container => !container.sharedMountIgnored);
  volumes(sharing, ownerOf, collect);
  dependencies(containers, ownerOf, collect);
  const hubs = networks(containers, ownerOf, container => databases.has(container), collect);
  folders(sharing, ownerOf, collect);
  return collect.result(hubs);
}

export function linksOfApp(view, appId) {
  const links = (view?.links || []).filter(link => link.appIds.includes(appId)).map(link => ({ ...link, otherAppId: link.appIds.find(other => other !== appId) }))
    .sort((a, b) => rank(a.kind) - rank(b.kind) || byText(a.otherAppId, b.otherAppId));
  return { links, unowned: (view?.unowned || []).filter(entry => entry.appIds.includes(appId)), hubs: (view?.hubs || []).filter(hub => hub.appIds.includes(appId)) };
}
