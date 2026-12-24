import net from 'node:net';
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { db } from './db.js';
import { connect, remote } from './ssh.js';
import { config } from './config.js';
import { canonicalAddress, classify } from './alerts/addresses.js';
import { dockLocation } from './dock-location.js';
import { routingOf } from './domains/facts.js';
import { readPlaces } from './impact/places.js';

export const goneLimits = { tries: 2, tryMs: 7000, retryMs: 1000, lookupMs: 5000, answerMs: 20_000 };
const SILENT = new Set(['ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN']), NO_ROUTE = new Set(['ENETUNREACH', 'EADDRNOTAVAIL', 'EAFNOSUPPORT']), ANSWERED = new Set(['ECONNREFUSED', 'ECONNRESET']);
const stateOf = ({ code }) => (SILENT.has(code) ? 'silent' : NO_ROUTE.has(code) ? 'no_route' : ANSWERED.has(code) ? 'answered' : 'unclear');
export const edge = {
  lookup: async host => (await lookup(host, { all: true })).map(entry => entry.address),
  connect: (host, port, timeoutMs) => new Promise(resolve => {
    const socket = net.connect({ host, port }), done = state => { clearTimeout(timer); socket.destroy(); resolve(state); }, timer = setTimeout(done, timeoutMs, 'silent');
    socket.on('connect', () => done('open')).on('error', error => done(stateOf(error)));
  }),
  rebuilt: server => connect(server, { readyTimeout: 5000 }).then(client => { client.end(); return false; }, error => Boolean(error?.hostKeyRejected)),
  bootId: () => { try { return /^[0-9a-f-]{36}$/.exec(readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim())?.[0] ?? null; } catch { return null; } },
};

const refuse = (message, extra = {}) => { throw Object.assign(new Error(message), { status: 409, code: 'server_not_gone', ...extra }); };
const serverRow = serverId => db.prepare('SELECT * FROM servers WHERE id=?').get(serverId) ?? refuse('Server not found', { status: 404 });
const keep = "UPDATE jobs SET details=json_set(COALESCE(details,'{}'),";
const placeOf = ({ host, port, host_key: hostKey }) => {
  const dock = dockLocation().serverId, bootId = dock && serverRow(dock).host_key === hostKey ? edge.bootId() : null;
  return { host, port, hostKey, ...(bootId ? { bootId } : {}) };
};
export function recordServerAddresses(jobId, server) {
  const known = [], place = placeOf(server);
  return address => {
    if (known.some(entry => entry.address === address)) return;
    known.push({ ...place, address });
    db.prepare(`${keep}'$.serverAddresses',json(?)) WHERE id=? AND status='running'`).run(JSON.stringify(known), jobId);
  };
}
export const keepServerAddress = server => db.prepare(`${keep}'$.serverAddresses[#]',json(?)) WHERE status='recovery_required' AND site_id IN (SELECT id FROM sites WHERE server_id=?)`).run(JSON.stringify({ ...placeOf(server), address: null }), server.id);
const usedBy = job => `EXISTS(SELECT 1 FROM jobs r,json_each(r.details,'$.oldServerGone.locks') l WHERE r.type='restore' AND r.site_id=${job}.site_id AND l.value=${job}.id)`;
export const LOCK_NOT_USED = `NOT ${usedBy('jobs')}`;
export const lockUsed = jobId => Boolean(db.prepare(`SELECT 1 FROM jobs WHERE id=? AND ${usedBy('jobs')}`).get(jobId));
export const restoredCopy = jobId => db.prepare("SELECT json_extract(r.details,'$.targetServerId') AS serverId,r.finished_at AS at FROM jobs j JOIN jobs r ON r.site_id=j.site_id,json_each(CASE WHEN json_valid(r.details) THEN r.details ELSE '{}' END,'$.oldServerGone.locks') l WHERE j.id=? AND l.value=j.id AND r.type='restore' AND r.status='completed' ORDER BY r.finished_at DESC LIMIT 1").get(jobId);

function openLocks(siteId) {
  const jobs = db.prepare("SELECT id,type,status,json_extract(details,'$.moveId') AS move FROM jobs WHERE site_id=? AND type NOT IN ('site-move','restore-test') AND status IN ('queued','running','recovery_required') ORDER BY id").all(siteId);
  if (jobs.some(job => job.status !== 'recovery_required')) refuse('Another job of this app is queued or running. Wait until it ends, then try again.');
  if (!jobs.length) refuse('This app does not wait for recovery any more. Close this window and start the restore again.');
  if (jobs.some(job => job.move)) refuse('This app is locked by a backup that belongs to a move. Open the move on the Map and choose how to end it.');
  if (jobs.some(job => job.type !== 'backup')) refuse('A restore of this app stopped part way. Choose Review recovery for that job first.');
  return jobs.map(job => job.id);
}
function requireAdministrator(userId) {
  if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='admin' AND disabled=0").get(userId)) refuse('Administrator access required.', { status: 403, publicCode: 'ADMIN_REQUIRED' });
}

