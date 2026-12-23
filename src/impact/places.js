import { isIP } from 'node:net';
import { db } from '../db.js';
import { config } from '../config.js';
import { hostResolver } from '../domains/check.js';
import { routingOf } from '../domains/facts.js';
import { cloudflareProxied } from '../moves/dns.js';
import { classify, canonicalAddress } from '../alerts/addresses.js';
import { dockLocation } from '../dock-location.js';
import { folderReads } from '../storage/folder.js';
import { RECONNECT_STATUS } from '../storage/rclone-state.js';
import { lastTestFailedAt } from '../storage/test-result.js';
import { targetMode } from '../storage.js';
import { sameLocation, targetSummary } from '../site-storage.js';

export const impactLimits = { readMs: 3000, keepMs: 60_000 };
const DISK_TYPES = new Set([0xef53, 0x58465342, 0x9123683e, 0x2fc12fc1, 0xf2f52010, 0xca451a4e, 0x794c7630, 0x3153464a, 0x52654973, 0x7366746e, 0x5346544e, 0x2011bab0, 0x4d44, 0x01021994]);
const CLOUD_DRIVES = new Set(['drive', 'onedrive', 'dropbox']);
const PROVIDER_HOST = /(?:^|\.)(?:r2\.cloudflarestorage\.com|backblazeb2\.com|wasabisys\.com|your-storagebox\.de|your-objectstorage\.com|digitaloceanspaces\.com|linodeobjects\.com|vultrobjects\.com|storage\.googleapis\.com|rsync\.net|s3\.[a-z]{2}-[a-z]{3}\.scw\.cloud)$/;
const AMAZON_HOST = /(?:^|\.)s3(?:-website|-fips|-external-1|-accelerate|-object-lambda|-accesspoint(?:-fips)?|express-[a-z0-9]+-az\d+)?(?:\.dualstack)?(?:[.-][a-z]{2,4}(?:-[a-z]+)+-\d+)?(?:\.vpce)?\.amazonaws\.com$/;

const reading = new Map(), kept = new Map();
async function limited(key, read) {
  if (!reading.has(key)) reading.set(key, Promise.resolve().then(read).catch(() => null).finally(() => reading.delete(key)));
  let timer;
  try { return await Promise.race([reading.get(key), new Promise(resolve => { timer = setTimeout(resolve, impactLimits.readMs, null); })]); }
  finally { clearTimeout(timer); }
}
async function lookUp(host) {
  const found = await hostResolver.lookup(host);
  if (found?.length) kept.set(host, { found, until: Date.now() + impactLimits.keepMs });
  return found;
}
async function addressesOf(host) {
  if (!host || isIP(host)) return host ? [host] : [];
  for (const [name, { until }] of kept) if (until <= Date.now()) kept.delete(name);
  const found = kept.get(host)?.found ?? await limited('host:' + host, () => lookUp(host));
  return [...new Set((found ?? []).map(canonicalAddress).filter(Boolean))];
}
const hostName = value => { const name = String(value ?? '').trim().toLowerCase().replace(/\.$/, ''); return canonicalAddress(name) ?? name; };
const urlHost = value => { try { return hostName(new URL(value).hostname); } catch { return ''; } };
const urlPort = value => { try { const url = new URL(value); return Number(url.port) || (url.protocol === 'http:' ? 80 : 443); } catch { return 443; } };
const onDisk = async folder => { const found = await limited('disk:' + folder, () => folderReads.statfs(folder)); return Boolean(found) && DISK_TYPES.has(Number(found.type) >>> 0); };

const usable = address => classify(address) !== 'refused';
const bytes = address => (isIP(address) === 4 && classify(address) === 'private' ? address.split('.').map(Number) : []);
const containerNetwork = address => { const [first, second] = bytes(address); return first === 172 && second >= 17 && second <= 31 || first === 10 && second === 88; };
const bridge = address => containerNetwork(address) || classify(address) === 'private' && /[.:]1$/.test(address);

