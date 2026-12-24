import { posix } from 'node:path';
import { identityFor, sudoPrefix } from './command.js';
import { checkMountPath, computeMounts, MountRefused, UNRAID_TEMPLATES } from './mounts.js';
import { ensureRuntimeImage } from './runtime-image.js';
import { stoppedWaiting } from '../ssh-command.js';

const LOOKING = new Set(['test', 'discover', 'readiness', 'plan', 'describe-containers', 'list-folders', 'domain-routes', 'key-scan', 'list-project-files', 'nas-template-restore', 'maintenance-sync']);
export const SKIPPED_BINDS = Object.freeze(['/etc/localtime', '/etc/timezone', '/etc/hosts', '/etc/hostname', '/etc/resolv.conf', '/var/run/docker.sock', '/run/docker.sock']);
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

async function bindSources(run, lead, names) {
  const sources = [];
  for (let i = 0; i < names.length; i += 20) {
    const out = await run([...lead, 'docker', 'inspect', '--format', '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}{{"\\n"}}{{end}}{{end}}', ...names.slice(i, i + 20)]);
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
export async function computeRuntimeMounts({ server, request, run, identity, nasKind }) {
  const lead = identity === 'sudo' ? sudoPrefix() : [];
  const facts = typeof server.capabilities === 'string' ? (() => { try { return JSON.parse(server.capabilities); } catch { return null; } })() : server.capabilities;
  const binds = (await bindSources(run, lead, await containerNames(run, lead, request))).filter(path => !SKIPPED_BINDS.includes(path));
  const wanted = [...requestPaths(server, request, facts), ...binds];
  const own = new Set([facts?.stagingBase, request?.stagingBase, request?.config?.stagingRoot].filter(value => typeof value === 'string'));
  if (nasKind === 'unraid' && ['discover', 'nas-template-restore'].includes(request?.operation)) wanted.push(UNRAID_TEMPLATES);
  const looking = LOOKING.has(request?.operation);
  const allowed = [];
  for (const path of wanted) {
    try { allowed.push(await resolvedMount(run, lead, checkMountPath(path, { nasKind }), { nasKind, create: own.has(path) && !looking })); } catch (error) { if (!looking || !(error instanceof MountRefused)) throw error; }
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
    return { ...withImage, runtimeMounts: await computeRuntimeMounts({ server, request, run, identity, nasKind }) };
  } catch (error) { throw options.signal?.aborted ? stoppedWaiting() : Object.assign(error, { beforeCommand: true });
  } finally { options.signal?.removeEventListener('abort', stop); client.end(); }
}
export const forgetRuntime = serverId => ready.delete(serverId);
