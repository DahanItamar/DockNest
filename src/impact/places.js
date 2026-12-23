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
const PROVIDER_HOST = /(?:^|\.)(?:r2\.cloudflarestorage\.com|backblazeb2\.com|wasabisys\.com|your-storagebox\.de|your-objectstorage\.com|digitaloceanspaces\.com|linodeobjects\.com|vultrobjects\.com|storage\.googleapis\.com|rsync\.net|s3\.[a-z0-9-]+\.scw\.cloud)$|(?:^|\.)s3[a-z0-9-]*\.(?:[a-z0-9-]+\.)*amazonaws\.com$/;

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
    if (mode === 's3') return { ...base, host: urlHost(saved.endpoint) };
    if (mode === 'rclone') return { ...base, host: saved.backend === 'webdav' ? urlHost(saved.endpoint) : hostName(saved.host), cloud: CLOUD_DRIVES.has(saved.backend), changedAt: saved.clientChangedAt ? String(saved.clientChangedAt) : null };
    return { ...base, host: hostName(row.host), hostKey: row.host_key.toLowerCase() };
  });
  const env = targetSummary('env');
  if (env) rows.push({ id: 'env', name: env.name, mode: env.mode, trouble: lastTestFailedAt('env') ? 'away' : null, ...(env.mode === 'local' ? { folder: config.backupDir } : { host: hostName(config.storage.host), hostKey: config.storage.hostKey.toLowerCase() }) });
  return rows;
}

async function readServer(row) {
  const host = hostName(row.host), facts = routingOf(row.id), looked = await addressesOf(host), seen = looked.filter(usable);
  const scanned = (facts?.addresses ?? []).map(canonicalAddress).filter(address => address && usable(address)), own = [...seen, ...scanned.filter(address => !bridge(address))];
  return {
    ids: [row.id], hosts: new Set([host]), hostKeys: new Set([row.host_key.toLowerCase()]), names: new Set((facts?.routes ?? []).flatMap(route => route.domains ?? [])),
    addresses: new Set(own), proof: new Set(own.filter(address => !containerNetwork(address))), scanned: scanned.length > 0, found: looked.length > 0,
  };
}

const share = (one, other) => [...one].some(value => other.has(value));
function groupMachines(servers) {
  const machines = [];
  for (const server of servers) {
    for (const machine of machines.filter(entry => share(entry.hosts, server.hosts) || share(entry.proof, server.proof))) {
      server.ids.push(...machine.ids);
      for (const name of ['hosts', 'hostKeys', 'names', 'addresses', 'proof']) for (const value of machine[name]) server[name].add(value);
      server.scanned ||= machine.scanned;
      server.found &&= machine.found;
      machines.splice(machines.indexOf(machine), 1);
    }
    machines.push(server);
  }
  return machines;
}

const holds = (machine, destination) => machine.hosts.has(destination.host) || destination.addresses.some(address => machine.addresses.has(address));

export async function readPlaces() {
  const [servers, destinations] = await Promise.all([
    Promise.all(db.prepare('SELECT id,host,host_key FROM servers ORDER BY created_at,id').all().map(readServer)),
    Promise.all(destinationRows().map(async row => ('folder' in row
      ? { ...row, local: true, disk: Boolean(row.folder) && await onDisk(row.folder) }
      : { ...row, local: false, provider: Boolean(row.cloud) || PROVIDER_HOST.test(row.host), addresses: await addressesOf(row.host) }))),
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

const isPublic = address => classify(address) === 'public' && !cloudflareProxied(address);
const isName = host => isIP(host) > 0 || host.includes('.') && !host.endsWith('.internal');
function provenApart(destination, { addresses, found }) {
  const own = [...addresses].filter(isPublic);
  return found && isName(destination.host) && destination.addresses.length > 0 && destination.addresses.every(address => isPublic(address) && own.some(other => isIP(other) === isIP(address)));
}
const obstacle = destination => (destination.addresses.some(cloudflareProxied) ? 'proxy' : destination.addresses.every(isPublic) ? 'compare' : 'network');

export function placeOnMachine(destination, lost, facts) {
  if (destination.local) {
    if (!destination.disk) return unknown('mount');
    const dock = dockPlace(facts, lost);
    return dock.place === 'here' ? GONE : dock.place === 'elsewhere' ? SAFE : unknown(dock.why === 'scan' ? 'scan' : 'dock');
  }
  if (destination.provider) return SAFE;
  if (holds(lost, destination) || lost.names.has(destination.host)) return GONE;
  if (lost.hostKeys.has(destination.hostKey)) return unknown('copies');
  if (!destination.addresses.length) return unknown('lookup');
  if (!lost.scanned) return unknown('scan');
  const other = facts.machines.find(machine => destination.addresses.every(address => machine.proof.has(address)));
  if (other) return !other.scanned ? unknown('scan') : share(other.hostKeys, lost.hostKeys) ? unknown('copies') : SAFE;
  if (provenApart(destination, lost)) return SAFE;
  const why = obstacle(destination);
  return unknown(why === 'compare' && !lost.found ? 'server' : why);
}

export function placeBesideStorage(destination, lost, facts) {
  if (sameLocation(destination.id, lost.id)) return GONE;
  const network = !destination.local && !lost.local, bucket = destination.cloud || destination.provider && destination.mode === 's3';
  if (network && !bucket && (destination.host === lost.host || destination.addresses.some(address => !cloudflareProxied(address) && lost.addresses.includes(address)))) return NEAR;
  if (destination.provider || lost.provider) return SAFE;
  if (destination.disk && lost.disk) return NEAR;
  if (destination.local && !destination.disk) return unknown('mount');
  if (network && destination.hostKey && destination.hostKey === lost.hostKey) return unknown('copies');
  const reasons = [];
  for (const [one, other] of [[destination, lost], [lost, destination]]) {
    if (!other.machine) continue;
    const found = placeOnMachine(one, other.machine, facts);
    if (found.place !== 'unknown') return found.place === 'gone' ? NEAR : SAFE;
    reasons.push(one === destination || ['scan', 'dock'].includes(found.why) ? found.why : 'compare');
  }
  if (network && provenApart(destination, { addresses: lost.addresses, found: true }) && provenApart(lost, { addresses: destination.addresses, found: true })) return SAFE;
  if (reasons.length) return unknown(reasons.find(why => why !== 'compare') ?? 'compare');
  return unknown(destination.disk ? (facts.dockWhy === 'scan' ? 'scan' : 'dock') : !destination.addresses.length ? 'lookup' : obstacle(destination));
}
