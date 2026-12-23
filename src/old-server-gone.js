import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { db } from './db.js';
import { connect, remote } from './ssh.js';
import { canonicalAddress } from './alerts/addresses.js';
import { readPlaces } from './impact/places.js';

export const goneLimits = { tries: 2, tryMs: 7000, retryMs: 1000, lookupMs: 5000, answerMs: 20_000 };
const SILENT = new Set(['ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN']), NO_ROUTE = new Set(['ENETUNREACH', 'EADDRNOTAVAIL', 'EAFNOSUPPORT']), ANSWERED = new Set(['ECONNREFUSED', 'ECONNRESET']);
const stateOf = ({ code }) => (SILENT.has(code) ? 'silent' : NO_ROUTE.has(code) ? 'no_route' : ANSWERED.has(code) ? 'answered' : 'unclear');
export const edge = {
  lookup: async host => (await lookup(host, { all: true })).map(entry => entry.address),
  connect: (host, port, timeoutMs) => new Promise(resolve => {
    const socket = net.connect({ host, port }), done = state => { clearTimeout(timer); socket.destroy(); resolve(state); }, timer = setTimeout(done, timeoutMs, 'silent');
    socket.on('connect', () => done('answered')).on('error', error => done(stateOf(error)));
  }),
  rebuilt: server => connect(server, { readyTimeout: 5000 }).then(client => { client.end(); return false; }, error => Boolean(error?.hostKeyRejected)),
};

const refuse = (message, extra = {}) => { throw Object.assign(new Error(message), { status: 409, code: 'server_not_gone', ...extra }); };
const serverRow = serverId => db.prepare('SELECT * FROM servers WHERE id=?').get(serverId) ?? refuse('Server not found', { status: 404 });
const usedBy = job => `EXISTS(SELECT 1 FROM jobs r,json_each(r.details,'$.oldServerGone.locks') l WHERE r.type='restore' AND r.site_id=${job}.site_id AND l.value=${job}.id)`;
export const LOCK_NOT_USED = `NOT ${usedBy('jobs')}`;
export const lockUsed = jobId => Boolean(db.prepare(`SELECT 1 FROM jobs WHERE id=? AND ${usedBy('jobs')}`).get(jobId));
export const restoredCopy = jobId => db.prepare("SELECT json_extract(r.details,'$.targetServerId') AS serverId,r.finished_at AS at FROM jobs j JOIN jobs r ON r.site_id=j.site_id,json_each(r.details,'$.oldServerGone.locks') l WHERE j.id=? AND l.value=j.id AND r.type='restore' AND r.status='completed' ORDER BY r.finished_at DESC LIMIT 1").get(jobId);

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
async function addressesOf(server) {
  const found = await Promise.race([edge.lookup(server.host).catch(() => []), wait(goneLimits.lookupMs, [], { ref: false })]);
  if (!found.length) refuse(`DockNest could not look up the address of ${server.name}, so it cannot tell whether the old server is gone. Nothing was restored. Check the DNS that DockNest uses, then try again.`);
  return [...new Set(found)];
}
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
async function machinesOf(old, target) {
  if (old.id === target.id) refuse(`${old.name} is the server this app was on. Choose another server.`);
  const { machines } = await readPlaces(), find = server => machines.find(machine => machine.ids.includes(server.id)) ?? refuse('The list of servers changed while DockNest was checking. Try again.');
  const there = find(old), here = find(target);
  const same = () => refuse(`${target.name} and ${old.name} look like the same machine: they share an address or an SSH host key. Choose another server.`);
  if (there === here || share(there.hostKeys, here.hostKeys)) same();
  const entries = machines.filter(machine => share(machine.hostKeys, there.hostKeys)).flatMap(machine => machine.ids).map(serverRow);
  const [taken, ...found] = await Promise.all([target, ...entries].map(addressesOf));
  if (share(found.flat().map(plain), new Set(taken.map(plain)))) same();
  return entries.flatMap((server, index) => found[index].map(address => ({ server, address })));
}

export async function requireOldServerGone(siteId, targetId) {
  const old = serverRow(db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId)?.server_id), target = serverRow(targetId);
  const places = await machinesOf(old, target), states = await Promise.all(places.map(({ server, address }) => probe(address, server.port || 22)));
  const answered = places[states.indexOf('answered')]?.server;
  if (answered && await edge.rebuilt(answered)) refuse(`DockNest found a server at the address of ${old.name}, but its SSH host key is different. It may have been rebuilt. A server answers there, so it does not count as gone, and nothing was restored. The Recovery Guide says how to restore the app without DockNest.`);
  if (answered) refuse(`${old.name} answered${answered.id === old.id ? '' : ` as ${answered.name}`}, so it is not gone. Nothing was restored. Choose Review recovery for this app. If DockNest cannot sign in to the server, check SSH there first.`);
  if (!states.includes('silent') || states.includes('unclear')) refuse(`DockNest could not tell whether ${old.name} is gone, because the check failed on the side of DockNest. Nothing was restored. Check the network of DockNest, then try again.`);
  await requireAnswer(target);
}

export async function startOldServerCheck(siteId, targetId) {
  openLocks(siteId);
  const { server_id: serverId } = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId), target = serverRow(targetId);
  if (serverId !== targetId) await requireAnswer(target);
}
const seen = siteId => JSON.stringify([db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId), db.prepare('SELECT id,host,port,host_key FROM servers ORDER BY id').all()]);
export async function confirmOldServerGone(siteId, targetId, actor) {
  requireAdministrator(actor);
  const locks = openLocks(siteId), before = seen(siteId), { server_id: serverId } = db.prepare('SELECT server_id FROM sites WHERE id=?').get(siteId);
  await requireOldServerGone(siteId, targetId);
  return {
    details: { serverId, locks },
    requireUnchanged() {
      requireAdministrator(actor);
      if (openLocks(siteId).join() !== locks.join() || seen(siteId) !== before) refuse('The app or a server was changed while DockNest was checking. Nothing was restored. Try again.');
    },
  };
}
