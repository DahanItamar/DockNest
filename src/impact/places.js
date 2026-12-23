import { isIP } from 'node:net';
import { db } from '../db.js';
import { config } from '../config.js';
import { hostResolver } from '../domains/check.js';
import { routingOf } from '../domains/facts.js';
import { classify } from '../alerts/addresses.js';
import { dockServerId } from '../dock-location.js';
import { folderReads } from '../storage/folder.js';
import { RECONNECT_STATUS } from '../storage/rclone-state.js';
import { lastTestFailedAt } from '../storage/test-result.js';
import { targetMode } from '../storage.js';
import { sameLocation, targetSummary } from '../site-storage.js';

export const impactLimits = { readMs: 3000 };
const DISK_TYPES = new Set([0xef53, 0x58465342, 0x9123683e, 0x2fc12fc1, 0xf2f52010, 0xca451a4e, 0x794c7630, 0x3153464a, 0x52654973, 0x7366746e, 0x5346544e, 0x2011bab0, 0x4d44, 0x01021994]);
const CLOUD_DRIVES = new Set(['drive', 'onedrive', 'dropbox']);
const PROVIDER_HOST = /(?:^|\.)(?:r2\.cloudflarestorage\.com|backblazeb2\.com|wasabisys\.com|your-storagebox\.de|rsync\.net)$|(?:^|\.)s3[a-z0-9-]*\.(?:[a-z0-9-]+\.)*amazonaws\.com$/;

