const ROOTFUL = Object.freeze({ engine: 'docker', rootless: false });
const NAME = { docker: 'Docker', podman: 'Podman' };

export const isRootful = runtime => !runtime || (runtime.engine === 'docker' && runtime.rootless === false);
export const runtimeOf = container => (container?.runtime && NAME[container.runtime.engine] ? container.runtime : ROOTFUL);
const same = (a, b) => a.engine === b.engine && Boolean(a.rootless) === Boolean(b.rootless) && (a.user ?? null) === (b.user ?? null) && (a.uid ?? null) === (b.uid ?? null);

export function engineLabel(runtime) {
  const value = runtime && NAME[runtime.engine] ? runtime : ROOTFUL;
  return NAME[value.engine] + (value.rootless ? ' rootless' + (value.user ? ', user ' + value.user : '') : '');
}
export function sharedRuntime(containers) {
  const found = [];
  for (const container of containers) { const runtime = runtimeOf(container); if (!found.some(known => same(known, runtime))) found.push(runtime); }
  return found.length > 1 ? { conflict: found } : { runtime: found[0] ?? ROOTFUL };
}
export const oneEngineMessage = name => `${name}'s containers run in two engines. Make two apps.`;
export function runtimeConfig(containers) {
  const { runtime } = sharedRuntime(containers);
  if (!runtime || isRootful(runtime)) return {};
  return { runtime: { engine: runtime.engine, rootless: Boolean(runtime.rootless), ...(runtime.rootless ? { user: runtime.user, uid: runtime.uid } : {}) } };
}
export function sortByEngine(groups, runtimeOfGroup) {
  return [...groups].sort((a, b) => engineLabel(runtimeOfGroup(a)).localeCompare(engineLabel(runtimeOfGroup(b)), 'en', { sensitivity: 'base' }));
}
export const groupRuntime = group => { const shared = sharedRuntime(group.containers ?? []); return shared.runtime ?? shared.conflict[0]; };

export const engineList = server => (Array.isArray(server?.capabilities?.engines) ? server.capabilities.engines : []);
export const podmanOnly = server => Boolean(server?.capabilities) && server.capabilities.docker == null && engineList(server).length > 0;

export function testServerProblem(site, server) {
  const runtime = site?.config?.runtime;
  if (!runtime || isRootful(runtime) || !server) return '';
  const found = engineList(server).find(engine => same(engine, runtime));
  if (!found) return `${server.name} does not run ${engineLabel(runtime)}. Pick a server that does, or run Test connection on ${server.name} first.`;
  if (runtime.rootless && found.cgroupDelegated !== true) return `This server cannot limit memory for user apps, so DockNest will not test there. Turn on memory and CPU delegation for user ${runtime.user} on ${server.name}, or pick another test server.`;
  return '';
}
export const UNSUPPORTED_NOW = 'Self-heal, Safe Edit and moves are not available for this engine yet.';