function destinationRows() {
  const settings = new Map(db.prepare('SELECT target_id,settings FROM storage_target_settings').all().map(row => { try { return [row.target_id, JSON.parse(row.settings) ?? {}]; } catch { return [row.target_id, {}]; } }));
  const rows = db.prepare('SELECT id,name,host,host_key,auth_type,status FROM storage_targets').all().map(row => {
    const mode = targetMode(row), saved = settings.get(row.id) ?? {}, trouble = row.status === RECONNECT_STATUS ? 'sign_in' : lastTestFailedAt(row.id) ? 'away' : null, base = { id: row.id, name: row.name, mode, trouble };
    if (mode === 'folder') return { ...base, folder: saved.path ?? null };
    if (mode === 's3') return { ...base, host: urlHost(saved.endpoint), webPort: urlPort(saved.endpoint) };
    if (mode === 'rclone') return { ...base, host: saved.backend === 'webdav' ? urlHost(saved.endpoint) : hostName(saved.host), ...(saved.backend === 'webdav' ? { webPort: urlPort(saved.endpoint) } : {}), cloud: CLOUD_DRIVES.has(saved.backend), changedAt: saved.clientChangedAt ? String(saved.clientChangedAt) : null };
    return { ...base, host: hostName(row.host), hostKey: row.host_key.toLowerCase() };
  });
  const env = targetSummary('env');
  if (env) rows.push({ id: 'env', name: env.name, mode: env.mode, trouble: lastTestFailedAt('env') ? 'away' : null, ...(env.mode === 'local' ? { folder: config.backupDir } : { host: hostName(config.storage.host), hostKey: config.storage.hostKey.toLowerCase() }) });
  return rows;
}

async function readServer(row) {
  const host = hostName(row.host), facts = routingOf(row.id), reach = new Set((await addressesOf(host)).filter(usable));
  const scanned = (facts?.addresses ?? []).map(canonicalAddress).filter(address => address && usable(address)), addresses = new Set([...reach, ...scanned.filter(address => !bridge(address))]);
  return {
    ids: [row.id], hosts: new Set([host]), hostKeys: new Set([row.host_key.toLowerCase()]), scans: facts ? [facts] : [], addresses, reach, scanned: scanned.length > 0,
    joins: new Set([...addresses].filter(address => !containerNetwork(address))), proof: new Set(scanned.filter(address => !containerNetwork(address) && (classify(address) === 'public' || reach.has(address)))),
  };
}

const share = (one, other) => [...one].some(value => other.has(value));
function groupMachines(servers) {
  const machines = [];
  for (const server of servers) {
    for (const machine of machines.filter(entry => share(entry.hosts, server.hosts) || share(entry.joins, server.joins))) {
      server.ids.push(...machine.ids);
      server.scans = [...server.scans, ...machine.scans];
      for (const name of ['hosts', 'hostKeys', 'addresses', 'reach', 'joins', 'proof']) for (const value of machine[name]) server[name].add(value);
      server.scanned ||= machine.scanned;
      machines.splice(machines.indexOf(machine), 1);
    }
    machines.push(server);
  }
  return machines;
}

const routesOf = (machine, host) => machine.scans.flatMap(scan => scan.routes ?? []).filter(route => route.domains?.includes(host));
const holds = (machine, destination) => machine.hosts.has(destination.host) || routesOf(machine, destination.host).length > 0 || destination.addresses.some(address => machine.addresses.has(address));

export async function readPlaces() {
  const [servers, destinations] = await Promise.all([
    Promise.all(db.prepare('SELECT id,host,host_key FROM servers ORDER BY created_at,id').all().map(readServer)),
    Promise.all(destinationRows().map(async row => ('folder' in row
      ? { ...row, local: true, disk: Boolean(row.folder) && await onDisk(row.folder) }
      : { ...row, local: false, provider: Boolean(row.cloud) || PROVIDER_HOST.test(row.host) || AMAZON_HOST.test(row.host), addresses: await addressesOf(row.host) }))),
  ]);
  const machines = groupMachines(servers), dock = dockLocation(), dockMachine = machines.find(machine => machine.ids.includes(dock.serverId)) ?? null;
  for (const destination of destinations) destination.machine = destination.local ? (destination.disk ? dockMachine : null) : machines.find(machine => holds(machine, destination)) ?? null;
  return { machines, dockMachine, dockWhy: dock.why, destinations: new Map(destinations.map(destination => [destination.id, destination])) };
}

const GONE = Object.freeze({ place: 'gone' }), SAFE = Object.freeze({ place: 'safe' }), NEAR = Object.freeze({ place: 'safe', near: true });
const unknown = why => ({ place: 'unknown', why });

