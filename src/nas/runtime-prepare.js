import { posix } from 'node:path';
import { identityFor, sudoPrefix } from './command.js';
import { checkMountPath, computeMounts, MountRefused, UNRAID_TEMPLATES } from './mounts.js';
import { ensureRuntimeImage } from './runtime-image.js';
import { stoppedWaiting } from '../ssh-command.js';
import { wholeChoices } from '../mount-choices.js';

const LOOKING = new Set(['test', 'discover', 'readiness', 'plan', 'describe-containers', 'list-folders', 'domain-routes', 'key-scan', 'list-project-files', 'nas-template-restore', 'maintenance-sync']);
export const SKIPPED_BINDS = Object.freeze(['/etc/localtime', '/etc/timezone', '/etc/hosts', '/etc/hostname', '/etc/resolv.conf', '/var/run/docker.sock', '/run/docker.sock']);
const FOLDER_OPERATIONS = new Set(['readiness', 'plan', 'capture', 'capture-stream', 'list-folders', 'key-scan', 'move-facts', 'edit-load', 'edit-check', 'edit-prepare', 'edit-apply', 'edit-rollback', 'edit-finish']);
const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const LOCK_FOLDER = '/var/lib/docknest/incremental';
const takesAppLock = request => /^(maintenance|maintenance-sync|self-heal-restart|incremental-commit|incremental-discard|edit-.+)$/.test(request?.operation ?? '') || Boolean(request?.incremental);
const CACHE_MS = 5 * 60 * 1000;
const ready = new Map(), unshared = new Set();

const parent = path => (typeof path === 'string' && path.startsWith('/') ? posix.dirname(path) : null);
export function requestPaths(server, request, facts) {
  const config = request?.config && typeof request.config === 'object' ? request.config : {};
  const list = value => (Array.isArray(value) ? value : []);
  return [facts?.stagingBase, request?.stagingBase, config.stagingRoot, config.documentRoot, config.maintenance?.directory, ...list(request?.apps).map(app => app?.config?.maintenance?.directory),
    ...list(config.composeFiles).map(parent), ...list(config.configFiles).map(parent)].filter(value => typeof value === 'string');
}

async function mountSources(run, lead, names, wanted = '{{if eq .Type "bind"}}') {
  const sources = [];
  for (let i = 0; i < names.length; i += 20) {
    const out = await run([...lead, 'docker', 'inspect', '--format', `{{range .Mounts}}${wanted}{{.Source}}{{"\\n"}}{{end}}{{end}}`, ...names.slice(i, i + 20)]);
    if (out.code !== 0) throw new MountRefused('The app\'s folders could not be read from Docker.');
    sources.push(...String(out.stdout).split('\n').map(line => line.trim()).filter(Boolean));
  }
  return sources;
}
async function containerNames(run, lead, request) {
  const configured = Array.isArray(request?.config?.containers) ? request.config.containers : null;
  if (['maintenance', 'maintenance-sync'].includes(request?.operation)) return [];
  if (configured) return configured.filter(name => typeof name === 'string' && CONTAINER_NAME.test(name)).slice(0, 100);
  if (!LOOKING.has(request?.operation)) return [];
  const out = await run([...lead, 'docker', 'ps', '-aq', '--no-trunc']);
  return out.code === 0 ? String(out.stdout).split('\n').map(line => line.trim()).filter(line => /^[a-f0-9]{64}$/.test(line)).slice(0, 200) : [];
}