async function requireAnswer(server) {
  const stop = AbortSignal.timeout(goneLimits.answerMs), late = new Promise((_resolve, reject) => stop.addEventListener('abort', () => reject(new Error('No answer in time')), { once: true }));
  try { await Promise.race([remote(server, { operation: 'test' }, undefined, undefined, { signal: stop }), late]); }
  catch { refuse(`${server.name} did not answer DockNest, so the problem may be the connection of DockNest itself. Nothing was restored. Open Servers and test the connection to ${server.name}, then try again.`); }
}
const lookUp = host => Promise.race([edge.lookup(host).catch(() => []), wait(goneLimits.lookupMs, [], { ref: false })]);
async function attempt(address, port) {
  for (const end = performance.now() + goneLimits.tryMs; ;) {
    const state = await edge.connect(address, port, Math.max(1, end - performance.now())), left = end - performance.now();
    if (state !== 'silent' || left <= 0) return state;
    await wait(Math.min(left, goneLimits.retryMs));
  }
}
async function probe(address, port) {
  for (let tries = 1; ; tries++) {
    const state = await attempt(address, port);
    if (state !== 'silent' || tries >= goneLimits.tries) return state;
    await wait(goneLimits.retryMs);
  }
}
const plain = address => canonicalAddress(address) ?? address;
const share = (one, other) => [...one].some(value => other.has(value));
const isPublic = address => classify(address) === 'public';
function entryOf(server, { host, port, hostKey }, found, scanned, earlier = false) {
  const dialed = new Set(found.map(plain));
  return { server, host, port: port || 22, hostKey: hostKey.toLowerCase(), found: [...new Set(found)], dialed, scanned, public: new Set([...dialed, ...scanned].filter(isPublic)), earlier };
}
const scannedOf = serverId => new Set((routingOf(serverId)?.addresses ?? []).map(plain).filter(address => classify(address) !== 'refused'));
const currentEntry = async server => entryOf(server, { ...server, hostKey: server.host_key }, await lookUp(server.host), scannedOf(server.id));
const keptPlaces = siteId => db.prepare("SELECT DISTINCT a.value FROM jobs j,json_each(j.details,'$.serverAddresses') a WHERE j.site_id=? AND j.type='backup' AND j.status='recovery_required'").all(siteId).map(row => JSON.parse(row.value));
async function earlierEntries(kept, old) {
  const entries = await Promise.all(kept.map(async place => {
    const found = place.address ? [place.address] : await lookUp(place.host);
    if (!found.length && !kept.some(({ host, address }) => address && host === place.host)) refuse(`DockNest could not look up an earlier address of ${old.server.name}, so it cannot tell whether the old server is gone. Nothing was restored. Check the DNS that DockNest uses, then try again.`);
    return entryOf(old.server, place, found, old.scanned, true);
  }));
  return entries.filter(entry => entry.found.length);
}
function sameMachine(one, other) {
  if (![one, other].every(entry => /^[0-9a-f]{64}$/.test(entry.hostKey)) || one.hostKey === other.hostKey) return true;
  if (one.host !== other.host && !share(one.dialed, other.dialed) && !share(one.public, other.public)) return false;
  return one.port === other.port || !one.scanned.size || !other.scanned.size || share(one.scanned, other.scanned);
}
function machineOf(start, entries) {
  const machine = new Set(start);
  for (const one of machine) for (const other of entries) if (sameMachine(one, other)) machine.add(other);
  return [...machine];
}
const storagePort = ({ id, webPort }) => webPort ?? (id === 'env' ? config.storage.port
  : db.prepare("SELECT CASE t.auth_type WHEN 'rclone' THEN COALESCE(json_extract(s.settings,'$.port'),445) ELSE t.port END AS port FROM storage_targets t LEFT JOIN storage_target_settings s ON s.target_id=t.id WHERE t.id=?").get(id)?.port);