const reading = new Map();
async function limited(key, read) {
  if (!reading.has(key)) reading.set(key, Promise.resolve().then(read).catch(() => null).finally(() => reading.delete(key)));
  let timer;
  try { return await Promise.race([reading.get(key), new Promise(resolve => { timer = setTimeout(resolve, impactLimits.readMs, null); })]); }
  finally { clearTimeout(timer); }
}
const hostName = value => String(value ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const usable = addresses => (addresses ?? []).map(hostName).filter(address => classify(address) !== 'refused');
const addressesOf = async host => (host ? (isIP(host) ? [host] : await limited('host:' + host, () => hostResolver.lookup(host))) : null) ?? [];
const urlHost = value => { try { return hostName(new URL(value).hostname); } catch { return ''; } };
const onDisk = async folder => { const found = await limited('disk:' + folder, () => folderReads.statfs(folder)); return Boolean(found) && DISK_TYPES.has(Number(found.type) >>> 0); };

function destinationRows() {
  const settings = new Map(db.prepare('SELECT target_id,settings FROM storage_target_settings').all().map(row => { try { return [row.target_id, JSON.parse(row.settings) ?? {}]; } catch { return [row.target_id, {}]; } }));
  const rows = db.prepare('SELECT id,name,host,host_key,auth_type,status FROM storage_targets').all().map(row => {
    const mode = targetMode(row), saved = settings.get(row.id) ?? {}, trouble = row.status === RECONNECT_STATUS ? 'sign_in' : lastTestFailedAt(row.id) ? 'away' : null, base = { id: row.id, name: row.name, mode, trouble };
    if (mode === 'folder') return { ...base, folder: saved.path ?? null };
    if (mode === 's3') return { ...base, host: urlHost(saved.endpoint) };
    if (mode === 'rclone') return { ...base, host: saved.backend === 'webdav' ? urlHost(saved.endpoint) : hostName(saved.host), cloud: CLOUD_DRIVES.has(saved.backend) };
    return { ...base, host: hostName(row.host), hostKey: row.host_key.toLowerCase() };
  });
  const env = targetSummary('env');
  if (env) rows.push({ id: 'env', name: env.name, mode: env.mode, trouble: lastTestFailedAt('env') ? 'away' : null, ...(env.mode === 'local' ? { folder: config.backupDir } : { host: hostName(config.storage.host), hostKey: config.storage.hostKey.toLowerCase() }) });
  return rows;
}

function groupMachines(servers) {
  const machines = [];
  for (const server of servers) {
    const same = machines.filter(machine => machine.hosts.has(server.host) || server.addresses.some(address => machine.addresses.has(address)));
    const joined = { ids: [server.id], hosts: new Set([server.host]), addresses: new Set(server.addresses), hostKeys: new Set([server.hostKey]), scanned: server.scanned };
    for (const machine of same) {
      joined.ids.push(...machine.ids);
      for (const name of ['hosts', 'addresses', 'hostKeys']) for (const value of machine[name]) joined[name].add(value);
      joined.scanned ||= machine.scanned;
      machines.splice(machines.indexOf(machine), 1);
    }
    machines.push(joined);
  }
  return machines;
}

const holds = (machine, destination) => machine.hosts.has(destination.host) || destination.addresses.some(address => machine.addresses.has(address));

export async function readPlaces() {
  const [servers, destinations] = await Promise.all([
    Promise.all(db.prepare('SELECT id,host,host_key FROM servers').all().map(async row => {
      const host = hostName(row.host), recorded = usable(routingOf(row.id)?.addresses);
      return { id: row.id, host, hostKey: row.host_key.toLowerCase(), addresses: [...recorded, ...usable(await addressesOf(host))], scanned: recorded.length > 0 };
    })),
    Promise.all(destinationRows().map(async row => ('folder' in row
      ? { ...row, local: true, disk: Boolean(row.folder) && await onDisk(row.folder) }
      : { ...row, local: false, provider: Boolean(row.cloud) || PROVIDER_HOST.test(row.host), addresses: await addressesOf(row.host) }))),
  ]);
  const machines = groupMachines(servers), dock = dockServerId(), dockMachine = machines.find(machine => machine.ids.includes(dock)) ?? null;
  for (const destination of destinations) destination.machine = destination.local ? (destination.disk ? dockMachine : null) : machines.find(machine => holds(machine, destination)) ?? null;
  return { machines, dockMachine, destinations: new Map(destinations.map(destination => [destination.id, destination])) };
}

export function dockPlace({ dockMachine }, lost) {
  if (!dockMachine) return 'unknown';
  if (dockMachine === lost) return 'here';
  return [...lost.hostKeys].some(key => dockMachine.hostKeys.has(key)) ? 'unknown' : 'elsewhere';
}

const dockerNetwork = address => { const [first, second] = address.split('.').map(Number); return isIP(address) === 4 && first === 172 && second >= 17 && second <= 31; };
export function placeOnMachine(destination, lost, dock) {
  if (destination.local) return destination.disk ? { here: 'gone', elsewhere: 'safe', unknown: 'unknown' }[dock] : 'unknown';
  if (holds(lost, destination)) return 'gone';
  if (destination.hostKey && lost.hostKeys.has(destination.hostKey)) return 'unknown';
  if (destination.provider) return 'safe';
  if (!lost.scanned || !destination.addresses.length) return 'unknown';
  const known = [...lost.addresses].some(address => classify(address) === 'public');
  const apart = address => { const kind = classify(address); return kind === 'public' ? known : kind === 'private' && (dock === 'elsewhere' || !dockerNetwork(address)); };
  return destination.addresses.every(apart) ? 'safe' : 'unknown';
}

export function placeBesideStorage(destination, lost) {
  if (sameLocation(destination.id, lost.id)) return { place: 'gone' };
  if (destination.local && !destination.disk) return { place: lost.provider ? 'safe' : 'unknown' };
  if (destination.local && lost.local) return { place: 'safe', near: true };
  if (destination.cloud || lost.cloud || (destination.provider && destination.mode === 's3')) return { place: 'safe' };
  if (lost.local && !lost.disk) return { place: destination.provider ? 'safe' : 'unknown' };
  if (destination.machine && destination.machine === lost.machine) return { place: 'safe', near: true };
  if (destination.local || lost.local) return { place: 'safe' };
  if (destination.host === lost.host || destination.addresses.some(address => lost.addresses.includes(address)) || (destination.hostKey && destination.hostKey === lost.hostKey)) return { place: 'safe', near: true };
  if (destination.provider || lost.provider) return { place: 'safe' };
  return { place: destination.addresses.length && lost.addresses.length ? 'safe' : 'unknown' };
}