export function dockPlace({ dockMachine, dockWhy }, lost) {
  if (!dockMachine) return unknown(dockWhy);
  if (dockMachine === lost) return { place: 'here' };
  if (!lost.scanned) return unknown('scan');
  return share(lost.hostKeys, dockMachine.hostKeys) ? unknown('copies') : { place: 'elsewhere' };
}

const ownNetwork = destination => isIP(destination.host) === 0 && (!destination.host.includes('.') || destination.host.endsWith('.internal')) || destination.addresses.some(address => !usable(address) || containerNetwork(address));
const at = ({ addresses }, known) => addresses.length > 0 && addresses.every(address => known.has(address));
const upstreamHost = value => value.replace(/^[^/]*\/\//, '').replace(/:\d+$/, '');
const inContainers = ({ understood, containers = [], upstreams = [] }, proxies) => understood === true && containers.length > 0 && !containers.some(name => proxies.has(name))
  && (upstreams.length === 1 || upstreams.length > 1 && upstreams.every(value => containers.some(name => name.toLowerCase() === upstreamHost(value))));
function relayed(machine, { host, webPort }) {
  const routes = routesOf(machine, host);
  if (!webPort) return routes.some(route => !route.containers?.length);
  if (machine.scans.some(scan => scan.incomplete !== false || scan.notUnderstood?.length)) return true;
  const proxies = new Set(machine.scans.flatMap(scan => scan.proxies ?? []).map(proxy => proxy.container));
  if (webPort !== 80 && webPort !== 443 && machine.scans.some(scan => scan.containers?.some(container => !proxies.has(container.name) && container.published.includes(webPort)))) return false;
  return !routes.length || !routes.every(route => inContainers(route, proxies));
}
function provenMachine(destination, { machines, dockMachine }) {
  if (destination.local) return destination.disk ? dockMachine : null;
  return machines.find(machine => at(destination, machine.proof) && !relayed(machine, destination)) ?? null;
}
function whyUnproven(destination, { machines, dockWhy }) {
  if (destination.local) return !destination.disk ? 'mount' : dockWhy === 'scan' ? 'scan' : 'dock';
  if (!destination.addresses.length) return 'lookup';
  if (destination.addresses.some(cloudflareProxied)) return 'proxy';
  if (machines.some(machine => at(destination, machine.proof))) return 'relay';
  if (machines.some(machine => !machine.scanned && at(destination, machine.reach))) return 'scan';
  return ownNetwork(destination) || machines.some(machine => at(destination, machine.reach)) ? 'compare' : 'network';
}

export function placeOnMachine(destination, lost, facts) {
  if (destination.local) {
    if (!destination.disk) return unknown('mount');
    const dock = dockPlace(facts, lost);
    return dock.place === 'here' ? GONE : dock.place === 'elsewhere' ? SAFE : unknown(dock.why === 'scan' ? 'scan' : 'dock');
  }
  if (destination.provider) return SAFE;
  if (holds(lost, destination)) return GONE;
  if (lost.hostKeys.has(destination.hostKey)) return unknown('copies');
  if (!destination.addresses.length) return unknown('lookup');
  if (!lost.scanned) return unknown('scan');
  const other = provenMachine(destination, facts);
  if (!other) return unknown(whyUnproven(destination, facts));
  return share(other.hostKeys, lost.hostKeys) ? unknown('copies') : SAFE;
}

export function placeBesideStorage(destination, lost, facts) {
  if (sameLocation(destination.id, lost.id)) return GONE;
  const network = !destination.local && !lost.local, bucket = destination.cloud || destination.provider && destination.mode === 's3';
  if (network && !bucket && (destination.host === lost.host || destination.addresses.some(address => !cloudflareProxied(address) && lost.addresses.includes(address)))) return NEAR;
  if (destination.provider || lost.provider) return SAFE;
  if (destination.disk && lost.disk) return NEAR;
  if (network && destination.hostKey && destination.hostKey === lost.hostKey) return unknown('copies');
  if ([[destination, lost], [lost, destination]].some(([one, { machine }]) => machine && (one.local ? one.machine === machine : holds(machine, one)))) return NEAR;
  const [here, there] = [destination, lost].map(storage => provenMachine(storage, facts));
  if (!here) return unknown(whyUnproven(destination, facts));
  if (!there) return unknown(whyUnproven(lost, facts) === 'scan' ? 'scan' : 'origin');
  if (!here.scanned || !there.scanned) return unknown('scan');
  return share(here.hostKeys, there.hostKeys) ? unknown('copies') : SAFE;
}