async function survey(siteId, targetId) {
  const { server_id: oldId } = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId), { name } = serverRow(oldId);
  if (oldId === targetId) refuse(`${name} is the server this app was on. Choose another server.`);
  const itself = () => refuse(`DockNest itself runs on ${name}, so that server is not gone. Nothing was restored. Choose Review recovery for this app. If DockNest cannot sign in to the server, check SSH there first.`);
  const kept = keptPlaces(siteId), bootId = edge.bootId();
  if (bootId && kept.some(place => place.bootId === bootId)) itself();
  const target = serverRow(targetId), entries = await Promise.all(db.prepare('SELECT * FROM servers ORDER BY created_at,id').all().map(currentEntry));
  const entry = serverId => entries.find(({ server }) => server.id === serverId) ?? refuse('The list of servers changed while DockNest was checking. Try again.');
  const old = entry(oldId), here = entry(targetId), there = machineOf([old, ...await earlierEntries(kept, old)], entries);
  if (there.includes(here)) refuse(`${target.name} and ${name} look like the same machine: they share an address or an SSH host key. Choose another server.`);
  for (const { server, found } of [here, ...there]) if (!found.length) refuse(`DockNest could not look up the address of ${server.name}, so it cannot tell whether the old server is gone. Nothing was restored. Check the DNS that DockNest uses, then try again.`);
  const dock = entries.find(({ server }) => server.id === dockLocation().serverId);
  if (there.includes(dock)) itself();
  return { old: old.server, target, there, ...await connectionProof(entries, there, here, dock) };
}
async function connectionProof(entries, there, here, dock) {
  const beside = machineOf([here], entries), every = (machine, kind) => machine.every(({ dialed }) => [...dialed].every(address => classify(address) === kind));
  const proven = every([here], 'public') && !beside.includes(dock), oldPrivate = every(there, 'private');
  if (proven && every(there, 'public')) return { witnesses: null, connection: 'ok' };
  if (oldPrivate && every([here], 'private')) return { witnesses: null, connection: 'warn' };
  const near = new Set([...there, ...beside, ...(dock ? machineOf([dock], entries) : [])]), nearIds = [...near].map(({ server }) => server.id);
  const storages = [...(await readPlaces()).destinations.values()].filter(({ host, machine }) => host && !machine?.ids.some(serverId => nearIds.includes(serverId)));
  const known = [...entries.filter(entry => !near.has(entry)), ...await Promise.all(storages.map(async storage => ({ port: storagePort(storage), found: await lookUp(storage.host) })))];
  const outside = address => classify(plain(address)) === (proven || oldPrivate ? 'private' : 'public');
  const witnesses = known.map(({ port, found }) => ({ port, unknown: !found.length, addresses: found.filter(outside) })).filter(({ unknown, addresses }) => unknown || addresses.length);
  return { witnesses, connection: witnesses.length ? 'ok' : 'confirm' };
}
async function requireWitness({ witnesses, old }) {
  if (!witnesses) return;
  const answers = witnesses.flatMap(({ addresses, port }) => addresses.map(async address => { if (await attempt(address, port) !== 'open') throw new Error('No answer'); }));
  await Promise.any(answers).catch(() => refuse(`DockNest could not prove that its own connection works, so ${old.name} may only look gone. Nothing was restored. Check the internet and VPN connection of DockNest, or confirm that you checked this yourself.`, { publicCode: 'connection_unproven' }));
}
export const connectionState = (siteId, targetId) => survey(siteId, targetId).then(result => result.connection, () => 'warn');

export async function requireOldServerGone(siteId, targetId, connectionUnproven = false) {
  const found = await survey(siteId, targetId), { old, target, there } = found, proof = () => (connectionUnproven ? null : requireWitness(found));
  const places = there.flatMap(entry => entry.found.map(address => ({ ...entry, address }))).filter((place, index, all) => all.findIndex(({ address, port }) => address === place.address && port === place.port) === index);
  const [states, doubt] = await Promise.all([Promise.all(places.map(({ address, port }) => probe(address, port))), proof()?.catch(error => error)]);
  const answered = places[states.findIndex(state => ['open', 'answered'].includes(state))];
  if (answered && await edge.rebuilt({ ...answered.server, host: answered.address, port: answered.port, host_key: answered.hostKey })) refuse(`DockNest found a server at ${answered.earlier ? 'an earlier' : 'the'} address of ${old.name}, but its SSH host key is different. It may have been rebuilt. A server answers there, so it does not count as gone, and nothing was restored. The Recovery Guide says how to restore the app without DockNest.`);
  if (answered) refuse(`${old.name} answered${answered.earlier ? ' at an earlier address' : answered.server.id === old.id ? '' : ` as ${answered.server.name}`}, so it is not gone. Nothing was restored. Choose Review recovery for this app. If DockNest cannot sign in to the server, check SSH there first.`);
  if (!states.includes('silent') || states.includes('unclear')) refuse(`DockNest could not tell whether ${old.name} is gone, because the check failed on the side of DockNest. Nothing was restored. Check the network of DockNest, then try again.`);
  if (doubt) throw doubt;
  await Promise.all([requireAnswer(target), proof()]);
}

export async function startOldServerCheck(siteId, targetId) {
  openLocks(siteId);
  const { server_id: serverId } = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId), target = serverRow(targetId);
  if (serverId !== targetId) await requireAnswer(target);
}
const seen = siteId => JSON.stringify([db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId), db.prepare('SELECT id,host,port,host_key FROM servers ORDER BY id').all()]);
export async function confirmOldServerGone(siteId, targetId, actor, connectionUnproven = false) {
  requireAdministrator(actor);
  const locks = openLocks(siteId), before = seen(siteId), { server_id: serverId } = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId);
  await requireOldServerGone(siteId, targetId, connectionUnproven);
  return {
    details: { serverId, locks, ...(connectionUnproven ? { connectionUnproven } : {}) },
    requireUnchanged() {
      requireAdministrator(actor);
      if (openLocks(siteId).join() !== locks.join() || seen(siteId) !== before) refuse('The app or a server was changed while DockNest was checking. Nothing was restored. Try again.');
    },
  };
}
