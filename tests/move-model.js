import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const directory = await mkdtemp(join(tmpdir(), 'docknest-move-model-'));
Object.assign(process.env, { DATA_DIR: directory, BACKUP_DIR: join(directory, 'backups'), BACKUP_STORAGE: 'local', MASTER_KEY_FILE: join(directory, 'master.key'), SETUP_TOKEN_FILE: join(directory, 'setup.token'), SECURE_COOKIES: 'false', NODE_ENV: 'test', APP_ORIGIN: 'http://127.0.0.1:3000' });
await writeFile(process.env.MASTER_KEY_FILE, randomBytes(32).toString('base64'));
await mkdir(process.env.BACKUP_DIR, { recursive: true });

const RealDate = Date, realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout, realTimeout = AbortSignal.timeout.bind(AbortSignal);
let clock = RealDate.now(), exploring = false;
const longTimers = new Set(), stopLimits = new Set();
class ModelDate extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(clock); }
  static now() { return clock; }
}
globalThis.setTimeout = (callback, delay, ...args) => {
  if (!exploring || !(delay >= 100_000)) return realSetTimeout(callback, delay, ...args);
  const timer = { callback }; longTimers.add(timer); return timer;
};
globalThis.clearTimeout = timer => { if (!longTimers.delete(timer)) realClearTimeout(timer); };
AbortSignal.timeout = delay => {
  if (!exploring) return realTimeout(delay);
  const controller = new AbortController(); stopLimits.add(controller); return controller.signal;
};

const { db } = await import('../src/db.js');
const { claimJob, executeJob, movingSite } = await import('../src/engine.js');
const { jobClaimable } = await import('../src/job-claim.js');
const { moveActive } = await import('../src/installs.js');
const moves = await import('../src/moves/engine.js');
const { TERMINAL_STATES } = await import('../src/moves/state.js');
const { dnsResolver } = await import('../src/moves/dns.js');
const cloudflare = await import('../src/moves/cloudflare.js');
const { acquireLease } = await import('../src/worker-lease.js');

db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32000');
const prepare = db.prepare.bind(db), prepared = new Map();
db.prepare = sql => prepared.get(sql) ?? prepared.set(sql, prepare(sql)).get(sql);
const OLD = '192.0.2.1', NEW = '198.51.100.2', APP = 'shop', DOMAIN = 'shop.example.com';
const iso = () => new Date().toISOString();
const helperError = message => Object.assign(new Error(message), { remoteReported: true });
const LOST = { gone: () => Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }), key: () => Object.assign(new Error('Handshake failed'), { hostKeyRejected: true, level: 'handshake' }), login: () => Object.assign(new Error('The connection closed'), { code: 'ECONNRESET', hostKeyVerified: true }) };
const never = () => new Promise(() => {});
const flush = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setImmediate(resolve)); };

let world, plan, calls = [], violation, crashed, ids;
const violate = text => { violation ??= text; };
const PLAIN = new Set(['move-facts', 'deploy-status', 'cloudflare-read', 'upload']);
const START_KINDS = new Set(['move-resume-source', 'move-unretire-source', 'deploy-restore:live', 'move-start-target']);