async function resolvedMount(run, lead, path, { nasKind, create }) {
  let out = await run([...lead, 'realpath', '-e', '--', path]);
  if (out.code !== 0 && create) {
    await run([...lead, 'mkdir', '-p', '-m', '700', '--', path]);
    out = await run([...lead, 'realpath', '-e', '--', path]);
  }
  if (out.code !== 0) throw new MountRefused('A folder the helper runtime needs does not exist on the server.');
  const resolved = checkMountPath(String(out.stdout).trim(), { nasKind });
  return resolved === path ? path : { src: resolved, dst: path };
}
const PAGE_SECONDS = 5, CAPTURE_SECONDS = 30;
export const hostSeconds = operation => (['capture', 'capture-stream', 'edit-load', 'edit-check', 'edit-prepare', 'edit-apply', 'edit-rollback', 'edit-finish'].includes(operation) ? CAPTURE_SECONDS : PAGE_SECONDS);
export async function listedSources({ run, identity, request }) {
  const names = (Array.isArray(request?.containers) ? request.containers : []).filter(name => typeof name === 'string' && CONTAINER_NAME.test(name)).slice(0, 30);
  try { return [...new Set(await mountSources(run, identity === 'sudo' ? sudoPrefix() : [], names, '{{if .Source}}'))].filter(path => path.startsWith('/') && !SKIPPED_BINDS.includes(path)); } catch (error) { if (error instanceof MountRefused) return []; throw error; }
}
export async function hostFolders({ run, identity, sources, seconds = PAGE_SECONDS }) {
  const lead = identity === 'sudo' ? sudoPrefix() : [], until = Date.now() + seconds * 1000;
  const ask = (...command) => run([...lead, 'timeout', '-s', 'KILL', String(Math.max(PAGE_SECONDS, Math.ceil((until - Date.now()) / 1000))), ...command]);
  const fresh = (await ask('stat', '--cached=never', '-c', '%F', '--', '/')).code === 0 ? ['--cached=never'] : [], filesystem = path => ask('stat', '-f', '-c', '%T', '--', path), reaches = (await filesystem('/')).code === 0;
  const look = path => ask('stat', '-L', ...fresh, '-c', '%F|%u|%g|%a', '--', path);
  const folders = [];
  for (let i = 0; i < sources.length; i += 4) folders.push(...await Promise.all(sources.slice(i, i + 4).map(async source => {
    const real = await ask('realpath', '-e', '--', source), reached = [124, 137].includes(real.code) || !reaches ? real : await filesystem(source), found = [124, 137].includes(reached.code) || (reaches && reached.code !== 0) ? reached : await look(source);
    return { source, ...(real.code === 0 ? { real: String(real.stdout).trim() } : {}), ...(found.code === 0 ? { stat: String(found.stdout).trim() } : [124, 137].includes(found.code) ? { silent: true } : {}) };
  })));
  const table = await run([...lead, 'cat', '/proc/self/mountinfo']);
  return table.code === 0 ? { mountinfo: String(table.stdout), folders } : null;
}
export async function computeRuntimeMounts({ server, request, run, identity, nasKind, absent = [] }) {
  const lead = identity === 'sudo' ? sudoPrefix() : [];
  const facts = typeof server.capabilities === 'string' ? (() => { try { return JSON.parse(server.capabilities); } catch { return null; } })() : server.capabilities;
  const left = new Set(wholeChoices(request?.config?.mountExclusions).map(item => item.source));
  const used = (await mountSources(run, lead, await containerNames(run, lead, request))).filter(path => !SKIPPED_BINDS.includes(path)), binds = used.filter(path => !left.has(path));
  absent.push(...left);
  const wanted = [...requestPaths(server, request, facts), ...binds];
  const own = new Set([facts?.stagingBase, request?.stagingBase, request?.config?.stagingRoot].filter(value => typeof value === 'string'));
  if (nasKind === 'unraid' && ['discover', 'nas-template-restore'].includes(request?.operation)) wanted.push(UNRAID_TEMPLATES);
  const looking = LOOKING.has(request?.operation);
  const allowed = [];
  for (const path of wanted) {
    try { allowed.push(await resolvedMount(run, lead, checkMountPath(path, { nasKind }), { nasKind, create: own.has(path) && !looking })); } catch (error) { if (!looking || !(error instanceof MountRefused)) throw error; if (binds.includes(path) && !absent.includes(path)) absent.push(path); }
  }
  if (takesAppLock(request)) {
    try { allowed.push(await resolvedMount(run, lead, LOCK_FOLDER, { nasKind, create: true })); unshared.delete(server.id); } catch (error) {
      if (!(error instanceof MountRefused)) throw error;
      if (!unshared.has(server.id)) console.warn(`Server ${server.id}: the folder for app locks cannot be made or shared, so steps on this server run without a shared lock.`);
      unshared.add(server.id);
    }
  }
  return computeMounts(allowed, { nasKind });
}

export async function prepareRuntime(server, request, options = {}, { connect, makeRunner }) {
  const { runtime, identity, nasKind } = identityFor(server);
  if (runtime !== 'container') return options;
  const client = await connect(server), stop = () => client.destroy();
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    options.signal?.throwIfAborted();
    const run = makeRunner(client);
    const key = server.id ?? null;
    let known = key ? ready.get(key) : null;
    if (!known || known.until < Date.now()) {
      try { known = { runId: (await ensureRuntimeImage({ client, run, identity })).runId }; } catch (error) { ready.delete(key); throw error; }
      if (key) ready.set(key, { runId: known.runId, until: Date.now() + CACHE_MS });
    }
    const withImage = { ...options, runtimeImageId: known.runId };
    if (Array.isArray(options.runtimeMounts)) return withImage;
    const absent = [], runtimeMounts = await computeRuntimeMounts({ server, request, run, identity, nasKind, absent });
    const sources = [...new Set([...absent, ...(request?.operation === 'list-folders' ? await listedSources({ run, identity, request }) : [])])].slice(0, 100), seconds = hostSeconds(request?.operation);
    const outside = sources.length && FOLDER_OPERATIONS.has(request?.operation) ? await hostFolders({ run: makeRunner(client, { timeoutMs: (seconds + 10) * 1000 }), identity, sources, seconds }) : null;
    return { ...withImage, runtimeMounts, ...(outside ? { hostFolders: outside } : {}) };
  } catch (error) { throw options.signal?.aborted ? stoppedWaiting() : Object.assign(error, { beforeCommand: true });
  } finally { options.signal?.removeEventListener('abort', stop); client.end(); }
}
export const forgetRuntime = serverId => ready.delete(serverId);