function startsOld() {
  world.startSent = true;
  if (world.new.live === 'up' && !world.consent) violate('the old app was started while the live copy runs, without a typed name');
  world.old.app = true; world.stale = true;
}
function startsNew(what) {
  world.startSent = true;
  if (world.old.app && !(world.consent && world.old.reach !== 'ok')) violate(`${what} while the old app runs, without a typed name`);
  world.new.live = 'up';
}
const UNKNOWN = step => `DockNest cannot confirm that container web on this server belongs to this app, so it does not touch it. ${step} it there by hand, then try again.`;
function effect(operation, request, part) {
  const { old: from, new: to } = world;
  switch (operation) {
    case 'move-facts': return request.role === 'source'
      ? { addresses: [OLD], ownership: { engine: { mode: 'none' }, modes: { checked: true, scanned: 3, truncated: false, unreadable: 0, xattrChecked: true, findings: [] } }, site: { kind: 'container', domains: request.config.domains, containerCount: 1, architecture: 'x86_64', ports: [{ container: 'web', containerPort: 80, hostPort: 8080, hostIp: '127.0.0.1', protocol: 'tcp' }], bindPaths: ['/srv/shop'], handPlaced: [], names: { containers: ['web'], volumes: [], networks: [] }, networks: [], nginxDirectives: [], web: 8080, maintenanceReady: true, env: [], running: ['cid-web'], volumes: [], hardening: {}, unsupported: [], unreadableMounts: [], cpuLimits: [], compose: null } }
      : { uid: 0, architecture: 'x86_64', dockerVersion: '29.0.1', composeVersion: '2.29.1', freeBytes: 100 * 1024 ** 3, totalBytes: 200 * 1024 ** 3, stagingWritable: true, usedPorts: [22, 80], nginx: { installed: true, configOk: true, running: true, confDir: '/etc/nginx/conf.d', serverNames: [] }, webPortOwner: 'nginx', certbot: { installed: true, account: true }, addresses: [NEW], firewall: { mailBlocking: true }, os: { id: 'debian' }, packageManager: 'apt', candidates: {}, cpuCount: 4, probe: { existingPaths: [], conflicts: {}, socketProblems: [] }, ownership: { engine: { mode: 'none' }, filesystem: { mounts: [{ mount: '/', filesystem: 'ext4', readOnly: false, noexec: false, nosuid: false, rootSquash: false, sample: '/srv/shop' }], features: { setid: true, xattr: true } } } };
    case 'deploy-status': if (request.checkContainers) to.unseen = false; return { ...(request.checkContainers ? { missing: to.lost ? ['web'] : [] } : {}), present: to.test || !!to.live, deployed: [...(to.test && !to.half ? ['test'] : []), ...(to.live && !to.half ? ['live'] : [])], finalized: to.finalized };
    case 'upload': return { plaintextChecksum: 'f'.repeat(64) };
    case 'deploy-restore:test': if (to.half) throw helperError('An earlier deploy of this move is incomplete'); if (to.live) throw helperError('a live copy exists'); to.test = true; to.half = !!part; break;
    case 'deploy-restore:live':
      if (to.half) throw helperError('An earlier deploy of this move is incomplete');
      if (to.finalized) throw helperError('This move already finished on this server');
      if (to.live) break;
      if (to.test) throw helperError('An earlier deploy of this move is incomplete');
      if (world.stale) violate('the copy went live from a final backup that is older than a restart of the old app');
      startsNew('the live copy was started'); to.stopped = false; to.half = !!part; if (part === 'error') to.live = 'down'; break;
    case 'deploy-teardown': if (JSON.parse(row().preflight).appStopped) violate('the copy was deleted although the app runs nowhere'); if (to.finalized) throw helperError('This move finished; DockNest never removes a moved app automatically.'); if (to.again) throw helperError('Container web was created again outside DockNest, so DockNest does not remove it. Remove it on this server by hand, then try again.'); Object.assign(to, { again: false, lost: false, strange: false, unseen: false }); to.test = false; to.live = null; to.stopped = false; to.half = false; return { removed: true };
    case 'move-test': if (!to.test) throw helperError('Not every copied container is present on this server'); return { containersHealthy: true, http: { status: 200, ok: true } };
    case 'move-stop-target': if (to.strange && to.live === 'up') throw helperError(UNKNOWN('Stop')); if (to.live) to.live = 'down'; if (to.test && request.withTestCopy) to.test = 'down'; to.stopped = true; return { containers: [{ id: 'n1', name: 'web', restartPolicy: 'always' }], maintenance: true };
    case 'move-start-target': if (!to.live || to.half || to.lost) throw helperError('The copy of this move is not on this server'); if (to.strange) throw helperError(UNKNOWN('Rename or remove')); if (to.live === 'down') startsNew('the stopped copy was started again'); to.stopped = false; return { started: 1, containers: [] };
    case 'move-resume-source': startsOld(); from.retired = false; return { resumed: true, running: 1 };
    case 'move-unretire-source': if (!from.retired) { if (from.unretired) return { started: 1, containers: [] }; throw helperError('DockNest has no record of the stopped old copy for this move'); } startsOld(); from.retired = false; from.unretired = true; return { started: 1, containers: [] };
    case 'move-retire-source': from.app = false; from.retired = true; return { containers: [{ id: 'cid-web', name: 'web', restartPolicy: 'always' }] };
    case 'move-finalize-target': if (!to.live || to.half || to.lost) throw helperError('The copy of this move is not on this server'); to.finalized = true; return { finalized: true };
    case 'move-certificate': return { status: 'issued', certName: 'docknest-x' };
    case 'move-remove-old': if (!from.retired) throw helperError('DockNest has no record of the stopped old copy for this move'); if (from.app) throw helperError('The old copy is running again, so DockNest does not remove it.'); from.removed = true; return { containers: 1, volumes: [], paths: [], dataKept: true };
    case 'cloudflare-read': return world.record;
    case 'cloudflare-write': world.record = request.content; return {};
    default: throw helperError('unexpected operation ' + operation);
  }
  return { mode: request.mode, kind: 'docker', containers: ['web'], running: ['web'], ports: [], paths: ['/srv/shop'], mailBlocked: false };
}
async function perform(side, operation, request, options = {}) {
  const host = side && world[side], index = calls.length;
  calls.push(operation);
  if (host && host.reach !== 'ok') throw LOST[host.reach]();
  if (host && host.dropped) throw LOST.gone();
  if (host?.busy > 0 && !PLAIN.has(operation)) throw helperError('Another step of this move is still running on this server');
  const kind = plan && plan.index === index ? plan.kind : null;
  if (START_KINDS.has(operation)) world.startSent = true;
  if (!kind) return effect(operation, request);
  const after = /-(after|half)$/.test(kind), name = kind.replace(/-(after|half)$/, '');
  if (after) effect(operation, request, kind.endsWith('-half') ? name : null);
  if (name === 'error') { if (!host) throw Object.assign(new Error('Cloudflare refused the request.'), { status: 502 }); throw helperError('docker did not answer'); }
  if (name === 'lost') { if (host) host.dropped = true; throw LOST.gone(); }
  if (name === 'gone' || name === 'key') { host.reach = name; throw LOST[name](); }
  if (name === 'crash') { crashed(); return never(); }
  if (after) host.busy = 13;
  setImmediate(() => {
    if (operation === 'move-stop-target' && stopLimits.size) { for (const limit of stopLimits) limit.abort(); stopLimits.clear(); return; }
    for (const timer of [...longTimers]) { longTimers.delete(timer); timer.callback(); }
  });
  return new Promise((_, reject) => options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('stopped'), { aborted: true })), { once: true }));
}
moves.moveTransport.wait = async () => {};
moves.moveTransport.upload = async (server, _backup, _job) => perform(server.id === ids.source ? 'old' : 'new', 'upload', {});
moves.moveTransport.remote = async (server, request, options) => {
  const side = server.id === ids.source ? 'old' : 'new', host = world[side];
  if (request.operation === 'move-lock-status') {
    if (host.reach !== 'ok' || host.dropped) throw LOST[host.reach === 'ok' ? 'gone' : host.reach]();
    if (host.busy > 0) { host.busy--; return { busy: true }; }
    return { busy: false };
  }
  if (!request.operation.startsWith('move-') && !request.operation.startsWith('deploy-')) throw helperError('not part of this model');
  return perform(side, request.operation === 'deploy-restore' ? 'deploy-restore:' + request.mode : request.operation, request, options);
};
dnsResolver.resolve = async () => [{ A: [world.dns === 'new' ? NEW : OLD], AAAA: [] }];
cloudflare.cloudflareHttp.fetch = async (url, init) => {
  const reply = result => ({ ok: true, status: 200, json: async () => ({ success: true, result }) }), path = new URL(url).pathname;
  if (path.endsWith('/verify')) return reply({ status: 'active' });
  if (path.endsWith('/zones')) return reply([{ id: 'a'.repeat(32), name: 'example.com' }]);
  if (init.method === 'PATCH') { await perform(null, 'cloudflare-write', JSON.parse(init.body)); return reply({}); }
  const content = exploring ? await perform(null, 'cloudflare-read', {}) : OLD;
  return reply([{ id: 'r1', type: 'A', name: DOMAIN, content, proxied: false, ttl: 60 }]);
};

const TABLES = ['jobs', 'backups', 'site_moves', 'site_move_steps', 'sites'];
function snapshot() {
  const rows = {};
  for (const table of TABLES) rows[table] = db.prepare(`SELECT * FROM ${table}${table === 'jobs' ? " WHERE type<>'site-move' OR status LIKE 'move_%'" : ''}`).all();
  return { text: JSON.stringify(rows), moveId: ids.move, world: JSON.stringify(world), clock };
}
function restore(state) {
  const moveId = randomUUID(), rows = JSON.parse(state.text.replaceAll(state.moveId, moveId));
  db.exec('PRAGMA foreign_keys=OFF; BEGIN; DELETE FROM site_move_steps; DELETE FROM site_moves; DELETE FROM backups; DELETE FROM jobs; DELETE FROM sites; DELETE FROM audit_events');
  for (const table of [...TABLES].reverse()) for (const row of rows[table]) {
    db.prepare(`INSERT INTO ${table}(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  }
  db.exec('COMMIT; PRAGMA foreign_keys=ON');
  ids.move = moveId; world = JSON.parse(state.world); clock = state.clock; longTimers.clear(); stopLimits.clear();
}
const row = () => db.prepare('SELECT * FROM site_moves WHERE id=?').get(ids.move);
const COSMETIC = new Set(['result', 'plan', 'containers', 'paths', 'running', 'mode', 'nginx', 'retired', 'jobId']);
const facts = value => Object.entries(value).filter(([key, item]) => item && !COSMETIC.has(key)).map(([key]) => key).sort();
function fingerprint() {
  const move = row(), jobs = db.prepare("SELECT type,status,json_extract(details,'$.undo') AS undo,json_extract(details,'$.keepStopped') AS keep FROM jobs WHERE status NOT IN ('completed','failed') ORDER BY type").all();
  const steps = db.prepare('SELECT * FROM site_move_steps WHERE move_id=? ORDER BY step').all(ids.move).map(step => [step.step, step.state, step.attempt > 0, facts(JSON.parse(step.resources)), !!JSON.parse(step.result).waitingSince]);
  return JSON.stringify([move.state, move.waiting_for, move.cancel_requested, !!move.switched_at, facts(JSON.parse(move.preflight)), steps, jobs, world, world.new.strange || world.new.lost || world.new.again ? /(Stop|Rename or remove|Remove) it .* by hand|is not on new-srv any more/.exec(move.error)?.[0] : null, db.prepare('SELECT server_id FROM sites WHERE id=?').get(ids.site).server_id === ids.source]);
}
const brief = () => {
  const steps = db.prepare("SELECT step,state FROM site_move_steps WHERE move_id=? AND state NOT IN ('pending','skipped')").all(ids.move);
  return `${row().state} [${steps.map(step => step.step + ':' + step.state).join(' ')}] old app ${world.old.app ? 'up' : 'down'}, copy ${world.new.live ?? (world.new.test ? 'test' : 'none')}, old ${world.old.reach}, new ${world.new.reach}`;
};

const JOB_KINDS = ['failed', 'recovery_required', 'gone', 'gone-after'];
function finishBackup(job, kind) {
  const final = JSON.parse(job.details).keepStopped, lost = world.old.reach !== 'ok';
  calls.push(final ? 'final-backup' : 'backup');
  if (final && !lost && kind !== 'gone') world.old.app = false;
  if (kind === 'gone' || kind === 'gone-after') world.old.reach = 'gone';
  const status = lost || kind === 'gone' ? 'failed' : kind === 'gone-after' ? (final ? 'recovery_required' : 'failed') : kind ?? 'completed';
  if (status === 'failed' && final && !lost && kind !== 'gone') world.old.app = true;
  db.prepare('UPDATE jobs SET status=?,stage=?,finished_at=? WHERE id=?').run(status, status, iso(), job.id);
  if (status !== 'completed') return;
  if (final) world.stale = false;
  db.prepare('INSERT INTO backups VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), job.site_id, job.id, iso(), join(directory, job.id + '.enc'), 2048, 'b'.repeat(64), '{}', 0, 1, iso());
}
async function runOnce(fault, minutes = 2) {
  calls = []; plan = fault; clock += minutes * 60_000;
  moves.tickMoves(); await flush();
  const job = db.prepare("SELECT 1 FROM jobs WHERE status LIKE '%queued'").get() && claimJob();
  if (!job) { plan = null; return calls; }
  if (job.type !== 'site-move') { finishBackup(job, fault?.kind); plan = null; return calls; }
  world.startSent = false;
  let crash = false;
  const killed = new Promise(resolve => { crashed = () => { crash = true; resolve(); }; });
  await Promise.race([executeJob(job), killed]);
  if (crash) db.prepare("UPDATE jobs SET status='failed',stage='failed',finished_at=? WHERE status='move_running'").run(iso());
  await flush();
  if (world.startSent) world.consent = false;
  delete world.startSent; delete world.old.dropped; delete world.new.dropped;
  plan = null; longTimers.clear(); stopLimits.clear();
  return calls;
}
const isBackup = operation => operation.endsWith('backup');
function faultsFor(operation, first, extra) {
  if (extra) return PLAIN.has(operation) || isBackup(operation) || operation.startsWith('cloudflare') ? [] : ['error', 'gone-after'];
  if (isBackup(operation)) return JOB_KINDS.filter(kind => operation === 'final-backup' || !['recovery_required', 'gone-after'].includes(kind));
  if (operation === 'cloudflare-read') return ['error', 'crash'];
  if (operation === 'cloudflare-write') return ['error', 'error-after', 'crash', 'crash-after'];
  if (!first) return PLAIN.has(operation) ? ['error', 'gone', 'crash'] : ['error', 'limit', 'limit-after', 'crash-after', 'gone', 'gone-after', ...(operation.startsWith('deploy-restore') ? ['limit-half'] : [])];
  const before = ['error', 'lost', 'limit', 'crash', 'gone', 'key'];
  if (PLAIN.has(operation)) return before;
  return [...before, 'error-after', 'lost-after', 'limit-after', 'crash-after', 'gone-after', ...(operation.startsWith('deploy-restore') ? ['error-half', 'limit-half', 'crash-half', 'gone-half'] : [])];
}

const OWNER_ACTS = [
  ['runs docker compose up -d on the new server', to => to.live === 'up' && !to.again && !to.strange, to => { to.again = true; }],
  ['loses one container of the copy', to => to.live === 'up' && !to.lost, to => { Object.assign(to, { lost: true, live: 'down', again: false, strange: false, unseen: true }); }],
  ['makes the copy again without its Compose project', to => to.live === 'up' && !to.strange && !to.again, to => { to.strange = true; }],
];
const asked = (view, text) => view.statusLine.includes(text);
const OWNER_HELPS = [
  ['stops the container DockNest cannot confirm', (to, _from, view) => to.strange && to.live === 'up' && asked(view, 'Stop it there by hand'), to => { to.live = 'down'; }],
  ['removes the container DockNest cannot confirm', (to, _from, view) => to.strange && asked(view, 'Rename or remove it there by hand'), to => { Object.assign(to, { strange: false, lost: true, live: 'down' }); }],
  ['creates the copy again with docker compose', (to, from, view) => to.lost && !from.app && asked(view, 'is not on new-srv any more'), to => { Object.assign(to, { lost: false, again: true, live: 'up' }); }],
  ['removes the recreated container', (to, _from, view) => to.again && asked(view, 'Remove it on this server by hand'), to => { Object.assign(to, { lost: true, again: false, live: 'down' }); }],
];
function offered(view) {
  const list = [], { actions, state } = view, name = (label, run, typed = false) => list.push({ label, run, typed });
  if (actions.cancel) name('Cancel', () => moves.cancelMove(ids.move, 'admin'));
  if (state === 'waiting_switch') name('Switch now', () => moves.continueMove(ids.move, 'owner-switch', 'admin'));
  if (actions.switchBack) {
    name('Switch back', () => moves.switchBack(ids.move, 'admin'));
    list.at(-1).named = { label: 'Switch back (typed name)', run: () => moves.switchBack(ids.move, 'admin', { confirmation: APP }), typed: true };
  }
  for (const action of actions.resolve) {
    const typed = action.startsWith('finish-') || (action === 'undo' && actions.undoNeedsName);
    name(`${action}${typed ? ' (typed name)' : ''}`, () => moves.resolveMove(ids.move, action, 'admin', typed ? { confirmation: APP } : {}), typed);
  }
  if (actions.disableOldCopy) name('Disable old copy', () => moves.disableOldCopy(ids.move, 'admin'));
  if (actions.removeOldCopy) name('Remove old copy', () => moves.removeOldCopy(ids.move, { confirmation: APP }, 'admin'));
  if (actions.forgetOldCopy) name('Forget the old copy (typed name)', () => moves.forgetOldCopy(ids.move, { confirmation: APP }, 'admin'), true);
  return list;
}
async function press(action) {
  const lost = ['gone', 'key'].includes(world.old.reach), given = world.consent;
  try {
    if (action.typed) world.consent = true;
    await action.run(); await flush();
    if (/^finish-/.test(action.label)) world.finished = true;
    if (/without-old-server|Forget/.test(action.label) && !lost) violate(`${action.label} was accepted while the old server answers`);
    return null;
  }
  catch (error) { world.consent = given; if (error.status !== 409) throw error; return error; }
}
const PHRASES = [[/\bTry again\b/, view => view.actions.resolve.includes('retry')], [/\bUndo\b/, view => view.actions.resolve.includes('undo')], [/\bSwitch back\b/, view => view.actions.switchBack], [/Disable old copy/, view => view.actions.disableOldCopy], [/Remove old copy/, view => view.actions.removeOldCopy], [/Switch now/, view => view.state === 'waiting_switch'], [/Finish without the old server/, view => view.actions.resolve.includes('finish-without-old-server') && view.withoutOldServer !== 'leave-stopped'], [/End move, app stays off/, view => view.withoutOldServer === 'leave-stopped'], [/Finish without the new server/, view => view.actions.resolve.includes('finish-without-new-server')], [/Forget the old copy/, view => view.actions.forgetOldCopy], [/Review recovery/, () => !!db.prepare("SELECT 1 FROM jobs WHERE status='recovery_required'").get()]];
const checkText = (text, view) => { for (const [phrase, allowed] of PHRASES) if (phrase.test(text ?? '') && !allowed(view)) violate(`the text names an action that is not offered (${phrase.source}): ${text}`); };

const CLAIMS = [[/The app already runs on new-srv|\bshop (still |now )?runs on new-srv/, () => world.new.live === 'up'], [/\bshop runs on old-srv/, () => world.old.app], [/The copy on new-srv is stopped and kept/, () => world.new.live !== 'up' && world.new.test !== true]];
function checkWhereItRuns(view) {
  const { state, statusLine } = view, up = world.new.live === 'up', said = (pattern, claim) => { if (!pattern.test(statusLine)) violate(`${claim}, and the move does not say so: ${state}`); };
  for (const [phrase, holds] of CLAIMS) if (phrase.test(statusLine) && !holds() && !world.new.unseen) violate(`the text says where the app runs, and it does not run there: ${statusLine}`);
  if (['done', 'cleaned'].includes(state)) {
    if (!up) violate(`the app does not run on the new server although the move is ${state}`);
    if (world.old.app) said(/may start again/, 'the old app still runs');
  }
  if (['rolled_back', 'cancelled', 'failed'].includes(state)) {
    if (!world.old.app) said(/does not run/, 'the app runs nowhere');
    if (world.new.test || world.new.live) said(/the copy (on|there)/i, 'a copy is left on the new server');
  }
  if (state === 'switched_back') {
    if (!world.old.app) violate('the old app does not run although the move was switched back');
    if (up) said(/may still run there/, 'the new copy still runs');
  }
  if (up && ['rolled_back', 'cancelled', 'failed'].includes(state)) said(/may (still )?(run|start)/, 'the copy still runs');
}

function checkEnd() {
  if (moveActive(ids.source) || moveActive(ids.target)) violate('a finished move still blocks installs');
  if (movingSite(ids.site) || db.prepare("SELECT 1 FROM site_moves WHERE site_id=? AND state NOT IN ('rolled_back','cancelled','failed','switched_back','cleaned')").get(ids.site)) violate('a finished move still blocks a new move');
  if (db.prepare("SELECT 1 FROM jobs WHERE type='site-move' AND status IN ('move_queued','move_running')").get()) violate('a finished move left a job');
  const own = db.prepare("SELECT 1 FROM jobs WHERE status='recovery_required'").get();
  for (const siteId of own ? [ids.targetTenant] : [ids.sourceTenant, ids.targetTenant, ids.site]) {
    const jobId = randomUUID();
    db.prepare("INSERT INTO jobs(id,site_id,type,status,stage,created_at,details) VALUES(?,?,'backup','queued','queued',?,'{}')").run(jobId, siteId, iso());
    if (!jobClaimable(jobId)) violate('a finished move still blocks a backup');
    db.prepare('DELETE FROM jobs WHERE id=?').run(jobId);
  }
}

export const SECOND_FAULT = 'the second fault leaves out: a changed host key, a refused login, a lost reply, a worker restart before the effect, an error after it, and a half-made copy except at the time limit; a third fault, an error or a lost server, is tried only after a finish without a server';
export async function exploreMoves({ dnsMode = 'manual', domains = [DOMAIN], faults = 2, early = true, part = 0, parts = 1, starts = [] }) {
  globalThis.Date = ModelDate; clock = RealDate.now();
  const holder = randomUUID(); acquireLease(db, holder, { ttl: 100 * 365 * 86400000 });
  if (dnsMode === 'cloudflare') await cloudflare.connect('t'.repeat(40), 'admin');
  const serverRow = (name, host) => { const serverId = randomUUID(); db.prepare('INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES(?,?,?,?,?,?,?,?)').run(serverId, name, host, 22, 'root', 'fixture', '0'.repeat(64), iso()); return serverId; };
  const siteRow = (serverId, name, list = []) => { const siteId = randomUUID(); db.prepare('INSERT INTO sites VALUES(?,?,?,?,?)').run(siteId, serverId, name, JSON.stringify({ containers: ['web-' + name], domains: list, healthUrl: 'http://127.0.0.1:8080/health' }), iso()); return siteId; };
  ids = { source: serverRow('old-srv', OLD), target: serverRow('new-srv', NEW) };
  ids.site = siteRow(ids.source, APP, domains); ids.sourceTenant = siteRow(ids.source, 'neighbour'); ids.targetTenant = siteRow(ids.target, 'tenant');
  world = { old: { app: true, reach: 'ok', retired: false, unretired: false, busy: 0 }, new: { test: false, live: null, stopped: false, finalized: false, reach: 'ok', busy: 0 }, dns: 'old', record: OLD, stale: false, consent: false };
  const draft = await moves.previewMove({ siteId: ids.site, targetServerId: ids.target, options: { dnsMode, askBeforeSwitch: true } }, 'admin');
  if (!draft.ok) throw new Error(JSON.stringify(draft.blockers));
  exploring = true; ids.move = draft.id; calls = [];
  await moves.startMove(draft.id, { preflightHash: draft.preflightHash }, 'admin');

  const savedState = ({ plan, move, site, world: truth, steps, jobs, backups }) => {
    const [state, waiting_for, cancel_requested, error, switched_at, retain_until, backup_id, final_backup_id, stored] = move, [server_id, config] = site;
    const rows = JSON.parse(fresh.text), [row] = rows.site_moves, siteRow = rows.sites.find(item => item.id === ids.site), at = '{now}';
    rows.site_moves = [{ ...row, state, waiting_for, cancel_requested, error, switched_at, retain_until, backup_id, final_backup_id, preflight: JSON.stringify({ ...stored, ...plan }), created_at: at, updated_at: at }];
    rows.site_move_steps = steps.map(([step, attempt, state, started_at, finished_at, resources, result]) => ({ move_id: row.id, step, attempt, state, started_at, finished_at, resources, result }));
    rows.jobs = jobs.map(([id, type, status, started_at, details]) => ({ id, site_id: ids.site, type, status, stage: status, created_at: at, started_at, finished_at: null, error: null, details }));
    rows.backups = backups.map(([id, job_id]) => ({ id, site_id: ids.site, job_id, captured_at: at, path: join(directory, 'saved.enc'), size: 2048, checksum: 'b'.repeat(64), manifest: '{}', pinned: 0, verified: 1, created_at: at }));
    Object.assign(siteRow, { server_id, config });
    const known = { move: row.id, site: ids.site, source: ids.source, target: ids.target, now: iso(), later: new Date(clock + 7 * 86400000).toISOString() }, fill = new Map();
    const text = JSON.stringify(rows).replace(/\{(\w+)\}/g, (whole, name) => known[name] ?? (/^id\d+$/.test(name) ? fill.get(name) ?? fill.set(name, randomUUID()).get(name) : whole));
    restore({ text, moveId: row.id, world: JSON.stringify(truth), clock });
  };
  const nodes = new Map(), problems = new Map(), started = performance.now();
  let transitions = 0;
  const report = (text, node, last) => { const known = problems.get(text); const path = [...pathOf(node), ...(last ? [last] : [])]; if (!known || known.length > path.length) problems.set(text, path); };
  const pathOf = node => { const path = []; for (let at = node; at && (at.parent || starts.length); at = at.parent) path.unshift(`${at.via} -> ${at.brief}`); return path; };
  const queues = Array.from({ length: faults + 2 }, () => []), settled = new Set();
  const add = (parent, via, used) => {
    transitions++;
    const view = moves.moveView(ids.move);
    checkText(view.statusLine, view); if (view.state === 'needs_attention' || view.state === 'done') checkText(view.error, view);
    const terminal = TERMINAL_STATES.includes(view.engineState);
    checkWhereItRuns(view);
    if (terminal) checkEnd();
    if (violation) { report(violation, parent, `${via} -> ${brief()}`); violation = null; return null; }
    const key = fingerprint(), known = nodes.get(key);
    if (known && known.used <= used) return known;
    const node = known ?? { key, next: new Set() };
    Object.assign(node, { state: snapshot(), parent, via, used, brief: brief(), terminal, view });
    nodes.set(key, node); queues[used].push(node);
    return node;
  };
  const mine = node => !!starts.length || !node.used || createHash('sha1').update(node.key).digest()[0] % parts === part;
  const link = (node, child) => { if (child && child !== node) node.next.add(child); };
  const quiesce = async () => { let still = 0, last = fingerprint(); for (let round = 0; round < 40 && still < 3; round++) { await runOnce(null, still ? 31 : 2); const next = fingerprint(); still = next === last ? still + 1 : 0; last = next; } };

  const fresh = snapshot(); if (!starts.length) add(null, 'start', 0);
  for (const [index, start] of starts.entries()) { savedState(start); add(null, `saved state ${index}`, 0); }

  for (const queue of queues) for (const node of queue) {
    if (node.terminal || node.expanded) continue;
    node.expanded = true;
    restore(node.state);
    const inject = node.used < faults + (world.finished ? 1 : 0) && mine(node) && (early || !!db.prepare("SELECT 1 FROM site_move_steps WHERE step='final_sync' AND attempt>0").get());
    const locked = db.prepare("SELECT id FROM jobs WHERE status='recovery_required'").get(), reached = { old: world.old.reach, new: world.new.reach }, dns = world.dns;
    let operations = [...await runOnce(null)];
    link(node, add(node, `run (${operations.join(', ') || 'tick'})`, node.used));
    if (!operations.length) for (const minutes of [31, 49 * 60, 8 * 1440]) {
      if (minutes > 31 && !['waiting_dns', 'done'].includes(node.view.state)) break;
      restore(node.state); await runOnce(null, minutes); link(node, add(node, `after ${minutes} minutes`, node.used));
    }
    if (inject) for (const [index, operation] of operations.entries()) for (const kind of faultsFor(operation, !node.used, node.used >= faults)) {
      restore(node.state); await runOnce({ index: isBackup(operation) ? 0 : index, kind });
      add(node, `${operation} ${kind}`, node.used + 1);
    }
    const buttons = offered(node.view);
    for (const action of buttons) {
      restore(node.state);
      const refusal = await press(action), refused = refusal?.message;
      if (refusal?.code === 'SWITCH_BACK_NEEDS_NAME') buttons.push(action.named);
      if (refused) {
        const view = moves.moveView(ids.move); checkText(refused, view);
        if (violation) { report(violation, node, action.label); violation = null; }
        link(node, add(node, `${action.label} refused: ${refused}`, node.used));
        for (const side of ['old', 'new']) world[side].reach = 'ok';
        const same = action.label + fingerprint();
        if (settled.has(same)) continue;
        settled.add(same);
        await quiesce(); world.old.busy = world.new.busy = 0;
        const find = () => offered(moves.moveView(ids.move)).find(item => item.label === action.label);
        const again = find(), twice = again && await press(again);
        if (twice && find()) report(`${action.label} is offered but refused for ever: ${twice.message}`, node, action.label);
        violation = null;
      } else link(node, add(node, action.label, node.used));
    }
    if (node.view.state === 'waiting_dns' && dns === 'old') { restore(node.state); world.dns = 'new'; link(node, add(node, 'the owner changes the DNS record', node.used)); }
    if (locked && reached.old === 'ok') { restore(node.state); startsOld(); delete world.startSent; db.prepare("UPDATE jobs SET status='failed' WHERE id=?").run(locked.id); link(node, add(node, 'Review recovery on the Jobs page', node.used)); }
    for (const [acts, cost] of [[OWNER_HELPS, 0], [inject && !node.used && node.view.state !== 'done' && !JSON.parse(node.state.world).new.finalized ? OWNER_ACTS : [], 1]]) for (const [act, possible, change] of acts) {
      restore(node.state);
      if (possible(world.new, world.old, node.view)) { change(world.new); link(node, add(node, `the owner ${act}`, node.used + cost)); }
    }
    for (const side of ['old', 'new']) {
      if (reached[side] !== 'ok') { restore(node.state); world[side].reach = 'ok'; add(node, `the ${side} server returns`, node.used); }
      else if (inject && node.used < faults && !operations.length) for (const reach of node.used ? ['gone', 'key'] : ['gone', 'key', 'login']) { restore(node.state); world[side].reach = reach; add(node, `the ${side} server is lost (${reach})`, node.used + 1); }
    }
  }
  const before = new Map(), ends = [];
  for (const node of nodes.values()) { for (const child of node.next) (before.get(child) ?? before.set(child, []).get(child)).push(node); if (node.terminal) ends.push(node); }
  const reaches = new Set(ends);
  for (const node of ends) for (const parent of before.get(node) ?? []) if (!reaches.has(parent)) { reaches.add(parent); ends.push(parent); }
  let stuck = 0;
  for (const node of nodes.values()) if (!reaches.has(node)) { const at = JSON.parse(node.state.world); if ((at.old.reach !== 'ok' && at.new.reach !== 'ok') || at.old.reach === 'login' || at.new.reach === 'login') continue; stuck++; report(`no offered action ends this state: ${node.view.engineState}, offered: ${offered(node.view).map(item => item.label).join(', ') || 'nothing'}`, node); }
  exploring = false; globalThis.Date = RealDate;
  return { states: nodes.size, transitions, ended: [...nodes.values()].filter(node => node.terminal).length, stuck, seconds: (performance.now() - started) / 1000, problems: [...problems].sort((a, b) => a[1].length - b[1].length) };
}
export async function exploreSavedMoves(mode, options) {
  const { plans, values, states } = JSON.parse(await readFile(new URL('./fixtures/moves-3.0.11.json', import.meta.url), 'utf8'));
  const starts = states[mode].map(([move, site, truth, steps, jobs, backups]) => ({ plan: plans[mode], move: values[move], site: values[site], world: values[truth], steps: steps.map(at => values[at]), jobs: jobs.map(at => values[at]), backups: backups.map(at => values[at]) }));
  return exploreMoves({ ...(mode === 'none' ? { domains: [] } : { dnsMode: mode }), faults: 0, starts, ...options });
}
export const describe = ({ problems, states, transitions }) => `${problems.length} problems in ${states} states and ${transitions} transitions. Shortest paths first:\n\n` + problems.slice(0, 12).map(([text, path]) => `${text}\n  ${path.join('\n  ')}`).join('\n\n');
